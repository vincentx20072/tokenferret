// Generates Token Ferret artwork from the sprite data in src/mascot (run `npm run build` first):
//   assets/mascot/token-ferret.svg      animated idle pose (README)
//   assets/mascot/<state>.svg           one animated SVG per state
//   assets/mascot/token-ferret.png      still idle pose, nearest-neighbour, transparent
//   assets/mascot/preview-sheet.png     six still poses in state order, transparent
//   assets/mascot/social-preview.png    1280×640 card for the GitHub social preview
// Output is deterministic, so CI can check the committed files are current.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { mascotFrames, MASCOT_STATES, MASCOT_WIDTH, MASCOT_HEIGHT, PALETTE } = await import('../dist/mascot/sprite.js');
const { renderMascotSvg } = await import('../dist/mascot/render.js');
const out = path.join(root, 'assets', 'mascot');
fs.mkdirSync(out, { recursive: true });

const write = (name, data) => {
  fs.writeFileSync(path.join(out, name), data);
  console.error(`wrote assets/mascot/${name}`);
};

write('token-ferret.svg', renderMascotSvg('idle', { scale: 8, title: 'Token Ferret' }));
for (const s of MASCOT_STATES) write(`${s}.svg`, renderMascotSvg(s, { scale: 6 }));

/** Minimal RGBA PNG encoder. */
function png(width, height, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/** Paint a frame at `scale` into an RGBA canvas at (ox, oy). */
function paint(canvas, cw, pixels, scale, ox, oy) {
  for (let y = 0; y < MASCOT_HEIGHT; y++) {
    for (let x = 0; x < MASCOT_WIDTH; x++) {
      const k = pixels[y][x];
      if (k === '.') continue;
      const [r, g, b] = hex(PALETTE[k]);
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = ((oy + y * scale + dy) * cw + ox + x * scale + dx) * 4;
          canvas[i] = r;
          canvas[i + 1] = g;
          canvas[i + 2] = b;
          canvas[i + 3] = 255;
        }
      }
    }
  }
}

const idle = mascotFrames('idle')[0].pixels;

{
  const scale = 8;
  const w = MASCOT_WIDTH * scale;
  const h = MASCOT_HEIGHT * scale;
  const canvas = Buffer.alloc(w * h * 4); // transparent
  paint(canvas, w, idle, scale, 0, 0);
  write('token-ferret.png', png(w, h, canvas));
}

{
  const scale = 4;
  const tileWidth = MASCOT_WIDTH * scale;
  const tileHeight = MASCOT_HEIGHT * scale;
  const w = tileWidth * 3;
  const h = tileHeight * 2;
  const canvas = Buffer.alloc(w * h * 4);
  for (const [i, state] of MASCOT_STATES.entries()) {
    paint(canvas, w, mascotFrames(state)[0].pixels, scale, (i % 3) * tileWidth, Math.floor(i / 3) * tileHeight);
  }
  write('preview-sheet.png', png(w, h, canvas));
}

{
  const w = 1280;
  const h = 640;
  const canvas = Buffer.alloc(w * h * 4);
  const [r, g, b] = hex('#fbf3e4');
  for (let i = 0; i < w * h; i++) canvas.set([r, g, b, 255], i * 4);
  const scale = 9;
  paint(canvas, w, idle, scale, Math.round((w - MASCOT_WIDTH * scale) / 2), Math.round((h - MASCOT_HEIGHT * scale) / 2));
  write('social-preview.png', png(w, h, canvas));
}
