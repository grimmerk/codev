/**
 * Main-process owner of the `codev-index` sidecar: keeps the full-text index
 * fresh in the background and runs searches for the Sessions tab.
 *
 * - Updates at startup (after a short delay, so launch is not slowed) and
 *   every 10 minutes, at low CPU priority, never two at once — and the binary
 *   holds its own lock, so a CLI run and the app cannot both write.
 * - A search cancels the one before it: typing fast must not queue processes.
 * - No binary (a dev checkout without `cargo build`): the feature reports
 *   itself unavailable and logs why once; nothing else changes.
 *
 * Design and measurements: docs/transcript-search-design.md.
 */
import { ChildProcess, execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';

import { archiveRoot, readArchiveAccounts } from './cli/transcript-archive';
import {
  findIndexBinary,
  FullTextResult,
  indexBinaryCandidates,
  searchArgs,
  TRANSCRIPT_INDEX_DIR,
  updateArgs,
} from './cli/transcript-search';
import { currentConfigDir, isTestInstance } from './instance';

const UPDATE_EVERY_MS = 10 * 60 * 1000;
const FIRST_UPDATE_DELAY_MS = 20 * 1000;
// A full first build of a ~7 GB corpus took 8 s on the reference machine;
// this bounds a pathological run, not a normal one.
const UPDATE_TIMEOUT_MS = 15 * 60 * 1000;
const SEARCH_LIMITS = { timeoutMs: 15 * 1000, maxBuffer: 32 * 1024 * 1024 };
const LOW_PRIORITY = 10; // nice value

let binary: string | null = null;
let indexDir = TRANSCRIPT_INDEX_DIR;
let updating: ChildProcess | null = null;
/** The running search. `superseded`: CodeV killed it on purpose, for a newer search or to quit. */
let searching: { child: ChildProcess; superseded: boolean } | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let lastUpdate: { at: number; ok: boolean; summary: string } | null = null;
let accountsForUpdate: (() => { label: string; dir: string }[]) | null = null;

export const transcriptIndexAvailable = (): boolean => binary !== null;

/** Find the binary. Logs one line either way, so a missing feature is explained. */
export const initTranscriptIndex = (opts: {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
}): void => {
  const candidates = indexBinaryCandidates({
    override: process.env.CODEV_INDEX_BIN,
    resourcesPath: opts.isPackaged ? opts.resourcesPath : undefined,
    repoRoot: opts.isPackaged ? undefined : opts.appPath,
  });
  if (process.env.CODEV_INDEX_DIR) indexDir = process.env.CODEV_INDEX_DIR;
  // A test instance (CODEV_INSTANCE) builds its own index in its own store
  // dir: two processes updating one index would contend for its writer lock.
  else if (isTestInstance()) {
    indexDir = path.join(currentConfigDir(), path.basename(TRANSCRIPT_INDEX_DIR));
  }
  binary = findIndexBinary(candidates);
  if (binary) {
    console.log(`[transcript-search] using ${binary}, index at ${indexDir}`);
  } else {
    console.log(
      `[transcript-search] codev-index binary not found (looked in: ${candidates.join(', ')}) — ` +
        'full-text search (text:) is disabled. Build it with `cargo build --release` in native/codev-index.',
    );
  }
};

const lowerPriority = (child: ChildProcess): void => {
  if (!child.pid) return;
  try {
    os.setPriority(child.pid, LOW_PRIORITY);
  } catch {
    // Not fatal: the update still runs, just at normal priority.
  }
};

/** Run one update unless one is running. Resolves when it ends. */
export const runTranscriptIndexUpdate = (
  accounts: { label: string; dir: string }[],
): Promise<void> => {
  if (!binary || updating || accounts.length === 0) return Promise.resolve();
  const started = Date.now();
  return new Promise((resolve) => {
    const child = execFile(
      binary as string,
      // The archive's account directories are read at each run: archiving
      // may have started since the last one.
      updateArgs(indexDir, accounts, undefined, readArchiveAccounts(archiveRoot())),
      { timeout: UPDATE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        updating = null;
        let summary = '';
        try {
          const r = JSON.parse(stdout);
          summary = r.locked
            ? 'skipped: another update holds the lock'
            : `${r.files?.new ?? 0} new, ${r.files?.appended ?? 0} grown, ${r.files?.reindexed ?? 0} re-read, ` +
              `${r.files?.deleted ?? 0} removed, +${r.messagesAdded ?? 0} messages in ${r.tookMs} ms` +
              (r.files?.failed ? `, ${r.files.failed} failed` : '') +
              (r.files?.unscanned ? `, ${r.files.unscanned} not listable` : '');
        } catch {
          summary = (stderr || error?.message || 'no output').trim().split('\n').pop() ?? '';
        }
        lastUpdate = { at: started, ok: !error, summary };
        console.log(`[transcript-search] update ${error ? 'failed' : 'done'}: ${summary}`);
        resolve();
      },
    );
    updating = child;
    lowerPriority(child);
  });
};

/** Update at startup and every 10 minutes. `accounts` is read each time. */
export const startTranscriptIndexer = (
  accounts: () => { label: string; dir: string }[],
): void => {
  if (!binary || timer) return;
  accountsForUpdate = accounts;
  setTimeout(() => void runTranscriptIndexUpdate(accounts()), FIRST_UPDATE_DELAY_MS);
  timer = setInterval(() => void runTranscriptIndexUpdate(accounts()), UPDATE_EVERY_MS);
};

export const stopTranscriptIndexer = (): void => {
  if (timer) clearInterval(timer);
  timer = null;
  updating?.kill();
  if (searching) {
    searching.superseded = true;
    searching.child.kill();
  }
};

export type FullTextOutcome =
  | { ok: true; result: FullTextResult }
  | { ok: false; reason: 'unavailable' | 'cancelled' | 'error'; message: string };

/**
 * Why a search CodeV did not stop itself (`superseded`) was cut off, or null
 * when the binary ended on its own (its stderr says why). Pure.
 */
const searchCutOff = (
  error: Error & { code?: unknown; signal?: string | null; killed?: boolean },
  limits: typeof SEARCH_LIMITS,
): string | null => {
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return 'the results were too large to read — use a more specific search';
  }
  // execFile kills the process itself only for its timeout (and the buffer).
  if (error.killed) {
    return `it took longer than ${limits.timeoutMs / 1000} s and was stopped — try again, or use a more specific search`;
  }
  return error.signal ? `the codev-index process ended unexpectedly (${error.signal})` : null;
};

/**
 * Search the index. A newer call kills an older one still running; the older
 * one then resolves `cancelled`, and the renderer drops it anyway (it keeps
 * a sequence number), so a fast typist never waits on a stale process. Only
 * that, and a search stopped because the app quits, is `cancelled`: a timeout,
 * a crash or too much output is an `error`, which the renderer shows.
 */
export const searchTranscriptIndex = (
  query: string,
  limit: number,
  links: string[] = [],
  limits = SEARCH_LIMITS,
): Promise<FullTextOutcome> => {
  if (!binary) {
    return Promise.resolve({
      ok: false,
      reason: 'unavailable',
      message: 'the codev-index binary is not installed',
    });
  }
  if (searching) {
    searching.superseded = true;
    searching.child.kill();
    searching = null;
  }
  return new Promise((resolve) => {
    const child = execFile(
      binary as string,
      searchArgs(indexDir, query, limit, 3, links),
      { timeout: limits.timeoutMs, maxBuffer: limits.maxBuffer },
      (error, stdout, stderr) => {
        if (searching === run) searching = null;
        if (run.superseded) {
          resolve({ ok: false, reason: 'cancelled', message: 'superseded' });
          return;
        }
        const cutOff = error && searchCutOff(error, limits);
        if (cutOff) {
          console.log(`[transcript-search] search failed: ${cutOff}`);
          resolve({ ok: false, reason: 'error', message: cutOff });
          return;
        }
        if (error) {
          let message = (stderr || error.message).trim();
          try {
            message = JSON.parse(message.split('\n').pop() ?? '').error ?? message;
          } catch {
            // keep the raw text
          }
          const first = /no index yet/.test(message);
          if (first || /index was built by schema/.test(message)) {
            // Searched before the first background build (it starts 20 s
            // after launch), or before the first one after an update that
            // changed the index: start it now rather than leave the user waiting.
            if (accountsForUpdate) void runTranscriptIndexUpdate(accountsForUpdate());
            message = first
              ? 'the index is being built for the first time — try again in a few seconds'
              : 'the index is being built anew after an update — try again in a minute';
          }
          resolve({ ok: false, reason: 'error', message });
          return;
        }
        try {
          resolve({ ok: true, result: JSON.parse(stdout) as FullTextResult });
        } catch (e) {
          resolve({ ok: false, reason: 'error', message: `bad output: ${(e as Error).message}` });
        }
      },
    );
    const run = { child, superseded: false };
    searching = run;
  });
};

export const transcriptIndexStatus = () => ({
  available: binary !== null,
  binary,
  indexDir,
  updating: updating !== null,
  lastUpdate,
});
