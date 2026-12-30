/**
 * In-memory annotated region overlay renderer for Selected-File Remote Preview.
 *
 * Uses `sharp` to composite a crisp SVG annotation layer (#1/#2 numbered boxes,
 * points, and freehand lasso contours) over the clean metadata-stripped image
 * bytes, returning a freshly encoded PNG buffer with zero embedded metadata.
 */

import sharp from 'sharp';
import type { RegionAnnotation } from './handoff';

const PALETTE = [
  '#ff3b30', // red
  '#0a84ff', // blue
  '#30d158', // green
  '#ff9f0a', // orange
  '#bf5af2', // purple
  '#64d2ff', // cyan
];

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export interface OverlayRenderResult {
  buffer: Buffer;
  mime: string;
  width: number;
  height: number;
}

export function buildAnnotationSvg(
  width: number,
  height: number,
  annotations: ReadonlyArray<RegionAnnotation>,
): string {
  const minDim = Math.max(1, Math.min(width, height));
  const strokeW = Math.max(2, Math.round(minDim / 260));
  const fontSize = Math.max(12, Math.min(40, Math.round(minDim / 36)));
  const badgePadX = Math.max(5, Math.round(fontSize * 0.4));
  const badgeH = Math.round(fontSize * 1.45);
  const dotR = Math.max(5, Math.round(minDim / 110));

  const elements: string[] = [];

  for (let i = 0; i < annotations.length; i++) {
    const ann = annotations[i];
    const color = PALETTE[i % PALETTE.length];
    const label = `#${ann.index}`;
    const labelText = escapeXml(label);
    const badgeW = Math.max(badgeH, Math.round(label.length * fontSize * 0.65 + badgePadX * 2));

    let badgeX = 4;
    let badgeY = 4;

    if (ann.kind === 'rect' && ann.bbox && ann.bbox.length === 4) {
      const [nx, ny, nw, nh] = ann.bbox;
      const x = clamp01(nx) * width;
      const y = clamp01(ny) * height;
      const w = Math.max(1, clamp01(nw) * width);
      const h = Math.max(1, clamp01(nh) * height);

      elements.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" ` +
        `fill="${color}" fill-opacity="0.14" stroke="#ffffff" stroke-width="${(strokeW + 2).toFixed(1)}" stroke-opacity="0.7" />`,
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" ` +
        `fill="none" stroke="${color}" stroke-width="${strokeW.toFixed(1)}" />`,
      );
      badgeX = Math.max(2, Math.min(width - badgeW - 2, x));
      badgeY = y >= badgeH + 4 ? y - badgeH - 2 : Math.max(2, Math.min(height - badgeH - 2, y + 2));
    } else if (ann.kind === 'point' && ann.points && ann.points.length >= 1) {
      const [nx, ny] = ann.points[0];
      const cx = clamp01(nx) * width;
      const cy = clamp01(ny) * height;
      const outerR = dotR + strokeW * 1.6;
      const tick = dotR * 2.2;

      elements.push(
        `<line x1="${(cx - tick).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + tick).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="#ffffff" stroke-width="${(strokeW + 1).toFixed(1)}" stroke-opacity="0.8" />`,
        `<line x1="${cx.toFixed(1)}" y1="${(cy - tick).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(cy + tick).toFixed(1)}" stroke="#ffffff" stroke-width="${(strokeW + 1).toFixed(1)}" stroke-opacity="0.8" />`,
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${outerR.toFixed(1)}" fill="none" stroke="#ffffff" stroke-width="${(strokeW + 1).toFixed(1)}" />`,
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${dotR.toFixed(1)}" fill="${color}" stroke="#ffffff" stroke-width="${Math.max(1, strokeW * 0.6).toFixed(1)}" />`,
      );
      badgeX = Math.max(2, Math.min(width - badgeW - 2, cx + outerR + 4));
      badgeY = Math.max(2, Math.min(height - badgeH - 2, cy - badgeH / 2));
    } else if (ann.kind === 'lasso' && ann.points && ann.points.length >= 2) {
      const pts = ann.points.map(([px, py]) => `${(clamp01(px) * width).toFixed(1)},${(clamp01(py) * height).toFixed(1)}`).join(' ');
      const [firstX, firstY] = ann.points[0];
      elements.push(
        `<polygon points="${pts}" fill="${color}" fill-opacity="0.14" stroke="#ffffff" stroke-width="${(strokeW + 2).toFixed(1)}" stroke-opacity="0.7" stroke-linejoin="round" />`,
        `<polygon points="${pts}" fill="none" stroke="${color}" stroke-width="${strokeW.toFixed(1)}" stroke-linejoin="round" />`,
      );
      badgeX = Math.max(2, Math.min(width - badgeW - 2, clamp01(firstX) * width));
      badgeY = Math.max(2, Math.min(height - badgeH - 2, clamp01(firstY) * height - badgeH - 2));
    } else {
      continue;
    }

    const textY = badgeY + badgeH - Math.round(fontSize * 0.36);
    elements.push(
      `<g>`,
      `<rect x="${badgeX.toFixed(1)}" y="${badgeY.toFixed(1)}" width="${badgeW.toFixed(1)}" height="${badgeH.toFixed(1)}" rx="5" fill="${color}" stroke="#ffffff" stroke-width="${Math.max(1.5, strokeW * 0.5).toFixed(1)}" />`,
      `<text x="${(badgeX + badgeW / 2).toFixed(1)}" y="${textY.toFixed(1)}" font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff" text-anchor="middle">${labelText}</text>`,
      `</g>`,
    );
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    elements.join('') +
    `</svg>`
  );
}

/**
 * Composite numbered region annotations over an image buffer in memory.
 * Returns a clean, metadata-free PNG buffer.
 */
export async function renderAnnotatedOverlay(
  imageBuffer: Buffer,
  annotations: ReadonlyArray<RegionAnnotation>,
): Promise<OverlayRenderResult> {
  const base = sharp(imageBuffer, { failOn: 'none' });
  const meta = await base.metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (width <= 0 || height <= 0) {
    throw new Error('Unable to determine image dimensions for annotation overlay');
  }

  const svg = buildAnnotationSvg(width, height, annotations);
  const svgBuffer = Buffer.from(svg, 'utf8');

  // Sharp omits EXIF/XMP/IPTC metadata by default unless `.withMetadata()` is called.
  const out = await sharp(imageBuffer, { failOn: 'none' })
    .composite([{ input: svgBuffer, top: 0, left: 0 }])
    .png()
    .toBuffer();

  return {
    buffer: out,
    mime: 'image/png',
    width,
    height,
  };
}
