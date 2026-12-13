// Shareable image card (PNG) built from the share payload only — same privacy as the link.
import { wheelSVG, esc } from './wheel.js';
import { niceMax, mixHex, DEFAULT_ACCENT } from './engine.js';

const MONO = `'JetBrains Mono','Cascadia Mono',Consolas,ui-monospace,Menlo,monospace`;
const W = 1080, H = 1350;

export function cardSVG(p) {
  const A = p.a || DEFAULT_ACCENT, HI = mixHex(A, '#ffffff', 0.38);
  const max = niceMax(Math.max(...p.c.map((c) => c[3])));
  const wheel = wheelSVG({
    axes: p.c.map(([name, color, , v]) => ({ label: name, sub: `Lv ${Math.floor(v)}`, color })),
    series: [{ values: p.c.map((c) => c[3] / max), stroke: HI, fill: `${A}47`, dots: true, width: 3 }],
    size: 640, colors: { grid: '#2a3133', text: '#d8dddc' }, attrs: `x="40" y="330" width="1000" height="${640 * 1000 / 896}"`,
  });
  const t = (x, y, size, fill, text, extra = '') =>
    `<text x="${x}" y="${y}" style="font-family:${MONO};font-size:${size}px;fill:${fill}" ${extra}>${esc(text)}</text>`;
  const barW = 560;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#0b0d0e"/>
  <rect x="24" y="24" width="${W - 48}" height="${H - 48}" rx="28" fill="#111416" stroke="#23292b" stroke-width="2"/>
  <rect x="24" y="24" width="${W - 48}" height="8" rx="4" fill="${A}"/>
  ${t(80, 112, 28, A, '// CHARACTER WHEEL', 'letter-spacing="3"')}
  ${t(80, 200, 68, '#d8dddc', p.n.toUpperCase(), 'font-weight="700"')}
  ${t(80, 252, 32, HI, `${p.r} · ${p.k}`)}
  ${t(W - 80, 200, 92, '#d8dddc', `LV ${p.l}`, 'text-anchor="end" font-weight="700"')}
  <rect x="80" y="282" width="${barW}" height="14" rx="7" fill="#23292b"/>
  <rect x="80" y="282" width="${Math.max(14, barW * p.f).toFixed(0)}" height="14" rx="7" fill="${A}"/>
  ${t(W - 80, 297, 26, '#7c8685', `${p.x} XP${p.s ? `  ·  ▲ ${p.s}-day streak` : ''}`, 'text-anchor="end"')}
  ${wheel}
  ${p.m ? t(W / 2, H - 150, 30, '#a9b3b1', `“${p.m}”`, 'text-anchor="middle" font-style="italic"') : ''}
  ${t(W / 2, H - 80, 24, '#4a5352', 'levels only · no entries shared', 'text-anchor="middle"')}
</svg>`;
}

export async function cardPNG(p) {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(cardSVG(p));
  await img.decode();
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  cv.getContext('2d').drawImage(img, 0, 0, W, H);
  return new Promise((res) => cv.toBlob(res, 'image/png'));
}
