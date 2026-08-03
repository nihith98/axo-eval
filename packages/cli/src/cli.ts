import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  runEval,
  renderHtml,
  renderBadge,
  renderMarkdown,
  formatPct,
  type EvalAudit,
  type EvalConfig,
  type EvalReport,
} from '@axo/core';

const HELP = `axo-eval — Agent Answer Accuracy Eval

Usage:
  axo-eval run <url> [options]

Options:
  --target <model>        Model under test (default: LLM_TARGET_MODEL or LLM_MODEL env)
  --judge <model>         Judge model (default: LLM_JUDGE_MODEL or LLM_MODEL env)
  --question-model <m>    Question-derivation model (default: LLM_QUESTION_MODEL or LLM_MODEL)
  --base-url <url>        OpenAI-compatible endpoint (overrides LLM_BASE_URL)
  --questions <n>         Max questions to derive (default 12)
  --pages <n>             Max pages to ingest (default 25)
  --grounding-chars <n>   Max grounding doc size in chars (default 60000)
  --chunk-size <n>        Question-derivation chunk size in chars (default 2400)
  --max-chunks <n>        Total chunk budget across all pages (default 24)
  --chunks-per-page <n>   Max chunks taken from one page (default 3)
  --min-quote-chars <n>   Min source-quote length, shorter are dropped (default 40)
  --ctx <tokens>          Target endpoint context window; budgets every prompt to
                          fit it (essential for small local models, e.g. 4096)
  --target-temperature <t>   Sampling temperature for the model under test
                             (default: provider default — what real users get)
  --judge-temperature <t>    Judge temperature (default 0, deterministic)
  --question-temperature <t> Question-derivation temperature (default 0)
  --seed <n>              Sampling seed sent on every role's request. Not a
                          reproducibility guarantee — only as deterministic as
                          the endpoint's seed support (D16)
  --preset <name>         Apply a bundle of settings. Presets:
                            local-small  tuned for a ~4k-context local model
                                         (Ollama gemma etc.); explicit flags win
  --out <dir>             Output directory (default ./axo-eval-report)
  --min-score <0-100>     Exit non-zero if grounded accuracy is below this
  --mock                  Use the deterministic mock model — no LLM calls, no API keys
                          (still fetches the docs URL over the network)
  --json                  Print report JSON to stdout instead of a summary
  -h, --help              Show this help

Environment (open standard — works with any OpenAI-compatible endpoint):
  LLM_BASE_URL          e.g. https://api.openai.com/v1 (default),
                        https://api.anthropic.com/v1/ (Claude compatibility endpoint),
                        https://openrouter.ai/api/v1, http://localhost:11434/v1 (Ollama)
  LLM_API_KEY           provider API key (optional for keyless local endpoints)
  LLM_MODEL             default model for all roles
  LLM_TARGET_MODEL / LLM_JUDGE_MODEL / LLM_QUESTION_MODEL   per-role overrides

Examples:
  LLM_MODEL=gpt-4.1 LLM_API_KEY=sk-... axo-eval run https://docs.example.com
  axo-eval run https://docs.example.com --base-url http://localhost:11434/v1 --target llama3.1
  axo-eval run https://docs.example.com --base-url http://localhost:11434/v1 --target gemma3:4b --preset local-small
  axo-eval run https://docs.example.com --mock --out ./demo
`;

/** Named flag bundles. Explicit flags always override a preset's value. */
const PRESETS: Record<string, Partial<CliArgs>> = {
  'local-small': {
    questions: 6,
    pages: 10,
    chunkSize: 800,
    maxChunks: 5,
    chunksPerPage: 1,
    groundingChars: 3000,
    contextTokens: 4096,
  },
};

interface CliArgs {
  url: string;
  target?: string;
  judge?: string;
  questionModel?: string;
  baseUrl?: string;
  questions?: number;
  pages?: number;
  groundingChars?: number;
  chunkSize?: number;
  maxChunks?: number;
  chunksPerPage?: number;
  minQuoteChars?: number;
  contextTokens?: number;
  targetTemperature?: number;
  judgeTemperature?: number;
  questionTemperature?: number;
  seed?: number;
  out: string;
  minScore?: number;
  mock: boolean;
  json: boolean;
}

export function parseArgs(argv: string[]): CliArgs | 'help' {
  if (argv.length === 0 || argv.includes('-h') || argv.includes('--help')) return 'help';
  const [command, ...rest] = argv;
  if (command !== 'run') throw new Error(`Unknown command: ${command}\n\n${HELP}`);

  const args: CliArgs = { url: '', out: './axo-eval-report', mock: false, json: false };

  // First pass: apply a preset's defaults so explicit flags below override them,
  // regardless of flag order on the command line.
  const presetIdx = rest.indexOf('--preset');
  if (presetIdx !== -1) {
    const name = rest[presetIdx + 1];
    const preset = name ? PRESETS[name] : undefined;
    if (!preset) {
      throw new Error(
        `Unknown preset: ${name ?? '(missing)'}. Known presets: ${Object.keys(PRESETS).join(', ')}\n\n${HELP}`,
      );
    }
    Object.assign(args, preset);
  }

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const next = () => {
      const v = rest[++i];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      return v;
    };
    if (a === '--preset') next(); // already applied in the first pass
    else if (a === '--target') args.target = next();
    else if (a === '--judge') args.judge = next();
    else if (a === '--question-model') args.questionModel = next();
    else if (a === '--base-url') args.baseUrl = next();
    else if (a === '--questions') args.questions = Number(next());
    else if (a === '--pages') args.pages = Number(next());
    else if (a === '--grounding-chars') args.groundingChars = Number(next());
    else if (a === '--chunk-size') args.chunkSize = Number(next());
    else if (a === '--max-chunks') args.maxChunks = Number(next());
    else if (a === '--chunks-per-page') args.chunksPerPage = Number(next());
    else if (a === '--min-quote-chars') args.minQuoteChars = Number(next());
    else if (a === '--ctx') args.contextTokens = Number(next());
    else if (a === '--target-temperature') args.targetTemperature = Number(next());
    else if (a === '--judge-temperature') args.judgeTemperature = Number(next());
    else if (a === '--question-temperature') args.questionTemperature = Number(next());
    else if (a === '--seed') args.seed = Number(next());
    else if (a === '--out') args.out = next();
    else if (a === '--min-score') args.minScore = Number(next());
    else if (a === '--mock') args.mock = true;
    else if (a === '--json') args.json = true;
    else if (!a.startsWith('-') && !args.url) args.url = a;
    else throw new Error(`Unknown option: ${a}\n\n${HELP}`);
  }
  if (!args.url) throw new Error(`Missing <url>\n\n${HELP}`);
  return args;
}

export function summarize(report: EvalReport, outDir: string): string {
  const { cold, grounded, delta } = report.scores;
  const deltaSigned = `${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}%`;
  const coldLabel = 'Cold (no context):';
  const groundedLabel = `Grounded (${report.groundingSource}):`;
  const deltaLabel = 'Grounding delta:';
  const w = Math.max(coldLabel.length, groundedLabel.length, deltaLabel.length) + 1;
  return [
    '',
    `  Agent Answer Accuracy — ${report.site.title ?? report.site.url}`,
    `  target ${report.target.model} · grounding ${report.groundingSource} (${report.groundingMode})`,
    '',
    `  ${coldLabel.padEnd(w)}${formatPct(cold.accuracy)}   (${cold.correct}✓ ${cold.partial}~ ${cold.incorrect}✗, ${cold.hallucinations} hallucinations)`,
    `  ${groundedLabel.padEnd(w)}${formatPct(grounded.accuracy)}   (${grounded.correct}✓ ${grounded.partial}~ ${grounded.incorrect}✗, ${grounded.hallucinations} hallucinations)`,
    `  ${deltaLabel.padEnd(w)}${deltaSigned}`,
    '',
    `  Report written to ${outDir}${path.sep}report.html (+ report.json, badge.svg, summary.md, questions-audit.json)`,
    '',
  ].join('\n');
}

export async function main(argv: string[]): Promise<void> {
  let parsed: CliArgs | 'help';
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 2;
    return;
  }
  if (parsed === 'help') {
    console.log(HELP);
    return;
  }

  if (parsed.baseUrl) process.env.LLM_BASE_URL = parsed.baseUrl;

  const config: EvalConfig = {
    url: parsed.url,
    targetModel: parsed.mock ? 'mock:default' : parsed.target,
    questionModel: parsed.mock ? 'mock:default' : parsed.questionModel,
    judgeModel: parsed.mock ? 'mock:default' : parsed.judge,
    maxQuestions: parsed.questions,
    maxPages: parsed.pages,
    maxGroundingChars: parsed.groundingChars,
    chunkSize: parsed.chunkSize,
    maxChunks: parsed.maxChunks,
    maxChunksPerPage: parsed.chunksPerPage,
    minQuoteChars: parsed.minQuoteChars,
    contextTokens: parsed.contextTokens,
    targetTemperature: parsed.targetTemperature,
    judgeTemperature: parsed.judgeTemperature,
    questionTemperature: parsed.questionTemperature,
    seed: parsed.seed,
  };

  const outDir = path.resolve(parsed.out);
  const audit: EvalAudit = {};
  let lastLine = '';
  let report: EvalReport | null = null;
  try {
    report = await runEval(
      config,
      (e) => {
        if (parsed.json) return;
        const progress = e.total ? ` [${e.current}/${e.total}]` : '';
        const line = `  ${e.stage}${progress}: ${e.message}`;
        if (line !== lastLine) process.stderr.write(line.slice(0, 120) + '\n');
        lastLine = line;
      },
      audit,
    );
  } catch (err) {
    audit.error = (err as Error).message;
    console.error(`\nError: ${(err as Error).message}`);
    process.exitCode = 1;
  }

  // Always persist the derivation audit (verbatim LLM output + the chunks and
  // prompt it saw) — the record for debugging both successful and failed runs.
  // Written even on hard-fail, which is exactly when it's most useful.
  await mkdir(outDir, { recursive: true });
  const auditPath = path.join(outDir, 'questions-audit.json');
  await writeFile(auditPath, JSON.stringify(audit, null, 2));

  if (!report) {
    console.error(`  LLM audit (raw question-derivation output) written to ${auditPath}`);
    return;
  }

  await writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(outDir, 'report.html'), renderHtml(report));
  await writeFile(path.join(outDir, 'badge.svg'), renderBadge(report));
  await writeFile(path.join(outDir, 'summary.md'), renderMarkdown(report));

  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(summarize(report, outDir));
  }

  if (parsed.minScore !== undefined) {
    const pct = report.scores.grounded.accuracy * 100;
    if (pct < parsed.minScore) {
      console.error(
        `  FAIL: grounded accuracy ${pct.toFixed(1)}% is below --min-score ${parsed.minScore}`,
      );
      process.exitCode = 1;
    }
  }
}
