/**
 * Model choice and API-error wording for the AI Assistant (Insight ⌃⌘E and
 * Chat ⌃⌘C). Kept free of Electron so it can be unit-tested.
 *
 * The model list is a short, curated set of current Claude models. A free-text
 * override in Settings accepts any other model id; such a model gets a plain
 * request (no effort level, no server-side fallback), because those options
 * are rejected by some older models and we cannot know what an unknown id
 * supports.
 */
import Anthropic from '@anthropic-ai/sdk';

export type Effort = 'low' | 'medium' | 'high';

export interface AIModelOption {
  id: string;
  label: string;
  /** Effort to send; omitted for models that reject the parameter. */
  effort?: Effort;
  /** Send `fallbacks: "default"` (server-side refusal fallback, beta). */
  serverFallback: boolean;
}

/**
 * Default: Claude Haiku 5.5 — the fast, low-cost current model. An explain
 * popup is latency-sensitive and short, which is the Haiku use case; Sonnet
 * and Opus are one click away for harder questions.
 */
export const DEFAULT_AI_MODEL = 'claude-haiku-5-5';

export const AI_MODEL_OPTIONS: AIModelOption[] = [
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5 — fastest, lowest cost (default)',
    effort: 'low',
    // Haiku 5.5 has no server-side fallback; sending one is a 400.
    serverFallback: false,
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5 — balanced',
    effort: 'low',
    serverFallback: true,
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5 — most capable, slower',
    effort: 'low',
    serverFallback: true,
  },
];

export const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Output cap per reply. Thinking counts toward it, so leave room. */
export const AI_MAX_TOKENS = 16000;

/**
 * Resolve the model id to use from the stored setting. Empty, whitespace or
 * non-string values fall back to the default; anything else is used as typed
 * (trimmed), so a free-text override is honoured.
 */
export function resolveModelId(stored: unknown): string {
  if (typeof stored !== 'string') return DEFAULT_AI_MODEL;
  const trimmed = stored.trim();
  return trimmed === '' ? DEFAULT_AI_MODEL : trimmed;
}

export function findModelOption(modelId: string): AIModelOption | undefined {
  return AI_MODEL_OPTIONS.find((m) => m.id === modelId);
}

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

/**
 * Build the streaming request for one Insight or Chat turn. Known models get
 * a low effort level (an explain popup wants a fast first token) and, where
 * the model supports it, the server-side refusal fallback; unknown models get
 * a plain request.
 */
export function buildStreamParams(
  modelId: string,
  messages: ChatTurn[],
): Anthropic.Beta.Messages.MessageCreateParamsStreaming {
  const option = findModelOption(modelId);
  const params: Anthropic.Beta.Messages.MessageCreateParamsStreaming = {
    model: modelId,
    max_tokens: AI_MAX_TOKENS,
    messages,
    stream: true,
  };
  if (option?.effort) {
    params.output_config = { effort: option.effort };
  }
  if (option?.serverFallback) {
    params.betas = [SERVER_FALLBACK_BETA];
    params.fallbacks = 'default';
  }
  return params;
}

// Anything shaped like an Anthropic key. API error messages do not echo the
// key, but the text reaches the UI, so scrub it defensively.
const KEY_PATTERN = /sk-ant-[A-Za-z0-9_-]+/g;

export function scrubSecrets(text: string): string {
  return text.replace(KEY_PATTERN, 'sk-ant-…');
}

function apiMessage(err: InstanceType<typeof Anthropic.APIError>): string {
  const body = err.error as { error?: { message?: unknown } } | undefined;
  const msg = body?.error?.message;
  return typeof msg === 'string' ? msg : '';
}

/**
 * Turn an error from the SDK (or anything thrown while streaming) into one
 * sentence the user can act on. Branches on the API error type / status, never
 * on message text.
 */
export function describeAIError(err: unknown, modelId: string): string {
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return 'The request to the Anthropic API timed out. Check your network and try again.';
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return 'Could not reach the Anthropic API. Check your network connection and try again.';
  }
  if (err instanceof Anthropic.APIError) {
    const detail = apiMessage(err);
    const suffix = detail ? ` (${scrubSecrets(detail)})` : '';
    const type = err.type ?? undefined;
    if (type === 'authentication_error' || err.status === 401) {
      return 'The Anthropic API key was rejected. Set a valid key in the tray menu → Settings → API Key Settings.';
    }
    if (type === 'billing_error' || err.status === 402) {
      return `The Anthropic account has a billing problem${suffix}.`;
    }
    if (type === 'permission_error' || err.status === 403) {
      return `This API key is not allowed to use model "${modelId}"${suffix}. Pick another model in the tray menu → Settings → AI Assistant Settings.`;
    }
    if (type === 'not_found_error' || err.status === 404) {
      return `Model "${modelId}" was not found — it may be retired or misspelled. Pick a current model in the tray menu → Settings → AI Assistant Settings.`;
    }
    if (type === 'rate_limit_error' || err.status === 429) {
      return `Rate limited by the Anthropic API${suffix}. Wait a moment and try again.`;
    }
    if (type === 'overloaded_error' || err.status === 529) {
      return 'The Anthropic API is overloaded right now. Try again in a minute.';
    }
    if (err.status === 413) {
      return 'The selected text is too large to send. Select less and try again.';
    }
    if (type === 'invalid_request_error' || err.status === 400) {
      return `The Anthropic API rejected the request for model "${modelId}"${suffix}.`;
    }
    if (type === 'api_error' || type === 'timeout_error' || (err.status ?? 0) >= 500) {
      return 'The Anthropic API had a temporary error. Try again in a moment.';
    }
    return `Anthropic API error${err.status ? ` ${err.status}` : ''}${suffix}.`;
  }
  return 'Unexpected error while generating the response.';
}

/** Thrown by consumeReplyStream when the model declined the request. */
export class RefusalError extends Error {}

/**
 * Read a streamed reply: pass each text delta to `onText` and return the full
 * text. Thinking blocks (their text is empty by default on current models)
 * and server-side fallback blocks are skipped. A reply that ends with
 * `stop_reason: "refusal"` throws an Error worded for the user.
 */
export async function consumeReplyStream(
  stream: AsyncIterable<Anthropic.Beta.Messages.BetaRawMessageStreamEvent>,
  onText: (text: string) => void,
): Promise<string> {
  let fullText = '';
  let stopReason: string | null = null;
  let refusalCategory: string | null = null;
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      fullText += event.delta.text;
      onText(event.delta.text);
    } else if (event.type === 'message_delta') {
      stopReason = event.delta.stop_reason ?? stopReason;
      refusalCategory = event.delta.stop_details?.category ?? refusalCategory;
    }
  }
  if (stopReason === 'refusal') {
    throw new RefusalError(describeRefusal(refusalCategory));
  }
  return fullText;
}

/** Wording for a reply that ended with `stop_reason: "refusal"`. */
export function describeRefusal(category: string | null | undefined): string {
  return category
    ? `The model declined this request (safety category: ${category}).`
    : 'The model declined this request.';
}

export const MISSING_API_KEY_MESSAGE =
  'No Anthropic API key. Set one in the tray menu → Settings → API Key Settings, or export ANTHROPIC_API_KEY before starting CodeV.';
