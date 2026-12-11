// Seriell- und TCP-Übertragung für den Webchat (Node). Beide sprechen das Meshtastic-Stromformat:
// 0x94 0xC3, Länge (2 Byte, big endian), dann ein Protobuf-Paket.
import net from 'node:net';
import { SerialPort } from 'serialport';

const S1 = 0x94, S2 = 0xc3, MAX = 512;

function rahmen(bytes) {
  const b = Buffer.alloc(4 + bytes.length);
  b[0] = S1; b[1] = S2; b.writeUInt16BE(bytes.length, 2); Buffer.from(bytes).copy(b, 4);
  return b;
}

/** Zerlegt den Bytestrom in Pakete; alles außerhalb eines Rahmens ist Geräteprotokoll (Debug-Text). */
function zerleger(aufPaket, aufText) {
  let puffer = Buffer.alloc(0); let text = '';
  return (stueck) => {
    puffer = Buffer.concat([puffer, stueck]);
    for (;;) {
      const i = puffer.indexOf(S1);
      if (i < 0) { text += puffer.toString('latin1'); puffer = Buffer.alloc(0); break; }
      if (i > 0) { text += puffer.subarray(0, i).toString('latin1'); puffer = puffer.subarray(i); }
      if (puffer.length < 4) break;
      if (puffer[1] !== S2) { text += puffer.subarray(0, 1).toString('latin1'); puffer = puffer.subarray(1); continue; }
      const laenge = puffer.readUInt16BE(2);
      if (laenge > MAX) { puffer = puffer.subarray(1); continue; }
      if (puffer.length < 4 + laenge) break;
      aufPaket(new Uint8Array(puffer.subarray(4, 4 + laenge)));
      puffer = puffer.subarray(4 + laenge);
    }
    if (text.includes('\n')) { const zeilen = text.split('\n'); text = zeilen.pop(); for (const z of zeilen) if (z.trim()) aufText(z.trim()); }
  };
}

/** kern.verbinde() erst nach dem Öffnen; gibt { schliesse } zurück */
export function verbindeSeriell(kern, pfad, { geraeteLog = false } = {}) {
  return new Promise((ok, fehl) => {
    const port = new SerialPort({ path: pfad, baudRate: 115200 }, (e) => {
      if (e) return fehl(e);
      const teile = zerleger((p) => kern.empfange(p), (z) => { if (geraeteLog) kern.log('Gerät: ' + z); });
      port.on('data', teile);
      port.on('close', () => kern.getrennt('Port geschlossen'));
      port.on('error', (er) => kern.log('Port-Fehler: ' + er.message));
      const transport = { art: 'seriell', sende: (bytes) => new Promise((ja, nein) => port.write(rahmen(bytes), (er) => (er ? nein(er) : ja()))) };
      // Gerät aufwecken (wie die offizielle Bibliothek: eine Reihe START2-Bytes), dann Konfiguration anfordern
      port.write(Buffer.alloc(32, S2), () => setTimeout(() => { kern.verbinde(transport); ok({ schliesse: () => new Promise((r) => port.close(() => r())) }); }, 100));
    });
  });
}

export function verbindeTcp(kern, host, port = 4403) {
  return new Promise((ok, fehl) => {
    const sock = net.connect({ host, port }, () => {
      const transport = { art: 'tcp', sende: (bytes) => new Promise((ja, nein) => sock.write(rahmen(bytes), (er) => (er ? nein(er) : ja()))) };
      kern.verbinde(transport);
      ok({ schliesse: () => new Promise((r) => { sock.end(); r(); }) });
    });
    sock.on('data', zerleger((p) => kern.empfange(p), () => {}));
    sock.on('error', (e) => { kern.log('TCP-Fehler: ' + e.message); fehl(e); });
    sock.on('close', () => kern.getrennt('TCP geschlossen'));
  });
}
