// Übertragung über die Brücke (WebSocket zum Server mit dem Funkgerät). Läuft mit dem WebSocket von React Native und von Node.
// Binärrahmen = rohe Meshtastic-Pakete wie über Bluetooth; nach dem Laden der Konfiguration holt die App verpasste Nachrichten nach.
import { utf8, zuBase64 } from './utf8.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** adresse: https://… der Brücke. Gibt { trenne } zurück. aufGetrennt() bei Verbindungsverlust. */
export function verbindeBruecke(kern, adresse, passwort, { aufGetrennt, nachholenSeit = () => 0 } = {}) {
  const basis = String(adresse || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(basis)) return Promise.reject(new Error('Adresse muss mit https:// beginnen'));
  const url = basis.replace(/^http/, 'ws') + '/api/funk' + (passwort ? '?pw=' + encodeURIComponent(passwort) : '');
  kern.log('Verbinde mit der Brücke ' + basis);
  kern.setzeZustand('verbinde');
  return new Promise((ok, fehl) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    let offen = false, beendet = false, nachgeholt = false;
    const frist = setTimeout(() => { if (!offen) { try { ws.close(); } catch (e) { /* egal */ } fehl(new Error('Brücke antwortet nicht')); } }, 15000);
    const abo = kern.abonniere((art, z) => {
      if (art === 'zustand' && z === 'bereit' && !nachgeholt && offen) {
        nachgeholt = true; const seit = nachholenSeit();
        ws.send(JSON.stringify({ nachholen: seit })); kern.log('Brücke: verpasste Nachrichten anfordern', { seit: seit ? new Date(seit).toISOString() : 'alles' });
      }
    });
    const transport = {
      art: 'bruecke',
      sende: async (bytes) => {
        if (ws.readyState !== 1) throw new Error('Brücke nicht verbunden');
        ws.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      },
    };
    ws.onopen = async () => {
      offen = true; clearTimeout(frist);
      kern.log('Brücke verbunden');
      await pause(100);
      kern.verbinde(transport);
      ok({ trenne: async () => { beendet = true; try { ws.close(); } catch (e) { /* egal */ } } });
    };
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        let m; try { m = JSON.parse(e.data); } catch (er) { return; }
        if (m.nachgeholt !== undefined) kern.log('Brücke: ' + m.nachgeholt + ' Pakete nachgeholt');
        if (m.fehler) kern.log('Brücke meldet: ' + m.fehler);
        return;
      }
      kern.empfange(new Uint8Array(e.data));
    };
    ws.onerror = (e) => { kern.log('Brücke: Fehler ' + (e && e.message ? e.message : '')); };
    ws.onclose = (e) => {
      clearTimeout(frist); abo();
      if (!offen) { fehl(new Error(e && e.code === 1006 ? 'Brücke nicht erreichbar oder Passwort falsch' : 'Brücke geschlossen (' + (e && e.code) + ')')); kern.setzeZustand('getrennt'); return; }
      kern.getrennt(beendet ? 'getrennt' : 'Brücke geschlossen');
      if (aufGetrennt) aufGetrennt(beendet);
    };
  });
}

/** Protokoll der App an die Brücke schicken */
export async function sendeProtokoll(adresse, passwort, name, text, version) {
  const r = await fetch(String(adresse).replace(/\/+$/, '') + '/api/applog', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(passwort ? { Authorization: 'Basic ' + basic(passwort) } : {}) },
    body: JSON.stringify({ name, text, version }),
  });
  if (!r.ok) throw new Error('Brücke antwortet ' + r.status);
  return r.json();
}

/** iPhone für Benachrichtigungen an- oder abmelden */
export async function meldePush(adresse, passwort, daten) {
  const r = await fetch(String(adresse).replace(/\/+$/, '') + '/api/push', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(passwort ? { Authorization: 'Basic ' + basic(passwort) } : {}) },
    body: JSON.stringify(daten),
  });
  if (!r.ok) throw new Error('Brücke antwortet ' + r.status);
  return r.json();
}

const basic = (pw) => zuBase64(utf8('app:' + pw)); // Benutzer egal
