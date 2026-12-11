// Meshpresso – Meshtastic-Kern. Ein Kern für App (Bluetooth) und Webchat (USB/TCP):
// nimmt rohe FromRadio-Bytes entgegen, hält Knoten, Kanäle und Chats und baut ToRadio-Bytes zum Senden.
// Die Übertragung (Bluetooth, Seriell, TCP) liegt außerhalb und meldet sich über verbinde(transport) an:
//   transport.sende(Uint8Array)  – ein ToRadio-Paket schicken
//   kern.empfange(Uint8Array)    – vom Transport für jedes FromRadio-Paket aufgerufen
import { create, toBinary, fromBinary, Mesh, Portnums, Channel } from './proto.js';
import { utf8, utf8Text, utf8Laenge } from './utf8.js';

export const RUNDRUF = 0xffffffff;
export const TEXT_MAX_BYTES = 200; // wie die offiziellen Apps; das Funkpaket fasst 233 Byte Nutzlast
const PORT = Portnums.PortNum;
const ROLLE = Channel.Channel_Role;

/** Kennung wie in Meshtastic: !a1b2c3d4 */
export const knotenId = (num) => '!' + (num >>> 0).toString(16).padStart(8, '0');
export const chatSchluessel = (art, wert) => (art === 'kanal' ? 'k:' + wert : 'd:' + (wert >>> 0));
const neuePaketId = () => (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
const jetzt = () => Date.now();

/** Fehlergründe aus Routing.Error in Klartext (die häufigen; der Rest erscheint mit Namen). */
const GRUND = {
  NO_ROUTE: 'kein Weg zum Empfänger', GOT_NAK: 'abgelehnt', TIMEOUT: 'Zeitüberschreitung', NO_INTERFACE: 'keine Funkschnittstelle',
  MAX_RETRANSMIT: 'keine Bestätigung nach mehreren Versuchen', NO_CHANNEL: 'Kanal fehlt beim Empfänger', TOO_LARGE: 'Nachricht zu lang',
  NO_RESPONSE: 'keine Antwort', DUTY_CYCLE_LIMIT: 'Sendezeit-Grenze erreicht, später erneut', BAD_REQUEST: 'ungültige Anfrage',
  NOT_AUTHORIZED: 'nicht berechtigt', PKI_FAILED: 'Verschlüsselung fehlgeschlagen', PKI_UNKNOWN_PUBKEY: 'Schlüssel des Empfängers unbekannt',
  RATE_LIMIT_EXCEEDED: 'zu viele Nachrichten, kurz warten',
};

export class MeshKern {
  /** speicher: { lade(name) → Promise<any>, sichere(name, wert) → Promise } (AsyncStorage in der App, Datei im Webchat) */
  constructor({ speicher = null, protokoll = null } = {}) {
    this.speicher = speicher;
    this.extProtokoll = protokoll;
    this.transport = null;
    this.zustand = 'getrennt'; // getrennt | verbinde | lade | bereit
    this.ich = null;           // { num, id, lang, kurz }
    this.geraet = null;        // { firmware, hw, rolle }
    this.knoten = new Map();   // num → Knoten
    this.kanaele = [];         // [{ index, name, rolle, praezision }]
    this.chats = new Map();    // schluessel → [Nachricht]
    this.gelesen = {};         // schluessel → Zeitstempel zuletzt gelesen
    this.logZeilen = [];
    this.horcher = new Set();
    this.konfigId = 0;
    this.sicherTimer = null;
    this.warteschlange = null; // { frei, max }
    this.zaehler = { empfangen: 0, gesendet: 0, text: 0, fehler: 0 };
  }

  // ---- Ereignisse ------------------------------------------------------------------------------------------------
  /** fn(art, daten) mit art: zustand | knoten | kanaele | nachricht | status | log */
  abonniere(fn) { this.horcher.add(fn); return () => this.horcher.delete(fn); }
  melde(art, daten) { if (art !== 'log') this.version = (this.version || 0) + 1; for (const fn of this.horcher) { try { fn(art, daten); } catch (e) { /* Horcher-Fehler nicht weitertragen */ } } }
  log(text, daten) {
    const z = { zeit: jetzt(), text: String(text), daten: daten === undefined ? undefined : daten };
    this.logZeilen.push(z); if (this.logZeilen.length > 600) this.logZeilen.splice(0, this.logZeilen.length - 600);
    if (this.extProtokoll) { try { this.extProtokoll(z); } catch (e) { /* egal */ } }
    this.melde('log', z);
  }
  setzeZustand(z) { if (this.zustand !== z) { this.zustand = z; this.log('Zustand: ' + z); this.melde('zustand', z); } }

  // ---- Speicher --------------------------------------------------------------------------------------------------
  async ladeGespeichert() {
    if (!this.speicher) return;
    try {
      const d = await this.speicher.lade('maschenpost-v1');
      if (!d) return;
      for (const [k, liste] of Object.entries(d.chats || {})) this.chats.set(k, liste);
      for (const k of d.knoten || []) this.knoten.set(k.num, k);
      this.kanaele = d.kanaele || [];
      this.gelesen = d.gelesen || {};
      if (d.ich) this.ich = d.ich;
      this.log('Gespeicherten Stand geladen', { chats: this.chats.size, knoten: this.knoten.size });
    } catch (e) { this.log('Gespeicherten Stand nicht lesbar: ' + e.message); }
  }
  merkeSichern() {
    if (!this.speicher) return;
    clearTimeout(this.sicherTimer);
    this.sicherTimer = setTimeout(() => this.sichereJetzt(), 800);
  }
  async sichereJetzt() {
    if (!this.speicher) return;
    const chats = {};
    for (const [k, liste] of this.chats) chats[k] = liste.slice(-500); // je Chat die letzten 500
    try {
      await this.speicher.sichere('maschenpost-v1', { chats, knoten: [...this.knoten.values()], kanaele: this.kanaele, gelesen: this.gelesen, ich: this.ich });
    } catch (e) { this.log('Sichern fehlgeschlagen: ' + e.message); }
  }

  // ---- Verbindung ------------------------------------------------------------------------------------------------
  verbinde(transport) {
    this.transport = transport;
    this.setzeZustand('lade');
    this.konfigId = neuePaketId();
    this.log('Konfiguration anfordern', { id: this.konfigId });
    const r = this.sendeToRadio(create(Mesh.ToRadioSchema, { payloadVariant: { case: 'wantConfigId', value: this.konfigId } }));
    if (r && typeof r.catch === 'function') r.catch((e) => this.log('Konfigurationsanfrage nicht geschrieben: ' + e.message));
  }
  getrennt(grund) {
    this.transport = null;
    this.log('Verbindung getrennt' + (grund ? ': ' + grund : ''));
    this.setzeZustand('getrennt');
  }
  sendeToRadio(msg) {
    if (!this.transport) throw new Error('nicht verbunden');
    const bytes = toBinary(Mesh.ToRadioSchema, msg);
    this.zaehler.gesendet++;
    return this.transport.sende(bytes);
  }
  /** Wachhalten (Bluetooth trennt sonst nach Ruhe auf manchen Geräten nicht, aber die Firmware erwartet gelegentlich ein Lebenszeichen). */
  herzschlag() {
    if (!this.transport) return;
    try { this.sendeToRadio(create(Mesh.ToRadioSchema, { payloadVariant: { case: 'heartbeat', value: create(Mesh.HeartbeatSchema, {}) } })); }
    catch (e) { this.log('Herzschlag fehlgeschlagen: ' + e.message); }
  }

  // ---- Empfang ---------------------------------------------------------------------------------------------------
  empfange(bytes) {
    let fr;
    try { fr = fromBinary(Mesh.FromRadioSchema, bytes); }
    catch (e) { this.zaehler.fehler++; this.log('FromRadio nicht lesbar (' + bytes.length + ' Byte): ' + e.message); return; }
    this.zaehler.empfangen++;
    const v = fr.payloadVariant;
    switch (v.case) {
      case 'myInfo': {
        const num = v.value.myNodeNum >>> 0;
        this.ich = { ...(this.ich && this.ich.num === num ? this.ich : {}), num, id: knotenId(num) };
        this.log('Eigener Knoten', { id: this.ich.id, umgebung: v.value.pioEnv });
        break;
      }
      case 'metadata':
        this.geraet = { firmware: v.value.firmwareVersion, hw: String(Mesh.HardwareModel[v.value.hwModel] || v.value.hwModel) };
        this.log('Gerät', this.geraet);
        break;
      case 'nodeInfo': this.nimmKnoten(v.value); break;
      case 'channel': this.nimmKanal(v.value); break;
      case 'config': case 'moduleConfig': break; // für den Chat nicht nötig
      case 'configCompleteId':
        if (v.value === this.konfigId) {
          this.log('Konfiguration vollständig', { knoten: this.knoten.size, kanaele: this.kanaele.length });
          this.setzeZustand('bereit');
          this.melde('knoten'); this.melde('kanaele');
          this.merkeSichern();
        }
        break;
      case 'packet': this.nimmPaket(v.value); break;
      case 'queueStatus':
        this.warteschlange = { frei: v.value.free, max: v.value.maxlen };
        if (v.value.res) this.log('Warteschlange meldet Fehler ' + v.value.res, { paket: v.value.meshPacketId });
        break;
      case 'rebooted': this.log('Gerät neu gestartet'); break;
      case 'clientNotification': this.log('Hinweis vom Gerät: ' + v.value.message); this.melde('hinweis', v.value.message); break;
      case 'logRecord': break;
      default: if (v.case) this.log('Unbehandelt: ' + v.case);
    }
  }

  nimmKnoten(ni) {
    const num = ni.num >>> 0;
    const alt = this.knoten.get(num) || { num, id: knotenId(num) };
    const k = { ...alt };
    if (ni.user) {
      k.lang = ni.user.longName || k.lang; k.kurz = ni.user.shortName || k.kurz;
      k.hw = String(Mesh.HardwareModel[ni.user.hwModel] || ni.user.hwModel || k.hw || '');
      k.rolle = ni.user.role; k.schluessel = ni.user.publicKey && ni.user.publicKey.length ? true : k.schluessel;
      k.nichtAnschreibbar = !!ni.user.isUnmessagable;
    }
    if (ni.snr) k.snr = ni.snr;
    if (ni.lastHeard) k.zuletzt = ni.lastHeard * 1000;
    if (ni.hopsAway !== undefined) k.hops = ni.hopsAway;
    if (ni.viaMqtt) k.mqtt = true;
    if (ni.isFavorite) k.favorit = true;
    if (ni.deviceMetrics) { k.akku = ni.deviceMetrics.batteryLevel; k.spannung = ni.deviceMetrics.voltage; }
    if (ni.position && ni.position.latitudeI) k.pos = { lat: ni.position.latitudeI / 1e7, lon: ni.position.longitudeI / 1e7, zeit: (ni.position.time || 0) * 1000 };
    this.knoten.set(num, k);
    if (this.ich && num === this.ich.num) { this.ich = { ...this.ich, lang: k.lang, kurz: k.kurz }; }
    if (this.zustand === 'bereit') { this.melde('knoten', k); this.merkeSichern(); }
  }

  nimmKanal(ch) {
    if (ch.role === ROLLE.DISABLED) { this.kanaele = this.kanaele.filter((x) => x.index !== ch.index); return; }
    const s = ch.settings || {};
    const eintrag = {
      index: ch.index, name: s.name || (ch.index === 0 ? 'Öffentlich' : 'Kanal ' + ch.index),
      rolle: ch.role === ROLLE.PRIMARY ? 'primaer' : 'sekundaer',
      standardSchluessel: !!(s.psk && s.psk.length === 1 && s.psk[0] === 1),
      praezision: s.moduleSettings ? s.moduleSettings.positionPrecision : 0,
    };
    this.kanaele = this.kanaele.filter((x) => x.index !== ch.index).concat([eintrag]).sort((a, b) => a.index - b.index);
    if (this.zustand === 'bereit') this.melde('kanaele');
  }

  nimmPaket(p) {
    const von = p.from >>> 0, an = p.to >>> 0;
    // Jedes Paket hält den Absender lebendig (zuletzt gehört, Signal)
    if (von && this.ich && von !== this.ich.num) {
      const k = this.knoten.get(von) || { num: von, id: knotenId(von) };
      k.zuletzt = jetzt(); if (p.rxSnr) k.snr = p.rxSnr;
      if (p.hopStart && p.hopLimit !== undefined) k.hops = Math.max(0, p.hopStart - p.hopLimit);
      this.knoten.set(von, k);
    }
    if (p.payloadVariant.case !== 'decoded') return; // fremder Kanal ohne Schlüssel
    const d = p.payloadVariant.value;
    switch (d.portnum) {
      case PORT.TEXT_MESSAGE_APP: this.nimmText(p, d, von, an); break;
      case PORT.ROUTING_APP: this.nimmRouting(p, d, von); break;
      case PORT.NODEINFO_APP: {
        try { const u = fromBinary(Mesh.UserSchema, d.payload); this.nimmKnoten(create(Mesh.NodeInfoSchema, { num: von, user: u, lastHeard: Math.floor(jetzt() / 1000), snr: p.rxSnr })); }
        catch (e) { this.log('NodeInfo nicht lesbar: ' + e.message); }
        break;
      }
      case PORT.POSITION_APP: {
        try {
          const pos = fromBinary(Mesh.PositionSchema, d.payload);
          const k = this.knoten.get(von);
          if (k && pos.latitudeI) { k.pos = { lat: pos.latitudeI / 1e7, lon: pos.longitudeI / 1e7, zeit: (pos.time || 0) * 1000 || jetzt(), praezision: pos.precisionBits, kanal: p.channel }; this.melde('knoten', k); this.merkeSichern(); }
        } catch (e) { this.log('Position nicht lesbar: ' + e.message); }
        break;
      }
      case PORT.TELEMETRY_APP: break;
      default: break;
    }
  }

  nimmText(p, d, von, an) {
    const text = utf8Text(d.payload);
    const istDirekt = an !== RUNDRUF && this.ich && an === this.ich.num;
    const schluessel = istDirekt ? chatSchluessel('direkt', von) : chatSchluessel('kanal', p.channel);
    // Reaktion (Tapback): emoji=1 und replyId zeigt auf die Nachricht
    if (d.emoji && d.replyId) {
      if (this.setzeReaktion(schluessel, d.replyId >>> 0, text, von)) return;
      this.log('Reaktion auf unbekannte Nachricht', { auf: d.replyId, text });
    }
    const liste = this.chats.get(schluessel) || [];
    if (liste.some((n) => n.id === (p.id >>> 0) && n.von === von)) return; // doppelt empfangen
    const n = {
      id: p.id >>> 0, von, an, kanal: p.channel, text, zeit: p.rxTime ? p.rxTime * 1000 : jetzt(), meins: false,
      antwortAuf: d.replyId ? d.replyId >>> 0 : 0, reaktionen: [], snr: p.rxSnr || null,
      hops: p.hopStart ? Math.max(0, p.hopStart - p.hopLimit) : null, mqtt: !!p.viaMqtt, pki: !!p.pkiEncrypted,
    };
    liste.push(n); this.chats.set(schluessel, liste);
    this.zaehler.text++;
    this.log('Nachricht empfangen', { chat: schluessel, von: knotenId(von), bytes: d.payload.length, snr: p.rxSnr, hops: n.hops });
    this.melde('nachricht', { schluessel, n });
    this.melde('neu', { schluessel, n }); // nur echte neue Nachrichten (für Benachrichtigungen)
    this.merkeSichern();
  }

  setzeReaktion(schluessel, aufId, emoji, von) {
    const liste = this.chats.get(schluessel); if (!liste) return false;
    const ziel = liste.find((n) => n.id === aufId); if (!ziel) return false;
    ziel.reaktionen = ziel.reaktionen || [];
    let r = ziel.reaktionen.find((x) => x.emoji === emoji);
    if (!r) { r = { emoji, von: [] }; ziel.reaktionen.push(r); }
    if (!r.von.includes(von)) r.von.push(von);
    this.melde('nachricht', { schluessel, n: ziel }); this.merkeSichern();
    return true;
  }

  nimmRouting(p, d, von) {
    if (!d.requestId) return;
    let r; try { r = fromBinary(Mesh.RoutingSchema, d.payload); } catch (e) { return; }
    const fehler = r.variant.case === 'errorReason' ? r.variant.value : 0;
    const id = d.requestId >>> 0;
    for (const [schluessel, liste] of this.chats) {
      const n = liste.find((x) => x.meins && x.id === id);
      if (!n) continue;
      if (fehler) {
        const name = Mesh.Routing_Error[fehler] || String(fehler);
        if (name === 'MAX_RETRANSMIT' && n.an === RUNDRUF) {
          // Rundruf: gesendet, aber kein Nachbar hat hörbar weitergesendet – kein Fehler, nur unbestätigt (wie die offiziellen Apps)
          n.status = 'unbestaetigt'; n.grund = 'gesendet, keine Weiterleitung gehört';
          this.log('Rundruf ohne Bestätigung', { id });
        } else {
          n.status = 'fehler'; n.grund = GRUND[name] || name;
          this.log('Senden fehlgeschlagen', { id, grund: name });
        }
      } else if (this.ich && von === this.ich.num) {
        // eigene Bestätigung: bei Rundruf = ein Nachbar hat weitergesendet; bei Direktnachricht nur „unterwegs“
        if (n.status !== 'zugestellt') n.status = 'gesendet';
      } else {
        n.status = 'zugestellt'; // Bestätigung vom Empfänger
        n.bestaetigtVon = von;
      }
      this.melde('status', { schluessel, n }); this.merkeSichern();
      return;
    }
  }

  /** Über die Brücke teilen sich mehrere Menschen ein Funkgerät: dann steht vor jeder Nachricht „Name: “. */
  praefixBytes() { return this.textPraefix ? utf8Laenge(this.textPraefix + ': ') : 0; }

  /** Brücke: ein ToRadio-Paket, das ein anderer Teilnehmer über dasselbe Funkgerät geschickt hat, als eigene Nachricht übernehmen. */
  nimmFremdGesendet(bytes) {
    let tr; try { tr = fromBinary(Mesh.ToRadioSchema, bytes); } catch (e) { return null; }
    if (tr.payloadVariant.case !== 'packet') return tr.payloadVariant.case || null;
    const p = tr.payloadVariant.value;
    if (p.payloadVariant.case !== 'decoded' || p.payloadVariant.value.portnum !== PORT.TEXT_MESSAGE_APP) return 'packet';
    const d = p.payloadVariant.value; const an = p.to >>> 0; const text = utf8Text(d.payload);
    const schluessel = an !== RUNDRUF ? chatSchluessel('direkt', an) : chatSchluessel('kanal', p.channel);
    if (d.emoji && d.replyId) { if (this.ich) this.setzeReaktion(schluessel, d.replyId >>> 0, text, this.ich.num); return 'reaktion'; }
    const liste = this.chats.get(schluessel) || [];
    if (liste.some((x) => x.id === (p.id >>> 0))) return 'text';
    const n = { id: p.id >>> 0, von: this.ich ? this.ich.num : 0, an, kanal: p.channel, text, zeit: jetzt(), meins: true, status: 'wartet', antwortAuf: d.replyId >>> 0, reaktionen: [], ueberBruecke: true };
    liste.push(n); this.chats.set(schluessel, liste);
    this.melde('nachricht', { schluessel, n }); this.merkeSichern();
    return 'text';
  }

  // ---- Senden ----------------------------------------------------------------------------------------------------
  /** ziel: { art: 'kanal', index } | { art: 'direkt', num } */
  sendeText(ziel, text, { antwortAuf = 0 } = {}) {
    const t = String(text || '').trim();
    if (!t) throw new Error('leer');
    const frei = TEXT_MAX_BYTES - this.praefixBytes();
    if (utf8Laenge(t) > frei) throw new Error('zu lang (' + utf8Laenge(t) + ' von ' + frei + ' Byte)');
    const id = neuePaketId();
    const an = ziel.art === 'direkt' ? ziel.num >>> 0 : RUNDRUF;
    const kanal = ziel.art === 'kanal' ? ziel.index : 0;
    const schluessel = ziel.art === 'direkt' ? chatSchluessel('direkt', an) : chatSchluessel('kanal', kanal);
    const n = { id, von: this.ich ? this.ich.num : 0, an, kanal, text: t, praefix: this.textPraefix || '', zeit: jetzt(), meins: true, status: 'wartet', antwortAuf: antwortAuf >>> 0, reaktionen: [] };
    const liste = this.chats.get(schluessel) || []; liste.push(n); this.chats.set(schluessel, liste);
    this.melde('nachricht', { schluessel, n });
    this.schickePaket(n);
    this.merkeSichern();
    return n;
  }

  /** Nachricht erneut senden (gleiche Nachricht, neue Paket-Id) */
  wiederhole(schluessel, id) {
    const liste = this.chats.get(schluessel) || [];
    const n = liste.find((x) => x.meins && x.id === id); if (!n) return;
    n.id = neuePaketId(); n.status = 'wartet'; n.grund = ''; n.zeit = jetzt();
    this.melde('status', { schluessel, n });
    this.schickePaket(n);
  }

  verwirf(schluessel, id) {
    const liste = this.chats.get(schluessel) || [];
    this.chats.set(schluessel, liste.filter((x) => !(x.meins && x.id === id)));
    this.melde('nachricht', { schluessel }); this.merkeSichern();
  }

  schickePaket(n) {
    const daten = create(Mesh.DataSchema, { portnum: PORT.TEXT_MESSAGE_APP, payload: utf8((n.praefix ? n.praefix + ': ' : '') + n.text), replyId: n.antwortAuf || 0 });
    const paket = create(Mesh.MeshPacketSchema, { to: n.an, channel: n.kanal, id: n.id, wantAck: true, payloadVariant: { case: 'decoded', value: daten } });
    try {
      const r = this.sendeToRadio(create(Mesh.ToRadioSchema, { payloadVariant: { case: 'packet', value: paket } }));
      this.log('Nachricht übergeben', { id: n.id, an: knotenId(n.an), kanal: n.kanal, bytes: daten.payload.length });
      if (r && typeof r.catch === 'function') r.catch((e) => this.alsFehler(n, e));
    } catch (e) { this.alsFehler(n, e); }
  }
  alsFehler(n, e) {
    n.status = 'fehler'; n.grund = e && e.message ? e.message : 'nicht verbunden';
    this.log('Übergabe fehlgeschlagen', { id: n.id, grund: n.grund });
    this.melde('status', { n });
  }

  /** Reaktion (Emoji) auf eine Nachricht – wie in den offiziellen Apps als Text mit emoji=1 und replyId. */
  reagiere(schluessel, aufId, emoji) {
    const liste = this.chats.get(schluessel) || [];
    const ziel = liste.find((n) => n.id === aufId); if (!ziel) throw new Error('Nachricht nicht gefunden');
    const an = schluessel.startsWith('d:') ? Number(schluessel.slice(2)) >>> 0 : RUNDRUF;
    const kanal = schluessel.startsWith('k:') ? Number(schluessel.slice(2)) : 0;
    const daten = create(Mesh.DataSchema, { portnum: PORT.TEXT_MESSAGE_APP, payload: utf8(emoji), replyId: aufId, emoji: 1 });
    const paket = create(Mesh.MeshPacketSchema, { to: an, channel: kanal, id: neuePaketId(), wantAck: false, payloadVariant: { case: 'decoded', value: daten } });
    this.sendeToRadio(create(Mesh.ToRadioSchema, { payloadVariant: { case: 'packet', value: paket } }));
    if (this.ich) this.setzeReaktion(schluessel, aufId, emoji, this.ich.num);
    this.log('Reaktion gesendet', { auf: aufId, emoji });
  }

  // ---- Abfragen für die Oberfläche --------------------------------------------------------------------------------
  name(num) {
    if (this.ich && num === this.ich.num) return 'Ich';
    const k = this.knoten.get(num >>> 0);
    return (k && (k.lang || k.kurz)) || knotenId(num);
  }
  markiereGelesen(schluessel) { this.gelesen[schluessel] = jetzt(); this.melde('gelesen', schluessel); this.merkeSichern(); }
  ungelesen(schluessel) {
    const seit = this.gelesen[schluessel] || 0;
    return (this.chats.get(schluessel) || []).filter((n) => !n.meins && n.zeit > seit).length;
  }
  /** Chatliste: alle Kanäle plus jede Direktunterhaltung, neueste zuerst */
  chatListe() {
    const aus = [];
    for (const k of this.kanaele) {
      const s = chatSchluessel('kanal', k.index); const liste = this.chats.get(s) || [];
      aus.push({ schluessel: s, art: 'kanal', index: k.index, titel: k.name, letzte: liste[liste.length - 1] || null, ungelesen: this.ungelesen(s), oeffentlich: k.standardSchluessel });
    }
    for (const [s, liste] of this.chats) {
      if (!s.startsWith('d:') || !liste.length) continue;
      const num = Number(s.slice(2)) >>> 0;
      aus.push({ schluessel: s, art: 'direkt', num, titel: this.name(num), letzte: liste[liste.length - 1], ungelesen: this.ungelesen(s) });
    }
    return aus.sort((a, b) => ((b.letzte ? b.letzte.zeit : 0) - (a.letzte ? a.letzte.zeit : 0)) || (a.art === 'kanal' && b.art === 'kanal' ? a.index - b.index : 0));
  }
  knotenListe() {
    const ich = this.ich ? this.ich.num : -1;
    return [...this.knoten.values()].filter((k) => k.num !== ich).sort((a, b) => (b.zuletzt || 0) - (a.zuletzt || 0));
  }
}
