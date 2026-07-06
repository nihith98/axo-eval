import type { EvalReport } from '../types.js';

/** Format 0..1 accuracy as a percent string (no decimals >=10%, one below). */
export function formatPct(accuracy: number): string {
  const pct = accuracy * 100;
  return pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
}

function badgeColor(accuracy: number): string {
  if (accuracy >= 0.8) return '#3fb950';
  if (accuracy >= 0.6) return '#d29922';
  return '#f85149';
}

/** Flat shields.io-style SVG badge: grounded accuracy (fallback cold). */
export function renderBadge(report: EvalReport): string {
  const score =
    report.scores.grounded.graded > 0 ? report.scores.grounded.accuracy : report.scores.cold.accuracy;
  const label = 'agent answer accuracy';
  const value = formatPct(score);
  const color = badgeColor(score);

  const labelWidth = 6 * label.length + 12;
  const valueWidth = 7 * value.length + 12;
  const total = labelWidth + valueWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${label}: ${value}">
  <rect width="${labelWidth}" height="20" fill="#555"/>
  <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${color}"/>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${labelWidth / 2}" y="14">${label}</text>
    <text x="${labelWidth + valueWidth / 2}" y="14">${value}</text>
  </g>
</svg>`;
}
