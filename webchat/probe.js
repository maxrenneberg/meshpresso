// Probe: verbindet den Kern über USB mit einem Gerät, liest die Konfiguration und zeigt Kanäle, Knoten und Chats.
//   node probe.js /dev/cu.usbmodem21201 [--sende "Text" --kanal 1] [--warte 20]
import { MeshKern, knotenId } from '../app/src/mesh/kern.js';
import { verbindeSeriell } from './strom.js';

const arg = (n, std) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : std; };
const pfad = process.argv[2];
const kern = new MeshKern();
kern.abonniere((art, d) => {
  if (art === 'log' && !/^Nachricht empfangen|^Zustand/.test(d.text)) console.log('LOG', d.text, d.daten ? JSON.stringify(d.daten) : '');
  if (art === 'nachricht' && d.n) console.log('NACHRICHT', d.schluessel, kern.name(d.n.von), JSON.stringify(d.n.text), d.n.reaktionen && d.n.reaktionen.length ? JSON.stringify(d.n.reaktionen) : '');
  if (art === 'status') console.log('STATUS', d.n.id, d.n.status, d.n.grund || '');
});

const v = await verbindeSeriell(kern, pfad);
const start = Date.now();
while (kern.zustand !== 'bereit' && Date.now() - start < 30000) await new Promise((r) => setTimeout(r, 200));
console.log('\nZustand', kern.zustand, 'nach', Date.now() - start, 'ms; Zähler', JSON.stringify(kern.zaehler));
console.log('Ich', JSON.stringify(kern.ich), 'Gerät', JSON.stringify(kern.geraet));
console.log('Kanäle', JSON.stringify(kern.kanaele));
const kl = kern.knotenListe();
console.log('Knoten', kl.length, 'direkt', kl.filter((k) => k.hops === 0).length);
for (const k of kl.slice(0, 8)) console.log('  ', knotenId(k.num), k.lang, 'hops', k.hops, 'snr', k.snr);
console.log('Chatliste', JSON.stringify(kern.chatListe().map((c) => [c.schluessel, c.titel, c.ungelesen])));

const text = arg('--sende');
if (text) {
  const n = kern.sendeText({ art: 'kanal', index: Number(arg('--kanal', '1')) }, text);
  console.log('gesendet id', n.id);
}
const warte = Number(arg('--warte', text ? '25' : '0'));
if (warte) { console.log('warte', warte, 's auf Bestätigungen und Nachrichten …'); await new Promise((r) => setTimeout(r, warte * 1000)); }
for (const [s, l] of kern.chats) for (const n of l) if (n.meins) console.log('EIGENE', s, n.id, n.status, n.grund || '');
await v.schliesse();
process.exit(0);
