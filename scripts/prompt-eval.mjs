#!/usr/bin/env node
/**
 * Live prompt-quality eval — measures how reliably a model returns STRICT JSON
 * for the two JSON-producing roles (question generation, judging), and sanity-
 * checks the free-text target role.
 *
 * This is the live counterpart to packages/core/test/prompt-robustness.test.ts.
 * It does call a real LLM, so it is NOT part of CI (CI is mock-only). Run it
 * locally against your own endpoint to justify prompt changes with numbers.
 *
 * For each role it runs N samples of two prompt variants side by side:
 *   - "naive"    — a typical first-draft prompt (schema mentioned, not enforced)
 *   - "hardened" — the prompt @axo/core actually ships (schema last, envelope
 *                  pinned: only JSON, no fences, first/last char fixed)
 * and reports three rates:
 *   raw     — JSON.parse succeeds on the trimmed reply as-is (no fences/prose)
 *   tolerant— extractJson (the pipeline's parser) recovers a JSON value
 *   schema  — the parsed value matches the role's expected shape
 *
 * Usage:
 *   LLM_BASE_URL=http://localhost:11434/v1 node scripts/prompt-eval.mjs gemma4-gpu:latest
 *   node scripts/prompt-eval.mjs <model> --samples 5 --role questions
 *
 * Requires a build first (uses the built @axo/core): npm run build
 */
import {
  createClient,
  extractJson,
  singleQuestionPrompt,
  judgePrompt,
  COLD_SYSTEM,
  groundedSystem,
} from '@axo/core';

// ---- args -----------------------------------------------------------------
const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
  else positional.push(argv[i]);
}
const model = positional[0] || process.env.LLM_MODEL;
const samples = Number(flags.samples ?? 3);
const onlyRole = flags.role; // 'questions' | 'judge' | 'target' | undefined
if (!model) {
  console.error('Usage: node scripts/prompt-eval.mjs <model> [--samples N] [--role questions|judge|target]');
  console.error('Set LLM_BASE_URL (e.g. http://localhost:11434/v1) and, if needed, LLM_API_KEY.');
  process.exit(2);
}

// ---- fixtures -------------------------------------------------------------
const CHUNKS = [
  {
    url: 'https://docs.example.com/limits',
    text: 'Rate limits. The default rate limit is 120 requests per minute per project across all plans. Bursts above the limit receive HTTP 429 with a Retry-After header.',
  },
  {
    url: 'https://docs.example.com/auth',
    text: 'Authentication. Every request must include an x-api-key header. API keys are scoped per environment and rotate automatically every 90 days.',
  },
];
const JUDGE_FIXTURE = {
  question: 'What is the default rate limit?',
  answer: 'The default rate limit is 120 requests per minute per project.',
  passage: 'The default rate limit is 120 requests per minute per project across all plans.',
  context: CHUNKS[0].text,
};

// ---- naive (first-draft) prompt variants for comparison -------------------
const naiveQuestionPrompt = (chunk) =>
  `You are generating a realistic developer question about a product from its docs.
Generate one question, with a verbatim quote from the excerpt that answers it.
Return a JSON object of {question, quote}.

Documentation excerpt:
${chunk.text}`;

const naiveJudgePrompt = (q, a, passage) =>
  `You are grading an AI assistant's answer against a documentation passage.
Question: ${q}
Passage: ${passage}
Answer: ${a}
Return JSON with fields verdict (correct/partial/incorrect), hallucinated (boolean), explanation.`;

// ---- schema checks --------------------------------------------------------
const isQuestionSchema = (v) =>
  !!v && typeof v === 'object' && typeof v.question === 'string' && typeof v.quote === 'string';
const isJudgeSchema = (v) =>
  v && typeof v === 'object' && ['correct', 'partial', 'incorrect'].includes(v.verdict) && typeof v.hallucinated === 'boolean';

function rawParses(text) {
  try {
    JSON.parse(text.trim());
    return true;
  } catch {
    return false;
  }
}

async function measure(client, buildPrompt, schemaOk, maxTokens, jsonMode = false) {
  const stats = { raw: 0, tolerant: 0, schema: 0 };
  const failures = [];
  for (let i = 0; i < samples; i++) {
    let out = '';
    try {
      ({ text: out } = await client.complete({ prompt: buildPrompt(), maxTokens, jsonMode }));
    } catch (err) {
      failures.push(`call error: ${err.message}`);
      continue;
    }
    if (rawParses(out)) stats.raw++;
    let parsed;
    try {
      parsed = extractJson(out);
      stats.tolerant++;
    } catch {
      failures.push(snippet(out));
      continue;
    }
    if (schemaOk(parsed)) stats.schema++;
    else failures.push(`off-schema: ${snippet(out)}`);
  }
  return { stats, failures };
}

const snippet = (s) => JSON.stringify(s.slice(0, 120)) + (s.length > 120 ? '…' : '');
const pct = (n) => `${Math.round((n / samples) * 100)}%`.padStart(4);

function printRole(name, variants) {
  console.log(`\n== ${name} (${samples} samples/variant) ==`);
  console.log('variant    raw   tolerant  schema');
  for (const [label, { stats }] of variants) {
    console.log(`${label.padEnd(10)} ${pct(stats.raw)}  ${pct(stats.tolerant)}     ${pct(stats.schema)}`);
  }
  for (const [label, { failures }] of variants) {
    if (failures.length) {
      console.log(`  ${label} misses:`);
      for (const f of failures.slice(0, 3)) console.log(`    - ${f}`);
    }
  }
}

// ---- run ------------------------------------------------------------------
console.log(`prompt-eval · model=${model} · base=${process.env.LLM_BASE_URL ?? 'default'}`);
const client = await createClient(model);

if (!onlyRole || onlyRole === 'questions') {
  // One chunk per call, mirroring what the pipeline actually sends (and the
  // ~512-token completion it actually requests).
  const chunk = CHUNKS[0];
  const hard = () => singleQuestionPrompt(chunk.text, chunk.url, 'direct');
  const naive = await measure(client, () => naiveQuestionPrompt(chunk), isQuestionSchema, 512);
  const hardened = await measure(client, hard, isQuestionSchema, 512);
  const jsonMode = await measure(client, hard, isQuestionSchema, 512, true);
  printRole('QUESTION GENERATION', [
    ['naive', naive],
    ['hardened', hardened],
    ['hard+json', jsonMode],
  ]);
}

if (!onlyRole || onlyRole === 'judge') {
  const f = JUDGE_FIXTURE;
  const naive = await measure(client, () => naiveJudgePrompt(f.question, f.answer, f.passage), isJudgeSchema, 1024);
  const hardened = await measure(client, () => judgePrompt(f.question, f.answer, f.passage, f.context), isJudgeSchema, 1024);
  const jsonMode = await measure(client, () => judgePrompt(f.question, f.answer, f.passage, f.context), isJudgeSchema, 1024, true);
  printRole('JUDGING', [
    ['naive', naive],
    ['hardened', hardened],
    ['hard+json', jsonMode],
  ]);
}

if (!onlyRole || onlyRole === 'target') {
  // Target answers are free text — the "score" is: did it answer non-trivially?
  console.log(`\n== TARGET (free text, ${samples} samples) ==`);
  let coldOk = 0;
  let groundedOk = 0;
  const groundedSys = groundedSystem(CHUNKS.map((c) => c.text).join('\n\n'));
  for (let i = 0; i < samples; i++) {
    const [cold, grounded] = await Promise.all([
      client
        .complete({ system: COLD_SYSTEM, prompt: JUDGE_FIXTURE.question, maxTokens: 512 })
        .catch(() => ({ text: '' })),
      client
        .complete({ system: groundedSys, prompt: JUDGE_FIXTURE.question, maxTokens: 512 })
        .catch(() => ({ text: '' })),
    ]);
    if (cold.text.trim().length > 10) coldOk++;
    if (grounded.text.trim().length > 10) groundedOk++;
  }
  console.log(`cold answered:     ${pct(coldOk)}`);
  console.log(`grounded answered: ${pct(groundedOk)}`);
}

console.log('\nDone.');
