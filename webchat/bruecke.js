// Brücke: macht das Funkgerät am Server für die App übers Internet nutzbar und meldet neue Nachrichten per Push.
//
//   WebSocket /api/funk   Binärrahmen in beide Richtungen = rohe Meshtastic-Pakete (FromRadio vom Gerät, ToRadio an das Gerät).
//                         Die App spricht damit dasselbe Protokoll wie über Bluetooth; ihr Kern merkt keinen Unterschied.
//                         Textrahmen {"nachholen": ms} → die Brücke schickt die Textpakete nach, die seit ms angekommen sind.
//   POST /api/push        { token, name, stumm: [chatSchlüssel] } meldet ein iPhone für Benachrichtigungen an ({ token, aus: true } ab).
//   POST /api/applog      { name, text } legt das Protokoll der App unter daten/applogs/ ab.
//
// Push über APNs (HTTP/2, Token-Anmeldung): APNS_KEY_PATH, APNS_KEY_ID, APNS_TEAM_ID, APNS_TOPIC, APNS_SANDBOX=1 für Entwicklungsbuilds.
import fs from 'node:fs';
import path from 'node:path';
import http2 from 'node:http2';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';

const PUFFER_MAX = 400;          // so viele Textpakete hebt die Brücke zum Nachholen auf
const PUFFER_ALTER = 7 * 86400e3; // höchstens eine Woche

export function baueBruecke({ kern, daten, passwortOk, sendeAnGeraet }) {
  // ---- Nachholpuffer: rohe FromRadio-Pakete, die eine Nachricht oder Reaktion enthielten ---------------------------
  const pufferDatei = path.join(daten, 'puffer.json');
  let puffer = []; try { puffer = JSON.parse(fs.readFileSync(pufferDatei, 'utf8')); } catch (e) { /* neu */ }
  let pufferGeaendert = false;
  setInterval(() => { if (!pufferGeaendert) return; pufferGeaendert = false; fs.writeFileSync(pufferDatei + '.neu', JSON.stringify(puffer)); fs.renameSync(pufferDatei + '.neu', pufferDatei); }, 5000);

  let warNachricht = false;
  kern.abonniere((art) => { if (art === 'nachricht') warNachricht = true; });

  // ---- WebSocket-Teilnehmer -------------------------------------------------------------------------------------------
  const teilnehmer = new Set();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const urspruenglich = kern.empfange.bind(kern);
  kern.empfange = (bytes) => {
    warNachricht = false;
    urspruenglich(bytes);
    if (warNachricht) {
      puffer.push({ z: Date.now(), b: Buffer.from(bytes).toString('base64') });
      const grenze = Date.now() - PUFFER_ALTER;
      while (puffer.length > PUFFER_MAX || (puffer.length && puffer[0].z < grenze)) puffer.shift();
      pufferGeaendert = true;
    }
    for (const ws of teilnehmer) if (ws.readyState === 1) ws.send(bytes, { binary: true });
  };

  wss.on('connection', (ws, req) => {
    const wer = req.socket.remoteAddress + ' ' + (req.headers['x-forwarded-for'] || '');
    teilnehmer.add(ws); kern.log('Brücke: Teilnehmer verbunden (' + teilnehmer.size + ')', { wer: wer.trim() });
    ws.on('message', async (roh, binaer) => {
      if (!binaer) {
        let m; try { m = JSON.parse(String(roh)); } catch (e) { return; }
        if (m.nachholen !== undefined) {
          const seit = Number(m.nachholen) || 0; let n = 0;
          for (const e of puffer) if (e.z > seit) { ws.send(Buffer.from(e.b, 'base64'), { binary: true }); n++; }
          ws.send(JSON.stringify({ nachgeholt: n }));
        }
        return;
      }
      const bytes = new Uint8Array(roh);
      try {
        await sendeAnGeraet(bytes);
        const art = kern.nimmFremdGesendet(bytes); // eigene Nachrichten der App auch im Webchat-Verlauf
        if (art === 'text') kern.log('Brücke: Nachricht eines Teilnehmers weitergegeben');
      } catch (e) { ws.send(JSON.stringify({ fehler: 'Funkgerät nicht erreichbar: ' + e.message })); }
    });
    ws.on('close', () => { teilnehmer.delete(ws); kern.log('Brücke: Teilnehmer getrennt (' + teilnehmer.size + ')'); });
    ws.on('error', () => {});
  });
  // Verbindungen offen halten (Mobilfunk und Tailscale schließen stille Verbindungen)
  setInterval(() => { for (const ws of teilnehmer) { try { ws.ping(); } catch (e) { /* weg */ } } }, 25000);

  function upgrade(req, socket, kopf) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/api/funk') { socket.destroy(); return; }
    if (!passwortOk(req, url.searchParams.get('pw'))) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, kopf, (ws) => wss.emit('connection', ws, req));
  }

  // ---- Push -------------------------------------------------------------------------------------------------------------
  const pushDatei = path.join(daten, 'push.json');
  let geraete = {}; try { geraete = JSON.parse(fs.readFileSync(pushDatei, 'utf8')); } catch (e) { /* neu */ }
  const sichereGeraete = () => { fs.writeFileSync(pushDatei + '.neu', JSON.stringify(geraete, null, 1)); fs.renameSync(pushDatei + '.neu', pushDatei); };
  const apns = apnsKlient(kern);

  kern.abonniere((art, d) => {
    if (art !== 'neu' || !d || !d.n || d.n.meins) return;
    const { schluessel, n } = d;
    const kanal = schluessel.startsWith('k:') ? kern.kanaele.find((k) => k.index === n.kanal) : null;
    const absender = kern.name(n.von);
    const alert = kanal ? { title: kanal.name, subtitle: absender, body: n.text } : { title: absender, body: n.text };
    for (const [token, g] of Object.entries(geraete)) {
      if ((g.stumm || []).includes(schluessel)) continue;
      apns.sende(token, { aps: { alert, sound: 'default', 'thread-id': schluessel }, schluessel, body: { schluessel } }).then((r) => {
        if (r.status === 410 || (r.status === 400 && /BadDeviceToken|DeviceTokenNotForTopic/.test(r.grund))) {
          kern.log('Push: Gerät abgemeldet (' + r.grund + ')', { name: g.name }); delete geraete[token]; sichereGeraete();
        } else if (r.status !== 200) kern.log('Push fehlgeschlagen ' + r.status + ' ' + r.grund, { name: g.name });
      });
    }
  });

  async function api(req, res, url, lies, antworte) {
    if (url.pathname === '/api/push' && req.method === 'POST') {
      const b = await lies(req); const token = String(b.token || '');
      if (!/^[0-9a-f]{32,200}$/i.test(token)) return antworte(res, 400, { fehler: 'Token fehlt' });
      if (b.aus) delete geraete[token];
      else geraete[token] = { name: String(b.name || '').slice(0, 40), stumm: Array.isArray(b.stumm) ? b.stumm.map(String).slice(0, 50) : [], zeit: Date.now() };
      sichereGeraete(); kern.log('Push: ' + (b.aus ? 'abgemeldet' : 'angemeldet'), { name: b.name, stumm: b.stumm });
      return antworte(res, 200, { ok: true, geraete: Object.keys(geraete).length, push: apns.bereit });
    }
    if (url.pathname === '/api/applog' && req.method === 'POST') {
      const b = await lies(req, 2e6);
      const name = String(b.name || 'app').replace(/[^\w.-]+/g, '_').slice(0, 40);
      const ordner = path.join(daten, 'applogs'); fs.mkdirSync(ordner, { recursive: true });
      const datei = path.join(ordner, new Date().toISOString().slice(0, 10) + '_' + name + '.log');
      fs.appendFileSync(datei, '==== ' + new Date().toISOString() + ' ' + String(b.version || '') + '\n' + String(b.text || '') + '\n');
      kern.log('App-Protokoll empfangen', { name, bytes: String(b.text || '').length });
      return antworte(res, 200, { ok: true, datei: path.basename(datei) });
    }
    if (url.pathname === '/api/bruecke') return antworte(res, 200, { teilnehmer: teilnehmer.size, puffer: puffer.length, pushGeraete: Object.keys(geraete).length, push: apns.bereit });
    return false;
  }

  return { upgrade, api };
}

// ---- APNs: JWT (ES256) alle 50 Minuten neu, eine HTTP/2-Verbindung, bei Fehler neu aufbauen -----------------------------
function apnsKlient(kern) {
  const pfad = process.env.APNS_KEY_PATH, kid = process.env.APNS_KEY_ID, team = process.env.APNS_TEAM_ID;
  const topic = process.env.APNS_TOPIC || 'com.nautilus.maschenpost';
  const host = process.env.APNS_SANDBOX ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  let schluessel = null;
  try { if (pfad && kid && team) schluessel = crypto.createPrivateKey(fs.readFileSync(pfad)); } catch (e) { kern.log('Push: Schlüssel nicht lesbar: ' + e.message); }
  if (!schluessel) { kern.log('Push aus (APNS_KEY_PATH/APNS_KEY_ID/APNS_TEAM_ID fehlen)'); return { bereit: false, sende: async () => ({ status: 0, grund: 'Push aus' }) }; }
  let jwt = null, jwtZeit = 0, sitzung = null;
  const b64 = (x) => Buffer.from(x).toString('base64url');
  const token = () => {
    if (jwt && Date.now() - jwtZeit < 50 * 60e3) return jwt;
    const kopf = b64(JSON.stringify({ alg: 'ES256', kid })), rumpf = b64(JSON.stringify({ iss: team, iat: Math.floor(Date.now() / 1000) }));
    const sig = crypto.sign('sha256', Buffer.from(kopf + '.' + rumpf), { key: schluessel, dsaEncoding: 'ieee-p1363' });
    jwt = kopf + '.' + rumpf + '.' + b64(sig); jwtZeit = Date.now(); return jwt;
  };
  const verbindung = () => {
    if (sitzung && !sitzung.closed && !sitzung.destroyed) return sitzung;
    sitzung = http2.connect(host); sitzung.on('error', (e) => { kern.log('Push: Verbindung ' + e.message); sitzung = null; });
    sitzung.on('goaway', () => { sitzung = null; }); return sitzung;
  };
  kern.log('Push bereit', { host, topic });
  return {
    bereit: true,
    sende: (geraet, nutzlast) => new Promise((ok) => {
      try {
        const r = verbindung().request({ ':method': 'POST', ':path': '/3/device/' + geraet, authorization: 'bearer ' + token(), 'apns-topic': topic, 'apns-push-type': 'alert', 'apns-priority': '10' });
        let status = 0, text = '';
        r.on('response', (h) => { status = h[':status']; }); r.on('data', (c) => { text += c; });
        r.on('end', () => { let grund = ''; try { grund = JSON.parse(text).reason || ''; } catch (e) { /* leer */ } ok({ status, grund }); });
        r.on('error', (e) => ok({ status: 0, grund: e.message }));
        r.setTimeout(15000, () => { r.close(); ok({ status: 0, grund: 'Zeitüberschreitung' }); });
        r.end(JSON.stringify(nutzlast));
      } catch (e) { ok({ status: 0, grund: e.message }); }
    }),
  };
}
