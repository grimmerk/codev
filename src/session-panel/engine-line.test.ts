import { describe, expect, it, vi } from 'vitest';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { coldTokensOf, readEngine } from '../cli/read-engine';
import { coldTokens, compactedTo, engineAfter, engineOf } from '../cli/reply-engine';
import { textOf } from '../switcher/test-elements';
import { renderHook } from '../test-utils/render-hook';
import { EngineText, shortModel, shortTokens, useDrawAgainAt } from './EngineLine';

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

describe('the prompt cache', () => {
  const AT = new Date(2026, 11, 23, 13, 20).getTime();
  const reply = (over: Record<string, unknown>, cache_creation?: Record<string, number>, usage: Record<string, unknown> = {}) =>
    record({ timestamp: new Date(AT).toISOString(), ...over }, { usage: { input_tokens: 5, cache_read_input_tokens: 292_000, cache_creation_input_tokens: 0, cache_creation, ...usage } });
  const minutes = (r: unknown) => {
    const until = engineOf(r)?.cacheUntil;
    return until === undefined ? undefined : (until - AT) / 60_000;
  };

  it('lasts as long as the record says, from the reply on; of two lifetimes the shorter', () => {
    expect(minutes(reply({}, { ephemeral_1h_input_tokens: 900, ephemeral_5m_input_tokens: 0 }))).toBe(60);
    expect(minutes(reply({}, { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 900 }))).toBe(5);
    expect(minutes(reply({}, { ephemeral_1h_input_tokens: 9, ephemeral_5m_input_tokens: 9 }))).toBe(5);
    // It wrote nothing: what was asked for.
    expect(minutes(reply({ promptCacheRequested: '1h' }, { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 }))).toBe(60);
  });

  it('claims nothing the record does not say', () => {
    expect(minutes(reply({}))).toBeUndefined();
    expect(minutes(reply({ promptCacheRequested: '2d' }))).toBeUndefined();
    expect(minutes(reply({ promptCacheRequested: '1h' }, undefined, { cache_read_input_tokens: 0 }))).toBeUndefined();
    expect(minutes(reply({ promptCacheRequested: '1h', timestamp: undefined }))).toBeUndefined();
  });

  it('a fixed time while it lasts, then cold; the tokens count only then', () => {
    const engine = engineOf(reply({ promptCacheRequested: '1h' }));
    const line = (now: number) => textOf(EngineText({ engine: engine!, now }));
    expect(line(AT)).toBe('opus-5-6 · xhigh · 292k context · cache until 14:20');
    expect(line(AT + 61 * 60_000)).toBe('opus-5-6 · xhigh · 292k context · cache cold');
    expect([coldTokens(engine, AT), coldTokens(engine, AT + 61 * 60_000), coldTokens(null, AT)]).toEqual([null, 292_005, null]);
    // A compacted context is another text.
    expect(engineAfter(engine, { compactedTo: 31_000 })?.cacheUntil).toBeUndefined();
  });

  it('after a reply with the short lifetime: nothing is claimed until the hour of one before it is over', () => {
    const engine = engineOf(reply({}, { ephemeral_5m_input_tokens: 300 }))!;
    const line = (minutes: number) => textOf(EngineText({ engine, now: AT + minutes * 60_000 })).split(' · ').pop();
    expect([line(4), line(20), line(61)]).toEqual(['cache until 13:25', '292k context', 'cache cold']);
    expect(coldTokens(engine, AT + 20 * 60_000)).toBeNull();
  });

  it('draws again when a time has come, and not before', async () => {
    vi.useFakeTimers({ now: AT });
    vi.stubGlobal('window', {});
    const h = await renderHook(() => useDrawAgainAt(AT + 60_000, AT - 1, undefined, AT + 120_000), undefined);
    const drawn = h.renders.length;
    await h.run(() => vi.advanceTimersByTimeAsync(59_000));
    expect(h.renders.length).toBe(drawn);
    await h.run(() => vi.advanceTimersByTimeAsync(2000));
    expect(h.renders.length).toBe(drawn + 1);
    await h.run(() => vi.advanceTimersByTimeAsync(60_000));
    expect(h.renders.length).toBe(drawn + 2);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is read from the end of a transcript', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-')), 's.jsonl');
    const write = (...l: unknown[]) => fs.writeFileSync(file, l.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const said = reply({ promptCacheRequested: '1h' });
    write(said, record({ isSidechain: true }), { type: 'user' });
    expect(readEngine(file)?.cacheUntil).toBe(AT + 3_600_000);
    write(said, { type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 31_000 } });
    expect(readEngine(file)).toEqual({ model: 'claude-opus-5-6', effort: 'xhigh', contextTokens: 31_000 });
    // Another model has a cache of its own.
    write(said, { type: 'user', message: { role: 'user', content: '<command-name>/model</command-name>' } });
    expect(readEngine(file)).toEqual({ model: 'claude-opus-5-6', effort: 'xhigh', contextTokens: 292_005 });
    write(said);
    expect([coldTokensOf(file, AT), coldTokensOf(file, AT + 61 * 60_000)]).toEqual([null, 292_005]);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
    expect(readEngine(file)).toBeNull();
  });
});

describe('EngineLine', () => {
  it('shows what is known, and nothing for what is not', () => {
    const line = (engine: Parameters<typeof EngineText>[0]['engine']) => textOf(EngineText({ engine, now: 0 }));
    expect(line({ model: 'claude-opus-5-6', effort: 'xhigh', contextTokens: 312_005 })).toBe('opus-5-6 · xhigh · 312k context');
    expect(line({ model: 'claude-haiku-5-5-20261101' })).toBe('haiku-5-5');
  });

  it('short forms', () => {
    expect(shortModel('us.anthropic.claude-opus-5-6[1m]')).toBe('opus-5-6');
    expect([950, 1000, 999_400, 999_500, 1_240_000].map(shortTokens)).toEqual(['950', '1k', '999k', '1.0M', '1.2M']);
  });
});
