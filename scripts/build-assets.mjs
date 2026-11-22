import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { fileKindIcons, folderIcon } from './file-kind-icons.mjs';

// Only glyphs actually referenced by the UI are emitted. Every name here must appear either
// as icon('name') / icons.svg#i-name in public/, as a nav id in app.js's shell(), or as a
// fileKind() return value — otherwise it is dead weight in the sprite.
// File kinds use the hand-drawn filled badges in file-kind-icons.mjs, so the outline archive/image/
// code/video/audio glyphs they replaced are gone. `cut` and `paste` were added to the shipped sprite
// by hand from a slightly different Tabler revision, so listing them here keeps a regeneration from
// dropping the two buttons' glyphs.
const icons = { grid: 'layout-grid', share: 'share', user: 'user', users: 'users', upload: 'upload', download: 'download', link: 'link', copy: 'copy', cut: 'cut', paste: 'clipboard', trash: 'trash', close: 'x', plus: 'plus', search: 'search', refresh: 'refresh', more: 'dots', file: 'file', lock: 'lock', activity: 'activity', chart: 'chart-bar', alert: 'alert-triangle', 'arrow-right': 'arrow-right', 'arrow-left': 'arrow-left', 'level-up': 'arrow-bar-to-up', chevron: 'chevron-down', logout: 'logout', sun: 'sun', moon: 'moon', external: 'arrow-up-right', shield: 'shield-check', document: 'file-text' };
const symbols = [`<symbol id="i-folder" viewBox="0 0 24 24">${folderIcon}</symbol>`];
for (const [name, file] of Object.entries(icons)) {
  const svg = await readFile(`node_modules/@tabler/icons/icons/outline/${file}.svg`, 'utf8');
  const body = svg.match(/<svg[^>]*>([\s\S]*?)<\/svg>/)[1];
  symbols.push(`<symbol id="i-${name}" viewBox="0 0 24 24">${body}</symbol>`);
}
for (const [name, body] of Object.entries(fileKindIcons)) {
  symbols.push(`<symbol id="i-${name}" viewBox="0 0 24 24">${body}</symbol>`);
}
await writeFile('public/images/icons.svg', `<svg xmlns="http://www.w3.org/2000/svg">${symbols.join('\n')}</svg>`);
await mkdir('public/fonts', { recursive: true });
await mkdir('public/licenses', { recursive: true });
await mkdir('public/vendor', { recursive: true });
await copyFile('node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2', 'public/fonts/manrope-latin.woff2');
await copyFile('node_modules/@tabler/icons/LICENSE', 'public/licenses/tabler.txt');
await copyFile('node_modules/@fontsource-variable/manrope/LICENSE', 'public/licenses/manrope.txt');
await copyFile('node_modules/qrcode-generator/qrcode.js', 'public/vendor/qrcode.js');
await copyFile('node_modules/hash-wasm/dist/sha256.umd.min.js', 'public/vendor/sha256.js');
await copyFile('node_modules/hash-wasm/LICENSE', 'public/licenses/hash-wasm.txt');
console.log(`Generated ${symbols.length} local symbols, Manrope font and local QR generator.`);
