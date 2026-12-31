/**
 * The real dependencies of `deliverReply` (session-reply.ts): the live
 * process join, the hook statuses, terminal detection, osascript, the cmux
 * CLI and the resume launcher. Kept apart from session-reply.ts so that one
 * stays free of Electron and native modules and its tests import nothing
 * heavy. main.ts builds these once and installs them with `setReplyDeps`.
 */
import { execFile, spawn } from 'child_process';

import * as fs from 'fs';
import * as os from 'os';

import { getScannableAccounts } from './accounts';
import { HiddenViewer, sendViaHiddenResume } from './background-reply';
import { isBackgroundKind } from './background-session';
import { hiddenResumeLine, locateSessionTranscript, resumeSessionWithPrompt } from './claude-session-utility';
import { isLiveTranscript } from './cli/session-identity';
import { pidAlive } from './cli/scheduled-send';
import { readAllRegistrations } from './cli/session-self';
import { readTurnEvidence } from './cli/session-transcript';
import { patience } from './cli/patience';
import { collectLiveSessions } from './live-sessions';
import { ARRIVAL_MS, watchArrival, watchMessage } from './reply-arrival';
import { hasOwnTranscript, processSays } from './reply-facts';
import type { ReplyDeps } from './session-reply';
import { readAllStatuses } from './session-status-hooks';
import { resolveSwitchTerminal } from './terminal-detect';
import { buildTerminalSpawn } from './terminal-spawn';
import { drivenTerminal } from './terminals';
import { readTtyProcs } from './tty-foreground';

const CMUX_CLI = '/Applications/cmux.app/Contents/Resources/bin/cmux';

/** Run an AppleScript given on stdin (no temp file, no shell). */
const runOsascript = (script: string, timeoutMs = 15000): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn('osascript', ['-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('osascript timed out'));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(err.trim() || `osascript exited with ${code}`));
    });
    child.stdin.end(script);
  });

/**
 * Start `line` in a hidden pty CodeV owns (node-pty, as the Term tab), in a
 * login + interactive shell so PATH finds `claude` as a terminal tab would.
 * Its output is read and dropped: nobody sees this terminal.
 */
const spawnHiddenViewer = (line: string, cwd: string): HiddenViewer => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pty = require('node-pty');
  let accountShell: string | null = null;
  try {
    accountShell = os.userInfo().shell;
  } catch {
    // no shell in the user record: buildTerminalSpawn picks one
  }
  const plan = buildTerminalSpawn({ processEnv: process.env, accountShell });
  const child = pty.spawn(plan.file, [...plan.args, '-i', '-c', line], {
    name: 'xterm-256color',
    cols: 120,
    rows: 40,
    cwd,
    env: plan.env,
  });
  child.onData(() => undefined);
  const exited = new Promise<void>((resolve) => child.onExit(() => resolve()));
  return {
    // Closing the master hangs the terminal up: SIGHUP to everything on it.
    hangUp: () => (typeof child.destroy === 'function' ? child.destroy() : child.kill('SIGHUP')),
    // The pty's child leads its own process group: take the whole group,
    // so a `claude attach` under the shell does not outlive it.
    kill: () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    },
    exited,
  };
};

const runCmux = (args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(CMUX_CLI, args, { encoding: 'utf-8', timeout: 5000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout || '');
    });
  });

/** A busy Mac is slow to write a message down, but somebody waits for the answer. */
const arrivalLimit = (ms: number): number => Math.min(patience(ms), Math.max(ms, 60_000));
const clock = { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now: () => Date.now() };
const transcriptOf = (sessionId: string, cwd: string, accountLabel?: string) => (): string | null => {
  const loc = locateSessionTranscript(sessionId, cwd, accountLabel);
  return isLiveTranscript(loc) ? loc.path : null;
};

/** `SendDeps.arrived` for the app's scheduled messages. */
export const messageArrived = async (sessionId: string, messageId: string, sentAt: number) => {
  // Without its folder the transcript is found all the same, by looking in more places.
  const proc = (await collectLiveSessions().catch((): null => null))?.live.find((s) => s.sessionId === sessionId);
  return watchMessage(transcriptOf(sessionId, proc?.cwd ?? '', proc?.accountLabel), messageId, sentAt, arrivalLimit(ARRIVAL_MS), clock);
};

export const createReplyDeps = (opts: {
  /** CodeV's own Term tab, owned by main.ts. */
  codevPty: ReplyDeps['codevPty'];
  writeCodevPty: ReplyDeps['writeCodevPty'];
  /** Run a command line in the Term tab; false when a claude is already running there. */
  runInCodevPty: (command: string) => Promise<boolean>;
  /** The Sessions settings: terminal app and tab/window mode. */
  terminalSettings: () => Promise<{ app: string; mode: string }>;
  hooksEnabled: () => Promise<boolean>;
}): ReplyDeps => ({
  liveProcesses: async (sessionId) =>
    (await collectLiveSessions()).live.filter((s) => s.sessionId === sessionId),
  statusOf: async (sessionId) => {
    // With the hooks off, the files are whatever was left behind.
    if (!(await opts.hooksEnabled())) return undefined;
    return readAllStatuses().get(sessionId) ?? undefined;
  },
  registrationOf: (proc) => processSays(getScannableAccounts(), proc),
  turnEvidence: async (sessionId, proc) => {
    const loc = locateSessionTranscript(sessionId, proc.cwd ?? '', proc.accountLabel);
    return isLiveTranscript(loc) ? readTurnEvidence(loc.path) : null;
  },
  ttyProcs: (tty) => readTtyProcs(tty),
  terminalOf: async (pid) => (await resolveSwitchTerminal(pid)).terminal,
  codevPty: opts.codevPty,
  writeCodevPty: opts.writeCodevPty,
  osascript: (script) => runOsascript(script),
  drivenInput: async (terminal, pid) =>
    (await drivenTerminal(terminal)?.inputFor(pid)) ?? { message: 'CodeV cannot type into that terminal.' },
  cmux: runCmux,
  hasTranscript: async ({ sessionId, project, accountLabel }) =>
    locateSessionTranscript(sessionId, project ?? '', accountLabel) !== null,
  ownTranscript: async (req) => hasOwnTranscript(getScannableAccounts(), req),
  arrival: ({ sessionId, cwd, accountLabel, sent, limitMs }) =>
    watchArrival(transcriptOf(sessionId, cwd, accountLabel), sent, arrivalLimit(limitMs), clock),
  backgroundLine: ({ sessionId, proc, text }) =>
    hiddenResumeLine(sessionId, proc.cwd ?? '', proc.accountLabel, text),
  sendToBackground: async ({ sessionId, proc, text, line }) => {
    const cwd = proc.cwd ?? '';
    if (!line || !fs.existsSync(cwd)) {
      return { kind: 'spawn-failed', message: "the session's directory cannot be used" };
    }
    const loc = locateSessionTranscript(sessionId, cwd, proc.accountLabel);
    if (!isLiveTranscript(loc)) return { kind: 'spawn-failed', message: 'its transcript was not found' };
    const file = loc.path;
    return sendViaHiddenResume(
      {
        spawn: spawnHiddenViewer,
        // Opened, not just stat'ed: a file that can be stat'ed but not read
        // (mode 000) must fail before anything is spawned.
        transcriptSize: () => {
          try {
            const fd = fs.openSync(file, 'r');
            try {
              return fs.fstatSync(fd).size;
            } finally {
              fs.closeSync(fd);
            }
          } catch {
            return null;
          }
        },
        readRange: (start, len) => {
          try {
            const fd = fs.openSync(file, 'r');
            try {
              const buf = new Uint8Array(len);
              const n = fs.readSync(fd, buf, 0, len, start);
              return n === len ? Buffer.from(buf).toString('latin1') : null;
            } finally {
              fs.closeSync(fd);
            }
          } catch {
            return null;
          }
        },
        snapshot: (anchorBytes) => {
          try {
            const fd = fs.openSync(file, 'r');
            try {
              const st = fs.fstatSync(fd);
              const start = Math.max(0, st.size - anchorBytes);
              const buf = new Uint8Array(st.size - start);
              if (fs.readSync(fd, buf, 0, buf.length, start) !== buf.length) return null;
              return { size: st.size, anchor: Buffer.from(buf).toString('latin1'), id: `${st.dev}:${st.ino}` };
            } finally {
              fs.closeSync(fd);
            }
          } catch {
            return null;
          }
        },
        identity: () => {
          try {
            const st = fs.statSync(file);
            return `${st.dev}:${st.ino}`;
          } catch {
            return null;
          }
        },
        readFrom: (offset) => {
          try {
            const fd = fs.openSync(file, 'r');
            try {
              const size = fs.fstatSync(fd).size;
              const buf = new Uint8Array(Math.max(0, size - offset));
              fs.readSync(fd, buf, 0, buf.length, offset);
              // Whole lines only: a record still being written, or a UTF-8
              // character cut in two, waits for the next read.
              const last = buf.lastIndexOf(10);
              if (last < 0) return { text: '', end: offset };
              return { text: Buffer.from(buf.subarray(0, last + 1)).toString('utf-8'), end: offset + last + 1 };
            } finally {
              fs.closeSync(fd);
            }
          } catch {
            return { text: '', end: offset };
          }
        },
        isHeld: () =>
          readAllRegistrations(getScannableAccounts()).some(
            (r) => r.sessionId === sessionId && isBackgroundKind(r.kind) && (!proc.accountLabel || r.accountLabel === proc.accountLabel) && pidAlive(r.pid),
          ),
        ...clock,
      },
      { line, cwd, text },
    );
  },
  resume: async ({ sessionId, project, accountLabel, text }) => {
    const { app, mode } = await opts.terminalSettings();
    return resumeSessionWithPrompt(sessionId, project, accountLabel, text, app, mode, opts.runInCodevPty);
  },
  sleep: clock.sleep,
});
