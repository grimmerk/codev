/**
 * What wrote a reply: the model, its effort, and how much it had to read. From
 * one assistant record of a transcript, so it is true for that reply and costs
 * no further look. Pure.
 */
export interface ReplyEngine {
  model: string;
  /** `low` … `max`; absent when the record has none (older Claude Code). */
  effort?: string;
  /**
   * The whole prompt of that reply in tokens: the context in use, for the
   * most part. The transcript does not say how much the model can take.
   */
  contextTokens?: number;
}

const tokens = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);

/** Null for any other record, a subagent's, or a message Claude Code wrote itself (`<synthetic>`, an API error). */
export const engineOf = (record: unknown): ReplyEngine | null => {
  const r = record as {
    type?: unknown;
    isSidechain?: unknown;
    effort?: unknown;
    message?: { model?: unknown; usage?: Record<string, unknown> };
  } | null;
  const model = r?.type === 'assistant' && !r.isSidechain ? r.message?.model : undefined;
  if (typeof model !== 'string' || !model || model.startsWith('<')) return null;
  const usage = r?.message?.usage;
  const read = tokens(usage?.input_tokens) + tokens(usage?.cache_read_input_tokens) + tokens(usage?.cache_creation_input_tokens);
  return {
    model,
    ...(typeof r?.effort === 'string' && r.effort ? { effort: r.effort } : {}),
    ...(read ? { contextTokens: read } : {}),
  };
};

/**
 * The size a compaction left the context at, from the record that marks one;
 * null when it does not say, undefined for any other record.
 */
export const compactedTo = (record: unknown): number | null | undefined => {
  const r = record as { type?: unknown; subtype?: unknown; compactMetadata?: { postTokens?: unknown } } | null;
  if (r?.type !== 'system' || r.subtype !== 'compact_boundary') return undefined;
  return tokens(r.compactMetadata?.postTokens) || null;
};

/** What a read of the transcript says of the engine. */
export interface EngineNews {
  engine?: ReplyEngine;
  /** A compaction came after the newest reply that was read. */
  compactedTo?: number | null;
}

const withContext = ({ contextTokens: _was, ...engine }: ReplyEngine, now: number | null): ReplyEngine =>
  now ? { ...engine, contextTokens: now } : engine;

/** What is known after the news; `was` null: nothing before it. */
export const engineAfter = (was: ReplyEngine | null, news: EngineNews): ReplyEngine | null => {
  const engine = news.engine ?? was;
  return engine && news.compactedTo !== undefined ? withContext(engine, news.compactedTo) : engine;
};
