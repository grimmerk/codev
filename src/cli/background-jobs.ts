/**
 * Background sessions (`claude --bg`) as session rows, also after they ended.
 *
 * Claude Code writes no `history.jsonl` line for a background session, so
 * neither the Sessions tab nor `codev session` knew one once its process was
 * gone (Claude Code stops the process of a background session nobody looks
 * at). Two files still know it: `<config dir>/jobs/<short id>/state.json`,
 * which names the session, its folder and its first prompt, and the
 * transcript, which has everything else. `claude --resume <id>` opens such a
 * session like any other closed one.
 *
 * `state.json` is Claude Code's own file and not a documented interface; the
 * documented `claude agents --json` starts a program and leaves the finished
 * sessions out. So little is taken from it, every field is checked, and a
 * file that cannot be read means one row fewer, never an error.
 *
 * Read again and again by the app, so each file is parsed only when its size
 * or time changed. No process is started. Only fs: also compiled for the CLI.
 */
import * as fs from 'fs';
import * as path from 'path';

import {
  createTranscriptIndex,
  HistoryScan,
  HistorySession,
  IdentityAccount,
  isSessionId,
  locateTranscript,
  TranscriptIndex,
  transcriptSlug,
} from './session-identity';
import { scanLinesBackward, timestampOfLine } from './session-transcript';

/** What a job's `state.json` says that is used here. */
interface JobState {
  /** The session it was started as and the one a resume would open; the same but for a few. */
  sessionIds: string[];
  /** Folders it names, the likeliest first. */
  folders: string[];
  firstPrompt: string;
  createdAt: number;
  updatedAt: number;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const time = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** Null for what is not a background session's file. Pure. */
export const parseJobState = (content: string): JobState | null => {
  let d: any;
  try {
    d = JSON.parse(content);
  } catch {
    return null;
  }
  if (!d || typeof d !== 'object') return null;
  // Every file measured says `"template": "bg"`; another word is another kind of job.
  if (d.template !== undefined && d.template !== 'bg') return null;
  const sessionIds = [...new Set([d.sessionId, d.resumeSessionId].filter(isSessionId))];
  if (!sessionIds.length) return null;
  return {
    sessionIds,
    folders: [text(d.cwd), text(d.originCwd)].filter(Boolean),
    firstPrompt: text(d.intent),
    createdAt: time(d.createdAt),
    updatedAt: time(d.lastTerminalAt) || time(d.updatedAt),
  };
};

/** What the end of a transcript tells a row. */
interface TranscriptEnd {
  lastActivityMs: number;
  lastPrompt: string;
  /** A folder it worked in whose transcripts lie where this one does. */
  folder: string;
}

/** Enough for all three in every transcript measured (64 KB was). */
const END_BYTES = 256 * 1024;

export const readTranscriptEnd = (file: string): TranscriptEnd => {
  const slug = path.basename(path.dirname(file));
  const end: TranscriptEnd = { lastActivityMs: 0, lastPrompt: '', folder: '' };
  const folderOf = (line: string): void => {
    if (!line.includes('"cwd"')) return;
    try {
      const cwd = text(JSON.parse(line)?.cwd);
      if (cwd && transcriptSlug(cwd) === slug) end.folder = cwd;
    } catch {
      // a record being written
    }
  };
  try {
    scanLinesBackward(
      file,
      (line) => {
        if (!end.lastActivityMs) end.lastActivityMs = timestampOfLine(line);
        if (!end.lastPrompt && line.includes('"last-prompt"')) {
          try {
            const r = JSON.parse(line);
            if (r?.type === 'last-prompt') end.lastPrompt = text(r.lastPrompt);
          } catch {
            // as above
          }
        }
        if (!end.folder) folderOf(line);
        return !!(end.lastActivityMs && end.lastPrompt && end.folder);
      },
      undefined,
      END_BYTES,
    );
  } catch {
    // unreadable: the job's own file has to do
  }
  return end;
};

/** Parses a file once for as long as its size and time stay the same. */
const createFileCache = <T>(parse: (file: string) => T) => {
  const kept = new Map<string, { key: string; value: T }>();
  return {
    /** Undefined when there is no such file. */
    get(file: string): T | undefined {
      let key: string;
      try {
        const st = fs.statSync(file);
        key = `${st.mtimeMs}:${st.size}:${st.ino}`;
      } catch {
        kept.delete(file);
        return undefined;
      }
      const had = kept.get(file);
      if (had?.key === key) return had.value;
      const value = parse(file);
      kept.set(file, { key, value });
      return value;
    },
    clear: () => kept.clear(),
  };
};

const readState = (file: string): JobState | null => {
  try {
    return parseJobState(fs.readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
};

export const createBackgroundJobReader = () => {
  const states = createFileCache(readState);
  const ends = createFileCache(readTranscriptEnd);
  // Where a transcript is, per account and id; null: none was found for this
  // state of the job, so the folders are not searched again on every call.
  const places = new Map<string, { job: JobState; path: string | null }>();

  const transcriptOf = (
    account: IdentityAccount,
    job: JobState,
    id: string,
    index: () => TranscriptIndex,
  ): string | null => {
    const key = `${account.dir}\0${id}`;
    const had = places.get(key);
    if (had && (had.path ? fs.existsSync(had.path) : had.job === job)) return had.path;
    let found: string | null = null;
    for (const folder of job.folders) {
      found = locateTranscript([account.dir], folder, id)?.path ?? null;
      if (found) break;
    }
    // Moved to another folder since (a worktree): wherever a file with this id is.
    found ??= locateTranscript([account.dir], '', id, { scanAllSlugs: index() })?.path ?? null;
    places.set(key, { job, path: found });
    return found;
  };

  return {
    /**
     * Every background session of these accounts that has a transcript, but
     * for the ones `known` says are listed already (in the history, or running).
     */
    read(accounts: IdentityAccount[], known: (sessionId: string) => boolean): HistorySession[] {
      const out = new Map<string, HistorySession>();
      let index: TranscriptIndex | null = null;
      const sharedIndex = () => (index ??= createTranscriptIndex());
      for (const account of accounts) {
        const jobs = path.join(account.dir, 'jobs');
        let names: string[];
        try {
          names = fs.readdirSync(jobs);
        } catch {
          continue; // no background session was ever started here
        }
        for (const name of names) {
          const job = states.get(path.join(jobs, name, 'state.json'));
          if (!job) continue;
          for (const sessionId of job.sessionIds) {
            if (known(sessionId) || out.has(sessionId)) continue;
            const file = transcriptOf(account, job, sessionId, sharedIndex);
            const end = file ? ends.get(file) : undefined;
            if (!file || !end) continue;
            // `claude --resume` looks only among the transcripts of the
            // folder it is started in, so that folder is the row's.
            const slug = path.basename(path.dirname(file));
            const project =
              job.folders.find((f) => transcriptSlug(f) === slug) || end.folder || job.folders[0] || '';
            out.set(sessionId, {
              sessionId,
              project,
              firstDisplay: job.firstPrompt,
              lastDisplay: end.lastPrompt || job.firstPrompt,
              firstTimestamp: job.createdAt,
              // Neither file says when the last prompt came.
              lastTimestamp: 0,
              promptCount: 0,
              accountLabel: account.label,
              accountDir: account.dir,
              accountConfigDirEnv: account.configDirEnv,
              accountIsAnchor: account.isAnchor,
              background: { lastActivityMs: end.lastActivityMs || job.updatedAt || job.createdAt },
            });
          }
        }
      }
      return [...out.values()];
    },
    /** Forget everything: the next call reads every file again. */
    clear(): void {
      states.clear();
      ends.clear();
      places.clear();
    },
  };
};

/** Into a scan of the history: a session it has already stays as it is. */
export const addBackgroundSessions = (scan: HistoryScan, sessions: HistorySession[]): void => {
  for (const s of sessions) {
    if (scan.sessions.has(s.sessionId)) continue;
    scan.sessions.set(s.sessionId, s);
    const prompts = [...new Set([s.firstDisplay, s.lastDisplay].filter(Boolean))];
    if (!prompts.length) continue;
    scan.prompts.set(s.sessionId, prompts);
    // The last prompt's time is not known (0), as for a history line without one.
    scan.promptTimes.set(
      s.sessionId,
      prompts.map((p) => (p === s.firstDisplay ? s.firstTimestamp : 0)),
    );
  }
};
