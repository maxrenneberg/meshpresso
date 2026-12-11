// Kern ohne Funkgerät: gespielte FromRadio-Pakete hinein, Zustand prüfen.   node webchat/test/kern.test.js
import { create, toBinary, fromBinary, Mesh, Portnums } from '../src/mesh/proto.js';
import { MeshKern, RUNDRUF } from '../src/mesh/kern.js';
import { utf8 } from '../src/mesh/utf8.js';

const ICH = 0xaaaa0001, DU = 0xbbbb0002;
const gesendet = [];
const kern = new MeshKern();
const fr = (variante) => toBinary(Mesh.FromRadioSchema, create(Mesh.FromRadioSchema, { payloadVariant: variante }));
const paket = (von, an, kanal, daten, extra = {}) => fr({ case: 'packet', value: create(Mesh.MeshPacketSchema, { from: von, to: an, channel: kanal, id: extra.id || Math.floor(Math.random() * 1e9), hopStart: 3, hopLimit: 2, rxSnr: -7.5, payloadVariant: { case: 'decoded', value: create(Mesh.DataSchema, daten) } }) });
let fehler = 0;
const pruefe = (bed, text) => { console.log((bed ? 'OK    ' : 'FEHLER') + ' ' + text); if (!bed) fehler++; };

kern.verbinde({ sende: (b) => { gesendet.push(fromBinary(Mesh.ToRadioSchema, b)); } });
const konfigId = gesendet[0].payloadVariant.value;
kern.empfange(fr({ case: 'myInfo', value: create(Mesh.MyNodeInfoSchema, { myNodeNum: ICH }) }));
kern.empfange(fr({ case: 'nodeInfo', value: create(Mesh.NodeInfoSchema, { num: DU, user: create(Mesh.UserSchema, { longName: 'Anna Berg', shortName: 'AB' }), hopsAway: 1 }) }));
kern.empfange(fr({ case: 'configCompleteId', value: konfigId }));
pruefe(kern.zustand === 'bereit', 'Konfiguration vollständig → bereit');
pruefe(kern.name(DU) === 'Anna Berg', 'Knotenname aus NodeInfo');

// Direktnachricht senden, Bestätigung vom Empfänger
const n = kern.sendeText({ art: 'direkt', num: DU }, 'Hallo 👋');
const raus = gesendet[gesendet.length - 1].payloadVariant.value;
pruefe(raus.to === DU && raus.wantAck && raus.payloadVariant.value.portnum === Portnums.PortNum.TEXT_MESSAGE_APP, 'Direktnachricht: Ziel, wantAck, Port');
const ack = toBinary(Mesh.RoutingSchema, create(Mesh.RoutingSchema, { variant: { case: 'errorReason', value: 0 } }));
kern.empfange(paket(ICH, ICH, 0, { portnum: Portnums.PortNum.ROUTING_APP, payload: ack, requestId: n.id }));
pruefe(n.status === 'gesendet', 'eigene Bestätigung → gesendet (ein Haken)');
kern.empfange(paket(DU, ICH, 0, { portnum: Portnums.PortNum.ROUTING_APP, payload: ack, requestId: n.id }));
pruefe(n.status === 'zugestellt', 'Bestätigung vom Empfänger → zugestellt (zwei Haken)');

// Fehler bei Direktnachricht und unbestätigter Rundruf
const n2 = kern.sendeText({ art: 'direkt', num: DU }, 'zweite');
const nak = toBinary(Mesh.RoutingSchema, create(Mesh.RoutingSchema, { variant: { case: 'errorReason', value: Mesh.Routing_Error.MAX_RETRANSMIT } }));
kern.empfange(paket(ICH, ICH, 0, { portnum: Portnums.PortNum.ROUTING_APP, payload: nak, requestId: n2.id }));
pruefe(n2.status === 'fehler' && /Bestätigung/.test(n2.grund), 'Direktnachricht ohne Antwort → Fehler mit Grund');
const n3 = kern.sendeText({ art: 'kanal', index: 1 }, 'an alle');
kern.empfange(paket(ICH, ICH, 0, { portnum: Portnums.PortNum.ROUTING_APP, payload: nak, requestId: n3.id }));
pruefe(n3.status === 'unbestaetigt', 'Rundruf ohne Weiterleitung → unbestätigt, kein Fehler');

// Eingehend: Text im Kanal, Antwort darauf, Reaktion, Dublette
kern.empfange(paket(DU, RUNDRUF, 1, { portnum: Portnums.PortNum.TEXT_MESSAGE_APP, payload: utf8('Moin Größe 🙂') }, { id: 4711 }));
kern.empfange(paket(DU, RUNDRUF, 1, { portnum: Portnums.PortNum.TEXT_MESSAGE_APP, payload: utf8('Moin Größe 🙂') }, { id: 4711 }));
const k1 = kern.chats.get('k:1');
pruefe(k1.filter((x) => x.id === 4711).length === 1, 'doppelt empfangenes Paket nur einmal');
pruefe(k1.find((x) => x.id === 4711).text === 'Moin Größe 🙂' && k1.find((x) => x.id === 4711).hops === 1, 'Text mit Umlaut und Emoji, Hops aus hopStart−hopLimit');
kern.empfange(paket(DU, RUNDRUF, 1, { portnum: Portnums.PortNum.TEXT_MESSAGE_APP, payload: utf8('👍'), replyId: n3.id, emoji: 1 }));
pruefe((n3.reaktionen || []).some((r) => r.emoji === '👍' && r.von.includes(DU)), 'Reaktion landet an der eigenen Nachricht');
pruefe(!k1.some((x) => x.text === '👍' && !x.meins), 'Reaktion erscheint nicht als eigene Nachricht');
kern.empfange(paket(DU, RUNDRUF, 1, { portnum: Portnums.PortNum.TEXT_MESSAGE_APP, payload: utf8('genau'), replyId: 4711 }));
pruefe(k1[k1.length - 1].antwortAuf === 4711, 'Antwort trägt replyId');
pruefe(kern.ungelesen('k:1') === 2, 'ungelesen zählt fremde Nachrichten');
kern.markiereGelesen('k:1'); pruefe(kern.ungelesen('k:1') === 0, 'gelesen setzt zurück');

// Reaktion senden
kern.reagiere('k:1', 4711, '❤️');
const r = gesendet[gesendet.length - 1].payloadVariant.value.payloadVariant.value;
pruefe(r.emoji === 1 && r.replyId === 4711, 'eigene Reaktion: emoji=1, replyId');
// Länge
let zuLang = false; try { kern.sendeText({ art: 'kanal', index: 0 }, '😀'.repeat(51)); } catch (e) { zuLang = /zu lang/.test(e.message); }
pruefe(zuLang, '51 Emojis (204 Byte) werden abgelehnt');
console.log(fehler ? fehler + ' Fehler' : 'alles grün');
process.exit(fehler ? 1 : 0);
