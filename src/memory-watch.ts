/**
 * Looks at the memory every 30 s (10 s near a limit) while Settings →
 * Sessions → "Warn before memory runs out" is on, and gives the warnings of
 * src/session-load/memory.ts. A look is one `sysctl`. Who uses the memory is
 * measured only when there is a warning to give.
 */
import type { PausedRecord } from './cli/session-pause';
import { MEMORY, MemoryNow, reminderText, shouldRemind, WATCH_START, watchStep } from './session-load/memory';

export interface MemoryWatchDeps {
  /** Null when it could not be read. */
  memory: () => Promise<MemoryNow | null>;
  /** The text of a warning; it measures, and never rejects. */
  warning: (stage: 1 | 2, m: MemoryNow) => Promise<{ title: string; body: string }>;
  /** What the file says is paused; costs nothing. */
  recorded: () => PausedRecord[];
  /** What is paused: asks `ps`. */
  paused: () => Promise<PausedRecord[]>;
  titles: (records: PausedRecord[]) => Promise<Map<string, string>>;
  notify: (text: { title: string; body: string }) => void;
  now: () => number;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
}

export const createMemoryWatch = (deps: MemoryWatchDeps) => {
  let run = 0; // each start is a run of its own: what an older one still waits for is dropped
  let timer: unknown = null;
  let state = WATCH_START;
  /** `pausedAt` of the last pause that was reminded of. */
  let reminded = 0;

  const look = async (mine: number): Promise<void> => {
    let nextInMs: number = MEMORY.everyMs;
    try {
      const m = await deps.memory();
      if (mine !== run) return;
      if (m) {
        const step = watchStep(state, m, deps.now());
        state = step.state;
        nextInMs = step.nextInMs;
        if (step.warn) {
          const text = await deps.warning(step.warn, m);
          if (mine !== run) return;
          deps.notify(text);
        } else if (shouldRemind(state, deps.recorded(), reminded, deps.now())) {
          const paused = await deps.paused();
          const titles = await deps.titles(paused);
          if (mine !== run) return;
          if (paused.length) {
            reminded = Math.max(...paused.map((r) => r.pausedAt));
            deps.notify(reminderText(paused, (id) => titles.get(id) || id.slice(0, 8), deps.now()));
          }
        }
      }
    } catch (e) {
      console.error('[memory-watch]', (e as Error).message);
    }
    if (mine === run) timer = deps.setTimer(() => void look(mine), nextInMs);
  };

  return {
    start: (): void => {
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
      state = WATCH_START;
      void look(++run);
    },
    /** No timer is left. */
    stop: (): void => {
      run++;
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    },
  };
};
