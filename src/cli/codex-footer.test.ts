import { describe, expect, it } from 'vitest';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { createUsageKeeper, FooterState, footerTree, UsageFile, usageWindows } from './codex-footer';
import { readUsage } from './usage-reading';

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

  it('a snapshot of another shape gives at least the account: Codex stops asking after an error', () => {
    const odd = footerTree({ thread: { name: 5, workspace: { cwd: {} } } } as never, 'work', NOW);
    expect(textOf(odd)).toBe('work');
    expect(textOf(footerTree(state({}, [{ primary_limit: limit(1, 300, 9e18) }]), 'work', NOW))).toBe('work');
  });

  it('only what Codex accepts: rows and columns with a gap, short text, no control characters', () => {
    const tree = footerTree(state({ name: `a\u001b[31m\n\u0085\u202e${'界'.repeat(200)}` }, [general]), 'work', NOW);
    for (const n of every(tree)) {
      expect(['col', 'row', 'text', 'badge', 'bold']).toContain(n.type);
      if (n.type === 'row' || n.type === 'col') expect(Number.isInteger(n.props.gap)).toBe(true);
    }
    const json = JSON.stringify(tree);
    expect(json).not.toMatch(/\\u001b|\\n|[\u0080-\u009f\u202e]/);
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
    const kind = (minutes: number | null) => usageWindows(state({}, [{ primary_limit: limit(1, minutes, null) }, null as never]))[0].kind;
    expect([299, 10_079, 43_800, 60, null].map(kind)).toEqual(['five_hour', 'seven_day', '30_day', '1_hour', 'usage']);
  });
});

describe('createUsageKeeper', () => {
  const setup = () => {
    let clock = NOW;
    let file: UsageFile | null = null;
    const count = { reads: 0, writes: 0 };
    let full = false;
    const keeper = (configDir = '/h/work') =>
      createUsageKeeper({
        configDir,
        now: () => clock,
        read: () => { count.reads += 1; return file; },
        write: (f) => {
          if (full) throw new Error('disk full');
          file = f;
          count.writes += 1;
        },
      });
    /** `seconds` of the same snapshot, one each second. */
    const stay = (keep: (s: FooterState) => void, s: FooterState, seconds: number) => {
      for (let i = 0; i < seconds; i++) { clock += 1000; keep(s); }
    };
    return { keeper, count, stay, percent: () => file?.windows[0].percent, file: () => file, now: () => clock, setFull: (on: boolean) => { full = on; } };
  };
  const five = (percent: number, resets: number | null = at(23, 14)) => state({}, [{ ...general, primary_limit: limit(percent, 300, resets), secondary_limit: null }]);

  it('writes the first figures and each new one; the same ones only every ten minutes, without a look at the file', () => {
    const s = setup();
    const keep = s.keeper();
    keep(five(40));
    expect(s.file()).toEqual({ version: 1, at: new Date(NOW).toISOString(), configDir: '/h/work', windows: [{ kind: 'five_hour', percent: 40, resetsAt: new Date(at(23, 14)).toISOString() }] });
    s.stay(keep, five(40), 599);
    expect(s.count).toEqual({ reads: 1, writes: 1 });
    s.stay(keep, five(40), 1);
    expect(s.count).toEqual({ reads: 2, writes: 2 });
    expect(Date.parse(s.file()?.at ?? '')).toBe(s.now());
    s.stay(keep, five(41), 1);
    expect(s.percent()).toBe(41);
  });

  it('a window whose figures are behind the file waits, and does not put them back', () => {
    const s = setup();
    s.keeper()(five(55));
    const behind = s.keeper();
    s.stay(behind, five(40), 100);
    expect(s.percent()).toBe(55);
    expect(s.count.reads).toBeLessThan(15);
    // Another window goes on writing: this one never settles.
    const busy = s.keeper();
    for (let p = 56; p < 62; p++) { s.stay(busy, five(p), 1); s.stay(behind, five(40), 60); }
    expect(s.percent()).toBe(61);
  });

  it('a figure that goes down counts: at once when it was seen to change, after some minutes when not', () => {
    const s = setup();
    const keep = s.keeper();
    keep(five(100));
    s.stay(keep, five(3), 1); // reset early
    expect(s.percent()).toBe(3);
    const other = setup();
    other.keeper()(five(95, at(28, 9)));
    // Another login in the same home: less, and another reset time.
    const fresh = other.keeper();
    other.stay(fresh, five(10, at(25, 9)), 170);
    expect(other.percent()).toBe(95);
    other.stay(fresh, five(10, at(25, 9)), 30);
    expect(other.percent()).toBe(10);
  });

  it('the next window begins low and counts at once; a reset that shifts by seconds is the same window', () => {
    const s = setup();
    s.keeper()(five(90));
    s.keeper()(five(2, at(23, 19)));
    expect(s.percent()).toBe(2);
    s.keeper()(five(1, at(23, 19) + 40_000));
    expect(s.percent()).toBe(2);
  });

  it('a window without a reset time goes on growing', () => {
    const s = setup();
    s.keeper()(five(10, null));
    s.keeper()(five(95, null));
    expect(s.percent()).toBe(95);
  });

  it('a write that failed is tried again; the file of another home is not this one', () => {
    const s = setup();
    const keep = s.keeper();
    s.setFull(true);
    expect(() => keep(five(100))).toThrow('disk full');
    s.setFull(false);
    s.stay(keep, five(100), 11);
    expect(s.percent()).toBe(100);
    s.keeper('/h/other')(five(5));
    expect(s.file()).toMatchObject({ configDir: '/h/other', windows: [{ percent: 5 }] });
  });

  it('an account without limits writes nothing', () => {
    const s = setup();
    s.keeper()(state());
    expect(s.count).toEqual({ reads: 0, writes: 0 });
  });

  it('usage-reading.ts reads what is written here', () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cx-usage-')));
    const s = setup();
    s.keeper(base)(state({}, [general]));
    fs.writeFileSync(path.join(base, 'codex-x.json'), JSON.stringify(s.file()));
    const { readings, warnings } = readUsage([{ label: 'Codex work', dir: base }], { dir: base, now: NOW + 60_000 });
    fs.rmSync(base, { recursive: true, force: true });
    expect(warnings).toEqual([]);
    expect(readings?.map((r) => [r.account, r.kind, r.percent, r.resetsAt, r.stale])).toEqual([
      ['Codex work', 'five_hour', 42.6, at(23, 14, 20), false], ['Codex work', 'seven_day', 85, at(26, 9), false],
    ]);
  });
});
