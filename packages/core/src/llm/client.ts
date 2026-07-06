export interface CompleteParams {
  system?: string;
  prompt: string;
  maxTokens?: number;
}

/** All pipeline LLM calls go through this interface. */
export interface LlmClient {
  readonly model: string;
  complete(params: CompleteParams): Promise<string>;
}

/**
 * Resolve a model spec string into a client.
 * Specs: "anthropic:<model>", "openai:<model>", "mock:<behavior>".
 * A bare model id defaults to the anthropic provider.
 */
export async function createClient(spec: string): Promise<LlmClient> {
  const idx = spec.indexOf(':');
  const provider = idx === -1 ? 'anthropic' : spec.slice(0, idx);
  const model = idx === -1 ? spec : spec.slice(idx + 1);

  switch (provider) {
    case 'anthropic': {
      const { AnthropicClient } = await import('./anthropic.js');
      return new AnthropicClient(model);
    }
    case 'openai': {
      const { OpenAiCompatClient } = await import('./openai.js');
      return new OpenAiCompatClient(model);
    }
    case 'mock': {
      const { MockClient } = await import('./mock.js');
      return new MockClient(model);
    }
    default:
      throw new Error(`Unknown LLM provider: ${provider}`);
  }
}

/**
 * Tolerant JSON extractor for LLM output: strips code fences and scans for
 * the first '{' or '[' before parsing.
 */
export function extractJson<T>(text: string): T {
  let cleaned = text.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) cleaned = fence[1].trim();
  const objStart = cleaned.indexOf('{');
  const arrStart = cleaned.indexOf('[');
  let start = -1;
  if (objStart === -1) start = arrStart;
  else if (arrStart === -1) start = objStart;
  else start = Math.min(objStart, arrStart);
  if (start === -1) throw new Error('No JSON found in LLM output');
  const open = cleaned[start];
  const close = open === '{' ? '}' : ']';
  const end = cleaned.lastIndexOf(close);
  if (end === -1 || end <= start) throw new Error('Unterminated JSON in LLM output');
  return JSON.parse(cleaned.slice(start, end + 1)) as T;
}
