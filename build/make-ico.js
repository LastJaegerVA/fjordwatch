// Builds build/icon.ico from the PNG sizes in build/icons (PNG-compressed ICO,
// supported by Windows Vista and newer).
const fs = require('fs');
const path = require('path');
const sizes = [16, 24, 32, 48, 64, 128, 256];
const imgs = sizes.map((s) => fs.readFileSync(path.join(__dirname, 'icons', `${s}x${s}.png`)));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(imgs.length, 4);
const dir = Buffer.alloc(16 * imgs.length);
let offset = 6 + dir.length;
imgs.forEach((img, i) => {
  const s = sizes[i];
  dir.writeUInt8(s >= 256 ? 0 : s, i * 16);
  dir.writeUInt8(s >= 256 ? 0 : s, i * 16 + 1);
  dir.writeUInt8(0, i * 16 + 2); dir.writeUInt8(0, i * 16 + 3);
  dir.writeUInt16LE(1, i * 16 + 4); dir.writeUInt16LE(32, i * 16 + 6);
  dir.writeUInt32LE(img.length, i * 16 + 8); dir.writeUInt32LE(offset, i * 16 + 12);
  offset += img.length;
});
fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([header, dir, ...imgs]));
console.log('icon.ico', offset, 'bytes');
