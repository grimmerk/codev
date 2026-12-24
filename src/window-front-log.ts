/**
 * Why CodeV came to the front: one JSON line per event in
 * `window-front.jsonl`, beside `switch-timing.jsonl` in this instance's store
 * directory. The window coming forward by itself takes the keyboard from
 * whatever the user is typing in, and afterwards nothing said who asked for
 * it: a shortcut, the Dock, a second launch, or another program.
 *
 * Two kinds of lines:
 * - a reason (`shortcut:…`, `tray`, `activate`, `second-launch`, …),
 *   written where the app decides to show its window, with the window's
 *   state BEFORE it does;
 * - `became-active`, when macOS makes CodeV the active app, with the last
 *   reason and its age. With no recent reason (`after: null`) CodeV did not
 *   ask for it: a click on its window, ⌘-Tab, or another program.
 *
 * Written: times, fixed words, window state, the file name of a CLI script.
 * Never a title, a path, a prompt or an argument.
 *
 * The file is capped and rotated like the switch timing log, and a failure
 * to write is dropped. No Electron import.
 */
import * as path from 'path';

import { currentConfigDir } from './instance';
import { appendSwitchLogLine } from './switch-timing-log';

export const FRONT_LOG_FILENAME = 'window-front.jsonl';
/** About 1,500 lines; one older file of the same size is kept. */
export const FRONT_LOG_MAX_BYTES = 256 * 1024;
/** A reason older than this did not cause an activation. */
export const FRONT_REASON_MS = 2000;

/** Second launches that show nothing (cli-launch.ts). */
const NOT_SHOWN = ['second-launch-ignored', 'second-launch-early'];

export interface WindowState {
  visible: boolean;
  focused: boolean;
}

export interface FrontEvent {
  reason: string;
  /** The switcher window before the app acts on `reason`; null when there is none. */
  window: WindowState | null;
  /** The CLI script of a second launch. */
  script?: string;
  /** What macOS says with `activate` (a Dock click, or another program): was any window on screen. */
  hasVisibleWindows?: boolean;
}

export interface FrontLogDeps {
  now?: () => number;
  append?: (line: string) => Promise<void>;
}

export const createFrontLog = (deps: FrontLogDeps = {}) => {
  const now = deps.now ?? Date.now;
  const append =
    deps.append ??
    ((line: string) =>
      appendSwitchLogLine(path.join(currentConfigDir(), FRONT_LOG_FILENAME), line, FRONT_LOG_MAX_BYTES));
  let last: { reason: string; at: number } | null = null;
  let activeAt: number | null = null;
  // One append at a time, or two could both decide to rotate.
  let queue: Promise<void> = Promise.resolve();
  const write = (record: Record<string, unknown>, at: number) => {
    const line = JSON.stringify({ ts: new Date(at).toISOString(), ...record });
    queue = queue.then(() => append(line)).catch(() => undefined);
  };
  return {
    /** The app is about to show its window, or decided not to. */
    note: (e: FrontEvent): void => {
      const at = now();
      // A Dock click makes the app active just before it reports itself; a
      // reopen from another program may not.
      const record = { ...e, sinceActiveMs: activeAt === null ? null : at - activeAt };
      // Decided not to show: an activation just after it has another cause.
      if (!NOT_SHOWN.includes(e.reason)) last = { reason: e.reason, at };
      write(record, at);
    },
    /** macOS made CodeV the active app. */
    becameActive: (window: WindowState | null): void => {
      const at = now();
      activeAt = at;
      const recent = last && at - last.at <= FRONT_REASON_MS ? last : null;
      write(
        {
          reason: 'became-active',
          window,
          after: recent ? recent.reason : null,
          ...(recent ? { afterMs: at - recent.at } : {}),
        },
        at,
      );
    },
    /** Resolves when every line so far is written or dropped. For tests. */
    settled: (): Promise<void> => queue,
  };
};
