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
