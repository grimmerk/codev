/**
 * What wrote a reply: the model, its effort, and how much it had to read. From
 * one assistant record of a transcript, so it is true for that reply and costs
 * no further look. Pure: the window loads this too, so nothing here reads a file.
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
  /**
   * Until when the model provider keeps what that reply read, epoch ms: each
   * use begins the time anew, so it counts from the reply. Absent when the
   * record names no lifetime.
   */
  cacheUntil?: number;
  /**
   * From when on nothing of it can be in the cache any more. Later than
   * `cacheUntil` after a reply with the short lifetime: what it read may have
   * been kept for an hour by a reply before it.
   */
  coldFrom?: number;
}

const MINUTE = 60_000;
/** The lifetimes there are, as the records name them. */
const LIFETIMES: Record<string, number> = { '5m': 5 * MINUTE, '1h': 60 * MINUTE };

/**
 * How long the prompt of a reply stays in the cache, by its own record: the
 * lifetime of what it wrote there, else the one that was asked for. Of two the
 * shorter: nothing is claimed that may be gone. Undefined: not said, or
 * nothing of it was in the cache at all.
 */
const cacheLifetime = (record: { promptCacheRequested?: unknown }, usage: Record<string, unknown> | undefined): number | undefined => {
  if (!tokens(usage?.cache_read_input_tokens) && !tokens(usage?.cache_creation_input_tokens)) return undefined;
  const written = usage?.cache_creation as Record<string, unknown> | undefined;
  if (tokens(written?.ephemeral_5m_input_tokens)) return LIFETIMES['5m'];
  if (tokens(written?.ephemeral_1h_input_tokens)) return LIFETIMES['1h'];
  return typeof record.promptCacheRequested === 'string' ? LIFETIMES[record.promptCacheRequested] : undefined;
};

const tokens = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);

/** Null for any other record, a subagent's, or a message Claude Code wrote itself (`<synthetic>`, an API error). */
export const engineOf = (record: unknown): ReplyEngine | null => {
  const r = record as {
    type?: unknown;
    isSidechain?: unknown;
    effort?: unknown;
    timestamp?: unknown;
    promptCacheRequested?: unknown;
    message?: { model?: unknown; usage?: Record<string, unknown> };
  } | null;
  const model = r?.type === 'assistant' && !r.isSidechain ? r.message?.model : undefined;
  if (typeof model !== 'string' || !model || model.startsWith('<')) return null;
  const usage = r?.message?.usage;
  const read = tokens(usage?.input_tokens) + tokens(usage?.cache_read_input_tokens) + tokens(usage?.cache_creation_input_tokens);
  const lifetime = cacheLifetime(r ?? {}, usage);
  const at = typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
  return {
    model,
    ...(typeof r?.effort === 'string' && r.effort ? { effort: r.effort } : {}),
    ...(read ? { contextTokens: read } : {}),
    ...(lifetime && Number.isFinite(at) ? { cacheUntil: at + lifetime, coldFrom: at + LIFETIMES['1h'] } : {}),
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
  /** `/model` came after it: each model has a cache of its own. */
  modelAsked?: true;
}

/** The record of a `/model` typed in the session, whatever was chosen then: a message, or a `system` record that holds the text itself. */
export const asksModel = (record: unknown): boolean => {
  const r = record as { type?: unknown; subtype?: unknown; content?: unknown; message?: { content?: unknown } } | null;
  const text = r?.type === 'user' ? r.message?.content : r?.type === 'system' && r.subtype === 'local_command' ? r.content : null;
  return typeof text === 'string' && text.includes('<command-name>/model<');
};

const withoutCache = ({ cacheUntil: _until, coldFrom: _from, ...engine }: ReplyEngine): ReplyEngine => engine;

/** What was compacted is another text: what the cache holds of it is not known. */
const withContext = (was: ReplyEngine, now: number | null): ReplyEngine => {
  const { contextTokens: _was, ...engine } = withoutCache(was);
  return now ? { ...engine, contextTokens: now } : engine;
};

/** What is known after the news; `was` null: nothing before it. */
export const engineAfter = (was: ReplyEngine | null, news: EngineNews): ReplyEngine | null => {
  const engine = news.engine ?? was;
  if (!engine) return null;
  if (news.compactedTo !== undefined) return withContext(engine, news.compactedTo);
  return news.modelAsked ? withoutCache(engine) : engine;
};

/** What the next message makes the model read anew: the context, once the cache is over. Null when that is not known, or not so. */
export const coldTokens = (engine: ReplyEngine | null, now: number): number | null =>
  engine?.coldFrom !== undefined && engine.coldFrom <= now ? engine.contextTokens ?? null : null;
