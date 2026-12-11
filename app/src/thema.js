// Farbschema: folgt der Systemeinstellung, hell ist Standard.
import { useMemo } from 'react';
import { StyleSheet, useColorScheme } from 'react-native';

export const HELL = {
  name: 'hell', dunkel: false,
  bg: '#FFFFFF',          // Grundfläche (Listen)
  kopf: '#F6F6F6',        // Kopfzeilen, Tableiste
  karte: '#F2F3F5',       // Karten, Felder, Chips
  rand: '#D9DDE1',        // Trennlinien
  text: '#111B21',        // Haupttext
  sub: '#667781',         // Zweittext
  grau: '#8696A0',        // Platzhalter, inaktiv
  akzent: '#128C7E',      // Kopf-/Aktivfarbe (Grün dunkel)
  akzentHell: '#25D366',  // Senden-Knopf, Zähler, Aktionsknöpfe
  aufAkzent: '#FFFFFF',   // Text auf akzent/akzentHell
  chatBg: '#EFEAE2',      // Chat-Hintergrund (helles Beige)
  blaseIch: '#DCF8C6',    // eigene Blasen rechts
  blaseDu: '#FFFFFF',     // fremde Blasen links
  blaseText: '#111B21',
  blaseZeit: '#667781',
  zitatBg: 'rgba(0,0,0,0.06)',
  datumBg: '#E1F2FB',     // Datumstrenner
  eingabeBg: '#FFFFFF',
  warnBg: '#FFF4D6',      // Eltern-Hinweis (Ruhezeit), Als-Banner
  blau: '#53BDEB', gelb: '#D99A00', rot: '#D0342C', gruen: '#25D366', lila: '#7A5AF8',
  schatten: { shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 1.5, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
};

export const DUNKEL = {
  name: 'dunkel', dunkel: true,
  bg: '#111B21', kopf: '#1F2C34', karte: '#1F2C34', rand: '#2A3942', text: '#E9EDEF', sub: '#8696A0', grau: '#6C7A8A',
  akzent: '#00A884', akzentHell: '#00A884', aufAkzent: '#111B21',
  chatBg: '#0B141A', blaseIch: '#005C4B', blaseDu: '#202C33', blaseText: '#E9EDEF', blaseZeit: '#9FB0BF',
  zitatBg: 'rgba(0,0,0,0.25)', datumBg: '#1F2C34', eingabeBg: '#2A3942', warnBg: '#2B2A16',
  blau: '#53BDEB', gelb: '#F1C40F', rot: '#E74C3C', gruen: '#25D366', lila: '#7A5AF8',
  schatten: {},
};

/** Aktuelles Farbschema: Systemeinstellung, Standard hell. */
export function useThema() {
  const schema = useColorScheme();
  return schema === 'dark' ? DUNKEL : HELL;
}

const CACHE = new Map(); // bauer -> Map(thema -> StyleSheet)
/** Stylesheet je Farbschema, einmal gebaut und gemerkt: const s = useStile(stilBauer) mit stilBauer = (T) => ({ … }). */
export function useStile(bauer) {
  const T = useThema();
  return useMemo(() => {
    let je = CACHE.get(bauer);
    if (!je) { je = new Map(); CACHE.set(bauer, je); }
    if (!je.has(T)) je.set(T, StyleSheet.create(bauer(T)));
    return je.get(T);
  }, [T, bauer]);
}

/** Farbe eines Avatars aus dem Namen (gleich in beiden Schemata, kräftig genug für weiße Initialen). */
const AVATAR_FARBEN = ['#128C7E', '#1F8A70', '#B85C38', '#2E86AB', '#8E44AD', '#C0392B', '#16A085', '#D35400'];
export const avatarFarbe = (s) => { let h = 0; for (const c of String(s || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return AVATAR_FARBEN[h % AVATAR_FARBEN.length]; };
export const initiale = (s) => (String(s || '?').trim()[0] || '?').toUpperCase();
