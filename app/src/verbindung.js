// Verbindungswege der App: Bluetooth zum eigenen Funkgerät, sonst die Brücke (Funkgerät am Server, übers Internet).
// Automatik: erst das zuletzt genutzte Funkgerät per Bluetooth, klappt das nicht und ist eine Brücke eingerichtet, die Brücke.
// Das Funkgerät kann Meshtastic oder MeshCore sprechen; je nach Art ist der passende Kern aktiv (kernInstanz.js).
// Die Brücke spricht nur Meshtastic.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { kern, waehleKern } from './kernInstanz';
import { warteAufBluetooth, verbindeBle } from './mesh/ble';
import { verbindeMcBle } from './mesh/mcble';
import { verbindeBruecke, sendeProtokoll, meldePush } from './mesh/bruecke';

const LETZTES_GERAET = 'maschenpost-geraet';
const GERAET_ART = 'meshpresso-geraet-art'; // Art des zuletzt genutzten Funkgeräts: 'meshtastic' (Vorgabe) | 'meshcore'
const BRUECKE = 'maschenpost-bruecke';
export const STANDARD_BRUECKE = { adresse: '', passwort: '', name: '', push: true, oeffentlichMelden: false };

let verbindung = null; // { trenne, art }
let laeuft = null;
let wiederTimer = null, wiederNr = 0;

/** Nach einem ungewollten Abbruch (z. B. Funkgerät startet nach Profilwechsel neu) wiederholt neu verbinden:
 *  nach 3, 5, 10, 20, 30, 60 s, dann jede Minute, höchstens 10 Versuche. */
function spaeterNeu(anlass) {
  if (wiederTimer || verbindung) return;
  const warte = [3, 5, 10, 20, 30, 60][Math.min(wiederNr, 5)] * 1000;
  if (wiederNr >= 10) { kern.log('Automatisches Neuverbinden aufgegeben'); return; }
  wiederNr++;
  kern.log('Neu verbinden in ' + warte / 1000 + ' s (' + wiederNr + '. Versuch)');
  wiederTimer = setTimeout(async () => {
    wiederTimer = null;
    try { await automatisch(anlass); } catch (e) { /* steht im Protokoll */ }
    if (verbindung) wiederNr = 0; else spaeterNeu(anlass);
  }, warte);
}

/** Antippen von „Nicht verbunden“: sofort neu versuchen, Wiederholungszähler zurücksetzen. */
export function jetztVerbinden() {
  clearTimeout(wiederTimer); wiederTimer = null; wiederNr = 0;
  return automatisch('Antippen');
}
export const aktuelleArt = () => (verbindung ? verbindung.art : null);

export async function ladeBruecke() {
  try { const t = await AsyncStorage.getItem(BRUECKE); return t ? { ...STANDARD_BRUECKE, ...JSON.parse(t) } : { ...STANDARD_BRUECKE }; }
  catch (e) { return { ...STANDARD_BRUECKE }; }
}
export async function sichereBruecke(b) { await AsyncStorage.setItem(BRUECKE, JSON.stringify(b)); }
export const brueckeEingerichtet = (b) => !!(b && b.adresse && b.passwort);

export async function trenne() {
  const v = verbindung; verbindung = null;
  if (v) { try { await v.trenne(); } catch (e) { /* egal */ } }
}

/** art: 'meshtastic' (Vorgabe) | 'meshcore' – aus der Gerätesuche. Der passende Kern wird aktiv. */
export async function verbindeFunkgeraet(id, art = 'meshtastic') {
  await trenne();
  const vorher = kern.art;
  const k = waehleKern(art, { merken: false });
  k.textPraefix = '';
  const verbinde = k.art === 'meshcore' ? verbindeMcBle : verbindeBle;
  let v;
  try {
    v = await verbinde(k, id, { aufGetrennt: () => {
      // verbindung ist noch gesetzt → nicht absichtlich getrennt (trenne() löscht sie vorher) → selbst neu verbinden
      if (verbindung && verbindung.art === 'bluetooth') { verbindung = null; spaeterNeu('nach Abbruch'); }
    } });
  } catch (e) {
    // Gerät der anderen Art nicht erreicht: zurück zum bisherigen Kern, dessen Chats bleiben sichtbar
    if (k.art !== vorher) { k.setzeZustand('getrennt'); waehleKern(vorher, { merken: false }); }
    throw e;
  }
  verbindung = { ...v, art: 'bluetooth' };
  waehleKern(k.art); // als zuletzt genutzte Art merken
  await AsyncStorage.setItem(LETZTES_GERAET, id);
  await AsyncStorage.setItem(GERAET_ART, k.art);
}

/** Zeitpunkt der letzten empfangenen Nachricht (minus Puffer) – ab da holt die Brücke nach */
function letzteEmpfangen() {
  let z = 0;
  for (const liste of kern.chats.values()) for (const n of liste) if (!n.meins && n.zeit > z) z = n.zeit;
  return z ? z - 10 * 60e3 : 0;
}

export async function verbindeUeberBruecke(b) {
  b = b || (await ladeBruecke());
  if (!brueckeEingerichtet(b)) throw new Error('Brücke nicht eingerichtet (Adresse und Passwort)');
  await trenne();
  const vorher = kern.art;
  const k = waehleKern('meshtastic', { merken: false }); // die Brücke spricht Meshtastic
  k.textPraefix = (b.name || '').trim();
  let v;
  try { v = await verbindeBrueckeMit(k, b); }
  catch (e) { if (vorher !== 'meshtastic') waehleKern(vorher, { merken: false }); throw e; }
  waehleKern('meshtastic');
  verbindung = { ...v, art: 'bruecke' };
  if (b.push) meldeBenachrichtigungen(b).catch((e) => kern.log('Benachrichtigungen: ' + e.message));
}
function verbindeBrueckeMit(k, b) {
  return verbindeBruecke(k, b.adresse, b.passwort, {
    nachholenSeit: letzteEmpfangen,
    aufGetrennt: (absichtlich) => { if (verbindung && verbindung.art === 'bruecke') verbindung = null; if (!absichtlich) spaeterNeu('nach Abbruch'); },
  });
}

/** Beim Start und beim Zurückkehren: Funkgerät per Bluetooth, sonst Brücke. Läuft nie doppelt.
 *  Es zählt die zuletzt genutzte Art: Ist MeshCore aktiv, wird nur das MeshCore-Gerät gesucht (die Brücke spricht Meshtastic);
 *  ist Meshtastic aktiv, bleibt alles wie bisher, ein gemerktes MeshCore-Gerät wird dabei übergangen. */
export function automatisch(anlass) {
  if (laeuft) return laeuft;
  laeuft = (async () => {
    try {
      if (verbindung) return;
      const gemerkt = await AsyncStorage.getItem(LETZTES_GERAET);
      const geraetArt = (await AsyncStorage.getItem(GERAET_ART)) || 'meshtastic';
      const id = gemerkt && geraetArt === kern.art ? gemerkt : null;
      const b = await ladeBruecke();
      const bruecke = kern.art === 'meshtastic' && brueckeEingerichtet(b);
      if (!id && !bruecke) return;
      kern.setzeZustand('verbinde'); // sofort sichtbar „Verbinde …“, auch während auf Bluetooth gewartet wird
      if (id && (await warteAufBluetooth((t) => kern.log(t), 4000))) {
        try { await verbindeFunkgeraet(id, geraetArt); return; } catch (e) { kern.log('Funkgerät nicht erreichbar (' + anlass + '): ' + e.message); kern.setzeZustand('getrennt'); }
      }
      if (bruecke) {
        try { await verbindeUeberBruecke(b); } catch (e) { kern.log('Brücke nicht erreichbar (' + anlass + '): ' + e.message); }
      }
    } finally {
      laeuft = null;
      if (!verbindung && kern.zustand !== 'getrennt') kern.setzeZustand('getrennt');
    }
  })();
  return laeuft;
}

// ---- Benachrichtigungen: die Brücke meldet neue Nachrichten per Push, auch wenn die App zu ist ------------------------
Notifications.setNotificationHandler({
  // In der offenen App erscheinen Nachrichten ohnehin im Chat
  handleNotification: async () => ({ shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false }),
});

export async function meldeBenachrichtigungen(b) {
  if (Platform.OS !== 'ios') return null;
  b = b || (await ladeBruecke());
  if (!brueckeEingerichtet(b)) throw new Error('Brücke nicht eingerichtet');
  let erlaubt = await Notifications.getPermissionsAsync();
  if (!erlaubt.granted && erlaubt.canAskAgain !== false) erlaubt = await Notifications.requestPermissionsAsync();
  if (!erlaubt.granted) { kern.log('Benachrichtigungen nicht erlaubt'); return { erlaubt: false }; }
  const t = await Notifications.getDevicePushTokenAsync();
  const r = await meldePush(b.adresse, b.passwort, { token: t.data, name: b.name || 'iPhone', stumm: b.oeffentlichMelden ? [] : ['k:0'], aus: !b.push });
  kern.log('Benachrichtigungen ' + (b.push ? 'angemeldet' : 'abgemeldet'), { geraete: r.geraete, push: r.push });
  return { erlaubt: true, ...r };
}

export async function protokollAnBruecke(text, version) {
  const b = await ladeBruecke();
  if (!brueckeEingerichtet(b)) throw new Error('Brücke nicht eingerichtet');
  return sendeProtokoll(b.adresse, b.passwort, b.name || 'iPhone', text, version);
}

/** Antippen einer Benachrichtigung: Schlüssel des Chats */
export function chatAusBenachrichtigung(antwort) {
  const d = (antwort && antwort.notification && antwort.notification.request.content.data) || {};
  return d.schluessel || (d.body && d.body.schluessel) || null;
}
