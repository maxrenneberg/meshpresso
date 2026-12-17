// Bluetooth-Übertragung (react-native-ble-plx) für den MeshCore-Kern.
// Die Companion-Firmware bietet den Nordic-UART-Dienst (src/helpers/esp32/SerialBLEInterface.cpp): Die App schreibt Rahmen auf
// 6E400002 (mit Antwort), das Gerät meldet Rahmen über Benachrichtigungen von 6E400003 – eine Benachrichtigung ist ein Rahmen.
// Anders als bei Meshtastic wird nichts ausgelesen. Beide Merkmale verlangen eine verschlüsselte Kopplung mit PIN; solange
// die Kopplung läuft, verwirft das Gerät Befehle. Der Kern wiederholt deshalb seine erste Anfrage (McKern.anmelden).
// UNGETESTET AM GERÄT: dieser Teil lässt sich ohne Hardware nicht prüfen (siehe PROTOKOLL-meshcore-app.md).
import { mgr } from './ble.js';
import { MC_DIENST } from './geraeteart.js';
import { zuBase64, ausBase64 } from './utf8.js';

const SCHREIBEN = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // App → Gerät
const MELDEN = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';    // Gerät → App
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Verbindet kern (McKern) mit dem Gerät. Gibt { trenne } zurück. aufGetrennt() bei Verbindungsverlust. */
export async function verbindeMcBle(kern, geraeteId, { aufGetrennt } = {}) {
  const m = mgr(); const log = (t, d) => kern.log(t, d);
  log('Verbinde mit ' + geraeteId + ' (MeshCore)');
  kern.setzeZustand('verbinde');
  // Die Firmware handelt höchstens 176 Byte aus (BLEDevice::setMTU(MAX_FRAME_SIZE)); iOS wählt selbst, Android fragt hier an
  let geraet = await m.connectToDevice(geraeteId, { timeout: 15000, requestMTU: 185 });
  geraet = await geraet.discoverAllServicesAndCharacteristics();
  log('Dienste gefunden, MTU ' + geraet.mtu);

  let aktiv = true, abo = null, aboFehler = 0;
  // Benachrichtigungen abonnieren. Schlägt das fehl, koppelt das Telefon meist gerade (PIN-Abfrage) – später erneut versuchen.
  const abonniere = () => {
    if (!aktiv) return;
    try { if (abo) abo.remove(); } catch (e) { /* egal */ }
    abo = geraet.monitorCharacteristicForService(MC_DIENST, MELDEN, (fehler, merkmal) => {
      if (fehler) {
        if (!aktiv) return;
        aboFehler++;
        log('Benachrichtigungen: ' + fehler.message + ' (' + aboFehler + ')');
        if (aboFehler < 20) setTimeout(abonniere, 1500);
        return;
      }
      aboFehler = 0;
      const b = ausBase64((merkmal && merkmal.value) || '');
      if (b.length) kern.empfange(b);
    });
  };

  const transport = {
    art: 'bluetooth',
    // Ein Schreibvorgang = ein Rahmen. Der Kern schickt immer nur einen Befehl und wartet auf die Antwort.
    sende: (bytes) => geraet.writeCharacteristicWithResponseForService(MC_DIENST, SCHREIBEN, zuBase64(bytes)),
    // Das Gerät antwortet nicht (falsche PIN, kein MeshCore): Verbindung abbauen, der Rest läuft über onDeviceDisconnected
    abbruch: () => { m.cancelDeviceConnection(geraeteId).catch(() => {}); },
  };

  const trennAbo = m.onDeviceDisconnected(geraeteId, (fehler) => {
    aktiv = false; clearInterval(takt);
    try { if (abo) abo.remove(); } catch (e) { /* egal */ }
    trennAbo.remove();
    kern.getrennt(fehler ? fehler.message : 'Gerät hat getrennt');
    if (aufGetrennt) aufGetrennt();
  });
  // Jede Minute: Funkwerte lesen und nachsehen, ob Nachrichten warten (falls eine Meldung 0x83 verloren ging)
  const takt = setInterval(() => { if (aktiv) kern.herzschlag(); }, 60000);

  abonniere();
  await pause(200);
  kern.verbinde(transport); // der erste Schreibvorgang löst bei Bedarf die Kopplung aus
  return {
    trenne: async () => {
      aktiv = false; clearInterval(takt);
      try { if (abo) abo.remove(); } catch (e) { /* egal */ }
      try { await m.cancelDeviceConnection(geraeteId); } catch (e) { /* schon getrennt */ }
    },
  };
}
