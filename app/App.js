// Meshpresso – Chat über Meshtastic. Drei Reiter: Chats, Knoten, Funkgerät. Ein Chat öffnet sich darüber.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, FlatList, ScrollView, StyleSheet, ActivityIndicator, AppState, Share, Switch, KeyboardAvoidingView, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Chat, { listenZeit, StatusZeichen, uhr } from './src/Chat';
import { useStile, useThema, avatarFarbe, initiale } from './src/thema';
import { kern, geladen, useKern } from './src/kernInstanz';
import { chatSchluessel, knotenId } from './src/mesh/kern';
import { warteAufBluetooth, sucheGeraete } from './src/mesh/ble';
import { automatisch, verbindeFunkgeraet, verbindeUeberBruecke, trenne, aktuelleArt, ladeBruecke, sichereBruecke, brueckeEingerichtet, meldeBenachrichtigungen, protokollAnBruecke, chatAusBenachrichtigung } from './src/verbindung';
import appJson from './app.json';

const VERSION = appJson.expo.version + ' (' + appJson.expo.ios.buildNumber + ')';

export default function App() {
  return (<SafeAreaProvider><Haupt /></SafeAreaProvider>);
}

function Haupt() {
  const T = useThema(); const s = useStile(stilBauer); const insets = useSafeAreaInsets();
  useKern(['zustand', 'nachricht', 'gelesen', 'kanaele']);
  const [reiter, setReiter] = useState('chats');
  const [offen, setOffen] = useState(null); // Chat-Eintrag
  const [bereit, setBereit] = useState(false);

  // Gespeicherten Stand laden, dann verbinden: Funkgerät per Bluetooth, sonst Brücke
  useEffect(() => {
    let lebt = true;
    (async () => {
      await geladen; if (!lebt) return; setBereit(true);
      const id = await AsyncStorage.getItem('maschenpost-geraet');
      if (!id && !brueckeEingerichtet(await ladeBruecke())) { setReiter('geraet'); return; }
      automatisch('Start').catch((e) => kern.log('Automatisch verbinden fehlgeschlagen: ' + e.message));
    })();
    return () => { lebt = false; };
  }, []);
  // Zurück im Vordergrund und getrennt: neu verbinden
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active' && !aktuelleArt() && kern.zustand === 'getrennt') automatisch('Vordergrund').catch(() => {});
    });
    return () => sub.remove();
  }, []);
  // Benachrichtigung angetippt: den Chat öffnen
  useEffect(() => {
    const oeffneSchluessel = async (schl) => {
      if (!schl) return; await geladen;
      const c = kern.chatListe().find((x) => x.schluessel === schl);
      if (c) setOffen(c); else if (schl.startsWith('d:')) oeffneDirekt(Number(schl.slice(2)) >>> 0);
    };
    Notifications.getLastNotificationResponseAsync().then((a) => oeffneSchluessel(chatAusBenachrichtigung(a))).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener((a) => oeffneSchluessel(chatAusBenachrichtigung(a)));
    return () => sub.remove();
  }, []);

  const oeffneDirekt = (num) => {
    const s2 = chatSchluessel('direkt', num);
    setOffen({ schluessel: s2, art: 'direkt', num, titel: kern.name(num) });
  };

  if (offen) return (<><StatusBar style={T.dunkel ? 'light' : 'dark'} /><Chat chat={offen} zurueck={() => setOffen(null)} oeffneKnoten={(num, direkt) => { if (direkt) oeffneDirekt(num); else { setOffen(null); setReiter('knoten'); } }} /></>);
  const ungelesen = kern.chatListe().reduce((a, c) => a + c.ungelesen, 0);
  return (
    <View style={[s.wurzel, { paddingTop: insets.top }]}>
      <StatusBar style={T.dunkel ? 'light' : 'dark'} />
      <VerbindungsLeiste onTipp={() => setReiter('geraet')} />
      <View style={{ flex: 1 }}>
        {!bereit ? <ActivityIndicator style={{ marginTop: 40 }} /> : reiter === 'chats' ? <ChatListe oeffne={setOffen} /> : reiter === 'knoten' ? <KnotenListe oeffne={oeffneDirekt} /> : <Geraet />}
      </View>
      <View style={[s.tabLeiste, { paddingBottom: Math.max(6, insets.bottom) }]}>
        <Tab name="chatbubbles" text="Chats" aktiv={reiter === 'chats'} zahl={ungelesen} onPress={() => setReiter('chats')} />
        <Tab name="people" text="Knoten" aktiv={reiter === 'knoten'} onPress={() => setReiter('knoten')} />
        <Tab name="radio" text="Funkgerät" aktiv={reiter === 'geraet'} onPress={() => setReiter('geraet')} />
      </View>
    </View>
  );
}

function Tab({ name, text, aktiv, zahl, onPress }) {
  const T = useThema(); const s = useStile(stilBauer);
  return (
    <TouchableOpacity style={s.tab} onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: aktiv }} testID={'tab-' + text}>
      <View><Ionicons name={aktiv ? name : name + '-outline'} size={24} color={aktiv ? T.akzent : T.sub} />
        {zahl ? <View style={s.tabZahl}><Text style={s.tabZahlText}>{zahl > 99 ? '99+' : zahl}</Text></View> : null}</View>
      <Text style={[s.tabText, aktiv && { color: T.akzent, fontWeight: '600' }]}>{text}</Text>
    </TouchableOpacity>
  );
}

function VerbindungsLeiste({ onTipp }) {
  const T = useThema(); const s = useStile(stilBauer);
  useKern(['zustand']);
  if (kern.zustand === 'bereit' && aktuelleArt() === 'bruecke') return (
    <TouchableOpacity onPress={onTipp} style={s.leiste} accessibilityRole="button">
      <Ionicons name="globe-outline" size={15} color={T.sub} style={{ marginRight: 6 }} />
      <Text style={s.leisteText}>Über die Brücke{kern.ich ? ' (' + (kern.ich.lang || kern.ich.id) + ')' : ''}</Text>
    </TouchableOpacity>);
  if (kern.zustand === 'bereit') return null;
  const text = { getrennt: 'Nicht verbunden – antippen', verbinde: 'Verbinde …', lade: 'Lade Knoten und Kanäle …' }[kern.zustand] || kern.zustand;
  return (
    <TouchableOpacity onPress={onTipp} style={[s.leiste, kern.zustand === 'getrennt' && { backgroundColor: T.warnBg }]} accessibilityRole="button">
      {kern.zustand !== 'getrennt' ? <ActivityIndicator size="small" color={T.akzent} style={{ marginRight: 8 }} /> : <Ionicons name="bluetooth" size={16} color={T.gelb} style={{ marginRight: 6 }} />}
      <Text style={[s.leisteText, kern.zustand === 'getrennt' && { color: T.gelb }]}>{text}</Text>
    </TouchableOpacity>
  );
}

function Avatar({ name, kanal, oeffentlich }) {
  const s = useStile(stilBauer);
  if (kanal) return <View style={[s.avatar, { backgroundColor: oeffentlich ? '#6C7A8A' : '#128C7E' }]}><Ionicons name={oeffentlich ? 'megaphone' : 'lock-closed'} size={22} color="#fff" /></View>;
  return <View style={[s.avatar, { backgroundColor: avatarFarbe(name) }]}><Text style={s.avatarText}>{initiale(name)}</Text></View>;
}

function ChatListe({ oeffne }) {
  const s = useStile(stilBauer);
  useKern(['nachricht', 'status', 'gelesen', 'kanaele', 'knoten']);
  const liste = kern.chatListe();
  return (
    <FlatList data={liste} keyExtractor={(c) => c.schluessel}
      ListHeaderComponent={<View style={s.kopf}><Text style={s.h1}>Meshpresso</Text></View>}
      ListEmptyComponent={<Text style={s.leer}>Noch keine Kanäle. Verbinde dein Funkgerät im Reiter „Funkgerät“.</Text>}
      renderItem={({ item: c }) => (
        <TouchableOpacity style={s.zeile} onPress={() => oeffne(c)} testID={'chat-' + c.schluessel}>
          <Avatar name={c.titel} kanal={c.art === 'kanal'} oeffentlich={c.oeffentlich} />
          <View style={{ flex: 1 }}>
            <View style={s.zeileOben}><Text style={s.zeileName} numberOfLines={1}>{c.titel}</Text>{c.letzte ? <Text style={[s.zeileZeit, c.ungelesen && s.zeitNeu]}>{listenZeit(c.letzte.zeit)}</Text> : null}</View>
            <View style={s.zeileOben}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                {c.letzte && c.letzte.meins ? <StatusZeichen n={c.letzte} /> : null}
                <Text style={[s.zeileSub, { flex: 1, marginLeft: c.letzte && c.letzte.meins ? 4 : 0 }]} numberOfLines={1}>
                  {c.letzte ? (c.art === 'kanal' && !c.letzte.meins ? kern.name(c.letzte.von) + ': ' : '') + c.letzte.text : c.art === 'kanal' ? (c.oeffentlich ? 'Öffentlicher Kanal' : 'Privater Kanal') : ''}</Text>
              </View>
              {c.ungelesen ? <View style={s.blase}><Text style={s.blaseText}>{c.ungelesen}</Text></View> : null}
            </View>
          </View>
        </TouchableOpacity>
      )} />
  );
}

function KnotenListe({ oeffne }) {
  const T = useThema(); const s = useStile(stilBauer);
  useKern(['knoten', 'zustand']);
  const [q, setQ] = useState('');
  const alle = kern.knotenListe();
  const liste = useMemo(() => { const f = q.trim().toLowerCase(); return f ? alle.filter((k) => [k.lang, k.kurz, k.id].some((x) => String(x || '').toLowerCase().includes(f))) : alle; }, [alle, q]);
  const direkt = alle.filter((k) => k.hops === 0).length;
  return (
    <FlatList data={liste} keyExtractor={(k) => String(k.num)} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<View style={s.kopf}><Text style={s.h1}>Knoten</Text><Text style={s.sub}>{alle.length} bekannt · {direkt} direkt erreichbar</Text>
        <TextInput style={s.suche} value={q} onChangeText={setQ} placeholder="Suchen" placeholderTextColor={T.grau} autoCorrect={false} clearButtonMode="while-editing" /></View>}
      renderItem={({ item: k }) => (
        <TouchableOpacity style={s.zeile} onPress={() => !k.nichtAnschreibbar && oeffne(k.num)} disabled={k.nichtAnschreibbar}>
          <Avatar name={k.lang || k.id} />
          <View style={{ flex: 1 }}>
            <View style={s.zeileOben}><Text style={s.zeileName} numberOfLines={1}>{k.lang || k.id}</Text>{k.zuletzt ? <Text style={s.zeileZeit}>{listenZeit(k.zuletzt)}</Text> : null}</View>
            <Text style={s.zeileSub} numberOfLines={1}>{[k.kurz, k.hops === 0 ? 'direkt' : k.hops !== undefined ? k.hops + (k.hops === 1 ? ' Hop' : ' Hops') : null, k.snr ? 'Signal ' + k.snr + ' dB' : null, k.akku ? 'Akku ' + Math.min(100, k.akku) + ' %' : null, k.hw ? k.hw.replace(/_/g, ' ') : null, k.nichtAnschreibbar ? 'nimmt keine Nachrichten an' : null].filter(Boolean).join(' · ')}</Text>
          </View>
        </TouchableOpacity>
      )} />
  );
}

function Geraet() {
  const T = useThema(); const s = useStile(stilBauer);
  useKern(['zustand', 'log', 'kanaele']);
  const [suche, setSuche] = useState(false);
  const [treffer, setTreffer] = useState([]);
  const [gesehen, setGesehen] = useState(0);
  const [fehler, setFehler] = useState('');
  const stopp = useRef(null);
  const starte = async () => {
    setFehler(''); setTreffer([]); setGesehen(0);
    if (!(await warteAufBluetooth((t) => kern.log(t)))) { setFehler('Bluetooth ist aus oder für Meshpresso nicht erlaubt (Einstellungen → Meshpresso).'); return; }
    setSuche(true);
    stopp.current = sucheGeraete((t) => setTreffer((l) => l.concat([t])), (t) => kern.log(t), setGesehen);
    setTimeout(() => { if (stopp.current) { stopp.current(); stopp.current = null; setSuche(false); } }, 15000);
  };
  useEffect(() => () => stopp.current && stopp.current(), []);
  const waehle = async (t) => {
    if (stopp.current) { stopp.current(); stopp.current = null; } setSuche(false);
    try { await verbindeFunkgeraet(t.id); } catch (e) { setFehler('Verbinden fehlgeschlagen: ' + e.message); }
  };
  const [meldung, setMeldung] = useState('');
  const sendeLog = async () => {
    setMeldung('');
    try { const r = await protokollAnBruecke(logText(), VERSION); setMeldung('Protokoll an die Brücke geschickt (' + r.datei + ').'); }
    catch (e) { setMeldung('Protokoll nicht geschickt: ' + e.message); }
  };
  const logText = () => kern.logZeilen.map((z) => uhr(z.zeit) + ' ' + z.text + (z.daten ? ' ' + JSON.stringify(z.daten) : '')).join('\n');
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
      <View style={s.kopf}><Text style={s.h1}>Funkgerät</Text>
        <Text style={s.sub}>{kern.zustand === 'bereit' ? (aktuelleArt() === 'bruecke' ? 'Über die Brücke' : 'Per Bluetooth') + (kern.ich ? ' mit ' + (kern.ich.lang || kern.ich.id) : '') : kern.zustand === 'getrennt' ? 'Nicht verbunden' : 'Verbinde …'}</Text></View>
      {kern.zustand === 'bereit' ? (
        <View style={s.karte}>
          <Text style={s.karteText}>{kern.ich ? kern.ich.lang + ' (' + kern.ich.id + ')' : ''}</Text>
          {kern.geraet ? <Text style={s.karteSub}>{kern.geraet.hw.replace(/_/g, ' ')} · Firmware {kern.geraet.firmware}</Text> : null}
          <Text style={s.karteSub}>{kern.knoten.size} Knoten · Kanäle: {kern.kanaele.map((k) => k.name).join(', ')}</Text>
          <TouchableOpacity style={[s.knopf, { backgroundColor: T.karte, borderWidth: 1, borderColor: T.rand }]} onPress={() => trenne()}><Text style={[s.knopfText, { color: T.text }]}>Trennen</Text></TouchableOpacity>
        </View>) : null}
      <View style={{ paddingHorizontal: 16 }}>
        <TouchableOpacity style={s.knopf} onPress={starte} disabled={suche} testID="suchen">
          {suche ? <ActivityIndicator color="#fff" /> : <Text style={s.knopfText}>Funkgerät suchen</Text>}</TouchableOpacity>
        {suche || gesehen ? <Text style={s.hinweis}>{gesehen} Bluetooth-Geräte gesehen, {treffer.length} davon Meshtastic</Text> : null}
        {fehler ? <Text style={[s.hinweis, { color: T.rot }]}>{fehler}</Text> : null}
        {treffer.map((t) => (
          <TouchableOpacity key={t.id} style={s.treffer} onPress={() => waehle(t)} testID="treffer">
            <Ionicons name="radio" size={22} color={T.akzent} style={{ marginRight: 12 }} />
            <View style={{ flex: 1 }}><Text style={s.zeileName}>{t.name}</Text><Text style={s.zeileSub}>{t.rssi} dBm</Text></View>
            <Ionicons name="chevron-forward" size={20} color={T.sub} /></TouchableOpacity>))}
        <Text style={s.hinweis}>Beim ersten Verbinden fragt das Telefon nach einer PIN. Sie steht auf dem Display des Funkgeräts.</Text>
      </View>
      <BrueckeKarte />
      <View style={[s.kopf, { marginTop: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
        <Text style={[s.h1, { fontSize: 18 }]}>Protokoll</Text>
        <View style={{ flexDirection: 'row' }}>
          <TouchableOpacity onPress={sendeLog} hitSlop={10} style={{ marginRight: 18 }} accessibilityLabel="Protokoll an die Brücke"><Ionicons name="cloud-upload-outline" size={22} color={T.akzent} /></TouchableOpacity>
          <TouchableOpacity onPress={() => Share.share({ message: logText() }).catch(() => {})} hitSlop={10} accessibilityLabel="Protokoll teilen"><Ionicons name="share-outline" size={22} color={T.akzent} /></TouchableOpacity>
        </View>
      </View>
      {meldung ? <Text style={[s.hinweis, { paddingHorizontal: 16, marginTop: 0, marginBottom: 8 }]}>{meldung}</Text> : null}
      <Text style={[s.hinweis, { paddingHorizontal: 16, marginTop: 0, marginBottom: 6 }]}>Meshpresso {VERSION}</Text>
      <Text style={s.log} selectable>{kern.logZeilen.slice(-80).reverse().map((z) => uhr(z.zeit) + '  ' + z.text + (z.daten ? ' ' + JSON.stringify(z.daten) : '')).join('\n')}</Text>
    </ScrollView>
  );
}

function BrueckeKarte() {
  const T = useThema(); const s = useStile(stilBauer);
  useKern(['zustand']);
  const [b, setB] = useState(null);
  const [laedt, setLaedt] = useState(false);
  const [text, setText] = useState('');
  useEffect(() => { ladeBruecke().then(setB); }, []);
  if (!b) return null;
  const aendere = (feld, wert) => { const neu = { ...b, [feld]: wert }; setB(neu); sichereBruecke(neu); return neu; };
  const verbinde = async () => {
    setText(''); setLaedt(true);
    try { await sichereBruecke(b); await verbindeUeberBruecke(b); setText('Mit der Brücke verbunden.'); }
    catch (e) { setText('Brücke: ' + e.message); } finally { setLaedt(false); }
  };
  const pushAendern = async (feld, wert) => {
    const neu = aendere(feld, wert); setText('');
    if (!brueckeEingerichtet(neu)) return;
    try { const r = await meldeBenachrichtigungen(neu); if (r && r.erlaubt === false) setText('Benachrichtigungen sind in den iOS-Einstellungen für Meshpresso aus.'); else if (r) setText(neu.push ? 'Benachrichtigungen an (' + r.geraete + ' Gerät' + (r.geraete === 1 ? '' : 'e') + ' angemeldet).' : 'Benachrichtigungen aus.'); }
    catch (e) { setText('Benachrichtigungen: ' + e.message); }
  };
  const ueberBruecke = kern.zustand === 'bereit' && aktuelleArt() === 'bruecke';
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.kopf, { marginTop: 12 }]}><Text style={[s.h1, { fontSize: 18 }]}>Brücke</Text>
        <Text style={s.sub}>Ohne eigenes Funkgerät in Reichweite chattest du übers Internet über das Funkgerät zu Hause. Die Brücke meldet neue Nachrichten auch, wenn die App zu ist.</Text></View>
      <View style={s.karte}>
        <Text style={s.feldName}>Adresse</Text>
        <TextInput style={s.feld} value={b.adresse} onChangeText={(v) => aendere('adresse', v)} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://…" placeholderTextColor={T.grau} />
        <Text style={s.feldName}>Passwort</Text>
        <TextInput style={s.feld} value={b.passwort} onChangeText={(v) => aendere('passwort', v)} autoCapitalize="none" autoCorrect={false} secureTextEntry placeholder="Passwort der Brücke" placeholderTextColor={T.grau} />
        <Text style={s.feldName}>Dein Name vor jeder Nachricht</Text>
        <TextInput style={s.feld} value={b.name} onChangeText={(v) => aendere('name', v.slice(0, 20))} autoCorrect={false} placeholder="z. B. Max" placeholderTextColor={T.grau} />
        <Text style={s.karteSub}>Über die Brücke senden alle mit demselben Funkgerät. Damit man weiß, wer schreibt, steht dein Name vorne („Max: Hallo“).</Text>
        <View style={s.schalter}><Text style={s.schalterText}>Benachrichtigungen</Text><Switch value={!!b.push} onValueChange={(v) => pushAendern('push', v)} /></View>
        <View style={s.schalter}><Text style={s.schalterText}>Auch den öffentlichen Kanal melden</Text><Switch value={!!b.oeffentlichMelden} disabled={!b.push} onValueChange={(v) => pushAendern('oeffentlichMelden', v)} /></View>
        {ueberBruecke
          ? <TouchableOpacity style={[s.knopf, { backgroundColor: T.karte, borderWidth: 1, borderColor: T.rand }]} onPress={() => trenne()}><Text style={[s.knopfText, { color: T.text }]}>Brücke trennen</Text></TouchableOpacity>
          : <TouchableOpacity style={s.knopf} onPress={verbinde} disabled={laedt || !brueckeEingerichtet(b)} testID="bruecke">
              {laedt ? <ActivityIndicator color="#fff" /> : <Text style={s.knopfText}>Über die Brücke verbinden</Text>}</TouchableOpacity>}
        {text ? <Text style={s.hinweis}>{text}</Text> : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const stilBauer = (T) => ({
  feldName: { color: T.sub, fontSize: 12, marginTop: 10, marginBottom: 4 },
  feld: { backgroundColor: T.bg, color: T.text, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: T.rand, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15 },
  schalter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 }, schalterText: { color: T.text, fontSize: 15, flex: 1, marginRight: 10 },
  wurzel: { flex: 1, backgroundColor: T.bg },
  kopf: { padding: 16, paddingBottom: 8, backgroundColor: T.bg }, h1: { color: T.text, fontSize: 28, fontWeight: '700' }, sub: { color: T.sub, fontSize: 13, marginTop: 2 },
  suche: { backgroundColor: T.karte, color: T.text, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, marginTop: 10 },
  zeile: { flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: T.rand },
  zeileOben: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  avatar: { width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', marginRight: 14 }, avatarText: { color: '#fff', fontSize: 19, fontWeight: '600' },
  zeileName: { color: T.text, fontSize: 17, flex: 1, marginRight: 8 }, zeileSub: { color: T.sub, fontSize: 14, marginTop: 2 }, zeileZeit: { color: T.sub, fontSize: 12 }, zeitNeu: { color: T.akzentHell, fontWeight: '600' },
  blase: { minWidth: 22, height: 22, borderRadius: 11, backgroundColor: T.akzentHell, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, marginLeft: 8, marginTop: 2 }, blaseText: { color: T.aufAkzent, fontSize: 12, fontWeight: '700' },
  leer: { color: T.sub, textAlign: 'center', marginTop: 40, paddingHorizontal: 30, lineHeight: 21 },
  tabLeiste: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: T.rand, backgroundColor: T.kopf, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center' }, tabText: { color: T.sub, fontSize: 11, marginTop: 2 },
  tabZahl: { position: 'absolute', right: -12, top: -4, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: T.akzentHell, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }, tabZahlText: { color: T.aufAkzent, fontSize: 11, fontWeight: '700' },
  leiste: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 7, backgroundColor: T.karte }, leisteText: { color: T.sub, fontSize: 13 },
  karte: { marginHorizontal: 16, padding: 14, borderRadius: 12, backgroundColor: T.karte }, karteText: { color: T.text, fontSize: 16, fontWeight: '600' }, karteSub: { color: T.sub, fontSize: 13, marginTop: 4 },
  knopf: { backgroundColor: T.akzent, borderRadius: 10, minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, marginTop: 14 }, knopfText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  hinweis: { color: T.sub, fontSize: 13, marginTop: 10, lineHeight: 18 },
  treffer: { flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 12, backgroundColor: T.karte, marginTop: 10 },
  log: { color: T.sub, fontSize: 11, fontFamily: 'Menlo', paddingHorizontal: 16, lineHeight: 15 },
});
