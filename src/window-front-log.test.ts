import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { createFrontLog } from './window-front-log';
import { appendSwitchLogLine } from './switch-timing-log';

const harness = () => {
  let t = Date.parse('2026-01-01T00:00:00Z');
  const lines: Record<string, unknown>[] = [];
  const log = createFrontLog({
    now: () => t,
    append: async (line) => {
      lines.push(JSON.parse(line));
    },
  });
  return { log, lines, pass: (ms: number) => (t += ms) };
};
const BEHIND = { visible: true, focused: false };

describe('window-front log', () => {
  it('ties an activation to the reason just before it', async () => {
    const { log, lines, pass } = harness();
    log.note({ reason: 'second-launch', window: BEHIND });
    pass(40);
    log.becameActive(BEHIND);
    await log.settled();
    expect(lines).toEqual([
      { ts: '2026-01-01T00:00:00.000Z', reason: 'second-launch', window: BEHIND, sinceActiveMs: null },
      { ts: '2026-01-01T00:00:00.040Z', reason: 'became-active', window: BEHIND, after: 'second-launch', afterMs: 40 },
    ]);
  });

  it('says so when CodeV did not ask to come forward', async () => {
    const { log, lines, pass } = harness();
    log.becameActive(null);
    log.note({ reason: 'tray', window: null });
    pass(5000);
    log.becameActive(BEHIND);
    await log.settled();
    expect(lines.filter((l) => l.reason === 'became-active').map((l) => l.after)).toEqual([null, null]);
  });

  it('a second launch that was ignored is not the reason of what comes after it', async () => {
    const { log, lines, pass } = harness();
    log.note({ reason: 'second-launch-ignored', window: BEHIND, script: 'codev-session.js' });
    pass(40);
    log.becameActive(BEHIND);
    await log.settled();
    expect(lines[1]).toMatchObject({ reason: 'became-active', after: null });
  });

  it('a Dock click (active first, then activate) and a reopen from elsewhere differ in sinceActiveMs', async () => {
    const { log, lines, pass } = harness();
    log.becameActive(null);
    pass(20);
    log.note({ reason: 'activate', window: null, hasVisibleWindows: false });
    pass(60_000);
    log.note({ reason: 'activate', window: null, hasVisibleWindows: false });
    await log.settled();
    expect(lines.filter((l) => l.reason === 'activate').map((l) => l.sinceActiveMs)).toEqual([20, 60_020]);
  });

  it('writes in order, one at a time, stays under the cap, and survives a failed write', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-front-'));
    const file = path.join(dir, 'window-front.jsonl');
    let n = 0;
    const log = createFrontLog({
      append: async (line) => {
        if (n++ === 3) throw new Error('disk');
        await appendSwitchLogLine(file, line, 1000);
      },
    });
    for (let i = 0; i < 30; i++) log.note({ reason: `r${i}`, window: BEHIND });
    await log.settled();
    const read = (f: string) =>
      fs.readFileSync(f, 'utf-8').trim().split('\n').map((l) => Number(JSON.parse(l).reason.slice(1)));
    const kept = [...read(`${file}.1`), ...read(file)];
    expect(kept[kept.length - 1]).toBe(29);
    expect(kept).toEqual([...kept].sort((a, b) => a - b));
    expect(fs.statSync(file).size).toBeLessThanOrEqual(1000);
    expect(fs.statSync(`${file}.1`).size).toBeLessThanOrEqual(1000);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.rmSync(dir, { recursive: true });
  });
});
