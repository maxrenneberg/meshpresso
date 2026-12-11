// Ende-zu-Ende-Probe der Brücke ohne Hardware: ein nachgebautes Funkgerät (TCP), der Server, eine „App“ über WebSocket.
import net from 'node:net';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { create, toBinary, fromBinary } from '../../app/src/mesh/proto.js';
import * as P from '../../app/src/mesh/proto.js';
import { MeshKern } from '../../app/src/mesh/kern.js';
import { verbindeBruecke, sendeProtokoll, meldePush } from '../../app/src/mesh/bruecke.js';

const M = P.Mesh, C = P.Channel, PN = P.Portnums.PortNum;
const ICH = 0xaaaa0001, OMA = 0xbbbb0002;
let fehler = 0; const pruefe = (ok, was) => { console.log((ok ? 'ok   ' : 'FEHL ') + was); if (!ok) fehler++; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const rahmen = (msg) => { const b = toBinary(M.FromRadioSchema, msg); const h = Buffer.from([0x94, 0xc3, b.length >> 8, b.length & 255]); return Buffer.concat([h, Buffer.from(b)]); };
const fr = (c, v) => create(M.FromRadioSchema, { payloadVariant: { case: c, value: v } });
const text = (von, kanal, t, id) => fr('packet', create(M.MeshPacketSchema, { from: von, to: 0xffffffff, channel: kanal, id, rxTime: Math.floor(Date.now() / 1000),
  payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.TEXT_MESSAGE_APP, payload: new TextEncoder().encode(t) }) } }));

// ---- nachgebautes Funkgerät ----
const empfangen = []; let sockets = [];
const funk = net.createServer((sock) => {
  sockets.push(sock); let puf = Buffer.alloc(0);
  sock.on('data', (d) => {
    puf = Buffer.concat([puf, d]);
    while (puf.length >= 4 && puf[0] === 0x94) {
      const l = puf.readUInt16BE(2); if (puf.length < 4 + l) break;
      const tr = fromBinary(M.ToRadioSchema, puf.subarray(4, 4 + l)); puf = puf.subarray(4 + l);
      if (tr.payloadVariant.case === 'wantConfigId') {
        const id = tr.payloadVariant.value;
        sock.write(rahmen(fr('myInfo', create(M.MyNodeInfoSchema, { myNodeNum: ICH }))));
        sock.write(rahmen(fr('nodeInfo', create(M.NodeInfoSchema, { num: ICH, user: create(M.UserSchema, { longName: 'Brücke Heltec', shortName: 'BRK' }) }))));
        sock.write(rahmen(fr('nodeInfo', create(M.NodeInfoSchema, { num: OMA, user: create(M.UserSchema, { longName: 'Oma', shortName: 'OMA' }) }))));
        sock.write(rahmen(fr('channel', create(C.ChannelSchema, { index: 0, role: C.Channel_Role.PRIMARY, settings: create(C.ChannelSettingsSchema, { psk: new Uint8Array([1]) }) }))));
        sock.write(rahmen(fr('channel', create(C.ChannelSchema, { index: 1, role: C.Channel_Role.SECONDARY, settings: create(C.ChannelSettingsSchema, { name: 'Friends', psk: new Uint8Array(32) }) }))));
        sock.write(rahmen(fr('configCompleteId', id)));
      } else if (tr.payloadVariant.case === 'packet') {
        const p = tr.payloadVariant.value; const d = p.payloadVariant.value;
        empfangen.push({ to: p.to, kanal: p.channel, text: new TextDecoder().decode(d.payload) });
        // Bestätigung wie vom Gerät (eigene Weiterleitung gehört)
        sock.write(rahmen(fr('packet', create(M.MeshPacketSchema, { from: ICH, to: ICH, payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.ROUTING_APP, requestId: p.id, payload: toBinary(M.RoutingSchema, create(M.RoutingSchema, { variant: { case: 'errorReason', value: 0 } })) }) } }))));
      }
    }
  });
});
await new Promise((r) => funk.listen(0, '127.0.0.1', r));
const FPORT = funk.address().port;

// ---- Server ----
const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-bruecke-'));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(import.meta.dirname, '..'), env: { ...process.env, MESH_TCP: '127.0.0.1:' + FPORT, PORT: String(PORT), DATEN: daten, WEBCHAT_PASSWORT: 'geheim' }, stdio: ['ignore', 'pipe', 'pipe'] });
let srvAus = ''; srv.stdout.on('data', (d) => (srvAus += d)); srv.stderr.on('data', (d) => (srvAus += d));
try {
  await pause(1500);
  // Oma schreibt, während keine App verbunden ist
  for (const s of sockets) s.write(rahmen(text(OMA, 1, 'Hallo Brücke 👋', 4242)));
  await pause(500);
  const st = await fetch('http://127.0.0.1:' + PORT + '/api/bruecke', { headers: { Authorization: 'Basic ' + Buffer.from('x:geheim').toString('base64') } }).then((r) => r.json());
  pruefe(st.puffer === 1, 'Brücke hat Omas Nachricht im Nachholpuffer (' + st.puffer + ')');
  const ohne = await fetch('http://127.0.0.1:' + PORT + '/api/bruecke');
  pruefe(ohne.status === 401, 'ohne Passwort 401');

  // falsches Passwort
  const k0 = new MeshKern({});
  let abgelehnt = false; try { await verbindeBruecke(k0, 'http://127.0.0.1:' + PORT, 'falsch'); } catch (e) { abgelehnt = true; }
  pruefe(abgelehnt, 'WebSocket mit falschem Passwort abgelehnt');

  // App verbindet sich
  const app = new MeshKern({});
  const v = await verbindeBruecke(app, 'http://127.0.0.1:' + PORT, 'geheim', { nachholenSeit: () => 0 });
  await pause(800);
  pruefe(app.zustand === 'bereit', 'App ist bereit über die Brücke');
  pruefe(app.ich && app.ich.num === ICH, 'App sieht das Brücken-Funkgerät als eigenen Knoten');
  const friends = app.chats.get('k:1') || [];
  pruefe(friends.some((n) => n.text === 'Hallo Brücke 👋' && n.von === OMA), 'App hat Omas verpasste Nachricht nachgeholt');

  // App schreibt mit Namensvorsatz
  app.textPraefix = 'Max';
  const n = app.sendeText({ art: 'kanal', index: 1 }, 'Test über die Brücke');
  await pause(600);
  pruefe(empfangen.some((e) => e.text === 'Max: Test über die Brücke' && e.kanal === 1), 'Funkgerät bekam „Max: Test über die Brücke“');
  pruefe(n.text === 'Test über die Brücke' && n.status === 'gesendet', 'App zeigt den Text ohne Vorsatz, Status gesendet (' + n.status + ')');
  const chatServer = await fetch('http://127.0.0.1:' + PORT + '/api/chat?s=k:1', { headers: { Authorization: 'Basic ' + Buffer.from('x:geheim').toString('base64') } }).then((r) => r.json());
  pruefe(chatServer.nachrichten.some((x) => x.meins && x.text.includes('Test über die Brücke')), 'Webchat-Verlauf enthält die Nachricht der App');

  // Live: Oma schreibt, während die App verbunden ist
  for (const s of sockets) s.write(rahmen(text(OMA, 1, 'Live 🎉', 4343)));
  await pause(400);
  pruefe((app.chats.get('k:1') || []).some((x) => x.text === 'Live 🎉'), 'App bekommt Live-Nachricht');

  const pl = await sendeProtokoll('http://127.0.0.1:' + PORT, 'geheim', 'Max iPhone', 'Zeile 1\nZeile 2', 'build 5');
  pruefe(pl.ok && fs.readdirSync(path.join(daten, 'applogs')).length === 1, 'App-Protokoll abgelegt');
  const pu = await meldePush('http://127.0.0.1:' + PORT, 'geheim', { token: 'ab'.repeat(32), name: 'Max', stumm: ['k:0'] });
  pruefe(pu.ok && pu.geraete === 1, 'Push-Anmeldung gespeichert');
  let pf = false; try { await meldePush('http://127.0.0.1:' + PORT, 'geheim', { token: 'kaputt' }); } catch (e) { pf = true; }
  pruefe(pf, 'kaputtes Push-Token abgelehnt');

  await v.trenne(); await pause(200);
  pruefe(app.zustand === 'getrennt', 'Trennen setzt die App auf getrennt');
} finally {
  srv.kill(); funk.close(); for (const s of sockets) s.destroy();
  if (fehler) console.log(srvAus.slice(-2000));
  console.log(fehler ? fehler + ' Fehler' : 'alles grün');
  process.exitCode = fehler ? 1 : 0;
}
