import type { EvalReport, QuestionCategory } from '../types.js';
import { formatPct, isLowConfidence } from './badge.js';

const signed = (delta: number) => `${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}%`;

const CATEGORY_LABEL: Record<QuestionCategory, string> = {
  direct: 'Direct',
  'semantic-stress': 'Semantic stress',
  ambiguous: 'Ambiguous',
  'edge-case': 'Edge case',
};
const CATEGORY_ORDER: QuestionCategory[] = ['direct', 'semantic-stress', 'ambiguous', 'edge-case'];

/** GitHub step-summary friendly markdown. */
export function renderMarkdown(report: EvalReport): string {
  const { cold, grounded, delta } = report.scores;
  const lines: string[] = [];
  lines.push(`## Agent Answer Accuracy — ${report.site.title ?? report.site.url}`);
  lines.push('');
  lines.push(
    `Target model: \`${report.target.model}\` · Grounding: \`${report.groundingSource}\` (${report.groundingMode})`,
  );
  lines.push('');
  lines.push('| Condition | Accuracy | Graded | Correct | Partial | Incorrect | Hallucinations |');
  lines.push('|---|---|---|---|---|---|---|');
  lines.push(
    `| Cold (no context) | **${formatPct(cold.accuracy)}** | ${cold.graded} | ${cold.correct} | ${cold.partial} | ${cold.incorrect} | ${cold.hallucinations} |`,
  );
  lines.push(
    `| Grounded (${report.groundingSource}) | **${formatPct(grounded.accuracy)}** | ${grounded.graded} | ${grounded.correct} | ${grounded.partial} | ${grounded.incorrect} | ${grounded.hallucinations} |`,
  );
  lines.push('');
  lines.push(`**Grounding delta: ${signed(delta)}**`);
  lines.push('');
  if (isLowConfidence(report)) {
    const graded = Math.min(cold.graded, grounded.graded);
    lines.push(
      `> **Low confidence:** only ${graded} of ${report.config.maxQuestions} requested questions ` +
        `were graded. Treat the ${signed(delta)} delta as indicative, not measured.`,
    );
    lines.push('');
  }

  const categories = CATEGORY_ORDER.filter((c) => cold.byCategory?.[c] || grounded.byCategory?.[c]);
  if (categories.length > 0) {
    lines.push('### Accuracy by question category');
    lines.push('');
    lines.push('| Category | Cold | Grounded | Graded |');
    lines.push('|---|---|---|---|');
    for (const c of categories) {
      const cd = cold.byCategory?.[c];
      const gr = grounded.byCategory?.[c];
      lines.push(
        `| ${CATEGORY_LABEL[c]} | ${cd ? formatPct(cd.accuracy) : '—'} | ${gr ? formatPct(gr.accuracy) : '—'} | ${gr?.graded ?? cd?.graded ?? 0} |`,
      );
    }
    lines.push('');
  }

  const errors = report.questions.filter(
    (q) => q.answers.cold.verdict === 'incorrect' || q.answers.grounded.verdict === 'incorrect',
  );
  if (errors.length > 0) {
    lines.push(`### Top errors (${Math.min(errors.length, 5)} of ${errors.length})`);
    for (const q of errors.slice(0, 5)) {
      const bad = q.answers.cold.verdict === 'incorrect' ? q.answers.cold : q.answers.grounded;
      lines.push('');
      const tag = q.category && q.category !== 'direct' ? ` \`${CATEGORY_LABEL[q.category]}\`` : '';
      lines.push(`<details><summary>${q.question}${tag}</summary>`);
      lines.push('');
      lines.push(`**Model said:** ${bad.text.slice(0, 400)}`);
      lines.push('');
      lines.push(`**Docs say:** ${q.sourcePassage.slice(0, 400)} ([source](${q.sourceUrl}))`);
      lines.push('');
      lines.push('</details>');
    }
    lines.push('');
  }

  if (report.warnings.length > 0) {
    lines.push('### Warnings');
    for (const w of report.warnings) lines.push(`- ${w}`);
  }
  return lines.join('\n');
}
