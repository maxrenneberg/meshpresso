// Meshpresso – MeshCore-Kern. Dieselbe öffentliche Schnittstelle wie MeshKern (kern.js), damit die Oberfläche beide
// gleich benutzt: nimmt rohe Rahmen der Companion-Firmware entgegen, hält Kontakte, Kanäle und Chats und baut Befehle.
//   transport.sende(Uint8Array)  – einen Rahmen schicken (ein Bluetooth-Schreibvorgang)
//   transport.abbruch()          – wahlfrei: Verbindung abbauen, wenn das Gerät nicht antwortet
//   kern.empfange(Uint8Array)    – vom Transport für jeden Rahmen (eine Benachrichtigung) aufgerufen
// Anders als Meshtastic: immer nur ein Befehl, dann auf die Antwort warten (Frist 5 s); Meldungen ab 0x80 kommen
// dazwischen. Nachrichten holt die App nach der Meldung 0x83 selbst ab. Die Firmware wiederholt Direktnachrichten
// nicht – das macht dieser Kern (3 Versuche, ab dem dritten als Flut, wie meshcore_py send_msg_with_retry).
import { befehl as baue, liesAntwort, A, M, FEHLERTEXT, KONTAKT_ART, TEXT_ART, TEXT_MAX_BYTES, NAME_BYTES, PFAD_UNBEKANNT, APP_STAND, OEFFENTLICH_SCHLUESSEL,
  hex, ausHex, nummerAus, kennungAus, hopsAus } from './mcproto.js';
import { utf8Laenge } from './utf8.js';
import { signalStufe, FUNK_FENSTER_MS } from './kern.js';

export { TEXT_MAX_BYTES };
export const SPEICHER_NAME = 'meshpresso-meshcore-v1';
const jetzt = () => Date.now();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const neueId = () => (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
const gleich = (a, b) => !!a && !!b && a.length === b.length && Array.prototype.every.call(a, (x, i) => x === b[i]);
const komma = (zahl, stellen) => zahl.toFixed(stellen).replace(/\.?0+$/, '').replace('.', ',');
/** Zeit aus dem Funkgerät oder vom Absender (Sekunden) nur übernehmen, wenn sie glaubhaft ist: Uhren ohne Abgleich stehen oft falsch. */
const glaubhaft = (sek, zurueck = 400 * 86400e3) => (sek && sek * 1000 <= jetzt() + 5 * 60e3 && sek * 1000 >= jetzt() - zurueck ? sek * 1000 : 0);

export class McFehler extends Error {
  constructor(text, extra = {}) { super(text); Object.assign(this, extra); }
}

export class McKern {
  /** speicher: { lade(name) → Promise<any>, sichere(name, wert) → Promise }. Die Fristen sind einstellbar, damit Tests nicht warten. */
  constructor({ speicher = null, protokoll = null, appName = 'Meshpresso', befehlsFrist = 5000, versuche = 3, flutAb = 2, fristFaktor = 1.2, mindestFrist = 1000,
    wiederholPause = 1000, anmeldeVersuche = 12, anmeldePause = 2000 } = {}) {
    this.art = 'meshcore';
    this.netz = 'MeshCore';
    /** Was die Oberfläche anbieten darf. MeshCore hat im Rahmen kein Feld für Antworten und Reaktionen;
     *  Funkprofil-Auswahl und „Kanäle in der Nähe“ folgen in Stufe 2. */
    this.kann = { reaktionen: false, antworten: false, profil: false, kanaeleNaehe: false, advert: true };
    this.speicher = speicher; this.extProtokoll = protokoll; this.appName = appName;
    this.befehlsFrist = befehlsFrist; this.versuche = versuche; this.flutAb = flutAb; this.fristFaktor = fristFaktor; this.mindestFrist = mindestFrist;
    this.wiederholPause = wiederholPause; this.anmeldeVersuche = anmeldeVersuche; this.anmeldePause = anmeldePause;
    this.transport = null;
    this.zustand = 'getrennt'; // getrennt | verbinde | lade | bereit
    this.ich = null;           // { num, id, lang, kurz, schluessel }
    this.geraet = null;        // { firmware, hw, stand, kontaktPlaetze, kanalPlaetze, weiterleiten }
    this.knoten = new Map();   // num → Kontakt der Art „Chat“
    this.andere = new Map();   // num → Repeater, Räume, Sensoren (nicht in der Knotenliste)
    this.kanaele = [];         // [{ index, name, rolle, standardSchluessel, roh }]
    this.chats = new Map();    // schluessel → [Nachricht]
    this.gelesen = {};
    this.logZeilen = [];
    this.horcher = new Set();
    this.sicherTimer = null;
    this.zaehler = { empfangen: 0, gesendet: 0, text: 0, fehler: 0 };
    this.funk = {};            // { rauschen, rssi, snr, auslastung, zeit }
    this.lora = null;          // { profil, preset: null, freq, bw, sf, cr }
    this.textPraefix = '';     // nur für die Brücke (Meshtastic); hier ohne Wirkung
    // Befehlsschlange
    this.schlange = []; this.laeuft = null; this.lauf = 0;
    // Senden: laufende Sendungen und erwartete Bestätigungscodes
    this.sendungen = new Map(); // Nachrichten-Id → { n, stopp, warte }
    this.erwartet = new Map();  // Bestätigungscode (hex) → { id, schluessel }
    this.frueh = new Map();     // Bestätigungen, die vor der Antwort „gesendet“ ankamen: Code → Laufzeit
    this.letzterStempel = 0;
    this.kontakteSeit = 0;      // lastmod des jüngsten Kontakts beim letzten Abgleich
    this.direktGehoert = new Map(); // num → { zeit, snr, rssi }: Adverts ohne Zwischenstation
    this.zuletztGehoert = 0;
    this.statistik = [];        // [{ zeit, luft }] für die Kanalauslastung
    this.holt = null; this.holtNochmal = false; this.kanaeleFertig = Promise.resolve();
    this.kontaktHolt = new Set();
  }

  // ---- Ereignisse ------------------------------------------------------------------------------------------------
  /** fn(art, daten) mit art: zustand | knoten | kanaele | nachricht | status | funk | neu | gelesen | hinweis | log */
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
      const d = await this.speicher.lade(SPEICHER_NAME);
      if (!d) return;
      for (const [k, liste] of Object.entries(d.chats || {})) {
        // Was beim Beenden der App noch „wartet“, wurde nie übergeben
        for (const n of liste) if (n.meins && n.status === 'wartet') { n.status = 'fehler'; n.grund = 'nicht gesendet, die App wurde beendet'; }
        this.chats.set(k, liste);
      }
      for (const k of d.knoten || []) this.knoten.set(k.num, k);
      for (const k of d.andere || []) this.andere.set(k.num, k);
      this.kanaele = d.kanaele || [];
      this.gelesen = d.gelesen || {};
      this.kontakteSeit = d.kontakteSeit || 0;
      if (d.ich) this.ich = d.ich;
      this.log('Gespeicherten Stand geladen (MeshCore)', { chats: this.chats.size, kontakte: this.knoten.size });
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
      await this.speicher.sichere(SPEICHER_NAME, { chats, knoten: [...this.knoten.values()], andere: [...this.andere.values()], kanaele: this.kanaele, gelesen: this.gelesen, ich: this.ich, kontakteSeit: this.kontakteSeit });
    } catch (e) { this.log('Sichern fehlgeschlagen: ' + e.message); }
  }

  // ---- Befehlsschlange: immer ein Befehl, dann die Antwort abwarten --------------------------------------------------
  /** erwarte: zulässige Antwortcodes (null = jede Antwort). teil(r) → true, solange weitere Rahmen zur Antwort gehören. */
  befehl(bytes, { erwarte = null, teil = null, name = 'Befehl', frist = this.befehlsFrist } = {}) {
    if (!this.transport) return Promise.reject(new McFehler('Funkgerät nicht verbunden', { getrennt: true }));
    return new Promise((ok, fehl) => { this.schlange.push({ bytes, erwarte, teil, name, frist, ok, fehl, timer: null }); this.pumpe(); });
  }
  pumpe() {
    if (this.laeuft || !this.schlange.length || !this.transport) return;
    const b = this.laeuft = this.schlange.shift();
    b.starteFrist = () => { clearTimeout(b.timer); b.timer = setTimeout(() => this.beende(b, new McFehler('keine Antwort auf „' + b.name + '“', { frist: true })), b.frist); };
    b.starteFrist();
    this.zaehler.gesendet++;
    let r;
    try { r = this.transport.sende(b.bytes); }
    catch (e) { this.beende(b, new McFehler('nicht geschrieben: ' + e.message, { schreiben: true })); return; }
    if (r && typeof r.catch === 'function') r.catch((e) => this.beende(b, new McFehler('nicht geschrieben: ' + (e && e.message), { schreiben: true })));
  }
  beende(b, fehler, ergebnis) {
    if (this.laeuft !== b) return; // schon erledigt (z. B. Antwort nach Fristablauf)
    clearTimeout(b.timer); this.laeuft = null;
    if (fehler) b.fehl(fehler); else b.ok(ergebnis);
    this.pumpe();
  }
  /** Alle wartenden Befehle mit Fehler beenden (Trennung, neues Verbinden) */
  leereSchlange(grund) {
    const offen = this.schlange.splice(0); const b = this.laeuft; this.laeuft = null;
    if (b) { clearTimeout(b.timer); b.fehl(new McFehler(grund, { getrennt: true })); }
    for (const x of offen) x.fehl(new McFehler(grund, { getrennt: true }));
  }
  nimmAntwort(r) {
    const b = this.laeuft;
    if (!b) { this.log('Antwort ohne Anfrage', { code: r.code }); return; }
    if (r.code === A.FEHLER) { this.beende(b, new McFehler(FEHLERTEXT[r.grund] || 'Fehler ' + r.grund, { code: r.grund })); return; }
    if (b.erwarte && !b.erwarte.includes(r.code)) { this.log('Unerwartete Antwort', { code: r.code, auf: b.name }); return; }
    if (b.teil) {
      let weiter;
      try { weiter = b.teil(r); } catch (e) { this.beende(b, e); return; }
      if (weiter) { b.starteFrist(); return; }
    }
    this.beende(b, null, r);
  }

  // ---- Verbindung ------------------------------------------------------------------------------------------------
  verbinde(transport) {
    this.leereSchlange('neu verbinden');
    this.transport = transport;
    this.lauf++;
    this.setzeZustand('lade');
    this.log('Anmeldung beim MeshCore-Gerät');
    this.anmelden(this.lauf).catch((e) => this.log('Anmeldung abgebrochen: ' + e.message));
  }
  getrennt(grund) {
    this.transport = null; this.lauf++;
    this.leereSchlange('Verbindung getrennt');
    for (const s of this.sendungen.values()) {
      s.stopp = true;
      if (s.warte) s.warte(false);
      if (s.n.status === 'wartet') this.alsFehler(s.n, new McFehler('Verbindung getrennt'));
    }
    this.sendungen.clear();
    this.log('Verbindung getrennt' + (grund ? ': ' + grund : ''));
    this.setzeZustand('getrennt');
  }
  /** Das Gerät antwortet nicht: Verbindung abbauen lassen (der Transport meldet dann getrennt) */
  gibAuf(grund) {
    this.log('Anmeldung aufgegeben: ' + grund);
    const t = this.transport;
    if (t && typeof t.abbruch === 'function') { try { t.abbruch(); } catch (e) { this.getrennt(grund); } } else this.getrennt(grund);
  }

  /** Ablauf nach dem Verbinden: Geräteauskunft, eigene Identität, Uhr, Kanäle 0–7, Kontakte, wartende Nachrichten → bereit;
   *  danach die übrigen Kanalplätze im Hintergrund. */
  async anmelden(lauf) {
    const aktiv = () => lauf === this.lauf && !!this.transport;
    // Während der PIN-Abfrage verwirft das Gerät Befehle – deshalb die erste Anfrage geduldig wiederholen
    let info = null;
    for (let v = 1; !info; v++) {
      try { info = await this.befehl(baue.geraet(APP_STAND), { erwarte: [A.GERAET], name: 'Geräteauskunft' }); }
      catch (e) {
        if (!aktiv()) return;
        if (v >= this.anmeldeVersuche) { this.gibAuf('keine Antwort vom Funkgerät'); return; }
        this.log('Noch keine Antwort – neue Anfrage (' + v + ')', { grund: e.message });
        if (!e.frist) await pause(this.anmeldePause);
        if (!aktiv()) return;
      }
    }
    this.geraet = { firmware: [info.version, info.baudatum ? '(' + info.baudatum + ')' : ''].filter(Boolean).join(' ') || 'unbekannt', hw: info.modell || 'MeshCore-Gerät',
      stand: info.stand, kontaktPlaetze: info.kontaktPlaetze || 0, kanalPlaetze: info.kanalPlaetze || 0, weiterleiten: !!info.weiterleiten };
    this.log('Gerät', this.geraet);

    let selbst;
    try { selbst = await this.befehl(baue.appStart(this.appName), { erwarte: [A.SELBST], name: 'App-Start' }); }
    catch (e) { if (aktiv()) this.gibAuf('App-Start ohne Antwort: ' + e.message); return; }
    this.nimmSelbst(selbst);

    try { await this.befehl(baue.uhrStellen(Math.floor(jetzt() / 1000)), { erwarte: [A.OK], name: 'Uhr stellen' }); this.log('Uhr des Funkgeräts gestellt'); }
    catch (e) { if (!aktiv()) return; this.log('Uhr nicht gestellt (das Gerät stellt nur vorwärts): ' + e.message); }

    const plaetze = this.geraet.kanalPlaetze || 40; const erste = Math.min(8, plaetze);
    let weitere = true;
    try { weitere = await this.ladeKanaele(0, erste, aktiv); } catch (e) { if (!aktiv()) return; this.log('Kanäle nicht gelesen: ' + e.message); }
    try { await this.ladeKontakte(aktiv); } catch (e) { if (!aktiv()) return; this.log('Kontakte nicht gelesen: ' + e.message); }
    if (!aktiv()) return;
    await this.holeNachrichten();
    if (!aktiv()) return;
    this.log('Anmeldung vollständig', { kontakte: this.knoten.size, andere: this.andere.size, kanaele: this.kanaele.length });
    this.setzeZustand('bereit');
    this.melde('knoten'); this.melde('kanaele');
    this.merkeSichern();
    this.kanaeleFertig = (async () => {
      try {
        if (weitere && erste < plaetze) await this.ladeKanaele(erste, plaetze, aktiv);
        if (aktiv()) { this.melde('kanaele'); this.merkeSichern(); }
      } catch (e) { if (aktiv()) this.log('Weitere Kanäle nicht gelesen: ' + e.message); }
    })();
    this.herzschlag();
  }

  nimmSelbst(r) {
    const schluessel = hex(r.schluessel);
    if (this.ich && this.ich.schluessel && this.ich.schluessel !== schluessel) {
      // anderes Funkgerät als beim letzten Mal: dessen Kontakte und Kanäle gelten hier nicht
      this.log('Anderes Funkgerät als zuletzt – Kontakte und Kanäle werden neu gelesen');
      this.knoten.clear(); this.andere.clear(); this.kanaele = []; this.kontakteSeit = 0;
    }
    this.ich = { num: r.num, id: kennungAus(r.num), lang: r.name || kennungAus(r.num), kurz: '', schluessel };
    this.vonHand = (r.vonHand & 1) === 1; // Kontakte nimmt das Gerät nur auf Zuruf auf
    this.lora = { preset: null, freq: r.freq, bw: r.bw, sf: r.sf, cr: r.cr, leistung: r.leistung,
      profil: komma(r.freq / 1000, 3) + ' MHz · SF' + r.sf + ' · ' + komma(r.bw / 1000, 2) + ' kHz' };
    if (r.lat || r.lon) this.ich.pos = { lat: r.lat / 1e6, lon: r.lon / 1e6 };
    this.log('Eigene Identität', { id: this.ich.id, name: this.ich.lang, funk: this.lora.profil });
    if (this.zustand === 'bereit') this.melde('funk', this.funk);
  }

  async ladeKanaele(von, bis, aktiv) {
    for (let i = von; i < bis; i++) {
      if (!aktiv()) return false;
      let r;
      try { r = await this.befehl(baue.kanalLesen(i), { erwarte: [A.KANAL_INFO], name: 'Kanal ' + i }); }
      catch (e) { if (e.code === 2) { this.kanaele = this.kanaele.filter((k) => k.index < i); return false; } throw e; } // Platz gibt es nicht: Ende
      this.nimmKanal(r);
    }
    if (bis >= (this.geraet && this.geraet.kanalPlaetze ? this.geraet.kanalPlaetze : 40)) this.kanaele = this.kanaele.filter((k) => k.index < bis);
    return true;
  }
  nimmKanal(r) {
    const leer = !r.name && r.schluessel.every((x) => x === 0); // unbenutzter Platz
    const rest = this.kanaele.filter((x) => x.index !== r.platz);
    if (leer) { this.kanaele = rest; return null; }
    const oeffentlich = gleich(r.schluessel, OEFFENTLICH_SCHLUESSEL);
    const eintrag = { index: r.platz, name: r.name || (oeffentlich ? 'Öffentlich' : 'Kanal ' + r.platz), rolle: r.platz === 0 ? 'primaer' : 'sekundaer',
      standardSchluessel: oeffentlich, praezision: 0, roh: { name: r.name || '', psk: Array.from(r.schluessel) } };
    this.kanaele = rest.concat([eintrag]).sort((a, b) => a.index - b.index);
    if (this.zustand === 'bereit') this.melde('kanaele');
    return eintrag;
  }

  /** Kontakte abgleichen. Mit bekanntem Stand nur die seither geänderten; passt die Gesamtzahl danach nicht, alles neu. */
  async ladeKontakte(aktiv, voll = false) {
    const seit = voll ? 0 : this.kontakteSeit || 0;
    const imGeraet = () => [...this.knoten.values(), ...this.andere.values()].filter((k) => !k.nichtImGeraet);
    const vorher = new Set(imGeraet().map((k) => k.num));
    let anzahl = 0, gelesen = 0;
    const ende = await this.befehl(baue.kontakte(seit), { erwarte: [A.KONTAKTE_START, A.KONTAKT, A.KONTAKTE_ENDE], name: 'Kontakte',
      teil: (r) => {
        if (r.code === A.KONTAKTE_START) { anzahl = r.anzahl; return true; }
        if (r.code === A.KONTAKT) { gelesen++; vorher.delete(r.num); this.nimmKontakt(r); return true; }
        return false;
      } });
    if (ende.stand && ende.stand > this.kontakteSeit) this.kontakteSeit = ende.stand;
    if (!seit) {
      // Vollabgleich: was das Gerät nicht mehr nennt, ist dort gelöscht
      for (const num of vorher) { this.knoten.delete(num); this.andere.delete(num); }
      this.log('Kontakte gelesen', { anzahl, gelesen });
    } else if (imGeraet().length !== anzahl) {
      this.log('Kontaktzahl passt nicht – vollständiger Abgleich', { geraet: anzahl, app: imGeraet().length });
      if (aktiv()) await this.ladeKontakte(aktiv, true);
    } else this.log('Kontakte abgeglichen', { anzahl, geaendert: gelesen });
  }

  /** Kontakt-Datensatz übernehmen. imGeraet=false: nur gehört (Meldung 0x8A), das Gerät hat ihn nicht gespeichert. */
  nimmKontakt(r, { imGeraet = true } = {}) {
    const alt = this.knoten.get(r.num) || this.andere.get(r.num) || {};
    const hops = hopsAus(r.pfadLaenge);
    const k = { ...alt, num: r.num, id: kennungAus(r.num), lang: r.name || alt.lang || kennungAus(r.num), kurz: '', schluessel: hex(r.schluessel), kontaktArt: r.kontaktArt,
      favorit: (r.flags & 1) === 1, flags: r.flags, pfadLaenge: r.pfadLaenge, letztesAdvert: r.letztesAdvert, latE6: r.lat, lonE6: r.lon, nichtImGeraet: !imGeraet };
    k.hops = hops === null ? undefined : hops;
    const zeit = glaubhaft(r.geaendert) || glaubhaft(r.letztesAdvert);
    if (zeit && (!k.zuletzt || zeit > k.zuletzt)) k.zuletzt = zeit;
    if (r.lat || r.lon) k.pos = { lat: r.lat / 1e6, lon: r.lon / 1e6, zeit: k.zuletzt || 0 };
    if (alt.num !== undefined && alt.schluessel && alt.schluessel !== k.schluessel) this.log('Zwei Kontakte mit gleichem Schlüsselanfang', { id: k.id });
    const d = this.direktGehoert.get(r.num); if (d) { k.direkt = d; k.snr = d.snr; k.rssi = d.rssi; }
    if (r.kontaktArt === KONTAKT_ART.CHAT) { this.knoten.set(r.num, k); this.andere.delete(r.num); } else { this.andere.set(r.num, k); this.knoten.delete(r.num); }
    if (this.zustand === 'bereit') { this.melde('knoten', k); this.merkeSichern(); }
    return k;
  }
  kontakt(num) { return this.knoten.get(num) || this.andere.get(num) || null; }
  /** Einen Kontakt frisch vom Gerät holen (nach Advert oder neuem Weg) */
  async holeKontakt(schluessel) {
    const num = nummerAus(schluessel);
    if (this.kontaktHolt.has(num) || !this.transport) return;
    this.kontaktHolt.add(num);
    try { this.nimmKontakt(await this.befehl(baue.kontaktHolen(schluessel), { erwarte: [A.KONTAKT], name: 'Kontakt holen' })); }
    catch (e) { if (!e.getrennt) this.log('Kontakt nicht gelesen: ' + e.message, { id: kennungAus(num) }); }
    finally { this.kontaktHolt.delete(num); }
  }

  /** Wartende Nachrichten abholen, bis das Gerät „keine weiteren“ meldet. Läuft nie doppelt. */
  holeNachrichten() {
    if (!this.transport) return Promise.resolve();
    if (this.holt) { this.holtNochmal = true; return this.holt; }
    this.holt = (async () => {
      try {
        do {
          this.holtNochmal = false;
          for (let i = 0; i < 400; i++) {
            const r = await this.befehl(baue.naechsteNachricht(), { name: 'Nachricht abholen' });
            if (r.code === A.KEINE_WEITEREN) break;
            this.nimmNachricht(r);
          }
        } while (this.holtNochmal && this.transport);
      } catch (e) { if (!e.getrennt) this.log('Nachrichten abholen fehlgeschlagen: ' + e.message); }
      finally { this.holt = null; }
    })();
    return this.holt;
  }

  /** Regelmäßig vom Transport aufgerufen: Funkwerte lesen und – falls eine Meldung verloren ging – nach Nachrichten sehen. */
  herzschlag() {
    if (!this.transport || this.zustand !== 'bereit') return Promise.resolve();
    return (async () => {
      try {
        const r = await this.befehl(baue.funkwerte(), { erwarte: [A.STATISTIK], name: 'Funkwerte' });
        if (r.rauschen !== undefined) this.nimmFunkwerte(r);
      } catch (e) { if (!e.getrennt) this.log('Funkwerte nicht gelesen: ' + e.message); }
      await this.holeNachrichten();
    })();
  }
  /** Kanalauslastung: Anteil der Zeit, in der das Gerät gesendet oder empfangen hat, über die letzten bis zu 15 Minuten.
   *  Die Firmware zählt nur ganze Sekunden, deshalb erst ab einer Minute Abstand. */
  nimmFunkwerte(r) {
    const t = jetzt(); const luft = r.sendeSek + r.empfangSek;
    if (this.statistik.length && luft < this.statistik[this.statistik.length - 1].luft) this.statistik = []; // Gerät neu gestartet
    this.statistik.push({ zeit: t, luft });
    while (this.statistik.length > 1 && this.statistik[1].zeit <= t - 15 * 60e3) this.statistik.shift();
    const a = this.statistik[0]; let auslastung;
    if (t - a.zeit >= 60e3) auslastung = Math.min(100, ((luft - a.luft) * 1000 / (t - a.zeit)) * 100);
    this.funk = { rauschen: r.rauschen, rssi: r.rssi, snr: r.snr, auslastung, zeit: t };
    this.melde('funk', this.funk);
  }

  // ---- Empfang ---------------------------------------------------------------------------------------------------
  empfange(bytes) {
    let r;
    try { r = liesAntwort(bytes); }
    catch (e) { this.zaehler.fehler++; this.log('Rahmen nicht lesbar (' + (bytes ? bytes.length : 0) + ' Byte): ' + e.message); return; }
    this.zaehler.empfangen++;
    if (r.meldung) this.nimmMeldung(r); else this.nimmAntwort(r);
  }

  nimmMeldung(r) {
    switch (r.code) {
      case M.NACHRICHT_WARTET: this.holeNachrichten(); break;
      case M.ZUGESTELLT: this.nimmBestaetigung(r); break;
      case M.ADVERT: { // bekannter oder gerade selbsttätig angelegter Kontakt: Datensatz frisch holen
        const k = this.kontakt(r.num); if (k) { k.zuletzt = jetzt(); if (this.zustand === 'bereit') this.melde('knoten', k); }
        this.holeKontakt(r.schluessel);
        break;
      }
      case M.PFAD: this.holeKontakt(r.schluessel); break;
      case M.NEUER_ADVERT: { // gehört, aber nicht im Gerät gespeichert (Kontakte von Hand, Speicher voll oder zu weit weg)
        const k = this.nimmKontakt(r, { imGeraet: false }); k.zuletzt = jetzt();
        this.log('Neues Gerät gehört', { id: k.id, name: k.lang, art: r.kontaktArt });
        break;
      }
      case M.KONTAKT_GELOESCHT: this.knoten.delete(r.num); this.andere.delete(r.num); this.melde('knoten'); this.merkeSichern(); break;
      case M.KONTAKTE_VOLL: this.log('Kontaktspeicher des Funkgeräts ist voll'); this.melde('hinweis', 'Der Kontaktspeicher des Funkgeräts ist voll.'); break;
      case M.ROHPAKET: this.nimmRohpaket(r); break;
      default: break; // Meldungen zu Anmeldung, Telemetrie, Wegsuche usw. braucht der Chat nicht
    }
  }

  /** Jedes empfangene Funkpaket kommt als Meldung 0x88 mit SNR und RSSI. Ein Advert ohne Zwischenstation nennt seinen
   *  Absender im Klartext – nur daraus lässt sich sagen, wen das Gerät direkt hört. */
  nimmRohpaket(r) {
    this.zuletztGehoert = jetzt();
    const p = r.paket;
    if (!p || !p.absender || p.hops !== 0) return;
    const num = nummerAus(p.absender); if (this.ich && num === this.ich.num) return;
    const d = { zeit: this.zuletztGehoert, snr: r.snr, rssi: r.rssi };
    this.direktGehoert.set(num, d);
    const k = this.kontakt(num); if (k) { k.direkt = d; k.snr = r.snr; k.rssi = r.rssi; k.zuletzt = d.zeit; }
    if (this.zustand === 'bereit') this.melde('funk', this.funk);
  }

  nimmNachricht(r) {
    if (r.art !== 'direkt' && r.art !== 'kanal') { if (r.code !== A.KANAL_DATEN) this.log('Abgeholt, aber unbekannt', { code: r.code }); return; }
    if (r.textArt !== TEXT_ART.NORMAL) { this.log('Nachricht übersprungen (kein gewöhnlicher Text)', { art: r.textArt, von: r.num ? kennungAus(r.num) : undefined }); return; }
    const hops = hopsAus(r.pfadLaenge);
    let schluessel, n;
    if (r.art === 'direkt') {
      schluessel = this.direktSchluessel(r.num);
      n = { von: r.num, an: this.ich ? this.ich.num : 0, kanal: 0, text: r.text };
      const k = this.kontakt(r.num);
      // Abgeholte Nachrichten können alt sein (Zwischenspeicher des Geräts): für „zuletzt“ und „direkt gehört“ zählt die Zeit des Absenders
      const wann = glaubhaft(r.zeit) || jetzt();
      if (k) { if (!k.zuletzt || wann > k.zuletzt) k.zuletzt = wann; if (r.snr !== null) k.snr = r.snr; }
      if (hops === 0 && r.snr !== null) { const d = { zeit: wann, snr: r.snr, rssi: k ? k.rssi : undefined }; this.direktGehoert.set(r.num, d); if (k) k.direkt = d; }
    } else {
      // Im Kanal steht der Absender nur als Text vor der Nachricht („Name: …“) – jeder kann jeden Namen schreiben
      schluessel = 'k:' + r.platz;
      const t = r.text.indexOf(': ');
      n = { von: 0, an: 0, kanal: r.platz, vonName: t > 0 ? r.text.slice(0, t) : '', unbestaetigterAbsender: true, text: t > 0 ? r.text.slice(t + 2) : r.text };
    }
    const liste = this.chats.get(schluessel) || [];
    // Wiederholt der Absender (Bestätigung ging verloren), kommt dieselbe Nachricht noch einmal: gleiche Zeit, gleicher Text
    if (liste.some((x) => !x.meins && x.von === n.von && x.sendeZeit === r.zeit && x.text === n.text && (x.vonName || '') === (n.vonName || ''))) return;
    // Angezeigt wird die Zeit des Absenders, wenn sie glaubhaft ist; nie älter als „zuletzt gelesen“, sonst zählte die Nachricht nicht als ungelesen
    const zeit = Math.max(glaubhaft(r.zeit, 7 * 86400e3) || jetzt(), (this.gelesen[schluessel] || 0) + 1);
    Object.assign(n, { id: neueId(), zeit, sendeZeit: r.zeit, meins: false, antwortAuf: 0, reaktionen: [], snr: r.snr, hops });
    liste.push(n); this.chats.set(schluessel, liste);
    this.zaehler.text++;
    this.log('Nachricht empfangen', { chat: schluessel, von: r.art === 'direkt' ? kennungAus(r.num) : n.vonName, bytes: utf8Laenge(r.text), snr: r.snr, hops });
    this.melde('nachricht', { schluessel, n });
    this.melde('neu', { schluessel, n });
    this.merkeSichern();
  }

  /** Meldung 0x82: der Empfänger hat bestätigt. Auch die Bestätigung eines früheren Versuchs zählt. */
  nimmBestaetigung(r) {
    const e = this.erwartet.get(r.bestaetigung);
    if (!e) { // kann vor der Antwort „gesendet“ eintreffen – kurz merken
      this.frueh.set(r.bestaetigung, r.laufzeit); if (this.frueh.size > 16) this.frueh.delete(this.frueh.keys().next().value);
      return;
    }
    this.erwartet.delete(r.bestaetigung);
    const n = (this.chats.get(e.schluessel) || []).find((x) => x.meins && x.id === e.id);
    if (!n || n.status === 'zugestellt') return;
    n.status = 'zugestellt'; n.grund = ''; n.laufzeit = r.laufzeit; n.bestaetigtVon = n.an;
    this.log('Zustellung bestätigt', { id: n.id, ms: r.laufzeit });
    const s = this.sendungen.get(n.id); if (s && s.warte) s.warte(true);
    this.melde('status', { schluessel: e.schluessel, n }); this.merkeSichern();
  }

  // ---- Funklage, Kanäle --------------------------------------------------------------------------------------------
  /** Wie MeshKern.funkLage: direkt gehörte Geräte der letzten 15 Minuten, bestes Signal, Kanalauslastung. */
  funkLage(fenster = FUNK_FENSTER_MS) {
    const grenze = jetzt() - fenster;
    let direkt = 0, bester = null;
    for (const [num, d] of this.direktGehoert) {
      if (d.zeit < grenze) continue;
      direkt++;
      if (!bester || d.snr > bester.snr) bester = { ...d, num };
    }
    const auslastung = this.funk.zeit && this.funk.zeit > jetzt() - 30 * 60 * 1000 ? this.funk.auslastung : undefined;
    return { direkt, bester, zuletzt: this.zuletztGehoert || null, auslastung, stufe: signalStufe(bester ? bester.snr : null), profil: this.lora ? this.lora.profil : null };
  }

  /** Gibt es den öffentlichen Kanal („Public“, allgemein bekannter Schlüssel)? Ab Werk liegt er auf Platz 0. */
  hatOeffentlich() { return this.kanaele.some((k) => k.standardSchluessel); }
  hatKanal(name, psk) { return this.kanaele.some((k) => k.roh && k.roh.name === name && gleich(k.roh.psk, psk)); }

  /** Legt einen Kanal auf dem ersten freien Platz an. psk: 16 Byte. Erfolg erst, wenn das Gerät ihn auf Nachfrage zurückmeldet. */
  async kanalHinzufuegen({ name = '', psk } = {}) {
    if (!this.transport || this.zustand !== 'bereit' || !this.ich) throw new Error('Funkgerät nicht verbunden');
    if (!psk || psk.length !== 16) throw new Error('MeshCore-Kanäle brauchen einen Schlüssel mit 16 Byte');
    if (!name) throw new Error('Der Kanal braucht einen Namen');
    if (utf8Laenge(name) > NAME_BYTES - 1) throw new Error('Kanalname zu lang');
    await this.kanaeleFertig; // erst wenn alle Plätze gelesen sind, steht fest, welcher frei ist
    if (this.hatKanal(name, psk)) throw new Error('Der Kanal ist schon da');
    const plaetze = (this.geraet && this.geraet.kanalPlaetze) || 40;
    const belegt = new Set(this.kanaele.map((k) => k.index));
    let index = 0; while (belegt.has(index) && index < plaetze) index++;
    if (index >= plaetze) throw new Error('Alle ' + plaetze + ' Kanalplätze des Funkgeräts sind belegt');
    this.log('Kanal anlegen', { index, name });
    await this.befehl(baue.kanalSetzen(index, name, psk), { erwarte: [A.OK], name: 'Kanal setzen' });
    const r = await this.befehl(baue.kanalLesen(index), { erwarte: [A.KANAL_INFO], name: 'Kanal ' + index });
    const k = this.nimmKanal(r);
    if (!k || !gleich(k.roh.psk, psk)) throw new Error('Das Funkgerät hat den Kanal nicht übernommen');
    this.melde('kanaele'); this.merkeSichern();
    return index;
  }
  oeffentlichHinzufuegen() {
    if (this.hatOeffentlich()) return Promise.reject(new Error('Der öffentliche Kanal ist schon da'));
    return this.kanalHinzufuegen({ name: 'Public', psk: OEFFENTLICH_SCHLUESSEL });
  }

  /** Eigenes Advert senden, damit andere Geräte dieses als Kontakt kennenlernen. flut: durchs ganze Netz, sonst nur Nachbarn. */
  async sendeAdvert(flut = true) {
    if (!this.transport || this.zustand !== 'bereit') throw new Error('Funkgerät nicht verbunden');
    await this.befehl(baue.advert(flut), { erwarte: [A.OK], name: 'Advert' });
    this.log('Advert gesendet', { flut });
  }

  /** Funkwerte umstellen (Frequenz in kHz, Bandbreite in Hz). Das Weiterleiten bleibt, wie es war. Wirkt sofort, ohne Neustart. */
  async funkSetzen({ freq, bw, sf, cr }) {
    if (!this.transport || this.zustand !== 'bereit') throw new Error('Funkgerät nicht verbunden');
    await this.befehl(baue.funkSetzen({ freq, bw, sf, cr, weiterleiten: this.geraet ? this.geraet.weiterleiten : false }), { erwarte: [A.OK], name: 'Funkwerte setzen' });
    this.nimmSelbst(await this.befehl(baue.appStart(this.appName), { erwarte: [A.SELBST], name: 'App-Start' }));
  }
  profilWechseln() { throw new Error('Funkprofile gibt es bei MeshCore nicht'); }

  // ---- Senden ----------------------------------------------------------------------------------------------------
  praefixBytes() { return 0; }
  /** Höchste Textlänge in Byte für dieses Ziel. Im Kanal setzt die Firmware „Name: “ davor, das zählt mit (160 Byte gesamt). */
  textMax(ziel) {
    if (ziel && ziel.art === 'kanal') return Math.max(0, TEXT_MAX_BYTES - utf8Laenge((this.ich ? this.ich.lang : '') + ': '));
    return TEXT_MAX_BYTES;
  }
  /** Zeitstempel in Sekunden, streng steigend: Zeit und Text machen ein Paket eindeutig, gleiche Pakete verwirft das Netz */
  zeitStempel() { this.letzterStempel = Math.max(Math.floor(jetzt() / 1000), this.letzterStempel + 1); return this.letzterStempel; }

  /** ziel: { art: 'kanal', index } | { art: 'direkt', num } */
  sendeText(ziel, text, { antwortAuf = 0 } = {}) {
    const t = String(text || '').trim();
    if (!t) throw new Error('leer');
    if (antwortAuf) throw new Error('Antworten auf einzelne Nachrichten gibt es bei MeshCore nicht');
    const frei = this.textMax(ziel);
    if (utf8Laenge(t) > frei) throw new Error('zu lang (' + utf8Laenge(t) + ' von ' + frei + ' Byte)');
    const direkt = ziel.art === 'direkt';
    const schluessel = direkt ? this.direktSchluessel(ziel.num) : 'k:' + ziel.index;
    const n = { id: neueId(), von: this.ich ? this.ich.num : 0, an: direkt ? ziel.num : 0, kanal: direkt ? 0 : ziel.index, text: t, zeit: jetzt(), sendeZeit: this.zeitStempel(),
      meins: true, status: 'wartet', antwortAuf: 0, reaktionen: [] };
    const liste = this.chats.get(schluessel) || []; liste.push(n); this.chats.set(schluessel, liste);
    this.melde('nachricht', { schluessel, n });
    this.schicke(schluessel, n);
    this.merkeSichern();
    return n;
  }
  schicke(schluessel, n) { return schluessel.startsWith('d:') ? this.sendeDirekt(schluessel, n) : this.sendeKanal(schluessel, n); }

  /** Nachricht erneut senden: neue Zeit, die Versuche zählen von vorn */
  wiederhole(schluessel, id) {
    const n = (this.chats.get(schluessel) || []).find((x) => x.meins && x.id === id); if (!n) return;
    this.stoppe(id);
    n.status = 'wartet'; n.grund = ''; n.zeit = jetzt(); n.sendeZeit = this.zeitStempel();
    this.melde('status', { schluessel, n });
    this.schicke(schluessel, n);
  }
  verwirf(schluessel, id) {
    this.stoppe(id);
    const liste = this.chats.get(schluessel) || [];
    this.chats.set(schluessel, liste.filter((x) => !(x.meins && x.id === id)));
    this.melde('nachricht', { schluessel }); this.merkeSichern();
  }
  stoppe(id) { const s = this.sendungen.get(id); if (s) { s.stopp = true; if (s.warte) s.warte(false); this.sendungen.delete(id); } }

  /** Kanalnachricht: das Gerät antwortet mit OK, mehr gibt es nicht – höchstens ein Haken. */
  async sendeKanal(schluessel, n) {
    const s = { n, stopp: false, warte: null }; this.sendungen.set(n.id, s);
    try {
      await this.befehl(baue.kanalText({ platz: n.kanal, zeit: n.sendeZeit, text: n.text }), { erwarte: [A.OK], name: 'Kanalnachricht' });
      if (s.stopp) return;
      n.status = 'gesendet';
      this.log('Kanalnachricht gesendet', { id: n.id, kanal: n.kanal, bytes: utf8Laenge(n.text) });
      this.melde('status', { schluessel, n }); this.merkeSichern();
    } catch (e) {
      if (!s.stopp) this.alsFehler(n, e.code === 2 ? new McFehler('Den Kanal gibt es auf dem Funkgerät nicht') : e);
    } finally { if (this.sendungen.get(n.id) === s) this.sendungen.delete(n.id); }
  }

  /** Direktnachricht mit Zustellhaken. Das Gerät nennt nach dem Senden einen Bestätigungscode und eine Frist; kommt die
   *  Meldung 0x82 nicht rechtzeitig, sendet die App erneut (gleiche Zeit, nächste Versuchsnummer). Vor dem dritten Versuch
   *  wird der gelernte Weg verworfen, das Gerät sendet dann als Flut. */
  async sendeDirekt(schluessel, n) {
    const s = { n, stopp: false, warte: null }; this.sendungen.set(n.id, s);
    try {
      const k = this.kontakt(n.an);
      if (!k || !k.schluessel) throw new McFehler('Empfänger ist kein Kontakt des Funkgeräts');
      const key = ausHex(k.schluessel);
      if (k.nichtImGeraet) { // nur gehört oder im Gerät gelöscht: erst als Kontakt anlegen
        await this.befehl(baue.kontaktSetzen({ schluessel: key, kontaktArt: k.kontaktArt, flags: k.flags || 0, name: k.lang, letztesAdvert: k.letztesAdvert || 0, lat: k.latE6 || 0, lon: k.lonE6 || 0 }), { erwarte: [A.OK], name: 'Kontakt anlegen' });
        k.nichtImGeraet = false; this.log('Kontakt im Funkgerät angelegt', { id: k.id });
      }
      let flut = k.pfadLaenge === PFAD_UNBEKANNT, uebergeben = false, letzter = null;
      for (let v = 0; v < this.versuche; v++) {
        if (s.stopp) return;
        if (v > 0 && v === this.flutAb && !flut) {
          try { await this.befehl(baue.pfadZurueck(key), { erwarte: [A.OK], name: 'Weg verwerfen' }); this.log('Weg verworfen, weiter als Flut', { id: n.id }); }
          catch (e) { if (e.getrennt) throw e; this.log('Weg nicht verworfen: ' + e.message); }
          if (s.stopp) return;
        }
        n.versuch = v;
        let r;
        try { r = await this.befehl(baue.direktText({ versuch: v, zeit: n.sendeZeit, praefix: key.subarray(0, 6), text: n.text }), { erwarte: [A.GESENDET], name: 'Direktnachricht' }); }
        catch (e) {
          if (s.stopp) return;
          if (e.getrennt) throw e;
          if (e.code === 2) { k.nichtImGeraet = true; throw new McFehler('Empfänger ist nicht mehr als Kontakt im Funkgerät. Wiederholen legt ihn neu an.'); }
          letzter = e; this.log('Direktnachricht nicht übergeben (Versuch ' + (v + 1) + '): ' + e.message, { id: n.id });
          await pause(this.wiederholPause);
          continue;
        }
        if (s.stopp) return;
        uebergeben = true; flut = r.flut;
        this.log('Direktnachricht gesendet', { id: n.id, versuch: v + 1, flut, fristMs: r.frist });
        if (n.status !== 'zugestellt') { n.status = 'gesendet'; n.flut = flut; this.melde('status', { schluessel, n }); this.merkeSichern(); }
        if (r.bestaetigung === '00000000') return; // das Gerät erwartet keine Bestätigung
        this.erwartet.set(r.bestaetigung, { id: n.id, schluessel });
        if (this.erwartet.size > 64) this.erwartet.delete(this.erwartet.keys().next().value);
        if (this.frueh.has(r.bestaetigung)) { const ms = this.frueh.get(r.bestaetigung); this.frueh.delete(r.bestaetigung); this.nimmBestaetigung({ bestaetigung: r.bestaetigung, laufzeit: ms }); return; }
        const da = await new Promise((ok) => {
          const timer = setTimeout(() => { s.warte = null; ok(false); }, Math.max(this.mindestFrist, r.frist * this.fristFaktor));
          s.warte = (w) => { clearTimeout(timer); s.warte = null; ok(w); };
        });
        if (da || s.stopp || n.status === 'zugestellt') return;
        this.log('Keine Bestätigung in der Frist', { id: n.id, versuch: v + 1 });
      }
      throw uebergeben ? new McFehler('keine Bestätigung nach ' + this.versuche + ' Versuchen') : (letzter || new McFehler('nicht gesendet'));
    } catch (e) {
      if (!s.stopp && n.status !== 'zugestellt') this.alsFehler(n, e);
    } finally { if (this.sendungen.get(n.id) === s) this.sendungen.delete(n.id); }
  }
  alsFehler(n, e) {
    n.status = 'fehler'; n.grund = e && e.message ? e.message : 'nicht verbunden';
    this.log('Senden fehlgeschlagen', { id: n.id, grund: n.grund });
    this.melde('status', { n }); this.merkeSichern();
  }

  reagiere() { throw new Error('Reaktionen gibt es bei MeshCore nicht'); }

  // ---- Abfragen für die Oberfläche --------------------------------------------------------------------------------
  kennung(num) { return kennungAus(num); }
  direktSchluessel(num) { return 'd:' + num; }
  name(num) {
    if (this.ich && num === this.ich.num) return 'Ich';
    const k = this.kontakt(num);
    return (k && k.lang) || kennungAus(num);
  }
  /** Name des Absenders einer Nachricht. Im Kanal stammt er aus dem Nachrichtentext und ist nicht überprüfbar. */
  absender(n) { return n.unbestaetigterAbsender ? n.vonName || 'Unbekannt' : this.name(n.von); }
  /** An wen ginge „Direkt an …“? Im Kanal nur, wenn genau ein Kontakt so heißt wie der genannte Absender. */
  direktZiel(n) {
    if (!n.unbestaetigterAbsender) return n.von || null;
    if (!n.vonName) return null;
    const treffer = [...this.knoten.values()].filter((k) => k.lang === n.vonName);
    return treffer.length === 1 ? treffer[0].num : null;
  }
  /** Zustand einer eigenen Nachricht in Worten (für die Nachrichten-Info) */
  statusText(n) {
    const direkt = !!n.an;
    return { wartet: 'wird gesendet', gesendet: direkt ? 'vom Funkgerät gesendet' + (n.flut ? ' (als Flut)' : '') + ', noch nicht bestätigt' : 'gesendet (im Kanal gibt es keine Zustellbestätigung)',
      zugestellt: 'vom Empfänger bestätigt' + (n.laufzeit ? ' nach ' + komma(n.laufzeit / 1000, 1) + ' s' : ''), fehler: 'nicht zugestellt' }[n.status] || n.status;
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
      const s = 'k:' + k.index; const liste = this.chats.get(s) || [];
      aus.push({ schluessel: s, art: 'kanal', index: k.index, titel: k.name, letzte: liste[liste.length - 1] || null, ungelesen: this.ungelesen(s), oeffentlich: k.standardSchluessel });
    }
    for (const [s, liste] of this.chats) {
      if (!s.startsWith('d:') || !liste.length) continue;
      const num = Number(s.slice(2));
      aus.push({ schluessel: s, art: 'direkt', num, titel: this.name(num), letzte: liste[liste.length - 1], ungelesen: this.ungelesen(s) });
    }
    return aus.sort((a, b) => ((b.letzte ? b.letzte.zeit : 0) - (a.letzte ? a.letzte.zeit : 0)) || (a.art === 'kanal' && b.art === 'kanal' ? a.index - b.index : 0));
  }
  /** Knotenliste: nur Kontakte der Art „Chat“ – Repeater, Räume und Sensoren kann man hier nicht anschreiben */
  knotenListe() { return [...this.knoten.values()].sort((a, b) => (b.zuletzt || 0) - (a.zuletzt || 0)); }
}
