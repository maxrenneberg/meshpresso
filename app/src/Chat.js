// Ein Chat (Kanal oder Direktnachricht): Blasen, Haken, Antworten per Wischen,
// Reaktionen, Emoji-Katalog. Unter der Haube Meshtastic (höchstens 200 Byte je Nachricht) oder MeshCore (160 Byte, ohne Antworten
// und Reaktionen – kern.kann sagt, was es gibt). Keine Anhänge.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, FlatList, ScrollView, Modal, Pressable, Animated, PanResponder,
  KeyboardAvoidingView, Platform, StyleSheet, Keyboard,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import { useStile, useThema, avatarFarbe } from './thema';
import EMOJI from './emoji';
import { kern, useKern } from './kernInstanz';
import { utf8Laenge } from './mesh/utf8';

export const REAKTIONEN = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const pad = (n) => String(n).padStart(2, '0');
export const uhr = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const datum = (ms) => { const d = new Date(ms); return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear(); };
const tag = (ms) => { const d = new Date(ms); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };
const tagLabel = (ms) => { const t = tag(ms); return t === tag(Date.now()) ? 'Heute' : t === tag(Date.now() - 86400000) ? 'Gestern' : datum(ms); };
export const listenZeit = (ms) => { const t = tag(ms); return t === tag(Date.now()) ? uhr(ms) : t === tag(Date.now() - 86400000) ? 'Gestern' : datum(ms); };

/** Zustellhaken: ein Haken = gesendet, zwei = beim Empfänger bestätigt (blau). */
export function Haken({ doppelt, farbe }) {
  const lang = { position: 'absolute', top: 1, width: 5, height: 11, borderRightWidth: 1.8, borderColor: farbe, transform: [{ rotate: '40deg' }] };
  return (
    <View style={{ width: doppelt ? 20 : 14, height: 14, marginLeft: 4 }} accessibilityLabel={doppelt ? 'zugestellt' : 'gesendet'}>
      <View style={[lang, { left: 3, borderBottomWidth: 1.8 }]} />
      {doppelt ? <View style={[lang, { left: 8.5 }]} /> : null}
    </View>
  );
}

export function StatusZeichen({ n }) {
  const T = useThema();
  if (!n.meins) return null;
  if (n.status === 'wartet') return <Ionicons name="time-outline" size={13} color={T.blaseZeit} style={{ marginLeft: 4 }} accessibilityLabel="wird gesendet" />;
  if (n.status === 'zugestellt') return <Haken doppelt farbe={T.blau} />;
  if (n.status === 'gesendet') return <Haken doppelt={false} farbe={T.blaseZeit} />;
  if (n.status === 'unbestaetigt') return <Haken doppelt={false} farbe={T.gelb} />;
  if (n.status === 'fehler') return <Ionicons name="alert-circle" size={14} color={T.rot} style={{ marginLeft: 4 }} accessibilityLabel="nicht gesendet" />;
  return null;
}

// -- Emoji-Katalog: Suche über englische Namen und deutsche Stichwörter, Reiter je Kategorie, „Zuletzt“ vorn ----------
function emojiSuche(roh) {
  const q = String(roh || '').trim().toLowerCase(); if (!q) return null;
  const teile = [];
  if (q.length >= 2) Object.keys(EMOJI.de || {}).forEach((k) => { const kl = k.toLowerCase(); if (kl.startsWith(q) || q.startsWith(kl)) String(EMOJI.de[k] || '').split('|').filter(Boolean).forEach((x) => teile.push(x.toLowerCase())); });
  const out = [], gesehen = new Set();
  (EMOJI.k || []).forEach((kat) => (kat.e || []).forEach(([z, name]) => {
    const nm = String(name || '').toLowerCase();
    if (!gesehen.has(z) && (nm.includes(q) || teile.some((x) => nm.includes(x)))) { gesehen.add(z); out.push(z); }
  }));
  return out;
}
let ZULETZT = [];
export function EmojiKatalog({ waehle, hoehe = 280 }) {
  const T = useThema(); const s = useStile(stilBauer);
  const [q, setQ] = useState('');
  const [kat, setKat] = useState(ZULETZT.length ? -1 : 0);
  const treffer = useMemo(() => emojiSuche(q), [q]);
  const kats = EMOJI.k || [];
  const aktivKat = kat === -1 && !ZULETZT.length ? 0 : kat;
  const daten = treffer || (aktivKat === -1 ? ZULETZT : ((kats[aktivKat] || kats[0] || { e: [] }).e || []).map((x) => x[0]));
  const reiter = (ZULETZT.length ? [{ i: -1, t: 'Zuletzt' }] : []).concat(kats.map((k, i) => ({ i, t: k.t })));
  const nimm = (z) => { ZULETZT = [z].concat(ZULETZT.filter((x) => x !== z)).slice(0, 32); waehle(z); };
  return (
    <View style={{ height: hoehe, backgroundColor: T.kopf, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: T.rand }} testID="emoji-katalog">
      <TextInput style={[s.suche, { marginTop: 8, marginHorizontal: 8, paddingVertical: 7 }]} value={q} onChangeText={setQ} placeholder="Emoji suchen" placeholderTextColor={T.grau} autoCorrect={false} autoCapitalize="none" clearButtonMode="while-editing" />
      {treffer ? <Text style={[s.hinweisKlein, { paddingVertical: 6 }]}>{treffer.length ? treffer.length + ' Treffer' : 'Nichts gefunden.'}</Text> : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 6, paddingVertical: 6, gap: 4 }}>
          {reiter.map((r) => (
            <TouchableOpacity key={r.i} onPress={() => setKat(r.i)} style={[s.reiter, aktivKat === r.i && s.reiterAktiv]} accessibilityRole="tab" accessibilityState={{ selected: aktivKat === r.i }}>
              <Text style={[s.reiterText, aktivKat === r.i && { color: '#fff' }]}>{r.t}</Text></TouchableOpacity>))}
        </ScrollView>)}
      <FlatList data={daten} numColumns={8} keyExtractor={(e, i) => e + '|' + i} keyboardShouldPersistTaps="always" style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 4, paddingBottom: 6 }}
        initialNumToRender={48} windowSize={5}
        renderItem={({ item }) => (
          <TouchableOpacity onPress={() => nimm(item)} style={{ width: '12.5%', height: 44, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel={item + ' wählen'}>
            <Text style={{ fontSize: 26 }} allowFontScaling={false}>{item}</Text></TouchableOpacity>)} />
    </View>
  );
}

// Nur Emojis (bis 12 Zeichen) groß zeigen wie WhatsApp. Als RegExp-Aufruf, damit eine Engine ohne \p{…} nicht beim Laden scheitert.
const NUR_EMOJI = (() => { try { return new RegExp('^(\\p{Extended_Pictographic}|\\p{Emoji_Component}|\\u200d|\\ufe0f|\\s){1,12}$', 'u'); } catch (e) { return null; } })();

function Blase({ n, gruppe, zitat, antwortbar, onAntwort, onLang, onWiederholen, onVerwerfen, onReaktion, ich }) {
  const T = useThema(); const s = useStile(stilBauer);
  const x = useRef(new Animated.Value(0)).current;
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => antwortbar && g.dx > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
    onPanResponderMove: (_, g) => x.setValue(Math.max(0, Math.min(70, g.dx))),
    onPanResponderRelease: (_, g) => { Animated.spring(x, { toValue: 0, useNativeDriver: true }).start(); if (g.dx > 50) onAntwort(); },
    onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: true }).start(),
  }), [onAntwort, x, antwortbar]);
  const meins = n.meins;
  const nurEmoji = !!NUR_EMOJI && NUR_EMOJI.test(n.text || '') && !/[0-9#*]/.test(n.text || '');
  return (
    <Animated.View style={[s.blaseZeile, meins ? s.rechts : s.links, { transform: [{ translateX: x }] }]} {...pan.panHandlers}>
      <TouchableOpacity activeOpacity={0.85} onLongPress={onLang} delayLongPress={300} style={[s.blaseBox, meins ? s.boxIch : s.boxDu, T.schatten]} testID="blase">
        {gruppe && !meins ? <Text style={[s.absender, { color: avatarFarbe(n.vonName || kern.kennung(n.von)) }]}>{n.unbestaetigterAbsender ? '~ ' : ''}{kern.absender(n)}</Text> : null}
        {zitat ? (
          <View style={s.zitat}><View style={s.zitatBalken} /><View style={{ flex: 1 }}>
            <Text style={s.zitatName} numberOfLines={1}>{zitat.meins ? 'Du' : kern.absender(zitat)}</Text>
            <Text style={s.zitatText} numberOfLines={2}>{zitat.text}</Text></View></View>) : n.antwortAuf ? (
          <View style={s.zitat}><View style={s.zitatBalken} /><Text style={[s.zitatText, { flex: 1 }]}>Antwort auf eine ältere Nachricht</Text></View>) : null}
        <Text style={[s.text, nurEmoji && { fontSize: 38, lineHeight: 46 }]} selectable={false}>{n.text}</Text>
        <View style={s.fuss}>
          {!meins && n.hops !== null && n.hops !== undefined ? <Text style={s.zeit}>{n.hops === 0 ? 'direkt' : n.hops + ' Hop' + (n.hops > 1 ? 's' : '')} · </Text> : null}
          <Text style={s.zeit}>{uhr(n.zeit)}</Text>
          <StatusZeichen n={n} />
        </View>
        {(n.reaktionen || []).length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 }} testID="reaktionen">
            {n.reaktionen.map((r) => {
              const meine = ich && (r.von || []).includes(ich);
              return (
                <TouchableOpacity key={r.emoji} onPress={() => !meine && onReaktion(r.emoji)} accessibilityRole="button" accessibilityLabel={r.emoji + ' ' + r.von.length}
                  style={{ flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 7, paddingVertical: 2, backgroundColor: 'rgba(0,0,0,0.07)', borderWidth: meine ? 1 : 0, borderColor: '#128C7E' }}>
                  <Text style={{ fontSize: 15 }} allowFontScaling={false}>{r.emoji}</Text>{r.von.length > 1 ? <Text style={[s.zeit, { marginLeft: 3 }]}>{r.von.length}</Text> : null}
                </TouchableOpacity>);
            })}
          </View>) : null}
        {meins && n.status === 'unbestaetigt' ? <Text style={[s.zeit, { textAlign: 'right', marginTop: 2, color: T.gelb }]}>gesendet, keine Weiterleitung gehört</Text> : null}
        {n.status === 'fehler' ? (
          <View style={s.fehlerZeile}><Text style={s.fehlerText} numberOfLines={2}>Nicht gesendet{n.grund ? ': ' + n.grund : ''}</Text>
            <TouchableOpacity onPress={onWiederholen} accessibilityRole="button"><Text style={s.fehlerKnopf}>Wiederholen</Text></TouchableOpacity>
            <TouchableOpacity onPress={onVerwerfen} accessibilityRole="button"><Text style={[s.fehlerKnopf, { color: T.sub }]}>Verwerfen</Text></TouchableOpacity></View>
        ) : null}
      </TouchableOpacity>
    </Animated.View>
  );
}

/** chat: Eintrag aus kern.chatListe() (schluessel, art, index|num, titel) */
export default function Chat({ chat, zurueck, oeffneKnoten }) {
  const T = useThema(); const s = useStile(stilBauer); const insets = useSafeAreaInsets();
  useKern(['nachricht', 'status', 'knoten', 'zustand']);
  const [text, setText] = useState('');
  const [antwort, setAntwort] = useState(null);
  const [emojiOffen, setEmojiOffen] = useState(false);
  const [menue, setMenue] = useState(null);     // Nachricht mit offenem Menü
  const [reaktionsKatalog, setReaktionsKatalog] = useState(null);
  const [fehler, setFehler] = useState('');
  const eingabe = useRef(null);
  const liste = kern.chats.get(chat.schluessel) || [];
  const gruppe = chat.art === 'kanal';
  const ich = kern.ich ? kern.ich.num : 0;
  const bytes = utf8Laenge(text.trim());
  const ziel = chat.art === 'kanal' ? { art: 'kanal', index: chat.index } : { art: 'direkt', num: chat.num };
  const MAX = kern.textMax(ziel);
  const zuLang = bytes > MAX;
  const verbunden = kern.zustand === 'bereit';

  useEffect(() => { kern.markiereGelesen(chat.schluessel); }, [chat.schluessel, liste.length]);

  // Für die umgekehrte Liste: neueste zuerst, mit Datumstrennern
  const zeilen = useMemo(() => {
    const aus = []; let letzterTag = null;
    for (const n of liste) {
      const t = tag(n.zeit);
      if (t !== letzterTag) { aus.push({ trenner: true, key: 't' + t, zeit: n.zeit }); letzterTag = t; }
      aus.push({ key: (n.meins ? 'm' : 'f') + n.id + ':' + n.von, n });
    }
    return aus.reverse();
  }, [liste, liste.length, kern.version]);
  const finde = (id) => (id ? liste.find((x) => x.id === id) : null);

  const senden = () => {
    const t = text.trim(); if (!t || zuLang) return;
    try {
      kern.sendeText(ziel, t, { antwortAuf: antwort ? antwort.id : 0 });
      setText(''); setAntwort(null); setFehler('');
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    } catch (e) { setFehler(e.message); }
  };
  const reagiere = (n, emoji) => {
    setMenue(null); setReaktionsKatalog(null);
    try { kern.reagiere(chat.schluessel, n.id, emoji); Haptics.selectionAsync().catch(() => {}); }
    catch (e) { setFehler('Reaktion nicht gesendet: ' + e.message); }
  };

  const untertitel = chat.art === 'kanal'
    ? (chat.oeffentlich ? 'öffentlich · alle im Mesh lesen mit' : 'privater Kanal')
    : (() => { const k = kern.knoten.get(chat.num); return k ? [k.id, k.hops === 0 ? 'direkt' : k.hops !== undefined ? k.hops + (k.hops === 1 ? ' Hop' : ' Hops') : null, k.zuletzt ? 'zuletzt ' + listenZeit(k.zuletzt) : null].filter(Boolean).join(' · ') : ''; })();

  return (
    <View style={[s.chatWurzel, { paddingTop: insets.top }]}>
      <View style={s.kopfZeile}>
        <TouchableOpacity onPress={zurueck} style={s.zurueck} accessibilityRole="button" accessibilityLabel="Zurück" hitSlop={10}><Ionicons name="chevron-back" size={28} color={T.akzent} /></TouchableOpacity>
        <TouchableOpacity style={{ flex: 1, marginLeft: 4 }} disabled={chat.art !== 'direkt'} onPress={() => oeffneKnoten && oeffneKnoten(chat.num)}>
          <Text style={s.kopfTitel} numberOfLines={1}>{chat.art === 'kanal' ? '# ' : ''}{chat.titel}</Text>
          <Text style={s.kopfSub} numberOfLines={1}>{untertitel}</Text>
        </TouchableOpacity>
        <View style={[s.punkt, { backgroundColor: verbunden ? T.gruen : T.grau }]} accessibilityLabel={verbunden ? 'Funkgerät verbunden' : 'Funkgerät nicht verbunden'} />
      </View>
      {!verbunden ? <Text style={s.banner}>Funkgerät nicht verbunden – Nachrichten werden erst nach dem Verbinden gesendet.</Text> : null}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={0}>
        <FlatList inverted data={zeilen} extraData={kern.version} keyExtractor={(z) => z.key} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: 8 }}
          ListEmptyComponent={<View style={{ transform: [{ scaleY: -1 }] }}><Text style={s.leer}>{gruppe ? 'Noch keine Nachrichten in diesem Kanal. Was du schreibst, geht per Funk an alle Geräte mit diesem Kanal.' : (kern.art === 'meshcore' ? 'Noch keine Nachrichten. Direktnachrichten sind Ende-zu-Ende verschlüsselt und gehen nur an Kontakte deines Funkgeräts.' : 'Noch keine Nachrichten. Direktnachrichten sind Ende-zu-Ende verschlüsselt, wenn beide Geräte die Schlüssel kennen.')}</Text></View>}
          renderItem={({ item }) => item.trenner ? (
            <View style={s.datumWrap}><Text style={s.datum}>{tagLabel(item.zeit)}</Text></View>
          ) : (
            <Blase n={item.n} gruppe={gruppe} zitat={finde(item.n.antwortAuf)} ich={ich} antwortbar={kern.kann.antworten}
              onAntwort={() => { setAntwort(item.n); eingabe.current && eingabe.current.focus(); }}
              onLang={() => { Haptics.selectionAsync().catch(() => {}); setMenue(item.n); }}
              onWiederholen={() => kern.wiederhole(chat.schluessel, item.n.id)}
              onVerwerfen={() => kern.verwirf(chat.schluessel, item.n.id)}
              onReaktion={(e) => reagiere(item.n, e)} />
          )} />
        {antwort ? (
          <View style={s.vorschau}><View style={s.zitatBalken} /><View style={{ flex: 1 }}>
            <Text style={s.zitatName}>{antwort.meins ? 'Du' : kern.absender(antwort)}</Text>
            <Text style={s.zitatText} numberOfLines={1}>{antwort.text}</Text></View>
            <TouchableOpacity onPress={() => setAntwort(null)} hitSlop={10} accessibilityLabel="Antwort verwerfen"><Text style={s.schliessen}>✕</Text></TouchableOpacity></View>) : null}
        {fehler ? <Text style={[s.banner, { color: T.rot }]} onPress={() => setFehler('')}>{fehler}</Text> : null}
        <View style={[s.eingabeZeile, { paddingBottom: emojiOffen ? 8 : Math.max(8, insets.bottom) }]}>
          <TouchableOpacity style={s.anhangKnopf} onPress={() => { if (emojiOffen) { setEmojiOffen(false); eingabe.current && eingabe.current.focus(); } else { Keyboard.dismiss(); setEmojiOffen(true); } }} accessibilityRole="button" accessibilityLabel={emojiOffen ? 'Tastatur' : 'Emojis'} testID="emoji-knopf">
            <Ionicons name={emojiOffen ? 'keypad-outline' : 'happy-outline'} size={26} color={T.sub} /></TouchableOpacity>
          <View style={{ flex: 1, marginRight: 8 }}>
            <TextInput ref={eingabe} style={[s.eingabe, { marginRight: 0 }]} value={text} onChangeText={setText} placeholder="Nachricht" placeholderTextColor={T.grau} multiline
              onFocus={() => setEmojiOffen(false)} testID="eingabe" />
            {bytes > MAX - 60 ? <Text style={[s.zaehler, zuLang && { color: T.rot }]}>{bytes}/{MAX} Byte</Text> : null}
          </View>
          <TouchableOpacity style={[s.senden, (!text.trim() || zuLang) && { opacity: 0.45 }]} onPress={senden} disabled={!text.trim() || zuLang} accessibilityRole="button" accessibilityLabel="Senden" testID="senden">
            <Ionicons name="send" size={20} color={T.aufAkzent} /></TouchableOpacity>
        </View>
        {emojiOffen ? <View style={{ paddingBottom: insets.bottom, backgroundColor: T.kopf }}><EmojiKatalog waehle={(z) => setText((t) => t + z)} /></View> : null}
      </KeyboardAvoidingView>

      <Modal visible={!!menue} transparent animationType="fade" onRequestClose={() => setMenue(null)}>
        <Pressable style={s.dunkel} onPress={() => setMenue(null)}>
          {menue ? (
            <Pressable style={s.menue} onPress={() => {}}>
              {kern.kann.reaktionen ? (
                <View style={s.reaktionsLeiste}>
                  {REAKTIONEN.map((e) => (
                    <TouchableOpacity key={e} onPress={() => reagiere(menue, e)} style={s.reaktionsKnopf} accessibilityLabel={'Mit ' + e + ' reagieren'}><Text style={{ fontSize: 28 }} allowFontScaling={false}>{e}</Text></TouchableOpacity>))}
                  <TouchableOpacity onPress={() => { setReaktionsKatalog(menue); setMenue(null); }} style={s.reaktionsKnopf} accessibilityLabel="Weitere Emojis"><Ionicons name="add-circle-outline" size={30} color={T.sub} /></TouchableOpacity>
                </View>) : null}
              {kern.kann.antworten ? <MenueZeile symbol="arrow-undo-outline" text="Antworten" onPress={() => { setAntwort(menue); setMenue(null); setTimeout(() => eingabe.current && eingabe.current.focus(), 250); }} /> : null}
              <MenueZeile symbol="copy-outline" text="Kopieren" onPress={() => { Clipboard.setStringAsync(menue.text).catch(() => {}); setMenue(null); }} />
              {!menue.meins && gruppe && kern.direktZiel(menue) ? <MenueZeile symbol="chatbubble-outline" text={'Direkt an ' + kern.absender(menue)} onPress={() => { const v = kern.direktZiel(menue); setMenue(null); oeffneKnoten && oeffneKnoten(v, true); }} /> : null}
              <Text style={s.menueInfo}>{infoText(menue)}</Text>
            </Pressable>) : null}
        </Pressable>
      </Modal>
      <Modal visible={!!reaktionsKatalog} transparent animationType="slide" onRequestClose={() => setReaktionsKatalog(null)}>
        <Pressable style={[s.dunkel, { justifyContent: 'flex-end' }]} onPress={() => setReaktionsKatalog(null)}>
          <Pressable onPress={() => {}} style={{ paddingBottom: insets.bottom, backgroundColor: T.kopf }}>
            {reaktionsKatalog ? <EmojiKatalog hoehe={360} waehle={(z) => reagiere(reaktionsKatalog, z)} /> : null}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function infoText(n) {
  const teile = [(n.meins ? 'Gesendet ' : 'Empfangen ') + datum(n.zeit) + ' ' + uhr(n.zeit)];
  if (!n.meins) {
    teile.push(n.unbestaetigterAbsender ? 'Absender laut Nachrichtentext: ' + kern.absender(n) + ' (nicht überprüfbar)' : 'von ' + kern.kennung(n.von));
    if (n.snr !== null && n.snr !== undefined) teile.push('Signal ' + n.snr + ' dB');
    if (n.hops !== null && n.hops !== undefined) teile.push(n.hops === 0 ? 'direkt empfangen' : 'über ' + n.hops + ' Hop' + (n.hops > 1 ? 's' : ''));
    if (n.pki) teile.push('Ende-zu-Ende verschlüsselt');
    if (n.mqtt) teile.push('über das Internet (MQTT)');
  } else {
    teile.push(kern.statusText(n));
  }
  teile.push(utf8Laenge(n.text) + ' Byte');
  return teile.join(' · ');
}

function MenueZeile({ symbol, text, onPress }) {
  const T = useThema(); const s = useStile(stilBauer);
  return (
    <TouchableOpacity style={s.menueZeile} onPress={onPress} accessibilityRole="button">
      <Ionicons name={symbol} size={20} color={T.text} style={{ width: 30 }} /><Text style={s.menueText}>{text}</Text>
    </TouchableOpacity>
  );
}

export const stilBauer = (T) => ({
  wurzel: { flex: 1, backgroundColor: T.bg }, chatWurzel: { flex: 1, backgroundColor: T.chatBg },
  suche: { backgroundColor: T.dunkel ? T.karte : '#FFFFFF', color: T.text, borderRadius: 10, borderWidth: 1, borderColor: T.rand, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, marginTop: 10 },
  banner: { color: T.gelb, fontSize: 12, textAlign: 'center', paddingHorizontal: 16, paddingVertical: 6, backgroundColor: T.karte },
  leer: { color: T.sub, textAlign: 'center', marginTop: 40, paddingHorizontal: 30, lineHeight: 21 },
  kopfZeile: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: T.rand, backgroundColor: T.karte },
  zurueck: { paddingHorizontal: 2, paddingVertical: 2 },
  kopfTitel: { color: T.text, fontSize: 17, fontWeight: '600' }, kopfSub: { color: T.sub, fontSize: 12, marginTop: 1 },
  punkt: { width: 10, height: 10, borderRadius: 5, marginHorizontal: 10 },
  datumWrap: { alignItems: 'center', marginVertical: 8 }, datum: { color: T.sub, fontSize: 12, backgroundColor: T.datumBg, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  blaseZeile: { flexDirection: 'row', paddingHorizontal: 10, marginVertical: 2 }, rechts: { justifyContent: 'flex-end' }, links: { justifyContent: 'flex-start' },
  blaseBox: { maxWidth: '82%', borderRadius: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 4 }, boxIch: { backgroundColor: T.blaseIch, borderTopRightRadius: 3 }, boxDu: { backgroundColor: T.blaseDu, borderTopLeftRadius: 3 },
  absender: { fontSize: 12, fontWeight: '700', marginBottom: 2 }, text: { color: T.blaseText, fontSize: 16, lineHeight: 21 },
  fuss: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', marginTop: 2 }, zeit: { color: T.blaseZeit, fontSize: 11 },
  zitat: { flexDirection: 'row', backgroundColor: T.zitatBg, borderRadius: 8, padding: 6, marginBottom: 6 }, zitatBalken: { width: 3, borderRadius: 2, backgroundColor: T.gruen, marginRight: 8, alignSelf: 'stretch' },
  zitatName: { color: T.akzent, fontSize: 12, fontWeight: '700' }, zitatText: { color: T.sub, fontSize: 13 },
  vorschau: { flexDirection: 'row', alignItems: 'center', backgroundColor: T.karte, padding: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: T.rand }, schliessen: { color: T.sub, fontSize: 18, paddingHorizontal: 8 },
  eingabeZeile: { flexDirection: 'row', alignItems: 'flex-end', padding: 8, backgroundColor: T.kopf, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: T.rand },
  eingabe: { backgroundColor: T.eingabeBg, color: T.text, borderRadius: 22, borderWidth: T.dunkel ? 0 : 1, borderColor: T.rand, paddingHorizontal: 14, paddingTop: Platform.OS === 'ios' ? 10 : 8, paddingBottom: Platform.OS === 'ios' ? 10 : 8, fontSize: 16, lineHeight: 21, minHeight: 44, maxHeight: 21 * 5 + 20 },
  zaehler: { color: T.sub, fontSize: 11, textAlign: 'right', marginTop: 2, marginRight: 10 },
  senden: { width: 44, height: 44, borderRadius: 22, backgroundColor: T.akzentHell, alignItems: 'center', justifyContent: 'center' },
  anhangKnopf: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: 2 },
  fehlerZeile: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginTop: 4, gap: 10 }, fehlerText: { color: T.rot, fontSize: 12, flex: 1 }, fehlerKnopf: { color: T.blau, fontSize: 13, fontWeight: '600' },
  hinweisKlein: { color: T.sub, fontSize: 12, paddingHorizontal: 16, paddingVertical: 8, lineHeight: 17 },
  reiter: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: T.karte }, reiterAktiv: { backgroundColor: T.akzent }, reiterText: { color: T.text, fontSize: 13 },
  dunkel: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 24 },
  menue: { backgroundColor: T.bg, borderRadius: 16, paddingVertical: 8, overflow: 'hidden' },
  reaktionsLeiste: { flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: T.rand },
  reaktionsKnopf: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
  menueZeile: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 14 }, menueText: { color: T.text, fontSize: 16 },
  menueInfo: { color: T.sub, fontSize: 12, paddingHorizontal: 18, paddingTop: 6, paddingBottom: 8, lineHeight: 17 },
});
