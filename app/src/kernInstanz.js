// Die Kerne der App – einer je Funknetz (Meshtastic, MeshCore), beide mit AsyncStorage als Speicher – und ein Hook, der bei
// jeder Änderung neu zeichnet. Aktiv ist immer genau einer: `kern`. Welcher, entscheidet das gewählte Funkgerät
// (verbindung.js); die zuletzt genutzte Art wird gemerkt. Die Oberfläche benutzt nur `kern` und fragt nie nach der Art,
// sondern nach kern.kann, kern.netz und den gemeinsamen Abfragen.
import { useEffect, useReducer } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MeshKern } from './mesh/kern';
import { McKern } from './mesh/mckern';

const speicher = {
  lade: async (name) => { const t = await AsyncStorage.getItem(name); return t ? JSON.parse(t) : null; },
  sichere: async (name, wert) => AsyncStorage.setItem(name, JSON.stringify(wert)),
};
const KERNART = 'meshpresso-kernart';

export const kerne = { meshtastic: new MeshKern({ speicher }), meshcore: new McKern({ speicher }) };
let aktiv = kerne.meshtastic;
/** Der aktive Kern, als Stellvertreter: Jeder Zugriff geht an den gerade aktiven Kern. So bleibt `import { kern }` überall
 *  gültig, auch nach einem Wechsel – unabhängig davon, ob der Bündler veränderliche Exporte nachführt.
 *  Wer einen Kern festhalten muss (die Übertragung gehört zu genau einem), nimmt aktiverKern() oder das Ergebnis von waehleKern(). */
export const kern = new Proxy({}, {
  get: (_, name) => { const w = aktiv[name]; return typeof w === 'function' ? w.bind(aktiv) : w; },
  set: (_, name, wert) => { aktiv[name] = wert; return true; },
  has: (_, name) => name in aktiv,
});
export const aktiverKern = () => aktiv;
const wechselHorcher = new Set();

/** Aktiven Kern wählen ('meshtastic' | 'meshcore'). merken: als zuletzt genutzte Art speichern. */
export function waehleKern(art, { merken = true } = {}) {
  const neu = kerne[art] || kerne.meshtastic;
  if (merken) AsyncStorage.setItem(KERNART, neu.art).catch(() => {});
  if (neu !== aktiv) {
    aktiv = neu;
    for (const fn of [...wechselHorcher]) { try { fn(neu); } catch (e) { /* Horcher-Fehler nicht weitertragen */ } }
  }
  return aktiv;
}
/** fn(kern) nach jedem Wechsel des aktiven Kerns; gibt die Abmeldung zurück */
export function beiKernwechsel(fn) { wechselHorcher.add(fn); return () => wechselHorcher.delete(fn); }

export const geladen = (async () => {
  await Promise.all([kerne.meshtastic.ladeGespeichert(), kerne.meshcore.ladeGespeichert()]);
  try { if ((await AsyncStorage.getItem(KERNART)) === 'meshcore') waehleKern('meshcore', { merken: false }); } catch (e) { /* bleibt Meshtastic */ }
})();

/** Zeichnet neu, wenn sich etwas tut. arten: welche Ereignisse zählen (Standard: alles außer log). */
export function useKern(arten = null) {
  const [, tick] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    const horche = (art) => { if (arten ? arten.includes(art) : art !== 'log') tick(); };
    let ab = aktiv.abonniere(horche);
    const abWechsel = beiKernwechsel((neu) => { ab(); ab = neu.abonniere(horche); tick(); });
    return () => { abWechsel(); ab(); };
  }, [arten && arten.join(',')]);
  return kern;
}
