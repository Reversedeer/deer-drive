import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';

const icons = { folder:'folder', grid:'layout-grid', share:'share', user:'user', users:'users', settings:'settings', upload:'upload', download:'download', link:'link', copy:'copy', trash:'trash', close:'x', plus:'plus', search:'search', refresh:'refresh', more:'dots', file:'file', lock:'lock', key:'key', activity:'activity', chart:'chart-bar', check:'check', alert:'alert-triangle', menu:'menu-2', 'arrow-right':'arrow-right', chevron:'chevron-down', clock:'clock', logout:'logout', sun:'sun', moon:'moon', monitor:'device-desktop', external:'arrow-up-right', shield:'shield-check', archive:'file-zip', document:'file-text', image:'photo', code:'file-code', video:'movie', audio:'music' };
// Preserve the existing DeerDrive brand mark; all UI glyphs use the Tabler family.
const brand = await readFile('scripts/deer-mark.svg', 'utf8');
// A compact application badge derived from the established deer artwork.
const logo = brand.replace(/<symbol[^>]*>/, '<g transform="translate(8 8)" fill="none" stroke="#285c85" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" color="#285c85">').replace('</symbol>', '</g>');
await writeFile('public/logo.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="DeerDrive"><rect width="64" height="64" rx="16" fill="#c5e4ff"/>${logo}</svg>`);
const symbols = [brand];
for (const [name, file] of Object.entries(icons)) {
  const svg = await readFile(`node_modules/@tabler/icons/icons/outline/${file}.svg`, 'utf8');
  const body = svg.match(/<svg[^>]*>([\s\S]*?)<\/svg>/)[1];
  symbols.push(`<symbol id="i-${name}" viewBox="0 0 24 24">${body}</symbol>`);
}
await writeFile('public/icons.svg', `<svg xmlns="http://www.w3.org/2000/svg">${symbols.join('\n')}</svg>`);
await mkdir('public/fonts', { recursive: true });
await mkdir('public/licenses', { recursive: true });
await copyFile('node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2', 'public/fonts/manrope-latin.woff2');
await copyFile('node_modules/@tabler/icons/LICENSE', 'public/licenses/tabler.txt');
await copyFile('node_modules/@fontsource-variable/manrope/LICENSE', 'public/licenses/manrope.txt');
console.log(`Generated ${symbols.length} local symbols and Manrope font.`);
