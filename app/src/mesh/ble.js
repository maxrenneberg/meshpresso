// Bluetooth-Übertragung (react-native-ble-plx) für den Meshtastic-Kern; die Gerätesuche findet auch MeshCore (Übertragung: mcble.js).
// Meshtastic-Dienst: toRadio schreiben, fromRadio lesen bis leer, fromNum meldet neue Pakete.
// Beim ersten Zugriff fragt iOS nach der Kopplungs-PIN (steht auf dem Display des Geräts).
import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, State } from 'react-native-ble-plx';
import { zuBase64, ausBase64 } from './utf8.js';
import { DIENST, geraeteArt, NETZNAME } from './geraeteart.js';

export { DIENST };
const TO_RADIO = 'f75c76d2-129e-4dad-a1dd-7866124401e7';
const FROM_RADIO = '2c55e69e-4993-11ed-b878-0242ac120002';
const FROM_NUM = 'ed9da18c-a800-4f66-a670-aa7547e34453';

let manager = null;
/** Ein BleManager für die ganze App (auch mcble.js benutzt ihn) */
export const mgr = () => (manager || (manager = new BleManager()));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Android fragt Bluetooth-Rechte zur Laufzeit ab (ab Android 12 Suchen/Verbinden, davor Standort). iOS: immer true. */
async function androidRechte(log) {
  if (Platform.OS !== 'android') return true;
  const P = PermissionsAndroid.PERMISSIONS;
  const noetig = Platform.Version >= 31 ? [P.BLUETOOTH_SCAN, P.BLUETOOTH_CONNECT] : [P.ACCESS_FINE_LOCATION];
  const r = await PermissionsAndroid.requestMultiple(noetig);
  const fehlt = noetig.filter((x) => r[x] !== PermissionsAndroid.RESULTS.GRANTED);
  log('Android-Rechte: ' + (fehlt.length ? 'fehlt ' + fehlt.join(', ') : 'erteilt'));
  return fehlt.length === 0;
}

/** Bluetooth-Zustand abwarten (PoweredOn). Meldet Zwischenstände über log. */
export async function warteAufBluetooth(log, frist = 8000) {
  if (!(await androidRechte(log))) return false;
  const m = mgr();
  let st = await m.state();
  log('Bluetooth-Zustand: ' + st);
  if (st === State.PoweredOn) return true;
  return new Promise((ok) => {
    const t = setTimeout(() => { sub.remove(); ok(false); }, frist);
    const sub = m.onStateChange((s) => { log('Bluetooth-Zustand: ' + s); if (s === State.PoweredOn) { clearTimeout(t); sub.remove(); ok(true); } }, true);
  });
}

/** Sucht Meshtastic- und MeshCore-Geräte. aufTreffer({ id, name, rssi, art, vermutet }) je neuem Gerät, art: 'meshtastic' | 'meshcore';
 *  gibt stop() zurück. Zählt alle gesehenen Geräte mit. */
export function sucheGeraete(aufTreffer, log, aufZaehler) {
  const m = mgr(); const gesehen = new Map(); let alle = 0;
  m.startDeviceScan(null, { allowDuplicates: false }, (fehler, geraet) => {
    if (fehler) { log('Suche: Fehler ' + fehler.message); return; }
    alle++;
    const funk = geraeteArt(geraet.serviceUUIDs, geraet.name || geraet.localName);
    if (aufZaehler) aufZaehler(alle);
    if (!funk) return;
    if (gesehen.has(geraet.id)) return;
    const t = { id: geraet.id, name: geraet.name || geraet.localName || NETZNAME[funk.art], rssi: geraet.rssi, art: funk.art, vermutet: funk.vermutet };
    gesehen.set(geraet.id, t);
    log('Gefunden: ' + t.name + ' (' + NETZNAME[t.art] + (t.vermutet ? ', vermutet' : '') + ', ' + t.rssi + ' dBm)');
    aufTreffer(t);
  });
  return () => { try { m.stopDeviceScan(); } catch (e) { /* schon gestoppt */ } };
}

/** Verbindet kern mit dem Gerät. Gibt { trenne } zurück. aufGetrennt() bei Verbindungsverlust. */
export async function verbindeBle(kern, geraeteId, { aufGetrennt } = {}) {
  const m = mgr(); const log = (t, d) => kern.log(t, d);
  log('Verbinde mit ' + geraeteId);
  kern.setzeZustand('verbinde');
  let geraet = await m.connectToDevice(geraeteId, { timeout: 15000, requestMTU: 512 });
  geraet = await geraet.discoverAllServicesAndCharacteristics();
  log('Dienste gefunden, MTU ' + geraet.mtu);

  let leertLaeuft = false, nochmal = false, aktiv = true, lesefehler = 0;
  const leere = async () => {
    if (leertLaeuft) { nochmal = true; return; }
    leertLaeuft = true;
    try {
      do {
        nochmal = false;
        for (let i = 0; i < 400 && aktiv; i++) {
          const c = await geraet.readCharacteristicForService(DIENST, FROM_RADIO);
          const b = ausBase64(c.value || '');
          if (!b.length) break;
          kern.empfange(b);
        }
      } while (nochmal && aktiv);
      lesefehler = 0;
    } catch (e) {
      lesefehler++;
      log('Lesen fehlgeschlagen (' + lesefehler + '): ' + e.message);
      // Beim ersten Mal koppelt iOS gerade (PIN-Abfrage) – später erneut versuchen
      if (aktiv && lesefehler < 20) setTimeout(leere, 1500);
    } finally { leertLaeuft = false; }
  };

  const transport = {
    art: 'bluetooth',
    sende: async (bytes) => {
      await geraet.writeCharacteristicWithResponseForService(DIENST, TO_RADIO, zuBase64(bytes));
      setTimeout(leere, 120); // Antwort abholen
    },
  };

  const abo = geraet.monitorCharacteristicForService(DIENST, FROM_NUM, (fehler) => {
    if (fehler) { if (aktiv) log('fromNum: ' + fehler.message); return; }
    leere();
  });
  const trennAbo = m.onDeviceDisconnected(geraeteId, (fehler) => {
    aktiv = false; clearInterval(takt); try { abo.remove(); } catch (e) { /* egal */ }
    trennAbo.remove();
    kern.getrennt(fehler ? fehler.message : 'Gerät hat getrennt');
    if (aufGetrennt) aufGetrennt();
  });
  // Rückfall: falls eine fromNum-Meldung verloren geht, alle 10 s nachsehen; dazu ein Lebenszeichen je Minute
  let schlag = 0;
  const takt = setInterval(() => { leere(); if (++schlag % 6 === 0) kern.herzschlag(); }, 10000);

  await pause(200);
  kern.verbinde(transport); // wantConfig schreiben; der Schreibvorgang löst bei Bedarf die Kopplung aus
  // Während der PIN-Abfrage geht die erste Anfrage oft verloren: nach 8 s ohne Konfiguration neu anfordern (höchstens 5-mal)
  let versuch = 0;
  const wache = setInterval(() => {
    if (!aktiv || kern.zustand === 'bereit' || ++versuch > 5) { clearInterval(wache); return; }
    log('Noch keine Konfiguration – neue Anfrage (' + versuch + ')');
    kern.verbinde(transport);
  }, 8000);
  return {
    trenne: async () => {
      aktiv = false; clearInterval(takt);
      try { abo.remove(); } catch (e) { /* egal */ }
      try { await m.cancelDeviceConnection(geraeteId); } catch (e) { /* schon getrennt */ }
    },
  };
}
