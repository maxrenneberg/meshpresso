// UTF-8 und Base64 ohne TextEncoder/Buffer – läuft gleich in Hermes (App) und Node (Webchat).

export function utf8(text) {
  const s = String(text); const aus = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.codePointAt(i);
    if (c > 0xffff) i++; // Ersatzpaar übersprungen
    if (c < 0x80) aus.push(c);
    else if (c < 0x800) aus.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) aus.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else aus.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(aus);
}

export function utf8Text(b) {
  let s = ''; let i = 0;
  while (i < b.length) {
    const x = b[i]; let c;
    if (x < 0x80) { c = x; i += 1; }
    else if (x >= 0xf0) { c = ((x & 7) << 18) | ((b[i + 1] & 63) << 12) | ((b[i + 2] & 63) << 6) | (b[i + 3] & 63); i += 4; }
    else if (x >= 0xe0) { c = ((x & 15) << 12) | ((b[i + 1] & 63) << 6) | (b[i + 2] & 63); i += 3; }
    else if (x >= 0xc0) { c = ((x & 31) << 6) | (b[i + 1] & 63); i += 2; }
    else { c = 0xfffd; i += 1; }
    s += Number.isFinite(c) && c <= 0x10ffff ? String.fromCodePoint(c) : '�';
  }
  return s;
}

/** Länge in Byte, ohne das Feld anzulegen (für den Zähler im Eingabefeld) */
export function utf8Laenge(text) {
  const s = String(text); let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i);
    if (c > 0xffff) { i++; n += 4; } else n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return n;
}

const ZEICHEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const WERT = (() => { const t = new Int16Array(256).fill(-1); for (let i = 0; i < 64; i++) t[ZEICHEN.charCodeAt(i)] = i; t['-'.charCodeAt(0)] = 62; t['_'.charCodeAt(0)] = 63; return t; })();

export function zuBase64(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
    s += ZEICHEN[(n >> 18) & 63] + ZEICHEN[(n >> 12) & 63] + (i + 1 < b.length ? ZEICHEN[(n >> 6) & 63] : '=') + (i + 2 < b.length ? ZEICHEN[n & 63] : '=');
  }
  return s;
}

export function ausBase64(s) {
  const t = String(s || '').replace(/[^A-Za-z0-9+/\-_]/g, '');
  const aus = new Uint8Array(Math.floor((t.length * 3) / 4)); let j = 0, puffer = 0, bits = 0;
  for (let i = 0; i < t.length; i++) {
    puffer = (puffer << 6) | WERT[t.charCodeAt(i)]; bits += 6;
    if (bits >= 8) { bits -= 8; aus[j++] = (puffer >> bits) & 255; }
  }
  return aus.subarray(0, j);
}
