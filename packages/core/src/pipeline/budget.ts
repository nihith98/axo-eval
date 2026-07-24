/**
 * Context-window budgeting (D9). Small local models (e.g. gemma at 4096 tokens)
 * silently truncate prompts that don't fit and return empty/cut-off completions
 * when no room is left to generate. These helpers keep every LLM call inside the
 * window: they estimate token cost and size `max_tokens` so prompt + completion
 * coexist, instead of requesting the whole window as output.
 */

/** Rough tokens-per-char for English + code; good enough for budgeting. */
const CHARS_PER_TOKEN = 4;
/** Headroom left below the window for the completion's own overhead. */
const COMPLETION_RESERVE_TOKENS = 256;
/** Never request fewer than this — a smaller cap truncates useful output. */
const MIN_COMPLETION_TOKENS = 256;
/** A prompt above this fraction of the window is the empty/truncated danger zone. */
export const PROMPT_SAFE_FRACTION = 0.55;
/** Cap the grounding doc at this fraction of the window, leaving room for the answer. */
const GROUNDING_WINDOW_FRACTION = 0.5;

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

/**
 * Effective grounding-doc size in characters (D13). The configured
 * `maxGroundingChars` can dwarf a small window (60k chars ≈ 15k tokens vs a 4096
 * window), so the grounded prompt overflows and the model returns empty. Cap the
 * grounding at a fraction of the window (leaving room for the question + answer)
 * when a window is known; otherwise use the configured cap unchanged.
 */
export function groundingBudgetChars(maxGroundingChars: number, contextTokens?: number): number {
  if (!contextTokens || contextTokens <= 0) return maxGroundingChars;
  const fromWindow = Math.floor(contextTokens * GROUNDING_WINDOW_FRACTION) * CHARS_PER_TOKEN;
  return Math.min(maxGroundingChars, fromWindow);
}

export interface CompletionPlan {
  /** `max_tokens` to request so prompt + completion fit the window. */
  maxTokens: number;
  /** True when the prompt alone eats most of the window — output will suffer. */
  promptOverflow: boolean;
}

/**
 * Decide the completion budget for one call.
 *
 * With no known window, the desired budget is returned unchanged (hosted
 * frontier models). With a window, `max_tokens` is the room the prompt leaves
 * (window − promptTokens − reserve), clamped to [MIN, desired] — so we never
 * ask for the whole window (which guarantees an empty reply on a tight model).
 */
export function planCompletion(
  promptChars: number,
  desiredMaxTokens: number,
  contextTokens?: number,
): CompletionPlan {
  if (!contextTokens || contextTokens <= 0) {
    return { maxTokens: desiredMaxTokens, promptOverflow: false };
  }
  const promptTokens = estimateTokens(promptChars);
  const room = contextTokens - promptTokens - COMPLETION_RESERVE_TOKENS;
  const maxTokens = Math.max(MIN_COMPLETION_TOKENS, Math.min(desiredMaxTokens, room));
  const promptOverflow = promptTokens > contextTokens * PROMPT_SAFE_FRACTION;
  return { maxTokens, promptOverflow };
}
