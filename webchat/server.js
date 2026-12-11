// Meshpresso-Webchat: ein Funkgerät per USB oder WLAN (TCP 4403), derselbe Kern wie die App, dazu eine Weboberfläche.
//   MESH_SERIELL=/dev/ttyACM0 node server.js        Funkgerät am USB (MESH_SERIELL=auto sucht selbst unter /dev/serial/by-id)
//   MESH_TCP=192.168.8.60 node server.js            Funkgerät im WLAN (Heltec, Station G2 …)
// Weitere Variablen: PORT (8099), DATEN (./daten), WEBCHAT_PASSWORT (dann Anmeldung per Basic-Auth, Benutzer beliebig)
// Brücke für die App (WebSocket /api/funk, Push, App-Protokolle): siehe bruecke.js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshKern, knotenId } from '../app/src/mesh/kern.js';
import { verbindeSeriell, verbindeTcp } from './strom.js';
import { baueBruecke } from './bruecke.js';

const HIER = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8099);
const DATEN = process.env.DATEN || path.join(HIER, 'daten');
const PASSWORT = process.env.WEBCHAT_PASSWORT || '';
fs.mkdirSync(DATEN, { recursive: true });

const speicher = {
  lade: async (name) => { try { return JSON.parse(fs.readFileSync(path.join(DATEN, name + '.json'), 'utf8')); } catch (e) { return null; } },
  sichere: async (name, wert) => { const p = path.join(DATEN, name + '.json'); fs.writeFileSync(p + '.neu', JSON.stringify(wert)); fs.renameSync(p + '.neu', p); },
};
const protokollDatei = fs.createWriteStream(path.join(DATEN, 'protokoll.log'), { flags: 'a' });
const kern = new MeshKern({ speicher, protokoll: (z) => protokollDatei.write(new Date(z.zeit).toISOString() + ' ' + z.text + (z.daten ? ' ' + JSON.stringify(z.daten) : '') + '\n') });
await kern.ladeGespeichert();

// ---- Verbindung zum Funkgerät, bei Verlust alle 10 s neu -----------------------------------------------------------
let verbindung = null, verbindetGerade = false;
// MESH_SERIELL=auto: das erste Meshtastic-taugliche USB-Gerät unter /dev/serial/by-id (Zigbee-Stick ausgenommen)
function findeSeriell() {
  const w = process.env.MESH_SERIELL;
  if (w !== 'auto') return w;
  let namen = []; try { namen = fs.readdirSync('/dev/serial/by-id'); } catch (e) { return null; }
  const passend = namen.filter((n) => /CP210|Silicon_Labs|Espressif|Heltec|RAK|Seeed|CH910|CH340|1a86|ThinkNode|nRF|Adafruit|Meshtastic/i.test(n) && !/Sonoff|Zigbee|Itead|ConBee|SkyConnect|ZBDongle/i.test(n));
  return passend.length ? '/dev/serial/by-id/' + passend.sort()[0] : null;
}
async function verbinde() {
  if (verbindung || verbindetGerade) return;
  verbindetGerade = true;
  try {
    if (process.env.MESH_TCP) { const [h, pt] = process.env.MESH_TCP.split(':'); verbindung = await verbindeTcp(kern, h, Number(pt || 4403)); }
    else if (process.env.MESH_SERIELL) {
      const pfad = findeSeriell();
      if (!pfad) { if (!verbinde.gemeldet) kern.log('Kein Funkgerät am USB gefunden – ich sehe alle 15 s nach'); verbinde.gemeldet = true; return; }
      verbinde.gemeldet = false; kern.log('Funkgerät: ' + pfad);
      verbindung = await verbindeSeriell(kern, pfad);
    } else { kern.log('Weder MESH_SERIELL noch MESH_TCP gesetzt'); }
  } catch (e) { kern.log('Verbinden fehlgeschlagen: ' + e.message); verbindung = null; }
  finally { verbindetGerade = false; }
}
kern.abonniere((art, d) => { if (art === 'zustand' && d === 'getrennt') verbindung = null; });
setInterval(() => { if (!verbindung) verbinde(); }, 15000);
setInterval(() => kern.herzschlag(), 5 * 60 * 1000);
verbinde();

// ---- Ereignisse an Browser (Server-Sent Events) --------------------------------------------------------------------
const zuhoerer = new Set();
kern.abonniere((art, d) => {
  if (art === 'log') return;
  const daten = art === 'nachricht' || art === 'status' ? { schluessel: d.schluessel || null, n: d.n || null } : null;
  const zeile = 'event: ' + art + '\ndata: ' + JSON.stringify(daten) + '\n\n';
  for (const res of zuhoerer) res.write(zeile);
});
setInterval(() => { for (const res of zuhoerer) res.write(': lebt\n\n'); }, 25000);

// ---- HTTP -------------------------------------------------------------------------------------------------------------
const TYPEN = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const antworte = (res, code, wert) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(wert)); };
const lies = (req, max = 1e5) => new Promise((ok, fehl) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > max) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { fehl(e); } }); });

function stand() {
  return {
    zustand: kern.zustand, ich: kern.ich, geraet: kern.geraet, kanaele: kern.kanaele,
    chats: kern.chatListe(), knoten: kern.knotenListe().map((k) => ({ ...k, name: k.lang || k.id })), zaehler: kern.zaehler,
    namen: Object.fromEntries([...kern.knoten.values()].map((k) => [k.num, k.lang || k.kurz || k.id])),
  };
}

// Anmeldung: Basic-Auth (Benutzer beliebig) oder ?pw= (für den WebSocket der App)
function passwortOk(req, pwParam) {
  if (!PASSWORT) return true;
  const a = String(req.headers.authorization || ''); const pw = a.startsWith('Basic ') ? Buffer.from(a.slice(6), 'base64').toString().split(':').slice(1).join(':') : '';
  return pw === PASSWORT || pwParam === PASSWORT;
}
const bruecke = baueBruecke({
  kern, daten: DATEN, passwortOk,
  sendeAnGeraet: (bytes) => { if (!kern.transport) throw new Error('nicht verbunden'); return kern.transport.sende(bytes); },
});

const server = http.createServer(async (req, res) => {
  if (!passwortOk(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Meshpresso"' }); res.end('Anmeldung nötig'); return; }
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/') && (await bruecke.api(req, res, url, lies, antworte)) !== false) return;
    if (url.pathname === '/api/stand') return antworte(res, 200, stand());
    if (url.pathname === '/api/chat') {
      const s = url.searchParams.get('s') || '';
      if (url.searchParams.get('gelesen')) kern.markiereGelesen(s);
      return antworte(res, 200, { schluessel: s, nachrichten: (kern.chats.get(s) || []).slice(-300) });
    }
    if (url.pathname === '/api/senden' && req.method === 'POST') {
      const b = await lies(req);
      const s = String(b.schluessel || '');
      const ziel = s.startsWith('k:') ? { art: 'kanal', index: Number(s.slice(2)) } : { art: 'direkt', num: Number(s.slice(2)) >>> 0 };
      const n = kern.sendeText(ziel, b.text, { antwortAuf: Number(b.antwortAuf || 0) });
      return antworte(res, 200, { ok: true, n });
    }
    if (url.pathname === '/api/reaktion' && req.method === 'POST') {
      const b = await lies(req); kern.reagiere(String(b.schluessel), Number(b.id) >>> 0, String(b.emoji));
      return antworte(res, 200, { ok: true });
    }
    if (url.pathname === '/api/wiederholen' && req.method === 'POST') { const b = await lies(req); kern.wiederhole(String(b.schluessel), Number(b.id) >>> 0); return antworte(res, 200, { ok: true }); }
    if (url.pathname === '/api/verwerfen' && req.method === 'POST') { const b = await lies(req); kern.verwirf(String(b.schluessel), Number(b.id) >>> 0); return antworte(res, 200, { ok: true }); }
    if (url.pathname === '/api/protokoll') return antworte(res, 200, kern.logZeilen.slice(-300));
    if (url.pathname === '/api/strom') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': hallo\n\n'); zuhoerer.add(res); req.on('close', () => zuhoerer.delete(res)); return;
    }
    // Statische Dateien
    const datei = path.normalize(path.join(HIER, 'static', url.pathname === '/' ? 'index.html' : url.pathname));
    if (!datei.startsWith(path.join(HIER, 'static'))) { res.writeHead(403); res.end(); return; }
    fs.readFile(datei, (e, inhalt) => {
      if (e) { res.writeHead(404); res.end('nicht gefunden'); return; }
      res.writeHead(200, { 'Content-Type': TYPEN[path.extname(datei)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(inhalt);
    });
  } catch (e) { antworte(res, 400, { fehler: e.message }); }
});
server.on('upgrade', bruecke.upgrade);
server.listen(PORT, process.env.HOST || undefined, () => kern.log('Webchat läuft auf Port ' + PORT));
const ende = async () => { await kern.sichereJetzt(); if (verbindung) await verbindung.schliesse(); process.exit(0); };
process.on('SIGINT', ende); process.on('SIGTERM', ende);
export { kern, knotenId };
