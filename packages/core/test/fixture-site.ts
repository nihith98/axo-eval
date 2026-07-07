import http from 'node:http';
import type { AddressInfo } from 'node:net';

const AUTH_PAGE = `<!doctype html><html><head><title>Acme Docs — Auth</title></head><body>
<nav><a href="/">home</a></nav>
<h1>Authentication</h1>
<p>Acme uses API keys passed in the <code>x-acme-key</code> header. Keys are scoped per project
and can be rotated from the dashboard at any time. Keys expire after 90 days by default,
and expired keys return HTTP 401 with the error code <code>key_expired</code>.</p>
<h2>OAuth</h2>
<p>OAuth 2.0 authorization-code flow is supported for user-facing integrations. Refresh
tokens are valid for 30 days and single-use. Client credentials flow is not supported.</p>
</body></html>`;

const LIMITS_PAGE = `<!doctype html><html><head><title>Acme Docs — Rate limits</title></head><body>
<h1>Rate limits</h1>
<p>The default rate limit is 120 requests per minute per project. Enterprise plans can raise
this to 1200 requests per minute. When you exceed the limit, Acme returns HTTP 429 with a
<code>Retry-After</code> header measured in seconds.</p>
<p>Webhook deliveries are limited to 10 concurrent connections and retried with exponential
backoff for up to 24 hours.</p>
</body></html>`;

const LLMS_TXT = `# Acme
> Acme is a developer platform for shipping webhooks fast.

## Docs
- [Authentication](/docs/auth): API keys and OAuth flows for user-facing integrations
- [Rate limits](/docs/limits): request quotas, 429 handling, and Retry-After semantics
- [Webhooks](/docs/limits): delivery concurrency, retries, and exponential backoff windows
- [Dashboard](/docs/auth): rotating keys, project scoping, and expiry policies for API keys
`;

/** Start a tiny fixture docs site; returns its base URL and a close fn. */
export async function startFixtureSite(opts: { llmsTxt?: boolean } = {}) {
  const { llmsTxt = true } = opts;
  const server = http.createServer((req, res) => {
    const respond = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    };
    switch (req.url) {
      case '/llms.txt':
        return llmsTxt
          ? respond(200, 'text/plain', LLMS_TXT)
          : respond(404, 'text/plain', 'not found');
      case '/llms-full.txt':
        return respond(404, 'text/plain', 'not found');
      case '/sitemap.xml':
        return respond(404, 'text/plain', 'not found');
      case '/docs/auth':
        return respond(200, 'text/html', AUTH_PAGE);
      case '/docs/limits':
        return respond(200, 'text/html', LIMITS_PAGE);
      case '/':
        return respond(200, 'text/html', AUTH_PAGE);
      default:
        return respond(404, 'text/plain', 'not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
