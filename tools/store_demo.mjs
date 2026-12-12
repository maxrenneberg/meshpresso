// Vorführ-Brücke für Store-Screenshots: nachgebautes Funkgerät mit erfundenen Personen und Verlauf, dazu der echte
// Webchat-Server auf localhost. Die App (Simulator) verbindet sich per Brücke mit http://localhost:8099.
//
//   node --no-warnings tools/store_demo.mjs          Passwort steht in daten-demo/passwort (zufällig, nur lokal)
//
// Als Prüf-Brücke für Apple auf dem Server (demo.meshpresso.app): DEMO_PORT, DEMO_HOST, DEMO_DATEN und
// DEMO_PASSWORT_DATEI setzen. Antworten der erfundenen Personen kommen automatisch, damit Prüfer Empfang sehen.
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
// DEMO_OHNE_EMOJI=1: für Screenshots aus einem Simulator, dessen Emoji-Schrift fehlt (Reaktionen fallen dann weg)
const OHNE_EMOJI = !!process.env.DEMO_OHNE_EMOJI;
const ohneEmoji = (t) => (OHNE_EMOJI ? t.replace(/\p{Extended_Pictographic}\uFE0F?/gu, '').trim() : t);
const text = (von, an, kanal, t0, minVorher, extra = {}, t = ohneEmoji(t0)) => fr('packet', create(M.MeshPacketSchema, {
  from: von, to: an, channel: kanal, id: ++nid, rxTime: Math.floor(Date.now() / 1000 - minVorher * 60), rxSnr: 6.5, hopStart: 3, hopLimit: 2,
  payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.TEXT_MESSAGE_APP, payload: new TextEncoder().encode(t), ...extra }) } }));

const VERLAUF = () => {
  const v = [
    text(OPA, 0xffffffff, 1, 'Strom ist im ganzen Dorf weg. Bei euch auch?', 52),
    text(ANNA, 0xffffffff, 1, 'Ja, seit halb sieben. Handy hat auch kein Netz.', 49),
    text(BEN, 0xffffffff, 1, 'Ich bin bei der Hütte, hier läuft alles über Funk 📻', 45),
    text(OPA, 0xffffffff, 1, 'Habt ihr genug Wasser? Ich hab noch zwei Kanister.', 31),
  ];
  const suppe = text(ANNA, 0xffffffff, 1, 'Wir kommen um 17 Uhr vorbei und bringen Suppe mit 🍲', 12);
  const suppeId = suppe.payloadVariant.value.id;
  v.push(suppe,
    text(OPA, 0xffffffff, 1, '❤️', 10, { emoji: 1, replyId: suppeId }),
    text(BEN, 0xffffffff, 1, '👍', 9, { emoji: 1, replyId: suppeId }),
    text(OPA, 0xffffffff, 1, 'Wunderbar, ich mache schon mal Feuer im Ofen 🔥', 8, { replyId: suppeId }),
    text(BEN, ICH, 0, 'Bin oben angekommen, 8 km bis zum Tal. Signal ist top!', 95),
    text(BEN, ICH, 0, 'Morgen um 9 an der Hütte?', 94),
    text(ANNA, ICH, 0, 'Bist du gut angekommen?', 20),
    text(OPA, ICH, 0, 'Danke fürs Nachschauen, hier ist alles in Ordnung.', 60),
    text(HUETTE, 0xffffffff, 0, 'Heute geöffnet bis 18 Uhr, Kaffee und Kuchen ☕', 140),
    text(BEN, 0xffffffff, 0, 'Grüße vom Gipfel 🏔️', 90),
  );
  return OHNE_EMOJI ? v.filter((x) => !x.payloadVariant.value.payloadVariant.value.emoji) : v;
};

// Erfundene Gegenstelle antwortet: Direktnachricht vom Empfänger, im Kanal von Anna
const ANTWORTEN = ['Angekommen 👍', 'Danke, hab ich gelesen.', 'Alles klar, bis gleich!', 'Hier ist alles ruhig 🙂'];
let antwortNr = 0;
function antworte(sock, p) {
  if (p.payloadVariant.case !== 'decoded' || p.payloadVariant.value.portnum !== PN.TEXT_MESSAGE_APP) return;
  const von = p.to === 0xffffffff || !LEUTE[p.to] ? ANNA : p.to;
  const an = p.to === 0xffffffff ? 0xffffffff : ICH;
  const t = ANTWORTEN[antwortNr++ % ANTWORTEN.length];
  setTimeout(() => { if (!sock.destroyed) sock.write(rahmen(text(von, an, p.channel, t, 0))); }, 4000);
}

// Funklage: zwei direkt gehörte Nachbarn (Ben stark, Hütte schwach) und die eigene Kanalauslastung
const direkt = (von, snr, rssi) => fr('packet', create(M.MeshPacketSchema, { from: von, to: 0xffffffff, id: ++nid, rxSnr: snr, rxRssi: rssi, hopStart: 3, hopLimit: 3,
  payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.POSITION_APP }) } }));
const auslastung = () => fr('packet', create(M.MeshPacketSchema, { from: ICH, to: ICH, id: ++nid, payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.TELEMETRY_APP,
  payload: toBinary(M.TelemetrySchema, create(M.TelemetrySchema, { time: Math.floor(Date.now() / 1000), variant: { case: 'localStats', value: { channelUtilization: 8.4 + Math.random() * 3, airUtilTx: 0.6, numOnlineNodes: 5, numTotalNodes: 5 } } })) }) } }));
// Kanäle und Funkprofil des nachgebauten Geräts (DEMO_OHNE_OEFFENTLICH=1: nur private Kanäle, zum Testen von „Öffentlichen Kanal hinzufügen“)
const KANAELE = new Map();
if (!process.env.DEMO_OHNE_OEFFENTLICH) KANAELE.set(0, create(C.ChannelSchema, { index: 0, role: C.Channel_Role.PRIMARY, settings: create(C.ChannelSettingsSchema, { psk: new Uint8Array([1]) }) }));
else KANAELE.set(0, create(C.ChannelSchema, { index: 0, role: C.Channel_Role.PRIMARY, settings: create(C.ChannelSettingsSchema, { name: 'Zuhause', psk: new Uint8Array(32).fill(5) }) }));
KANAELE.set(1, create(C.ChannelSchema, { index: 1, role: C.Channel_Role.SECONDARY, settings: create(C.ChannelSettingsSchema, { name: 'Familie', psk: new Uint8Array(32).fill(7) }) }));
let profil = M.ModemPreset.LONG_FAST;
const loraRahmen = () => fr('config', toBinary(M.ConfigSchema, create(M.ConfigSchema, { variant: { case: 'lora', value: create(M.LoRaConfigSchema, { usePreset: true, modemPreset: profil, region: 3 }) } })));
const adminAntwort = (variant) => fr('packet', create(M.MeshPacketSchema, { from: ICH, to: ICH, id: ++nid, payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.ADMIN_APP,
  payload: toBinary(M.AdminMessageSchema, create(M.AdminMessageSchema, { variant })) }) } }));
function verwalte(sock, d) {
  const a = fromBinary(M.AdminMessageSchema, d.payload); const v = a.variant;
  if (v.case === 'setChannel') KANAELE.set(v.value.index, v.value);
  else if (v.case === 'getChannelRequest') {
    const i = v.value - 1;
    sock.write(rahmen(adminAntwort({ case: 'getChannelResponse', value: KANAELE.get(i) || create(C.ChannelSchema, { index: i, role: C.Channel_Role.DISABLED }) })));
  } else if (v.case === 'setConfig' && v.value.variant.case === 'lora') {
    profil = fromBinary(M.LoRaConfigSchema, v.value.variant.value).modemPreset;
    setTimeout(() => { if (!sock.destroyed) sock.write(rahmen(loraRahmen())); }, 800); // echtes Gerät startet neu; hier nur neue Einstellung melden
  }
}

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
          sock.write(rahmen(fr('nodeInfo', create(M.NodeInfoSchema, { num: Number(n), snr: Number(n) === BEN ? 6.5 : Number(n) === HUETTE ? -4.25 : 2, hopsAway: Number(n) === OPA ? 1 : 0, lastHeard: Math.floor(Date.now() / 1000) - 300, user: create(M.UserSchema, { longName: lang, shortName: kurz }) }))));
        for (const k of [...KANAELE.values()].sort((a, b) => a.index - b.index)) sock.write(rahmen(fr('channel', k)));
        sock.write(rahmen(loraRahmen()));
        sock.write(rahmen(fr('configCompleteId', tr.payloadVariant.value)));
      } else if (tr.payloadVariant.case === 'packet') {
        const p = tr.payloadVariant.value;
        if (p.payloadVariant.case === 'decoded' && p.payloadVariant.value.portnum === PN.ADMIN_APP) verwalte(sock, p.payloadVariant.value);
        antworte(sock, p);
        sock.write(rahmen(fr('packet', create(M.MeshPacketSchema, { from: p.to === 0xffffffff ? ICH : p.to, to: ICH, payloadVariant: { case: 'decoded', value: create(M.DataSchema, { portnum: PN.ROUTING_APP, requestId: p.id, payload: toBinary(M.RoutingSchema, create(M.RoutingSchema, { variant: { case: 'errorReason', value: 0 } })) }) } }))));
      }
    }
  });
  // Verlauf kommt kurz nach dem Verbinden des Servers in den Nachholpuffer
  setTimeout(() => { for (const v of VERLAUF()) sock.write(rahmen(v)); }, 1200);
  // Funklage regelmäßig auffrischen, damit die Anzeige „direkt gehört“ nicht ausläuft
  const lage = () => { if (sock.destroyed) return clearInterval(uhr); sock.write(rahmen(direkt(BEN, 6.5, -92))); sock.write(rahmen(direkt(HUETTE, -4.25, -114))); sock.write(rahmen(auslastung())); };
  const uhr = setInterval(lage, 60 * 1000); setTimeout(lage, 1500);
});
await new Promise((r) => funk.listen(0, '127.0.0.1', r));

const daten = process.env.DEMO_DATEN || path.join(HIER, '..', 'webchat', 'daten-demo');
fs.rmSync(daten, { recursive: true, force: true }); fs.mkdirSync(daten, { recursive: true });
let pw;
if (process.env.DEMO_PASSWORT_DATEI) pw = fs.readFileSync(process.env.DEMO_PASSWORT_DATEI, 'utf8').trim();
else { pw = crypto.randomBytes(6).toString('hex'); fs.writeFileSync(path.join(daten, 'passwort'), pw, { mode: 0o600 }); }
const port = process.env.DEMO_PORT || '8099';
const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(HIER, '..', 'webchat'), env: { ...process.env, MESH_TCP: '127.0.0.1:' + funk.address().port, PORT: port, HOST: process.env.DEMO_HOST || '', DATEN: daten, WEBCHAT_PASSWORT: pw }, stdio: 'inherit' });
srv.on('exit', (c) => process.exit(c ?? 1));
console.log('Vorführ-Brücke auf Port ' + port);
const ende = () => { srv.kill(); process.exit(0); };
process.on('SIGINT', ende); process.on('SIGTERM', ende);
