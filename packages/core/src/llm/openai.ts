import type { CompleteParams, CompletionResult, LlmClient } from './client.js';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/**
 * OpenAI-compatible Chat Completions client (fetch-based) — the single real
 * provider client. Works against any endpoint implementing the open standard:
 * OpenAI, Ollama, vLLM, OpenRouter, LiteLLM, Groq, Azure OpenAI, Anthropic's
 * compatibility endpoint, and self-hosted gateways.
 *
 * Config (env, read here only):
 *   LLM_BASE_URL  (fallback OPENAI_BASE_URL, default https://api.openai.com/v1)
 *   LLM_API_KEY   (fallback OPENAI_API_KEY; optional for keyless local
 *                  endpoints such as Ollama/vLLM)
 */
export class OpenAiCompatClient implements LlmClient {
  readonly model: string;
  private baseUrl: string;
  private apiKey?: string;

  constructor(model: string) {
    // Treat empty strings as unset (CI often exports empty inputs).
    const env = (name: string) => process.env[name] || undefined;
    this.model = model;
    this.baseUrl = (env('LLM_BASE_URL') ?? env('OPENAI_BASE_URL') ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.apiKey = env('LLM_API_KEY') ?? env('OPENAI_API_KEY');

    // Hosted endpoints require a key; local/self-hosted ones often don't.
    if (!this.apiKey && this.baseUrl === DEFAULT_BASE_URL) {
      throw new Error(
        'LLM_API_KEY (or OPENAI_API_KEY) is not set. Set it for your provider, ' +
          'point LLM_BASE_URL at a keyless local endpoint, or use --mock.',
      );
    }
  }

  async complete({
    system,
    prompt,
    maxTokens = 1024,
    temperature,
    seed,
    jsonMode,
  }: CompleteParams): Promise<CompletionResult> {
    const messages: Array<{ role: string; content: string }> = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });

    // response_format is the OpenAI-standard way to constrain output to valid
    // JSON. It is honored by OpenAI, Ollama, vLLM, LiteLLM, etc.; endpoints
    // that reject it 400 with a message mentioning the field, so we retry once
    // without it rather than failing the whole call.
    const send = (withJson: boolean) => {
      const body: Record<string, unknown> = { model: this.model, max_tokens: maxTokens, messages };
      // Send temperature/seed only when set — and note `temperature: 0` is a
      // real value (deterministic), so guard on undefined, not falsiness (D11).
      if (temperature !== undefined) body.temperature = temperature;
      if (seed !== undefined) body.seed = seed;
      if (withJson) body.response_format = { type: 'json_object' };
      return this.post(body);
    };

    let res = await send(Boolean(jsonMode));
    if (!res.ok && jsonMode) {
      const detail = (await res.text()).toLowerCase();
      if (detail.includes('response_format') || detail.includes('json')) {
        res = await send(false); // endpoint doesn't support the hint — proceed plain
      } else {
        throw new Error(`LLM API error ${res.status} from ${this.baseUrl}: ${detail.slice(0, 300)}`);
      }
    }
    if (!res.ok) {
      throw new Error(`LLM API error ${res.status} from ${this.baseUrl}: ${(await res.text()).slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    };
    const choice = data.choices?.[0];
    return { text: choice?.message?.content ?? '', finishReason: choice?.finish_reason };
  }

  private post(body: Record<string, unknown>): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    return fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  }
}
