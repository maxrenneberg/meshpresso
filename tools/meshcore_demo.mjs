// Nachgebautes MeshCore-Funkgerät (Companion-Firmware) für Tests ohne Hardware. Verhalten nach dem Quelltext der Firmware
// (github.com/meshcore-dev/MeshCore, examples/companion_radio/MyMesh.cpp, Stand 0ec9083): ein Befehl, eine Antwort,
// Meldungen ab 0x80 dazwischen, Nachrichten liegen in einer Warteschlange und werden nach der Meldung 0x83 abgeholt.
//
// Im Test:      import { McAttrappe } from '../../tools/meshcore_demo.mjs'  und direkt mit dem Kern verbinden.
// Als Dienst:   node --no-warnings tools/meshcore_demo.mjs [Port]           TCP auf 127.0.0.1, Vorgabe Port 5000.
//               Rahmen wie über USB/TCP der Firmware (ArduinoSerialInterface): App → Gerät '<' + Länge (2 Byte LE) + Rahmen,
//               Gerät → App '>' + Länge + Rahmen. Damit lassen sich auch meshcore.js und meshcore_py dagegen prüfen.
// Erfundene Personen antworten von selbst, damit man Empfang und Zustellhaken sieht.
import net from 'node:net';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { antwort as baue, liesBefehl, hex, B, KONTAKT_ART, TEXT_ART, TEXT_MAX_BYTES, PFAD_UNBEKANNT, OEFFENTLICH_SCHLUESSEL, RAHMEN_MAX } from '../app/src/mesh/mcproto.js';
import { utf8 } from '../app/src/mesh/utf8.js';

/** Fester Schlüssel aus einem Namen (nur für die Attrappe; echte Schlüssel sind Ed25519) */
export const schluesselAus = (name) => new Uint8Array(crypto.createHash('sha256').update('meshpresso-demo:' + name).digest());
const gleich = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const sekunden = () => Math.floor(Date.now() / 1000);

export class McAttrappe {
  /** sende(Uint8Array): Rahmen an die App. kontakte: [{ name, kontaktArt, pfadLaenge, bestaetigtAb, antwortet, snr }]
   *  bestaetigtAb: ab welchem Versuch (0, 1, 2 …) der Empfänger bestätigt; null = nie. nurFlut: bestätigt nur, wenn als Flut gesendet. */
  constructor({ sende = () => {}, name = 'Max', kontakte = [], kanaele = [{ name: 'Public', schluessel: OEFFENTLICH_SCHLUESSEL }], kanalPlaetze = 8, kontaktPlaetze = 350,
    frist = 4000, laufzeit = 900, antwortNach = 2500, vonHand = false, stumm = false } = {}) {
    this.sende = sende; this.name = name; this.schluessel = schluesselAus(name);
    this.kanalPlaetze = kanalPlaetze; this.kontaktPlaetze = kontaktPlaetze;
    this.frist = frist; this.laufzeit = laufzeit; this.antwortNach = antwortNach; this.vonHand = vonHand;
    this.stumm = stumm;          // true: beantwortet nichts (wie während der PIN-Abfrage)
    this.kontakte = [];
    for (const k of kontakte) this.neuerKontakt(k);
    this.kanaele = Array.from({ length: kanalPlaetze }, (_, i) => (kanaele[i] ? { name: kanaele[i].name, schluessel: Uint8Array.from(kanaele[i].schluessel) } : { name: '', schluessel: new Uint8Array(16) }));
    this.warteschlange = [];     // wie offline_queue: fertige Rahmen, die die App abholt
    this.befehle = [];           // alles, was die App geschickt hat (gelesen), für Tests
    this.uhr = 0; this.appStand = 0; this.weiterleiten = false;
    this.funk = { freq: 869618, bw: 62500, sf: 8, cr: 8 };
    this.sendeSek = 3; this.empfangSek = 40;
    this.zaehler = 0; this.timer = new Set();
  }
  neuerKontakt({ name, kontaktArt = KONTAKT_ART.CHAT, pfadLaenge = PFAD_UNBEKANNT, bestaetigtAb = 0, nurFlut = false, antwortet = false, snr = 6, lat = 0, lon = 0, schluessel = null }) {
    const k = { name, schluessel: schluessel || schluesselAus(name), kontaktArt, flags: 0, pfadLaenge, pfad: new Uint8Array(64), letztesAdvert: sekunden() - 300, lat, lon,
      geaendert: sekunden() - 300 + this.kontakte.length, bestaetigtAb, nurFlut, antwortet, snr };
    this.kontakte.push(k); return k;
  }
  spaeter(ms, fn) { const t = setTimeout(() => { this.timer.delete(t); fn(); }, ms); this.timer.add(t); }
  stopp() { for (const t of this.timer) clearTimeout(t); this.timer.clear(); }
  finde(anfang) { return this.kontakte.find((k) => gleich(k.schluessel.subarray(0, anfang.length), anfang)); }

  /** Eine Nachricht kommt per Funk an: in die Warteschlange, dazu die Meldung 0x83 (queueMessage / onChannelMessageRecv) */
  empfangeDirekt(kontakt, text, { snr = kontakt.snr, pfadLaenge = 0, zeit = sekunden(), textArt = TEXT_ART.NORMAL } = {}) {
    this.warteschlange.push(baue.direkt({ snr, praefix: kontakt.schluessel.subarray(0, 6), pfadLaenge, textArt, zeit, text }));
    this.sende(baue.nachrichtWartet());
  }
  empfangeKanal(platz, absender, text, { snr = 4, pfadLaenge = 1, zeit = sekunden() } = {}) {
    this.warteschlange.push(baue.kanal({ snr, platz, pfadLaenge, zeit, text: absender + ': ' + text }));
    this.sende(baue.nachrichtWartet());
  }
  /** Ein Advert kommt direkt (ohne Zwischenstation) an: Rohpaket-Meldung 0x88 und Meldung „Advert“ 0x80 */
  hoereAdvert(kontakt, { snr = kontakt.snr, rssi = -95 } = {}) {
    // Funkpaket: Kopf (Weg 1 = Flut, Art 4 = Advert), Pfadlänge 0, dann Schlüssel, Zeit, Signatur (64), Daten
    const paket = new Uint8Array(2 + 32 + 4 + 64 + 2); paket[0] = (4 << 2) | 1; paket[1] = 0; paket.set(kontakt.schluessel, 2);
    this.sende(baue.rohpaket({ snr, rssi, paket }));
    kontakt.geaendert = sekunden(); kontakt.letztesAdvert = sekunden();
    this.sende(baue.advert(kontakt.schluessel));
  }

  /** Ein Befehl der App (ein Rahmen) */
  empfange(bytes) {
    if (bytes.length > RAHMEN_MAX) return; // SerialBLEInterface::onWrite verwirft zu große Rahmen
    const b = liesBefehl(bytes); this.befehle.push(b);
    if (this.stumm) return;
    const s = (r) => this.sende(r);
    switch (b.code) {
      case B.GERAET: this.appStand = b.stand; s(baue.geraet({ kontaktPlaetze: this.kontaktPlaetze, kanalPlaetze: this.kanalPlaetze, weiterleiten: this.weiterleiten, pin: 123456 })); break;
      case B.APP_START: s(baue.selbst({ schluessel: this.schluessel, name: this.name, vonHand: this.vonHand ? 1 : 0, ...this.funk })); break;
      case B.UHR_LESEN: s(baue.uhrzeit(this.uhr || sekunden())); break;
      case B.UHR_STELLEN: if (b.sekunden >= this.uhr) { this.uhr = b.sekunden; s(baue.ok()); } else s(baue.fehler(6)); break; // nur vorwärts
      case B.KONTAKTE: {
        s(baue.kontakteStart(this.kontakte.length)); // Gesamtzahl, nicht die gefilterte
        let stand = 0;
        for (const k of this.kontakte) if (k.geaendert > b.seit) { s(baue.kontakt(k)); if (k.geaendert > stand) stand = k.geaendert; }
        s(baue.kontakteEnde(stand));
        break;
      }
      case B.KONTAKT_HOLEN: { const k = this.finde(b.schluessel); s(k ? baue.kontakt(k) : baue.fehler(2)); break; }
      case B.KONTAKT_SETZEN: {
        const k = this.finde(b.schluessel);
        if (k) Object.assign(k, { name: b.name, kontaktArt: b.kontaktArt, flags: b.flags, pfadLaenge: b.pfadLaenge, geaendert: sekunden() });
        else if (this.kontakte.length >= this.kontaktPlaetze) { s(baue.fehler(3)); break; }
        else this.neuerKontakt({ name: b.name, kontaktArt: b.kontaktArt, pfadLaenge: b.pfadLaenge, schluessel: b.schluessel });
        s(baue.ok());
        break;
      }
      case B.KONTAKT_LOESCHEN: { const k = this.finde(b.schluessel); if (k) { this.kontakte.splice(this.kontakte.indexOf(k), 1); s(baue.ok()); } else s(baue.fehler(2)); break; }
      case B.PFAD_ZURUECK: { const k = this.finde(b.schluessel); if (k) { k.pfadLaenge = PFAD_UNBEKANNT; s(baue.ok()); } else s(baue.fehler(2)); break; }
      case B.KANAL_LESEN: s(b.platz < this.kanalPlaetze ? baue.kanalInfo({ platz: b.platz, ...this.kanaele[b.platz] }) : baue.fehler(2)); break;
      case B.KANAL_SETZEN:
        if (b.schluessel.length >= 32) s(baue.fehler(1));        // 256-Bit-Schlüssel: „not supported (yet)“
        else if (b.schluessel.length < 16) break;                 // zu kurz: die Firmware antwortet gar nicht
        else if (b.platz >= this.kanalPlaetze) s(baue.fehler(2));
        else { this.kanaele[b.platz] = { name: b.name, schluessel: b.schluessel.slice(0, 16) }; s(baue.ok()); }
        break;
      case B.DIREKT_TEXT: this.sendeDirekt(b); break;
      case B.KANAL_TEXT: this.sendeKanal(b); break;
      case B.NAECHSTE_NACHRICHT: s(this.warteschlange.length ? this.warteschlange.shift() : baue.keineWeiteren()); break;
      case B.ADVERT: s(baue.ok()); break;
      case B.STATISTIK: if (b.unterart === 1) s(baue.funkwerte({ rauschen: -112, rssi: -93, snr: 5.5, sendeSek: this.sendeSek, empfangSek: this.empfangSek })); else s(baue.fehler(6)); break;
      case B.FUNK_SETZEN:
        if (b.freq >= 150000 && b.freq <= 2500000 && b.sf >= 5 && b.sf <= 12 && b.cr >= 5 && b.cr <= 8 && b.bw >= 7000 && b.bw <= 500000) {
          this.funk = { freq: b.freq, bw: b.bw, sf: b.sf, cr: b.cr }; this.weiterleiten = !!b.weiterleiten; s(baue.ok());
        } else s(baue.fehler(6));
        break;
      default: s(baue.fehler(1));
    }
  }

  /** CMD_SEND_TXT_MSG: unbekannter Empfänger → Fehler 2, sonst „gesendet“ mit Bestätigungscode und Frist; die
   *  Bestätigung (Meldung 0x82) kommt später oder nie. Die Firmware wiederholt nicht. */
  sendeDirekt(b) {
    const k = this.finde(b.praefix);
    if (!k) { this.sende(baue.fehler(2)); return; }
    if (b.textArt !== TEXT_ART.NORMAL) { this.sende(baue.fehler(1)); return; }
    if (utf8(b.text).length > TEXT_MAX_BYTES) { this.sende(baue.fehler(3)); return; } // composeMsgPacket gibt NULL zurück → ERR_CODE_TABLE_FULL
    const flut = k.pfadLaenge === PFAD_UNBEKANNT;
    // Der echte Code ist ein SHA-256-Anfang über Zeit, Versuch, Text und eigenen Schlüssel – hier genügt: je Versuch ein anderer
    const code = new Uint8Array(crypto.createHash('sha256').update(String(b.zeit) + ':' + (b.versuch & 3) + ':' + b.text + ':' + (++this.zaehler)).digest().subarray(0, 4));
    this.sendeSek += 1;
    this.sende(baue.gesendet({ flut, bestaetigung: code, frist: this.frist }));
    const kommtAn = k.bestaetigtAb !== null && b.versuch >= k.bestaetigtAb && (!k.nurFlut || flut);
    if (!kommtAn) return;
    this.spaeter(this.laufzeit, () => {
      this.sende(baue.zugestellt({ bestaetigung: code, laufzeit: this.laufzeit }));
      if (flut) { k.pfadLaenge = 0; this.sende(baue.pfad(k.schluessel)); } // Rückweg gelernt (onContactPathUpdated)
    });
    if (k.antwortet) this.spaeter(this.antwortNach, () => this.empfangeDirekt(k, ANTWORTEN[this.zaehler % ANTWORTEN.length]));
  }
  /** CMD_SEND_CHANNEL_TXT_MSG: OK oder Fehler 2 (Platz gibt es nicht). Keine Bestätigung. */
  sendeKanal(b) {
    if (b.textArt !== TEXT_ART.NORMAL) { this.sende(baue.fehler(1)); return; }
    if (b.platz >= this.kanalPlaetze) { this.sende(baue.fehler(2)); return; }
    this.sendeSek += 1;
    this.letzteKanalnachricht = { platz: b.platz, zeit: b.zeit, text: this.name + ': ' + b.text }; // so geht sie über Funk (sendGroupMessage)
    this.sende(baue.ok());
    const k = this.kontakte.find((x) => x.antwortet);
    if (k) this.spaeter(this.antwortNach, () => this.empfangeKanal(b.platz, k.name, ANTWORTEN[++this.zaehler % ANTWORTEN.length]));
  }
}

const ANTWORTEN = ['Angekommen 👍', 'Danke, hab ich gelesen.', 'Alles klar, bis gleich!', 'Hier ist alles ruhig 🙂'];

/** Vorführgerät mit erfundenen Personen und Verlauf (wie tools/store_demo.mjs für Meshtastic) */
export function vorfuehrGeraet(sende) {
  const g = new McAttrappe({ sende, name: 'Max', kanalPlaetze: 40, kanaele: [{ name: 'Public', schluessel: OEFFENTLICH_SCHLUESSEL }, { name: 'Familie', schluessel: new Uint8Array(16).fill(7) }],
    kontakte: [
      { name: 'Anna', antwortet: true, pfadLaenge: 0, snr: 2 },
      { name: 'Ben', antwortet: true, pfadLaenge: 0, snr: 6.5 },
      { name: 'Opa Klaus', antwortet: true, pfadLaenge: 1, snr: -3 },
      { name: 'Hütte Seeblick', bestaetigtAb: null, snr: -4.25 },                    // nicht erreichbar: drei Versuche, dann Fehler
      { name: 'Relais Kirchturm', kontaktArt: KONTAKT_ART.REPEATER, pfadLaenge: 0 }, // erscheint nicht in der Knotenliste
    ] });
  const [anna, ben, opa] = g.kontakte; const vor = (min) => sekunden() - min * 60;
  const kanal = (platz, wer, text, min) => g.warteschlange.push(baue.kanal({ snr: 5, platz, pfadLaenge: 1, zeit: vor(min), text: wer + ': ' + text }));
  const direkt = (k, text, min) => g.warteschlange.push(baue.direkt({ snr: k.snr, praefix: k.schluessel.subarray(0, 6), pfadLaenge: 0, zeit: vor(min), text }));
  kanal(1, 'Opa Klaus', 'Strom ist im ganzen Dorf weg. Bei euch auch?', 52);
  kanal(1, 'Anna', 'Ja, seit halb sieben. Handy hat auch kein Netz.', 49);
  kanal(1, 'Ben', 'Ich bin bei der Hütte, hier läuft alles über Funk 📻', 45);
  kanal(1, 'Anna', 'Wir kommen um 17 Uhr vorbei und bringen Suppe mit 🍲', 12);
  direkt(ben, 'Bin oben angekommen, 8 km bis zum Tal. Signal ist top!', 95);
  direkt(anna, 'Bist du gut angekommen?', 20);
  direkt(opa, 'Danke fürs Nachschauen, hier ist alles in Ordnung.', 60);
  kanal(0, 'Hütte Seeblick', 'Heute geöffnet bis 18 Uhr, Kaffee und Kuchen ☕', 140);
  return g;
}

// ---- Als Dienst: TCP mit den Rahmen der seriellen Schnittstelle ------------------------------------------------------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] || process.env.MC_DEMO_PORT || 5000);
  const server = net.createServer((sock) => {
    const g = vorfuehrGeraet((r) => { if (!sock.destroyed) sock.write(Buffer.concat([Buffer.from([0x3e, r.length & 255, r.length >> 8]), Buffer.from(r)])); });
    let puf = Buffer.alloc(0);
    console.log('App verbunden');
    sock.on('data', (d) => {
      puf = Buffer.concat([puf, d]);
      for (;;) {
        const a = puf.indexOf(0x3c); if (a < 0) { puf = Buffer.alloc(0); break; }
        if (puf.length < a + 3) { puf = puf.subarray(a); break; }
        const l = puf.readUInt16LE(a + 1); if (puf.length < a + 3 + l) { puf = puf.subarray(a); break; }
        const rahmen = new Uint8Array(puf.subarray(a + 3, a + 3 + l)); puf = puf.subarray(a + 3 + l);
        try { g.empfange(rahmen); } catch (e) { console.log('Befehl nicht lesbar (' + hex(rahmen) + '): ' + e.message); }
      }
    });
    // Funklage: Ben und das Relais regelmäßig direkt hören
    const lage = () => { g.hoereAdvert(g.kontakte[1], { rssi: -92 }); g.hoereAdvert(g.kontakte[4], { snr: -4.25, rssi: -114 }); };
    const takt = setInterval(lage, 60 * 1000); setTimeout(lage, 1500);
    const ende = () => { clearInterval(takt); g.stopp(); console.log('App getrennt'); };
    sock.on('close', ende); sock.on('error', () => {});
  });
  server.listen(port, '127.0.0.1', () => console.log('Nachgebautes MeshCore-Funkgerät auf 127.0.0.1:' + port));
}
