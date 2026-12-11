// Meshpresso-Webchat im Browser: Liste links, Chat rechts, Ereignisse per Server-Sent Events.
const $ = (id) => document.getElementById(id);
const REAKTIONEN = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const MAX_BYTES = 200;
let stand = null, reiter = 'chats', offen = null, nachrichten = [], antwort = null, emojiKat = 0, emojiDaten = null, zuletzt = [];
try { zuletzt = JSON.parse(localStorage.getItem('mp-emoji-zuletzt') || '[]'); } catch (e) { zuletzt = []; }

const pad = (n) => String(n).padStart(2, '0');
const uhr = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const datum = (ms) => { const d = new Date(ms); return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear(); };
const tag = (ms) => { const d = new Date(ms); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };
const tagLabel = (ms) => (tag(ms) === tag(Date.now()) ? 'Heute' : tag(ms) === tag(Date.now() - 864e5) ? 'Gestern' : datum(ms));
const listenZeit = (ms) => (tag(ms) === tag(Date.now()) ? uhr(ms) : tag(ms) === tag(Date.now() - 864e5) ? 'Gestern' : datum(ms));
const bytes = (t) => new TextEncoder().encode(t).length;
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FARBEN = ['#128C7E', '#1F8A70', '#B85C38', '#2E86AB', '#8E44AD', '#C0392B', '#16A085', '#D35400'];
const farbe = (s) => { let h = 0; for (const c of String(s || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return FARBEN[h % FARBEN.length]; };
const kid = (num) => '!' + (num >>> 0).toString(16).padStart(8, '0');
const name = (num) => (stand && stand.ich && num === stand.ich.num ? 'Ich' : (stand && stand.namen[num]) || kid(num));
const NUR_EMOJI = /^(\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s){1,12}$/u;

async function api(weg, rumpf) {
  const r = await fetch(weg, rumpf ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rumpf) } : {});
  const d = await r.json(); if (!r.ok) throw new Error(d.fehler || r.status); return d;
}

// ---- Liste links --------------------------------------------------------------------------------------------------
function zeichneListe() {
  if (!stand) return;
  $('punkt').classList.toggle('an', stand.zustand === 'bereit');
  const b = $('banner');
  if (stand.zustand !== 'bereit') { b.textContent = { getrennt: 'Funkgerät nicht verbunden – der Dienst versucht es weiter', lade: 'Lade Knoten und Kanäle …', verbinde: 'Verbinde …' }[stand.zustand] || stand.zustand; b.classList.remove('versteckt'); } else b.classList.add('versteckt');
  $('suche-wrap').classList.toggle('versteckt', reiter !== 'knoten');
  $('liste').classList.toggle('versteckt', reiter === 'geraet'); $('geraet').classList.toggle('versteckt', reiter !== 'geraet');
  if (reiter === 'chats') {
    $('liste').innerHTML = stand.chats.map((c) => {
      const l = c.letzte; const avatar = c.art === 'kanal' ? `<div class="avatar" style="background:${c.oeffentlich ? '#6C7A8A' : '#128C7E'}">${c.oeffentlich ? '📣' : '🔒'}</div>` : `<div class="avatar" style="background:${farbe(kid(c.num))}">${esc((c.titel || '?')[0].toUpperCase())}</div>`;
      const vorschau = l ? (c.art === 'kanal' && !l.meins ? esc(name(l.von)) + ': ' : '') + esc(l.text) : c.art === 'kanal' ? (c.oeffentlich ? 'Öffentlicher Kanal' : 'Privater Kanal') : '';
      return `<li data-s="${c.schluessel}" class="${offen && offen.schluessel === c.schluessel ? 'aktiv' : ''}">${avatar}<div class="zeile-text"><div class="zeile-oben"><span class="zeile-name">${esc(c.titel)}</span>${l ? `<span class="zeile-zeit ${c.ungelesen ? 'neu' : ''}">${listenZeit(l.zeit)}</span>` : ''}</div>
        <div class="zeile-unten"><span class="zeile-sub">${l && l.meins ? haken(l) + ' ' : ''}${vorschau}</span>${c.ungelesen ? `<span class="zahl">${c.ungelesen}</span>` : ''}</div></div></li>`;
    }).join('') || '<li class="sub">Noch keine Kanäle.</li>';
  } else if (reiter === 'knoten') {
    const f = $('suche').value.trim().toLowerCase();
    const l = stand.knoten.filter((k) => !f || [k.lang, k.kurz, k.id].some((x) => String(x || '').toLowerCase().includes(f)));
    $('liste').innerHTML = l.map((k) => `<li data-d="${k.num}"><div class="avatar" style="background:${farbe(k.id)}">${esc((k.name || '?')[0].toUpperCase())}</div><div class="zeile-text">
      <div class="zeile-oben"><span class="zeile-name">${esc(k.name)}</span>${k.zuletzt ? `<span class="zeile-zeit">${listenZeit(k.zuletzt)}</span>` : ''}</div>
      <div class="zeile-sub">${[k.kurz, k.hops === 0 ? 'direkt' : k.hops !== undefined ? k.hops + (k.hops === 1 ? ' Hop' : ' Hops') : null, k.snr ? 'Signal ' + k.snr + ' dB' : null, k.hw ? k.hw.replace(/_/g, ' ') : null].filter(Boolean).map(esc).join(' · ')}</div></div></li>`).join('');
  } else zeichneGeraet();
}
async function zeichneGeraet() {
  const p = await api('/api/protokoll').catch(() => []);
  $('geraet').innerHTML = `<b>${stand.zustand === 'bereit' ? 'Verbunden' : 'Nicht verbunden'}</b>${stand.ich ? `<div class="sub">${esc(stand.ich.lang || '')} (${esc(stand.ich.id)})</div>` : ''}
    ${stand.geraet ? `<div class="sub">${esc(stand.geraet.hw)} · Firmware ${esc(stand.geraet.firmware)}</div>` : ''}<div class="sub">${stand.knoten.length} Knoten · Kanäle: ${stand.kanaele.map((k) => esc(k.name)).join(', ')}</div>
    <h3>Protokoll</h3><pre>${p.slice().reverse().map((z) => uhr(z.zeit) + '  ' + esc(z.text) + (z.daten ? ' ' + esc(JSON.stringify(z.daten)) : '')).join('\n')}</pre>`;
}
function haken(n) {
  if (!n.meins) return '';
  return { wartet: '<span class="haken" title="wird gesendet">🕓</span>', gesendet: '<span class="haken" title="gesendet">✓</span>', zugestellt: '<span class="haken blau" title="zugestellt">✓✓</span>',
    unbestaetigt: '<span class="haken gelb" title="gesendet, keine Weiterleitung gehört">✓</span>', fehler: '<span class="haken rot" title="nicht gesendet">!</span>' }[n.status] || '';
}

// ---- Chat --------------------------------------------------------------------------------------------------------------
async function oeffne(c) {
  offen = c; antwort = null; $('antwort').classList.add('versteckt');
  $('app').classList.add('offen'); $('leer-haupt').classList.add('versteckt'); $('chat').classList.remove('versteckt');
  $('chat-titel').textContent = (c.art === 'kanal' ? '# ' : '') + c.titel;
  $('chat-sub').textContent = c.art === 'kanal' ? (c.oeffentlich ? 'öffentlich · alle im Mesh lesen mit' : 'privater Kanal') : kid(c.num);
  await ladeChat(true); zeichneListe(); $('text').focus();
}
async function ladeChat(gelesen) {
  if (!offen) return;
  const d = await api('/api/chat?s=' + encodeURIComponent(offen.schluessel) + (gelesen ? '&gelesen=1' : ''));
  nachrichten = d.nachrichten; zeichneChat();
}
function zeichneChat() {
  const box = $('nachrichten'); const unten = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const gruppe = offen.art === 'kanal'; let letzterTag = null; const teile = [];
  for (const n of nachrichten) {
    if (tag(n.zeit) !== letzterTag) { teile.push(`<div class="datum">${tagLabel(n.zeit)}</div>`); letzterTag = tag(n.zeit); }
    const z = n.antwortAuf ? nachrichten.find((x) => x.id === n.antwortAuf) : null;
    const gross = NUR_EMOJI.test(n.text) && !/[0-9#*]/.test(n.text);
    teile.push(`<div class="n ${n.meins ? 'ich' : 'du'}" data-id="${n.id}" data-von="${n.von}"><button class="mehr" title="Mehr">⌄</button>
      ${gruppe && !n.meins ? `<div class="absender" style="color:${farbe(kid(n.von))}">${esc(name(n.von))}</div>` : ''}
      ${z ? `<div class="zitat"><div class="zitat-balken"></div><div><b>${z.meins ? 'Du' : esc(name(z.von))}</b>${esc(z.text)}</div></div>` : n.antwortAuf ? '<div class="zitat"><div class="zitat-balken"></div><div>Antwort auf eine ältere Nachricht</div></div>' : ''}
      <div class="text ${gross ? 'gross' : ''}">${esc(n.text)}</div>
      <div class="fuss">${!n.meins && n.hops !== null && n.hops !== undefined ? (n.hops === 0 ? 'direkt' : n.hops + (n.hops === 1 ? ' Hop' : ' Hops')) + ' · ' : ''}${uhr(n.zeit)}${haken(n)}</div>
      ${(n.reaktionen || []).length ? `<div class="reaktionen">${n.reaktionen.map((r) => `<span data-e="${esc(r.emoji)}" class="${stand.ich && r.von.includes(stand.ich.num) ? 'meine' : ''}">${esc(r.emoji)}${r.von.length > 1 ? ' ' + r.von.length : ''}</span>`).join('')}</div>` : ''}
      ${n.meins && n.status === 'unbestaetigt' ? '<div class="hinweis">gesendet, keine Weiterleitung gehört</div>' : ''}
      ${n.status === 'fehler' ? `<div class="fehlerzeile">Nicht gesendet${n.grund ? ': ' + esc(n.grund) : ''} <button data-a="wiederholen">Wiederholen</button><button data-a="verwerfen">Verwerfen</button></div>` : ''}
    </div>`);
  }
  box.innerHTML = teile.join('') || `<p class="sub" style="text-align:center;margin-top:40px">${gruppe ? 'Noch keine Nachrichten in diesem Kanal.' : 'Noch keine Nachrichten.'}</p>`;
  if (unten || box.dataset.erst !== offen.schluessel) { box.scrollTop = box.scrollHeight; box.dataset.erst = offen.schluessel; }
}
function zeigeFehler(t) { const f = $('fehler'); f.textContent = t; f.classList.toggle('versteckt', !t); }
async function senden(e) {
  e.preventDefault(); const t = $('text').value.trim(); if (!t || bytes(t) > MAX_BYTES) return;
  try { await api('/api/senden', { schluessel: offen.schluessel, text: t, antwortAuf: antwort ? antwort.id : 0 }); $('text').value = ''; setzeAntwort(null); zeigeFehler(''); zaehle(); }
  catch (er) { zeigeFehler('Nicht gesendet: ' + er.message); }
}
function setzeAntwort(n) {
  antwort = n; $('antwort').classList.toggle('versteckt', !n);
  if (n) { $('antwort-name').textContent = n.meins ? 'Du' : name(n.von); $('antwort-text').textContent = n.text; $('text').focus(); }
}
function zaehle() {
  const b = bytes($('text').value.trim()); const z = $('zaehler');
  z.textContent = b > MAX_BYTES - 60 ? b + '/' + MAX_BYTES + ' Byte' : ''; z.classList.toggle('rot', b > MAX_BYTES);
  $('senden').disabled = !b || b > MAX_BYTES;
  const ta = $('text'); ta.style.height = 'auto'; ta.style.height = Math.min(125, ta.scrollHeight + 2) + 'px'; ta.style.overflowY = ta.scrollHeight > 125 ? 'auto' : 'hidden';
}
async function reagiere(n, emoji) {
  schliesseMenue();
  try { await api('/api/reaktion', { schluessel: offen.schluessel, id: n.id, emoji }); } catch (er) { zeigeFehler('Reaktion nicht gesendet: ' + er.message); }
}
function zeigeMenue(n) {
  const m = $('menue');
  const info = [(n.meins ? 'Gesendet ' : 'Empfangen ') + datum(n.zeit) + ' ' + uhr(n.zeit), !n.meins ? 'von ' + kid(n.von) : null, n.snr ? 'Signal ' + n.snr + ' dB' : null,
    !n.meins && n.hops !== null && n.hops !== undefined ? (n.hops === 0 ? 'direkt empfangen' : 'über ' + n.hops + (n.hops === 1 ? ' Hop' : ' Hops')) : null, n.pki ? 'Ende-zu-Ende verschlüsselt' : null, bytes(n.text) + ' Byte'].filter(Boolean).join(' · ');
  m.innerHTML = `<div class="leiste">${REAKTIONEN.map((e) => `<button data-e="${e}">${e}</button>`).join('')}<button data-mehr="1" title="Weitere">＋</button></div>
    <button class="zeile" data-a="antworten">↩︎  Antworten</button><button class="zeile" data-a="kopieren">⧉  Kopieren</button>
    ${!n.meins && offen.art === 'kanal' ? `<button class="zeile" data-a="direkt">💬  Direkt an ${esc(name(n.von))}</button>` : ''}<div class="info">${esc(info)}</div>`;
  m.onclick = (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.e) return reagiere(n, b.dataset.e);
    if (b.dataset.mehr) { schliesseMenue(); oeffneEmoji((z) => reagiere(n, z)); return; }
    if (b.dataset.a === 'antworten') setzeAntwort(n);
    if (b.dataset.a === 'kopieren') navigator.clipboard && navigator.clipboard.writeText(n.text);
    if (b.dataset.a === 'direkt') oeffne({ schluessel: 'd:' + n.von, art: 'direkt', num: n.von, titel: name(n.von) });
    schliesseMenue();
  };
  $('menue-grund').classList.remove('versteckt');
}
function schliesseMenue() { $('menue-grund').classList.add('versteckt'); }

// ---- Emoji-Katalog (derselbe wie in der App) ------------------------------------------------------
let emojiZiel = null, emojiReaktion = false;
async function oeffneEmoji(ziel) {
  emojiReaktion = !!ziel;
  emojiZiel = ziel || ((z) => { const ta = $('text'); const p = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, p) + z + ta.value.slice(p); ta.selectionStart = ta.selectionEnd = p + z.length; zaehle(); ta.focus(); });
  if (!emojiDaten) emojiDaten = await fetch('emoji.json').then((r) => r.json());
  $('emoji').classList.remove('versteckt'); zeichneEmoji();
}
function zeichneEmoji() {
  const q = $('emoji-suche').value.trim().toLowerCase(); let liste;
  if (q) {
    const teile = []; if (q.length >= 2) Object.keys(emojiDaten.de || {}).forEach((k) => { const kl = k.toLowerCase(); if (kl.startsWith(q) || q.startsWith(kl)) String(emojiDaten.de[k]).split('|').filter(Boolean).forEach((x) => teile.push(x.toLowerCase())); });
    const ges = new Set(); liste = [];
    emojiDaten.k.forEach((k) => k.e.forEach(([z, nm]) => { nm = nm.toLowerCase(); if (!ges.has(z) && (nm.includes(q) || teile.some((x) => nm.includes(x)))) { ges.add(z); liste.push(z); } }));
    $('emoji-reiter').innerHTML = `<span class="sub">${liste.length} Treffer</span>`;
  } else {
    const reiter = (zuletzt.length ? [{ i: -1, t: 'Zuletzt' }] : []).concat(emojiDaten.k.map((k, i) => ({ i, t: k.t })));
    if (emojiKat === -1 && !zuletzt.length) emojiKat = 0;
    $('emoji-reiter').innerHTML = reiter.map((r) => `<button data-k="${r.i}" class="${r.i === emojiKat ? 'an' : ''}">${esc(r.t)}</button>`).join('');
    liste = emojiKat === -1 ? zuletzt : emojiDaten.k[emojiKat].e.map((x) => x[0]);
  }
  $('emoji-raster').innerHTML = liste.map((z) => `<button data-z="${z}">${z}</button>`).join('');
}

// ---- Verdrahtung ----------------------------------------------------------------------------------------------------
document.querySelectorAll('.reiter button').forEach((b) => b.onclick = () => { reiter = b.dataset.r; document.querySelectorAll('.reiter button').forEach((x) => x.classList.toggle('an', x === b)); zeichneListe(); });
$('suche').oninput = zeichneListe;
$('liste').onclick = (e) => {
  const li = e.target.closest('li'); if (!li) return;
  if (li.dataset.s) oeffne(stand.chats.find((c) => c.schluessel === li.dataset.s));
  if (li.dataset.d) { const num = Number(li.dataset.d); oeffne({ schluessel: 'd:' + num, art: 'direkt', num, titel: name(num) }); }
};
$('zurueck').onclick = () => { offen = null; $('app').classList.remove('offen'); $('chat').classList.add('versteckt'); $('leer-haupt').classList.remove('versteckt'); zeichneListe(); };
$('form').onsubmit = senden;
$('text').oninput = zaehle;
$('text').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) senden(e); };
$('antwort-weg').onclick = () => setzeAntwort(null);
$('emoji-knopf').onclick = () => ($('emoji').classList.contains('versteckt') ? oeffneEmoji() : $('emoji').classList.add('versteckt'));
$('emoji-suche').oninput = zeichneEmoji;
$('emoji-reiter').onclick = (e) => { const b = e.target.closest('button'); if (b) { emojiKat = Number(b.dataset.k); zeichneEmoji(); } };
$('emoji-raster').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return; const z = b.dataset.z;
  zuletzt = [z].concat(zuletzt.filter((x) => x !== z)).slice(0, 32); try { localStorage.setItem('mp-emoji-zuletzt', JSON.stringify(zuletzt)); } catch (er) { /* egal */ }
  if (emojiZiel) emojiZiel(z);
  if (emojiReaktion) { $('emoji').classList.add('versteckt'); emojiReaktion = false; emojiZiel = null; }
};
$('nachrichten').onclick = (e) => {
  const blase = e.target.closest('.n'); if (!blase) return;
  const n = nachrichten.find((x) => String(x.id) === blase.dataset.id && String(x.von) === blase.dataset.von); if (!n) return;
  const b = e.target.closest('button'); const r = e.target.closest('.reaktionen span');
  if (r) return reagiere(n, r.dataset.e);
  if (b && b.dataset.a === 'wiederholen') return api('/api/wiederholen', { schluessel: offen.schluessel, id: n.id });
  if (b && b.dataset.a === 'verwerfen') return api('/api/verwerfen', { schluessel: offen.schluessel, id: n.id });
  if (b && b.classList.contains('mehr')) return zeigeMenue(n);
};
$('nachrichten').oncontextmenu = (e) => { const blase = e.target.closest('.n'); if (!blase) return; e.preventDefault(); const n = nachrichten.find((x) => String(x.id) === blase.dataset.id && String(x.von) === blase.dataset.von); if (n) zeigeMenue(n); };
$('menue-grund').onclick = (e) => { if (e.target === $('menue-grund')) schliesseMenue(); };

async function ladeStand() { try { stand = await api('/api/stand'); zeichneListe(); } catch (e) { $('banner').textContent = 'Dienst nicht erreichbar'; $('banner').classList.remove('versteckt'); } }
let neuZeichnen = null;
const baldStand = () => { clearTimeout(neuZeichnen); neuZeichnen = setTimeout(ladeStand, 250); };
function hoere() {
  const es = new EventSource('/api/strom');
  es.addEventListener('nachricht', (ev) => { const d = JSON.parse(ev.data); baldStand(); if (offen && (!d.schluessel || d.schluessel === offen.schluessel)) ladeChat(document.hasFocus()); });
  es.addEventListener('status', () => { baldStand(); if (offen) ladeChat(false); });
  ['zustand', 'knoten', 'kanaele', 'gelesen'].forEach((a) => es.addEventListener(a, baldStand));
  es.onerror = () => { es.close(); setTimeout(hoere, 3000); };
}
window.addEventListener('focus', () => offen && ladeChat(true));
ladeStand(); hoere(); zaehle();
