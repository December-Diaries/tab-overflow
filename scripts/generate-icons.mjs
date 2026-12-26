// Generates the extension's PNG icons from the Tab Overflow brand mark.
// Run with: npm run icons

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'assets', 'icons');

const markSvg = (size) => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">
  <rect x="1" y="1" width="30" height="30" rx="9" fill="#111111"/>
  <rect x="7" y="8" width="18" height="4" rx="2" fill="#FAFAF7"/>
  <rect x="7" y="14" width="18" height="4" rx="2" fill="#A8A8A4"/>
  <rect x="7" y="20" width="11" height="4" rx="2" fill="#C4C6CC"/>
</svg>`;

const sizes = [16, 32, 48, 128];

await mkdir(outDir, { recursive: true });

for (const size of sizes) {
  const svg = Buffer.from(markSvg(size));
  const png = await sharp(svg, { density: 384 })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  const target = path.join(outDir, `icon-${size}.png`);
  await writeFile(target, png);
  console.log(`wrote ${path.relative(root, target)} (${png.length} bytes)`);
}

// Source SVG kept beside the PNGs so the icon can be regenerated or reused.
await writeFile(path.join(outDir, 'icon.svg'), markSvg(128).trim() + '\n');
console.log('wrote assets/icons/icon.svg');
