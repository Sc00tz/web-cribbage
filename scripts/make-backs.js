// Generates the card-back SVGs in public/backs/. Run with: npm run backs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public', 'backs');
fs.mkdirSync(OUT, { recursive: true });

const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 140">${body}</svg>\n`;
// Mirror a motif drawn in the top-left quarter (x<50, y<70) into all four quarters.
const mirror4 = (id) =>
  `<use xlink:href="#${id}"/><use xlink:href="#${id}" transform="matrix(-1 0 0 1 100 0)"/>` +
  `<use xlink:href="#${id}" transform="matrix(1 0 0 -1 0 140)"/><use xlink:href="#${id}" transform="matrix(-1 0 0 -1 100 140)"/>`;
const rot = (id, n, cx = 50, cy = 70, offset = 0) =>
  Array.from({ length: n }, (_, i) => `<use xlink:href="#${id}" transform="rotate(${offset + (360 / n) * i} ${cx} ${cy})"/>`).join('');

function damask({ field, orn, edge }) {
  const q = `<g id="q">
    <path d="M50 21 C39 21 30 28 30 38 C30 47 38 51 43 47.5 C47 44.5 45 39.5 41 40.5" fill="none" stroke="${orn}" stroke-width="2.6" stroke-linecap="round"/>
    <path d="M50 63 C42 63 34 59 28.5 52.5 C23 46 16.5 47.5 16.5 53.5 C16.5 58.5 21.5 60 23.5 56.5" fill="none" stroke="${orn}" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M13 13.5 C21 13.5 26 19 24.5 25.5 C23 31 16.5 30.5 17.5 26" fill="none" stroke="${orn}" stroke-width="2" stroke-linecap="round"/>
    <path d="M34 22 C29 16 21 13.5 15 17 C21 20 27 22.5 34 22 Z" fill="${orn}"/>
    <path d="M12.5 36 C18.5 40 20.5 48 17 56 C12.5 50.5 10.5 43 12.5 36 Z" fill="${orn}"/>
    <path d="M27 64.5 C32 60.5 38 61 42.5 64.5 C38 66.5 32 67 27 64.5 Z" fill="${orn}"/>
    <path d="M38 30 C34 33 33 36 35 40" fill="none" stroke="${orn}" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="41" cy="31" r="1.6" fill="${orn}"/>
    <circle cx="22" cy="40" r="1.4" fill="${orn}"/>
    <circle cx="13" cy="66" r="1.8" fill="${orn}"/>
    <circle cx="29" cy="12.5" r="1.2" fill="${orn}"/>
  </g>`;
  const petal = `<path id="pt" d="M50 70 C45.5 64 45.5 57.5 50 52.5 C54.5 57.5 54.5 64 50 70 Z" fill="${orn}"/>`;
  return svg(`
  <defs>${q}${petal}</defs>
  <rect width="100" height="140" rx="9" fill="${edge}"/>
  <rect x="6" y="6" width="88" height="128" rx="4.5" fill="${field}"/>
  <rect x="8.6" y="8.6" width="82.8" height="122.8" rx="3" fill="none" stroke="${orn}" stroke-width=".9"/>
  ${mirror4('q')}
  <path d="M50 12 C46.5 18 46.5 24 50 30 C53.5 24 53.5 18 50 12 Z M50 128 C46.5 122 46.5 116 50 110 C53.5 116 53.5 122 50 128 Z" fill="${orn}"/>
  <path d="M50 38 C47 43 47 48 50 52 C53 48 53 43 50 38 Z M50 102 C47 97 47 92 50 88 C53 92 53 97 50 102 Z" fill="${orn}"/>
  ${rot('pt', 4, 50, 70, 45)}${rot('pt', 4)}
  <circle cx="50" cy="70" r="4.2" fill="${field}" stroke="${orn}" stroke-width="1.4"/>
  <circle cx="50" cy="70" r="1.5" fill="${orn}"/>`);
}

function mandala({ field, line, edge, accent }) {
  const petal = `<g id="pe"><path d="M50 61 C45 53 45 45 50 37 C55 45 55 53 50 61 Z"/><circle cx="50" cy="46" r="1.8"/></g>`;
  const drop = `<g id="dr"><path d="M50 40 C46.5 35 46.5 30 50 24 C53.5 30 53.5 35 50 40 Z"/><circle cx="50" cy="20.5" r="1.2" fill="${line}" stroke="none"/></g>`;
  const corner = `<g id="co">
    <path d="M10 33 A23 23 0 0 0 33 10"/><path d="M10 26 A16 16 0 0 0 26 10"/>
    <circle cx="16" cy="16" r="3"/><circle cx="16" cy="16" r=".9" fill="${line}"/>
    <path d="M10 44 C16 46 20 52 18 58 C16 52 12 50 10 50"/>
    <circle cx="36" cy="18" r="1.1" fill="${line}" stroke="none"/><circle cx="18" cy="36" r="1.1" fill="${line}" stroke="none"/>
  </g>`;
  const dot = `<circle id="dt" cx="50" cy="38" r=".95" fill="${accent}" stroke="none"/>`;
  return svg(`
  <defs>${petal}${drop}${corner}${dot}</defs>
  <rect width="100" height="140" rx="9" fill="${edge}"/>
  <rect x="6" y="6" width="88" height="128" rx="4.5" fill="${field}"/>
  <g fill="none" stroke="${line}" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
    <rect x="8.6" y="8.6" width="82.8" height="122.8" rx="3"/>
    ${mirror4('co')}
    <ellipse cx="50" cy="70" rx="37" ry="53"/>
    <ellipse cx="50" cy="70" rx="33.5" ry="49" stroke-dasharray="1.2 2.6"/>
    ${rot('pe', 8)}
    <g transform="translate(50 70) scale(.74 1) translate(-50 -70)">${rot('dr', 8, 50, 70, 22.5)}</g>
    <circle cx="50" cy="70" r="9.5"/><circle cx="50" cy="70" r="5.5"/>
    <circle cx="50" cy="70" r="2" fill="${accent}"/>
    <circle cx="50" cy="70" r="27"/>
  </g>
  ${rot('dt', 24)}`);
}

const classic = svg(`
  <defs><pattern id="s" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="8" height="8" fill="#a3283a"/><rect width="4" height="8" fill="#bd3446"/></pattern></defs>
  <rect width="100" height="140" rx="9" fill="#f6f2ea"/>
  <rect x="6" y="6" width="88" height="128" rx="4.5" fill="url(#s)"/>
  <circle cx="50" cy="70" r="14" fill="#ffffff" opacity=".14"/>`);

const backs = {
  'damask-blue': damask({ field: '#2f5a8a', orn: '#f2e4bf', edge: '#f7efd9' }),
  'damask-burgundy': damask({ field: '#6a2027', orn: '#f2e4bf', edge: '#f7efd9' }),
  'mandala-green': mandala({ field: '#1f4a35', line: '#e9d47c', edge: '#f7f5ee', accent: '#e9d47c' }),
  'mandala-blue': mandala({ field: '#1e3f8f', line: '#72c6ec', edge: '#f7f5ee', accent: '#a9e3ff' }),
  classic,
};
for (const [name, body] of Object.entries(backs)) fs.writeFileSync(path.join(OUT, `${name}.svg`), body);
console.log('wrote', Object.keys(backs).join(', '));
