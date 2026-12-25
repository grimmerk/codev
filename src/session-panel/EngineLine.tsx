/** `opus-5-6 · high · 312k context` in the panel's header. */
import { FC, useEffect, useState } from 'react';

import type { ReplyEngine } from '../cli/reply-engine';

/** `claude-opus-5-6-20261101` → `opus-5-6`. */
export const shortModel = (model: string): string =>
  model.replace(/^.*claude-/, '').replace(/-\d{8}.*$/, '').replace(/\[.*$/, '');

/** `312k`, `1.2M`; whole thousands, as the last one is out of date with the next word. */
export const shortTokens = (n: number): string =>
  n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

const clock = (t: number): string => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** A fixed time, not a count of minutes: it stays true without being drawn again, and hurries nobody. */
const cacheText = (engine: ReplyEngine, now: number): string | undefined =>
  engine.cacheUntil !== undefined && engine.cacheUntil > now
    ? `cache until ${clock(engine.cacheUntil)}`
    : engine.coldFrom !== undefined && engine.coldFrom <= now
      ? 'cache cold'
      : undefined; // in between: some of it may still be there

const cacheTip = (engine: ReplyEngine, now: number): string =>
  !cacheText(engine, now)
    ? ''
    : (engine.cacheUntil ?? 0) > now
      ? `\nUntil about ${clock(engine.cacheUntil ?? 0)} the model reads most of this context from its cache; each reply begins that time anew.`
      : '\nThe cache is over: the next message makes the model read all of this context anew.';

export const EngineText: FC<{ engine: ReplyEngine; now: number }> = ({ engine, now }) => (
  <span
    title={`What the last reply was written with${engine.effort ? `: ${engine.model}, effort ${engine.effort}` : `: ${engine.model}`}${engine.contextTokens ? `, ${engine.contextTokens.toLocaleString('en-US')} tokens of context` : ''}. A change of model or effort shows with the next reply.${cacheTip(engine, now)}`}
    // A model behind a gateway can have any name: cut, as the project's.
    style={{ whiteSpace: 'nowrap', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums' }}
  >
    {[shortModel(engine.model), engine.effort, engine.contextTokens && `${shortTokens(engine.contextTokens)} context`, cacheText(engine, now)].filter(Boolean).join(' · ')}
  </span>
);

/** Draws once more at each of these times that is still to come; no clock runs in between. */
export const useDrawAgainAt = (...times: (number | undefined)[]): void => {
  const [, drawAgain] = useState(0);
  useEffect(() => {
    const timers = times
      .filter((t): t is number => t !== undefined && t > Date.now())
      .map((t) => setTimeout(() => drawAgain((n) => n + 1), t - Date.now() + 500));
    return () => timers.forEach(clearTimeout);
  }, times);
};

export const EngineLine: FC<{ engine: ReplyEngine }> = ({ engine }) => {
  useDrawAgainAt(engine.cacheUntil, engine.coldFrom);
  return <EngineText engine={engine} now={Date.now()} />;
};
