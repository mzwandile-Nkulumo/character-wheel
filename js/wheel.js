// SVG radar ("character wheel") renderer. Returns a markup string.
// axes:   [{ label, sub, color }]
// series: [{ values: [0..1], stroke, fill, dashed, dots, width }]
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const MONO = `'JetBrains Mono','Cascadia Mono',Consolas,ui-monospace,Menlo,monospace`;
const cut = (t, n) => (Array.from(t).length > n ? Array.from(t).slice(0, n - 1).join('') + '…' : t);

export function wheelSVG({ axes, series, size = 320, labels = true, rings = 5, colors = {}, attrs = 'width="100%"' }) {
  const C = { grid: 'var(--grid)', text: 'var(--text)', ...colors };
  const n = axes.length;
  if (n < 3) return '';
  const c = size / 2;
  const R = size * (labels ? 0.35 : 0.46);
  const ang = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const P = (i, f) => [c + Math.cos(ang(i)) * R * f, c + Math.sin(ang(i)) * R * f];
  const pts = (arr) => arr.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  let g = '';
  for (let k = 1; k <= rings; k++) {
    g += `<polygon points="${pts(axes.map((_, i) => P(i, k / rings)))}" style="fill:none;stroke:${C.grid};stroke-width:${k === rings ? 1.4 : 1}"/>`;
  }
  axes.forEach((_, i) => {
    const [x, y] = P(i, 1);
    g += `<line x1="${c}" y1="${c}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" style="stroke:${C.grid};stroke-width:1"/>`;
  });
  for (const s of series) {
    const p = s.values.map((v, i) => P(i, Math.max(0.02, Math.min(1, Number(v) || 0))));
    g += `<polygon points="${pts(p)}" style="fill:${s.fill || 'none'};stroke:${s.stroke};stroke-width:${s.width || 2};stroke-linejoin:round${s.dashed ? ';stroke-dasharray:5 4' : ''}"/>`;
    if (s.dots) p.forEach(([x, y], i) => { g += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(size / 85).toFixed(1)}" style="fill:${axes[i].color || s.stroke}"/>`; });
  }
  if (labels) {
    const fs = size * 0.042, lh = fs * 1.15;
    axes.forEach((ax, i) => {
      const [x, y] = P(i, 1.12);
      const cos = Math.cos(ang(i)), sin = Math.sin(ang(i));
      const anchor = Math.abs(cos) < 0.3 ? 'middle' : cos > 0 ? 'start' : 'end';
      const y1 = sin < -0.3 ? y - lh * 0.6 : sin > 0.3 ? y + lh * 0.7 : y - lh * 0.1;
      g += `<text x="${x.toFixed(1)}" y="${y1.toFixed(1)}" text-anchor="${anchor}" style="font-family:${MONO};font-size:${fs.toFixed(1)}px;fill:${C.text}">${esc(cut(ax.label, 13))}`;
      if (ax.sub) g += `<tspan x="${x.toFixed(1)}" dy="${lh.toFixed(1)}" style="fill:${ax.color || C.text};font-size:${(fs * 0.88).toFixed(1)}px">${esc(ax.sub)}</tspan>`;
      g += '</text>';
    });
  }
  const padX = labels ? size * 0.2 : 0;
  const label = esc(axes.map((a) => `${a.label} ${a.sub || ''}`).join(', '));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-padX} 0 ${size + padX * 2} ${size}" ${attrs} role="img" aria-label="Character wheel: ${label}">${g}</svg>`;
}
