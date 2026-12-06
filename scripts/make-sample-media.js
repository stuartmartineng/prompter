#!/usr/bin/env node
'use strict';
// Generates sample media for demo questions, with no dependencies:
// PNG (chart), SVG (mockups), animated GIF (loading indicators), WAV (chimes).
// Output: examples/media/

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'examples', 'media');
fs.mkdirSync(OUT, { recursive: true });
const write = (name, data) => { fs.writeFileSync(path.join(OUT, name), data); console.log(`wrote ${name} (${data.length} bytes)`); };

// ---------- PNG ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, px) { // px: Uint8Array RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(px.buffer, y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function canvas(w, h, bg) {
  const px = new Uint8Array(w * h * 3);
  const rect = (x0, y0, rw, rh, [r, g, b]) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y0 + rh); y++) {
      for (let x = Math.max(0, x0); x < Math.min(w, x0 + rw); x++) { const i = (y * w + x) * 3; px[i] = r; px[i + 1] = g; px[i + 2] = b; }
    }
  };
  rect(0, 0, w, h, bg);
  return { px, rect };
}
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

// 7-day forecast bar chart (highs and lows).
{
  const W = 800; const H = 450;
  const { px, rect } = canvas(W, H, hex('#ffffff'));
  const highs = [18, 21, 24, 22, 17, 15, 19];
  const lows = [9, 11, 14, 13, 8, 6, 10];
  const base = 400; const scale = 13;
  for (let t = 0; t <= 25; t += 5) rect(60, base - t * scale, 700, 1, hex('#e6e3dc'));
  rect(60, base, 700, 2, hex('#9a9488'));
  highs.forEach((hi, i) => {
    const x = 85 + i * 100;
    rect(x, base - hi * scale, 34, hi * scale, hex('#c2410c'));
    rect(x + 38, base - lows[i] * scale, 34, lows[i] * scale, hex('#2563eb'));
  });
  write('forecast-chart.png', png(W, H, px));
}

// ---------- SVG mockups ----------
function mockup(variant) {
  const frame = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500" font-family="Segoe UI, sans-serif">
<rect width="800" height="500" fill="#fbfaf8"/>
<rect width="800" height="56" fill="#ffffff"/><rect y="56" width="800" height="1" fill="#e6e3dc"/>
<text x="28" y="35" font-size="20" font-weight="700" fill="#1d1b17">Pantry</text>
<text x="560" y="35" font-size="14" fill="#6b665c">Recipes   Collections   Sign in</text>
${inner}
</svg>`;
  const card = (x, y, w, h, color, title) => `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#fff" stroke="#e6e3dc"/>
<rect x="${x}" y="${y}" width="${w}" height="${h * 0.62}" rx="10" fill="${color}"/><text x="${x + 12}" y="${y + h * 0.62 + 26}" font-size="14" font-weight="600" fill="#1d1b17">${title}</text>
<text x="${x + 12}" y="${y + h * 0.62 + 46}" font-size="12" fill="#6b665c">25 min · Easy</text></g>`;
  if (variant === 'a') {
    return frame(`<rect x="0" y="57" width="800" height="190" fill="#c2410c"/>
<text x="40" y="140" font-size="34" font-weight="700" fill="#fff">What's for dinner?</text>
<rect x="40" y="165" width="420" height="44" rx="8" fill="#fff"/><text x="56" y="193" font-size="15" fill="#9a9488">Search 12,000 recipes…</text>
${card(40, 275, 230, 200, '#f3c6a8', 'Lemon orzo')}${card(285, 275, 230, 200, '#bfdbfe', 'Miso salmon')}${card(530, 275, 230, 200, '#bbf7d0', 'Herb frittata')}`);
  }
  if (variant === 'b') {
    return frame(`<rect x="40" y="80" width="720" height="44" rx="22" fill="#fff" stroke="#d6d2c8"/><text x="64" y="108" font-size="15" fill="#9a9488">Search recipes, ingredients, cuisines…</text>
${['Quick', 'Vegetarian', 'One-pot', 'Baking', 'Under $10'].map((t, i) => `<rect x="${40 + i * 120}" y="140" width="108" height="30" rx="15" fill="#fff1e8" stroke="#f3c6a8"/><text x="${56 + i * 120}" y="160" font-size="13" fill="#c2410c">${t}</text>`).join('')}
${card(40, 190, 170, 140, '#f3c6a8', 'Lemon orzo')}${card(225, 190, 170, 140, '#bfdbfe', 'Miso salmon')}${card(410, 190, 170, 140, '#bbf7d0', 'Frittata')}${card(595, 190, 165, 140, '#fde68a', 'Dal')}
${card(40, 345, 170, 140, '#ddd6fe', 'Ramen')}${card(225, 345, 170, 140, '#fecaca', 'Shakshuka')}${card(410, 345, 170, 140, '#a5f3fc', 'Poke')}${card(595, 345, 165, 140, '#e9d5ff', 'Risotto')}`);
  }
  return frame(`<rect x="40" y="80" width="460" height="390" rx="12" fill="#fde68a"/>
<text x="64" y="380" font-size="13" font-weight="600" fill="#92400e">RECIPE OF THE DAY</text>
<text x="64" y="414" font-size="28" font-weight="700" fill="#1d1b17">Slow-roasted tomato soup</text>
<text x="64" y="444" font-size="14" fill="#78716c">45 min · Serves 4</text>
<text x="525" y="100" font-size="13" font-weight="600" fill="#6b665c">TRENDING</text>
${['Lemon orzo', 'Miso salmon', 'Herb frittata', 'Red lentil dal'].map((t, i) => `<rect x="525" y="${115 + i * 88}" width="235" height="76" rx="10" fill="#fff" stroke="#e6e3dc"/><rect x="535" y="${125 + i * 88}" width="56" height="56" rx="8" fill="${['#f3c6a8', '#bfdbfe', '#bbf7d0', '#fecaca'][i]}"/><text x="603" y="${150 + i * 88}" font-size="14" font-weight="600" fill="#1d1b17">${t}</text><text x="603" y="${170 + i * 88}" font-size="12" fill="#6b665c">${20 + i * 5} min</text>`).join('')}`);
}
for (const v of ['a', 'b', 'c']) write(`homepage-layout-${v}.svg`, Buffer.from(mockup(v)));

// ---------- animated GIF ----------
function lzw(minCode, idx) {
  const clear = 1 << minCode; const eoi = clear + 1;
  let size = minCode + 1; let next = eoi + 1; let table = new Map();
  const out = []; let cur = 0; let bits = 0;
  const emit = (c) => { cur |= c << bits; bits += size; while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; } };
  emit(clear);
  let prefix = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i]; const key = (prefix << 8) | k;
    const code = table.get(key);
    if (code !== undefined) { prefix = code; continue; }
    emit(prefix);
    if (next === 4096) { emit(clear); next = eoi + 1; size = minCode + 1; table = new Map(); } else {
      if (next >= (1 << size)) size++;
      table.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (bits > 0) out.push(cur & 255);
  return out;
}
function gif(w, h, palette, frames, delayCs) { // palette: 4 hex colors; frames: Uint8Array index buffers
  const parts = [Buffer.from('GIF89a')];
  const lsd = Buffer.alloc(7); lsd.writeUInt16LE(w, 0); lsd.writeUInt16LE(h, 2); lsd[4] = 0xf1; // global table, 4 colors
  parts.push(lsd, Buffer.from(palette.flatMap(hex)));
  parts.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0'), 0x03, 0x01, 0x00, 0x00, 0x00])); // loop forever
  for (const f of frames) {
    parts.push(Buffer.from([0x21, 0xf9, 0x04, 0x04, delayCs & 255, delayCs >> 8, 0x00, 0x00]));
    const id = Buffer.alloc(10); id[0] = 0x2c; id.writeUInt16LE(w, 5); id.writeUInt16LE(h, 7);
    parts.push(id, Buffer.from([2]));
    const data = lzw(2, f);
    for (let i = 0; i < data.length; i += 255) {
      const block = data.slice(i, i + 255);
      parts.push(Buffer.from([block.length, ...block]));
    }
    parts.push(Buffer.from([0]));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}
function frameBuf(w, h, draw) {
  const f = new Uint8Array(w * h);
  const circle = (cx, cy, r, c) => {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        if (x >= 0 && y >= 0 && x < w && y < h && (x - cx) ** 2 + (y - cy) ** 2 <= r * r) f[y * w + x] = c;
      }
    }
  };
  const rect = (x0, y0, rw, rh, c) => {
    for (let y = y0; y < y0 + rh; y++) for (let x = x0; x < x0 + rw; x++) if (x >= 0 && x < w && y >= 0 && y < h) f[y * w + x] = c;
  };
  draw({ circle, rect });
  return f;
}
const PAL = ['#ffffff', '#f3c6a8', '#c2410c', '#e6e3dc'];
// Spinner: 12 dots in a ring with a bright head and a fading tail.
write('loading-spinner.gif', gif(160, 160, PAL, Array.from({ length: 12 }, (_, t) => frameBuf(160, 160, ({ circle }) => {
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const age = (t - i + 12) % 12;
    circle(80 + Math.cos(a) * 52, 80 + Math.sin(a) * 52, 9, age === 0 ? 2 : age < 3 ? 1 : 3);
  }
})), 8));
// Progress bar: an indeterminate stripe sweeping across a track.
write('loading-bar.gif', gif(240, 60, PAL, Array.from({ length: 16 }, (_, t) => frameBuf(240, 60, ({ rect }) => {
  rect(20, 24, 200, 12, 3);
  const x = Math.round(-60 + (t / 16) * 260);
  rect(Math.max(20, x), 24, Math.min(x + 70, 220) - Math.max(20, x), 12, 2);
})), 6));

// ---------- WAV ----------
function wav(samples, rate = 44100) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(Math.max(-1, Math.min(1, s)) * 32767 | 0, i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
function tone(out, start, dur, freq, vol = 0.5, decay = 6) {
  const rate = 44100;
  for (let i = 0; i < dur * rate; i++) {
    const t = i / rate;
    const env = Math.min(1, t * 200) * Math.exp(-t * decay);
    const v = vol * env * (Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(4 * Math.PI * freq * t));
    out[Math.floor(start * rate) + i] += v;
  }
}
const silence = (sec) => new Float32Array(Math.ceil(sec * 44100));
{ const s = silence(0.6); tone(s, 0, 0.18, 660, 0.4, 8); tone(s, 0.16, 0.4, 880, 0.4, 6); write('chime-two-tone.wav', wav(s)); }
{ const s = silence(1.2); tone(s, 0, 1.1, 1046.5, 0.45, 3.5); write('chime-soft-ding.wav', wav(s)); }
{ const s = silence(0.5); [0, 0.11, 0.22].forEach((t) => tone(s, t, 0.08, 1318.5, 0.35, 20)); write('chime-triple-blip.wav', wav(s)); }
