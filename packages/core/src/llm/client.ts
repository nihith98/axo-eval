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

export type ModelRole = 'target' | 'questions' | 'judge';

/**
 * Provider-neutral model resolution. All real models are served through the
 * OpenAI-compatible Chat Completions API (the open de-facto standard exposed
 * by OpenAI, Ollama, vLLM, OpenRouter, LiteLLM, Groq, Azure, Anthropic's
 * compatibility endpoint, etc.) — the endpoint is chosen by LLM_BASE_URL,
 * never by the model spec.
 *
 * Specs: "<model>" (e.g. "gpt-4.1", "claude-sonnet-5", "llama3.1:70b")
 *        "openai:<model>" (legacy prefix, stripped)
 *        "mock:<behavior>" (deterministic offline client)
 *
 * This module is the only place in core allowed to read env vars.
 */
export async function createClient(spec: string): Promise<LlmClient> {
  if (spec.startsWith('mock:')) {
    const { MockClient } = await import('./mock.js');
    return new MockClient(spec.slice('mock:'.length));
  }
  if (spec.startsWith('anthropic:')) {
    throw new Error(
      `Provider prefixes are no longer used ("${spec}"). axo-eval speaks the ` +
        `OpenAI-compatible API to any LLM: pass the bare model name and point ` +
        `LLM_BASE_URL at your provider (e.g. LLM_BASE_URL=https://api.anthropic.com/v1/ ` +
        `for Claude models, or an OpenRouter/LiteLLM/Ollama endpoint).`,
    );
  }
  const model = spec.startsWith('openai:') ? spec.slice('openai:'.length) : spec;
  const { OpenAiCompatClient } = await import('./openai.js');
  return new OpenAiCompatClient(model);
}

/**
 * Resolve the default model for a pipeline role from the environment:
 * LLM_TARGET_MODEL / LLM_QUESTION_MODEL / LLM_JUDGE_MODEL, falling back to
 * LLM_MODEL for all roles. Throws with setup guidance when unconfigured.
 */
export function defaultModelFor(role: ModelRole): string {
  // Treat empty strings as unset (CI often exports empty inputs).
  const env = (name: string) => process.env[name] || undefined;
  const perRole: Record<ModelRole, string | undefined> = {
    target: env('LLM_TARGET_MODEL'),
    questions: env('LLM_QUESTION_MODEL'),
    judge: env('LLM_JUDGE_MODEL'),
  };
  const model = perRole[role] ?? env('LLM_MODEL');
  if (!model) {
    throw new Error(
      `No model configured for role "${role}". Set LLM_MODEL (and optionally ` +
        `LLM_TARGET_MODEL / LLM_QUESTION_MODEL / LLM_JUDGE_MODEL), plus ` +
        `LLM_BASE_URL / LLM_API_KEY for your provider — or run with --mock.`,
    );
  }
  return model;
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
