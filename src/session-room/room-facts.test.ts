import { describe, expect, it } from 'vitest';

import type { WaitingItem } from '../waiting-view/waiting-view';
import { allQuiet, bubbleText, DONE_MS, headline, itemFor, poseOf, PoseFacts, PoseResult, span, standOf } from './room-facts';

const NOW = Date.parse('2026-12-25T10:00:00Z');
const MIN = 60_000;
const item = (kind: string, minutesAgo: number, text = 'Shall I open the pull request?', putAway = false): WaitingItem => ({
  kind,
  text,
  context: '',
  since: new Date(NOW - minutesAgo * MIN).toISOString(),
  putAway,
  session: { sessionId: 's1', title: 'cart badge', account: 'main', projectPath: '/work/acme-shop' },
});
/** Claude Code's own word, read just now; the process runs for a day unless said otherwise. */
const own = (status: string, minutesAgo: number, startedMinutesAgo = 1440) => ({ status, at: NOW - minutesAgo * MIN, startedAt: NOW - startedMinutesAgo * MIN, readAt: NOW });
const facts = (over: Partial<PoseFacts>): PoseFacts => ({ dot: 'idle', dotAt: NOW - 5 * MIN, own: own('idle', 5), lookedAt: NOW, terminalGone: false, ...over });
const is = (over: Partial<PoseFacts>) => poseOf(facts(over), NOW);
const pose = (over: Partial<PoseFacts>) => is(over).pose;
/** A session without a registration that can be relied on (VS Code): only the status hook's entry. */
const hookOnly = (dot: string | undefined, minutesAgo: number, over: Partial<PoseFacts> = {}) => pose({ dot, dotAt: minutesAgo ? NOW - minutesAgo * MIN : 0, own: undefined, ...over });

describe('poseOf: the pose is true', () => {
  it('a running turn types, and a prompt raises the hand', () => {
    expect(pose({ dot: 'working', own: own('busy', 5) })).toBe('typing');
    expect(pose({ dot: 'needs-attention', own: own('waiting', 5) })).toBe('hand-up');
    expect(hookOnly('working', 2)).toBe('typing');
    expect(hookOnly('needs-attention', 2)).toBe('hand-up');
  });

  it('a turn of an hour still types, although the dot has given up after ten minutes', () => {
    expect(pose({ dot: 'idle', dotAt: NOW - 60 * MIN, dotGuessed: true, own: own('busy', 60) })).toBe('typing');
    // Where nobody says more than the old entry, nothing is claimed.
    expect(is({ dot: 'idle', dotAt: NOW - 60 * MIN, dotGuessed: true, own: undefined })).toMatchObject({ pose: 'reading', words: 'nothing heard from it for 1 h' });
  });

  it('a prompt that came after the last read of the registration raises the hand at once', () => {
    const before = { ...own('busy', 5), readAt: NOW - 2000 };
    expect(pose({ dot: 'needs-attention', dotAt: NOW - 1000, own: before })).toBe('hand-up');
    // The entry has whole seconds: read within the same one is not after it.
    expect(pose({ dot: 'needs-attention', dotAt: NOW - 1000, own: { ...before, readAt: NOW - 500 } })).toBe('hand-up');
    expect(pose({ dot: 'needs-attention', dotAt: NOW - 3000, own: { ...before, readAt: NOW } })).toBe('typing');
  });

  it('an idle session that asks something in plain text raises its hand, with the question', () => {
    expect(is({ item: item('question', 5) })).toMatchObject({ pose: 'hand-up', ask: 'Shall I open the pull request?', words: 'asked 5 min ago' });
  });

  it('a look that began before the last change of the session says nothing about it', () => {
    // Answered and finished again: the question was found before that.
    const again = { dotAt: NOW - MIN, own: own('idle', 1), item: item('question', 9) };
    expect(pose({ ...again, lookedAt: NOW - 2 * MIN })).toBe('done');
    expect(pose({ ...again, lookedAt: NOW - MIN / 2 })).toBe('hand-up');
    // The same when only one of the two sources has the change.
    expect(pose({ ...again, dotAt: 0, lookedAt: NOW - 2 * MIN })).toBe('done');
    expect(pose({ ...again, own: own('idle', 9), lookedAt: NOW - 2 * MIN })).not.toBe('hand-up');
    // A long turn whose dot fell back to idle: its entry still has a time.
    expect(pose({ dot: 'idle', dotGuessed: true, dotAt: NOW - 12 * MIN, own: undefined, lookedAt: NOW - 13 * MIN, item: item('question', 20) })).toBe('reading');
  });

  it('an answered session types, although the question is still in the last look', () => {
    expect(pose({ dot: 'working', dotAt: NOW - MIN, own: own('busy', 1), item: item('question', 9) })).toBe('typing');
    expect(hookOnly('working', 1, { item: item('question', 9) })).toBe('typing');
  });

  it('stopped by a usage limit: at the hatch until it ends, also when no hook said that the turn is over', () => {
    const limit = item('usage-limit', 2, "You've hit your weekly limit · resets Dec 26 at 6am (UTC)");
    const r = is({ dot: 'working', dotAt: NOW - 8 * MIN, own: own('idle', 2), item: limit });
    expect(r).toMatchObject({ pose: 'stopped', words: 'resets Dec 26 at 6am', until: Date.parse('2026-12-26T06:00:00Z') });
    expect(hookOnly('working', 8, { item: limit })).toBe('stopped');
    const over = item('usage-limit', 600, "You've hit your weekly limit · resets Dec 25 at 6am (UTC)");
    expect(pose({ dotAt: NOW - 600 * MIN, own: own('idle', 600), item: over })).toBe('asleep');
  });

  it('a question that was put away does not raise the hand again', () => {
    expect(pose({ item: item('question', 5, 'Shall I?', true) })).toBe('done');
  });

  it('a turn that has just ended goes from typing to the mug, before the registration is read again', () => {
    const before = { ...own('busy', 5), readAt: NOW - 4000 };
    expect(is({ dot: 'idle', dotAt: NOW - 2000, own: before })).toMatchObject({ pose: 'done', words: 'its turn ended less than a minute ago' });
    // But not when the dot only guesses.
    expect(pose({ dot: 'idle', dotAt: NOW - 2000, dotGuessed: true, own: before })).toBe('reading');
  });

  it('closing a dialog ends no turn: the time of the hook’s own `idle` counts', () => {
    expect(is({ dotAt: NOW - 180 * MIN, own: own('idle', 1) })).toMatchObject({ pose: 'asleep', words: 'idle for 3 h' });
    // An entry that a scan wrote later than that says nothing about the turn.
    expect(is({ dotAt: NOW - MIN, own: own('idle', 12) })).toMatchObject({ pose: 'done', words: 'its turn ended 12 min ago' });
  });

  it('a question nobody answered for more than two days keeps no paw up, and can still be read', () => {
    const days = (n: number) => is({ dotAt: 0, own: own('idle', n * 1440, 99999), item: item('question', n * 1440) });
    expect(days(1.9).pose).toBe('hand-up');
    expect(days(3)).toMatchObject({ pose: 'asleep', words: 'asked 3 days ago, and nothing since', ask: 'Shall I open the pull request?' });
  });

  it('claims nothing where nothing is certain', () => {
    expect(hookOnly(undefined, 0)).toBe('reading');
    expect(pose({ item: item('unsure', 5) })).toBe('reading');
    expect(is({ own: own('waiting', 5) })).toMatchObject({ pose: 'reading', words: 'a dialog is open in its terminal' });
    // A kind of a later version: as if it were not there.
    expect(pose({ item: item('something-new', 5) })).toBe('done');
  });

  it('a closed terminal: nobody can answer there, but a running turn runs', () => {
    expect(is({ terminalGone: true, dot: 'needs-attention' })).toMatchObject({ pose: 'reading', words: 'its terminal is closed; the process still runs' });
    expect(pose({ terminalGone: true, own: own('busy', 5) })).toBe('typing');
  });

  it('the mug is for half an hour after a turn, and only when a turn ended in this process', () => {
    expect(is({ own: own('idle', 12), dotAt: 0 })).toMatchObject({ pose: 'done', words: 'its turn ended 12 min ago' });
    expect(pose({ own: own('idle', DONE_MS / MIN), dotAt: 0 })).toBe('asleep');
    // Resumed five minutes ago, and nothing since: `idle` from its first seconds.
    expect(is({ own: own('idle', 5, 5.4), dotAt: 0 })).toMatchObject({ pose: 'asleep', words: 'idle for 5 min' });
    // CodeV's own scan wrote the entry: its time is that of the scan.
    expect(is({ own: undefined, dotWithoutTurn: true })).toMatchObject({
      pose: 'asleep',
      words: 'idle',
    });
    // The hook wrote it, in VS Code too, which keeps no registration that says more.
    expect(is({ own: undefined })).toMatchObject({
      pose: 'done',
      words: 'its turn ended 5 min ago',
    });
    expect(is({ own: undefined, dotAt: NOW - 40 * MIN })).toMatchObject({
      pose: 'asleep',
      words: 'idle for 40 min',
    });
  });

  it('a turn that ends soon after the start of its process ends in a mug as well', () => {
    const started = { ...own('idle', 5), startedAt: NOW - 5 * MIN - 40_000 };
    expect(pose({ own: started, dotAt: NOW - 5 * MIN })).toBe('done');
    // Not one that ended before that, in the process it was resumed from; nor the time of a scan.
    expect(pose({ own: started, dotAt: NOW - 9 * MIN })).toBe('asleep');
    // A dialog closed since then gives `idle` a new time, and is no turn either.
    const closed = { ...started, at: NOW - MIN };
    expect(pose({ own: closed, dotAt: NOW - 9 * MIN })).toBe('asleep');
    expect(pose({ own: closed, dotAt: NOW - 3 * MIN })).toBe('done');
    expect(
      pose({ own: started, dotAt: NOW - 5 * MIN, dotWithoutTurn: true }),
    ).toBe('asleep');
  });

  it('no nap between a turn and its mug, whenever the registration is read and however short the turn was', () => {
    const naps: string[] = [];
    for (const turn of [500, 2000, 4000, 60_000])
      for (const late of [-400, 0, 300, 900]) // Claude Code writes its word before the hook's, or after it
        for (let phase = 0; phase < 3000; phase += 100) {
          const [begun, end] = [NOW - turn, NOW];
          for (let t = end; t < end + 7000; t += 100) {
            // Read every three seconds; what is on screen is the last one.
            const readAt = t - ((t + phase) % 3000);
            const [status, at] =
              readAt >= end + late
                ? ['idle', end + late]
                : readAt >= begun
                  ? ['busy', begun]
                  : ['idle', NOW - 180 * MIN];
            const said = poseOf(
              facts({
                dotAt: Math.floor(end / 1000) * 1000,
                own: {
                  status,
                  at: at as number,
                  startedAt: NOW - 1440 * MIN,
                  readAt,
                } as PoseFacts['own'],
              }),
              t,
            );
            if (!['typing', 'done'].includes(said.pose))
              naps.push(
                `turn ${turn}, late ${late}, phase ${phase}, +${t - end}: ${said.pose}`,
              );
          }
        }
    expect(naps).toEqual([]);
  });
});

describe('words', () => {
  it('spans', () => {
    expect([10_000, 5 * MIN, 59 * MIN, 60 * MIN, 47 * 60 * MIN, 50 * 60 * MIN].map(span)).toEqual(['less than a minute', '5 min', '59 min', '1 h', '47 h', '2 days']);
  });

  it('those that need the user come first; that nobody does is said only when it was looked for', () => {
    const line = (poses: PoseResult['pose'][], looked: boolean, more: PoseResult[] = []) => headline([...poses.map((pose) => ({ pose, words: '', since: 0 })), ...more], looked);
    expect(line(['asleep', 'hand-up', 'typing', 'typing'], true)).toBe('1 needs you · 2 working · 1 idle');
    expect(line(['stopped'], true)).toBe('nobody needs you · 1 at a limit');
    expect(line(['stopped'], false)).toBe('1 at a limit');
    expect(line(['hand-up'], false)).toBe('1 needs you');
    // Claude Code says that it needs the user, and CodeV cannot see for what.
    const unsure = is({ item: item('unsure', 5) });
    expect(line(['asleep'], true, [unsure])).toBe('1 may need you · 1 idle');
    expect(allQuiet([unsure], true)).toBe(false);
  });

  it('a bubble shows the question at the end of a long line, not what comes before it', () => {
    expect(bubbleText('Done. The badge now reads the cart from the store, so it cannot be stale. Shall I open the pull request?')).toBe('… Shall I open the pull request?');
    expect(bubbleText('兩個版本都完成了，測試也都通過，畫面和原本一樣，效能也沒有變差，文件也更新了，另外也把舊的設定檔整理好了。要先合併第一個嗎？')).toBe('… 要先合併第一個嗎？');
    // Short, or no question at its end: as it is.
    expect(bubbleText('Done. Shall I open it?')).toBe('Done. Shall I open it?');
    const plain = 'Both are ready. Tell me which of the two layouts you want to keep, and I remove the other one.';
    expect(bubbleText(plain)).toBe(plain);
  });

  it('places: a raised hand at the desk, a usage limit at the hatch', () => {
    expect([standOf('hand-up'), standOf('stopped'), standOf('done')]).toEqual(['front', 'hatch', 'seat']);
  });
});

describe('itemFor', () => {
  it('two accounts with one session id: the row’s own account', () => {
    const other = { ...item('question', 1), session: { ...item('question', 1).session, account: 'work' } };
    expect(itemFor([other, item('error', 1)], 's1', 'main')?.kind).toBe('error');
    expect(itemFor([other], 's1', 'main')).toBeUndefined();
    expect(itemFor([other], 's1', undefined)).toBe(other);
  });
});
