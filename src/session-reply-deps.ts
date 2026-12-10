/**
 * The real dependencies of `deliverReply` (session-reply.ts): the live
 * process join, the hook statuses, terminal detection, osascript, the cmux
 * CLI and the resume launcher. Kept apart from session-reply.ts so that one
 * stays free of Electron and native modules and its tests import nothing
 * heavy. main.ts builds these once and installs them with `setReplyDeps`.
 */
import { execFile, spawn } from 'child_process';

import { locateSessionTranscript, resumeSessionWithPrompt } from './claude-session-utility';
import { isLiveTranscript } from './cli/session-identity';
import { readTurnEvidence } from './cli/session-transcript';
import { collectLiveSessions } from './live-sessions';
import type { ReplyDeps } from './session-reply';
import { readAllStatuses } from './session-status-hooks';
import { resolveSwitchTerminal } from './terminal-detect';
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

const runCmux = (args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(CMUX_CLI, args, { encoding: 'utf-8', timeout: 5000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout || '');
    });
  });

export const createReplyDeps = (opts: {
  /** CodeV's own Term tab, owned by main.ts. */
  codevPtyTty: () => string | null;
  writeCodevPty: (data: string) => boolean;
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
  turnEvidence: async (sessionId, proc) => {
    const loc = locateSessionTranscript(sessionId, proc.cwd ?? '', proc.accountLabel);
    return isLiveTranscript(loc) ? readTurnEvidence(loc.path) : null;
  },
  ttyProcs: (tty) => readTtyProcs(tty),
  terminalOf: async (pid) => (await resolveSwitchTerminal(pid)).terminal,
  codevPtyTty: opts.codevPtyTty,
  writeCodevPty: opts.writeCodevPty,
  osascript: (script) => runOsascript(script),
  cmux: runCmux,
  hasTranscript: async ({ sessionId, project, accountLabel }) =>
    locateSessionTranscript(sessionId, project ?? '', accountLabel) !== null,
  resume: async ({ sessionId, project, accountLabel, text }) => {
    const { app, mode } = await opts.terminalSettings();
    return resumeSessionWithPrompt(sessionId, project, accountLabel, text, app, mode, opts.runInCodevPty);
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});
