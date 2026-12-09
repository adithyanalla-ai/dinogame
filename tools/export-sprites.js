#!/usr/bin/env node
/*
 * export-sprites.js — writes every sprite in src/sprites.js out as a PNG
 * (transparent background, charcoal #535353 pixels, 2x2 px per art pixel), plus a
 * combined spritesheet.png. No dependencies: uses Node's built-in zlib.
 *
 *   node tools/export-sprites.js            -> public/sprites/*.png
 *   node tools/export-sprites.js --preview  -> also writes tools/preview.png (x4 on white)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Sprites from '../src/sprites.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const COLOR = [0x53, 0x53, 0x53];
const OUT = path.join(__dirname, '..', 'public', 'sprites');

function crc32(buf) {
  let c, crc = ~0;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}
function raster(rows, scale, bg) {
  const w = rows[0].length * scale, h = rows.length * scale;
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const on = rows[(y / scale) | 0].charAt((x / scale) | 0) === '#';
    const i = (y * w + x) * 4;
    if (on) { buf[i] = COLOR[0]; buf[i + 1] = COLOR[1]; buf[i + 2] = COLOR[2]; buf[i + 3] = 255; }
    else if (bg) { buf[i] = buf[i + 1] = buf[i + 2] = 255; buf[i + 3] = 255; }
  }
  return { w, h, buf };
}

fs.mkdirSync(OUT, { recursive: true });
const names = Object.keys(Sprites.DATA);
names.forEach(n => {
  const r = raster(Sprites.DATA[n], Sprites.SCALE, false);
  fs.writeFileSync(path.join(OUT, n + '.png'), png(r.w, r.h, r.buf));
});

// combined sheet (laid out in one row, 8 px padding)
const items = names.map(n => raster(Sprites.DATA[n], Sprites.SCALE, false));
const sheetW = items.reduce((a, i) => a + i.w + 8, 8);
const sheetH = Math.max.apply(null, items.map(i => i.h)) + 16;
const sheet = Buffer.alloc(sheetW * sheetH * 4);
let ox = 8;
items.forEach(it => {
  const oy = sheetH - 8 - it.h;
  for (let y = 0; y < it.h; y++) it.buf.copy(sheet, ((oy + y) * sheetW + ox) * 4, y * it.w * 4, (y + 1) * it.w * 4);
  ox += it.w + 8;
});
fs.writeFileSync(path.join(OUT, 'spritesheet.png'), png(sheetW, sheetH, sheet));
console.log('wrote ' + names.length + ' sprites + spritesheet.png to ' + OUT);

if (process.argv.includes('--preview')) {
  // x4 preview on white, sprites in a grid
  const S = 3, cols = 5, pad = 10;
  const list = names.map(n => raster(Sprites.DATA[n], Sprites.SCALE * S, true));
  const cw = Math.max.apply(null, list.map(i => i.w)) + pad, ch = Math.max.apply(null, list.map(i => i.h)) + pad;
  const rowsN = Math.ceil(list.length / cols);
  const W = cw * cols + pad, H = ch * rowsN + pad;
  const out = Buffer.alloc(W * H * 4, 255);
  list.forEach((it, idx) => {
    const gx = pad + (idx % cols) * cw, gy = pad + ((idx / cols) | 0) * ch;
    for (let y = 0; y < it.h; y++) it.buf.copy(out, ((gy + y) * W + gx) * 4, y * it.w * 4, (y + 1) * it.w * 4);
  });
  fs.writeFileSync(path.join(__dirname, 'preview.png'), png(W, H, out));
  console.log('preview.png ' + W + 'x' + H);
}
