// Gegenprobe: unsere MeshCore-Rahmen (app/src/mesh/mcproto.js) gegen meshcore.js (MIT, github.com/meshcore-dev/meshcore.js).
// Es wird kein Code von dort übernommen; die Bibliothek wird nur zum Vergleich geladen.
//
//   git clone --depth 1 https://github.com/meshcore-dev/meshcore.js /private/tmp/mpmcapp/meshcore.js
//   node --no-warnings tools/meshcore_gegenprobe.mjs [Pfad zu meshcore.js]
//
// Teil 1: Befehle App → Gerät – unsere Bytes müssen denen gleichen, die meshcore.js für denselben Befehl schreibt.
// Teil 2: Antworten Gerät → App – Rahmen unseres nachgebauten Funkgeräts liest der Parser von meshcore.js; seine Felder
//         müssen zu dem passen, was unser eigener Leser aus denselben Bytes liest.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { befehl, antwort, liesAntwort, hex, OEFFENTLICH_SCHLUESSEL, PFAD_UNBEKANNT } from '../app/src/mesh/mcproto.js';
import { schluesselAus } from './meshcore_demo.mjs';

const ort = path.resolve(process.argv[2] || '/private/tmp/mpmcapp/meshcore.js');
let Connection, Constants;
try {
  Connection = (await import(pathToFileURL(path.join(ort, 'src/connection/connection.js')).href)).default;
  Constants = (await import(pathToFileURL(path.join(ort, 'src/constants.js')).href)).default;
} catch (e) { console.log('meshcore.js nicht gefunden unter ' + ort + ': ' + e.message); process.exit(2); }

let fehler = 0, anzahl = 0;
const pruefe = (bed, text, mehr) => { anzahl++; console.log((bed ? 'OK    ' : 'FEHLER') + ' ' + text + (!bed && mehr ? '\n       ' + mehr : '')); if (!bed) fehler++; };
const gleich = (a, b) => a.length === b.length && Array.prototype.every.call(a, (x, i) => x === b[i]);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** meshcore.js ohne Übertragung: geschriebene Rahmen landen in „raus“ */
class Probe extends Connection {
  constructor() { super(); this.raus = []; }
  async sendToRadioFrame(daten) { this.raus.push(Uint8Array.from(daten)); }
  async close() {}
}
const mc = new Probe();
const ANNA = schluesselAus('Anna'), ICH = schluesselAus('Max');
const ZEIT = 1765972800; const NAME = 'Größe 🙂';

// ---- Teil 1: Befehle ---------------------------------------------------------------------------------------------------
console.log('— Teil 1: Befehle, Byte für Byte gegen meshcore.js —');
const vergleiche = async (text, unser, ihrer) => {
  mc.raus.length = 0; await ihrer();
  const b = mc.raus[0];
  pruefe(!!b && gleich(unser, b), text, 'wir:         ' + hex(unser) + '\n       meshcore.js: ' + (b ? hex(b) : '(nichts)'));
};
await vergleiche('App-Start', befehl.appStart('test'), () => mc.sendCommandAppStart());
await vergleiche('Geräteauskunft', befehl.geraet(3), () => mc.sendCommandDeviceQuery(Constants.SupportedCompanionProtocolVersion));
await vergleiche('Uhr lesen', befehl.uhrLesen(), () => mc.sendCommandGetDeviceTime());
await vergleiche('Uhr stellen', befehl.uhrStellen(ZEIT), () => mc.sendCommandSetDeviceTime(ZEIT));
await vergleiche('Kontakte (alle)', befehl.kontakte(), () => mc.sendCommandGetContacts());
await vergleiche('Kontakte (seit)', befehl.kontakte(ZEIT), () => mc.sendCommandGetContacts(ZEIT));
await vergleiche('Kontakt setzen', befehl.kontaktSetzen({ schluessel: ANNA, kontaktArt: 1, flags: 1, pfadLaenge: PFAD_UNBEKANNT, name: NAME, letztesAdvert: ZEIT, lat: -33865000, lon: 151209000 }),
  () => mc.sendCommandAddUpdateContact(ANNA, 1, 1, PFAD_UNBEKANNT, new Uint8Array(64), NAME, ZEIT, -33865000, 151209000));
await vergleiche('Kontakt löschen', befehl.kontaktLoeschen(ANNA), () => mc.sendCommandRemoveContact(ANNA));
await vergleiche('Weg verwerfen', befehl.pfadZurueck(ANNA), () => mc.sendCommandResetPath(ANNA));
await vergleiche('Kanal lesen', befehl.kanalLesen(3), () => mc.sendCommandGetChannel(3));
await vergleiche('Kanal setzen', befehl.kanalSetzen(3, NAME, OEFFENTLICH_SCHLUESSEL), () => mc.sendCommandSetChannel(3, NAME, OEFFENTLICH_SCHLUESSEL));
for (const versuch of [0, 2])
  await vergleiche('Direktnachricht, Versuch ' + versuch, befehl.direktText({ versuch, zeit: ZEIT, praefix: ANNA.subarray(0, 6), text: 'Hallo ' + NAME }),
    () => mc.sendCommandSendTxtMsg(Constants.TxtTypes.Plain, versuch, ZEIT, ANNA, 'Hallo ' + NAME));
await vergleiche('Kanalnachricht', befehl.kanalText({ platz: 1, zeit: ZEIT, text: 'Suppe um 17 Uhr 🍲' }), () => mc.sendCommandSendChannelTxtMsg(Constants.TxtTypes.Plain, 1, ZEIT, 'Suppe um 17 Uhr 🍲'));
await vergleiche('Nachricht abholen', befehl.naechsteNachricht(), () => mc.sendCommandSyncNextMessage());
await vergleiche('Advert als Flut', befehl.advert(true), () => mc.sendCommandSendSelfAdvert(Constants.SelfAdvertTypes.Flood));
await vergleiche('Funkwerte', befehl.funkwerte(), () => mc.sendCommandGetStats(Constants.StatsTypes.Radio));
await vergleiche('Funkeinstellung', befehl.funkSetzen({ freq: 869618, bw: 62500, sf: 8, cr: 8 }), () => mc.sendCommandSetRadioParams(869618, 62500, 8, 8));

// ---- Teil 2: Antworten ---------------------------------------------------------------------------------------------------
console.log('— Teil 2: Antworten unseres nachgebauten Geräts, gelesen mit dem Parser von meshcore.js —');
/** Rahmen in meshcore.js einspeisen und das Ereignis mit den gelesenen Feldern zurückgeben */
const lies = async (code, rahmen) => {
  let ergebnis = null; const fn = (d) => { ergebnis = d; };
  mc.on(code, fn); mc.onFrameReceived(rahmen); await pause(5); mc.off(code, fn);
  return ergebnis;
};
const R = Constants.ResponseCodes, P = Constants.PushCodes;
const probe = async (text, code, rahmen, passt) => {
  let ihr = null, wir = null, ok = false, grund = '';
  try { ihr = await lies(code, rahmen); wir = liesAntwort(rahmen); ok = !!ihr && !!passt(ihr, wir); } catch (e) { grund = e.message; }
  pruefe(ok, text, grund || (ihr ? 'meshcore.js liest: ' + JSON.stringify(ihr, (k, v) => (v instanceof Uint8Array ? hex(v) : v)) : 'meshcore.js meldet kein Ereignis'));
};
const kontakt = { schluessel: ANNA, kontaktArt: 1, flags: 1, pfadLaenge: 2, name: NAME, letztesAdvert: ZEIT - 60, lat: 52516000, lon: -13377000, geaendert: ZEIT };
const kontaktPasst = (i, w) => gleich(i.publicKey, w.schluessel) && i.type === w.kontaktArt && i.flags === w.flags && (i.outPathLen & 255) === w.pfadLaenge && i.advName === w.name && w.name === NAME
  && i.lastAdvert === w.letztesAdvert && i.advLat === w.lat && w.lat === 52516000 && i.advLon === w.lon && w.lon === -13377000 && i.lastMod === w.geaendert;

await probe('OK', R.Ok, antwort.ok(), (i, w) => w.art === 'ok');
await probe('Fehler mit Grund', R.Err, antwort.fehler(2), (i, w) => i.errCode === 2 && w.grund === 2);
await probe('Identität', R.SelfInfo, antwort.selbst({ schluessel: ICH, name: NAME, leistung: 20, maxLeistung: 22, lat: 52520000, lon: 13405000, vonHand: 1, freq: 869618, bw: 62500, sf: 8, cr: 8 }),
  (i, w) => gleich(i.publicKey, w.schluessel) && i.name === w.name && w.name === NAME && i.txPower === w.leistung && i.maxTxPower === w.maxLeistung && i.advLat === w.lat && i.advLon === w.lon
    && i.manualAddContacts === w.vonHand && i.radioFreq === w.freq && w.freq === 869618 && i.radioBw === w.bw && i.radioSf === w.sf && i.radioCr === w.cr);
await probe('Geräteauskunft', R.DeviceInfo, antwort.geraet({ stand: 14, baudatum: '3 Dec 2026', modell: 'Heltec V3', version: 'v1.19.0' }),
  (i, w) => i.firmwareVer === w.stand && w.stand === 14 && i.firmware_build_date === w.baudatum && i.manufacturerModel.startsWith(w.modell) && w.kanalPlaetze === 40 && w.kontaktPlaetze === 350 && w.version === 'v1.19.0');
await probe('Uhrzeit', R.CurrTime, antwort.uhrzeit(ZEIT), (i, w) => i.epochSecs === w.sekunden && w.sekunden === ZEIT);
await probe('Kontakte: Anfang', R.ContactsStart, antwort.kontakteStart(350), (i, w) => i.count === w.anzahl && w.anzahl === 350);
await probe('Kontakt', R.Contact, antwort.kontakt(kontakt), kontaktPasst);
await probe('Kontakte: Ende', R.EndOfContacts, antwort.kontakteEnde(ZEIT), (i, w) => i.mostRecentLastmod === w.stand && w.stand === ZEIT);
await probe('Gesendet', R.Sent, antwort.gesendet({ flut: true, bestaetigung: Uint8Array.of(0xde, 0xad, 0xbe, 0xef), frist: 4321 }),
  (i, w) => i.result === 1 && w.flut === true && i.expectedAckCrc === 0xefbeadde && w.bestaetigung === 'deadbeef' && i.estTimeout === w.frist && w.frist === 4321);
await probe('Direktnachricht (Stand 3)', R.ContactMsgRecv, antwort.direkt({ snr: -2.5, praefix: ANNA.subarray(0, 6), pfadLaenge: PFAD_UNBEKANNT, zeit: ZEIT, text: 'Hallo ' + NAME }),
  (i, w) => gleich(i.pubKeyPrefix, w.praefix) && i.pathLen === w.pfadLaenge && i.txtType === w.textArt && i.senderTimestamp === w.zeit && i.text === w.text && w.text === 'Hallo ' + NAME && i.snr === w.snr && w.snr === -2.5);
await probe('Kanalnachricht (Stand 3)', R.ChannelMsgRecv, antwort.kanal({ snr: 5.25, platz: 1, pfadLaenge: 3, zeit: ZEIT, text: 'Anna: Moin ' + NAME }),
  (i, w) => i.channelIdx === w.platz && w.platz === 1 && i.pathLen === w.pfadLaenge && i.senderTimestamp === w.zeit && i.text === w.text && i.snr === w.snr && w.snr === 5.25);
await probe('Keine weiteren Nachrichten', R.NoMoreMessages, antwort.keineWeiteren(), (i, w) => w.art === 'keineWeiteren');
await probe('Kanal', R.ChannelInfo, antwort.kanalInfo({ platz: 0, name: 'Public', schluessel: OEFFENTLICH_SCHLUESSEL }), (i, w) => i.channelIdx === w.platz && i.name === w.name && w.name === 'Public' && gleich(i.secret, w.schluessel));
await probe('Funkwerte', R.Stats, antwort.funkwerte({ rauschen: -112, rssi: -93, snr: 5.5, sendeSek: 12, empfangSek: 345 }),
  (i, w) => i.type === 1 && i.data.noiseFloor === w.rauschen && w.rauschen === -112 && i.data.lastRssi === w.rssi && w.rssi === -93 && i.data.lastSnr === w.snr && i.data.txAirSecs === w.sendeSek && i.data.rxAirSecs === w.empfangSek);
await probe('Meldung: Advert', P.Advert, antwort.advert(ANNA), (i, w) => gleich(i.publicKey, w.schluessel));
await probe('Meldung: neuer Weg', P.PathUpdated, antwort.pfad(ANNA), (i, w) => gleich(i.publicKey, w.schluessel));
await probe('Meldung: zugestellt', P.SendConfirmed, antwort.zugestellt({ bestaetigung: Uint8Array.of(0xde, 0xad, 0xbe, 0xef), laufzeit: 1234 }),
  (i, w) => i.ackCode === 0xefbeadde && w.bestaetigung === 'deadbeef' && i.roundTrip === w.laufzeit && w.laufzeit === 1234);
await probe('Meldung: Nachricht wartet', P.MsgWaiting, antwort.nachrichtWartet(), (i, w) => w.art === 'nachrichtWartet');
await probe('Meldung: neuer Advert', P.NewAdvert, antwort.neuerAdvert(kontakt), kontaktPasst);
const paket = new Uint8Array(2 + 32 + 4 + 64); paket[0] = 0x11; paket.set(ANNA, 2);
await probe('Meldung: Rohpaket', P.LogRxData, antwort.rohpaket({ snr: 6.5, rssi: -92, paket }),
  (i, w) => i.lastSnr === w.snr && w.snr === 6.5 && i.lastRssi === w.rssi && w.rssi === -92 && gleich(i.raw, paket) && w.paket.hops === 0 && gleich(w.paket.absender, ANNA));

console.log(fehler ? fehler + ' von ' + anzahl + ' Vergleichen abweichend' : 'alle ' + anzahl + ' Vergleiche stimmen');
process.exit(fehler ? 1 : 0);
