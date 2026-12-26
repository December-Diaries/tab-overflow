// Packages the runtime extension files into a load-unpacked-ready zip.
// Run with: npm run zip
//
// Uses only Node built-ins (zlib) so packaging works without system zip tools.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
const distDir = path.join(root, 'dist');
const outFile = path.join(distDir, `tab-overflow-${manifest.version}.zip`);

const files = ['manifest.json', 'background.js', 'README.md'];

async function addDir(relativeDir, extensions) {
  const dir = path.join(root, relativeDir);
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (extensions && !extensions.some((ext) => entry.name.endsWith(ext))) continue;
    files.push(path.posix.join(relativeDir, entry.name));
  }
}

await addDir('lib', ['.js']);
await addDir('content', ['.js']);
await addDir('popup', ['.html', '.css', '.js']);
await addDir('notification', ['.html', '.css', '.js']);
await addDir('assets/icons', ['.png', '.svg']);
await addDir('assets/fonts', ['.woff2']);

files.sort();

// ---------------------------------------------------------------------------
// Minimal ZIP writer (deflate, no zip64) — enough for a few hundred KB.
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

const now = new Date();
const { time, day } = dosDateTime(now);
const localParts = [];
const centralParts = [];
let offset = 0;

for (const relativePath of files) {
  const absolutePath = path.join(root, relativePath);
  const info = await stat(absolutePath);
  if (!info.isFile()) throw new Error(`Not a file: ${relativePath}`);
  const data = await readFile(absolutePath);
  const name = Buffer.from(relativePath, 'utf8');
  const crc = crc32(data);
  const deflated = deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  const payload = useDeflate ? deflated : data;
  const method = useDeflate ? 8 : 0;

  // Local file header
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0x0800, 6); // UTF-8 names
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(day, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28); // extra length
  localParts.push(local, name, payload);

  // Central directory header
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix, v2.0
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(time, 12);
  central.writeUInt16LE(day, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(payload.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(0, 30); // extra
  central.writeUInt16LE(0, 32); // comment
  central.writeUInt16LE(0, 34); // disk start
  central.writeUInt16LE(0, 36); // internal attrs
  central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, name);

  offset += local.length + name.length + payload.length;
}

const centralDirectory = Buffer.concat(centralParts);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4); // disk
end.writeUInt16LE(0, 6); // central dir start disk
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralDirectory.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20); // comment length

const archive = Buffer.concat([...localParts, centralDirectory, end]);
await mkdir(distDir, { recursive: true });
await writeFile(outFile, archive);

console.log(
  `Packaged ${files.length} files into ${path.relative(root, outFile)} (${(archive.length / 1024).toFixed(1)} KB)`,
);
for (const file of files) console.log(`  ${file}`);
