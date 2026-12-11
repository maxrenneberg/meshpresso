// Ein Kern für die ganze App, mit AsyncStorage als Speicher, und ein Hook, der bei jeder Änderung neu zeichnet.
import { useEffect, useReducer } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MeshKern } from './mesh/kern';

const speicher = {
  lade: async (name) => { const t = await AsyncStorage.getItem(name); return t ? JSON.parse(t) : null; },
  sichere: async (name, wert) => AsyncStorage.setItem(name, JSON.stringify(wert)),
};

export const kern = new MeshKern({ speicher });
export const geladen = kern.ladeGespeichert();

/** Zeichnet neu, wenn sich etwas tut. arten: welche Ereignisse zählen (Standard: alles außer log). */
export function useKern(arten = null) {
  const [, tick] = useReducer((x) => x + 1, 0);
  useEffect(() => kern.abonniere((art) => {
    if (arten ? arten.includes(art) : art !== 'log') tick();
  }), [arten && arten.join(',')]);
  return kern;
}
