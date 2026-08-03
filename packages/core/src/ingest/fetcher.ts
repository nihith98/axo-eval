const USER_AGENT = 'axo-eval/0.1 (+https://github.com/nihith98/axo-eval)';
const TIMEOUT_MS = 15_000;

export interface FetchedDoc {
  url: string;
  status: number;
  contentType: string;
  body: string;
}

/** Polite fetch with timeout and honest UA. Returns null on network failure. */
export async function fetchDoc(url: string): Promise<FetchedDoc | null> {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,text/plain,application/xml,text/markdown,*/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.text();
    return {
      url: res.url || url,
      status: res.status,
      contentType: res.headers.get('content-type') ?? '',
      body,
    };
  } catch {
    return null;
  }
}
