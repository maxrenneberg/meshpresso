// Vorführ-Brücke für Store-Screenshots: nachgebautes Funkgerät mit erfundenen Personen und Verlauf, dazu der echte
// Webchat-Server auf localhost. Die App (Simulator) verbindet sich per Brücke mit http://localhost:8099.
//
//   node --no-warnings tools/store_demo.mjs          Passwort steht in daten-demo/passwort (zufällig, nur lokal)
import net from 'node:net';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { create, toBinary, fromBinary } from '../app/src/mesh/proto.js';
import * as P from '../app/src/mesh/proto.js';

const HIER = path.dirname(new URL(import.meta.url).pathname);
const M = P.Mesh, C = P.Channel, PN = P.Portnums.PortNum;
const ICH = 0xaaaa0001;
const LEUTE = { 0xbbbb0002: ['Anna', 'ANN'], 0xbbbb0003: ['Ben', 'BEN'], 0xbbbb0004: ['Opa Klaus', 'OPA'], 0xbbbb0005: ['Hütte Seeblick', 'HUT'] };
const [ANNA, BEN, OPA, HUETTE] = Object.keys(LEUTE).map(Number);
const rahmen = (msg) => { const b = toBinary(M.FromRadioSchema, msg); return Buffer.concat([Buffer.from([0x94, 0xc3, b.length >> 8, b.length & 255]), Buffer.from(b)]); };
const fr = (c, v) => create(M.FromRadioSchema, { payloadVariant: { case: c, value: v } });
let nid = 5000;
const text = (von, an, kanal, t, minVorher, extra = {}) => fr('packet', create(M.MeshPacketSchema, {
  from: von, to: an, channel: kanal, id: ++nid, rxTime: Math.floor(Date.now() / 1000 - minVorher * 60), rxSnr: 6.5, hopStart: 3, hopLimit: 2,
  payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.TEXT_MESSAGE_APP, payload: new TextEncoder().encode(t), ...extra }) } }));

const VERLAUF = () => [
  text(OPA, 0xffffffff, 1, 'Strom ist im ganzen Dorf weg. Bei euch auch?', 52),
  text(ANNA, 0xffffffff, 1, 'Ja, seit halb sieben. Handy hat auch kein Netz.', 49),
  text(BEN, 0xffffffff, 1, 'Ich bin bei der Hütte, hier läuft alles über Funk 📻', 45),
  text(OPA, 0xffffffff, 1, 'Habt ihr genug Wasser? Ich hab noch zwei Kanister.', 31),
  text(ANNA, 0xffffffff, 1, 'Wir kommen um 17 Uhr vorbei und bringen Suppe mit 🍲', 12),
  text(ANNA, ICH, 0, 'Bist du gut angekommen?', 20),
  text(BEN, 0xffffffff, 0, 'Grüße vom Gipfel, 8 km bis zum Tal, Signal top 🏔️', 90),
  text(HUETTE, 0xffffffff, 0, 'Hütte Seeblick: heute geöffnet bis 18 Uhr', 140),
];

const funk = net.createServer((sock) => {
  let puf = Buffer.alloc(0);
  sock.on('data', (d) => {
    puf = Buffer.concat([puf, d]);
    while (puf.length >= 4 && puf[0] === 0x94) {
      const l = puf.readUInt16BE(2); if (puf.length < 4 + l) break;
      const tr = fromBinary(M.ToRadioSchema, puf.subarray(4, 4 + l)); puf = puf.subarray(4 + l);
      if (tr.payloadVariant.case === 'wantConfigId') {
        sock.write(rahmen(fr('myInfo', create(M.MyNodeInfoSchema, { myNodeNum: ICH }))));
        sock.write(rahmen(fr('nodeInfo', create(M.NodeInfoSchema, { num: ICH, user: create(M.UserSchema, { longName: 'Max', shortName: 'MAX' }) }))));
        for (const [n, [lang, kurz]] of Object.entries(LEUTE))
          sock.write(rahmen(fr('nodeInfo', create(M.NodeInfoSchema, { num: Number(n), snr: 7, lastHeard: Math.floor(Date.now() / 1000) - 300, user: create(M.UserSchema, { longName: lang, shortName: kurz }) }))));
        sock.write(rahmen(fr('channel', create(C.ChannelSchema, { index: 0, role: C.Channel_Role.PRIMARY, settings: create(C.ChannelSettingsSchema, { psk: new Uint8Array([1]) }) }))));
        sock.write(rahmen(fr('channel', create(C.ChannelSchema, { index: 1, role: C.Channel_Role.SECONDARY, settings: create(C.ChannelSettingsSchema, { name: 'Familie', psk: new Uint8Array(32).fill(7) }) }))));
        sock.write(rahmen(fr('configCompleteId', tr.payloadVariant.value)));
      } else if (tr.payloadVariant.case === 'packet') {
        const p = tr.payloadVariant.value;
        sock.write(rahmen(fr('packet', create(M.MeshPacketSchema, { from: p.to === 0xffffffff ? ICH : p.to, to: ICH, payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.ROUTING_APP, requestId: p.id, payload: toBinary(M.RoutingSchema, create(M.RoutingSchema, { variant: { case: 'errorReason', value: 0 } })) }) } }))));
      }
    }
  });
  // Verlauf kommt kurz nach dem Verbinden des Servers in den Nachholpuffer
  setTimeout(() => { for (const v of VERLAUF()) sock.write(rahmen(v)); }, 1200);
});
await new Promise((r) => funk.listen(0, '127.0.0.1', r));

const daten = path.join(HIER, '..', 'webchat', 'daten-demo'); fs.rmSync(daten, { recursive: true, force: true }); fs.mkdirSync(daten, { recursive: true });
const pw = crypto.randomBytes(6).toString('hex'); fs.writeFileSync(path.join(daten, 'passwort'), pw, { mode: 0o600 });
const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(HIER, '..', 'webchat'), env: { ...process.env, MESH_TCP: '127.0.0.1:' + funk.address().port, PORT: '8099', DATEN: daten, WEBCHAT_PASSWORT: pw }, stdio: 'inherit' });
console.log('Vorführ-Brücke: http://localhost:8099 · Passwort in webchat/daten-demo/passwort');
process.on('SIGINT', () => { srv.kill(); process.exit(0); });
