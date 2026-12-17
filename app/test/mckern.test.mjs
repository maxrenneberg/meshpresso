// MeshCore-Kern ohne Funkgerät.   node --no-warnings test/mckern.test.mjs
// Teil A spielt Rahmen ein, die von Hand aus dem Quelltext der Companion-Firmware abgeleitet sind (nicht mit mcproto.js
// gebaut, damit sich Lesen und Schreiben nicht gegenseitig bestätigen). Fundstellen: github.com/meshcore-dev/MeshCore,
// Stand 0ec9083 (v1.19.0), examples/companion_radio/MyMesh.cpp, soweit nicht anders genannt.
// Teil B lässt den Kern gegen das nachgebaute Funkgerät laufen (tools/meshcore_demo.mjs).
import { McKern, SPEICHER_NAME } from '../src/mesh/mckern.js';
import { MeshKern } from '../src/mesh/kern.js';
import { befehl, antwort, liesBefehl, liesAntwort, liesFunkpaket, nummerAus, kennungAus, hex, utf8Gekuerzt, RAHMEN_MAX } from '../src/mesh/mcproto.js';
import { geraeteArt } from '../src/mesh/geraeteart.js';
import { vorfuehrGeraet, schluesselAus } from '../../tools/meshcore_demo.mjs';

let fehler = 0;
const pruefe = (bed, text) => { console.log((bed ? 'OK    ' : 'FEHLER') + ' ' + text); if (!bed) fehler++; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const warte = async (bed, ms = 1500) => { const ende = Date.now() + ms; while (!bed() && Date.now() < ende) await pause(2); return !!bed(); };
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
const txt = (t) => [...new TextEncoder().encode(t)];
const fest = (t, n) => { const b = txt(t); return [...b, ...Array(n - b.length).fill(0)]; };
const U = (...teile) => Uint8Array.from(teile.flat());
const gleich = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const reihe = (start) => Array.from({ length: 32 }, (_, i) => (start + i * 7) & 255);

// ======================================================================================================================
console.log('— Teil A: Rahmen aus dem Firmware-Quelltext —');
const ANNA = reihe(0xa1), BEN = reihe(0xb2), RELAIS = reihe(0xc3), ICH = reihe(0x11);
const numAnna = nummerAus(ANNA), numBen = nummerAus(BEN);
const JETZT = Math.floor(Date.now() / 1000);
const OEFFENTLICH = [0x8b, 0x33, 0x87, 0xe9, 0xc5, 0xcd, 0xea, 0x6a, 0xc9, 0xe5, 0xed, 0xba, 0xa1, 0x15, 0xcd, 0x72]; // PUBLIC_GROUP_PSK „izOH6cXN6mrJ5e26oRXNcg==“, Zeile 114
/** Kontakt-Rahmen nach writeContactRespFrame (Zeile 171): Code, Schlüssel 32, Art, Flags, Pfadlänge, Pfad 64, Name 32,
 *  letztes Advert, Breite, Länge, lastmod – zusammen 148 Byte */
const kontaktRahmen = (code, key, art, pfadLaenge, name, lastmod, lat = 0, lon = 0) => U(code, key, art, 0, pfadLaenge, Array(64).fill(0), fest(name, 32), le32(JETZT - 600), le32(lat), le32(lon), le32(lastmod));

const raus = []; let gelesen = 0;
const kern = new McKern({ mindestFrist: 30, fristFaktor: 1, wiederholPause: 5, befehlsFrist: 400 });
const transport = { sende: (b) => { raus.push(b); } };
/** Nächsten Befehl der App abwarten und seinen Code prüfen */
const erwarte = async (code, was) => {
  if (!(await warte(() => raus.length > gelesen))) { pruefe(false, 'Befehl 0x' + code.toString(16) + ' erwartet, nichts gekommen' + (was ? ' (' + was + ')' : '')); return new Uint8Array([0]); }
  const b = raus[gelesen++];
  if (b[0] !== code) pruefe(false, 'Befehl 0x' + code.toString(16) + ' erwartet, 0x' + b[0].toString(16) + ' gekommen' + (was ? ' (' + was + ')' : ''));
  return b;
};
const funk = (...teile) => kern.empfange(U(...teile));

pruefe(kern.art === 'meshcore' && new MeshKern().art === 'meshtastic', 'Eigenschaft art: meshcore / meshtastic');
kern.verbinde(transport);
// CMD_DEVICE_QUERY (22) + Stand der App → RESP_CODE_DEVICE_INFO (13), handleCmdFrame Zeile 1045:
// Stand, MAX_CONTACTS/2, MAX_GROUP_CHANNELS, PIN (4), Baudatum (12), Hersteller/Modell (40), Version (20), Weiterleiten, Pfad-Hash-Art
let b = await erwarte(22);
pruefe(gleich(b, U(22, 3)), 'Geräteauskunft: 0x16 + Protokollstand 3');
pruefe(kern.zustand === 'lade', 'nach verbinde: Zustand lade');
funk(13, 14, 175, 8, le32(123456), fest('3 Dec 2026', 12), fest('Heltec V3', 40), fest('v1.19.0', 20), 0, 0);
// CMD_APP_START (1): Byte 1–7 reserviert, Name ab Byte 8 (Zeile 1065) → RESP_CODE_SELF_INFO (5), Zeile 1074:
// Art, Sendeleistung, Höchstleistung, Schlüssel 32, Breite, Länge (×1e6), multi_acks, advert_loc_policy, Telemetrie,
// manual_add_contacts, Frequenz (MHz×1000), Bandbreite (kHz×1000), SF, CR, Name
b = await erwarte(1);
pruefe(gleich(b, U(1, 1, 0, 0, 0, 0, 0, 0, txt('Meshpresso'))), 'App-Start: 7 Byte Vorspann, Name ab Byte 8');
funk(5, 1, 22, 22, ICH, le32(52520000), le32(13405000), 0, 0, 0, 0, le32(869618), le32(62500), 8, 8, txt('Max 📻'));
// CMD_SET_DEVICE_TIME (6) + Sekunden → OK (0) oder Fehler 6, wenn die Zeit zurückläge (Zeile 1278)
b = await erwarte(6);
pruefe(b.length === 5 && Math.abs((b[1] | (b[2] << 8) | (b[3] << 16) | (b[4] << 24)) - JETZT) <= 2, 'Uhr stellen: 0x06 + Sekunden (Little-Endian)');
funk(0);
// CMD_GET_CHANNEL (31) + Platz → RESP_CODE_CHANNEL_INFO (18): Platz, Name 32, Schlüssel 16 (Zeile 1743).
// Unbenutzte Plätze liefert getChannel() leer (BaseChatMesh.cpp Zeile 945), erst jenseits der Plätze kommt Fehler 2.
for (let i = 0; i < 8; i++) {
  b = await erwarte(31);
  if (i === 0) pruefe(gleich(b, U(31, 0)), 'Kanal lesen: 0x1F + Platz');
  if (i === 0) funk(18, 0, fest('Public', 32), OEFFENTLICH);
  else if (i === 1) funk(18, 1, fest('Familie', 32), Array(16).fill(7));
  else funk(18, i, Array(32).fill(0), Array(16).fill(0));
}
// CMD_GET_CONTACTS (4) → RESP_CODE_CONTACTS_START (2) + Gesamtzahl, je Kontakt Code 3, zum Schluss Code 4 + jüngstes lastmod (Zeilen 1229, 2569)
b = await erwarte(4);
pruefe(gleich(b, U(4)), 'Kontakte: 0x04 ohne „seit“ beim ersten Mal');
const kAnna = kontaktRahmen(3, ANNA, 1, 0xff, 'Anna', JETZT - 500, 52516000, 13377000);
pruefe(kAnna.length === 148, 'Kontakt-Rahmen hat 148 Byte');
funk(2, le32(3)); funk(...kAnna); funk(...kontaktRahmen(3, BEN, 1, 1, 'Ben', JETZT - 400)); funk(...kontaktRahmen(3, RELAIS, 2, 0, 'Relais Kirchturm', JETZT - 300)); funk(4, le32(JETZT - 300));
// CMD_SYNC_NEXT_MESSAGE (10) → RESP_CODE_NO_MORE_MESSAGES (10), Zeile 1406
b = await erwarte(10); funk(10);
await warte(() => kern.zustand === 'bereit');
pruefe(kern.zustand === 'bereit', 'Anmeldung vollständig → bereit');
pruefe(kern.ich.lang === 'Max 📻' && kern.ich.id === hex(ICH.slice(0, 6)) && kern.ich.num === nummerAus(ICH), 'Identität: Name (UTF-8) und Kennung = Schlüsselanfang');
pruefe(kern.lora.profil === '869,618 MHz · SF8 · 62,5 kHz' && kern.funkLage().profil === kern.lora.profil, 'Funkwerte aus der Identität: 869,618 MHz · SF8 · 62,5 kHz');
pruefe(kern.geraet.hw === 'Heltec V3' && /v1\.19\.0/.test(kern.geraet.firmware) && kern.geraet.kanalPlaetze === 8 && kern.geraet.kontaktPlaetze === 350, 'Gerät: Modell, Version, 350 Kontakt- und 8 Kanalplätze');
pruefe(!JSON.stringify(kern.logZeilen).includes('123456'), 'Kopplungs-PIN steht nicht im Protokoll');
pruefe(kern.kanaele.length === 2 && kern.kanaele[0].name === 'Public' && kern.kanaele[0].standardSchluessel && kern.kanaele[1].name === 'Familie' && !kern.kanaele[1].standardSchluessel, 'Kanäle: Public (öffentlich) und Familie, leere Plätze fehlen');
pruefe(kern.hatOeffentlich(), 'hatOeffentlich: Platz 0 trägt den bekannten Schlüssel');
const liste = kern.knotenListe();
pruefe(liste.length === 2 && liste.every((k) => k.kontaktArt === 1) && kern.andere.size === 1, 'Knotenliste: nur Art „Chat“ (Anna, Ben), das Relais nicht');
pruefe(kern.name(numAnna) === 'Anna' && kern.knoten.get(numBen).hops === 1 && kern.knoten.get(numAnna).hops === undefined, 'Kontakt: Name, Hops aus der Pfadlänge, 0xFF = unbekannt');
pruefe(Math.abs(kern.knoten.get(numAnna).pos.lat - 52.516) < 1e-6 && kern.kennung(numAnna) === hex(ANNA.slice(0, 6)), 'Kontakt: Position (÷ 1e6) und Kennung');
// Nach „bereit“: CMD_GET_STATS (56), Unterart 1 → RESP_CODE_STATS (24): Rauschen int16, RSSI int8, SNR×4 int8, Sendezeit, Empfangszeit (Zeile 1920)
b = await erwarte(56); pruefe(gleich(b, U(56, 1)), 'Funkwerte: 0x38 + Unterart 1');
funk(24, 1, 0x90, 0xff, 0xa3, 22, le32(3), le32(40));
b = await erwarte(10); funk(10);
await pause(5);
pruefe(kern.funk.rauschen === -112 && kern.funk.rssi === -93 && kern.funk.snr === 5.5, 'Funkwerte: Rauschen −112 dBm, RSSI −93, SNR 5,5 dB');

// ---- Direktnachricht senden + Zustellmeldung ------------------------------------------------------------------------
// CMD_SEND_TXT_MSG (2): Art, Versuch, Zeit (4), 6 Byte Schlüsselanfang, Text (Zeile 1121)
// → RESP_CODE_SENT (6): 1 = Flut, erwarteter Bestätigungscode (4), Frist in ms (Zeile 1156)
const n1 = kern.sendeText({ art: 'direkt', num: numAnna }, 'Hallo 👋');
pruefe(n1.status === 'wartet', 'Direktnachricht: zuerst „wartet“ (Uhr)');
b = await erwarte(2);
pruefe(gleich(b, U(2, 0, 0, le32(n1.sendeZeit), ANNA.slice(0, 6), txt('Hallo 👋'))), 'Direktnachricht: Art 0, Versuch 0, Zeit, Schlüsselanfang, Text mit Emoji in UTF-8');
funk(6, 1, 0xde, 0xad, 0xbe, 0xef, le32(4000));
await pause(5);
pruefe(n1.status === 'gesendet' && n1.flut === true, 'Antwort „gesendet“ → ein Haken, als Flut');
// PUSH_CODE_SEND_CONFIRMED (0x82): Bestätigungscode (4) + Laufzeit in ms (processAck, Zeile 413)
funk(0x82, 0xde, 0xad, 0xbe, 0xef, le32(1234));
pruefe(n1.status === 'zugestellt' && n1.laufzeit === 1234, 'Zustellmeldung → zwei Haken, Laufzeit 1234 ms');
pruefe(/bestätigt nach 1,2 s/.test(kern.statusText(n1)), 'Statustext nennt die Laufzeit');
await pause(60);
pruefe(raus.length === gelesen, 'nach der Bestätigung kein weiterer Versuch');

// ---- Fristablauf + Wiederholung --------------------------------------------------------------------------------------
// Die Firmware wiederholt nicht (onSendTimeout ist leer, Zeile 885). Die App sendet erneut: gleiche Zeit, Versuch 1, 2;
// vor dem dritten Versuch CMD_RESET_PATH (13) + Schlüssel 32 (Zeile 1308), dann sendet das Gerät als Flut.
const n2 = kern.sendeText({ art: 'direkt', num: numBen }, 'Bist du da?');
b = await erwarte(2); pruefe(b[2] === 0, 'Versuch 1 trägt die Nummer 0');
funk(6, 0, 1, 1, 1, 1, le32(40));
b = await erwarte(2, 'zweiter Versuch');
pruefe(b[2] === 1 && gleich(b.slice(3, 7), le32(n2.sendeZeit)), 'Frist abgelaufen → Versuch 2: Nummer 1, gleiche Zeit');
funk(6, 0, 2, 2, 2, 2, le32(40));
b = await erwarte(13, 'Weg verwerfen');
pruefe(gleich(b, U(13, BEN)), 'vor dem dritten Versuch: Weg verwerfen (0x0D + ganzer Schlüssel)');
funk(0);
b = await erwarte(2, 'dritter Versuch'); pruefe(b[2] === 2, 'Versuch 3 trägt die Nummer 2');
funk(6, 1, 3, 3, 3, 3, le32(40));
await warte(() => n2.status === 'fehler');
pruefe(n2.status === 'fehler' && /keine Bestätigung nach 3 Versuchen/.test(n2.grund), 'drei Versuche ohne Bestätigung → Fehler mit Grund');
await pause(60); pruefe(raus.length === gelesen, 'kein vierter Versuch');
funk(0x82, 1, 1, 1, 1, le32(9000));
pruefe(n2.status === 'zugestellt', 'späte Bestätigung des ersten Versuchs zählt noch');
// Bestätigung beim zweiten Versuch → fertig, kein dritter
const n3 = kern.sendeText({ art: 'direkt', num: numBen }, 'Zweiter Anlauf');
pruefe(n3.sendeZeit > n2.sendeZeit, 'Zeitstempel steigen streng (gleiche Pakete verwirft das Netz)');
await erwarte(2); funk(6, 0, 4, 4, 4, 4, le32(40));
await erwarte(2, 'zweiter Versuch'); funk(6, 0, 5, 5, 5, 5, le32(40)); funk(0x82, 5, 5, 5, 5, le32(700));
await pause(80);
pruefe(n3.status === 'zugestellt' && raus.length === gelesen, 'Bestätigung im zweiten Versuch → zugestellt, kein dritter');
// Empfänger ist kein Kontakt des Geräts → ERR_CODE_NOT_FOUND (2), Zeile 1163
const n4 = kern.sendeText({ art: 'direkt', num: numAnna }, 'weg?');
await erwarte(2); funk(1, 2);
await warte(() => n4.status === 'fehler');
pruefe(n4.status === 'fehler' && /nicht mehr als Kontakt/.test(n4.grund), 'Gerät kennt den Empfänger nicht → Fehler mit Erklärung');
// Wiederholen legt den Kontakt neu an: CMD_ADD_UPDATE_CONTACT (9), Format wie der Kontakt-Rahmen ohne lastmod (updateContactFromFrame, Zeile 194)
kern.wiederhole('d:' + numAnna, n4.id);
b = await erwarte(9, 'Kontakt anlegen');
pruefe(b.length === 1 + 32 + 3 + 64 + 32 + 4 + 8 && gleich(b.slice(1, 33), ANNA) && b[33] === 1 && b[35] === 0xff && gleich(b.slice(100, 104), txt('Anna')), 'Kontakt anlegen: Schlüssel, Art Chat, Weg unbekannt, Name');
funk(0); await erwarte(2); funk(6, 1, 6, 6, 6, 6, le32(40)); funk(0x82, 6, 6, 6, 6, le32(500));
await pause(10);
pruefe(n4.status === 'zugestellt', 'nach dem Anlegen zugestellt');

// ---- Kanalnachricht senden --------------------------------------------------------------------------------------------
// CMD_SEND_CHANNEL_TXT_MSG (3): Art 0, Platz, Zeit, Text → OK (Zeile 1167). Die Firmware setzt „Name: “ davor (BaseChatMesh.cpp Zeile 530).
const n5 = kern.sendeText({ art: 'kanal', index: 1 }, 'Suppe um 17 Uhr 🍲');
b = await erwarte(3);
pruefe(gleich(b, U(3, 0, 1, le32(n5.sendeZeit), txt('Suppe um 17 Uhr 🍲'))), 'Kanalnachricht: Art 0, Platz, Zeit, Text ohne eigenen Namen');
funk(0); await pause(60);
pruefe(n5.status === 'gesendet' && raus.length === gelesen, 'Kanalnachricht: OK → ein Haken, keine Wiederholung, kein zweiter Haken');
pruefe(/keine Zustellbestätigung/.test(kern.statusText(n5)), 'Statustext erklärt den einen Haken');
const n6 = kern.sendeText({ art: 'kanal', index: 5 }, 'ins Leere');
await erwarte(3); funk(1, 2); await warte(() => n6.status === 'fehler');
pruefe(n6.status === 'fehler' && /Kanal gibt es/.test(n6.grund), 'Kanal fehlt auf dem Gerät → Fehler');

// ---- Nachrichten abholen, Kanalnachricht mit Präfix empfangen -----------------------------------------------------------
// PUSH_CODE_MSG_WAITING (0x83), dann CMD_SYNC_NEXT_MESSAGE (10) bis RESP_CODE_NO_MORE_MESSAGES (10).
// RESP_CODE_CHANNEL_MSG_RECV_V3 (17): SNR×4, 2 reserviert, Platz, Pfadlänge, Art, Zeit, Text (Zeile 548)
// RESP_CODE_CONTACT_MSG_RECV_V3 (16): SNR×4, 2 reserviert, 6 Byte Schlüsselanfang, Pfadlänge (0xFF = über gelernten Weg), Art, Zeit, Text (Zeile 430)
funk(0x83);
b = await erwarte(10); pruefe(gleich(b, U(10)), 'Meldung 0x83 → Nachricht abholen (0x0A)');
funk(17, 20, 0, 0, 1, 2, 0, le32(JETZT - 30), txt('Anna: Moin Größe 🙂'));
await erwarte(10);
funk(16, 0xf6, 0, 0, BEN.slice(0, 6), 0xff, 0, le32(JETZT - 20), txt('Bin oben 🏔️'));
await erwarte(10);
funk(16, 26, 0, 0, BEN.slice(0, 6), 0, 0, le32(JETZT - 10), txt('direkt gehört'));
await erwarte(10); funk(10);
await pause(30);
pruefe(raus.length === gelesen, 'abgeholt bis „keine weiteren“, dann Ruhe');
const k1 = kern.chats.get('k:1'); const e1 = k1[k1.length - 1];
pruefe(e1.vonName === 'Anna' && e1.text === 'Moin Größe 🙂' && e1.unbestaetigterAbsender === true && !e1.meins, 'Kanal: Absender aus dem Präfix „Name: “, als unbestätigt gekennzeichnet, Umlaut und Emoji');
pruefe(e1.snr === 5 && e1.hops === 2 && kern.absender(e1) === 'Anna' && kern.direktZiel(e1) === numAnna, 'Kanal: SNR 5 dB, 2 Hops; „Direkt an“ nur über den gleichnamigen Kontakt');
const dBen = kern.chats.get('d:' + numBen); const e2 = dBen[dBen.length - 2], e3 = dBen[dBen.length - 1];
pruefe(e2.text === 'Bin oben 🏔️' && e2.von === numBen && e2.snr === -2.5 && e2.hops === null, 'Direkt: Absender aus dem Schlüsselanfang, SNR −2,5 dB, Hops unbekannt bei 0xFF');
pruefe(e3.hops === 0 && kern.funkLage().direkt === 1 && kern.funkLage().bester.snr === 6.5, 'Direkt mit Pfadlänge 0 → zählt als direkt gehört (6,5 dB)');
pruefe(kern.ungelesen('k:1') === 1 && kern.ungelesen('d:' + numBen) === 2, 'ungelesen zählt die abgeholten Nachrichten');
kern.markiereGelesen('k:1'); pruefe(kern.ungelesen('k:1') === 0, 'gelesen setzt zurück');
// Der Absender wiederholt (seine Bestätigung ging verloren): gleiche Zeit, gleicher Text → nur einmal anzeigen
funk(0x83); await erwarte(10); funk(16, 0xf6, 0, 0, BEN.slice(0, 6), 2, 0, le32(JETZT - 20), txt('Bin oben 🏔️')); await erwarte(10); funk(10); await pause(5);
pruefe(kern.chats.get('d:' + numBen).filter((x) => x.text === 'Bin oben 🏔️').length === 1, 'Wiederholung des Absenders erscheint nicht doppelt');
// Kanaltext ohne „Name: “ und fremder Name
funk(0x83); await erwarte(10); funk(17, 0, 0, 0, 0, 0, 0, le32(JETZT - 5), txt('ohne Absender')); await erwarte(10);
funk(17, 0, 0, 0, 0, 0, 0, le32(JETZT - 4), txt('Fremder: Hallo: zusammen')); await erwarte(10); funk(10); await pause(5);
const k0 = kern.chats.get('k:0');
pruefe(k0[0].vonName === '' && kern.absender(k0[0]) === 'Unbekannt' && k0[0].text === 'ohne Absender', 'Kanaltext ohne Präfix: Absender „Unbekannt“');
pruefe(k0[1].vonName === 'Fremder' && k0[1].text === 'Hallo: zusammen' && kern.direktZiel(k0[1]) === null, 'nur das erste „: “ trennt; unbekannter Name → kein „Direkt an“');
// Raum- oder Befehlstexte (Art ≠ 0) gehören nicht in den Chat
funk(0x83); await erwarte(10); funk(16, 0, 0, 0, RELAIS.slice(0, 6), 0xff, 1, le32(JETZT), txt('> ok')); await erwarte(10); funk(10); await pause(5);
pruefe(!kern.chats.has('d:' + nummerAus(RELAIS)), 'Text der Art „CLI“ wird übersprungen');

// ---- UTF-8, Emoji, Textlänge ------------------------------------------------------------------------------------------
// MAX_TEXT_LEN = 160 Byte (BaseChatMesh.h Zeile 8); im Kanal samt „Name: “ (sendGroupMessage kürzt sonst stillschweigend)
pruefe(kern.textMax({ art: 'direkt', num: numAnna }) === 160, 'Textlänge direkt: 160 Byte');
pruefe(kern.textMax({ art: 'kanal', index: 0 }) === 160 - txt('Max 📻: ').length, 'Textlänge im Kanal: 160 Byte minus „Max 📻: “ (' + (160 - txt('Max 📻: ').length) + ')');
const lang = kern.sendeText({ art: 'direkt', num: numBen }, '😀'.repeat(40));
b = await erwarte(2);
pruefe(b.length === 173 && b.length <= RAHMEN_MAX && new TextDecoder().decode(b.slice(13)) === '😀'.repeat(40), '40 Emojis (160 Byte) gehen in einen Rahmen von 173 Byte');
funk(6, 0, 7, 7, 7, 7, le32(40)); funk(0x82, 7, 7, 7, 7, le32(300)); await pause(5);
pruefe(lang.status === 'zugestellt', 'lange Nachricht zugestellt');
let zuLang = false; try { kern.sendeText({ art: 'direkt', num: numBen }, '😀'.repeat(40) + 'x'); } catch (e) { zuLang = /zu lang \(161 von 160/.test(e.message); }
pruefe(zuLang, '161 Byte werden abgelehnt');
zuLang = false; try { kern.sendeText({ art: 'kanal', index: 0 }, 'ä'.repeat(76)); } catch (e) { zuLang = /zu lang/.test(e.message); }
pruefe(zuLang, 'Kanal: 152 Byte Text + Präfix > 160 → abgelehnt');
pruefe(new TextDecoder().decode(utf8Gekuerzt('aä😀', 6)) === 'aä' && utf8Gekuerzt('Größe', 3).length === 2, 'Kürzen zerschneidet kein Zeichen');
// Text, den die Firmware am Rahmenende mitten im Zeichen abschneidet (queueMessage Zeile 449), bringt den Kern nicht zum Absturz
funk(0x83); await erwarte(10); funk(16, 0, 0, 0, ANNA.slice(0, 6), 0, 0, le32(JETZT - 1), txt('abgeschnitten 😀').slice(0, -2)); await erwarte(10); funk(10); await pause(5);
pruefe(kern.chats.get('d:' + numAnna).some((x) => !x.meins && x.text.startsWith('abgeschnitten ')), 'abgeschnittenes UTF-8-Zeichen wird verkraftet');

// ---- Antworten und Reaktionen gibt es nicht ----------------------------------------------------------------------------
pruefe(kern.kann.reaktionen === false && kern.kann.antworten === false && kern.kann.profil === false && new MeshKern().kann.reaktionen === true, 'kann: Reaktionen, Antworten, Profil aus (Meshtastic: an)');
let wirft = false; try { kern.reagiere('k:1', e1.id, '👍'); } catch (e) { wirft = /Reaktionen gibt es bei MeshCore nicht/.test(e.message); }
pruefe(wirft, 'reagiere wirft einen verständlichen Fehler');
wirft = false; try { kern.sendeText({ art: 'kanal', index: 1 }, 'ja', { antwortAuf: e1.id }); } catch (e) { wirft = /Antworten/.test(e.message); }
pruefe(wirft, 'sendeText mit antwortAuf wirft einen verständlichen Fehler');

// ---- Adverts ------------------------------------------------------------------------------------------------------------
// PUSH_CODE_LOG_RX_DATA (0x88): SNR×4, RSSI, rohes Paket (logRxRaw, Zeile 292). Paket nach Packet::writeTo (src/Packet.cpp Zeile 52):
// Kopf (Bits 0–1 Weg, 2–5 Art; Advert = 4, Flut = 1 → 0x11), Pfadlänge, Pfad, Nutzlast. Advert: Schlüssel 32, Zeit 4, Signatur 64 (src/Mesh.cpp Zeile 252)
kern.direktGehoert.clear();
const advert = (key, pfad) => [0x11, pfad.length, ...pfad, ...key, ...le32(JETZT), ...Array(64).fill(9), 0x81];
funk(0x88, 18, 0xa4, advert(ANNA, []));
funk(0x88, 30, 0xb0, advert(RELAIS, [0x5f]));
const lage = kern.funkLage();
pruefe(lage.direkt === 1 && lage.bester.num === numAnna && lage.bester.snr === 4.5 && lage.bester.rssi === -92 && lage.stufe === 'gut', 'Funklage: Advert ohne Zwischenstation zählt (4,5 dB, −92 dBm), über ein Relais gehörtes nicht');
pruefe(kern.funkLage(-1).direkt === 0 && lage.zuletzt > 0, 'Funklage: außerhalb des Zeitfensters zählt nichts; „zuletzt gehört“ gesetzt');
pruefe(liesFunkpaket(U(0x10, le32(0), 0, ANNA, le32(1), Array(64).fill(0))).absender.length === 32, 'Funkpaket mit Transportcodes (Weg 0) wird richtig gelesen');
// PUSH_CODE_ADVERT (0x80) + Schlüssel: Kontakt ist im Gerät (auch frisch selbsttätig angelegt, onAdvertRecv in BaseChatMesh.cpp Zeile 202)
// → Datensatz holen: CMD_GET_CONTACT_BY_KEY (30) + Schlüssel → Code 3 (Zeile 1362)
const CLARA = reihe(0x3c);
funk(0x80, CLARA);
b = await erwarte(30); pruefe(gleich(b, U(30, CLARA)), 'Advert-Meldung → Kontakt holen (0x1E + Schlüssel)');
funk(...kontaktRahmen(3, CLARA, 1, 0, 'Clara', JETZT)); await pause(5);
pruefe(kern.name(nummerAus(CLARA)) === 'Clara' && kern.knoten.get(nummerAus(CLARA)).hops === 0, 'neuer Kontakt nach Advert in der Knotenliste');
// PUSH_CODE_NEW_ADVERT (0x8A): voller Datensatz, das Gerät hat ihn NICHT gespeichert (onDiscoveredContact, Zeile 362)
const DORA = reihe(0x4d);
funk(...kontaktRahmen(0x8a, DORA, 1, 0xff, 'Dora', JETZT));
pruefe(kern.knoten.get(nummerAus(DORA)).nichtImGeraet === true, 'nur gehörter Kontakt ist als „nicht im Gerät“ vermerkt');
const n7 = kern.sendeText({ art: 'direkt', num: nummerAus(DORA) }, 'Hallo Dora');
b = await erwarte(9, 'Kontakt anlegen vor dem Senden'); funk(0); b = await erwarte(2);
pruefe(gleich(b.slice(7, 13), DORA.slice(0, 6)), 'erst Kontakt anlegen, dann senden');
funk(6, 1, 8, 8, 8, 8, le32(40)); funk(0x82, 8, 8, 8, 8, le32(100)); await pause(5);
pruefe(n7.status === 'zugestellt', 'Nachricht an den neu angelegten Kontakt zugestellt');
// PUSH_CODE_CONTACT_DELETED (0x8F) + Schlüssel (onContactOverwrite, Zeile 343)
funk(0x8f, CLARA); pruefe(!kern.knoten.has(nummerAus(CLARA)), 'gelöschter Kontakt verschwindet');
// Advert senden: CMD_SEND_SELF_ADVERT (7), 1 = Flut (Zeile 1288)
const adv = kern.sendeAdvert(true); b = await erwarte(7); pruefe(gleich(b, U(7, 1)), 'eigenes Advert als Flut: 0x07 0x01'); funk(0); await adv;

// ---- Kanal anlegen ---------------------------------------------------------------------------------------------------------
// CMD_SET_CHANNEL (32): Platz, Name 32, Schlüssel 16 → OK (Zeile 1760); danach zur Kontrolle lesen
const zusage = kern.kanalHinzufuegen({ name: 'Wandern', psk: Uint8Array.from(Array(16).fill(0x42)) });
b = await erwarte(32);
pruefe(gleich(b, U(32, 2, fest('Wandern', 32), Array(16).fill(0x42))), 'Kanal setzen: erster freier Platz 2, Name 32 Byte, Schlüssel 16 Byte');
funk(0); await erwarte(31); funk(18, 2, fest('Wandern', 32), Array(16).fill(0x42));
pruefe((await zusage) === 2 && kern.kanaele.some((k) => k.index === 2 && k.name === 'Wandern'), 'Gerät bestätigt → Kanal „Wandern“ auf Platz 2');
let abgelehnt = false; try { await kern.kanalHinzufuegen({ name: 'X', psk: new Uint8Array(32) }); } catch (e) { abgelehnt = /16 Byte/.test(e.message); }
pruefe(abgelehnt, 'Schlüssel mit 32 Byte wird abgelehnt (die Firmware kann nur 16)');
abgelehnt = false; try { await kern.oeffentlichHinzufuegen(); } catch (e) { abgelehnt = /schon da/.test(e.message); }
pruefe(abgelehnt, 'öffentlicher Kanal ist schon da → kein zweites Anlegen');

// ---- Chatliste, Fristen, Trennen ----------------------------------------------------------------------------------------------
const cl = kern.chatListe();
pruefe(cl.filter((c) => c.art === 'kanal').length === 3 && cl.find((c) => c.schluessel === 'd:' + numBen).titel === 'Ben' && cl.find((c) => c.schluessel === 'k:0').oeffentlich, 'Chatliste: Kanäle und Direktunterhaltungen mit Namen');
// Befehl ohne Antwort: Frist läuft ab, die Schlange geht weiter; eine späte Antwort mit falschem Code wird nicht verwechselt
const n8 = kern.sendeText({ art: 'kanal', index: 1 }, 'ohne Antwort');
await erwarte(3); await warte(() => n8.status === 'fehler', 1000);
pruefe(n8.status === 'fehler' && /keine Antwort/.test(n8.grund), 'Befehl ohne Antwort → Fristablauf, Fehler mit Grund');
const n9 = kern.sendeText({ art: 'direkt', num: numBen }, 'hängt');
const n10 = kern.sendeText({ art: 'kanal', index: 1 }, 'in der Schlange');
await erwarte(2); await pause(10);
pruefe(raus.length === gelesen, 'immer nur ein Befehl: der zweite wartet auf die Antwort des ersten');
funk(0x83); // Meldung dazwischen stört die Zuordnung nicht
funk(6, 0, 9, 9, 9, 9, le32(60000)); await erwarte(3); funk(0); await erwarte(10); funk(10); await pause(5);
pruefe(n9.status === 'gesendet' && n10.status === 'gesendet', 'Antworten werden dem jeweils laufenden Befehl zugeordnet');
const n11 = kern.sendeText({ art: 'kanal', index: 1 }, 'bricht ab'); await erwarte(3);
kern.getrennt('Test');
await pause(5);
pruefe(kern.zustand === 'getrennt' && n11.status === 'fehler' && n9.status === 'gesendet', 'Trennung: Wartendes wird Fehler, Gesendetes behält seinen Haken');
const n12 = kern.sendeText({ art: 'kanal', index: 1 }, 'offline'); await pause(5);
pruefe(n12.status === 'fehler' && /nicht verbunden/.test(n12.grund), 'ohne Verbindung: sofort Fehler „nicht verbunden“');

// ---- Rahmen lesen und schreiben stimmen überein ---------------------------------------------------------------------------
const hin = liesBefehl(befehl.direktText({ versuch: 2, zeit: 1765000000, praefix: Uint8Array.from(ANNA.slice(0, 6)), text: 'Grüße 🙂' }));
pruefe(hin.versuch === 2 && hin.zeit === 1765000000 && hin.text === 'Grüße 🙂' && gleich(hin.praefix, ANNA.slice(0, 6)), 'Befehl schreiben → lesen: Direktnachricht');
const fs = liesBefehl(befehl.funkSetzen({ freq: 869618, bw: 62500, sf: 8, cr: 8, weiterleiten: true }));
pruefe(fs.freq === 869618 && fs.bw === 62500 && fs.sf === 8 && fs.cr === 8 && fs.weiterleiten === true && gleich(befehl.funkSetzen({ freq: 869618, bw: 62500, sf: 8, cr: 8 }), U(11, le32(869618), le32(62500), 8, 8)), 'Funkeinstellung: 0x0B, Frequenz, Bandbreite, SF, CR (+ Weiterleiten)');
const zur = liesAntwort(antwort.selbst({ schluessel: Uint8Array.from(ICH), name: 'Max 📻', lat: -33865000, lon: 151209000 }));
pruefe(zur.name === 'Max 📻' && zur.lat === -33865000 && zur.freq === 869618, 'Antwort schreiben → lesen: Identität mit negativer Breite');
let geworfen = false; try { liesAntwort(U(5, 1, 2, 3)); } catch (e) { geworfen = /zu kurz/.test(e.message); }
const vorFehler = kern.zaehler.fehler; kern.empfange(U(5, 1, 2, 3));
pruefe(geworfen && kern.zaehler.fehler === vorFehler + 1, 'zu kurzer Rahmen: Leser wirft, der Kern zählt ihn nur als Fehler');
let zuGross = false; try { befehl.direktText({ zeit: 1, praefix: new Uint8Array(6), text: 'x'.repeat(161) }); } catch (e) { zuGross = true; }
pruefe(zuGross && kennungAus(nummerAus(ANNA)) === hex(ANNA.slice(0, 6)), 'Schreiber lehnt zu langen Text ab; Kennung = 12 Hex-Zeichen');

// ---- Gerätesuche: Art aus Dienst und Name -------------------------------------------------------------------------------
// Nordic-UART-Dienst (SerialBLEInterface.cpp Zeile 7), Name „MeshCore-<Name>“ (BLE_NAME_PREFIX, MyMesh.h Zeile 66)
const NUS = '6E400001-B5A3-F393-E0A9-E50E24DCCA9E';
pruefe(geraeteArt(['6ba1b218-15a8-461f-9fa8-5dcae273eafd'], 'Meshtastic_2c09').art === 'meshtastic', 'Suche: Meshtastic-Dienst → Meshtastic');
pruefe(geraeteArt([NUS], 'MeshCore-Max').art === 'meshcore' && geraeteArt([NUS], 'MeshCore-Max').vermutet === false, 'Suche: Nordic-UART + Name „MeshCore-…“ → MeshCore');
pruefe(geraeteArt([NUS], null).vermutet === true && geraeteArt([NUS], 'Hütte').vermutet === true, 'Suche: Nordic-UART ohne passenden Namen → MeshCore, nur vermutet');
pruefe(geraeteArt(['0000180f-0000-1000-8000-00805f9b34fb'], 'Kopfhörer') === null && geraeteArt(null, 'x') === null, 'Suche: andere Geräte werden übergangen');

// ======================================================================================================================
console.log('— Teil B: gegen das nachgebaute Funkgerät —');
const ablage = new Map();
const speicher = { lade: async (name) => (ablage.has(name) ? JSON.parse(ablage.get(name)) : null), sichere: async (name, wert) => { ablage.set(name, JSON.stringify(wert)); } };
const kern2 = new McKern({ speicher, mindestFrist: 20, fristFaktor: 1, wiederholPause: 5, befehlsFrist: 300, anmeldePause: 5 });
const geraet = vorfuehrGeraet((r) => setImmediate(() => kern2.empfange(r)));
Object.assign(geraet, { frist: 40, laufzeit: 8, antwortNach: 20 });
geraet.neuerKontakt({ name: 'Nur Flut', pfadLaenge: 2, nurFlut: true });
const t2 = { sende: (bytes) => { geraet.empfange(bytes); } };
const num = (name) => nummerAus(schluesselAus(name));
// Während der PIN-Abfrage antwortet das Gerät nicht: die Anmeldung fragt geduldig weiter
geraet.stumm = true;
kern2.verbinde(t2);
await pause(700);
pruefe(kern2.zustand === 'lade' && geraet.befehle.filter((x) => x.art === 'geraet').length >= 2, 'keine Antwort (PIN-Abfrage): Geräteauskunft wird wiederholt');
geraet.stumm = false;
await warte(() => kern2.zustand === 'bereit', 3000);
pruefe(kern2.zustand === 'bereit' && kern2.ich.lang === 'Max', 'sobald das Gerät antwortet → bereit');
await kern2.kanaeleFertig;
pruefe(geraet.befehle.filter((x) => x.art === 'kanalLesen').length === 40 && kern2.kanaele.length === 2, 'alle 40 Kanalplätze gelesen (die ersten 8 vor „bereit“), 2 belegt');
pruefe(kern2.knotenListe().length === 5 && !kern2.knotenListe().some((k) => k.lang === 'Relais Kirchturm'), 'Knotenliste: 5 Personen, das Relais fehlt');
pruefe(kern2.chats.get('k:1').length === 4 && kern2.chats.get('d:' + num('Ben')).length === 1 && kern2.chats.get('k:1')[2].vonName === 'Ben', 'Verlauf aus der Warteschlange abgeholt');
pruefe(geraet.uhr > 0, 'Uhr des Geräts gestellt');
// Direktnachricht, Bestätigung, Antwort der Gegenstelle
const a1 = kern2.sendeText({ art: 'direkt', num: num('Anna') }, 'Bist du da? 🙂');
await warte(() => a1.status === 'zugestellt');
pruefe(a1.status === 'zugestellt' && a1.laufzeit === 8, 'Direktnachricht an Anna: zugestellt');
await warte(() => kern2.chats.get('d:' + num('Anna')).some((x) => !x.meins && x.zeit >= a1.zeit));
pruefe(kern2.chats.get('d:' + num('Anna')).filter((x) => !x.meins).length === 2, 'Annas Antwort kommt über Meldung 0x83 und Abholen an');
// Unerreichbar: drei Versuche, der dritte als Flut, dann Fehler
const vorher = geraet.befehle.length;
const a2 = kern2.sendeText({ art: 'direkt', num: num('Hütte Seeblick') }, 'Jemand da?');
await warte(() => a2.status === 'fehler', 3000);
const versuche = geraet.befehle.slice(vorher).filter((x) => x.art === 'direktText');
pruefe(a2.status === 'fehler' && versuche.length === 3 && versuche.map((x) => x.versuch).join() === '0,1,2' && new Set(versuche.map((x) => x.zeit)).size === 1, 'unerreichbar: Versuche 0, 1, 2 mit gleicher Zeit, dann Fehler');
// Weg veraltet: erst die Flut im dritten Versuch kommt an
const vorher2 = geraet.befehle.length;
const a3 = kern2.sendeText({ art: 'direkt', num: num('Nur Flut') }, 'über Umwege');
await warte(() => a3.status === 'zugestellt', 3000);
const folge = geraet.befehle.slice(vorher2).map((x) => x.art).filter((x) => x === 'direktText' || x === 'pfadZurueck').join();
pruefe(a3.status === 'zugestellt' && folge === 'direktText,direktText,pfadZurueck,direktText' && a3.flut === true, 'veralteter Weg: zwei Versuche, Weg verwerfen, dritter als Flut → zugestellt');
await warte(() => kern2.knoten.get(num('Nur Flut')).hops === 0);
pruefe(kern2.knoten.get(num('Nur Flut')).hops === 0, 'Meldung „neuer Weg“ (0x81) → Kontakt frisch geholt');
// Kanalnachricht: so geht sie über Funk, Antwort im Kanal
const a4 = kern2.sendeText({ art: 'kanal', index: 1 }, 'Wer kommt mit? 🥾');
await warte(() => a4.status === 'gesendet');
pruefe(a4.status === 'gesendet' && geraet.letzteKanalnachricht.text === 'Max: Wer kommt mit? 🥾', 'Kanalnachricht: das Gerät setzt „Max: “ davor');
await warte(() => kern2.chats.get('k:1').some((x) => !x.meins && x.zeit >= a4.zeit));
pruefe(kern2.chats.get('k:1').filter((x) => !x.meins).length === 5, 'Antwort im Kanal empfangen');
// Funklage aus Adverts
geraet.hoereAdvert(geraet.kontakte[1], { rssi: -92 }); geraet.hoereAdvert(geraet.kontakte[4], { snr: -4.25, rssi: -114 });
await pause(30);
pruefe(kern2.funkLage().direkt === 3 && kern2.funkLage().bester.snr === 6.5 && kern2.knoten.get(num('Ben')).rssi === -92, 'Funklage: 3 Geräte direkt (Adverts von Ben und dem Relais, Annas Antwort), bestes Signal 6,5 dB; alter Verlauf zählt nicht');
// Öffentlicher Kanal fehlt → Karte anbieten, anlegen auf dem ersten freien Platz
geraet.kanaele[0] = { name: '', schluessel: new Uint8Array(16) };
kern2.getrennt('Test'); kern2.verbinde(t2);
await warte(() => kern2.zustand === 'bereit'); await kern2.kanaeleFertig;
pruefe(!kern2.hatOeffentlich() && kern2.kanaele.length === 1, 'Platz 0 leer → kein öffentlicher Kanal');
pruefe((await kern2.oeffentlichHinzufuegen()) === 0 && kern2.hatOeffentlich() && geraet.kanaele[0].name === 'Public', 'öffentlichen Kanal auf Platz 0 angelegt');
// Zweite Anmeldung fragt nur geänderte Kontakte ab
const abfragen = geraet.befehle.filter((x) => x.art === 'kontakte');
pruefe(abfragen[0].seit === 0 && abfragen[abfragen.length - 1].seit > 0, 'erneutes Verbinden: Kontakte nur „seit“ dem letzten Stand');
// Kontakt im Gerät gelöscht → Zahl passt nicht → vollständiger Abgleich
geraet.kontakte.splice(2, 1);
kern2.getrennt('Test'); kern2.verbinde(t2);
await warte(() => kern2.zustand === 'bereit');
pruefe(!kern2.knoten.has(num('Opa Klaus')) && kern2.knotenListe().length === 4, 'im Gerät gelöschter Kontakt verschwindet nach dem Abgleich');
// Funkwerte setzen: das Weiterleiten bleibt erhalten
geraet.weiterleiten = true; kern2.geraet.weiterleiten = true;
await kern2.funkSetzen({ freq: 869525, bw: 250000, sf: 11, cr: 5 });
pruefe(geraet.weiterleiten === true && kern2.lora.profil === '869,525 MHz · SF11 · 250 kHz', 'Funkwerte umgestellt, Weiterleiten bleibt an');
// Kanalauslastung aus der Sendezeit
kern2.statistik = []; kern2.nimmFunkwerte({ rauschen: -110, rssi: -90, snr: 1, sendeSek: 10, empfangSek: 100 });
kern2.statistik[0].zeit -= 120e3; kern2.nimmFunkwerte({ rauschen: -110, rssi: -90, snr: 1, sendeSek: 12, empfangSek: 110 });
pruefe(Math.abs(kern2.funkLage().auslastung - 10) < 0.1, 'Kanalauslastung: 12 s Funkzeit in 120 s → 10 %');
// Speicher
await kern2.sichereJetzt();
pruefe(ablage.has(SPEICHER_NAME) && SPEICHER_NAME === 'meshpresso-meshcore-v1', 'eigener Speicherschlüssel meshpresso-meshcore-v1');
const kern3 = new McKern({ speicher }); await kern3.ladeGespeichert();
pruefe(kern3.chats.get('k:1').length === kern2.chats.get('k:1').length && kern3.name(num('Anna')) === 'Anna' && kern3.ich.lang === 'Max' && kern3.kanaele.length === kern2.kanaele.length, 'gespeicherter Stand wird wieder geladen');
kern2.getrennt('Ende'); geraet.stopp();

console.log(fehler ? fehler + ' Fehler' : 'alles grün');
process.exit(fehler ? 1 : 0);
