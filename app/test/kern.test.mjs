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

// Funklage: direkt gehörter Nachbar mit SNR und RSSI, über MQTT Gehörtes zählt nicht
const DRITT = 0xbbbb0003, NETZ = 0xbbbb0004;
const roh = (von, extra) => fr({ case: 'packet', value: create(Mesh.MeshPacketSchema, { from: von, to: RUNDRUF, id: Math.floor(Math.random() * 1e9), payloadVariant: { case: 'decoded', value: create(Mesh.DataSchema, { portnum: Portnums.PortNum.POSITION_APP }) }, ...extra }) });
pruefe(kern.funkLage().direkt === 0, 'Funklage: bisher nur weitergeleitete Pakete → 0 direkt');
kern.empfange(roh(DRITT, { hopStart: 3, hopLimit: 3, rxSnr: 4.25, rxRssi: -97 }));
kern.empfange(roh(NETZ, { hopStart: 3, hopLimit: 3, rxSnr: 9, viaMqtt: true }));
const lage = kern.funkLage();
pruefe(lage.direkt === 1 && lage.bester.num === DRITT && lage.bester.rssi === -97 && lage.stufe === 'gut', 'Funklage: 1 direkt, bestes Signal 4,25 dB / −97 dBm, grün');
pruefe(kern.funkLage(-1).direkt === 0, 'Funklage: außerhalb des Zeitfensters zählt nichts');
// Kanalauslastung aus eigener Telemetrie (LocalStats)
const tel = toBinary(Mesh.TelemetrySchema, create(Mesh.TelemetrySchema, { time: 1, variant: { case: 'localStats', value: { channelUtilization: 12.5, airUtilTx: 1.25, numOnlineNodes: 7, numTotalNodes: 9 } } }));
kern.empfange(paket(ICH, RUNDRUF, 0, { portnum: Portnums.PortNum.TELEMETRY_APP, payload: tel }));
pruefe(kern.funkLage().auslastung === 12.5 && kern.funk.online === 7, 'Kanalauslastung 12,5 % aus LocalStats');
// Funkprofil aus Config.lora
const lora = toBinary(Mesh.ConfigSchema, create(Mesh.ConfigSchema, { variant: { case: 'lora', value: create(Mesh.LoRaConfigSchema, { usePreset: true, modemPreset: Mesh.ModemPreset.MEDIUM_FAST, region: 3 }) } }));
kern.empfange(fr({ case: 'config', value: lora }));
pruefe(kern.lora.profil === 'MediumFast', 'Funkprofil MediumFast erkannt');

// Öffentlichen Kanal anlegen: privater Hauptkanal, Kanal 1 belegt → Platz 2, Gerät bestätigt
const Ch = (await import('../src/mesh/proto.js')).Channel;
kern.empfange(fr({ case: 'channel', value: create(Ch.ChannelSchema, { index: 0, role: 1, settings: create(Ch.ChannelSettingsSchema, { name: 'Zuhause', psk: new Uint8Array(32).fill(3) }) }) }));
kern.empfange(fr({ case: 'channel', value: create(Ch.ChannelSchema, { index: 1, role: 2, settings: create(Ch.ChannelSettingsSchema, { name: 'Familie', psk: new Uint8Array(32).fill(4) }) }) }));
pruefe(!kern.hatOeffentlich(), 'ohne Standardschlüssel kein öffentlicher Kanal');
const vorher = gesendet.length;
const zusage = kern.oeffentlichHinzufuegen({ wartezeit: 4000 });
const set = gesendet[vorher].payloadVariant.value;
const am = fromBinary(Mesh.AdminMessageSchema, set.payloadVariant.value.payload);
pruefe(set.to === ICH && set.payloadVariant.value.portnum === Portnums.PortNum.ADMIN_APP && am.variant.case === 'setChannel', 'Verwaltungsnachricht an das eigene Gerät: setChannel');
pruefe(am.variant.value.index === 2 && am.variant.value.role === 2 && am.variant.value.settings.psk.length === 1 && am.variant.value.settings.psk[0] === 1 && !am.variant.value.settings.name, 'Platz 2, Zusatzkanal, Standardschlüssel, Name leer');
await new Promise((r) => setTimeout(r, 1700));
const frage = fromBinary(Mesh.AdminMessageSchema, gesendet[gesendet.length - 1].payloadVariant.value.payloadVariant.value.payload);
pruefe(frage.variant.case === 'getChannelRequest' && frage.variant.value === 3, 'Nachfrage getChannelRequest 3 (Index + 1)');
const antwort = toBinary(Mesh.AdminMessageSchema, create(Mesh.AdminMessageSchema, { variant: { case: 'getChannelResponse', value: am.variant.value } }));
kern.empfange(paket(ICH, ICH, 0, { portnum: Portnums.PortNum.ADMIN_APP, payload: antwort }));
pruefe((await zusage) === 2 && kern.hatOeffentlich() && kern.kanaele.find((k) => k.index === 2).name === 'Öffentlich', 'Gerät bestätigt → Kanal „Öffentlich“ auf Platz 2');
let doppelt = false; try { await kern.oeffentlichHinzufuegen(); } catch (e) { doppelt = /schon da/.test(e.message); }
pruefe(doppelt, 'zweites Anlegen wird abgelehnt');

// Benannter Kanal (z. B. TEST aus einer Liste) auf den nächsten freien Platz
const z2 = kern.kanalHinzufuegen({ name: 'TEST', psk: new Uint8Array([1]) }, { wartezeit: 4000 });
const am2 = fromBinary(Mesh.AdminMessageSchema, gesendet[gesendet.length - 1].payloadVariant.value.payloadVariant.value.payload);
pruefe(am2.variant.value.index === 3 && am2.variant.value.settings.name === 'TEST', 'Kanal TEST auf Platz 3');
kern.empfange(paket(ICH, ICH, 0, { portnum: Portnums.PortNum.ADMIN_APP, payload: toBinary(Mesh.AdminMessageSchema, create(Mesh.AdminMessageSchema, { variant: { case: 'getChannelResponse', value: am2.variant.value } })) }));
pruefe((await z2) === 3 && kern.hatKanal('TEST', new Uint8Array([1])) && !kern.hatKanal('SOS', new Uint8Array([1])), 'TEST bestätigt, SOS fehlt noch');
// Funkprofil umstellen: nur Preset ändert sich, Region bleibt
const neu = kern.profilWechseln('LONG_FAST');
const cfg = fromBinary(Mesh.AdminMessageSchema, gesendet[gesendet.length - 1].payloadVariant.value.payloadVariant.value.payload);
const lneu = fromBinary(Mesh.LoRaConfigSchema, cfg.variant.value.variant.value);
pruefe(cfg.variant.case === 'setConfig' && lneu.modemPreset === 0 && lneu.usePreset && lneu.region === 3 && neu.length > 0, 'Profilwechsel: setConfig mit LongFast, Region bleibt');

// Startwerte: NodeInfo mit 0 Hops, SNR und lastHeard zählt sofort als direkt gehört
const VIERT = 0xbbbb0009;
kern.empfange(fr({ case: 'nodeInfo', value: create(Mesh.NodeInfoSchema, { num: VIERT, snr: 11, hopsAway: 0, lastHeard: Math.floor(Date.now() / 1000) - 60 }) }));
pruefe(kern.funkLage().bester.num === VIERT && kern.funkLage().direkt === 2, 'NodeInfo mit 0 Hops zählt als direkt gehört');
kern.empfange(fr({ case: 'nodeInfo', value: create(Mesh.NodeInfoSchema, { num: 0xbbbb000a, snr: 12, hopsAway: 0, viaMqtt: true, lastHeard: Math.floor(Date.now() / 1000) - 60 }) }));
pruefe(kern.funkLage().direkt === 2, 'NodeInfo über MQTT zählt nicht');

console.log(fehler ? fehler + ' Fehler' : 'alles grün');
process.exit(fehler ? 1 : 0);
