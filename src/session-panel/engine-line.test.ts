import { describe, expect, it } from 'vitest';

import { compactedTo, engineAfter, engineOf } from '../cli/reply-engine';
import { textOf } from '../switcher/test-elements';
import { EngineLine, shortModel, shortTokens } from './EngineLine';

/** The shape of a real assistant record (Claude Code 2.1.35x), values invented. */
const record = (over: Record<string, unknown> = {}, message: Record<string, unknown> = {}) => ({
  type: 'assistant',
  isSidechain: false,
  effort: 'xhigh',
  message: {
    model: 'claude-opus-5-6',
    usage: { input_tokens: 5, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 292_000, output_tokens: 800 },
    ...message,
  },
  ...over,
});

describe('engineOf', () => {
  it('model, effort, and everything the reply had to read, cached or not', () => {
    expect(engineOf(record())).toEqual({ model: 'claude-opus-5-6', effort: 'xhigh', contextTokens: 312_005 });
  });

  it('leaves out what a record does not say', () => {
    expect(engineOf(record({ effort: undefined }, { usage: undefined }))).toEqual({ model: 'claude-opus-5-6' });
  });

  it('is not told by a subagent, by a message Claude Code wrote itself, or by the person', () => {
    expect(engineOf(record({ isSidechain: true }))).toBeNull();
    expect(engineOf(record({}, { model: '<synthetic>' }))).toBeNull();
    expect(engineOf(record({ type: 'user' }))).toBeNull();
    expect(engineOf(null)).toBeNull();
  });
});

describe('a compaction', () => {
  const was = { model: 'claude-opus-5-6', effort: 'high', contextTokens: 312_005 };
  const boundary = (compactMetadata?: Record<string, unknown>) => ({ type: 'system', subtype: 'compact_boundary', compactMetadata });

  it('says what it left', () => {
    expect(compactedTo(boundary({ trigger: 'manual', preTokens: 312_005, postTokens: 31_000 }))).toBe(31_000);
    expect(compactedTo(boundary())).toBeNull();
    expect(compactedTo({ type: 'system', subtype: 'turn_duration' })).toBeUndefined();
  });

  it('changes the context and not the model; without a size no old one stays', () => {
    expect(engineAfter(was, { compactedTo: 31_000 })).toEqual({ ...was, contextTokens: 31_000 });
    expect(engineAfter(was, { compactedTo: null })).toEqual({ model: was.model, effort: was.effort });
    expect(engineAfter(was, {})).toBe(was);
    expect(engineAfter(null, { compactedTo: 5 })).toBeNull();
    expect(engineAfter(was, { engine: { model: 'claude-new' } })).toEqual({ model: 'claude-new' });
  });
});

describe('EngineLine', () => {
  it('shows what is known, and nothing for what is not', () => {
    const line = (engine: Parameters<typeof EngineLine>[0]['engine']) => textOf(EngineLine({ engine }));
    expect(line({ model: 'claude-opus-5-6', effort: 'xhigh', contextTokens: 312_005 })).toBe('opus-5-6 · xhigh · 312k context');
    expect(line({ model: 'claude-haiku-5-5-20261101' })).toBe('haiku-5-5');
  });

  it('short forms', () => {
    expect(shortModel('us.anthropic.claude-opus-5-6[1m]')).toBe('opus-5-6');
    expect([950, 1000, 999_400, 999_500, 1_240_000].map(shortTokens)).toEqual(['950', '1k', '999k', '1.0M', '1.2M']);
  });
});
