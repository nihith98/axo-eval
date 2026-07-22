import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serve } from '@hono/node-server';
import { runEval, renderHtml, type EvalReport, type ProgressEvent } from '@axo/core';
import { PAGE_HTML } from './page.js';

// Guardrails for the public hosted playground. Set either to <= 0 to disable
// it entirely — useful for local / self-hosted runs against a free endpoint
// (e.g. a local Ollama) where per-IP abuse control serves no purpose.
const MAX_CONCURRENT_RUNS = Number(process.env.MAX_CONCURRENT_RUNS ?? 2);
const RATE_LIMIT_PER_HOUR = Number(process.env.RATE_LIMIT_PER_HOUR ?? 3);

let activeRuns = 0;
/** Naive in-memory per-IP hourly counter (thin-slice abuse control). */
const ipCounts = new Map<string, { count: number; windowStart: number }>();

function rateLimited(ip: string): boolean {
  if (RATE_LIMIT_PER_HOUR <= 0) return false; // disabled
  const now = Date.now();
  const entry = ipCounts.get(ip);
  if (!entry || now - entry.windowStart > 3_600_000) {
    ipCounts.set(ip, { count: 1, windowStart: now });
    return false;
  }
  entry.count++;
  return entry.count > RATE_LIMIT_PER_HOUR;
}

export const app = new Hono();

app.get('/', (c) => c.html(PAGE_HTML));
app.get('/healthz', (c) => c.json({ ok: true }));

/** Clamp a user-supplied number into [min, max]; undefined = use core default. */
const num = (v: unknown, min: number, max: number): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : undefined;
};
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : undefined;

interface RunBody {
  url?: string;
  mock?: boolean;
  config?: Record<string, unknown>;
}

app.post('/api/run', async (c) => {
  const body = await c.req.json<RunBody>().catch(() => null);
  if (!body?.url || !/^https?:\/\//.test(body.url)) {
    return c.text('A valid http(s) docs URL is required.', 400);
  }
  const ip =
    c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? 'local';
  if (!body.mock && rateLimited(ip)) {
    return c.text('Rate limit reached — try again later or use the CLI.', 429);
  }
  if (MAX_CONCURRENT_RUNS > 0 && activeRuns >= MAX_CONCURRENT_RUNS) {
    return c.text('Playground is busy — try again in a minute.', 503);
  }

  activeRuns++;
  return streamSSE(
    c,
    async (stream) => {
      const send = (event: string, data: unknown) =>
        stream.writeSSE({ event, data: JSON.stringify(data) });
      try {
        // User-tunable knobs, clamped server-side (cost/abuse guardrails).
        const cfg = body.config ?? {};
        const report: EvalReport = await runEval(
          {
            url: body.url!,
            targetModel: body.mock ? 'mock:default' : str(cfg.targetModel),
            questionModel: body.mock ? 'mock:default' : str(cfg.questionModel),
            judgeModel: body.mock ? 'mock:default' : str(cfg.judgeModel),
            maxQuestions: num(cfg.maxQuestions, 1, 24),
            maxPages: num(cfg.maxPages, 1, 50),
            maxGroundingChars: num(cfg.maxGroundingChars, 1_000, 200_000),
            chunkSize: num(cfg.chunkSize, 400, 8_000),
            maxChunks: num(cfg.maxChunks, 4, 48),
            maxChunksPerPage: num(cfg.maxChunksPerPage, 1, 8),
            minQuoteChars: num(cfg.minQuoteChars, 10, 200),
          },
          (e: ProgressEvent) => void send('progress', e),
        );
        await send('report', report);
      } catch (err) {
        await send('error', { message: (err as Error).message });
      } finally {
        activeRuns--;
      }
    },
    async (_err, stream) => {
      activeRuns--;
      await stream.close();
    },
  );
});

app.post('/api/render-html', async (c) => {
  const report = await c.req.json<EvalReport>().catch(() => null);
  if (!report || report.schemaVersion !== 1) return c.text('Invalid report', 400);
  return c.html(renderHtml(report));
});

// Node entrypoint (Workers deployment would export `app` instead).
const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('/server.js');
if (isMain) {
  const port = Number(process.env.PORT ?? 8787);
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`axo-eval playground: http://localhost:${info.port}`);
  });
}
