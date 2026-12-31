#!/usr/bin/env node
/**
 * `codev session` — find, describe and resume Claude Code sessions from a
 * terminal, across every account CodeV knows (`claude -r` sees one).
 *
 * Run (dev):  yarn session <cmd> [args]
 * e.g.        yarn session list --path .
 *             yarn session show "billing fix" --pretty
 *
 * Output is JSON on stdout unless `--pretty` asks for the human-readable form
 * (`resume` excepted — see below): the main caller is another agent. Errors go to stderr (one JSON object, or
 * plain text with `--pretty`) with a non-zero status, so stdout is always
 * either a complete answer or empty.
 *
 * Read-only, with three documented exceptions: describing or resuming a
 * session of an account that shares the anchor's auto-memory writes that
 * project's `--settings` file under ~/.config/codev/memory-settings — the
 * same file CodeV writes when it resumes the session itself; `archive` writes
 * the transcript archive (never anything under a config dir); and `resume` of
 * a session whose transcript only the archive still has restores it to its
 * original path first (creating that one file, never replacing one).
 * `send` is not read-only at all: it writes a message to a running Claude
 * session's peer socket or a Codex thread (session-send.ts).
 *
 * `resume` is the one command with no JSON. It does not start anything: it prints the command on stdout and the
 * `codev()` shell function in accounts.sh evals it, so `claude` becomes a
 * child of the user's own shell — the same process tree as a hand-typed
 * resume, which is what CodeV's terminal detection reads. Everything else
 * `resume` has to say goes to stderr, so stdout is either the command or
 * empty.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { execFileSync } from 'child_process';
import * as crypto from 'crypto';

import * as manager from './account-manager';
import { getCodexAccounts, resolveCodexHome } from './codex-accounts';
import { CLAUDE_NOTES_VAR, claudeNotesFor } from './codex-claude-notes';
import { codexChoiceForLaunch, codexHomeForLaunch } from './codex-launch';
import { createUsageKeeper, FOOTER_VAR } from './codex-footer';
import { homeHasCodevMcp } from './codex-mcp-config';
import { connectCodexRpc, resolveControlSocket } from './codex-rpc';
import { isCodexCommand, runCodexSessionCli } from './codex-session-cli';
import { readRunningCodexThreads } from './codex-running';
import { readCodexMessages, readCodexSessions } from './codex-sessions';
import { CommandRun, McpDeps, serveLines } from './codev-mcp';
import { runSuggestMain } from './codev-suggest';
import { memorySettingsPath } from './memory-dir';
import { countSessionChangesSync } from './memsaga-changes';
import {
  isInteractiveRegistration,
  liveRegistrations,
  processListingFailure,
  ProcessInfo,
  readAllRegistrations,
  readAncestors,
  readProcesses,
  readRegistrations,
  Registration,
  resolveSelf,
} from './session-self';
import {
  ClaudeMatch,
  CodexHome,
  listHomeThreads,
  parseSendArgs,
  realSendDeps,
  runSendCli,
  runThreadsCli,
  SEND_USAGE,
  SendDeps,
} from './session-send';
import {
  defaultScheduleDir,
  DeliveryResult,
  pidAlive,
  runScheduledCli,
  ScheduledSend,
  writeJsonAtomic,
} from './scheduled-send';
import { usageDir } from './usage-reading';
import {
  describeLoopReason,
  isOldLoop,
  LoopState,
  loopState,
  PendingLoop,
  readPendingLoop,
  RESTART_NOTE,
  restartPrompt,
  scheduledResumes,
} from './pending-loop';
import { createBackgroundJobReader } from './background-jobs';
import { runLoadCli } from './session-load-cli';
import { runPauseCli } from './session-pause-cli';
import { newestStep, turnEndLine, workingLine } from './turn-lines';
import { readPulls } from './pr-github';
import { holdsFile, readMachine } from './resources';
import { readSessionFacts } from './session-facts';
import { NowCliDeps, RecentTranscript, runNowCli } from './session-now-cli';
import { readTranscriptPage } from './transcript-pages';
import { createTurnReader, turnState } from './session-turn';
import { readLastActivity, readLastMessages, readStartCwd, readStartEntrypoint } from './session-transcript';
import {
  cdAndResume,
  createTranscriptIndex,
  formatOneTurnCommand,
  formatResumeCommand,
  HistorySession,
  IdentityAccount,
  isFullSessionId,
  isLiveTranscript,
  isSessionId,
  locateTranscriptAnywhere,
  matchSessions,
  memoryArgFor,
  NO_TITLE,
  pickOne,
  readTitleFromBytes,
  readTranscriptTitles,
  resolveSessionIdentity,
  scanHistories,
  sessionFromRegistration,
  TranscriptIndex,
  SessionIdentity,
  SessionTitle,
} from './session-identity';
import {
  describeAge,
  describeHits,
  findIndexBinary,
  FullTextResult,
  indexAgeMs,
  indexBinaryCandidates,
  searchArgs,
  snippetPieces,
  STALE_AFTER_MS,
  statsArgs,
  TRANSCRIPT_INDEX_DIR,
  updateArgs,
} from './transcript-search';
import { runCommand } from './run-command';
import { runStartCli } from './session-start-cli';
import { startsDir } from './session-starts';
import { refresh, suggestDirs, SuggestSession } from './suggest';
import { readEarlierTexts, readTurnEnd, TurnEnd } from './turn-end';
import { readUsage } from './usage-reading';
import { AgentsResult, readBackgroundAgents, Reported, Waiting, waitingOf } from './waiting';
import {
  ARCHIVE_MIN_AGE_DAYS,
  ArchivedTranscript,
  ArchiveIndex,
  ArchiveReport,
  archiveRoot,
  createArchiveIndex,
  materializeForView,
  MEASURED_RATIO,
  readArchiveAccounts,
  readArchivedTranscript,
  restoreTranscript,
  runArchive,
} from './transcript-archive';

export const USAGE = `codev session — find, describe, read and resume Claude Code sessions (all accounts)

Usage:
  codev session list [--path <dir>] [--account <label>] [--live | --not-live]
                     [--all | --limit N]
                                     Sessions, newest first. Without --path or
                                     --live: the newest 30, unless --all or
                                     --limit N. With either: every one, unless
                                     --limit N.
                                     --path . = sessions whose project is this directory
                                     --live = only running sessions; --not-live = the rest
  codev session list --codex [--path <dir>] [--account <label>]
                     [--live | --not-live] [--every-kind] [--all | --limit N]
                                     Codex threads instead, of every Codex account,
                                     newest first — see "Codex threads" below
  codev session show <title | id>    Title, full id, account, project path, transcript
                                     path and resume command of EVERY matching session
  codev session view <title | id> [--last N]
                                     The last N things the user and the assistant said
                                     (default 10; text only — no tool calls, tool
                                     results or thinking). One session only.
  codev session search <words> [--limit N]
                                     Sessions whose transcripts SAID these words — user
                                     and assistant text, every account — best match
                                     first, with snippets. Every word must occur;
                                     "quoted words" must be adjacent. Works for
                                     English and Chinese / Japanese. Refreshes the
                                     index first when it is over 5 minutes old.
  codev session search --link <link | fragment> [<words>]
                                     Sessions with that link ANYWHERE in the transcript
                                     — tool calls and results too. A pasted Slack or
                                     GitHub link, or owner/repo#N, matches exactly (a
                                     Slack thread read only through a tool call, with
                                     no URL, included); anything else is a substring
                                     (--link slack, --link C0123ABCD).
  codev session self                 The session this command is being run from
  codev session start --name <name> (--brief <file> | --prompt <text>)
                     [--worktree <topic>] [--account <label>] [--dry-run] …
                                     Start a background session that can work at once:
                                     its own git worktree off the fresh default branch,
                                     node_modules cloned in seconds, under the right
                                     account. codev session start --help for all of it
  codev session finish <name | id | worktree folder> [--dry-run]
  codev session finish --list        What is left of a session's work, and its worktree
                                     removed when nothing would be lost; --list: every
                                     worktree of this repository
  codev session loops [<title | id>] [--pending]
                                     Sessions whose last /loop wake-up never continued,
                                     newest first; --pending = only the ones nothing
                                     will continue — see "Loops" below
  codev session waiting [--ended <days>] [--pretty [--all] [--context]]
                                     Sessions that wait for you: a prompt, a question in
                                     plain text, a usage limit, an error — see "Waiting"
                                     below
  codev session load [--pretty]      What each running session costs this Mac: CPU and
                                     memory of everything it started — see "Load" below
  codev session now [--since <time>] [--only <parts>] [--no-network] [--pretty]
                                     One look at everything: who waits for you, what
                                     stopped, works or finished since your last break
                                     and what it did, your pull requests, usage limits,
                                     this machine. codev session now --help for more
  codev session pause <title | id> [--dry-run]
                                     Stop the heavy programs a session started, until
                                     codev session unpause <title | id> (or --all) lets
                                     them go on — see "Pausing" below
  codev session resume <title | id>  Resume it in this terminal, under its own account
                                     (a transcript only CodeV's archive still has is
                                     put back first)
  codev session archive [--dry-run]  Copy every transcript idle for 7+ days into CodeV's
                                     transcript archive (zstd, ~1/4.5 the size), so it
                                     survives Claude Code's cleanup. --dry-run: counts
                                     and projected size only. Archive root:
                                     ~/.config/codev/transcript-archive, or
                                     $CODEV_ARCHIVE_DIR
  codev session send <target> <text…> [--steer] [--no-reply]
                                     Send a plain-text message to a RUNNING Claude
                                     session (title, id or uds: address) or Codex
                                     thread (codex:<label>/<thread>, codex:<folder>) —
                                     see "Sending" below
  codev session send --at <time> <target> <text…>
                                     Store the message; the running CodeV app sends
                                     it at <time> (HH:MM, +30m, ISO), or once the
                                     session runs again, up to 24 h later — see
                                     "Sending"
  codev session scheduled [--all] [--cancel <id> | --now <id>]
                                     Pending scheduled sends; cancel one or send it now
  codev session threads [--codex <label>] [--all]
                                     Running Codex threads of every Codex account,
                                     with the address send takes (--all: also
                                     Codex's short-lived helper threads)
  codev session mcp                  A stdio MCP server with send, sessions, threads
                                     and whoami, for Codex: started by Codex once
                                     codev account codex mcp install <label> adds it
                                     to that Codex home's config.toml
  codev session suggest [--setting | --query <text>]
                                     Files and sessions for an @ in the Claude Code
                                     prompt; --setting prints the setting that turns
                                     it on. codev session suggest --help for more
  codev session help                 Show this help

Output: list, show, view, search, loops, waiting and self print JSON on stdout; add --pretty for the
human-readable form. Errors go to stderr with a non-zero status. resume is the
exception: it prints no JSON, only the shell command that the codev() shell
function then runs — so it takes no --pretty.

<title | id>:
  a full session id, the first four or more hex characters of one (hyphens
  allowed), or a session
  title — its /rename name, or the title Claude Code generated when it was
  never renamed. Titles are matched whole, ignoring case; part of a title works
  when nothing matches outright. Titles are not unique — /branch copies share
  theirs — so show lists every match, while view and resume refuse to pick one.
  titleKind in the output says what a title is: custom (a /rename name), ai
  (generated), unknown (captured earlier — it could be either), none (no title).

Which sessions: list, show, view and resume know the sessions in each account's
history.jsonl, plus every session running now — those come from the process's
own registration (<config dir>/sessions/<pid>.json), so a running session that
has never been given a prompt (a fresh /branch copy) is there too — plus every
background session (claude --bg) whose transcript is still there, also after it
ended. One that is none of these — never prompted, or started from VS Code or
Claude Desktop, and no longer running — is not. self reads the running process's own registration.

Fields (list, show and self; view has none of them): live (with pid and
status busy/idle) = the session's process is running now. lastActive = its last prompt (history.jsonl); lastActivity = the
later of that and the last timestamped record in its transcript, so it moves
while the session works on one prompt. null when unknown. In --pretty lists,
✗ means the transcript is gone and the session cannot be resumed — it says
nothing about running.

Reaching a session from another one (list, show and self):
  goesOnIn = only for a session that ← moved to the background: the short id of
  the background session it goes on as (its sendTo is null, send there).
  sendTo = for a running session, the address another Claude Code session
  passes to SendMessage: uds:<its messaging socket>. Always this form, never
  the title — a title reaches only the sender's own account, and the socket
  works from either. null when not running or when it has no socket.
  oneTurnCommand (show only) = for a session that is NOT running, the line that
  runs ONE more turn in it and exits: append the prompt as one shell-quoted
  argument. It cd's to the project and uses the session's own account.

Loops (loops): read from each transcript, archived ones left out. command is the
  /loop line the loop runs, restartPrompt what to submit to start it again (the
  command, and that the old wake-up is gone: without that a model may answer
  "already scheduled" and start nothing), reason why it stopped (died-before-wake: the
  session ended first; wake-failed:<error>: the wake-up hit an API error), dueAt
  when the missed wake-up was due, old = due over 7 days ago. state:
  pending           it stopped and nothing will continue it
  waiting           the running session armed it: the loop is alive
  resume-scheduled  a scheduled message with the key resume:<session id> will
                    continue the session (see scheduled); while the session
                    is closed, the message waits until somebody opens it
  A loop somebody ended, a refused wake-up and a CronCreate loop (Claude Code
  restores those) are not listed. This only reports: nothing is started.

Codex threads (list --codex, and show, view, resume of a codex: target):
  codex:<title | id>            a thread of any Codex account
  codex:<label>/<title | id>    of that Codex account
  codex:<folder>                the threads in that folder
  Shown are the threads of a Codex window or app. Runs of codex exec and of
  the Codex plugin for Claude Code, threads that another thread started and
  archived ones are left out: --every-kind lists them. resume runs codex resume under the thread's own
  account (its CODEX_HOME); a thread that is open somewhere is refused, not
  opened twice. live is null when that could not be found out. view shows what
  you wrote and Codex's answer to it, without the steps in between; when no
  Codex daemon runs for that account it starts a Codex server for a moment.
  The plain list and search are about Claude Code sessions only; a Claude
  session whose own title starts with codex: is reached with -- before it.

Waiting (waiting): the running sessions of every account, and the background
  sessions Claude Code reports as blocked (their process may be gone: a reply
  starts it again). --ended <days> adds the sessions that ended with a question
  and did something in the last <days> days. One that is working, or that got a
  prompt since, is not listed. Read-only; no model call, and
  no network of its own.
  --pretty shows two lines per item, newest first, unsure ones last, and folds
  what is older than 2 days into one line: --all lists those too, --context adds
  the text around each question. The JSON always has everything, longest wait
  first, and counts per kind.
  Each item has kind, session, text (what is asked, one line), context (the
  text around it), since, waitedSeconds, and detail (what only that kind has).
  kind:
  prompt       a permission prompt or a question tool is open (detail.waitingFor,
               detail.tool, detail.questions)
  question     its last message asks in plain text (a text rule: of 100 it
               lists about 6 do not ask, and it misses about 1 question in 6).
               detail.laterTurns: it asked that many turns ago, and only turns
               nobody started (a finished task, a wake-up) came after it;
               detail.recap: its recap says so, not its last reply
  usage-limit  its last turn ended at a usage limit
  error        its last turn ended in another API error
  cut-off      its last turn did not end: the process did, in a crash or a restart
               of the Mac, and the session was opened again. What it had asked
               with the question tool is a question, with detail.cutOff
  unsure       Claude Code reports it as blocked, its text does not say why
  Ignore a kind you do not know: more may be added. A question can be out of
  date (about a pull request merged since): look at since.

Load (load): takes about two seconds: CPU is what the processes used between
  two looks, 100 = one core. Per session its claude process (own) and all that
  runs below it, by program, heaviest first; memoryMb adds up resident memory,
  so pages that processes share count more than once. A process whose parent has
  ended counts for a session only if its environment names it. leftBehind =
  processes, with their pids, that a session started which does not run now;
  rest = everything else on this Mac; within names a service that several use
  (tmux, Codex's background service), where a session can have started it. What
  began and ended between the two looks is not seen, so read the figures as "at
  least". Nothing is stopped or changed.

Pausing (pause, unpause): for a Mac that runs out of memory. pause stops
  (SIGSTOP) what the session started and weighs something: each part of its tree
  with 300 MB together, or a whole core. Its claude process, any other session
  below it and small helpers such as MCP servers go on; nothing is stopped that
  is not proven to be the session's. A paused program keeps its memory, but macOS
  can move it out to the disk, and it asks for no more. Claude Code's time limit
  for a command goes on meanwhile: after it Claude is told that the command did
  not finish in time, and may start it again. What is paused is written down
  first (paused-programs.json, beside CodeV's other files), so the app shows it
  too, also after a restart. --dry-run only says what would be done:
  unpause --all --dry-run lists what is paused. memoryIs in the output:
  footprint = with what macOS moved out, resident = without it, so at least.

memoryChanges (show only, when memsaga is set up): how many commits memsaga
  made for the session in its data repository (memory files, CLAUDE.md,
  skills). null when its history could not be read; absent without memsaga.

Options: a value that starts with a dash is written --option=<value>.

Sending (send, threads):
${SEND_USAGE}

Exit status: 0 found · 1 nothing matched or not available · 2 ambiguous or bad usage`;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface CliDeps extends CliIo {
  accounts: () => IdentityAccount[];
  anchorDir: () => string;
  cwd: () => string;
  /** `self`: this process's ancestors, nearest first, and its environment. */
  ancestors?: () => ReturnType<typeof readAncestors>;
  env?: () => { CLAUDE_CODE_SESSION_ID?: string };
  /** The given pids as `ps` sees them now; a pid not running is absent. */
  processes?: (pids: number[]) => Map<number, ProcessInfo>;
  /** `search`: the full-text index. Absent, or no binary: not available. */
  fullText?: FullTextDeps;
  /** CodeV's transcript archive. Absent: ~/.config/codev/transcript-archive or $CODEV_ARCHIVE_DIR. */
  archiveRoot?: () => string;
  /**
   * `show`: how many memsaga commits each session has (memsaga-changes.ts),
   * one git call for all of them. Undefined (or this dep absent): memsaga's
   * data repository is not there, and the field is left out. Null: git failed.
   */
  memoryChanges?: (sessionIds: string[]) => Record<string, number> | null | undefined;
  /**
   * The CODEX_HOME a resume of this account's session in this project runs
   * with (codex-launch.ts). Absent, or undefined: CODEX_HOME is left alone.
   */
  codexHome?: (accountLabel: string | undefined, project: string) => string | undefined;
  /** `waiting`: the background sessions Claude Code reports, asked beforehand (an async call). */
  agents?: () => AgentsResult;
  /** `loops`: where scheduled sends are stored. Absent: the store of this environment. */
  scheduleDir?: () => string;
  now?: () => number;
}

export interface FullTextDeps {
  binary: () => string | null;
  indexDir: () => string;
  /** Run the codev-index binary; never throws. */
  run: (args: string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string };
  now?: () => number;
}

/** A history session with what the transcript adds. */
interface CliSession extends HistorySession {
  title: string;
  titleKind: SessionTitle['kind'];
  /** Under the project's own slug, or — failing that — wherever the id's file is. */
  transcriptPath: string | null;
  /** When the transcript is gone but CodeV's archive has a copy (null otherwise). */
  archived: ArchivedTranscript | null;
  /** The registration of the process running this session now; null when none is. */
  live: Registration | null;
  /** Epoch ms of the transcript's last timestamped record; 0 until read, or unknown. */
  lastActivityMs: number;
}

const tildify = (p: string): string => {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep)
    ? `~${p.slice(home.length)}`
    : p;
};

const realPathOrSelf = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

const localTime = (ms: number): string => {
  if (!ms) return '—';
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/**
 * `waiting --pretty` folds what has waited longer than this into one line. Of
 * 1,560 questions the author answered in the month before 2026-12-23, 98.5%
 * got their answer within two days.
 */
const OLD_WAIT_MS = 2 * 86_400_000;

/** Text from a transcript, safe to print: no escape sequence or other control character. */
const printable = (s: string): string => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/** One line, at most `max` characters — counted and cut by code point, so an emoji is never halved. */
const clip = (s: string, max: number): string => {
  const points = Array.from(s.replace(/\s+/g, ' ').trim());
  return points.length <= max
    ? points.join('')
    : `${points.slice(0, max - 1).join('')}…`;
};

/**
 * The accounts of a machine with no CodeV registry — a user of the standalone
 * CLI who never ran the app, or one with a single account: `~/.claude`, plus
 * the account `CLAUDE_CONFIG_DIR` names when it is set to another directory
 * (the shell is inside that account). Writes nothing, but reads the file
 * system: both paths are resolved with realpath, so a `CLAUDE_CONFIG_DIR`
 * that links to `~/.claude` is not listed twice. The caller drops missing
 * dirs.
 */
export const fallbackAccounts = (
  home: string,
  configDirEnv: string | undefined,
): IdentityAccount[] => {
  const anchor = path.join(home, '.claude');
  const list: IdentityAccount[] = [
    { label: 'default', dir: anchor, configDirEnv: null, isAnchor: true },
  ];
  // Trimmed only to tell a blank value; the path itself is used as given
  // (`/tmp/claude-work ` is a different directory from `/tmp/claude-work`).
  const raw = configDirEnv?.trim() ? configDirEnv : undefined;
  if (raw) {
    const dir = path.resolve(
      raw === '~' || raw.startsWith('~/') ? path.join(home, raw.slice(1)) : raw,
    );
    // A symlink to ~/.claude is ~/.claude: listed twice, every session would be too.
    if (realPathOrSelf(dir) !== realPathOrSelf(anchor)) {
      // ~/.claude-work → work, the name `codev account add` would give it.
      // No `=`: the label goes into the index's `--root <label>=<dir>`,
      // which splits at the first one.
      const base = path.basename(dir).replace(/^\.claude-/, '').replace(/=/g, '-');
      list.push({
        label: base && base !== 'default' ? base : 'config-dir',
        dir,
        configDirEnv: dir,
        isAnchor: false,
      });
    }
  }
  return list;
};

/** Accounts from CodeV's registry, or `fallbackAccounts` when it has none. */
export const registryAccounts = (): IdentityAccount[] => {
  const reg = manager.readRegistry();
  const list: IdentityAccount[] = reg.accounts.map((a) => ({
    label: a.label,
    dir: path.resolve(manager.expandHome(a.dir)),
    configDirEnv: a.configDirEnv
      ? path.resolve(manager.expandHome(a.configDirEnv))
      : null,
    isAnchor: a.isAnchor,
    shareMemoryWithAnchor: a.shareMemoryWithAnchor === true,
  }));
  if (list.length === 0) {
    list.push(...fallbackAccounts(os.homedir(), process.env.CLAUDE_CONFIG_DIR));
  }
  return list.filter((a) => fs.existsSync(a.dir));
};

const registryAnchorDir = (): string =>
  registryAccounts().find((a) => a.isAnchor)?.dir ??
  path.join(os.homedir(), '.claude');

/** What each command accepts. `--pretty` and `--help` are added below. */
const COMMANDS: Record<
  string,
  { value: string[]; bool: string[]; positional: boolean; pretty: boolean }
> = {
  list: {
    value: ['--path', '--account', '--limit'],
    bool: ['--all', '--live', '--not-live'],
    positional: false,
    pretty: true,
  },
  show: { value: [], bool: [], positional: true, pretty: true },
  view: { value: ['--last'], bool: [], positional: true, pretty: true },
  self: { value: [], bool: [], positional: false, pretty: true },
  loops: { value: [], bool: ['--pending'], positional: true, pretty: true },
  waiting: { value: ['--ended'], bool: ['--all', '--context'], positional: false, pretty: true },
  search: { value: ['--limit', '--link'], bool: [], positional: true, pretty: true },
  // No --pretty: resume's stdout is a shell command, never JSON.
  resume: { value: [], bool: [], positional: true, pretty: false },
  // Run by runLoadCli (async, session-load-cli.ts); listed for help.
  load: { value: [], bool: [], positional: false, pretty: true },
  // Run by runStartCli (async, session-start-cli.ts), which parses them; listed for help.
  start: { value: [], bool: [], positional: true, pretty: true },
  finish: { value: [], bool: [], positional: true, pretty: true },
  // Run by runPauseCli (async, session-pause-cli.ts); listed for help.
  pause: { value: [], bool: ['--dry-run'], positional: true, pretty: true },
  unpause: { value: [], bool: ['--dry-run', '--all'], positional: true, pretty: true },
  // Run by runArchiveCli (async); listed here for parsing and help.
  archive: { value: [], bool: ['--dry-run'], positional: false, pretty: true },
  // Run by runSendCli / runThreadsCli (async, session-send.ts); listed for help.
  send: { value: [], bool: [], positional: true, pretty: true },
  threads: { value: [], bool: [], positional: false, pretty: true },
  // Run by runMcpMain (a stdio server, codev-mcp.ts); listed for help.
  mcp: { value: [], bool: [], positional: false, pretty: false },
  scheduled: { value: [], bool: [], positional: false, pretty: true },
  // Run by runNowCli (session-now-cli.ts, which has its own help).
  now: { value: [], bool: [], positional: false, pretty: true },
  // Run by runSuggestMain (codev-suggest.ts, which has its own help).
  suggest: { value: [], bool: [], positional: false, pretty: false },
};
COMMANDS.ls = COMMANDS.list;

/**
 * Split argv into flags (with their values) and positionals. An option the
 * command does not have is an error, not something to skip: a mistyped
 * `--limt 5` would otherwise run as if it had not been given.
 */
export const parseArgs = (
  args: string[],
  valueFlags: string[],
  boolFlags: string[],
): { flags: Map<string, string | true>; positional: string[] } => {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (valueFlags.includes(name)) {
        // `--path --pretty` is a forgotten value, not a directory called
        // `--pretty`: the next token is only a value when it is not an option
        // itself. A value that does start with a dash is written `--opt=-x`.
        const next = args[i + 1];
        const value =
          eq > 0
            ? a.slice(eq + 1)
            : next !== undefined && !next.startsWith('-')
              ? args[++i]
              : undefined;
        // An empty value is a missing one too: `--path ""` would otherwise
        // resolve to the current directory and silently scope the list.
        if (value === undefined || value === '') {
          throw new Error(
            `${name} needs a value (one that starts with a dash is written ${name}=<value>)`,
          );
        }
        flags.set(name, value);
      } else if (boolFlags.includes(name)) {
        if (eq > 0) throw new Error(`${name} takes no value`);
        flags.set(name, true);
      } else {
        throw new Error(`unknown option ${name}`);
      }
    } else if (a === '-h') {
      flags.set('--help', true);
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
};

/** The 9-column label in front of a `--pretty` search snippet. Pure. */
export const snippetLabel = (sn: { field?: string; role: string }): string => {
  if (sn.field === 'link') {
    const where: Record<string, string> = {
      user: 'link·user',
      assistant: 'link·asst',
      tool_use: 'link·call',
      tool_result: 'link·tool',
      peer: 'link·peer',
      // A queued task notification, the only line indexed as `other`.
      other: 'link·task',
    };
    return (where[sn.role] ?? 'link     ').padEnd(9);
  }
  return sn.role === 'user' ? 'user     ' : 'assistant';
};

const accountDirsFor = (
  s: HistorySession,
  accounts: IdentityAccount[],
): string[] => [s.accountDir, ...accounts.map((a) => a.dir)];

/**
 * A full-text hit for a session history does not have (VS Code, Claude
 * Desktop, a /branch copy never prompted): the same shape a registration-only
 * session gets, from what the index recorded — its transcript's cwd and account.
 */
const sessionFromHit = (
  hit: { sessionId: string; account: string; project: string },
  accounts: IdentityAccount[],
): HistorySession => {
  const account = accounts.find((a) => a.label === hit.account);
  return sessionFromRegistration(
    {
      sessionId: hit.sessionId,
      cwd: hit.project,
      accountLabel: hit.account,
      accountDir: account?.dir ?? '',
    },
    account,
  );
};

/** `locateTranscriptAnywhere`'s answer as a session's two transcript fields. */
const locatedFields = (
  loc: ReturnType<typeof locateTranscriptAnywhere>,
): Pick<CliSession, 'transcriptPath' | 'archived'> =>
  isLiveTranscript(loc)
    ? { transcriptPath: loc.path, archived: null }
    : { transcriptPath: null, archived: loc };

/** What a list is ordered by: the last prompt, or — for a session with none — when its registration last changed, or an ended background session last did anything. */
const sortTime = (s: CliSession): number =>
  s.lastTimestamp || s.live?.updatedAt || s.live?.startedAt || s.background?.lastActivityMs || 0;

/**
 * Every session in every account's history, plus every running one and every
 * ended background one history does not have, newest first, with its transcript located and whether it is
 * running — and no title yet: reading titles opens every transcript, so
 * `attachTitles` is called on as few as will do.
 */
const loadSessions = (
  accounts: IdentityAccount[],
  err: (line: string) => void,
  index: TranscriptIndex,
  archive: ArchiveIndex,
  running: Registration[],
): CliSession[] => {
  const scan = scanHistories(accounts, (label, e) =>
    err(`codev session: could not read the history of "${label}": ${(e as Error).message}`),
  );
  const liveById = new Map<string, Registration>();
  for (const reg of running) {
    if (!liveById.has(reg.sessionId)) liveById.set(reg.sessionId, reg);
  }
  const unprompted = [...liveById.values()]
    .filter((reg) => !scan.sessions.has(reg.sessionId))
    .map((reg) =>
      // Shared with the app's Sessions tab (#149), so both list it alike.
      sessionFromRegistration(
        reg,
        accounts.find((a) => a.label === reg.accountLabel),
      ),
    );
  // Shared with the app too: a `claude --bg` session is never in the history.
  const ended = createBackgroundJobReader().read(
    accounts,
    (id) => scan.sessions.has(id) || liveById.has(id),
  );
  return [...scan.sessions.values(), ...unprompted, ...ended]
    .map((s) => ({
      ...s,
      title: '',
      titleKind: 'none' as const,
      // The project's own slug first; failing that, wherever a file with
      // this id is — through the shared index, so the directories are read
      // once and not once per session without a transcript — and failing
      // that, CodeV's archive.
      ...locatedFields(
        locateTranscriptAnywhere(
          accountDirsFor(s, accounts),
          s.project,
          s.sessionId,
          index,
          archive,
        ),
      ),
      live: liveById.get(s.sessionId) ?? null,
      lastActivityMs: 0,
    }))
    .sort((a, b) => sortTime(b) - sortTime(a));
};

/**
 * When each session last did anything — read only for the sessions that will
 * be shown. The later of the transcript's last timestamped record and the
 * last prompt: a prompt can reach history.jsonl and never the transcript
 * (seen 2026-11-21: one 16 hours after the transcript's last record), and a
 * session whose transcript is gone still has its prompts.
 */
const attachActivity = (sessions: CliSession[]): void => {
  for (const s of sessions) {
    s.lastActivityMs = Math.max(
      s.transcriptPath ? readLastActivity(s.transcriptPath) : 0,
      s.lastTimestamp,
    );
  }
};

/**
 * Titles for these sessions. One whose transcript is gone but archived is
 * read from its copy — decompressed whole, so `withArchived` is false where
 * every session would be read (a title query over all of them).
 */
const attachTitles = (sessions: CliSession[], withArchived = true): void => {
  const wanted = sessions.filter((s) => s.transcriptPath);
  const titles = readTranscriptTitles(
    wanted.map((s) => s.transcriptPath as string),
  );
  for (const s of wanted) {
    const t = titles.get(s.transcriptPath as string) ?? NO_TITLE;
    s.title = t.title;
    s.titleKind = t.kind;
  }
  if (!withArchived) return;
  for (const s of sessions) {
    if (s.transcriptPath || !s.archived) continue;
    let t: SessionTitle = NO_TITLE;
    try {
      t = readTitleFromBytes(readArchivedTranscript(s.archived));
    } catch {
      // unreadable copy (or no zstd in this Node): no title
    }
    s.title = t.title;
    s.titleKind = t.kind;
  }
};

const identityOf = (
  s: CliSession,
  accounts: IdentityAccount[],
  anchorDir: string,
  index: TranscriptIndex,
  codexHome?: CliDeps['codexHome'],
): SessionIdentity =>
  resolveSessionIdentity({
    codexHome: codexHome?.(s.accountLabel, s.project),
    transcriptIndex: index,
    sessionId: s.sessionId,
    project: s.project,
    account: accounts.find((a) => a.label === s.accountLabel),
    accountLabel: s.accountLabel,
    accountDirs: accountDirsFor(s, accounts),
    // Normally already read for matching; `self` can name a session that
    // history does not have, and that one is read here. An archived one has
    // no file to read: its title came from the copy (`attachTitles`).
    title:
      !s.transcriptPath && s.archived
        ? { title: s.title, kind: s.titleKind }
        : (file) =>
            file === s.transcriptPath
              ? { title: s.title, kind: s.titleKind }
              : (readTranscriptTitles([file]).get(file) ?? NO_TITLE),
    anchorDir,
  });

const describeTitle = (id: SessionIdentity): string =>
  id.titleKind === 'none'
    ? '(none)'
    : id.titleKind === 'ai'
      ? `${id.title}   (auto-generated — not a /rename name)`
      : id.titleKind === 'unknown'
        ? `${id.title}   (captured earlier — may be auto-generated)`
        : id.title;

const printIdentity = (
  id: SessionIdentity,
  s: CliSession,
  out: (line: string) => void,
  oneTurnCommand: string | null = null,
  memoryChanges?: number | null,
): void => {
  out(`Title:          ${describeTitle(id)}`);
  out(`Session ID:     ${id.sessionId}`);
  out(`Account:        ${id.account}`);
  out(`Project:        ${id.projectPath || '(unknown)'}`);
  out(
    `Transcript:     ${
      id.transcriptPath
        ? id.transcriptPath +
          (id.transcriptOutsideProjectSlug
            ? "   (not under this project's own directory)"
            : '')
        : s.archived
          ? `(removed by Claude Code — archived at ${s.archived.archivePath}; resume restores it)`
          : '(not found — Claude Code has removed it, or it never had one)'
    }`,
  );
  out(`Resume:         ${id.resumeCommand || '(not available)'}`);
  out(`Reference:      ${id.reference}`);
  out(
    `Running:        ${
      s.live ? `yes — pid ${s.live.pid} · ${s.live.status || 'status unknown'}` : 'no'
    }`,
  );
  if (s.live) {
    out(`Message:        ${messagingFields(s.live).sendTo ?? '(no messaging socket)'}`);
  }
  if (oneTurnCommand) out(`One turn:       ${oneTurnCommand} '<prompt>'`);
  out(
    `Last prompt:    ${
      s.promptCount > 0
        ? `${localTime(s.lastTimestamp)} · ${s.promptCount} prompt${s.promptCount === 1 ? '' : 's'}`
        : '(none in history)'
    }`,
  );
  out(`Last activity:  ${localTime(s.lastActivityMs)}`);
  if (memoryChanges !== undefined) {
    out(
      `Memory changes: ${
        memoryChanges === null
          ? "(could not read memsaga's history)"
          : `${memoryChanges} memsaga commit${memoryChanges === 1 ? '' : 's'}`
      }`,
    );
  }
};

const listRow = (s: CliSession, accountPad: number, fullId: boolean): string => {
  const what = s.title
    ? s.title
    : s.firstDisplay
      ? `“${clip(s.firstDisplay, 50)}”`
      : '';
  return [
    fullId ? s.sessionId : s.sessionId.slice(0, 8),
    s.accountLabel.padEnd(accountPad),
    (s.live ? s.live.status || 'live' : '').padEnd(4),
    localTime(s.lastTimestamp).padEnd(16),
    localTime(s.lastActivityMs).padEnd(16),
    s.transcriptPath ? ' ' : s.archived ? 'a' : '✗',
    `${clip(tildify(s.project), 44).padEnd(44)}`,
    clip(what, 70),
  ].join('  ');
};

/**
 * `fullId` for a list of candidates to choose from: the first eight characters
 * are a convenience in a browse list, but two candidates can share them, and
 * then "name one by id" must show ids that differ.
 */
const printRows = (
  rows: CliSession[],
  line: (l: string) => void,
  fullId = false,
): void => {
  const pad = Math.max(7, ...rows.map((s) => s.accountLabel.length));
  line(
    [
      'ID'.padEnd(fullId ? 36 : 8),
      'ACCOUNT'.padEnd(pad),
      'LIVE',
      'LAST PROMPT     ',
      'LAST ACTIVITY   ',
      ' ',
      'PROJECT'.padEnd(44),
      'TITLE / “FIRST PROMPT”',
    ].join('  '),
  );
  for (const s of rows) line(listRow(s, pad, fullId));
};

/** Null for no time, and for a number no date can hold (`toISOString` would throw). */
const isoOrNull = (ms: number): string | null =>
  ms && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;

/**
 * How another session messages this running one: its registration's
 * messaging socket, and the `SendMessage` address for it. Always the
 * `uds:` form, never the title: a title reaches only a session of the
 * SENDER's account, and this command cannot know which account its caller
 * runs under (the shell may carry either CLAUDE_CONFIG_DIR). The socket
 * works from either account. Null when not running, when the registration
 * names no socket, when that path is not a socket now, or when the session
 * went on in the background: its old process takes a message and shows it
 * nowhere (`Registration.parkedJobId`).
 */
export const messagingFields = (
  reg: Registration | null,
): { messagingSocketPath: string | null; sendTo: string | null } => {
  const p = reg?.parkedJobId ? '' : reg?.messagingSocketPath;
  let isSocket = false;
  if (p && path.isAbsolute(p)) {
    try {
      isSocket = fs.statSync(p).isSocket();
    } catch {
      isSocket = false;
    }
  }
  return isSocket
    ? { messagingSocketPath: p as string, sendTo: `uds:${p}` }
    : { messagingSocketPath: null, sendTo: null };
};

/** Whether the session is running now, as every JSON answer says it. */
const liveFields = (s: CliSession) => ({
  live: s.live !== null,
  pid: s.live?.pid ?? null,
  status: s.live ? s.live.status || null : null,
  ...messagingFields(s.live),
  ...(s.live?.parkedJobId ? { goesOnIn: s.live.parkedJobId } : {}),
});

/**
 * `cd <project> && <account prefix> claude -p --output-format json --resume <id>`
 * — append one shell-quoted prompt to run ONE more turn in a session that is
 * not running; the process exits when the turn ends. Null for a running
 * session (message it instead: two processes writing one transcript is
 * untested), one whose transcript is gone, or one with no project path.
 * Like `resumeCommand`, building it may write the account's memory
 * `--settings` file.
 */
const oneTurnCommandOf = (
  s: CliSession,
  accounts: IdentityAccount[],
  anchorDir: string,
  // Running as a one-shot (`claude -p --resume`): not `live` in a list, but
  // a second writer all the same.
  runningHeadless: boolean,
  codexHome?: string,
): string | null => {
  if (s.live || runningHeadless || !s.transcriptPath || !s.project || !isSessionId(s.sessionId)) {
    return null;
  }
  const account = accounts.find((a) => a.label === s.accountLabel);
  return cdAndResume(
    s.project,
    formatOneTurnCommand(
      s.sessionId,
      account?.configDirEnv ?? null,
      memoryArgFor(account, anchorDir, s.project),
      codexHome,
    ),
  );
};

/**
 * `deps.codexHome`, asked at most once per account and project for one
 * command: it reads the registry and runs git, and `show` may list many
 * sessions of the same project.
 */
const memoCodexHome = (
  f: CliDeps['codexHome'],
): CliDeps['codexHome'] => {
  if (!f) return undefined;
  const seen = new Map<string, string | undefined>();
  return (label, project) => {
    const key = `${label ?? ''}\0${project}`;
    if (!seen.has(key)) seen.set(key, f(label, project));
    return seen.get(key);
  };
};

/** What `suggest` reads: the newest sessions that can still be read, with titles. */
export const sessionsForSuggest = (accounts: IdentityAccount[]): SuggestSession[] => {
  const index = createTranscriptIndex();
  const running = liveRegistrations(accounts, readProcesses).filter(isInteractiveRegistration);
  const sessions = loadSessions(accounts, () => undefined, index, createArchiveIndex(archiveRoot()), running)
    .filter((s) => s.transcriptPath)
    .slice(0, SUGGEST_SESSIONS);
  attachTitles(sessions, false);
  return sessions.map((s) => ({
    sessionId: s.sessionId,
    title: s.title,
    account: s.accountLabel,
    project: s.project,
    transcriptPath: s.transcriptPath as string,
    lastActive: sortTime(s),
    live: s.live ? { status: s.live.status || '', sendTo: messagingFields(s.live).sendTo } : null,
    firstPrompt: clip(printable(s.firstDisplay), 80),
    lastPrompt: clip(printable(s.lastDisplay), 500),
  }));
};
const SUGGEST_SESSIONS = 2000;

/** The compact row used by `list` and by an "ambiguous" error. */
const summaryOf = (s: CliSession) => ({
  sessionId: s.sessionId,
  title: s.title,
  titleKind: s.titleKind,
  account: s.accountLabel,
  projectPath: s.project,
  transcriptPath: s.transcriptPath,
  archivePath: s.archived?.archivePath ?? null,
  lastActive: isoOrNull(s.lastTimestamp),
  lastActivity: isoOrNull(s.lastActivityMs),
  ...liveFields(s),
  promptCount: s.promptCount,
  firstPrompt: s.firstDisplay,
});

/** Run one `codev session …` invocation; returns the exit status. */
export const runSessionCli = (argv: string[], deps: CliDeps): number => {
  const args = [...argv];
  // Installed form is `codev session <cmd>` (the shell function strips the
  // word); the dev form passes <cmd> directly. Accept both.
  if (args[0] === 'session') args.shift();
  const [cmd, ...rest] = args;
  const { out, err } = deps;
  // Own keys only: `COMMANDS['toString']` would otherwise find a function on
  // Object.prototype and pass for a command.
  const spec =
    cmd !== undefined && Object.prototype.hasOwnProperty.call(COMMANDS, cmd)
      ? COMMANDS[cmd]
      : undefined;
  // `resume` never speaks JSON: its stdout is a shell command.
  // Options end at `--`: `show -- --pretty` looks up a session titled
  // `--pretty` (send's resolver passes titles that way) and answers in JSON.
  const optionEnd = rest.indexOf('--');
  const pretty =
    (optionEnd < 0 ? rest : rest.slice(0, optionEnd)).includes('--pretty') || cmd === 'resume';
  // One index for the whole run: every lookup below shares it.
  const index = createTranscriptIndex();
  const archive = createArchiveIndex((deps.archiveRoot ?? archiveRoot)());
  // Which sessions are running, one-shots included: read once, on first need.
  let runningCache: Registration[] | null = null;
  /** What could not be read of them: "none runs" must not stand there alone. */
  const unread: string[] = [];
  const runningAll = (accounts: IdentityAccount[]): Registration[] =>
    (runningCache ??= liveRegistrations(accounts, deps.processes ?? readProcesses, {
      includeOneShots: true,
      unread: (m) => unread.push(m),
    }));
  /** The running sessions a list shows: one-shots left out. */
  const running = (accounts: IdentityAccount[]): Registration[] =>
    runningAll(accounts).filter(isInteractiveRegistration);
  const emit = (value: unknown, text: () => void): void => {
    if (pretty) text();
    else out(JSON.stringify(value));
  };
  /** Report a failure on stderr — never on stdout — and return `code`. */
  const fail = (
    code: number,
    message: string,
    more: { matches?: CliSession[]; usage?: boolean } = {},
  ): number => {
    const { matches, usage } = more;
    if (pretty) {
      err(message);
      if (matches?.length) printRows(matches, err, true);
      if (usage) err(`\n${USAGE}`);
    } else {
      err(
        JSON.stringify({
          error: message,
          ...(matches?.length ? { matches: matches.map(summaryOf) } : {}),
          ...(usage ? { usage: USAGE } : {}),
        }),
      );
    }
    return code;
  };
  const positiveInt = (name: string, fallback: number): number | null => {
    const raw = flags.get(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    return typeof raw === 'string' && Number.isInteger(n) && n >= 1 ? n : null;
  };
  /** A history that could not be read must not pass in silence. */
  const warn = (message: string): void =>
    err(pretty ? message : JSON.stringify({ warning: message }));
  /** Sessions the query could mean, titles attached; [] when none. */
  const find = (
    query: string,
    accounts: IdentityAccount[],
    sessions = loadSessions(accounts, warn, index, archive, running(accounts)),
  ): CliSession[] => {
    // A full id cannot be a title match, so only that one transcript is
    // read; anything else needs every title.
    const byId = isFullSessionId(query);
    attachTitles(
      byId
        ? sessions.filter(
            (s) => s.sessionId.toLowerCase() === query.toLowerCase(),
          )
        : sessions,
      // Archived copies are decompressed only for the sessions matched:
      // a title query does not search their titles (yet).
      byId,
    );
    const matches = matchSessions(query, sessions);
    if (!byId) attachTitles(matches.filter((s) => !s.transcriptPath && s.archived));
    attachActivity(matches);
    return matches;
  };

  if (cmd === 'help' || cmd === '--help' || cmd === '-h' || cmd === undefined) {
    out(USAGE);
    return 0;
  }
  if (!spec) {
    return fail(2, `Unknown command: ${cmd}`, { usage: true });
  }
  if (cmd === 'archive' && !rest.includes('--help') && !rest.includes('-h')) {
    return fail(2, 'archive runs asynchronously: call runArchiveCli');
  }
  if (cmd === 'start' || cmd === 'finish') {
    return fail(2, `${cmd} runs asynchronously: call runStartMain`);
  }
  if (cmd === 'suggest') {
    return fail(2, 'suggest reads stdin: call runSuggestMain');
  }
  if (cmd === 'mcp') {
    return fail(2, 'mcp is a stdio server: call runMcpMain');
  }
  if (cmd === 'load' && !rest.includes('--help') && !rest.includes('-h')) {
    return fail(2, 'load runs asynchronously: call runLoadCli');
  }
  if (cmd === 'now') {
    return fail(2, 'now runs asynchronously: call runNowMain');
  }
  if ((cmd === 'pause' || cmd === 'unpause') && !rest.includes('--help') && !rest.includes('-h')) {
    return fail(2, `${cmd} runs asynchronously: call runPauseCli`);
  }
  if (cmd === 'send' || cmd === 'threads' || cmd === 'scheduled') {
    // Help included: runSendCli / runThreadsCli print it (a `-h` inside a
    // message's text is text, which only send's own parser can tell).
    return fail(2, `${cmd} runs asynchronously: call runSendMain`);
  }
  let flags: Map<string, string | true>;
  let positional: string[];
  try {
    ({ flags, positional } = parseArgs(rest, spec.value, [
      ...spec.bool,
      '--help',
      ...(spec.pretty ? ['--pretty'] : []),
    ]));
  } catch (e) {
    return fail(2, `${cmd}: ${(e as Error).message}`, { usage: true });
  }
  if (flags.has('--help')) {
    // `resume` keeps stdout for the command alone — help included.
    (cmd === 'resume' ? err : out)(USAGE);
    return 0;
  }
  if (!spec.positional && positional.length > 0) {
    return fail(2, `${cmd}: unexpected argument "${positional[0]}"`, {
      usage: true,
    });
  }

  // Anything a command throws from here on — a transcript that cannot be
  // read, a broken registry — is a failure like any other: reported through
  // `fail`, so it is JSON unless --pretty (or resume), and never on stdout.
  try {
    switch (cmd) {
      case 'list':
      case 'ls': {
        const accounts = deps.accounts();
        const wantPath = flags.get('--path');
        const wantAccount = flags.get('--account');
        if (
          typeof wantAccount === 'string' &&
          !accounts.some((a) => a.label === wantAccount)
        ) {
          return fail(
            2,
            `list: no account "${wantAccount}" (have: ${accounts.map((a) => a.label).join(', ')})`,
          );
        }
        const onlyLive = flags.has('--live');
        const onlyNotLive = flags.has('--not-live');
        if (onlyLive && onlyNotLive) {
          return fail(2, 'list: --live and --not-live exclude each other');
        }
        const limit = flags.has('--all')
          ? Infinity
          : positiveInt(
              '--limit',
              typeof wantPath === 'string' || onlyLive ? Infinity : 30,
            );
        if (limit === null) {
          return fail(2, 'list: --limit needs a positive whole number');
        }
        const target =
          typeof wantPath === 'string'
            ? realPathOrSelf(path.resolve(deps.cwd(), wantPath))
            : null;
        const realCache = new Map<string, string>();
        const sameDir = (project: string): boolean => {
          if (!project) return false;
          let r = realCache.get(project);
          if (r === undefined) {
            r = realPathOrSelf(project);
            realCache.set(project, r);
          }
          return r === target;
        };
        const all = loadSessions(accounts, warn, index, archive, running(accounts)).filter(
          (s) =>
            (target === null || sameDir(s.project)) &&
            (typeof wantAccount !== 'string' || s.accountLabel === wantAccount) &&
            (!onlyLive || s.live !== null) &&
            (!onlyNotLive || s.live === null),
        );
        for (const m of unread) warn(`list: ${m}`);
        // Only the rows that will be printed pay for a title and an activity time.
        const rows = all.slice(0, limit);
        attachTitles(rows);
        attachActivity(rows);
        // An empty list is an answer, not an error: exit 0 with no sessions.
        emit({ total: all.length, sessions: rows.map(summaryOf) }, () => {
          if (rows.length === 0) {
            out(
              target !== null
                ? `No ${onlyLive ? 'running ' : ''}sessions with project path ${tildify(target)}`
                : onlyLive
                  ? 'No running sessions found'
                  : 'No sessions found',
            );
            return;
          }
          printRows(rows, out);
          const more = all.length - rows.length;
          out(
            `${rows.length} session${rows.length === 1 ? '' : 's'}` +
              (more > 0 ? ` shown, ${more} older not shown (--all)` : '') +
              ` · ${rows.filter((s) => s.live).length} running` +
              ' · details: codev session show <id>',
          );
          // Always, not only when a row has one: ✗ reads as "not running"
          // otherwise.
          out(
            'LIVE = running now (busy / idle) · LAST PROMPT = last user prompt · ' +
              'LAST ACTIVITY = last transcript record or prompt, whichever is later · ' +
              '✗ = transcript gone, cannot be resumed (not about running) · ' +
              "a = gone but in CodeV's transcript archive: view reads it, resume restores it",
          );
        });
        return 0;
      }

      case 'loops': {
        const accounts = deps.accounts();
        const query = positional.join(' ').trim();
        const every = loadSessions(accounts, warn, index, archive, running(accounts));
        // A session started with its prompt on the command line, every
        // `claude --bg` one included, is not in history: go by its transcript.
        const have = new Set(every.map((s) => s.sessionId));
        for (const a of accounts) {
          for (const id of index.sessionIds(a.dir)) {
            if (have.has(id)) continue;
            have.add(id);
            const loc = locateTranscriptAnywhere([a.dir], '', id, index, null);
            every.push({
              ...sessionFromRegistration(
                { sessionId: id, cwd: '', accountLabel: a.label, accountDir: a.dir },
                a,
              ),
              title: '',
              titleKind: 'none',
              ...locatedFields(loc),
              live: null,
              lastActivityMs: 0,
            });
          }
        }
        const sessions = query ? find(query, accounts, every) : every;
        if (query && sessions.length === 0) {
          return fail(1, `No session matches "${query}" (see: codev session list)`);
        }
        const now = (deps.now ?? Date.now)();
        const resumes = scheduledResumes(
          (deps.scheduleDir ?? defaultScheduleDir)(),
          new Date(now),
        );
        // One-shots included: a `claude -p --resume` run is running the session too.
        const allLive = runningAll(accounts);
        const found: { s: CliSession; loop: PendingLoop; state: LoopState }[] = [];
        for (const s of sessions) {
          const loop = s.transcriptPath ? readPendingLoop(s.transcriptPath) : null;
          if (!loop) continue;
          const live = allLive.filter((r) => r.sessionId === s.sessionId);
          const state = loopState(loop, s.sessionId, live, resumes);
          if (flags.has('--pending') && state !== 'pending') continue;
          s.live = s.live ?? live[0] ?? null;
          s.project = s.project || readStartCwd(s.transcriptPath as string);
          found.push({ s, loop, state });
        }
        found.sort((a, b) => b.loop.dueAt - a.loop.dueAt);
        attachTitles(found.map((f) => f.s));
        emit(
          {
            total: found.length,
            loops: found.map(({ s, loop, state }) => ({
              sessionId: s.sessionId,
              title: s.title,
              account: s.accountLabel,
              projectPath: s.project,
              live: s.live !== null,
              state,
              reason: loop.reason,
              command: loop.command,
              restartPrompt: restartPrompt(loop.command),
              armedAt: isoOrNull(loop.armedAt),
              dueAt: isoOrNull(loop.dueAt),
              old: isOldLoop(loop, now),
            })),
          },
          () => {
            if (found.length === 0) {
              out(flags.has('--pending') ? 'No pending loops' : 'No loops found');
              return;
            }
            for (const { s, loop, state } of found) {
              const ago = now - loop.dueAt;
              const due = ago >= 0 ? `due ${describeAge(ago)}` : `due ${localTime(loop.dueAt)}`;
              out(`${s.sessionId}  ${s.accountLabel}  ${clip(s.title || '(no title)', 60)}`);
              out(
                `  ${state} · ${due}${isOldLoop(loop, now) ? ' (old)' : ''}` +
                  (state === 'waiting' ? '' : ` · ${describeLoopReason(loop.reason)}`),
              );
              out(`  ${clip(loop.command.replace(/\s+/g, ' '), 120)}`);
            }
            if (found.some((f) => f.state === 'pending')) {
              out(`To restart one: resume the session and submit its command (a bare /loop goes alone) followed by: ${RESTART_NOTE}`);
            }
          },
        );
        return 0;
      }

      case 'waiting': {
        const days = flags.has('--ended') ? positiveInt('--ended', 0) : 0;
        if (days === null) {
          return fail(2, 'waiting: --ended needs a positive whole number of days');
        }
        const accounts = deps.accounts();
        const now = (deps.now ?? Date.now)();
        const { agents, failed } = deps.agents?.() ?? { agents: [], failed: [] };
        /** In the JSON too: a reader that shows the list must be able to say that it is not whole. */
        const warnings: string[] = [];
        const partly = (m: string): void => {
          warnings.push(m.replace(/^waiting: /, ''));
          warn(m);
        };
        for (const f of failed) {
          partly(
            `waiting: could not ask Claude Code for the background sessions of "${f.account}" (${f.error}); those with no running process are missing`,
          );
        }
        // One-shots included: a session that a `claude -p --resume` runs is working.
        const allLive = runningAll(accounts);
        if (processListingFailure()) {
          return fail(1, `waiting: could not list the running processes: ${processListingFailure()}`);
        }
        for (const m of unread) partly(`waiting: ${m}`);
        const found: { s: CliSession; w: Waiting; background: boolean; attachId: string | null }[] = [];
        /** By account: two accounts can each have a job with one session id. */
        const seen = new Set<string>();
        const handled = new Set<string>();
        const check = (
          sessionId: string,
          accountLabel: string,
          cwd: string,
          opts: { state?: string; attachId?: string; endedSince?: number } = {},
        ): void => {
          const account = accounts.find((a) => a.label === accountLabel);
          const key = `${accountLabel}\0${sessionId}`;
          if (seen.has(key) || !account || (opts.endedSince && handled.has(sessionId))) return;
          seen.add(key);
          handled.add(sessionId);
          const loc = locatedFields(
            locateTranscriptAnywhere(
              [account.dir, ...accounts.map((a) => a.dir)], cwd, sessionId, index, null,
            ),
          );
          const file = loc.transcriptPath;
          if (opts.endedSince) {
            try {
              if (!file || fs.statSync(file).mtimeMs < opts.endedSince) return;
            } catch {
              return; // deleted since it was listed
            }
          }
          const end = file ? readTurnEnd(file) : null;
          if (opts.endedSince && isScriptRun(file, end)) return;
          if (opts.endedSince && end && end.at < opts.endedSince) return;
          const mine = allLive.filter((r) => r.sessionId === sessionId && r.accountLabel === accountLabel);
          const reported: Reported = { statuses: mine, state: opts.state };
          const w = waitingOf(end, reported, () => (file ? readEarlierTexts(file) : []));
          if (!w || (opts.endedSince && w.kind !== 'question')) return;
          found.push({
            s: {
              ...sessionFromRegistration(
                { sessionId, cwd, accountLabel, accountDir: account.dir },
                account,
              ),
              project: cwd || (file ? readStartCwd(file) : ''),
              title: '',
              titleKind: 'none',
              ...loc,
              // The process with the prompt, when there is one: its address is the one to use.
              live:
                mine.find((r) => r.status === 'waiting') ?? mine.find(isInteractiveRegistration) ?? null,
              lastActivityMs: 0,
            },
            w,
            background: opts.attachId !== undefined || mine.some((r) => r.kind === 'bg'),
            attachId: opts.attachId || mine.find((r) => r.jobId)?.jobId || null,
          });
        };
        /** What one session's files hold must not cost the others their place in the list. */
        const tryCheck: typeof check = (sessionId, ...rest) => {
          try {
            check(sessionId, ...rest);
          } catch (e) {
            partly(`waiting: could not judge session ${sessionId}: ${(e as Error).message}`);
          }
        };
        // Background sessions first: only they have a state, also while they run.
        for (const a of agents) {
          tryCheck(a.sessionId, a.accountLabel, a.cwd, { state: a.state, attachId: a.id });
        }
        for (const r of allLive.filter(isInteractiveRegistration)) {
          tryCheck(r.sessionId, r.accountLabel, r.cwd);
        }
        if (days) {
          const endedSince = now - days * 86_400_000;
          for (const a of accounts) {
            for (const id of index.sessionIds(a.dir)) tryCheck(id, a.label, '', { endedSince });
          }
        }
        // Longest wait first; one whose time is unknown last.
        found.sort((a, b) => (a.w.since || Infinity) - (b.w.since || Infinity));
        attachTitles(found.map((f) => f.s));
        const counts: Record<string, number> = {};
        for (const { w } of found) counts[w.kind] = (counts[w.kind] ?? 0) + 1;
        emit(
          {
            total: found.length,
            counts,
            warnings,
            items: found.map(({ s, w, background, attachId }) => ({
              kind: w.kind,
              session: {
                sessionId: s.sessionId,
                title: s.title,
                titleKind: s.titleKind,
                account: s.accountLabel,
                projectPath: s.project,
                transcriptPath: s.transcriptPath,
                background,
                attachId,
                ...liveFields(s),
              },
              text: w.text,
              context: w.context,
              since: isoOrNull(w.since),
              waitedSeconds: w.since ? Math.max(0, Math.round((now - w.since) / 1000)) : null,
              detail: w.detail,
            })),
          },
          () => {
            if (found.length === 0) {
              out('No session is waiting for you');
              return;
            }
            // To read: newest first, the unsure ones after the clear ones. The JSON keeps the longest wait first.
            const isOld = (f: (typeof found)[number]) => now - f.w.since > OLD_WAIT_MS; // an unknown time (0) is old
            const shown = found
              .filter((f) => flags.has('--all') || !isOld(f))
              .sort(
                (a, b) =>
                  Number(a.w.kind === 'unsure') - Number(b.w.kind === 'unsure') || b.w.since - a.w.since,
              );
            for (const { s, w, background } of shown) {
              const row = [
                w.since ? describeAge(now - w.since) : 'time unknown',
                w.detail.recap ? `${w.kind}, says its recap` : w.kind,
                clip(s.title || '(no title)', 60),
                s.accountLabel,
                background ? 'bg' : s.live ? '' : 'ended',
                s.sessionId.slice(0, 8),
              ];
              out(printable(row.filter(Boolean).join(' · ')));
              out(`  ▸ ${printable(clip(w.text, 160))}`);
              if (flags.has('--context')) {
                for (const l of w.context.split('\n').filter((x) => x.trim())) out(`    ${printable(l)}`);
                out('');
              }
            }
            const older = found.length - shown.length;
            if (older > 0) out(`${older} older than 2 days or of unknown age, --all to list`);
            out(
              `${found.length} waiting: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')}` +
                ' · the text around each: --context · read one: codev session view <id> --pretty',
            );
          },
        );
        return 0;
      }

      case 'show':
      case 'view':
      case 'resume': {
        const query = positional.join(' ').trim();
        if (!query) {
          return fail(2, `${cmd}: give a session title or the start of a session id`);
        }
        const last = positiveInt('--last', 10);
        if (last === null) {
          return fail(2, 'view: --last needs a positive whole number');
        }
        const accounts = deps.accounts();
        const matches = find(query, accounts);
        if (matches.length === 0) {
          return fail(1, `No session matches "${query}" (see: codev session list)`);
        }

        if (cmd === 'show') {
          const codexHome = memoCodexHome(deps.codexHome);
          const ids = matches.map((s) => identityOf(s, accounts, deps.anchorDir(), index, codexHome));
          const oneTurn = matches.map((s) =>
            oneTurnCommandOf(
              s,
              accounts,
              deps.anchorDir(),
              runningAll(accounts).some((r) => r.sessionId === s.sessionId),
              codexHome?.(s.accountLabel, s.project),
            ),
          );
          const memory = deps.memoryChanges?.(matches.map((s) => s.sessionId));
          const memoryOf = (i: number): number | null | undefined =>
            memory === undefined ? undefined : memory === null ? null : (memory[matches[i].sessionId] ?? 0);
          emit(
            {
              sessions: ids.map((id, i) => ({
                ...id,
                archivePath: id.transcriptPath ? null : (matches[i].archived?.archivePath ?? null),
                lastActive: isoOrNull(matches[i].lastTimestamp),
                lastActivity: isoOrNull(matches[i].lastActivityMs),
                ...liveFields(matches[i]),
                oneTurnCommand: oneTurn[i],
                promptCount: matches[i].promptCount,
                ...(memory === undefined ? {} : { memoryChanges: memoryOf(i) }),
              })),
            },
            () => {
              if (matches.length > 1) {
                out(`${matches.length} sessions match "${query}":`);
                out('');
              }
              ids.forEach((id, i) => {
                if (i > 0) out('');
                printIdentity(id, matches[i], out, oneTurn[i], memoryOf(i));
              });
            },
          );
          return 0;
        }

        // `view` and `resume` act on ONE session: more than one is a refusal.
        const picked = pickOne(matches);
        if (picked.ok === false) {
          return fail(
            2,
            `${matches.length} sessions match "${query}" — not guessing. Name one by id:`,
            { matches },
          );
        }
        const s = picked.session;
        let id = identityOf(s, accounts, deps.anchorDir(), index, deps.codexHome);
        if (!id.transcriptPath && !s.archived) {
          return fail(
            1,
            `${s.sessionId}: its transcript is gone (Claude Code removes old ones).`,
          );
        }

        if (cmd === 'view') {
          // Gone but archived: read a decompressed copy; nothing is restored.
          const file =
            id.transcriptPath ??
            materializeForView(s.archived as ArchivedTranscript, (deps.archiveRoot ?? archiveRoot)());
          const messages = readLastMessages(file, last);
          const turn = s.live
            ? turnState([s.live], null, () => createTurnReader()(file))
            : null;
          const working = turn?.state === 'running' && {
            since: new Date(turn.startedAt).toISOString(),
            step: newestStep(readTranscriptPage(file, { maxItems: 40, maxBytes: 4 * 1024 * 1024 }).items),
            ...(turn.tools !== undefined ? { tools: turn.tools } : {}),
            ...(turn.call ? { call: { ...turn.call, since: new Date(turn.call.since).toISOString() } } : {}),
          };
          emit(
            {
              sessionId: id.sessionId,
              title: id.title,
              titleKind: id.titleKind,
              account: id.account,
              projectPath: id.projectPath,
              transcriptPath: id.transcriptPath,
              archivePath: id.transcriptPath ? null : (s.archived?.archivePath ?? null),
              working: working || null,
              messages,
            },
            () => {
              out(`${id.reference} · ${id.account} · ${tildify(id.projectPath)}`);
              if (!id.transcriptPath) {
                out("(read from CodeV's transcript archive — Claude Code deleted the original)");
              }
              out(
                `last ${messages.length} message${messages.length === 1 ? '' : 's'} (text only)`,
              );
              for (const m of messages) {
                out('');
                const at = m.timestamp ? localTime(Date.parse(m.timestamp)) : '';
                out(`── ${m.role}${at ? ` · ${at}` : ''} ──`);
                out(m.text);
                if (m.turnEnd) out(turnEndLine(m.turnEnd.durationMs, m.turnEnd.at));
              }
              if (turn?.state === 'running' && working) {
                out('');
                out(workingLine(turn, working.step, (deps.now ?? Date.now)()));
              }
            },
          );
          return 0;
        }

        if (!id.resumeCommand) {
          return fail(1, `Cannot resume: "${s.sessionId}" is not a usable session id.`);
        }
        if (!id.transcriptPath && s.archived) {
          // Put the archived transcript back where Claude Code expects it
          // (never over an existing file), then resolve again.
          const restored = restoreTranscript(s.archived);
          if (restored.ok === false && restored.reason === 'error') {
            return fail(1, `Cannot resume ${s.sessionId}: restoring its archived transcript failed: ${restored.message}`);
          }
          if (restored.ok === true) {
            err(`Restored the transcript from CodeV's archive to ${tildify(restored.path)}`);
          }
          id = identityOf(s, accounts, deps.anchorDir(), createTranscriptIndex(), deps.codexHome);
          if (!id.transcriptPath) {
            return fail(1, `Cannot resume ${s.sessionId}: its transcript is still missing after the restore.`);
          }
        }
        let isDir = false;
        try {
          isDir = fs.statSync(id.projectPath).isDirectory();
        } catch {
          isDir = false;
        }
        if (!isDir) {
          return fail(
            1,
            `Cannot resume ${s.sessionId}: its project path no longer exists (${id.projectPath || 'unknown'}).`,
          );
        }
        if (id.transcriptOutsideProjectSlug) {
          err(
            "Note: the transcript is not under this project's own directory; claude may not find it from there.",
          );
        }
        err(`Resuming ${id.reference} as ${id.account} in ${tildify(id.projectPath)}`);
        out(id.resumeCommand);
        return 0;
      }

      case 'search': {
        const query = positional.join(' ').trim();
        const linkFlag = flags.get('--link');
        const links = typeof linkFlag === 'string' && linkFlag.trim() ? [linkFlag.trim()] : [];
        if (!query && links.length === 0) {
          return fail(2, 'search: give the words to look for (or --link <link>)');
        }
        const asked = [query, ...links.map((l) => `link:${l}`)].filter(Boolean).join(' ');
        const limit = positiveInt('--limit', 20);
        if (limit === null) {
          return fail(2, 'search: --limit needs a positive whole number');
        }
        const ft = deps.fullText;
        const bin = ft?.binary() ?? null;
        if (!ft || !bin) {
          return fail(
            1,
            'search: full-text search is not available — the codev-index binary was not found ' +
              '(it ships inside CodeV.app; in a dev checkout run `cargo build --release` in native/codev-index)',
          );
        }
        const accounts = deps.accounts();
        const dir = ft.indexDir();
        const now = (ft.now ?? Date.now)();
        const json = (text: string): any => {
          try {
            return JSON.parse(text);
          } catch {
            return null;
          }
        };
        const reason = (stderr: string): string =>
          json(stderr.trim().split('\n').pop() ?? '')?.error ?? (stderr.trim() || 'no output');
        // Refresh first when the last update is old — bounded: the binary
        // stops at a file boundary after 20s and keeps what it did.
        const stats = json(ft.run(statsArgs(dir), 10_000).stdout);
        let note: string | null = null;
        let refreshed = false;
        if (indexAgeMs(stats?.indexCheckedAt, now) > STALE_AFTER_MS || stats?.indexComplete === false) {
          const archiveDirs = readArchiveAccounts((deps.archiveRoot ?? archiveRoot)());
          const up = ft.run(updateArgs(dir, accounts, 20, archiveDirs), 45_000);
          const u = up.status === 0 ? json(up.stdout) : null;
          if (!u) note = `the index could not be updated: ${reason(up.stderr)}`;
          else if (u.locked) note = 'CodeV is updating the index right now; the newest messages may be missing';
          else {
            refreshed = true;
            if (u.complete === false) {
              note = 'the index is still being built (time limit reached) — run the search again for more';
            } else if (u.files?.failed > 0) {
              // Not a time limit: these files are retried at the next update.
              const n = u.files.failed;
              note = `${n} transcript${n === 1 ? '' : 's'} could not be read into the index; the next update tries again`;
            }
          }
        }
        const sr = ft.run(searchArgs(dir, query, limit, 3, links), 30_000);
        const res: FullTextResult | null = sr.status === 0 ? json(sr.stdout) : null;
        if (!res) return fail(1, `search: ${reason(sr.stderr)}`);
        if (!refreshed && !note) {
          const age = indexAgeMs(res.indexCheckedAt, now);
          if (age > STALE_AFTER_MS) note = `the index was last updated ${describeAge(age)}`;
        }
        // Each hit resolved to the session the rest of this CLI knows —
        // title, account, transcript — or, for one history does not have,
        // to what the index recorded about it.
        const known = new Map(
          loadSessions(accounts, warn, index, archive, running(accounts)).map((s) => [s.sessionId, s]),
        );
        const rows: CliSession[] = res.sessions.map(
          (h) =>
            known.get(h.sessionId) ?? {
              ...sessionFromHit(h, accounts),
              title: '',
              titleKind: 'none' as const,
              ...locatedFields(
                locateTranscriptAnywhere(
                  [accounts.find((a) => a.label === h.account)?.dir ?? '', ...accounts.map((a) => a.dir)].filter(Boolean),
                  h.project,
                  h.sessionId,
                  index,
                  archive,
                ),
              ),
              live: null,
              lastActivityMs: 0,
            },
        );
        attachTitles(rows);
        attachActivity(rows);
        const indexInfo = {
          checkedAt: res.indexCheckedAt,
          updatedAt: res.indexUpdatedAt,
          complete: res.indexComplete,
          refreshed,
          note,
        };
        emit(
          {
            query,
            links,
            index: indexInfo,
            total: res.totalSessions,
            totalHits: res.totalHits,
            sessions: rows.map((s, i) => {
              const h = res.sessions[i];
              return {
                ...summaryOf(s),
                score: h.score,
                hits: h.hits,
                hitsByField: h.hitsByField,
                firstHitAt: h.firstHitAt,
                lastHitAt: h.lastHitAt,
                snippets: h.snippets,
              };
            }),
          },
          () => {
            if (note) out(`note: ${note}`);
            if (rows.length === 0) {
              out(`Nothing matched "${asked}" (index checked ${describeAge(indexAgeMs(res.indexCheckedAt, now))})`);
              return;
            }
            // With words and a link the total adds two kinds up; each row splits them.
            const unit = links.length === 0 ? 'message' : query ? 'match' : 'line';
            out(
              `${res.totalSessions} session${res.totalSessions === 1 ? '' : 's'} · ${res.totalHits} ${unit}${res.totalHits === 1 ? '' : unit === 'match' ? 'es' : 's'}` +
                (res.totalSessions > rows.length ? ` · best ${rows.length} shown (--limit)` : '') +
                ` · index checked ${describeAge(indexAgeMs(res.indexCheckedAt, now))}`,
            );
            rows.forEach((s, i) => {
              const h = res.sessions[i];
              const what = s.title ? s.title : s.firstDisplay ? `“${clip(s.firstDisplay, 50)}”` : '(no title)';
              out('');
              out(
                `${clip(what, 70)}  ·  ${s.sessionId.slice(0, 8)}  ·  ${s.accountLabel}  ·  ${clip(tildify(s.project), 40)}`,
              );
              out(
                `  ${describeHits(h, { text: !!query, link: links.length > 0 })}` +
                  (h.lastHitAt ? ` · last ${localTime(Date.parse(h.lastHitAt))}` : '') +
                  (s.live ? ' · running' : ''),
              );
              for (const sn of h.snippets) {
                // A link hit: the sentence it was written in, when there is one.
                const shown = sn.context?.text ? sn.context : sn;
                const marked = snippetPieces(shown.text, shown.highlights)
                  .map((p) => (p.hit ? `«${p.text}»` : p.text))
                  .join('');
                out(`  ${snippetLabel(sn)} ${marked}`);
              }
            });
          },
        );
        return 0;
      }

      case 'self': {
        const accounts = deps.accounts();
        const envId = (deps.env ?? (() => process.env))().CLAUDE_CODE_SESSION_ID;
        const found = resolveSelf(
          (deps.ancestors ?? readAncestors)(),
          (pid) => readRegistrations(accounts, pid),
          envId,
        );
        if (found.ok === false) {
          return fail(found.reason === 'ambiguous' ? 2 : 1, `self: ${found.detail}`);
        }
        const reg = found.registration;
        // History knows the directory the session STARTED in, which is where its
        // transcript is filed; the registration's cwd follows the session around.
        // No process lookup here: this session is running by definition, and
        // the registration found above is the proof.
        const known = loadSessions(accounts, warn, index, archive, []).find(
          (s) => s.sessionId === reg.sessionId,
        );
        const session: CliSession = known ?? {
          ...sessionFromRegistration(
            reg,
            accounts.find((a) => a.label === reg.accountLabel),
          ),
          title: '',
          titleKind: 'none',
          transcriptPath: null,
          archived: null,
          live: null,
          lastActivityMs: 0,
        };
        // The account is the one whose config dir holds the registration.
        session.accountLabel = reg.accountLabel;
        session.accountDir = reg.accountDir;
        session.live = reg;
        attachTitles([session]);
        const id = identityOf(session, accounts, deps.anchorDir(), index, deps.codexHome);
        // The identity locates the transcript even for a session history
        // does not have.
        session.transcriptPath ??= id.transcriptPath;
        attachActivity([session]);
        emit(
          {
            ...id,
            // Running by definition — the same marker list and show carry.
            live: true,
            lastActive: isoOrNull(session.lastTimestamp),
            lastActivity: isoOrNull(session.lastActivityMs),
            promptCount: session.promptCount,
            pid: reg.pid,
            // What Claude Code itself calls the session right now.
            name: reg.name,
            status: reg.status,
            // Hand this to another session so it can message this one.
            ...messagingFields(reg),
            cwd: reg.cwd,
            proof: found.proof,
            environmentAgrees: found.environmentAgrees,
          },
          () => {
            printIdentity(id, session, out);
            out(
              `Known by:       its sessions/<pid>.json registration (${found.proof})` +
                (found.environmentAgrees === false
                  ? ' — CLAUDE_CODE_SESSION_ID names a different session'
                  : ''),
            );
          },
        );
        return 0;
      }

      default:
        // Unreachable: every key of COMMANDS has a case above.
        return fail(2, `Unknown command: ${cmd}`, { usage: true });
    }
  } catch (e) {
    return fail(1, `${cmd}: ${(e as Error)?.message ?? String(e)}`);
  }
};

const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`;

/**
 * `codev session archive [--dry-run] [--pretty]` — the one async command: it
 * compresses files, so it runs on streams rather than blocking. The same
 * archiver the app runs in the background (cli/transcript-archive.ts).
 */
export const runArchiveCli = async (
  argv: string[],
  deps: Pick<CliDeps, 'out' | 'err' | 'accounts' | 'archiveRoot'> & {
    run?: typeof runArchive;
  },
): Promise<number> => {
  const args = argv[0] === 'session' ? argv.slice(1) : [...argv];
  if (args[0] === 'archive') args.shift();
  const pretty = args.includes('--pretty');
  const unknown = args.find((a) => a !== '--pretty' && a !== '--dry-run');
  if (unknown !== undefined) {
    const message = `archive: unexpected argument "${unknown}"`;
    deps.err(pretty ? message : JSON.stringify({ error: message }));
    return 2;
  }
  const dryRun = args.includes('--dry-run');
  let report: ArchiveReport;
  try {
    report = await (deps.run ?? runArchive)({
      accounts: deps.accounts().map((a) => ({ label: a.label, dir: a.dir })),
      root: (deps.archiveRoot ?? archiveRoot)(),
      dryRun,
    });
  } catch (e) {
    const message = `archive: ${(e as Error).message}`;
    deps.err(pretty ? message : JSON.stringify({ error: message }));
    return 1;
  }
  if (!pretty) {
    deps.out(JSON.stringify(report));
  } else {
    const o = deps.out;
    o(`Archive: ${tildify(report.root)}${dryRun ? '   (dry run — nothing written)' : ''}`);
    o(
      `Transcripts: ${report.scanned} seen · ${report.upToDate} already archived · ` +
        `${report.tooRecent} modified too recently (left for later: ${ARCHIVE_MIN_AGE_DAYS} days, ` +
        'or one less than cleanupPeriodDays when that is shorter)',
    );
    if (dryRun) {
      o(
        `Would archive ${report.archived} (${mb(report.sourceBytes)}), about ${mb(report.archiveBytes)} ` +
          `compressed (at the measured ${MEASURED_RATIO}x)`,
      );
    } else if (report.busy) {
      o('Another archive run is in progress (the app, or another codev); nothing done.');
    } else {
      o(
        `Archived ${report.archived} (${mb(report.sourceBytes)} → ${mb(report.archiveBytes)}) in ` +
          `${(report.ms / 1000).toFixed(1)} s`,
      );
    }
    for (const k of report.keptAside ?? []) {
      o(`Kept an older copy aside (its transcript no longer holds all of it, or it could not be checked): ${tildify(k)}`);
    }
    o(`Archive size now: ${mb(report.totalArchiveBytes)}`);
    for (const f of report.failed) deps.err(`failed: ${tildify(f.source)}: ${f.error}`);
  }
  if (report.busy) return 1;
  return report.failed.length > 0 ? 1 : 0;
};

/**
 * The real index: the binary beside this script in the app bundle
 * (`Resources/cli/../codev-index`) or a dev build in the repo, unless
 * CODEV_INDEX_BIN names one. The index is ~/.config/codev/transcript-index
 * unless CODEV_INDEX_DIR names another.
 */
export const defaultFullText = (): FullTextDeps => ({
  binary: () =>
    findIndexBinary(
      indexBinaryCandidates({
        override: process.env.CODEV_INDEX_BIN,
        resourcesPath: path.join(__dirname, '..'),
        repoRoot: path.join(__dirname, '..', '..'),
      }),
    ),
  // CODEV_INDEX_DIR: an index elsewhere (tests, measurements).
  indexDir: () => process.env.CODEV_INDEX_DIR || TRANSCRIPT_INDEX_DIR,
  run: (args, timeoutMs) => {
    const bin = defaultFullText().binary();
    if (!bin) return { status: null, stdout: '', stderr: 'codev-index not found' };
    try {
      const stdout = execFileSync(bin, args, {
        encoding: 'utf-8',
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { status: 0, stdout, stderr: '' };
    } catch (e) {
      const x = e as { status?: number | null; stdout?: string; stderr?: string; message?: string };
      return {
        status: x.status ?? null,
        stdout: x.stdout ?? '',
        stderr: x.stderr || x.message || '',
      };
    }
  },
});

/**
 * The Codex homes `send` and `threads` look in: every registry Codex account
 * (realpath), plus ~/.codex as `default` when no account already is it.
 */
export const reachableCodexHomes = (
  warn: (message: string) => void = () => undefined,
): CodexHome[] => {
  let accounts: { label: string; home: string }[] = [];
  try {
    accounts = getCodexAccounts(manager.readRegistry());
  } catch (e) {
    // A missing registry reads as empty without throwing; this is a broken one.
    warn(`could not read CodeV's account registry, so only ~/.codex is searched: ${(e as Error).message}`);
    accounts = [];
  }
  const list: CodexHome[] = [];
  // One entry at a time: a broken entry must not hide the good ones.
  for (const a of accounts) {
    try {
      if (typeof a.label === 'string' && typeof a.home === 'string') {
        list.push({ label: a.label, home: resolveCodexHome(a.home) });
      }
    } catch {
      // skipped
    }
  }
  const dflt = resolveCodexHome(path.join(os.homedir(), '.codex'));
  if (!list.some((h) => h.home === dflt) && fs.existsSync(dflt)) {
    list.push({ label: 'default', home: dflt });
  }
  return list;
};

/**
 * The Claude account the caller runs under: the registry account whose
 * config dir CLAUDE_CONFIG_DIR names, else the default account. This is
 * where `send` differs from `codev account codex which`, which takes
 * `--account` and otherwise the default: run from a session of another
 * Claude account, `send` applies that account's `defaultCodex`, as a launch
 * of that account would. The rule itself (codexChoiceForLaunch) is shared.
 */
export const callerClaudeLabel = (): string | undefined => {
  try {
    const reg = manager.readRegistry();
    const env = process.env.CLAUDE_CONFIG_DIR;
    if (env) {
      const want = realPathOrSelf(path.resolve(manager.expandHome(env)));
      const hit = reg.accounts.find(
        (a) => realPathOrSelf(path.resolve(manager.expandHome(a.dir))) === want,
      );
      if (hit) return hit.label;
    }
    return manager.resolveDefaultLabel(reg);
  } catch {
    return undefined;
  }
};

/** `show`'s answer for a query, every session it could mean — the one resolver. */
const showAll = (query: string): Record<string, unknown>[] => {
  const lines: string[] = [];
  // `--`: a title such as `--help` or `--pretty` is a query, not an option.
  const code = runSessionCli(['show', '--', query], {
    out: (l) => lines.push(l),
    err: () => undefined,
    accounts: registryAccounts,
    anchorDir: registryAnchorDir,
    cwd: () => process.cwd(),
  });
  if (code !== 0 || !lines.length) return [];
  const parsed = JSON.parse(lines.join('\n')) as { sessions?: Record<string, unknown>[] };
  return parsed.sessions || [];
};

/** The same, as the matches `send` needs. One that went on in the background is that session. */
const resolveClaudeForSend = (query: string): ClaudeMatch[] => {
  let running: Registration[] | null = null;
  const found = showAll(query).map((s): ClaudeMatch => {
    const match = {
      sessionId: String(s.sessionId),
      title: typeof s.title === 'string' ? s.title : '',
      account: typeof s.account === 'string' ? s.account : '',
      sendTo: typeof s.sendTo === 'string' ? s.sendTo : null,
    };
    if (typeof s.goesOnIn !== 'string') return match;
    running ??= liveRegistrations(registryAccounts());
    const on = running.find((r) => r.jobId === s.goesOnIn && r.accountLabel === match.account);
    return on ? { ...match, sessionId: on.sessionId, sendTo: messagingFields(on).sendTo } : { ...match, goesOnIn: s.goesOnIn };
  });
  return found.filter((m, i) => found.findIndex((x) => x.sessionId === m.sessionId) === i);
};

/**
 * The real `send` dependencies: resolver, live registrations, Codex homes and
 * the account rule. `warn` gets the one registry warning, if any.
 */
export const buildSendDeps = (
  warn: (message: string) => void,
  account?: string,
  codexReplyCommand?: string | null,
): SendDeps => {
  const homes = reachableCodexHomes(warn);
  // A scheduled message is resolved under the account it was scheduled from.
  const caller = (): string | undefined => account ?? callerClaudeLabel();
  const deps = realSendDeps({
    resolveClaude: resolveClaudeForSend,
    liveRegistrations: () => liveRegistrations(registryAccounts()),
    codexHomes: () => homes,
    preferredHome: (dir) => {
      let c;
      try {
        c = codexChoiceForLaunch(caller(), dir);
      } catch {
        return null;
      }
      if (!c.account) return null;
      const home = c.account.home;
      return homes.find((h) => h.home === home) ?? { label: c.account.label, home };
    },
  });
  // undefined: keep realSendDeps's own value (the CLI); null: no reply command (the app without a shipped CLI).
  return {
    ...deps,
    callerAccount: caller,
    // The reply hint names the codev MCP tool for a Codex home that has it (§ 7b);
    // a `ps` that failed (Codex's sandbox) is not read as "not running".
    codexHasMcp: homeHasCodevMcp,
    listingFailure: processListingFailure,
    ...(codexReplyCommand !== undefined ? { codexReplyCommand } : {}),
  };
};

/**
 * The sessions that could take a message now, told cheaply: a registration
 * whose process exists and whose socket is there. No `ps`, so a reused pid
 * can pass; `send` then checks properly. For the runner, which asks on every
 * pass while a message waits for its session.
 */
export const reachableSessionIds = (
  accounts: IdentityAccount[] = registryAccounts(),
  alive: (pid: number) => boolean = pidAlive,
): Set<string> =>
  new Set(
    readAllRegistrations(accounts)
      .filter((r) => isInteractiveRegistration(r) && alive(r.pid) && messagingFields(r).sendTo)
      .map((r) => r.sessionId),
  );

/**
 * Send one stored scheduled message through `runSendCli`, as its creator
 * would have: the recorded sender, the message's own id, its folder. `deps`
 * may add the app's background route (`viaBackground`). Never throws.
 */
export const deliverScheduledWith = async (e: ScheduledSend, deps: SendDeps): Promise<DeliveryResult> => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSendCli(
    // One that waits goes to the session it waits for, whatever has its title now.
    [...(e.noReply ? ['--no-reply'] : []), '--', e.held ? `claude:${e.held.sessionId}` : e.target, e.text],
    {
      ...deps,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      cwd: () => e.cwd || deps.cwd(),
      // A text that is exactly `-` reads "stdin": hand it the stored text.
      readStdin: async () => e.text,
    },
    { sender: e.sender, messageId: e.id, allowSelf: true },
  );
  const pick = (lines: string[], field: string): string => {
    for (const l of lines) {
      try {
        const o = JSON.parse(l) as Record<string, unknown>;
        if (typeof o[field] === 'string') return o[field] as string;
      } catch {
        // not JSON
      }
    }
    return lines.join(' ').trim();
  };
  if (code === 0) {
    const route = pick(out, 'route');
    return { ok: true, detail: `${route}: ${pick(out, 'note')}` };
  }
  // The closed session a refused send names in its error, and whether it may have arrived.
  let notRunning = '';
  let unsure = false;
  for (const l of err) {
    try {
      const said = JSON.parse(l) as { notRunning?: unknown; unsure?: unknown };
      if (typeof said.notRunning === 'string') notRunning = said.notRunning;
      if (said.unsure === true) unsure = true;
    } catch {
      // not JSON
    }
  }
  return {
    ok: false,
    detail: pick(err, 'error') || `send exited with ${code}`,
    ...(notRunning ? { notRunning } : {}),
    ...(unsure ? { unsure } : {}),
  };
};

/** `codev session send|threads|scheduled …` as this process; resolves to the exit status. */
/** `codev session send|threads|scheduled …` as this process; resolves to the exit status. */
export const runSendMain = (argv: string[], over: Partial<SendDeps> = {}): Promise<number> => {
  const args = argv[0] === 'session' ? argv.slice(1) : [...argv];
  const cmd = args.shift();
  // The output format the command itself will use, for the one warning
  // printed before it runs: send's own parser (a `--pretty` that is the
  // value of --from-name, or text after `--`, is not the flag).
  const parsed = cmd === 'send' ? parseSendArgs(args) : null;
  const pretty = parsed
    ? 'pretty' in parsed && parsed.pretty
    : args.slice(0, args.includes('--') ? args.indexOf('--') : args.length).includes('--pretty');
  const deps = buildSendDeps((m) =>
    process.stderr.write((pretty ? m : JSON.stringify({ warning: m })) + '\n'),
  );
  // The MCP server runs this in-process with its output captured.
  Object.assign(deps, over);
  if (cmd === 'scheduled') {
    return runScheduledCli(args, {
      out: deps.out,
      err: deps.err,
      dir: defaultScheduleDir(),
      now: () => new Date(),
      // From the CLI: the peer socket for a Claude session, `codex queue`
      // for a thread. Only the app has the background (hidden resume) route.
      deliver: (e) => deliverScheduledWith(e, deps),
    });
  }
  return cmd === 'threads' ? runThreadsCli(args, deps) : runSendCli(args, deps);
};

/**
 * The account a new session gets when none is named: the calling session's.
 * That one shows only in its environment: CLAUDE_CONFIG_DIR, and without it a
 * session (CLAUDECODE) is the anchor's, while a plain terminal means the
 * default account. Undefined: the variable names a folder CodeV does not know.
 */
export const startAccount = (
  accounts: IdentityAccount[],
  env: Record<string, string | undefined>,
  defaultLabel: () => string | undefined = () => manager.resolveDefaultLabel(manager.readRegistry()),
): string | undefined => {
  if (env.CLAUDE_CONFIG_DIR) {
    const want = realPathOrSelf(path.resolve(manager.expandHome(env.CLAUDE_CONFIG_DIR)));
    return accounts.find((a) => realPathOrSelf(a.dir) === want)?.label;
  }
  if (env.CLAUDECODE) return accounts.find((a) => a.isAnchor)?.label;
  const label = defaultLabel();
  return accounts.find((a) => a.label === label)?.label ?? accounts[0]?.label;
};

/** `codev session start|finish …` as this process; resolves to the exit status. */
export const runStartMain = (cmd: 'start' | 'finish', args: string[]): Promise<number> => {
  const accounts = registryAccounts();
  const running = () => {
    const live = liveRegistrations(accounts, readProcesses, { includeOneShots: true });
    // Codex's sandbox denies `ps`: an empty list is no answer then.
    const failure = processListingFailure();
    if (failure) throw new Error(`could not find out which sessions run: ${failure}`);
    return live;
  };
  const agents = async () => {
    const all = await readBackgroundAgents(accounts);
    return { agents: all.agents.map((a) => ({ ...a, name: a.name ?? '' })), failed: all.failed };
  };
  const common = {
    run: runCommand,
    accounts,
    running,
    agents,
    startsDir: startsDir(process.env, os.homedir()),
    home: os.homedir(),
    env: process.env,
    sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
    progress: () => undefined,
  };
  return runStartCli(cmd, args, {
    out: (l) => process.stdout.write(l + '\n'),
    err: (l) => process.stderr.write(l + '\n'),
    cwd: process.cwd(),
    parse: parseArgs,
    start: () => ({
      ...common,
      defaultAccount: startAccount(accounts, process.env),
      registered: (account, s) =>
        readAllRegistrations([account]).find(
          (r) =>
            (s.id ? r.jobId === s.id : !!r.jobId && r.name === s.name && r.cwd === s.cwd) && pidAlive(r.pid),
        ) ?? null,
      sendToOf: (r) => messagingFields(r).sendTo,
      memorySettings: (account, cwd) =>
        memoryArgFor(account, registryAnchorDir(), cwd) ? memorySettingsPath(cwd) : '',
      codexHome: codexHomeForLaunch,
      now: () => new Date(),
      pidAlive,
    }),
    finish: () => ({
      ...common,
      pid: process.pid,
      cwd: process.cwd(),
      find: (query) =>
        showAll(query).map((s) => ({
          sessionId: String(s.sessionId),
          title: typeof s.title === 'string' ? s.title : '',
          account: typeof s.account === 'string' ? s.account : '',
          cwd: typeof s.projectPath === 'string' ? s.projectPath : '',
        })),
      resumeCommand: (label, sessionId, dir) => {
        const account = accounts.find((a) => a.label === label);
        return cdAndResume(
          dir,
          formatResumeCommand(
            sessionId,
            account?.configDirEnv ?? null,
            memoryArgFor(account, registryAnchorDir(), dir),
            codexHomeForLaunch(label, dir),
          ),
        );
      },
    }),
  });
};

declare const CODEV_CLI_VERSION: string | undefined;

/** Run one send/threads command with its output captured (never on stdout). */
const captureSend = async (
  argv: string[],
  env?: Record<string, string | undefined>,
): Promise<CommandRun> => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSendMain(argv, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...(env ? { env } : {}),
  });
  return { code, out, err };
};

/** Claude's notes on this process's folder, for the Codex home it serves (codex-claude-notes.ts). */
const claudeNotesHere = (log: (line: string) => void): string | null => {
  let registry: ReturnType<typeof manager.readRegistry> | null = null;
  try {
    registry = manager.readRegistry();
  } catch {
    // claudeNotesFor says so
  }
  const notes = claudeNotesFor({
    folder: process.cwd(),
    home: process.env.CODEV_CODEX_HOME,
    defaultHome: path.join(os.homedir(), '.codex'),
    registry,
    anchorDir: registryAnchorDir(),
  });
  if ('why' in notes) {
    log(`Claude's notes are not named: ${notes.why}`);
    return null;
  }
  const home = os.homedir() + path.sep;
  return notes.file.startsWith(home) ? `~/${notes.file.slice(home.length)}` : notes.file;
};

/** The footer's account, and the keeper of the limits that come with it, where `usage-reading.ts` reads them. */
const codexFooter = (log: (line: string) => void): NonNullable<McpDeps['footer']> => {
  const home = process.env.CODEV_CODEX_HOME;
  const configDir = home && resolveCodexHome(home);
  const known = configDir && reachableCodexHomes(log).find((h) => h.home === configDir);
  const account = known ? known.label : configDir ? path.basename(configDir) : 'codex';
  if (!configDir) return { account, onState: () => undefined };
  let file: string;
  try {
    // Two homes can have one name; the hash tells them apart.
    const tag = crypto.createHash('sha256').update(configDir).digest('hex').slice(0, 8);
    file = path.join(usageDir(process.env, os.homedir()), `codex-${path.basename(configDir).replace(/[^a-zA-Z0-9]+/g, '')}-${tag}.json`);
  } catch (e) {
    log(`the limits are not kept: ${(e as Error).message}`);
    return { account, onState: () => undefined };
  }
  return {
    account,
    onState: createUsageKeeper({
      configDir,
      read: () => {
        try {
          return JSON.parse(fs.readFileSync(file, 'utf-8'));
        } catch {
          return null;
        }
      },
      write: (usage) => writeJsonAtomic(file, usage),
      now: Date.now,
    }),
  };
};

/**
 * `codev session mcp`: serve MCP on stdin/stdout until Codex closes stdin.
 * stdout carries protocol messages only; diagnostics go to stderr, which
 * Codex logs.
 */
export const runMcpMain = async (): Promise<number> => {
  const log = (l: string) => process.stderr.write(`[codev mcp] ${l}\n`);
  const deps: McpDeps = {
    version: typeof CODEV_CLI_VERSION === 'string' ? CODEV_CLI_VERSION : 'app',
    runSend: (args, env) => captureSend(['send', ...args], env),
    runThreads: (args) => captureSend(['threads', ...args]),
    // `list --live`: the titles `show` gives (a renamed session's name, else
    // the generated title from its transcript), not the bare registration name.
    sessions: () => {
      const lines: string[] = [];
      const code = runSessionCli(['list', '--live'], {
        out: (l) => lines.push(l),
        err: (l) => log(l),
        accounts: registryAccounts,
        anchorDir: registryAnchorDir,
        cwd: () => process.cwd(),
      });
      if (code !== 0) throw new Error('codev session list --live failed');
      const parsed = JSON.parse(lines.join('\n')) as { sessions?: Record<string, unknown>[] };
      return (parsed.sessions || []).map((x) => ({
        title: typeof x.title === 'string' ? x.title : '',
        sessionId: String(x.sessionId),
        account: typeof x.account === 'string' ? x.account : '',
        cwd: typeof x.projectPath === 'string' ? x.projectPath : '',
        status: typeof x.status === 'string' ? x.status : '',
        address: typeof x.sendTo === 'string' ? x.sendTo : null,
      }));
    },
    codexHomes: () => reachableCodexHomes(log),
    threadsOf: async (h) => {
      const sock = resolveControlSocket(h.home);
      if (!sock) return [];
      const rpc = await connectCodexRpc(sock, { clientName: 'codev-mcp' });
      try {
        return await listHomeThreads(rpc, h);
      } finally {
        rpc.close();
      }
    },
    realpath: realPathOrSelf,
    cwd: () => process.cwd(),
    env: process.env,
    ...(process.env[CLAUDE_NOTES_VAR] === '1' ? { claudeNotes: () => claudeNotesHere(log) } : {}),
    ...(process.env[FOOTER_VAR] === '1' ? { footer: codexFooter(log) } : {}),
    log,
  };
  await serveLines(process.stdin, (l) => process.stdout.write(l + '\n'), deps);
  return 0;
};

export const MCP_USAGE = `codev session mcp — a stdio MCP server (tools: send, sessions, threads, whoami).
Codex starts it after: codev account codex mcp install <label>
It reads JSON-RPC from stdin and writes it to stdout; it takes no options.`;

const processIo: CliIo = {
  out: (l) => process.stdout.write(l + '\n'),
  err: (l) => process.stderr.write(l + '\n'),
};

/** `codev session list --codex …` and the `codex:` targets. Never rejects. */
const runCodexMain = (argv: string[], io: CliIo): Promise<number> =>
  runCodexSessionCli(argv, {
    ...io,
    cwd: () => process.cwd(),
    homes: () => reachableCodexHomes(io.err),
    read: (homes, opts) => readCodexSessions(homes, opts),
    messages: (t, count) => readCodexMessages(t, count),
    running: readRunningCodexThreads,
  });

/**
 * `codev session waiting …`: Claude Code is asked first, every account at
 * once; the rest is synchronous. A registry that cannot be read rejects. It is
 * read once: the reports name their account by its label.
 */
const runWaitingMain = async (argv: string[], io: CliIo): Promise<number> => {
  const accounts = registryAccounts();
  const agents = await readBackgroundAgents(accounts);
  return runSessionCli(argv, {
    ...io,
    accounts: () => accounts,
    anchorDir: registryAnchorDir,
    cwd: () => process.cwd(),
    agents: () => agents,
  });
};

/**
 * A script's own run (`claude -p`): what it says is not said to a person. Who
 * began the session decides, and whether they took it over: one of the user's
 * that got its last turn from a script (`oneTurnCommand`) is theirs still.
 */
const isScriptRun = (file: string | null, end: TurnEnd | null): boolean =>
  !!file && !!end?.entrypoint.startsWith('sdk-') && readStartEntrypoint(file).startsWith('sdk-');

/** The sessions of these transcripts that the user can have left, for `codev session now`. */
export const endedSessions = (sessions: RecentTranscript[]): ReturnType<NowCliDeps['ended']> => {
  const mine = sessions.filter((s) => !isScriptRun(s.file, readTurnEnd(s.file)));
  const titles = readTranscriptTitles(mine.map((s) => s.file));
  return mine.map((s) => ({
    sessionId: s.sessionId,
    account: s.account,
    title: titles.get(s.file)?.title ?? '',
    projectPath: readStartCwd(s.file),
    lastActivity: readLastActivity(s.file),
  }));
};

/** The real sources of `codev session now` (session-now-cli.ts). */
const nowDeps = (io: CliIo): NowCliDeps => {
  const accounts = registryAccounts();
  const index = createTranscriptIndex();
  return {
    ...io,
    now: () => Date.now(),
    ask: async (argv) => {
      const out: string[] = [];
      const err: string[] = [];
      const captured: CliIo = { out: (l) => out.push(l), err: (l) => err.push(l) };
      const code = isCodexCommand(argv)
        ? await runCodexMain(argv, captured)
        : argv[0] === 'waiting'
          ? await runWaitingMain(argv, captured)
          : runSessionCli(argv, { ...captured, accounts: () => accounts, anchorDir: registryAnchorDir, cwd: () => process.cwd() });
      // `list --live` answers with an empty list then, as it always has.
      if (argv[0] === 'list' && argv[1] === '--live' && processListingFailure()) {
        throw new Error(`could not list the running processes: ${processListingFailure()}`);
      }
      if (code === 0) {
        const warnings = err.map((l) => {
          try {
            return String(JSON.parse(l).warning ?? l);
          } catch {
            return l;
          }
        });
        return { answer: JSON.parse(out.join('\n')), warnings };
      }
      let why = err.join(' ');
      try {
        why = String(JSON.parse(err[err.length - 1]).error);
      } catch {
        // plain text
      }
      throw new Error(why || `codev session ${argv.join(' ')} exited with ${code}`);
    },
    promptTimes: () => {
      const warnings: string[] = [];
      const scan = scanHistories(accounts, (label, e) => warnings.push(`could not read the history of "${label}", so your last break may be another one: ${(e as Error).message}`));
      return { times: [...scan.promptTimes.values()].flat(), warnings };
    },
    recent: (since) => {
      const found: RecentTranscript[] = [];
      const unread: string[] = [];
      for (const a of accounts) {
        try {
          fs.readdirSync(path.join(a.dir, 'projects'));
        } catch (e) {
          // None yet is no failure: a new account.
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') unread.push(a.label);
        }
        for (const sessionId of index.sessionIds(a.dir)) {
          for (const slug of index.slugsFor(a.dir, sessionId)) {
            const file = path.join(a.dir, 'projects', slug, `${sessionId}.jsonl`);
            try {
              if (fs.statSync(file).mtimeMs >= since) found.push({ sessionId, account: a.label, file });
            } catch {
              // deleted since it was listed
            }
          }
        }
      }
      return { found, unread };
    },
    ended: endedSessions,
    facts: (file, since) => readSessionFacts(file, since),
    pulls: (since, now) => readPulls(since, now),
    // A Codex home can have readings there too; they name it by its folder.
    usage: (now) => readUsage([...accounts, ...reachableCodexHomes().map((h) => ({ label: `Codex ${h.label}`, dir: h.home }))], { now }),
    machine: (now) => readMachine(holdsFile(process.env, os.homedir()), now),
  };
};

const runNowMain = async (argv: string[], io: CliIo): Promise<number> => runNowCli(argv, nowDeps(io));

/**
 * Run `codev session …` as this process: real I/O and accounts. A command
 * that is not finished on return gives 0 and sets `process.exitCode` later;
 * for the Codex ones `done` then gets the real status.
 */
export const runSessionMain = (argv: string[], done?: (code: number) => void): number => {
  // A closed pipe (`codev session list | head`) is not an error.
  process.stdout.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EPIPE') process.exit(0);
  });
  const sub = argv[0] === 'session' ? argv[1] : argv[0];
  if (sub === 'mcp') {
    const extra = argv.slice(argv[0] === 'session' ? 2 : 1);
    if (extra.includes('--help') || extra.includes('-h')) {
      process.stdout.write(MCP_USAGE + '\n');
      return 0;
    }
    if (extra.length) {
      process.stderr.write(`mcp: unexpected argument "${extra[0]}"\n\n${MCP_USAGE}\n`);
      return 2;
    }
    runMcpMain().then(
      // Exit once stdout has flushed: a forced exit can cut the last answer.
      () => process.stdout.write('', () => process.exit(0)),
      (e) => {
        process.stderr.write(`[codev mcp] ${(e as Error).stack || e}\n`);
        process.exit(1);
      },
    );
    return 0;
  }
  if (sub === 'suggest') {
    const args = argv.slice(argv[0] === 'session' ? 2 : 1);
    if (args[0] !== '--refresh') return runSuggestMain(args);
    const cwd = args[1] === '--cwd' && args[2] ? args[2] : null;
    const accounts = registryAccounts();
    refresh(
      cwd,
      suggestDirs(),
      () => ({ accounts: accounts.length, sessions: sessionsForSuggest(accounts) }),
      Date.now(),
    );
    return 0;
  }
  if (isCodexCommand(argv)) {
    void runCodexMain(argv, processIo).then((c) => {
      process.exitCode = c;
      done?.(c);
    });
    return 0;
  }
  if (sub === 'send' || sub === 'threads' || sub === 'scheduled') {
    runSendMain(argv).then(
      (c) => {
        process.exitCode = c;
      },
      (e) => {
        process.stderr.write(`✗ ${(e as Error).message}\n`);
        process.exitCode = 1;
      },
    );
    return 0;
  }
  if (sub === 'start' || sub === 'finish') {
    void runStartMain(sub, argv.slice(argv[0] === 'session' ? 2 : 1)).then((c) => {
      process.exitCode = c;
    });
    return 0;
  }
  if (sub === 'now' || (sub === 'waiting' && !argv.includes('--help') && !argv.includes('-h'))) {
    (sub === 'now' ? runNowMain(argv.slice(argv[0] === 'session' ? 2 : 1), processIo) : runWaitingMain(argv, processIo)).then(
      (c) => {
        process.exitCode = c;
      },
      (e) => {
        process.stderr.write(`✗ ${(e as Error).message}\n`);
        process.exitCode = 1;
      },
    );
    return 0;
  }
  if (sub === 'load' && !argv.includes('--help') && !argv.includes('-h')) {
    runLoadCli(argv.slice(argv[0] === 'session' ? 2 : 1), {
      out: (l) => process.stdout.write(l + '\n'),
      err: (l) => process.stderr.write(l + '\n'),
      accounts: registryAccounts,
      // One look for all that run; a closed one costs a look of its own.
      titles: (closed) => {
        const lines: string[] = [];
        const code = runSessionCli(['list', '--live'], {
          out: (l) => lines.push(l),
          err: () => undefined,
          accounts: registryAccounts,
          anchorDir: registryAnchorDir,
          cwd: () => process.cwd(),
        });
        const { sessions = [] } = code === 0 ? (JSON.parse(lines.join('\n')) as { sessions?: Record<string, unknown>[] }) : {};
        const titles = new Map(sessions.map((s) => [String(s.sessionId), typeof s.title === 'string' ? s.title : '']));
        for (const id of closed.slice(0, 5)) titles.set(id, resolveClaudeForSend(id)[0]?.title ?? '');
        return titles;
      },
    }).then(
      (c) => {
        process.exitCode = c;
      },
      (e) => {
        process.stderr.write(`✗ load: ${(e as Error).message}\n`);
        process.exitCode = 1;
      },
    );
    return 0;
  }
  if ((sub === 'pause' || sub === 'unpause') && !argv.includes('--help') && !argv.includes('-h')) {
    runPauseCli(sub, argv.slice(argv[0] === 'session' ? 2 : 1), {
      out: (l) => process.stdout.write(l + '\n'),
      err: (l) => process.stderr.write(l + '\n'),
      accounts: registryAccounts,
      resolve: resolveClaudeForSend,
    }).then(
      (c) => {
        process.exitCode = c;
      },
      (e) => {
        process.stderr.write(`✗ ${sub}: ${(e as Error).message}\n`);
        process.exitCode = 1;
      },
    );
    return 0;
  }
  if (sub === 'archive' && !argv.includes('--help') && !argv.includes('-h')) {
    // Async (it streams files through zstd): the exit code is set when it
    // finishes, after the caller has set the provisional 0 returned here.
    runArchiveCli(argv, {
      out: (l) => process.stdout.write(l + '\n'),
      err: (l) => process.stderr.write(l + '\n'),
      accounts: registryAccounts,
    }).then(
      (c) => {
        process.exitCode = c;
      },
      (e) => {
        process.stderr.write(`✗ ${(e as Error).message}\n`);
        process.exitCode = 1;
      },
    );
    return 0;
  }
  try {
    return runSessionCli(argv, {
      out: (l) => process.stdout.write(l + '\n'),
      err: (l) => process.stderr.write(l + '\n'),
      accounts: registryAccounts,
      anchorDir: registryAnchorDir,
      cwd: () => process.cwd(),
      fullText: defaultFullText(),
      memoryChanges: (ids) => countSessionChangesSync(ids),
      codexHome: codexHomeForLaunch,
    });
  } catch (e) {
    process.stderr.write(`✗ ${(e as Error).message}\n`);
    return 1;
  }
};

// Run only as the process entry: the standalone `codev` bundle imports this
// module (src/cli/codev.ts).
if (require.main === module) {
  process.exitCode = runSessionMain(process.argv.slice(2));
}
