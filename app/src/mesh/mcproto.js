// MeshCore-Rahmen (Companion-Protokoll) lesen und schreiben. Eigene Umsetzung ohne Fremdbibliothek, wie proto.js.
// Referenz ist der Quelltext der Companion-Firmware (github.com/meshcore-dev/MeshCore, Stand 0ec9083 vom 10.12.2026,
// v1.19.0, Protokollstand 14): examples/companion_radio/MyMesh.cpp, src/helpers/BaseChatMesh.cpp, src/Packet.cpp.
// Ein Rahmen = ein Bluetooth-Schreibvorgang bzw. eine Benachrichtigung, höchstens 176 Byte. Byte 0 ist der Code,
// danach feste Felder, Zahlen Little-Endian, Text UTF-8 ohne Längenfeld (bis zum Rahmenende).
//   befehl.*      baut Rahmen App → Funkgerät          liesBefehl()   liest sie (für das nachgebaute Funkgerät)
//   antwort.*     baut Rahmen Funkgerät → App          liesAntwort()  liest sie (für den Kern)
import { utf8, utf8Text, ausBase64 } from './utf8.js';

export const RAHMEN_MAX = 176;      // MAX_FRAME_SIZE, src/helpers/BaseSerialInterface.h
export const TEXT_MAX_BYTES = 160;  // MAX_TEXT_LEN = 10 * CIPHER_BLOCK_SIZE, src/helpers/BaseChatMesh.h; im Kanal samt „Name: “
export const NAME_BYTES = 32;       // feste Namensfelder, mit Nullbyte am Ende → höchstens 31 Byte Text
export const PFAD_BYTES = 64;       // MAX_PATH_SIZE, src/MeshCore.h
export const PFAD_UNBEKANNT = 0xff; // OUT_PATH_UNKNOWN: kein Weg bekannt, die Firmware sendet als Flut
/** Stand des Protokolls, den die App dem Gerät nennt. Ab 3 liefert die Firmware Nachrichten mit SNR (Codes 16 und 17). */
export const APP_STAND = 3;
/** Schlüssel des öffentlichen Kanals „Public“ (PUBLIC_GROUP_PSK in MyMesh.cpp), allgemein bekannt. */
export const OEFFENTLICH_SCHLUESSEL = ausBase64('izOH6cXN6mrJ5e26oRXNcg==');

/** Befehle App → Funkgerät (CMD_* in MyMesh.cpp) */
export const B = { APP_START: 1, DIREKT_TEXT: 2, KANAL_TEXT: 3, KONTAKTE: 4, UHR_LESEN: 5, UHR_STELLEN: 6, ADVERT: 7, KONTAKT_SETZEN: 9,
  NAECHSTE_NACHRICHT: 10, FUNK_SETZEN: 11, PFAD_ZURUECK: 13, KONTAKT_LOESCHEN: 15, GERAET: 22, KONTAKT_HOLEN: 30, KANAL_LESEN: 31,
  KANAL_SETZEN: 32, STATISTIK: 56 };
/** Antworten Funkgerät → App (RESP_CODE_*) */
export const A = { OK: 0, FEHLER: 1, KONTAKTE_START: 2, KONTAKT: 3, KONTAKTE_ENDE: 4, SELBST: 5, GESENDET: 6, DIREKT_ALT: 7, KANAL_ALT: 8,
  UHRZEIT: 9, KEINE_WEITEREN: 10, GERAET: 13, DIREKT: 16, KANAL: 17, KANAL_INFO: 18, STATISTIK: 24, KANAL_DATEN: 27 };
/** Meldungen ohne Anfrage (PUSH_CODE_*), kommen jederzeit dazwischen */
export const M = { ADVERT: 0x80, PFAD: 0x81, ZUGESTELLT: 0x82, NACHRICHT_WARTET: 0x83, ROHPAKET: 0x88, NEUER_ADVERT: 0x8a,
  KONTAKT_GELOESCHT: 0x8f, KONTAKTE_VOLL: 0x90 };
/** Fehlercodes (ERR_CODE_*) in Klartext */
export const FEHLERTEXT = { 1: 'vom Funkgerät nicht unterstützt', 2: 'nicht gefunden', 3: 'Speicher des Funkgeräts voll', 4: 'Funkgerät ist beschäftigt',
  5: 'Speicherfehler im Funkgerät', 6: 'ungültiger Wert' };
/** Arten von Kontakten (ADV_TYPE_*, src/helpers/AdvertDataHelpers.h) */
export const KONTAKT_ART = { KEINE: 0, CHAT: 1, REPEATER: 2, RAUM: 3, SENSOR: 4 };
/** Arten von Text (TXT_TYPE_*, src/helpers/TxtDataHelpers.h) */
export const TEXT_ART = { NORMAL: 0, CLI_DATEN: 1, SIGNIERT: 2, CLI_BEFEHL: 3 };
const STAT_FUNK = 1; // STATS_TYPE_RADIO

// ---- Hilfen ----------------------------------------------------------------------------------------------------------
const HEX = '0123456789abcdef';
export function hex(b) { let s = ''; for (let i = 0; i < b.length; i++) s += HEX[b[i] >> 4] + HEX[b[i] & 15]; return s; }
export function ausHex(s) {
  const t = String(s || ''); if (t.length % 2 || /[^0-9a-fA-F]/.test(t)) throw new Error('Hex-Text unlesbar');
  const aus = new Uint8Array(t.length / 2);
  for (let i = 0; i < aus.length; i++) aus[i] = parseInt(t.substr(i * 2, 2), 16);
  return aus;
}
/** Text auf höchstens max Byte kürzen, ohne ein Zeichen zu zerschneiden */
export function utf8Gekuerzt(text, max) {
  const b = utf8(text); if (b.length <= max) return b;
  let n = max; while (n > 0 && (b[n] & 0xc0) === 0x80) n--; // nicht mitten in einer Folge enden
  return b.subarray(0, n);
}

class Schreiber {
  constructor(code) { this.b = [code & 255]; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  u32(v) { const x = Number(v) >>> 0; this.b.push(x & 255, (x >>> 8) & 255, (x >>> 16) & 255, x >>> 24); return this; }
  i32(v) { return this.u32(Number(v) | 0); }
  bytes(a, laenge) {
    if (laenge !== undefined && (!a || a.length !== laenge)) throw new Error('Feld braucht ' + laenge + ' Byte, hat ' + (a ? a.length : 0));
    for (let i = 0; i < a.length; i++) this.b.push(a[i]); return this;
  }
  /** festes Textfeld, mit Nullen aufgefüllt, letztes Byte immer 0 */
  fest(text, laenge) { const t = utf8Gekuerzt(text || '', laenge - 1); for (let i = 0; i < laenge; i++) this.b.push(i < t.length ? t[i] : 0); return this; }
  text(t) { return this.bytes(utf8(t || '')); }
  fertig() {
    if (this.b.length > RAHMEN_MAX) throw new Error('Rahmen zu lang (' + this.b.length + ' von ' + RAHMEN_MAX + ' Byte)');
    return Uint8Array.from(this.b);
  }
}

class Leser {
  constructor(b) { this.b = b; this.i = 1; }
  rest() { return this.b.length - this.i; }
  nimm(n) { if (this.i + n > this.b.length) throw new Error('Rahmen zu kurz (Code ' + this.b[0] + ', ' + this.b.length + ' Byte)'); this.i += n; return this.i - n; }
  u8() { return this.b[this.nimm(1)]; }
  i8() { const v = this.u8(); return v > 127 ? v - 256 : v; }
  u16() { const p = this.nimm(2); return this.b[p] | (this.b[p + 1] << 8); }
  i16() { const v = this.u16(); return v > 32767 ? v - 65536 : v; }
  u32() { const p = this.nimm(4); return (this.b[p] | (this.b[p + 1] << 8) | (this.b[p + 2] << 16) | (this.b[p + 3] << 24)) >>> 0; }
  i32() { return this.u32() | 0; }
  bytes(n) { const p = this.nimm(n); return this.b.slice(p, p + n); }
  /** festes Textfeld: Text bis zum ersten Nullbyte */
  fest(n) { const f = this.bytes(n); let e = f.indexOf(0); if (e < 0) e = n; return utf8Text(f.subarray(0, e)); }
  /** Text bis zum Rahmenende (ein Nullbyte beendet ihn vorzeitig) */
  text() { const f = this.bytes(this.rest()); let e = f.indexOf(0); if (e < 0) e = f.length; return utf8Text(f.subarray(0, e)); }
}

/** Kontaktnummer der App: die ersten 6 Byte des öffentlichen Schlüssels als Zahl (48 Bit, in JavaScript genau darstellbar).
 *  Dieselben 6 Byte nennt die Firmware als Absender einer Direktnachricht und erwartet sie als Empfänger. */
export function nummerAus(schluessel) {
  if (!schluessel || schluessel.length < 6) throw new Error('Schlüssel zu kurz');
  let n = 0; for (let i = 0; i < 6; i++) n = n * 256 + schluessel[i];
  return n;
}
/** Kennung zur Anzeige: Schlüsselanfang als 12 Hex-Zeichen */
export const kennungAus = (num) => Math.floor(Number(num) || 0).toString(16).padStart(12, '0');

// ---- Befehle App → Funkgerät -------------------------------------------------------------------------------------------
export const befehl = {
  /** CMD_APP_START: Byte 1–7 reserviert, ab Byte 8 der Name der App (MyMesh.cpp, handleCmdFrame, „len >= 8“) */
  appStart: (name = 'Meshpresso') => new Schreiber(B.APP_START).u8(1).bytes(new Uint8Array(6)).text(name).fertig(),
  /** CMD_DEVICE_QUERY + Protokollstand der App */
  geraet: (stand = APP_STAND) => new Schreiber(B.GERAET).u8(stand).fertig(),
  uhrLesen: () => new Schreiber(B.UHR_LESEN).fertig(),
  /** CMD_SET_DEVICE_TIME: Sekunden seit 1970; die Firmware stellt nur vorwärts, sonst Fehler 6 */
  uhrStellen: (sekunden) => new Schreiber(B.UHR_STELLEN).u32(sekunden).fertig(),
  /** CMD_GET_CONTACTS, wahlweise nur Kontakte, die seit „seit“ (lastmod) geändert wurden */
  kontakte: (seit = 0) => (seit ? new Schreiber(B.KONTAKTE).u32(seit) : new Schreiber(B.KONTAKTE)).fertig(),
  kontaktHolen: (schluessel) => new Schreiber(B.KONTAKT_HOLEN).bytes(schluessel, 32).fertig(),
  /** CMD_ADD_UPDATE_CONTACT, gleiches Format wie der Kontakt-Rahmen (updateContactFromFrame) */
  kontaktSetzen: ({ schluessel, kontaktArt = KONTAKT_ART.CHAT, flags = 0, pfadLaenge = PFAD_UNBEKANNT, pfad = new Uint8Array(PFAD_BYTES), name = '', letztesAdvert = 0, lat = 0, lon = 0 }) =>
    new Schreiber(B.KONTAKT_SETZEN).bytes(schluessel, 32).u8(kontaktArt).u8(flags).u8(pfadLaenge).bytes(pfad, PFAD_BYTES).fest(name, NAME_BYTES).u32(letztesAdvert).i32(lat).i32(lon).fertig(),
  kontaktLoeschen: (schluessel) => new Schreiber(B.KONTAKT_LOESCHEN).bytes(schluessel, 32).fertig(),
  /** CMD_RESET_PATH: gelernten Weg vergessen, die nächste Nachricht geht als Flut */
  pfadZurueck: (schluessel) => new Schreiber(B.PFAD_ZURUECK).bytes(schluessel, 32).fertig(),
  kanalLesen: (platz) => new Schreiber(B.KANAL_LESEN).u8(platz).fertig(),
  /** CMD_SET_CHANNEL: Name (32 Byte) + Schlüssel (16 Byte); längere Schlüssel lehnt die Firmware ab */
  kanalSetzen: (platz, name, schluessel) => new Schreiber(B.KANAL_SETZEN).u8(platz).fest(name, NAME_BYTES).bytes(schluessel, 16).fertig(),
  /** CMD_SEND_TXT_MSG: Art, Versuch, Zeit, 6 Byte Schlüsselanfang, Text */
  direktText: ({ art = TEXT_ART.NORMAL, versuch = 0, zeit, praefix, text }) => {
    const t = utf8(text); if (t.length > TEXT_MAX_BYTES) throw new Error('Text zu lang (' + t.length + ' von ' + TEXT_MAX_BYTES + ' Byte)');
    return new Schreiber(B.DIREKT_TEXT).u8(art).u8(versuch).u32(zeit).bytes(praefix, 6).bytes(t).fertig();
  },
  /** CMD_SEND_CHANNEL_TXT_MSG: Art (immer 0), Platz, Zeit, Text. Die Firmware setzt „Name: “ davor. */
  kanalText: ({ platz, zeit, text }) => {
    const t = utf8(text); if (t.length > TEXT_MAX_BYTES) throw new Error('Text zu lang (' + t.length + ' von ' + TEXT_MAX_BYTES + ' Byte)');
    return new Schreiber(B.KANAL_TEXT).u8(TEXT_ART.NORMAL).u8(platz).u32(zeit).bytes(t).fertig();
  },
  /** CMD_SYNC_NEXT_MESSAGE: nächste wartende Nachricht abholen */
  naechsteNachricht: () => new Schreiber(B.NAECHSTE_NACHRICHT).fertig(),
  /** CMD_SEND_SELF_ADVERT: eigenes Advert senden, flut = durchs ganze Netz, sonst nur an direkte Nachbarn */
  advert: (flut = false) => (flut ? new Schreiber(B.ADVERT).u8(1) : new Schreiber(B.ADVERT)).fertig(),
  /** CMD_GET_STATS, Unterart 1 = Funk */
  funkwerte: () => new Schreiber(B.STATISTIK).u8(STAT_FUNK).fertig(),
  /** CMD_SET_RADIO_PARAMS: Frequenz in kHz, Bandbreite in Hz, SF, CR. Fehlt „weiterleiten“, schaltet die Firmware
   *  das Weiterleiten (Repeat) aus – deshalb den gelesenen Wert mitgeben. */
  funkSetzen: ({ freq, bw, sf, cr, weiterleiten }) => {
    const s = new Schreiber(B.FUNK_SETZEN).u32(freq).u32(bw).u8(sf).u8(cr);
    if (weiterleiten !== undefined) s.u8(weiterleiten ? 1 : 0);
    return s.fertig();
  },
};

/** Liest einen Befehl (für das nachgebaute Funkgerät und die Tests). */
export function liesBefehl(bytes) {
  if (!bytes || !bytes.length) throw new Error('leerer Rahmen');
  const l = new Leser(bytes); const code = bytes[0];
  switch (code) {
    case B.APP_START: l.nimm(7); return { code, art: 'appStart', name: l.text() };
    case B.GERAET: return { code, art: 'geraet', stand: l.u8() };
    case B.UHR_LESEN: return { code, art: 'uhrLesen' };
    case B.UHR_STELLEN: return { code, art: 'uhrStellen', sekunden: l.u32() };
    case B.KONTAKTE: return { code, art: 'kontakte', seit: l.rest() >= 4 ? l.u32() : 0 };
    case B.KONTAKT_HOLEN: return { code, art: 'kontaktHolen', schluessel: l.bytes(32) };
    case B.KONTAKT_SETZEN: return { code, art: 'kontaktSetzen', ...liesKontakt(l, false) };
    case B.KONTAKT_LOESCHEN: return { code, art: 'kontaktLoeschen', schluessel: l.bytes(32) };
    case B.PFAD_ZURUECK: return { code, art: 'pfadZurueck', schluessel: l.bytes(32) };
    case B.KANAL_LESEN: return { code, art: 'kanalLesen', platz: l.u8() };
    case B.KANAL_SETZEN: return { code, art: 'kanalSetzen', platz: l.u8(), name: l.fest(NAME_BYTES), schluessel: l.bytes(l.rest()) };
    case B.DIREKT_TEXT: return { code, art: 'direktText', textArt: l.u8(), versuch: l.u8(), zeit: l.u32(), praefix: l.bytes(6), text: l.text() };
    case B.KANAL_TEXT: return { code, art: 'kanalText', textArt: l.u8(), platz: l.u8(), zeit: l.u32(), text: l.text() };
    case B.NAECHSTE_NACHRICHT: return { code, art: 'naechsteNachricht' };
    case B.ADVERT: return { code, art: 'advert', flut: l.rest() >= 1 && l.u8() === 1 };
    case B.STATISTIK: return { code, art: 'statistik', unterart: l.u8() };
    case B.FUNK_SETZEN: { const r = { code, art: 'funkSetzen', freq: l.u32(), bw: l.u32(), sf: l.u8(), cr: l.u8() }; if (l.rest()) r.weiterleiten = l.u8() !== 0; return r; }
    default: return { code, art: 'unbekannt' };
  }
}

// ---- Antworten und Meldungen Funkgerät → App ---------------------------------------------------------------------------
/** Kontakt-Datensatz wie in writeContactRespFrame: Schlüssel, Art, Flags, Pfadlänge, Pfad (64), Name (32),
 *  letztes Advert, Breite, Länge, zuletzt geändert. Im Befehl „Kontakt setzen“ dürfen die letzten Felder fehlen. */
function liesKontakt(l, vollstaendig) {
  const schluessel = l.bytes(32);
  const k = { schluessel, num: nummerAus(schluessel), kontaktArt: l.u8(), flags: l.u8(), pfadLaenge: l.u8(), pfad: l.bytes(PFAD_BYTES), name: l.fest(NAME_BYTES), letztesAdvert: l.u32(), lat: 0, lon: 0, geaendert: 0 };
  if (vollstaendig || l.rest() >= 8) { k.lat = l.i32(); k.lon = l.i32(); }
  if (vollstaendig || l.rest() >= 4) k.geaendert = l.u32();
  return k;
}
function schreibeKontakt(code, k) {
  return new Schreiber(code).bytes(k.schluessel, 32).u8(k.kontaktArt === undefined ? KONTAKT_ART.CHAT : k.kontaktArt).u8(k.flags || 0)
    .u8(k.pfadLaenge === undefined ? PFAD_UNBEKANNT : k.pfadLaenge).bytes(k.pfad || new Uint8Array(PFAD_BYTES), PFAD_BYTES).fest(k.name || '', NAME_BYTES)
    .u32(k.letztesAdvert || 0).i32(k.lat || 0).i32(k.lon || 0).u32(k.geaendert || 0).fertig();
}

export const antwort = {
  ok: () => new Schreiber(A.OK).fertig(),
  fehler: (grund) => new Schreiber(A.FEHLER).u8(grund).fertig(),
  /** RESP_CODE_DEVICE_INFO: Stand, Kontaktplätze / 2, Kanalplätze, PIN, Baudatum (12), Modell (40), Version (20), Weiterleiten, Pfad-Hash-Art */
  geraet: ({ stand = 14, kontaktPlaetze = 350, kanalPlaetze = 40, pin = 0, baudatum = '3 Dec 2026', modell = 'Heltec V3', version = 'v1.19.0', weiterleiten = false, pfadHash = 0 }) =>
    new Schreiber(A.GERAET).u8(stand).u8(Math.floor(kontaktPlaetze / 2)).u8(kanalPlaetze).u32(pin).fest(baudatum, 12).fest(modell, 40).fest(version, 20).u8(weiterleiten ? 1 : 0).u8(pfadHash).fertig(),
  /** RESP_CODE_SELF_INFO: Art, Sendeleistung, Höchstleistung, Schlüssel, Breite, Länge, 3 Einstellbytes, Kontakte von Hand,
   *  Frequenz (kHz), Bandbreite (Hz), SF, CR, Name */
  selbst: ({ schluessel, name, leistung = 22, maxLeistung = 22, lat = 0, lon = 0, vonHand = 0, freq = 869618, bw = 62500, sf = 8, cr = 8 }) =>
    new Schreiber(A.SELBST).u8(KONTAKT_ART.CHAT).u8(leistung).u8(maxLeistung).bytes(schluessel, 32).i32(lat).i32(lon).u8(0).u8(0).u8(0).u8(vonHand).u32(freq).u32(bw).u8(sf).u8(cr).text(name).fertig(),
  uhrzeit: (sekunden) => new Schreiber(A.UHRZEIT).u32(sekunden).fertig(),
  kontakteStart: (anzahl) => new Schreiber(A.KONTAKTE_START).u32(anzahl).fertig(),
  kontakt: (k) => schreibeKontakt(A.KONTAKT, k),
  kontakteEnde: (stand) => new Schreiber(A.KONTAKTE_ENDE).u32(stand).fertig(),
  /** RESP_CODE_SENT: Flut ja/nein, erwarteter Bestätigungscode (4 Byte), Frist in ms */
  gesendet: ({ flut = false, bestaetigung, frist }) => new Schreiber(A.GESENDET).u8(flut ? 1 : 0).bytes(bestaetigung, 4).u32(frist).fertig(),
  keineWeiteren: () => new Schreiber(A.KEINE_WEITEREN).fertig(),
  /** RESP_CODE_CONTACT_MSG_RECV_V3: SNR × 4, 2 reserviert, 6 Byte Schlüsselanfang, Pfadlänge (0xFF = über gelernten Weg),
   *  Textart, Zeit des Absenders, Text. Der Text wird wie in der Firmware am Rahmenende abgeschnitten. */
  direkt: ({ snr = 0, praefix, pfadLaenge = PFAD_UNBEKANNT, textArt = TEXT_ART.NORMAL, zeit, text }) => {
    const s = new Schreiber(A.DIREKT).u8(Math.round(snr * 4)).u8(0).u8(0).bytes(praefix, 6).u8(pfadLaenge).u8(textArt).u32(zeit);
    return s.bytes(utf8(text).subarray(0, RAHMEN_MAX - s.b.length)).fertig();
  },
  /** RESP_CODE_CHANNEL_MSG_RECV_V3: SNR × 4, 2 reserviert, Platz, Pfadlänge, Textart, Zeit, Text („Name: Nachricht“) */
  kanal: ({ snr = 0, platz, pfadLaenge = 0, zeit, text }) => {
    const s = new Schreiber(A.KANAL).u8(Math.round(snr * 4)).u8(0).u8(0).u8(platz).u8(pfadLaenge).u8(TEXT_ART.NORMAL).u32(zeit);
    return s.bytes(utf8(text).subarray(0, RAHMEN_MAX - s.b.length)).fertig();
  },
  /** RESP_CODE_CHANNEL_INFO: Platz, Name (32), Schlüssel (16) */
  kanalInfo: ({ platz, name = '', schluessel = new Uint8Array(16) }) => new Schreiber(A.KANAL_INFO).u8(platz).fest(name, NAME_BYTES).bytes(schluessel, 16).fertig(),
  /** RESP_CODE_STATS, Unterart Funk: Rauschpegel (dBm), letzter RSSI, letztes SNR × 4, Sendezeit und Empfangszeit in s */
  funkwerte: ({ rauschen = -110, rssi = -90, snr = 0, sendeSek = 0, empfangSek = 0 }) =>
    new Schreiber(A.STATISTIK).u8(STAT_FUNK).u16(rauschen & 0xffff).u8(rssi).u8(Math.round(snr * 4)).u32(sendeSek).u32(empfangSek).fertig(),
  // Meldungen
  advert: (schluessel) => new Schreiber(M.ADVERT).bytes(schluessel, 32).fertig(),
  pfad: (schluessel) => new Schreiber(M.PFAD).bytes(schluessel, 32).fertig(),
  /** PUSH_CODE_SEND_CONFIRMED: Bestätigungscode (4 Byte) + Laufzeit in ms (processAck) */
  zugestellt: ({ bestaetigung, laufzeit = 0 }) => new Schreiber(M.ZUGESTELLT).bytes(bestaetigung, 4).u32(laufzeit).fertig(),
  nachrichtWartet: () => new Schreiber(M.NACHRICHT_WARTET).fertig(),
  neuerAdvert: (k) => schreibeKontakt(M.NEUER_ADVERT, k),
  /** PUSH_CODE_LOG_RX_DATA: SNR × 4, RSSI, rohes Funkpaket (logRxRaw) */
  rohpaket: ({ snr = 0, rssi = -90, paket }) => new Schreiber(M.ROHPAKET).u8(Math.round(snr * 4)).u8(rssi).bytes(paket).fertig(),
  kontaktGeloescht: (schluessel) => new Schreiber(M.KONTAKT_GELOESCHT).bytes(schluessel, 32).fertig(),
  kontakteVoll: () => new Schreiber(M.KONTAKTE_VOLL).fertig(),
};

/** Kopf eines Funkpakets (Packet::readFrom in src/Packet.cpp): Kopfbyte (Bits 0–1 Weg, 2–5 Art), bei Weg 0 und 3 vier Byte
 *  Transportcodes, Pfadlänge (untere 6 Bit = Anzahl Stationen, obere 2 Bit = Byte je Station − 1), Pfad, Nutzlast.
 *  Ein Advert (Art 4) beginnt mit dem öffentlichen Schlüssel des Absenders. hops 0 heißt: direkt vom Absender gehört. */
export function liesFunkpaket(roh) {
  if (!roh || roh.length < 2) return null;
  let i = 0; const kopf = roh[i++]; const weg = kopf & 3, typ = (kopf >> 2) & 15;
  if (weg === 0 || weg === 3) i += 4;
  if (i >= roh.length) return null;
  const pl = roh[i++]; const hops = pl & 63, je = (pl >> 6) + 1;
  if (je === 4 || hops * je > PFAD_BYTES) return null;
  i += hops * je; if (i >= roh.length) return null;
  const p = { flut: weg === 0 || weg === 1, typ, hops, absender: null };
  if (typ === 4 && roh.length - i >= 32) p.absender = roh.slice(i, i + 32);
  return p;
}

const ART_NAME = { [A.OK]: 'ok', [A.FEHLER]: 'fehler', [A.KONTAKTE_START]: 'kontakteStart', [A.KONTAKT]: 'kontakt', [A.KONTAKTE_ENDE]: 'kontakteEnde', [A.SELBST]: 'selbst',
  [A.GESENDET]: 'gesendet', [A.DIREKT_ALT]: 'direkt', [A.KANAL_ALT]: 'kanal', [A.UHRZEIT]: 'uhrzeit', [A.KEINE_WEITEREN]: 'keineWeiteren', [A.GERAET]: 'geraet',
  [A.DIREKT]: 'direkt', [A.KANAL]: 'kanal', [A.KANAL_INFO]: 'kanalInfo', [A.STATISTIK]: 'statistik', [A.KANAL_DATEN]: 'kanalDaten',
  [M.ADVERT]: 'advert', [M.PFAD]: 'pfad', [M.ZUGESTELLT]: 'zugestellt', [M.NACHRICHT_WARTET]: 'nachrichtWartet', [M.ROHPAKET]: 'rohpaket',
  [M.NEUER_ADVERT]: 'neuerAdvert', [M.KONTAKT_GELOESCHT]: 'kontaktGeloescht', [M.KONTAKTE_VOLL]: 'kontakteVoll' };

/** Liest eine Antwort oder Meldung. Ergebnis: { code, art, … }. Unbekannte Codes: art 'unbekannt'. Zu kurze Rahmen werfen. */
export function liesAntwort(bytes) {
  if (!bytes || !bytes.length) throw new Error('leerer Rahmen');
  if (bytes.length > RAHMEN_MAX) throw new Error('Rahmen zu lang (' + bytes.length + ' Byte)');
  const l = new Leser(bytes); const code = bytes[0]; const r = { code, art: ART_NAME[code] || 'unbekannt', meldung: code >= 0x80 };
  switch (code) {
    case A.FEHLER: r.grund = l.rest() ? l.u8() : 0; break;
    case A.KONTAKTE_START: r.anzahl = l.u32(); break;
    case A.KONTAKT: case M.NEUER_ADVERT: Object.assign(r, liesKontakt(l, true)); break;
    case A.KONTAKTE_ENDE: r.stand = l.rest() >= 4 ? l.u32() : 0; break;
    case A.SELBST: {
      r.kontaktArt = l.u8(); r.leistung = l.i8(); r.maxLeistung = l.i8(); r.schluessel = l.bytes(32); r.num = nummerAus(r.schluessel);
      r.lat = l.i32(); r.lon = l.i32(); l.nimm(3); r.vonHand = l.u8();
      r.freq = l.u32(); r.bw = l.u32(); r.sf = l.u8(); r.cr = l.u8(); r.name = l.text();
      break;
    }
    case A.GESENDET: r.flut = l.u8() === 1; r.bestaetigung = hex(l.bytes(4)); r.frist = l.u32(); break;
    case A.UHRZEIT: r.sekunden = l.u32(); break;
    case A.GERAET: {
      r.stand = l.u8();
      if (l.rest() >= 2) { r.kontaktPlaetze = l.u8() * 2; r.kanalPlaetze = l.u8(); }
      if (l.rest() >= 4) l.nimm(4); // Kopplungs-PIN: wird bewusst nicht gelesen
      if (l.rest() >= 12) r.baudatum = l.fest(12);
      if (l.rest() >= 40) r.modell = l.fest(40);
      if (l.rest() >= 20) r.version = l.fest(20);
      if (l.rest() >= 1) r.weiterleiten = l.u8() !== 0;
      if (l.rest() >= 1) r.pfadHash = l.u8();
      break;
    }
    case A.DIREKT: case A.DIREKT_ALT: {
      r.snr = null; if (code === A.DIREKT) { r.snr = l.i8() / 4; l.nimm(2); }
      r.praefix = l.bytes(6); r.num = nummerAus(r.praefix); r.pfadLaenge = l.u8(); r.textArt = l.u8(); r.zeit = l.u32();
      if (r.textArt === TEXT_ART.SIGNIERT) r.unterzeichner = l.bytes(4); // Raum: Schlüsselanfang des Verfassers
      r.text = l.text();
      break;
    }
    case A.KANAL: case A.KANAL_ALT: {
      r.snr = null; if (code === A.KANAL) { r.snr = l.i8() / 4; l.nimm(2); }
      r.platz = l.u8(); r.pfadLaenge = l.u8(); r.textArt = l.u8(); r.zeit = l.u32(); r.text = l.text();
      break;
    }
    case A.KANAL_INFO: r.platz = l.u8(); r.name = l.fest(NAME_BYTES); r.schluessel = l.bytes(16); break;
    case A.STATISTIK: {
      r.unterart = l.u8();
      if (r.unterart === STAT_FUNK) { r.rauschen = l.i16(); r.rssi = l.i8(); r.snr = l.i8() / 4; r.sendeSek = l.u32(); r.empfangSek = l.u32(); }
      break;
    }
    case M.ADVERT: case M.PFAD: case M.KONTAKT_GELOESCHT: r.schluessel = l.bytes(32); r.num = nummerAus(r.schluessel); break;
    case M.ZUGESTELLT: r.bestaetigung = hex(l.bytes(4)); r.laufzeit = l.u32(); break;
    case M.ROHPAKET: r.snr = l.i8() / 4; r.rssi = l.i8(); r.paket = liesFunkpaket(l.bytes(l.rest())); break;
    default: break;
  }
  return r;
}

/** Hops aus einer Pfadlänge: 0xFF = unbekannt (null), sonst die unteren 6 Bit */
export const hopsAus = (pfadLaenge) => (pfadLaenge === PFAD_UNBEKANNT ? null : pfadLaenge & 63);
