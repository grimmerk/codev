/**
 * Main-process owner of the transcript archive (Settings → Sessions → "Keep a
 * compressed archive of transcripts", off by default): runs the archiver in
 * the background while the setting is on.
 *
 * - First run a minute after launch (or right after the setting is turned
 *   on), then every 6 hours. Never two at once: an in-process flag, and the
 *   archive's own lock file keeps a concurrent `codev session archive` out.
 * - Background by construction: one file at a time, compression and hashing
 *   on libuv's thread pool (zlib/crypto streams), a pause between files, so
 *   the main thread only schedules. Turning the setting off or quitting
 *   stops the run between files.
 * - Lookups and restores do NOT depend on the setting: an archive written
 *   while it was on stays usable after it is turned off.
 *
 * The archiver itself lives in cli/transcript-archive.ts, shared with the CLI.
 * Design and measurements: docs/claude-session-integration-design.md
 * (§ Transcript archive).
 */
import {
  ArchiveAccount,
  ArchiveReport,
  archiveRoot,
  runArchive,
} from './cli/transcript-archive';

const RUN_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;
const PAUSE_BETWEEN_FILES_MS = 50;

let enabled = false;
let quitting = false;
let running: Promise<ArchiveReport | null> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let firstRun: ReturnType<typeof setTimeout> | null = null;
let lastRun: { at: number; report: ArchiveReport | null; error?: string } | null = null;
let progress: { done: number; total: number } | null = null;
let accountsFor: (() => ArchiveAccount[]) | null = null;
let onRunFinished: (() => void) | null = null;

export interface TranscriptArchiveStatus {
  enabled: boolean;
  root: string;
  running: boolean;
  progress: { done: number; total: number } | null;
  lastRun: {
    at: number;
    archived: number;
    failed: number;
    upToDate: number;
    tooRecent: number;
    totalArchiveBytes: number;
    error?: string;
  } | null;
}

export const transcriptArchiveStatus = (): TranscriptArchiveStatus => ({
  enabled,
  root: archiveRoot(),
  running: running !== null,
  progress,
  lastRun: lastRun
    ? {
        at: lastRun.at,
        archived: lastRun.report?.archived ?? 0,
        failed: lastRun.report?.failed.length ?? 0,
        upToDate: lastRun.report?.upToDate ?? 0,
        tooRecent: lastRun.report?.tooRecent ?? 0,
        totalArchiveBytes: lastRun.report?.totalArchiveBytes ?? 0,
        error: lastRun.error,
      }
    : null,
});

/** One run now, unless one is going or the setting is off. */
export const runTranscriptArchiveNow = (): Promise<ArchiveReport | null> => {
  if (running) return running;
  if (!enabled || quitting || !accountsFor) return Promise.resolve(null);
  const accounts = accountsFor();
  progress = { done: 0, total: 0 };
  running = runArchive({
    accounts,
    pauseMs: PAUSE_BETWEEN_FILES_MS,
    shouldStop: () => !enabled || quitting,
    onProgress: (done, total) => {
      progress = { done, total };
    },
  })
    .then((report) => {
      lastRun = { at: Date.now(), report };
      console.log(
        `[transcript-archive] ${report.busy ? 'another run holds the lock' : `archived ${report.archived}`}` +
          `, ${report.upToDate} up to date, ${report.tooRecent} too recent, ${report.failed.length} failed` +
          (report.tempsRemoved ? `, ${report.tempsRemoved} leftover temp files removed` : '') +
          `, ${(report.totalArchiveBytes / 1048576).toFixed(1)} MB in ${report.root} (${report.ms} ms)`,
      );
      for (const k of report.keptAside) {
        console.warn(`[transcript-archive] its transcript no longer holds all of the older copy, or it could not be checked; kept it as ${k}`);
      }
      for (const f of report.failed.slice(0, 5)) {
        console.warn(`[transcript-archive] ${f.source}: ${f.error}`);
      }
      return report;
    })
    .catch((e: Error) => {
      lastRun = { at: Date.now(), report: null, error: e.message };
      console.error('[transcript-archive] run failed:', e.message);
      return null;
    })
    .finally(() => {
      running = null;
      progress = null;
      onRunFinished?.();
    });
  return running;
};

const schedule = (firstDelayMs: number): void => {
  if (firstRun) clearTimeout(firstRun);
  firstRun = setTimeout(() => {
    firstRun = null;
    void runTranscriptArchiveNow();
  }, firstDelayMs);
  if (!timer) timer = setInterval(() => void runTranscriptArchiveNow(), RUN_EVERY_MS);
};

const unschedule = (): void => {
  if (firstRun) clearTimeout(firstRun);
  firstRun = null;
  if (timer) clearInterval(timer);
  timer = null;
};

/**
 * Called once at startup with the setting's value. `finished` runs after
 * every run (the Sessions tab's archived marks may have changed).
 */
export const startTranscriptArchiver = (opts: {
  enabled: boolean;
  accounts: () => ArchiveAccount[];
  finished?: () => void;
}): void => {
  accountsFor = opts.accounts;
  onRunFinished = opts.finished ?? null;
  enabled = opts.enabled;
  if (enabled) schedule(FIRST_RUN_DELAY_MS);
};

/** The setting changed. On: a run within seconds. Off: the current run stops after its file. */
export const setTranscriptArchiveEnabled = (on: boolean): void => {
  enabled = on;
  if (on) schedule(2000);
  else unschedule();
};

export const stopTranscriptArchiver = (): void => {
  quitting = true;
  unschedule();
};
