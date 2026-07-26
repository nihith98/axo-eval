import type { AnswerResult, EvalReport, QuestionCategory, QuestionResult } from '../types.js';
import { formatPct, isLowConfidence } from './badge.js';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const verdictBadge = (a: AnswerResult) => {
  if (a.error) return `<span class="tag err">error</span>`;
  const v = a.verdict ?? 'ungraded';
  const cls = v === 'correct' ? 'ok' : v === 'partial' ? 'warn' : 'bad';
  const hall = a.hallucinated ? ` <span class="tag hall">hallucination</span>` : '';
  return `<span class="tag ${cls}">${v}</span>${hall}`;
};

const CATEGORY_LABEL: Record<QuestionCategory, string> = {
  direct: 'Direct',
  'semantic-stress': 'Semantic stress',
  ambiguous: 'Ambiguous',
  'edge-case': 'Edge case',
};
const CATEGORY_ORDER: QuestionCategory[] = ['direct', 'semantic-stress', 'ambiguous', 'edge-case'];

const categoryTag = (c?: QuestionCategory) =>
  c && c !== 'direct' ? ` <span class="tag cat">${esc(CATEGORY_LABEL[c])}</span>` : '';

/**
 * Self-contained, offline-readable HTML report. Order: headline scores,
 * error list (the shareable object), full Q&A appendix.
 */
export function renderHtml(report: EvalReport): string {
  const { cold, grounded, delta } = report.scores;
  const deltaSigned = `${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}%`;
  const site = report.site.title ?? report.site.url;

  const errors = report.questions.filter(
    (q) => q.answers.cold.verdict === 'incorrect' || q.answers.grounded.verdict === 'incorrect',
  );

  const errorCards = errors
    .map((q) => {
      const bad = q.answers.cold.verdict === 'incorrect' ? q.answers.cold : q.answers.grounded;
      const which = q.answers.cold.verdict === 'incorrect' ? 'cold' : 'grounded';
      return `<div class="card">
  <div class="q">${esc(q.question)}</div>
  <div class="row"><span class="lbl">Model said (${which})</span><div class="ans bad-border">${esc(bad.text.slice(0, 600))}</div></div>
  <div class="row"><span class="lbl">What the docs actually say</span><div class="ans ok-border">${esc(q.sourcePassage.slice(0, 600))}<div class="src"><a href="${esc(q.sourceUrl)}">${esc(q.sourceUrl)}</a></div></div></div>
</div>`;
    })
    .join('\n');

  const appendixRows = report.questions
    .map(
      (q: QuestionResult, i: number) => `<details class="qa">
  <summary><span class="num">${i + 1}</span> ${esc(q.question)}${categoryTag(q.category)} — cold: ${verdictBadge(q.answers.cold)} · grounded: ${verdictBadge(q.answers.grounded)}</summary>
  <div class="row"><span class="lbl">Cold answer</span><div class="ans">${esc(q.answers.cold.text || q.answers.cold.error || '')}</div></div>
  <div class="row"><span class="lbl">Grounded answer</span><div class="ans">${esc(q.answers.grounded.text || q.answers.grounded.error || '')}</div></div>
  <div class="row"><span class="lbl">Source passage</span><div class="ans">${esc(q.sourcePassage)}<div class="src"><a href="${esc(q.sourceUrl)}">${esc(q.sourceUrl)}</a></div></div></div>
</details>`,
    )
    .join('\n');

  // Read report.scores.*.byCategory directly — never recompute in the
  // renderer. Absent (older reports, or every question uncategorized) means
  // no table, not a zero-filled one.
  const categoryTable = (() => {
    const cats = CATEGORY_ORDER.filter((c) => cold.byCategory?.[c] || grounded.byCategory?.[c]);
    if (cats.length === 0) return '';
    const rows = cats
      .map((c) => {
        const cd = cold.byCategory?.[c];
        const gr = grounded.byCategory?.[c];
        return `<tr><td>${esc(CATEGORY_LABEL[c])}</td><td>${cd ? formatPct(cd.accuracy) : '—'}</td><td>${gr ? formatPct(gr.accuracy) : '—'}</td><td>${gr?.graded ?? cd?.graded ?? 0}</td></tr>`;
      })
      .join('\n');
    return `<h2>Accuracy by question category</h2>
  <table class="cat-table">
    <thead><tr><th>Category</th><th>Cold</th><th>Grounded</th><th>Graded</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
  })();

  const warnings = report.warnings.length
    ? `<section><h2>Warnings</h2><ul>${report.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>`
    : '';

  const mockNote = report.target.model.startsWith('mock:')
    ? `<div class="mock-note"><strong>Demo run — mock models.</strong> Answers and verdicts are canned by the deterministic mock client; nothing was evaluated. Run without <code>--mock</code> (or uncheck mock mode) for a real evaluation.</div>`
    : '';

  const lowConfNote = isLowConfidence(report)
    ? `<div class="lowconf"><strong>Low confidence:</strong> only ${Math.min(cold.graded, grounded.graded)} of ${report.config.maxQuestions} requested questions were graded. Treat the ${deltaSigned} delta as indicative, not measured.</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Answer Accuracy — ${esc(site)}</title>
<style>
  :root { --bg:#0d1117; --panel:#161b22; --text:#e6edf3; --muted:#8b949e; --accent:#2dd4bf;
          --ok:#3fb950; --warn:#d29922; --bad:#f85149; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--text);
         font:16px/1.6 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  main { max-width:880px; margin:0 auto; padding:40px 20px 80px; }
  h1 { font-size:24px; margin:0 0 4px; }
  h2 { font-size:18px; margin:40px 0 12px; color:var(--accent); }
  .meta { color:var(--muted); font-size:14px; margin-bottom:28px; }
  .meta code { color:var(--text); font-family:ui-monospace,Consolas,monospace; }
  .scores { display:flex; gap:14px; align-items:stretch; flex-wrap:wrap; }
  .tile { flex:1; min-width:180px; background:var(--panel); border:1px solid #30363d;
          border-radius:10px; padding:18px 20px; }
  .tile .big { font:700 40px/1.1 ui-monospace,Consolas,monospace; }
  .tile .sub { color:var(--muted); font-size:13px; margin-top:6px; }
  .delta { display:flex; align-items:center; justify-content:center; min-width:110px;
           background:var(--panel); border:1px solid var(--accent); border-radius:10px;
           color:var(--accent); font:700 24px/1 ui-monospace,Consolas,monospace; }
  .card { background:var(--panel); border:1px solid #30363d; border-radius:10px;
          padding:16px 18px; margin-bottom:14px; }
  .q { font-weight:600; margin-bottom:10px; }
  .row { margin:10px 0; }
  .lbl { display:block; font-size:12px; text-transform:uppercase; letter-spacing:.06em;
         color:var(--muted); margin-bottom:4px; }
  .ans { background:#0d1117; border-left:3px solid #30363d; border-radius:4px;
         padding:10px 12px; font-size:14px; white-space:pre-wrap; }
  .bad-border { border-left-color:var(--bad); }
  .ok-border { border-left-color:var(--ok); }
  .src { margin-top:8px; font-size:12px; }
  .src a { color:var(--accent); }
  .tag { font:600 11px/1 ui-monospace,Consolas,monospace; padding:3px 7px; border-radius:20px; }
  .tag.ok { background:rgba(63,185,80,.15); color:var(--ok); }
  .tag.warn { background:rgba(210,153,34,.15); color:var(--warn); }
  .tag.bad, .tag.err { background:rgba(248,81,73,.15); color:var(--bad); }
  .tag.hall { background:rgba(248,81,73,.3); color:#ffb3ae; }
  .tag.cat { background:rgba(45,212,191,.15); color:var(--accent); }
  .cat-table { width:100%; border-collapse:collapse; font-size:14px; }
  .cat-table th, .cat-table td { text-align:left; padding:8px 12px; border-bottom:1px solid #30363d; }
  .cat-table th { color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.06em; }
  details.qa { background:var(--panel); border:1px solid #30363d; border-radius:8px;
               padding:10px 14px; margin-bottom:8px; font-size:14px; }
  details.qa summary { cursor:pointer; }
  .num { color:var(--muted); font-family:ui-monospace,Consolas,monospace; margin-right:6px; }
  .mock-note { border:1px solid var(--warn); background:rgba(210,153,34,.1); color:#e3b341;
               border-radius:8px; padding:12px 16px; margin-bottom:20px; font-size:14px; }
  .lowconf { background:rgba(210,153,34,.12); border:1px solid var(--warn); border-radius:8px;
             padding:12px 14px; margin-top:14px; font-size:14px; color:var(--text); }
  footer { margin-top:48px; color:var(--muted); font-size:12px; }
  a { color:var(--accent); }
</style>
</head>
<body>
<main>
  <h1>Agent Answer Accuracy</h1>
  <div class="meta">
    <a href="${esc(report.site.url)}">${esc(site)}</a> ·
    target <code>${esc(report.target.model)}</code> ·
    grounding <code>${esc(report.groundingSource)}</code> <code>${esc(report.groundingMode)}</code> ·
    ${esc(new Date(report.generatedAt).toUTCString())}
  </div>

  ${mockNote}

  <div class="scores">
    <div class="tile">
      <div class="big">${formatPct(cold.accuracy)}</div>
      <div class="sub">Cold — no context (${cold.correct}✓ ${cold.partial}~ ${cold.incorrect}✗, ${cold.hallucinations} hallucinations)</div>
    </div>
    <div class="delta">${deltaSigned}</div>
    <div class="tile">
      <div class="big">${formatPct(grounded.accuracy)}</div>
      <div class="sub">Grounded — with ${esc(report.groundingSource)} (${grounded.correct}✓ ${grounded.partial}~ ${grounded.incorrect}✗, ${grounded.hallucinations} hallucinations)</div>
    </div>
  </div>

  ${lowConfNote}

  ${categoryTable}

  <h2>What AI models get wrong about ${esc(site)} (${errors.length})</h2>
  ${errorCards || '<p class="meta">No incorrect answers — nice.</p>'}

  <h2>All questions (${report.questions.length})</h2>
  ${appendixRows}

  ${warnings}

  <footer>Generated by axo-eval · schema v${report.schemaVersion} · questions ${esc(report.config.questionModel)} · judge ${esc(report.config.judgeModel)}</footer>
</main>
</body>
</html>`;
}
