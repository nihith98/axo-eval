import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient, defaultModelFor } from '../src/llm/client.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createClient (provider-neutral)', () => {
  it('resolves mock specs offline with no env', async () => {
    const client = await createClient('mock:default');
    expect(client.model).toBe('mock:default');
  });

  it('treats a bare model name as an OpenAI-compatible model', async () => {
    vi.stubEnv('LLM_API_KEY', 'test-key');
    const client = await createClient('gpt-4.1');
    expect(client.model).toBe('gpt-4.1');
  });

  it('strips the legacy openai: prefix', async () => {
    vi.stubEnv('LLM_API_KEY', 'test-key');
    const client = await createClient('openai:gpt-4.1');
    expect(client.model).toBe('gpt-4.1');
  });

  it('allows keyless clients for non-default base URLs (local endpoints)', async () => {
    vi.stubEnv('LLM_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    vi.stubEnv('LLM_BASE_URL', 'http://localhost:11434/v1');
    const client = await createClient('llama3.1');
    expect(client.model).toBe('llama3.1');
  });

  it('requires a key for the default hosted endpoint', async () => {
    vi.stubEnv('LLM_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    vi.stubEnv('LLM_BASE_URL', '');
    vi.stubEnv('OPENAI_BASE_URL', '');
    await expect(createClient('gpt-4.1')).rejects.toThrow(/LLM_API_KEY/);
  });

  it('rejects the removed anthropic: prefix with endpoint guidance', async () => {
    await expect(createClient('anthropic:claude-sonnet-5')).rejects.toThrow(/LLM_BASE_URL/);
  });
});

describe('defaultModelFor', () => {
  it('uses per-role env over LLM_MODEL', () => {
    vi.stubEnv('LLM_MODEL', 'base-model');
    vi.stubEnv('LLM_JUDGE_MODEL', 'judge-model');
    expect(defaultModelFor('judge')).toBe('judge-model');
    expect(defaultModelFor('target')).toBe('base-model');
    expect(defaultModelFor('questions')).toBe('base-model');
  });

  it('throws with setup guidance when nothing is configured', () => {
    vi.stubEnv('LLM_MODEL', '');
    vi.stubEnv('LLM_TARGET_MODEL', '');
    vi.stubEnv('LLM_QUESTION_MODEL', '');
    vi.stubEnv('LLM_JUDGE_MODEL', '');
    expect(() => defaultModelFor('target')).toThrow(/LLM_MODEL/);
  });
});
