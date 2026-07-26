import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/llm/client.js';

// Keyless local endpoint so the client constructs without an API key.
function localClient() {
  vi.stubEnv('LLM_API_KEY', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('LLM_BASE_URL', 'http://localhost:11434/v1');
  return createClient('gemma-test');
}

const okResponse = (content: string) =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => '',
  }) as unknown as Response;

const errResponse = (status: number, body: string) =>
  ({
    ok: false,
    status,
    json: async () => ({}),
    text: async () => body,
  }) as unknown as Response;

function bodyOf(call: unknown[]): Record<string, unknown> {
  return JSON.parse((call[1] as RequestInit).body as string);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('OpenAiCompatClient response_format (json mode)', () => {
  it('sends response_format only when jsonMode is set', async () => {
    const client = await localClient();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse('{}'));

    await client.complete({ prompt: 'hi' });
    expect(bodyOf(fetchSpy.mock.calls[0])).not.toHaveProperty('response_format');

    await client.complete({ prompt: 'hi', jsonMode: true });
    expect(bodyOf(fetchSpy.mock.calls[1])).toMatchObject({
      response_format: { type: 'json_object' },
    });
  });

  it('retries without response_format when the endpoint rejects it', async () => {
    const client = await localClient();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(errResponse(400, "Unsupported parameter: 'response_format'"))
      .mockResolvedValueOnce(okResponse('{"verdict":"correct"}'));

    const out = await client.complete({ prompt: 'grade this', jsonMode: true });
    expect(out.text).toBe('{"verdict":"correct"}');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // First attempt included the hint; the fallback dropped it.
    expect(bodyOf(fetchSpy.mock.calls[0])).toHaveProperty('response_format');
    expect(bodyOf(fetchSpy.mock.calls[1])).not.toHaveProperty('response_format');
  });

  it('does not swallow unrelated API errors', async () => {
    const client = await localClient();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(errResponse(500, 'internal server error'));
    await expect(client.complete({ prompt: 'hi', jsonMode: true })).rejects.toThrow(/500/);
  });
});

describe('OpenAiCompatClient temperature/seed (D11)', () => {
  it('sends temperature and seed when provided — including temperature 0', async () => {
    const client = await localClient();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse('{}'));
    await client.complete({ prompt: 'hi', temperature: 0, seed: 7 });
    expect(bodyOf(fetchSpy.mock.calls[0])).toMatchObject({ temperature: 0, seed: 7 });
  });

  it('omits temperature and seed when not provided (provider default)', async () => {
    const client = await localClient();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse('{}'));
    await client.complete({ prompt: 'hi' });
    const body = bodyOf(fetchSpy.mock.calls[0]);
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('seed');
  });
});

const okResponseWith = (content: string, finish_reason?: string) =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content }, finish_reason }] }),
    text: async () => '',
  }) as unknown as Response;

describe('OpenAiCompatClient finish_reason', () => {
  it('returns the text and the provider finish_reason', async () => {
    const client = await localClient();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponseWith('partial out', 'length'));

    const result = await client.complete({ prompt: 'hi' });

    expect(result.text).toBe('partial out');
    expect(result.finishReason).toBe('length');
  });

  it('returns empty text and undefined finishReason when the choice is missing', async () => {
    const client = await localClient();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [] }),
      text: async () => '',
    } as unknown as Response);

    const result = await client.complete({ prompt: 'hi' });

    expect(result.text).toBe('');
    expect(result.finishReason).toBeUndefined();
  });
});
