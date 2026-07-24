export interface CompleteParams {
  system?: string;
  prompt: string;
  maxTokens?: number;
  /**
   * Request a JSON-constrained response via the OpenAI-standard
   * `response_format`. Endpoints that support it (OpenAI, Ollama, vLLM,
   * LiteLLM, …) will only emit valid JSON; endpoints that reject the field are
   * retried once without it, so this is a safe best-effort hint.
   */
  jsonMode?: boolean;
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
 * From `start` (a '{' or '['), return the balanced substring through its
 * matching close bracket, or null if unbalanced. String contents and escapes
 * are skipped so brackets/quotes inside JSON strings don't throw off the depth.
 */
function balancedSlice(s: string, start: number): string | null {
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

/**
 * Tolerant JSON extractor for LLM output. Strips code fences, then scans for
 * the first '{'/'[' whose balanced span actually parses as JSON — skipping
 * bracket-shaped prose (e.g. a stray "[Dashboard]" markdown label before the
 * real payload) that naive first-bracket…last-bracket slicing would choke on.
 * Small local models routinely wrap their JSON in explanatory text.
 */
export function extractJson<T>(text: string): T {
  let cleaned = text.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) cleaned = fence[1].trim();
  let sawBracket = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch !== '{' && ch !== '[') continue;
    sawBracket = true;
    const candidate = balancedSlice(cleaned, i);
    if (!candidate) continue;
    try {
      return JSON.parse(candidate) as T;
    } catch {
      // Bracket-shaped prose, not JSON — keep scanning for the real payload.
    }
  }
  throw new Error(
    sawBracket ? 'No parseable JSON found in LLM output' : 'No JSON found in LLM output',
  );
}
