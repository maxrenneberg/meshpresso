// Schlanker Protobuf-Kern: genau die Felder des Meshtastic-Protokolls, die der Chat braucht (Drahtformat: protobuf.dev).
// Eigene Umsetzung ohne Fremdbibliothek. Unbekannte Felder werden beim Lesen übersprungen.
import { utf8, utf8Text } from './utf8.js';

const f = (nr, typ, extra) => ({ nr, typ, ...extra });
const eins = (nr, typ) => f(nr, typ, { eins: true });      // gehört zur Auswahl (oneof) der Nachricht
const wahl = (nr, typ) => f(nr, typ, { wahlfrei: true });  // fehlt das Feld, bleibt es undefined
const S = (name, felder, auswahl) => ({ name, felder, auswahl, nachNr: new Map(Object.entries(felder).map(([n, x]) => [x.nr, [n, x]])) });

const DeviceMetricsSchema = S('DeviceMetrics', { batteryLevel: f(1, 'uint32'), voltage: f(2, 'float') });
const UserSchema = S('User', { id: f(1, 'string'), longName: f(2, 'string'), shortName: f(3, 'string'), hwModel: f(5, 'uint32'), role: f(7, 'uint32'), publicKey: f(8, 'bytes'), isUnmessagable: f(9, 'bool') });
const PositionSchema = S('Position', { latitudeI: f(1, 'sfixed32'), longitudeI: f(2, 'sfixed32'), time: f(4, 'fixed32'), precisionBits: f(23, 'uint32') });
const NodeInfoSchema = S('NodeInfo', { num: f(1, 'uint32'), user: f(2, UserSchema), position: f(3, PositionSchema), snr: f(4, 'float'), lastHeard: f(5, 'fixed32'), deviceMetrics: f(6, DeviceMetricsSchema), viaMqtt: f(8, 'bool'), hopsAway: wahl(9, 'uint32'), isFavorite: f(10, 'bool') });
const DataSchema = S('Data', { portnum: f(1, 'uint32'), payload: f(2, 'bytes'), wantResponse: f(3, 'bool'), requestId: f(6, 'fixed32'), replyId: f(7, 'fixed32'), emoji: f(8, 'fixed32') });
const MeshPacketSchema = S('MeshPacket', { from: f(1, 'fixed32'), to: f(2, 'fixed32'), channel: f(3, 'uint32'), decoded: eins(4, DataSchema), encrypted: eins(5, 'bytes'), id: f(6, 'fixed32'), rxTime: f(7, 'fixed32'), rxSnr: f(8, 'float'), hopLimit: f(9, 'uint32'), wantAck: f(10, 'bool'), viaMqtt: f(14, 'bool'), hopStart: f(15, 'uint32'), pkiEncrypted: f(17, 'bool') }, 'payloadVariant');
const RoutingSchema = S('Routing', { routeRequest: eins(1, 'bytes'), routeReply: eins(2, 'bytes'), errorReason: eins(3, 'uint32') }, 'variant');
const HeartbeatSchema = S('Heartbeat', { nonce: f(1, 'uint32') });
const MyNodeInfoSchema = S('MyNodeInfo', { myNodeNum: f(1, 'uint32'), pioEnv: f(13, 'string') });
const DeviceMetadataSchema = S('DeviceMetadata', { firmwareVersion: f(1, 'string'), hwModel: f(9, 'uint32') });
const QueueStatusSchema = S('QueueStatus', { res: f(1, 'int32'), free: f(2, 'uint32'), maxlen: f(3, 'uint32'), meshPacketId: f(4, 'uint32') });
const ClientNotificationSchema = S('ClientNotification', { message: f(4, 'string') });
const ModuleSettingsSchema = S('ModuleSettings', { positionPrecision: f(1, 'uint32') });
const ChannelSettingsSchema = S('ChannelSettings', { psk: f(2, 'bytes'), name: f(3, 'string'), moduleSettings: f(7, ModuleSettingsSchema) });
const ChannelSchema = S('Channel', { index: f(1, 'int32'), settings: f(2, ChannelSettingsSchema), role: f(3, 'uint32') });
const ToRadioSchema = S('ToRadio', { packet: eins(1, MeshPacketSchema), wantConfigId: eins(3, 'uint32'), disconnect: eins(4, 'bool'), heartbeat: eins(7, HeartbeatSchema) }, 'payloadVariant');
const FromRadioSchema = S('FromRadio', {
  packet: eins(2, MeshPacketSchema), myInfo: eins(3, MyNodeInfoSchema), nodeInfo: eins(4, NodeInfoSchema), config: eins(5, 'bytes'), logRecord: eins(6, 'bytes'),
  configCompleteId: eins(7, 'uint32'), rebooted: eins(8, 'bool'), moduleConfig: eins(9, 'bytes'), channel: eins(10, ChannelSchema), queueStatus: eins(11, QueueStatusSchema),
  xmodemPacket: eins(12, 'bytes'), metadata: eins(13, DeviceMetadataSchema), mqttClientProxyMessage: eins(14, 'bytes'), fileInfo: eins(15, 'bytes'),
  clientNotification: eins(16, ClientNotificationSchema), deviceuiConfig: eins(17, 'bytes'),
}, 'payloadVariant');

/** Aufzählung in beide Richtungen: Name → Zahl und Zahl → Name */
const beide = (o) => { const r = { ...o }; for (const [k, v] of Object.entries(o)) r[v] = k; return r; };
export const Portnums = { PortNum: beide({ TEXT_MESSAGE_APP: 1, POSITION_APP: 3, NODEINFO_APP: 4, ROUTING_APP: 5, TELEMETRY_APP: 67 }) };
export const Channel = { ChannelSchema, ChannelSettingsSchema, Channel_Role: beide({ DISABLED: 0, PRIMARY: 1, SECONDARY: 2 }) };
export const Mesh = {
  ToRadioSchema, FromRadioSchema, MeshPacketSchema, DataSchema, RoutingSchema, HeartbeatSchema, MyNodeInfoSchema, NodeInfoSchema, UserSchema, PositionSchema,
  Routing_Error: beide({ NONE: 0, NO_ROUTE: 1, GOT_NAK: 2, TIMEOUT: 3, NO_INTERFACE: 4, MAX_RETRANSMIT: 5, NO_CHANNEL: 6, TOO_LARGE: 7, NO_RESPONSE: 8, DUTY_CYCLE_LIMIT: 9, BAD_REQUEST: 32, NOT_AUTHORIZED: 33, PKI_FAILED: 34, PKI_UNKNOWN_PUBKEY: 35, RATE_LIMIT_EXCEEDED: 38 }),
  // nur verbreitete Geräte; andere erscheinen mit ihrer Nummer
  HardwareModel: beide({ TBEAM: 4, T_ECHO: 7, RAK4631: 9, STATION_G2: 31, HELTEC_V3: 43, HELTEC_WSL_V3: 44, T_DECK: 50, TRACKER_T1000_E: 71, THINKNODE_M1: 89 }),
};

const vorgabe = (typ) => (typ === 'string' ? '' : typ === 'bool' ? false : typ === 'bytes' ? new Uint8Array(0) : typeof typ === 'object' ? undefined : 0);

export function create(schema, werte = {}) {
  const m = {};
  for (const [n, x] of Object.entries(schema.felder)) if (!x.eins) m[n] = x.wahlfrei ? undefined : vorgabe(x.typ);
  if (schema.auswahl) m[schema.auswahl] = { case: undefined };
  for (const [n, w] of Object.entries(werte)) {
    if (!(n in m)) throw new Error(schema.name + ': unbekanntes Feld ' + n);
    if (w !== undefined) m[n] = w;
  }
  return m;
}

// ---- Schreiben -----------------------------------------------------------------------------------------------------
function varint(aus, zahl) {
  let n = BigInt.asUintN(64, BigInt(Math.trunc(Number(zahl))));
  while (n > 127n) { aus.push(Number(n & 127n) | 128); n >>= 7n; }
  aus.push(Number(n));
}
function schreibeFeld(aus, x, w) {
  const art = typeof x.typ === 'object' || x.typ === 'string' || x.typ === 'bytes' ? 2 : x.typ === 'float' || x.typ.endsWith('fixed32') ? 5 : 0;
  varint(aus, x.nr * 8 + art);
  if (art === 2) {
    const b = typeof x.typ === 'object' ? toBinary(x.typ, w) : x.typ === 'string' ? utf8(w) : w;
    varint(aus, b.length); for (const y of b) aus.push(y);
  } else if (art === 5) {
    const d = new DataView(new ArrayBuffer(4));
    if (x.typ === 'float') d.setFloat32(0, w, true); else d.setUint32(0, w >>> 0, true);
    for (let i = 0; i < 4; i++) aus.push(d.getUint8(i));
  } else varint(aus, w);
}
export function toBinary(schema, m) {
  const aus = [];
  const v = schema.auswahl && m[schema.auswahl];
  for (const [n, x] of Object.entries(schema.felder)) {
    if (x.eins) { if (v && v.case === n) schreibeFeld(aus, x, v.value); continue; }
    const w = m[n];
    if (w === undefined || w === null) continue;
    if (!x.wahlfrei && (w === 0 || w === '' || w === false || (x.typ === 'bytes' && !w.length))) continue;
    schreibeFeld(aus, x, w);
  }
  return Uint8Array.from(aus);
}

// ---- Lesen ---------------------------------------------------------------------------------------------------------
export function fromBinary(schema, bytes) {
  const m = create(schema);
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0;
  const liesVarint = () => {
    let r = 0n;
    for (let s = 0n; s < 70n; s += 7n) {
      if (i >= bytes.length) throw new Error('Paket zu kurz');
      const b = bytes[i++]; r |= BigInt(b & 127) << s;
      if (b < 128) return r;
    }
    throw new Error('Zahl zu lang');
  };
  const nimm = (n) => { if (i + n > bytes.length) throw new Error('Paket zu kurz'); i += n; return i - n; };
  while (i < bytes.length) {
    const kopf = Number(liesVarint() & 0xffffffffn); const nr = kopf >>> 3, art = kopf & 7;
    if (!nr) throw new Error('Feldnummer 0');
    let roh;
    if (art === 0) roh = liesVarint();
    else if (art === 1) roh = nimm(8);
    else if (art === 2) { const l = Number(liesVarint()); const a = nimm(l); roh = bytes.slice(a, a + l); }
    else if (art === 5) roh = nimm(4);
    else throw new Error('unbekannte Feldart ' + art);
    const eintrag = schema.nachNr.get(nr); if (!eintrag) continue;
    const [n, x] = eintrag; let w;
    if (art === 2 && typeof x.typ === 'object') w = fromBinary(x.typ, roh);
    else if (art === 2 && x.typ === 'string') w = utf8Text(roh);
    else if (art === 2 && x.typ === 'bytes') w = roh;
    else if (art === 5 && x.typ === 'float') w = d.getFloat32(roh, true);
    else if (art === 5 && x.typ === 'fixed32') w = d.getUint32(roh, true);
    else if (art === 5 && x.typ === 'sfixed32') w = d.getInt32(roh, true);
    else if (art === 0 && x.typ === 'bool') w = roh !== 0n;
    else if (art === 0 && x.typ === 'int32') w = Number(BigInt.asIntN(32, roh));
    else if (art === 0 && x.typ === 'uint32') w = Number(BigInt.asUintN(32, roh));
    else continue; // Feldart passt nicht zum Schema
    if (x.eins) m[schema.auswahl] = { case: n, value: w }; else m[n] = w;
  }
  return m;
}
