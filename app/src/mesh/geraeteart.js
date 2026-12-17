// Woran die Gerätesuche Meshtastic- und MeshCore-Funkgeräte erkennt. Ohne Abhängigkeiten, damit es sich in Node testen lässt.
export const DIENST = '6ba1b218-15a8-461f-9fa8-5dcae273eafd';     // Meshtastic
export const MC_DIENST = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';  // MeshCore: Nordic-UART-Dienst (SerialBLEInterface.cpp)
export const NETZNAME = { meshtastic: 'Meshtastic', meshcore: 'MeshCore' };

/** dienste: beworbene Dienst-UUIDs, name: Bluetooth-Name. Ergebnis { art, vermutet } oder null (kein Funkgerät).
 *  Den Nordic-UART-Dienst nutzen auch andere Geräte. Die Companion-Firmware nennt sich „MeshCore-<Name>“
 *  (BLE_NAME_PREFIX in MyMesh.h); der Name lässt sich am Gerät aber ändern oder fehlt in der ersten Meldung –
 *  dann gilt die Art nur als vermutet. */
export function geraeteArt(dienste, name) {
  const d = (dienste || []).map((u) => String(u).toLowerCase());
  if (d.includes(DIENST)) return { art: 'meshtastic', vermutet: false };
  if (d.includes(MC_DIENST)) return { art: 'meshcore', vermutet: !/^meshcore/i.test(String(name || '')) };
  return null;
}
