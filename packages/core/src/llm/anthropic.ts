import Anthropic from '@anthropic-ai/sdk';
import type { CompleteParams, LlmClient } from './client.js';

/** Anthropic Messages API client via the official SDK. */
export class AnthropicClient implements LlmClient {
  readonly model: string;
  private client: Anthropic;

  constructor(model: string) {
    if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error(
        'ANTHROPIC_API_KEY is not set. Export it or use --mock for a demo run.',
      );
    }
    this.model = model;
    this.client = new Anthropic();
  }

  async complete({ system, prompt, maxTokens = 1024 }: CompleteParams): Promise<string> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: maxTokens,
      ...(system ? { system } : {}),
      messages: [{ role: 'user', content: prompt }],
    });
    return response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
}
