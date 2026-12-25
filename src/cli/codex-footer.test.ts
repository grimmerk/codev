import { describe, expect, it } from 'vitest';

import { createUsageKeeper, FooterState, footerTree, isNews, UsageFile, usageWindows } from './codex-footer';

const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
const NOW = at(23, 12);
const limit = (percent: number, minutes: number | null, resets: number | null) => ({ used_percent: percent, window_minutes: minutes, resets_at: resets === null ? null : resets / 1000 });
const state = (over: Partial<NonNullable<FooterState['thread']>> = {}, rate_limits: NonNullable<FooterState['account']>['rate_limits'] = []): FooterState => ({
  account: { rate_limits },
  thread: {
    id: '019b7d6d-65cc-75b5-bf5b-74f249456a23', name: 'invoice parser', agent: { state: 'ready' },
    model: { display_name: 'gpt-x', reasoning_level: 'high' }, workspace: { cwd: '/w/shop' },
    usage: { context: { used_tokens: 20_010, used_percentage: 10 } }, ...over,
  },
});
const general = { limit_id: 'codex', limit_name: null as string | null, primary_limit: limit(42.6, 300, at(23, 14, 20)), secondary_limit: limit(85, 10_080, at(26, 9)) };

/** The lines a person sees: the text of each row, items two spaces apart. */
const lines = (node: any): string[] => node.children.map((r: any) => r.children.map(textOf).join('  '));
const textOf = (n: any): string => (typeof n === 'string' ? n : (n?.children ?? []).map(textOf).join(''));
const every = (n: any): any[] => (n && typeof n === 'object' ? [n, ...(n.children ?? []).flatMap(every)] : []);

describe('footerTree', () => {
  it('two lines: which thread, and what it runs with', () => {
    expect(lines(footerTree(state({}, [general]), 'work', NOW))).toEqual([
      'work  invoice parser  019b7d6d  shop',
      'gpt-x high  context 20k (10%)  5h 42% → 14:20  week 85% → Sat 09:00',
    ]);
  });

  it('leaves out what Codex does not say: an account without limits, a thread without a name', () => {
    expect(lines(footerTree(state({ name: null, usage: undefined, model: { display_name: 'gpt-x' } }), 'work', NOW))).toEqual(['work  019b7d6d  shop', 'gpt-x']);
    expect(lines(footerTree({}, 'work', NOW))).toEqual(['work', '']);
  });

  it('a limit in colour from 80%, red when reached; one past its reset is gone', () => {
    const colours = (percent: number, resets = at(23, 14)) =>
      every(footerTree(state({}, [{ ...general, primary_limit: limit(percent, 300, resets), secondary_limit: null }]), 'w', NOW)).flatMap((n) => (/^5h/.test(textOf(n)) && n.type === 'text' ? [n.props.color] : []));
    expect([colours(79), colours(80), colours(100)]).toEqual([['status-limit'], ['yellow'], ['red']]);
    expect(colours(99, at(23, 11))).toEqual([]);
  });

  it('only what Codex accepts: rows and columns with a gap, short text, no control characters', () => {
    const tree = footerTree(state({ name: `a\u001b[31m\n${'界'.repeat(200)}` }, [general]), 'work', NOW);
    for (const n of every(tree)) {
      expect(['col', 'row', 'text', 'badge', 'bold']).toContain(n.type);
      if (n.type === 'row' || n.type === 'col') expect(Number.isInteger(n.props.gap)).toBe(true);
    }
    const json = JSON.stringify(tree);
    expect(json).not.toMatch(/\\u001b|\\n/);
    expect(json.length).toBeLessThan(2000);
  });
});

describe('usageWindows', () => {
  it('names the windows as usage-reading.ts knows them; a limit of one model has its name', () => {
    const model = { limit_id: 'm1', limit_name: 'GPT-X Mini', primary_limit: limit(5, 10_080, null), secondary_limit: null as null };
    expect(usageWindows(state({}, [general, model])).map((w) => [w.kind, w.percent, w.resetsAt && Date.parse(w.resetsAt)])).toEqual([
      ['five_hour', 42.6, at(23, 14, 20)], ['seven_day', 85, at(26, 9)], ['seven_day_gpt_x_mini', 5, null],
    ]);
    expect(usageWindows({ account: { rate_limits: 'x' as never } })).toEqual([]);
    expect(usageWindows(state({}, [{ primary_limit: limit(1, 43_200, null) }, null as never]))[0].kind).toBe('30_day');
  });
});

describe('createUsageKeeper: an idle thread sends old numbers every second', () => {
  const setup = () => {
    let clock = NOW;
    let file: UsageFile | null = null;
    let writes = 0;
    const keeper = () =>
      createUsageKeeper({ configDir: '/h/work', now: () => clock, read: () => file, write: (f) => { file = f; writes += 1; } });
    return { keeper, file: () => file, writes: () => writes, pass: (ms: number) => { clock += ms; } };
  };
  const five = (percent: number, resets = at(23, 14)) => state({}, [{ ...general, primary_limit: limit(percent, 300, resets), secondary_limit: null }]);

  it('keeps the first sight of a figure, not the time it was sent last', () => {
    const s = setup();
    const keep = s.keeper();
    keep(five(40));
    expect(s.file()).toEqual({ version: 1, at: new Date(NOW).toISOString(), configDir: '/h/work', windows: [{ kind: 'five_hour', percent: 40, resetsAt: new Date(at(23, 14)).toISOString() }] });
    for (let i = 0; i < 100; i++) { s.pass(1000); keep(five(40)); }
    expect(s.writes()).toBe(1);
  });

  it('a second, idle thread of the account does not put the older figure back', () => {
    const s = setup();
    s.keeper()(five(40));
    const busy = s.keeper();
    s.pass(60_000);
    busy(five(55));
    s.keeper()(five(40));
    expect(s.file()?.windows[0].percent).toBe(55);
    // The next window begins low, and is newer all the same.
    busy(five(2, at(23, 19)));
    expect(s.file()?.windows[0].percent).toBe(2);
    s.keeper()(five(55));
    expect(s.file()?.windows[0].percent).toBe(2);
  });

  it('newer in one window and older in another: the newer of each', () => {
    const s = setup();
    s.keeper()(state({}, [{ ...general, primary_limit: limit(50, 300, at(23, 14)), secondary_limit: limit(60, 10_080, at(26, 9)) }]));
    s.keeper()(state({}, [{ ...general, primary_limit: limit(40, 300, at(23, 14)), secondary_limit: limit(61, 10_080, at(26, 9)) }]));
    expect(Object.fromEntries((s.file()?.windows ?? []).map((w) => [w.kind, w.percent]))).toEqual({ five_hour: 50, seven_day: 61 });
  });

  it('an account without limits writes nothing', () => {
    const s = setup();
    s.keeper()(state());
    expect(s.file()).toBeNull();
    expect(isNews([], [])).toBe(false);
  });
});
