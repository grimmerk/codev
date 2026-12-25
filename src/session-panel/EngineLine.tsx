/** `opus-5-6 · high · 312k context` in the panel's header. */
import type { FC } from 'react';

import type { ReplyEngine } from '../cli/reply-engine';

/** `claude-opus-5-6-20261101` → `opus-5-6`. */
export const shortModel = (model: string): string =>
  model.replace(/^.*claude-/, '').replace(/-\d{8}.*$/, '').replace(/\[.*$/, '');

/** `312k`, `1.2M`; whole thousands, as the last one is out of date with the next word. */
export const shortTokens = (n: number): string =>
  n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

export const EngineLine: FC<{ engine: ReplyEngine }> = ({ engine }) => (
  <span
    title={`What the last reply was written with${engine.effort ? `: ${engine.model}, effort ${engine.effort}` : `: ${engine.model}`}${engine.contextTokens ? `, ${engine.contextTokens.toLocaleString('en-US')} tokens of context` : ''}. A change of model or effort shows with the next reply.`}
    // A model behind a gateway can have any name: cut, as the project's.
    style={{ whiteSpace: 'nowrap', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums' }}
  >
    {[shortModel(engine.model), engine.effort, engine.contextTokens && `${shortTokens(engine.contextTokens)} context`].filter(Boolean).join(' · ')}
  </span>
);
