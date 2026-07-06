import type { CompleteParams, LlmClient } from './client.js';

/**
 * Minimal OpenAI-compatible chat-completions client (fetch-based).
 * Works with OpenAI or any compatible endpoint via OPENAI_BASE_URL.
 */
export class OpenAiCompatClient implements LlmClient {
  readonly model: string;
  private baseUrl: string;
  private apiKey: string;

  constructor(model: string) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) {
      throw new Error('OPENAI_API_KEY is not set (required for openai:* targets).');
    }
    this.model = model;
    this.apiKey = key;
    this.baseUrl = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  }

  async complete({ system, prompt, maxTokens = 1024 }: CompleteParams): Promise<string> {
    const messages: Array<{ role: string; content: string }> = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ model: this.model, max_tokens: maxTokens, messages }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI-compatible API error ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? '';
  }
}
