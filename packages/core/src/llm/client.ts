export interface CompleteParams {
  system?: string;
  prompt: string;
  maxTokens?: number;
  /**
   * Sampling temperature (D11). Sent verbatim when defined — including 0, which
   * the judge and question roles use for deterministic output. Left unset means
   * the provider default (what a real user of the target model experiences).
   */
  temperature?: number;
  /** Sampling seed for reproducible runs (D11); sent when the endpoint supports it. */
  seed?: number;
  /**
   * Request a JSON-constrained response via the OpenAI-standard
   * `response_format`. Endpoints that support it (OpenAI, Ollama, vLLM,
   * LiteLLM, …) will only emit valid JSON; endpoints that reject the field are
   * retried once without it, so this is a safe best-effort hint.
   */
  jsonMode?: boolean;
}

/** One completion's output plus the provider's stop reason. */
export interface CompletionResult {
  text: string;
  /**
   * Provider stop reason, verbatim. `"length"` means the reply was cut off by
   * the output cap — the only signal available that a client-side `--ctx`
   * assumption disagrees with the endpoint's real context window, since `--ctx`
   * itself is never sent to the server.
   */
  finishReason?: string;
}

/** All pipeline LLM calls go through this interface. */
export interface LlmClient {
  readonly model: string;
  complete(params: CompleteParams): Promise<CompletionResult>;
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

/** Strip a surrounding ```json code fence, if present. */
function stripFence(text: string): string {
  const cleaned = text.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  return fence ? fence[1].trim() : cleaned;
}

/**
 * Repair smart quotes that a small model emitted where a JSON *delimiter* was
 * required — a curly quote closing a string (`…fees?”,`) or opening one
 * (`: “value`). Only quotes adjacent to a structural character (`:,{}[]`) are
 * touched, so curly quotes inside string *content* (`He said “hi”`) are left
 * alone. Blanket replacement would corrupt that legitimate content (D8).
 */
export function repairJsonDelimiters(text: string): string {
  return text
    .replace(/”(\s*[,}\]:])/g, '"$1') // closing curly quote before a delimiter
    .replace(/([:,[{]\s*)“/g, '$1"'); // opening curly quote after a delimiter
}

function tryParse<T>(candidate: string): T | undefined {
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const repaired = repairJsonDelimiters(candidate);
    if (repaired === candidate) return undefined;
    try {
      return JSON.parse(repaired) as T;
    } catch {
      return undefined;
    }
  }
}

/**
 * Tolerant JSON extractor for LLM output. Strips code fences, then scans for
 * the first '{'/'[' whose balanced span actually parses as JSON — skipping
 * bracket-shaped prose (e.g. a stray "[Dashboard]" markdown label before the
 * real payload) that naive first-bracket…last-bracket slicing would choke on.
 * Small local models routinely wrap their JSON in explanatory text.
 */
export function extractJson<T>(text: string): T {
  const cleaned = stripFence(text);
  let sawBracket = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch !== '{' && ch !== '[') continue;
    sawBracket = true;
    const candidate = balancedSlice(cleaned, i);
    if (!candidate) continue;
    const parsed = tryParse<T>(candidate);
    if (parsed !== undefined) return parsed;
    // Bracket-shaped prose, not JSON — keep scanning for the real payload.
  }
  throw new Error(
    sawBracket ? 'No parseable JSON found in LLM output' : 'No JSON found in LLM output',
  );
}

/**
 * Harvest *every* top-level balanced `{…}` object that parses, in order — the
 * salvage path for malformed arrays (D8). Where `extractJson` returns only the
 * first JSON value, this recovers all the complete objects when a small model
 * concatenated arrays (`[{…}]\n,{…}]`), truncated one mid-generation, or
 * corrupted a single object with a smart quote — none of which should sink the
 * whole batch. A candidate that fails to parse is retried with delimiter repair
 * and otherwise skipped, so one bad object costs only itself. Objects nested
 * inside an array are recovered; a wrapper object is returned whole (the caller
 * unwraps its array-valued property).
 */
export function extractJsonObjects<T = unknown>(text: string): T[] {
  // Repair delimiter smart quotes up front: an unrepaired `”` leaves a string
  // unterminated, so the balanced scan can't even find the object's boundary.
  // The repair is delimiter-targeted, so curly quotes in content are untouched.
  const cleaned = repairJsonDelimiters(stripFence(text));
  const out: T[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] !== '{') continue;
    const candidate = balancedSlice(cleaned, i);
    if (!candidate) continue;
    const parsed = tryParse<T>(candidate);
    if (parsed !== undefined) {
      out.push(parsed);
      i += candidate.length - 1; // skip past the object we just consumed
    }
  }
  return out;
}
