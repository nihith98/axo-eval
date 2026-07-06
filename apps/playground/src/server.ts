import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serve } from '@hono/node-server';
import { runEval, renderHtml, type EvalReport, type ProgressEvent } from '@axo/core';
import { PAGE_HTML } from './page.js';

const MAX_CONCURRENT_RUNS = Number(process.env.MAX_CONCURRENT_RUNS ?? 2);
const RATE_LIMIT_PER_HOUR = Number(process.env.RATE_LIMIT_PER_HOUR ?? 3);

let activeRuns = 0;
/** Naive in-memory per-IP hourly counter (thin-slice abuse control). */
const ipCounts = new Map<string, { count: number; windowStart: number }>();

function rateLimited(ip: string): boolean {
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

app.post('/api/run', async (c) => {
  const body = await c.req.json<{ url?: string; mock?: boolean }>().catch(() => null);
  if (!body?.url || !/^https?:\/\//.test(body.url)) {
    return c.text('A valid http(s) docs URL is required.', 400);
  }
  const ip =
    c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? 'local';
  if (!body.mock && rateLimited(ip)) {
    return c.text('Rate limit reached — try again later or use the CLI.', 429);
  }
  if (activeRuns >= MAX_CONCURRENT_RUNS) {
    return c.text('Playground is busy — try again in a minute.', 503);
  }

  activeRuns++;
  return streamSSE(
    c,
    async (stream) => {
      const send = (event: string, data: unknown) =>
        stream.writeSSE({ event, data: JSON.stringify(data) });
      try {
        const report: EvalReport = await runEval(
          {
            url: body.url!,
            targetModel: body.mock ? 'mock:default' : undefined,
            questionModel: body.mock ? 'mock:default' : undefined,
            judgeModel: body.mock ? 'mock:default' : undefined,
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
