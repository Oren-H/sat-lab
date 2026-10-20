/**
 * Turn a chart into a standalone, self-describing SVG (title, subtitle and
 * legend drawn in) and optionally rasterise it to PNG.
 */

import type { ChartDef, LegendItem } from './builders';
import type { ChartTheme } from './theme';

const NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Greedy word wrap by an approximate character budget. */
function wrap(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && (line + ' ' + word).length > maxChars) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

function swatch(item: LegendItem, x: number, y: number): SVGElement {
  switch (item.shape) {
    case 'line':
      return el('line', { x1: x, y1: y, x2: x + 16, y2: y, stroke: item.color, 'stroke-width': 2, 'stroke-linecap': 'round' });
    case 'dot':
      return el('circle', { cx: x + 5, cy: y, r: 4.5, fill: item.color });
    case 'ring':
      return el('circle', { cx: x + 5, cy: y, r: 4, fill: 'none', stroke: item.color, 'stroke-width': 1.5 });
    case 'rect':
      return el('rect', { x, y: y - 5, width: 12, height: 10, rx: 2, fill: item.color });
  }
}

export interface ExportedSvg {
  svg: string;
  width: number;
  height: number;
}

export function chartToSvg(def: ChartDef, t: ChartTheme, width = 880): ExportedSvg {
  const pad = 24;
  const plotEl = def.render(t, width - 2 * pad);
  const plotSvg = (plotEl instanceof SVGSVGElement ? plotEl : plotEl.querySelector('svg')) as SVGSVGElement;
  const plotW = Number(plotSvg.getAttribute('width')) || width - 2 * pad;
  const plotH = Number(plotSvg.getAttribute('height')) || 300;

  const root = el('svg', { xmlns: NS, 'font-family': t.font });
  const header = el('g', {});
  let y = pad + 14;
  const title = el('text', { x: pad, y, 'font-size': 16, 'font-weight': 600, fill: t.ink });
  title.textContent = def.title;
  header.appendChild(title);
  for (const line of wrap(def.subtitle, Math.floor((width - 2 * pad) / 6.6))) {
    y += 18;
    const sub = el('text', { x: pad, y, 'font-size': 12, fill: t.ink2 });
    sub.textContent = line;
    header.appendChild(sub);
  }
  const legend = def.legend(t);
  if (legend.length) {
    y += 24;
    let x = pad;
    for (const item of legend) {
      const w = 22 + item.label.length * 6.8 + 18;
      if (x + w > width - pad) {
        x = pad;
        y += 20;
      }
      header.appendChild(swatch(item, x, y - 4));
      const label = el('text', { x: x + 22, y, 'font-size': 12, fill: t.ink2 });
      label.textContent = item.label;
      header.appendChild(label);
      x += w;
    }
  }
  const top = y + 16;
  const height = Math.ceil(top + plotH + pad);
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  root.appendChild(el('rect', { width, height, fill: t.surface }));
  root.appendChild(header);
  plotSvg.setAttribute('x', String(pad));
  plotSvg.setAttribute('y', String(top));
  plotSvg.setAttribute('width', String(plotW));
  plotSvg.setAttribute('height', String(plotH));
  root.appendChild(plotSvg);
  const svg = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(root);
  return { svg, width, height };
}

export async function svgToPng({ svg, width, height }: ExportedSvg, scale = 2): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
