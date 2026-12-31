/**
 * Claude Code session history reader
 * Primary source: ~/.claude/history.jsonl (real-time, append-only log)
 * Fallback enrichment: ~/.claude/cache/session-metadata.db (cached metadata)
 */

import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { IDEMode } from './ide-enum';
import { getCurrentIDEMode, IDE_APPS } from './vscode-based-ide-utility';
import {
  CmuxPlace,
  findCmuxSurfaceByTty,
  findSessionSurface,
} from './cmux-tree';
import { lastTimestampOfLines } from './idle-refresh';
import {
  CodevAccount,
  getAccounts,
  getAnchorDir,
  getScannableAccounts,
  getProjectsDir,
  getAccountByLabel,
} from './accounts';
import {
  cdAndResume,
  createTranscriptIndex,
  formatBackgroundResumeCommand,
  formatResumeCommand,
  isLiveTranscript,
  isSessionId,
  locateTranscript,
  locateTranscriptAnywhere,
  memoryArgFor as sharedMemoryArgFor,
  readTranscriptTitle,
  readTranscriptTitleAsync,
  RegisteredSession,
  resolveSessionIdentity,
  createHistoryScanner,
  HistorySession,
  sessionFromRegistration,
  SessionIdentity,
  shellQuote,
  TranscriptIndex,
} from './cli/session-identity';
import { addBackgroundSessions, createBackgroundJobReader } from './cli/background-jobs';
import {
  ArchiveIndex,
  createArchiveIndex,
  restoreTranscript,
} from './cli/transcript-archive';
import {
  compileQuery,
  explainMatch,
  findLastPromptHit,
  findPromptHits,
  PROMPT_HITS_LIMIT,
  fullTextQueryOf,
  fullTextSideQuery,
  hasFullText,
  linkValuesOf,
  isEmptyQuery,
  mainSideQuery,
  MatchField,
  matchedInTitle,
  parseQuery,
  PromptHit,
  PromptMatch,
  promptNeedles,
  sessionRepos,
  QueryTarget,
  titleMatchesFirst,
} from './session-search';
import { withoutRecapHint } from './cli/transcript-record';
import type { FullTextResult, FullTextSession } from './cli/transcript-search';
import {
  readAllRegistrations,
  readProcessesAsync,
  readRegistrations,
  Registration,
  runProcessListing,
  sharedProcessListing,
} from './cli/session-self';
import {
  attachIdOf,
  backgroundSwitchMessage,
  formatAttachCommand,
  isBackgroundKind,
  takesAttachCommand,
  VIEWER_OPENING_MESSAGE,
  ViewerOpenGuard,
  type ViewerSwitch,
} from './background-session';
import { createLastAssistantReader } from './last-assistant';
import {
  EnrichmentState,
  getEnrichmentCachePath,
  minePrRefs,
  readEnrichmentCacheFile,
  writeEnrichmentCacheFile,
} from './enrichment-cache';
import {
  collectLiveSessions,
  isSessionArgs,
  isTerminalGone,
  readSessionRegistrations,
  runningCheck,
  sessionIdFromArgs,
  viewerOf,
} from './live-sessions';
import {
  buildGhosttySwitchScript,
  buildITerm2SwitchScript,
  buildTerminalAppSwitchScript,
  escapeAppleScript,
  splitSwitchOutput,
  switchOrderFor,
} from './terminal-switch';
import {
  codexUnsureMessage,
  countAppProcesses,
  noteSwitchKilled,
  scriptTimeoutS,
  noteSwitchMissed,
  CMUX_NO_ANSWER_MESSAGE,
  CMUX_NOT_SHOWN_MESSAGE,
  IDE_NOT_KNOWN_MESSAGE,
  noteSwitchNotice,
  switchKilledMessage,
  switchMissedMessage,
  TERMINAL_GONE_SWITCH_MESSAGE,
} from './switch-notice';

/**
 * A switch script found no tab: say so (the script raised nothing), and
 * count the app's processes for the banner — several copies of one app is
 * the case where AppleScript cannot reach the session at all.
 */
const reportSwitchMiss = (terminal: string): void => {
  // The shared listing (`ps -axo pid=,ppid=,lstart=,comm=`), not a `ps` of its own.
  sharedProcessListing(3000)
    .then((ran) =>
      noteSwitchMissed(terminal, ran.error ? null : countAppProcesses(ran.stdout, terminal)),
    )
    .catch(() => noteSwitchMissed(terminal, null));
};
import type { SwitchTiming } from './switch-timing';
import { appAncestorPid, parseProcessTable } from './process-tree';
import { resolveSwitchTerminal } from './terminal-detect';
import { buildHeadlessCommandSpawn } from './terminal-spawn';
import { launchTerminalLabel } from './launch-terminals';
import { drivenTerminal } from './terminals';
import type { DrivenTerminal } from './terminals/driven-terminal';
import { opensInDesktop, refusesTerminalResume } from './desktop-terminal-resume';
import { readForkedFrom, readForkedFromAsync } from './cli/forked-from';
import { askCodexHomeForLaunch, codexEnvPrefix } from './cli/codex-launch';
import { shellAnswer } from './cli/patience';
import { execLine } from './cli/shell-line';
import { createLineCounter, firstLines, lastLines } from './transcript-ends';
import { scheduledResumes } from './cli/pending-loop';
import { defaultScheduleDir } from './cli/scheduled-send';
import { loopLaunch, MemberLoop, stoppedLoopOf } from './member-loops';

export interface ClaudeSession {
  sessionId: string;
  project: string;         // full path, e.g. /Users/grimmer/git/fred-ff
  projectName: string;     // folder name, e.g. fred-ff
  firstUserMessage: string;
  lastUserMessage: string;
  lastAssistantMessage?: string; // only loaded for active sessions
  lastTimestamp: number;    // unix ms
  messageCount?: number;   // unknown for a background session read from its job
  isActive: boolean;       // whether a claude process is running for this session
  activePid?: number;
  terminalApp?: string;    // detected terminal: 'iterm2', 'cmux', 'ghostty', 'vscode', etc.
  entrypoint?: string;     // 'cli', 'claude-vscode', etc.
  accountLabel?: string; // codev multi-account: which account this session belongs to
  accountDir?: string; // that account's config dir (session data + enrichment root)
  accountConfigDirEnv?: string | null; // CLAUDE_CONFIG_DIR to set at resume (null = default)
  accountIsAnchor?: boolean; // anchor (~/.claude) account => no CLAUDE_CONFIG_DIR at launch
  // A running CLI session history.jsonl does not list yet (#149: a /branch
  // child, a /clear, nothing typed yet), listed from its registration and
  // transcript. It lives only while its process does.
  fromRegistration?: boolean;
  // A `claude --bg` session: never in history.jsonl, listed from its job's
  // file and its transcript, running or ended (cli/background-jobs.ts).
  fromBackgroundJob?: boolean;
}

export interface ActiveSessionResult {
  activeMap: Map<string, number>;      // sessionId -> pid (all active sessions)
  // Running sessions not in history.jsonl, as rows: VS Code / Claude Desktop
  // (never in history), and CLI sessions with no prompt there yet (#149).
  vscodeSessions: ClaudeSession[];
  entrypoints: Map<string, string>;    // sessionId -> entrypoint ('cli', 'claude-vscode')
  /** The look failed; this is an older one, or a part. A session missing here may well run. */
  incomplete?: true;
  /** When the look began (ms): what started since is not in it. */
  lookedAt?: number;
}

// Cache for parsed sessions to avoid re-reading history.jsonl on every keystroke
let cachedSessions: ClaudeSession[] | null = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 5000; // refresh cache after 5 seconds

// All user prompts per session, same rebuild lifecycle as cachedSessions.
// Main-process-only: searched here, never shipped over IPC (~MBs of text).
let promptsBySession: Map<string, string[]> = new Map();
// Epoch ms per prompt, parallel to promptsBySession (issue #146: a hit
// carries the time it happened, not just the session it happened in).
let promptTimesBySession: Map<string, number[]> = new Map();

// Cache for active session detection to avoid spawning processes on every keystroke
let cachedActiveMap: Map<string, number> | null = null;
// Pids the last detection attached to a row by GUESSING — a same-cwd match,
// which only the legacy path (old Claude Code, no `sessions/` registration at
// all) still makes. Everything from `~/.claude/sessions/<pid>.json` is exact,
// including a registration whose session history does not list yet (#149).
// The switch scripts read this to pick their matching order.
let cachedGuessedPids: Set<number> = new Set();

/** Was this pid attached to its session row by a guess rather than a registration? */
export const isGuessedPid = (pid: number): boolean =>
  cachedGuessedPids.has(pid);
let cachedVSCodeSessions: ClaudeSession[] | null = null;
let cachedEntrypoints: Map<string, string> | null = null;
let activeCacheTimestamp = 0;
const ACTIVE_CACHE_TTL_MS = 5000;
/** The last look that saw everything; `invalidateSessionCache` does not clear it. */
let lastGoodActive: (ActiveSessionResult & { guessed: Set<number> }) | null = null;
let cachedIncomplete = false;
let cachedLookedAt = 0;
/** The look that is under way: whoever asks meanwhile waits for it, instead of a second one beside it. */
let activeLook: Promise<ActiveSessionResult> | null = null;

// The history files as last read: a window open folds in only the lines
// appended since (session-identity.ts), not every account's whole file.
const historyScanner = createHistoryScanner();
// The background sessions the history does not have, read the same way.
const backgroundJobs = createBackgroundJobReader();

// The last assistant text per transcript, kept until the file changes.
const lastAssistantReader = createLastAssistantReader();

// Cache for custom titles
let cachedCustomTitles: Map<string, string> | null = null;

export const invalidateSessionCache = () => {
  // Persist what the last scan found BEFORE anything is cleared: a debounced
  // write still pending would otherwise fire after the clear and replace the
  // disk cache with `sessions: {}` — and the flush itself reads the maps
  // below, so it must run before they are reset, not merely before the file
  // state is. Flushing also cancels the timer.
  flushEnrichmentCache();
  cachedSessions = null;
  cachedActiveMap = null;
  activeLook = null; // whoever asks next wants the state after this
  cachedGuessedPids = new Set();
  cachedVSCodeSessions = null;
  cachedEntrypoints = null;
  cachedCustomTitles = null;
  cachedBranches = null;
  cachedPRLinks = null;
  cachedRecaps = null;
  cachedPRRefs = null;
  cachedForkedFrom = null;
  enrichedFileState.clear();
  prRefBytes.clear();
  historyScanner.clear();
  backgroundJobs.clear();
  // The disk cache is still valid (freshness is per file, by mtime+size);
  // reload it on the next scan rather than paying a cold scan.
  enrichmentLoadedFromDisk = false;
};

/**
 * Read Claude Code sessions from ~/.claude/history.jsonl
 * Deduplicates by session ID, keeps first prompt display text,
 * uses latest timestamp for sorting (newest first).
 */
export const readClaudeSessions = (limit = 100): ClaudeSession[] => {
  const now = Date.now();
  if (cachedSessions && (now - cacheTimestamp) < CACHE_TTL_MS) {
    return cachedSessions.slice(0, limit);
  }

  // Multi-account: scan every configured account's history.jsonl and merge.
  // The scan itself is shared with the `codev session` CLI.
  const accounts = getScannableAccounts();
  const scan = historyScanner.scan(accounts, (label, error) => {
    console.error(`Error reading Claude sessions for ${label}:`, error);
  });
  addBackgroundSessions(
    scan,
    backgroundJobs.read(accounts, (id) => scan.sessions.has(id)),
  );
  const { sessions: bySession, prompts, promptTimes } = scan;

  // Unified timeline: sort the MERGED set by recency (newest first) so both
  // accounts interleave by lastTimestamp. The account badge disambiguates.
  const lastTime = (s: HistorySession) => s.lastTimestamp || s.background?.lastActivityMs || 0;
  const allSessions = Array.from(bySession.values())
    .sort((a, b) => lastTime(b) - lastTime(a))
    .map((s) => ({
      sessionId: s.sessionId,
      project: s.project,
      projectName: path.basename(s.project) || s.project,
      firstUserMessage: s.firstDisplay,
      lastUserMessage: s.lastDisplay,
      lastTimestamp: lastTime(s),
      messageCount: s.background ? undefined : s.promptCount,
      isActive: false,
      accountLabel: s.accountLabel,
      accountDir: s.accountDir,
      accountConfigDirEnv: s.accountConfigDirEnv,
      accountIsAnchor: s.accountIsAnchor,
      ...(s.background ? { fromBackgroundJob: true } : {}),
    }));

  cachedSessions = allSessions;
  promptsBySession = prompts;
  promptTimesBySession = promptTimes;
  cacheTimestamp = now;
  return allSessions.slice(0, limit);
};

export interface SessionSearchMatch extends PromptMatch {
  isLastPrompt: boolean;
  /**
   * How many prompts the index holds for this session — what a hit's
   * `promptIndex` counts against. NOT `messageCount`: that counts every
   * history line, including ones with no `display`, so "is this the last
   * prompt" must be judged against this figure.
   */
  promptCount: number;
  /** Every hit (up to 20), first one mirrored in the fields above. */
  hits: PromptHit[];
  /** The most recent hit (beyond the first 20 when there are more): where ⌘O opens. */
  lastHit?: PromptHit;
  /** Epoch ms of the latest hit — what "sort by match" orders on. */
  matchedAt: number;
  /** Which fields matched, for the "why is this row here" marker (#141). */
  reasons: MatchField[];
}

export interface SessionSearchResult {
  sessions: ClaudeSession[];
  /** sessionId -> where the match sits inside the prompt list (when in a prompt). */
  snippets: Record<string, SessionSearchMatch>;
}

/**
 * Full search across ALL sessions (not just the ~100 the UI loads) and ALL
 * user prompts (not just first/last) — fixes issue #131. Sessions come back
 * newest-first, except that sessions whose TITLE the query hit come before
 * the rest (`matchedInTitle`); the cap applies after that ordering, so an old
 * title hit is not cut off by newer prompt-only hits. Prompt text stays in
 * this process (only snippets cross IPC).
 *
 * The query language (issue #140) is judged here with the SAME matcher the
 * renderer runs, over everything this process knows: prompts, project, and
 * the enrichment caches (title, branch, PR badge, recap, and the PR
 * references the assistant mentioned) — which the persisted cache and the
 * background scan fill for every session, not just the loaded window. The
 * terms this side cannot judge are `is:` and `group:` (the ps join and the
 * pin store live in the renderer), so `mainSideQuery` leaves them out here
 * and the renderer applies them to whatever comes back.
 */
/**
 * What the matcher sees of one session on this side: prompts, project and
 * the enrichment caches. One builder for the prompt search and the full-text
 * search, so a term means the same thing in both modes.
 */
const queryTargetOf = (s: ClaudeSession) => {
  const id = s.sessionId;
  const sessionPrompts = promptsBySession.get(id) || [];
  const title = cachedCustomTitles?.get(id);
  const branch = cachedBranches?.get(id);
  const prLink = cachedPRLinks?.get(id);
  const recap = cachedRecaps?.get(id)?.text;
  const refs = cachedPRRefs?.get(id);
  const repos = sessionRepos(prLink?.prUrl, refs);
  const text = [
    s.projectName,
    s.project,
    sessionPrompts.join('\n'),
    title,
    branch,
    prLink ? `PR #${prLink.prNumber} ${prLink.prUrl}` : '',
    recap,
    refs?.join(' '),
  ]
    .filter(Boolean)
    .join('\n');
  const target: QueryTarget = {
    sessionId: id,
    text,
    title,
    branch,
    project: `${s.projectName} ${s.project}`,
    account: s.accountLabel,
    recap,
    prompts: sessionPrompts,
    hasPr: !!prLink,
    lastTimestamp: s.lastTimestamp,
    repos,
  };
  return { target, sessionPrompts, title, branch, prLink, recap, refs, repos, text };
};

export const searchClaudeSessions = (
  query: string,
  limit = 100,
): SessionSearchResult => {
  const parsed = parseQuery(query);
  if (isEmptyQuery(parsed)) return { sessions: [], snippets: {} };
  ensureEnrichmentLoaded();
  const matcher = compileQuery(mainSideQuery(parsed));
  const needles = promptNeedles(parsed);

  // Recency-sorted full set; also (re)builds promptsBySession when stale.
  const allSessions = readClaudeSessions(Number.MAX_SAFE_INTEGER);
  const snippets: Record<string, SessionSearchMatch> = {};

  // Until `limit` sessions have matched, every session is tested, newest
  // first. Past that, only a session whose TITLE the query hits can still
  // make the cut (every later non-title match is older than the ones already
  // held), so the rest are skipped before their text is built — scanning
  // everything in full took a common word from 53 to 187 ms over 889
  // sessions; this way it went from 30 to 33 ms (medians, one machine).
  // Only the sessions kept after ranking and the cap pay for the explanation
  // and the prompt hits below.
  interface Matched {
    s: ClaudeSession;
    sessionPrompts: string[];
    title?: string;
    branch?: string;
    prLink?: PRLinkInfo;
    recap?: string;
    refs?: string[];
    repos: string[];
    text: string;
    inTitle: boolean;
  }
  const matched: Matched[] = [];
  for (const s of allSessions) {
    const id = s.sessionId;
    const title = cachedCustomTitles?.get(id);
    const prLink = cachedPRLinks?.get(id);
    const refs = cachedPRRefs?.get(id);
    const repos = sessionRepos(prLink?.prUrl, refs);
    const inTitle = matchedInTitle(title, parsed, repos);
    if (matched.length >= limit && !inTitle) continue;
    // The target (and its joined text, the costly part) is built only for a
    // session that can still make the cut — by the one builder the full-text
    // mode shares.
    const { target, sessionPrompts, branch, recap, text } = queryTargetOf(s);
    if (!matcher.test(target)) {
      continue;
    }
    matched.push({ s, sessionPrompts, title, branch, prLink, recap, refs, repos, text, inTitle });
  }

  const kept = titleMatchesFirst(matched, (m) => m.inTitle).slice(0, limit);
  const sessions = kept.map((m) => m.s);
  for (const { s, sessionPrompts, title, branch, prLink, recap, refs, repos, text } of kept) {
    const id = s.sessionId;
    const reasons = explainMatch(
      {
        sessionId: id,
        text,
        title,
        branch,
        project: s.projectName,
        path: s.project,
        recap,
        prompts: sessionPrompts,
        assistant: refs?.join(' '),
        prText: prLink ? `PR #${prLink.prNumber} ${prLink.prUrl}` : undefined,
        repos,
      },
      parsed,
    );
    const hits = findPromptHits(
      sessionPrompts,
      promptTimesBySession.get(id) || [],
      needles,
      parsed.prRefs,
      repos,
    );
    if (hits.length > 0 || reasons.length > 0) {
      const first = hits[0];
      // Only past the limit is the last hit elsewhere: read it from the end.
      const lastHit =
        hits.length >= PROMPT_HITS_LIMIT
          ? (findLastPromptHit(sessionPrompts, promptTimesBySession.get(id) || [], needles, parsed.prRefs, repos) ??
            hits[hits.length - 1])
          : hits[hits.length - 1];
      snippets[id] = {
        promptIndex: first?.promptIndex ?? -1,
        snippet: first?.snippet ?? '',
        isLastPrompt:
          !!first && first.promptIndex === sessionPrompts.length - 1,
        promptCount: sessionPrompts.length,
        hits,
        lastHit,
        matchedAt: hits.reduce((m, h) => Math.max(m, h.at), lastHit?.at ?? 0),
        reasons,
      };
    }
  }
  return { sessions, snippets };
};

export interface FullTextSessionMatch {
  score: number;
  hits: number;
  hitsByField?: FullTextSession['hitsByField'];
  lastHitAt: string | null;
  snippets: FullTextSession['snippets'];
}

export type TranscriptSearchResponse =
  | {
      ok: true;
      /** Best match first — the index's order, not recency. */
      sessions: ClaudeSession[];
      matches: Record<string, FullTextSessionMatch>;
      totalSessions: number;
      indexCheckedAt: string | null;
      indexComplete: boolean;
      tookMs: number;
    }
  | { ok: false; reason: 'unavailable' | 'cancelled' | 'error'; message: string };

/**
 * The `text:` mode (docs/transcript-search-design.md): the full-text index
 * proposes sessions and their order; every OTHER term of the query is then
 * judged here by the same compiled matcher the prompt search runs — so
 * `text:retry account:work title:billing` means what each term means
 * elsewhere. `is:` and `group:` are left to the renderer, as in the prompt
 * search.
 */
export const searchTranscriptSessions = async (
  query: string,
  runIndex: (
    q: string,
    limit: number,
    links: string[],
  ) => Promise<
    | { ok: true; result: FullTextResult }
    | { ok: false; reason: 'unavailable' | 'cancelled' | 'error'; message: string }
  >,
  limit = 100,
): Promise<TranscriptSearchResponse> => {
  const parsed = parseQuery(query);
  if (!hasFullText(parsed)) {
    return { ok: false, reason: 'error', message: 'no text: or link: term in the query' };
  }
  const outcome = await runIndex(fullTextQueryOf(parsed), limit, linkValuesOf(parsed));
  if (outcome.ok === false) return outcome;
  const res = outcome.result;
  ensureEnrichmentLoaded();
  const rest = fullTextSideQuery(parsed);
  const matcher = isEmptyQuery(rest) ? null : compileQuery(rest);
  const byId = new Map(
    readClaudeSessions(Number.MAX_SAFE_INTEGER).map((s) => [s.sessionId, s]),
  );
  const sessions: ClaudeSession[] = [];
  const matches: Record<string, FullTextSessionMatch> = {};
  for (const hit of res.sessions) {
    let s = byId.get(hit.sessionId);
    if (!s) {
      // In a transcript but not in any history.jsonl (VS Code, Claude
      // Desktop, a /branch copy never prompted): what the index recorded.
      const account = getAccountByLabel(hit.account);
      s = {
        sessionId: hit.sessionId,
        project: hit.project,
        projectName: path.basename(hit.project) || hit.project,
        firstUserMessage: '',
        lastUserMessage: '',
        lastTimestamp: (hit.lastHitAt && Date.parse(hit.lastHitAt)) || 0,
        messageCount: 0,
        isActive: false,
        accountLabel: account.label,
        accountDir: account.dir,
        accountConfigDirEnv: account.configDirEnv,
        accountIsAnchor: account.isAnchor,
      };
    }
    if (matcher && !matcher.test(queryTargetOf(s).target)) continue;
    sessions.push(s);
    matches[s.sessionId] = {
      score: hit.score,
      hits: hit.hits,
      hitsByField: hit.hitsByField,
      lastHitAt: hit.lastHitAt,
      snippets: hit.snippets,
    };
  }
  return {
    ok: true,
    sessions,
    matches,
    totalSessions: res.totalSessions,
    indexCheckedAt: res.indexCheckedAt,
    indexComplete: res.indexComplete,
    tookMs: res.tookMs,
  };
};

/** Look up full session records by id from the cached full set (any account). */
export const getSessionsByIds = (ids: string[]): ClaudeSession[] => {
  if (ids.length === 0) return [];
  const want = new Set(ids);
  return readClaudeSessions(Number.MAX_SAFE_INTEGER).filter((s) =>
    want.has(s.sessionId),
  );
};

/**
 * Extract user-visible text from a message content array, skipping IDE context blocks.
 * Shared by active session reader + closed session scanner.
 */
const extractUserText = (content: any): string => {
  if (typeof content === 'string') return content.trim().slice(0, 200);
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block?.type === 'text' && block?.text) {
        const t = block.text.trim();
        if (t.startsWith('<ide_')) continue;
        return t.slice(0, 200);
      }
    }
  }
  return '';
};

/**
 * Parse user messages from JSONL lines. Returns first user text found.
 * Shared parser used by both head (first prompt) and tail (last prompt) readers.
 */
const parseUserMessageFromLines = (lines: string[], fromEnd = false): string => {
  const iter = fromEnd ? [...lines].reverse() : lines;
  for (const line of iter) {
    if (!line.includes('"type":"user"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'user' && entry.message?.role === 'user') {
        const text = extractUserText(entry.message.content);
        if (text) return text;
      }
    } catch {}
  }
  return '';
};

/**
 * Parse last assistant text from JSONL lines (shared with loadLastAssistantResponses pattern).
 */
const parseAssistantMessageFromLines = (lines: string[]): string => {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"type":"assistant"')) continue;
    try {
      const obj = JSON.parse(lines[i]);
      const content = obj?.message?.content;
      if (!Array.isArray(content)) continue;
      for (let j = content.length - 1; j >= 0; j--) {
        if (content[j]?.type === 'text' && content[j]?.text?.trim()) {
          return content[j].text.trim();
        }
      }
    } catch {}
  }
  return '';
};

/**
 * Entrypoints whose sessions never reach history.jsonl, so CodeV lists them
 * from their transcripts instead: the VS Code extension, and Claude Desktop's
 * Code tab (#111). A session from either must not fall into the CLI path,
 * which guesses a session by cwd when history does not know the id.
 */
const TRANSCRIPT_ONLY_ENTRYPOINTS = new Set(['claude-vscode', 'claude-desktop']);
export const isTranscriptOnlyEntrypoint = (entrypoint?: string): entrypoint is string =>
  !!entrypoint && TRANSCRIPT_ONLY_ENTRYPOINTS.has(entrypoint);

/** The first `entrypoint` value in a slice of transcript, if one is whole in it. */
export const entrypointIn = (text: string): string | undefined =>
  /"entrypoint":\s*"([^"]+)"/.exec(text)?.[1];

/** What each transcript said last time: shown while a read of it gets no answer. */
const lastTranscriptInfo = new Map<string, Awaited<ReturnType<typeof readVSCodeSessionFromJSONL>>>();

/** The lines of a transcript that hold a prompt or a tool result. */
const countUserLines = createLineCounter('"type":"user"');

/** Null when the file could not be read: that is not an empty one. */
const orNull = <T>(read: Promise<T>): Promise<T | null> => read.catch((): null => null);

/**
 * Read VS Code / Claude Desktop session info from both ends of the transcript,
 * in this process (transcript-ends.ts: a busy Mac starts programs slowly).
 * One read of the end gives both last user prompt AND last assistant message,
 * avoiding duplicate reads with loadLastAssistantResponses().
 */
const readVSCodeSessionFromJSONL = async (
  sessionId: string,
  cwdOrJsonlPath: string,
  isJsonlPath = false,
  projectsDir = getProjectsDir(),
  // `messageCount` reads the whole file the first time; a caller that does not
  // use it passes false and gets 0.
  countUserRecords = true,
): Promise<{
  firstUserMessage: string;
  lastUserMessage: string;
  lastAssistantMessage: string;
  lastTimestamp: number;
  messageCount: number;
  cwd: string; // actual cwd read from JSONL content
}> => {
  const result = { firstUserMessage: '', lastUserMessage: '', lastAssistantMessage: '', lastTimestamp: 0, messageCount: 0, cwd: '' };
  let jsonlPath: string;
  if (isJsonlPath) {
    jsonlPath = cwdOrJsonlPath;
  } else {
    const encodedProject = cwdOrJsonlPath.replace(/[^a-zA-Z0-9-]/g, '-');
    jsonlPath = path.join(projectsDir, encodedProject, `${sessionId}.jsonl`);
  }

  if (!fs.existsSync(jsonlPath)) return result;

  // The start for the first prompt, the end for the last prompt and answer.
  // Both are capped in bytes: a pasted image makes one line hundreds of KB. A
  // line cut by the cap fails to parse and is skipped like any other bad line.
  const [headOutput, tailOutput, count] = await Promise.all([
    orNull(firstLines(jsonlPath, 20, 1_000_000)),
    orNull(lastLines(jsonlPath, 100, 1_000_000)),
    countUserRecords ? orNull(countUserLines(jsonlPath)) : Promise.resolve(0),
  ]);

  // No answer from one of them is not an empty transcript: the row would lose
  // its text, and with a time of 0 its place in the list.
  const answered = headOutput !== null && tailOutput !== null && count !== null;
  const known = lastTranscriptInfo.get(jsonlPath);
  const headLines = (headOutput ?? '').split('\n').filter(Boolean);
  const tailLines = (tailOutput ?? '').split('\n').filter(Boolean);

  result.firstUserMessage = parseUserMessageFromLines(headLines);
  result.lastUserMessage = parseUserMessageFromLines(tailLines, true);
  result.lastAssistantMessage = parseAssistantMessageFromLines(tailLines);
  result.messageCount = count ?? 0;

  // Extract actual cwd from JSONL entries (head lines have it in user/assistant messages)
  for (const line of headLines) {
    if (!line.includes('"cwd"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.cwd) { result.cwd = entry.cwd; break; }
    } catch {}
  }

  // Get timestamp from tail (convert ISO string to unix ms if needed)
  for (let i = tailLines.length - 1; i >= 0; i--) {
    try {
      const entry = JSON.parse(tailLines[i]);
      if (entry.timestamp) {
        result.lastTimestamp = typeof entry.timestamp === 'string'
          ? new Date(entry.timestamp).getTime()
          : entry.timestamp;
        break;
      }
    } catch {}
  }
  if (!answered && known) {
    // What did answer is newer than what was known; the rest stays.
    if (headOutput === null) Object.assign(result, { firstUserMessage: known.firstUserMessage, cwd: known.cwd });
    if (tailOutput === null) {
      const { lastUserMessage, lastAssistantMessage, lastTimestamp } = known;
      Object.assign(result, { lastUserMessage, lastAssistantMessage, lastTimestamp });
    }
    if (count === null) result.messageCount = known.messageCount;
  }
  // Also a part of it: the next look may get no answer at all.
  lastTranscriptInfo.set(jsonlPath, result);
  return result;
};

// Cache for closed VS Code sessions scan
let cachedClosedVSCode: ClaudeSession[] | null = null;
// Every VS Code / Desktop entrypoint seen, by session id, never cleared: a
// session's entrypoint does not change. The two caches above and below can
// both miss a session that just exited — the closed scan skipped it while it
// ran, and active detection drops it once it stops — and a Desktop row
// selected in that window must still open in Desktop.
const knownTranscriptOnlyEntrypoints = new Map<string, string>();
let closedVSCodeTimestamp = 0;
const CLOSED_VSCODE_CACHE_TTL_MS = 30000; // 30s — less frequent than active detection

/**
 * Scan ~/.claude/projects/ for closed VS Code and Claude Desktop sessions —
 * the entrypoints that never reach history.jsonl.
 * Reads first 4KB of each JSONL to check entrypoint, then both its ends
 * to extract first/last user prompt (shared algorithm with loadLastAssistantResponses).
 * A transcript whose first line outgrows 4KB (a pasted image) has no
 * entrypoint in that slice; those few are asked with `grep -m1` instead.
 *
 * Uses hooks index (vscode-sessions.jsonl) to skip already-known files.
 * Skips active sessions (caller should filter by activeMap).
 *
 * Benchmark: ~50ms for 218 files (4KB read per file).
 */
export const scanClosedVSCodeSessions = async (
  activeSessionIds: Set<string>,
  vsCodeIndex: Map<string, string>,
): Promise<ClaudeSession[]> => {
  const now = Date.now();
  if (cachedClosedVSCode && (now - closedVSCodeTimestamp) < CLOSED_VSCODE_CACHE_TTL_MS) {
    return cachedClosedVSCode.filter(s => !activeSessionIds.has(s.sessionId));
  }

  const execPromise = (cmd: string) => shellAnswer(cmd, 5000);

  const claudeDir = path.join(os.homedir(), '.claude', 'projects');
  if (!fs.existsSync(claudeDir)) return [];

  // Phase 1: Identify VS Code / Claude Desktop session files
  // Use hooks index for known sessions, scan remaining files
  const vsCodeFiles: { sessionId: string; cwd: string; jsonlPath: string; entrypoint: string }[] = [];
  const unsniffed: { sessionId: string; jsonlPath: string }[] = [];

  // Add known sessions from hooks index
  for (const [sessionId, cwd] of vsCodeIndex) {
    if (activeSessionIds.has(sessionId)) continue;
    const encodedProject = cwd.replace(/[^a-zA-Z0-9-]/g, '-');
    const jsonlPath = path.join(claudeDir, encodedProject, `${sessionId}.jsonl`);
    if (fs.existsSync(jsonlPath)) {
      vsCodeFiles.push({ sessionId, cwd, jsonlPath, entrypoint: 'claude-vscode' });
    }
  }

  // Scan remaining JSONL files not in hooks index
  const knownIds = new Set(vsCodeIndex.keys());
  const dirs = fs.readdirSync(claudeDir);
  for (const dir of dirs) {
    const dirPath = path.join(claudeDir, dir);
    try {
      if (!fs.statSync(dirPath).isDirectory()) continue;
    } catch { continue; }
    const files = fs.readdirSync(dirPath).filter(f => f.endsWith('.jsonl'));
    for (const f of files) {
      const sessionId = f.replace('.jsonl', '');
      if (knownIds.has(sessionId) || activeSessionIds.has(sessionId)) continue;
      // Read first 4KB to check entrypoint
      const filePath = path.join(dirPath, f);
      try {
        const fd = fs.openSync(filePath, 'r');
        let chunk: string;
        try {
          const buf = new Uint8Array(4096);
          const bytesRead = fs.readSync(fd, buf, 0, 4096, 0);
          chunk = Buffer.from(buf.buffer, 0, bytesRead).toString('utf-8');
        } finally {
          fs.closeSync(fd);
        }
        const entrypoint = entrypointIn(chunk);
        if (!entrypoint) {
          unsniffed.push({ sessionId, jsonlPath: filePath });
        } else if (isTranscriptOnlyEntrypoint(entrypoint)) {
          // cwd will be read from JSONL content (directory name decode is lossy)
          vsCodeFiles.push({ sessionId, cwd: '', jsonlPath: filePath, entrypoint });
        }
      } catch {}
    }
  }
  await runInBatches(unsniffed, 25, async ({ sessionId, jsonlPath }) => {
    const found = await execPromise(`grep -m1 -o '"entrypoint": *"[^"]*"' "${jsonlPath}"`);
    // Not answered: what it was before, since a session's entrypoint does not change.
    const entrypoint = found === null ? knownTranscriptOnlyEntrypoints.get(sessionId) : entrypointIn(found);
    if (isTranscriptOnlyEntrypoint(entrypoint)) {
      vsCodeFiles.push({ sessionId, cwd: '', jsonlPath, entrypoint });
    }
  });

  // Phase 2: Read first/last prompt + assistant for each session (parallel)
  // Uses readVSCodeSessionFromJSONL (shared with active session detection)
  const sessions: ClaudeSession[] = [];
  const promises = vsCodeFiles.map(async ({ sessionId, cwd, jsonlPath, entrypoint }) => {
    // For scanned files (not from hooks index), pass jsonlPath directly to avoid lossy cwd decode
    const useJsonlPath = !vsCodeIndex.has(sessionId);
    const info = await readVSCodeSessionFromJSONL(
      sessionId, useJsonlPath ? jsonlPath : cwd, useJsonlPath,
    );
    // Use actual cwd from JSONL content, fall back to hooks index cwd
    const actualCwd = info.cwd || cwd;
    sessions.push({
      sessionId,
      project: actualCwd,
      projectName: path.basename(actualCwd) || actualCwd,
      firstUserMessage: info.firstUserMessage,
      lastUserMessage: info.lastUserMessage,
      lastAssistantMessage: info.lastAssistantMessage,
      lastTimestamp: info.lastTimestamp,
      messageCount: info.messageCount,
      isActive: false,
      entrypoint,
    });
  });

  await Promise.all(promises);
  sessions.sort((a, b) => b.lastTimestamp - a.lastTimestamp);

  cachedClosedVSCode = sessions;
  for (const s of sessions) knownTranscriptOnlyEntrypoints.set(s.sessionId, s.entrypoint as string);
  closedVSCodeTimestamp = Date.now();
  return sessions.filter(s => !activeSessionIds.has(s.sessionId));
};

/**
 * The row for a running CLI session that history.jsonl does not list (#149):
 * its registration, plus whatever its transcript already holds. Measured on
 * Claude Code 2.1.329: `/branch` rewrites `sessions/<pid>.json` in place to
 * the child's id and writes the child a transcript (a copy of the parent's,
 * with its own `custom-title`), but logs the `/branch` line under the PARENT
 * — so the child has no history entry until its first prompt. `/clear` and a
 * session nothing has been typed into look the same: a registered id with no
 * history. Such a session used to be guessed onto a same-cwd row, which put
 * the live dot on the parent (or on an unrelated session) and left the
 * running process with no row of its own.
 *
 * The time is the later of the transcript's last record and the
 * registration's last write: a /branch child's transcript ends with records
 * copied from the parent, while the branch itself happened just now.
 */
const rowFromRegistration = async (
  reg: RegisteredSession & {
    pid: number;
    entrypoint: string;
    startedAt?: number;
    updatedAt?: number;
  },
  account: CodevAccount,
): Promise<ClaudeSession> => {
  const base = sessionFromRegistration(reg, account);
  // The shared resolver (#171): the cwd's own slug first, then any slug.
  const transcript = locateTranscript([account.dir], reg.cwd, reg.sessionId, {
    scanAllSlugs: sharedTranscriptIndex(),
  });
  const info = transcript
    ? await readVSCodeSessionFromJSONL(
        reg.sessionId,
        transcript.path,
        true,
        undefined,
        // The row's count is `promptCount` (below), so the transcript's is
        // not read: this runs for every background session (never in
        // history) on every detection.
        false,
      )
    : null;
  const num = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return {
    sessionId: base.sessionId,
    project: base.project,
    projectName: path.basename(base.project) || base.project,
    firstUserMessage: info?.firstUserMessage ?? '',
    lastUserMessage: info?.lastUserMessage ?? '',
    lastAssistantMessage: info?.lastAssistantMessage ?? '',
    lastTimestamp:
      Math.max(info?.lastTimestamp ?? 0, num(reg.updatedAt)) ||
      num(reg.startedAt),
    // The list's unit: prompts in history, which is none yet (the CLI says
    // promptCount 0 too). The transcript's count of user records is another
    // unit, 10x larger on a long transcript (tool results are user records),
    // and a /branch child's whole-chain count is #142 C2.
    messageCount: base.promptCount,
    isActive: true,
    activePid: reg.pid,
    entrypoint: reg.entrypoint,
    accountLabel: base.accountLabel,
    accountDir: base.accountDir,
    accountConfigDirEnv: base.accountConfigDirEnv,
    accountIsAnchor: base.accountIsAnchor,
    fromRegistration: true,
  };
};

const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const detectActiveSessions = (): Promise<ActiveSessionResult> => {
  if (cachedActiveMap && Date.now() - activeCacheTimestamp < ACTIVE_CACHE_TTL_MS) {
    return Promise.resolve({
      activeMap: cachedActiveMap,
      vscodeSessions: cachedVSCodeSessions || [],
      entrypoints: cachedEntrypoints || new Map(),
      lookedAt: cachedLookedAt,
      ...(cachedIncomplete ? { incomplete: true as const } : {}),
    });
  }
  if (activeLook) return activeLook;
  const look = lookForActiveSessions().finally(() => {
    if (activeLook === look) activeLook = null;
  });
  activeLook = look;
  return look;
};

const lookForActiveSessions = async (): Promise<ActiveSessionResult> => {
  const lookedAt = Date.now();
  const activeMap = new Map<string, number>();
  // Pids whose registration named a session we know: exact, not guessed.
  const exactPids = new Set<number>();
  const entrypoints = new Map<string, string>();
  const vscodeSessions: ClaudeSession[] = [];
  const vscodeReadPromises: Promise<void>[] = [];
  // Ids already given a row from their registration: two processes can hold
  // one id (a resumed copy), and two rows with one id collide as React keys.
  const rowFromRegistrationIds = new Set<string>();

  let failed = false;
  /** One transcript that cannot be read costs its row the text, not the whole look. */
  const unreadable = (sessionId: string) => (err: unknown) => {
    console.error('[detect-active] cannot read the transcript of', sessionId, err);
    return { firstUserMessage: '', lastUserMessage: '', lastAssistantMessage: '', lastTimestamp: 0, messageCount: 0, cwd: '' };
  };

  try {
    // Primary: read ~/.claude/sessions/<PID>.json for direct PID → sessionId mapping.
    // These files are created on session start and deleted on session exit.
    // Claude Code also runs concurrentSessionCleanup() to remove stale files.
    // Every id history knows, not only the newest 500: a running session
    // resumed from further back is still exact, not "unknown".
    const historyIds = new Set(
      readClaudeSessions(Number.MAX_SAFE_INTEGER).map((s) => s.sessionId),
    );
    // Which registered processes run: the rule the live report and the
    // `codev session` CLI use (#175) — the pid runs AND is the process that
    // wrote the file — asked of one `ps` for every registered pid. When `ps`
    // cannot answer, fall back to "the pid exists" (what this used before)
    // rather than reporting every session stopped.
    const registeredPids: number[] = [];
    for (const account of getScannableAccounts()) {
      try {
        for (const f of fs.readdirSync(path.join(account.dir, 'sessions'))) {
          if (/^\d+\.json$/.test(f)) registeredPids.push(Number(f.slice(0, -5)));
        }
      } catch {
        // no sessions/ dir for this account
      }
    }
    const running = await runningCheck(registeredPids);
    if (!running && registeredPids.length > 0) {
      console.warn('[detect-active] process listing failed; using pid existence');
    }
    const isRunning = (pid: number, file: { procStart?: unknown; startedAt?: unknown }): boolean => {
      if (running) {
        return running({
          pid,
          procStart: typeof file.procStart === 'string' ? file.procStart : '',
          startedAt: typeof file.startedAt === 'number' ? file.startedAt : 0,
        });
      }
      return pidExists(pid);
    };

    // Multi-account: scan every configured account's sessions/ dir for PID files.
    let anySessionsDir = false;
    for (const account of getScannableAccounts()) {
      const sessionsDir = path.join(account.dir, 'sessions');
      if (!fs.existsSync(sessionsDir)) continue;
      anySessionsDir = true;
      let files: string[];
      try {
        files = fs.readdirSync(sessionsDir).filter(f => /^\d+\.json$/.test(f));
      } catch (err) {
        // The other accounts' sessions are still worth knowing.
        console.error('[detect-active] cannot read', sessionsDir, err);
        failed = true;
        continue;
      }

      for (const file of files) {
        try {
          const content = fs.readFileSync(path.join(sessionsDir, file), 'utf-8');
          const data = JSON.parse(content);
          const pid = data.pid as number;
          const sessionId = data.sessionId as string;
          const cwd = data.cwd as string;
          const entrypoint = (data.entrypoint as string) || 'cli';
          if (!pid || !sessionId) continue;
          // The file is named after its process. A body naming another pid
          // is corrupt or not Claude Code's, and would hand that live process
          // to this session (measured: all 50 real files on one machine match).
          if (pid !== Number(file.slice(0, -'.json'.length))) {
            console.log(`[detect-active] ${file} names pid ${pid}, skipping`);
            continue;
          }

          // Is this file's process the one running under the pid now?
          if (!isRunning(pid, data)) {
            console.log(`[detect-active] PID ${pid} (${sessionId}) not running, skipping`);
            continue;
          }

          entrypoints.set(sessionId, entrypoint);

          if (isTranscriptOnlyEntrypoint(entrypoint)) {
            knownTranscriptOnlyEntrypoints.set(sessionId, entrypoint);
            // VS Code / Claude Desktop sessions: not in history.jsonl, add directly.
            // A Desktop session used to fall into the CLI branch below, whose
            // cwd guess handed its pid to an unrelated closed CLI session.
            activeMap.set(sessionId, pid);
            exactPids.add(pid);
            // Queue the read of its transcript
            const startedAt = data.startedAt;
            vscodeReadPromises.push(
              readVSCodeSessionFromJSONL(
                sessionId, cwd, false, getProjectsDir(account.dir),
              ).catch(unreadable(sessionId)).then((info) => {
                vscodeSessions.push({
                  sessionId,
                  project: cwd || '',
                  projectName: path.basename(cwd || '') || cwd || '',
                  firstUserMessage: info.firstUserMessage,
                  lastUserMessage: info.lastUserMessage,
                  lastAssistantMessage: info.lastAssistantMessage,
                  lastTimestamp: info.lastTimestamp || startedAt || 0,
                  messageCount: info.messageCount,
                  isActive: true,
                  activePid: pid,
                  entrypoint,
                });
              })
            );
          } else {
            // CLI sessions. The registration names the session exactly,
            // whether or not history has a prompt for it yet.
            if (historyIds.has(sessionId)) {
              activeMap.set(sessionId, pid);
              exactPids.add(pid);
            } else if (!rowFromRegistrationIds.has(sessionId)) {
              // Not in history (#149): a /branch child, a /clear, or nothing
              // typed yet. It gets a row of its own, built from the
              // registration and transcript, and its pid stays exact — the
              // switch matches by tty first for an exact pid (#142 C0).
              rowFromRegistrationIds.add(sessionId);
              activeMap.set(sessionId, pid);
              exactPids.add(pid);
              vscodeReadPromises.push(
                rowFromRegistration(
                  {
                    sessionId,
                    cwd: cwd || '',
                    accountLabel: account.label,
                    accountDir: account.dir,
                    pid,
                    entrypoint,
                    startedAt: data.startedAt,
                    updatedAt: data.updatedAt,
                  },
                  account,
                ).then(
                  (row) => {
                    vscodeSessions.push(row);
                  },
                  (err) => console.error('[detect-active] no row for', sessionId, err),
                ),
              );
            }
          }
        } catch (err) {
          console.error(`[detect-active] Error processing session file ${file}:`, err);
        }
      }
    }

    // Read VS Code session JSONLs in parallel
    if (vscodeReadPromises.length > 0) {
      await Promise.all(vscodeReadPromises);
    }

    // Fallback: if no account had a sessions/ dir (old Claude Code versions)
    if (!anySessionsDir && !(await detectActiveSessionsLegacy(activeMap, exactPids))) failed = true;
  } catch (err) {
    failed = true;
    console.error('[detect-active] Error in detectActiveSessions:', err);
  }

  // Half a look would show running sessions as stopped (and a stopped one can
  // be resumed a second time): the last whole one stands, less what has ended,
  // and with what this one did find. A process that named its session now runs
  // that one: after a /clear or /branch it is another than before.
  if (failed && lastGoodActive) {
    console.warn('[detect-active] no answer; keeping the last one');
    const { guessed, ...last } = lastGoodActive;
    const kept = new Map([...last.activeMap].filter(([, pid]) => pidExists(pid) && !exactPids.has(pid)));
    const keptPids = new Set(kept.values());
    // A guess by the folder says less than what was known of that process or session.
    const found = [...activeMap].filter(([id, pid]) => exactPids.has(pid) || (!keptPids.has(pid) && !kept.has(id)));
    cachedActiveMap = new Map([...kept, ...found]);
    cachedGuessedPids = new Set([...guessed, ...found.map(([, pid]) => pid)].filter((pid) => !exactPids.has(pid)));
    const rows = new Map([...last.vscodeSessions, ...vscodeSessions].map((s) => [s.sessionId, s]));
    cachedVSCodeSessions = [...rows.values()].filter((s) => cachedActiveMap?.has(s.sessionId));
    cachedEntrypoints = new Map([...last.entrypoints, ...entrypoints]);
    cachedLookedAt = lookedAt;
    cachedIncomplete = true; // what began since is not in it
    activeCacheTimestamp = Date.now();
    return { activeMap: cachedActiveMap, vscodeSessions: cachedVSCodeSessions, entrypoints: cachedEntrypoints, lookedAt, incomplete: true };
  }
  if (failed) return { activeMap, vscodeSessions, entrypoints, incomplete: true };

  cachedActiveMap = activeMap;
  // A resumed session that runs needs no guard any more: closed again, it can
  // be opened again.
  for (const [id, pid] of activeMap) if (exactPids.has(pid)) resumeGuard.seen(id);
  // Whatever the legacy cwd scan attached is a guess by construction; a
  // registration (in history or not), or a `--resume <id>` on the command
  // line, is exact.
  cachedGuessedPids = new Set(
    [...activeMap.values()].filter((pid) => !exactPids.has(pid)),
  );
  cachedVSCodeSessions = vscodeSessions;
  cachedEntrypoints = entrypoints;
  cachedIncomplete = false;
  cachedLookedAt = lookedAt;
  // From its end: under load one look can take longer than the cache lasts.
  activeCacheTimestamp = Date.now();
  lastGoodActive = { activeMap, vscodeSessions, entrypoints, guessed: cachedGuessedPids };
  return { activeMap, vscodeSessions, entrypoints, lookedAt };
};

/**
 * Legacy detection for old Claude Code versions without ~/.claude/sessions/.
 * Uses ps aux (the live view's session rule, then `--resume <id>` from the
 * arguments), lsof for cwd matching. False when one of them gave no answer:
 * `activeMap` is then not the whole truth.
 */
const detectActiveSessionsLegacy = async (
  activeMap: Map<string, number>,
  exactPids: Set<number>,
): Promise<boolean> => {
  const execPromise = (cmd: string) => shellAnswer(cmd, 3000);

  const claimedSessionIds = new Set<string>();

  const output = await execPromise(
    'ps aux | grep -E "[c]laude" | grep -v "Claude.app" | grep -v "claude-history" | grep -v "ClaudeHistory"'
  );
  if (output === null) return false;
  if (!output) return true;

  const cwdProcesses: { pid: number; line: string }[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.trim().split(/\s+/);
    const pid = parseInt(parts[1], 10);
    if (!pid) continue;

    // `ps aux` columns: USER PID %CPU %MEM VSZ RSS TT STAT STARTED TIME, then
    // the command. The live view's rule decides what is a session at all —
    // a `-p` one-shot whose prompt happens to mention `--resume <id>` is not
    // one, and must not become an exact pid for the switch.
    const args = parts.slice(10).join(' ');
    if (!isSessionArgs(args)) continue;

    const resumed = sessionIdFromArgs(args);
    if (resumed) {
      // The command line names the session: as exact as a registration.
      activeMap.set(resumed, pid);
      exactPids.add(pid);
      claimedSessionIds.add(resumed);
      continue;
    }

    cwdProcesses.push({ pid, line });
  }

  const allSessions = readClaudeSessions(500);
  let whole = true;
  for (const { pid } of cwdProcesses) {
    const cwdOutput = await execPromise(`lsof -p ${pid} -Fn 2>/dev/null | grep "^n/" | head -1`);
    if (cwdOutput === null) {
      whole = false;
      continue;
    }
    const cwdMatch = cwdOutput.match(/^n(.+)$/m);
    if (cwdMatch) {
      const cwd = cwdMatch[1];
      // A background session is never the program in a terminal's folder.
      const match = allSessions.find((s) => s.project === cwd && !s.fromBackgroundJob && !claimedSessionIds.has(s.sessionId));
      if (match) {
        activeMap.set(match.sessionId, pid);
        claimedSessionIds.add(match.sessionId);
      }
    }
  }
  return whole;
};

const memoryArgFor = (
  account: CodevAccount | undefined,
  projectPath: string,
): string => sharedMemoryArgFor(account, getAnchorDir(), projectPath);

/**
 * codev multi-account: look up which account a session belongs to (via the
 * cached session list, which tags each session with its config dir) and return
 * the CLAUDE_CONFIG_DIR to prefix at resume — null for the anchor account —
 * together with the account itself, which the memory redirect above needs.
 */
const resumeAccountFor = (
  sessionId: string,
  accountLabel?: string,
): { configDirEnv: string | null; account?: CodevAccount } => {
  const s = readClaudeSessions(Number.MAX_SAFE_INTEGER).find(
    (x) => x.sessionId === sessionId,
  );
  if (s) {
    // The config dir still comes from the session record, which is the
    // authority; the account rides along from the SAME lookup so the two
    // cannot disagree about which identity this resume belongs to.
    return {
      configDirEnv: s.accountConfigDirEnv,
      account: s.accountLabel ? findAccountByLabel(s.accountLabel) : undefined,
    };
  }
  // Not in any history (a /branch child, a pruned history): trust the label
  // a saved list captured, or the resume lands under the anchor account and
  // never finds its transcript. Strict lookup — a label no account carries
  // (renamed, removed) is rejected by the launch paths before they get here.
  const account = accountLabel ? findAccountByLabel(accountLabel) : undefined;
  return { configDirEnv: account ? account.configDirEnv : null, account };
};

const getResumeConfigDirEnv = (
  sessionId: string,
  accountLabel?: string,
): string | null => resumeAccountFor(sessionId, accountLabel).configDirEnv;

/** The account with exactly this label, or undefined — never a fallback. */
export const findAccountByLabel = (label: string): CodevAccount | undefined =>
  getAccounts().find((a) => a.label === label);

/**
 * May a stored project path be resumed in? The launchers quote the path
 * themselves (`cdAndResume`, `escapeAppleScript`); this is a second check for
 * paths out of the saved-list file and history.jsonl, plain files that a user
 * or a stray tool can edit: none with a quote, a backslash, `$`, a backtick or
 * a line break, which real project paths hardly ever contain. A folder picked
 * from the disk (`launchNewClaudeSession`) does not need it.
 * An EMPTY path is not this function's concern: switching to a running
 * session never embeds it (iTerm2 matches by tty), and the launch paths that
 * do need one already check existence.
 */
export const isSafeLaunchPath = (p: unknown): p is string =>
  typeof p === 'string' && !/["\\$`\n\r\u0000]/.test(p);

/**
 * Build the resume command under the session's own account: an explicit
 * CLAUDE_CONFIG_DIR for a non-default account, the variable unset for the
 * anchor (`formatResumeCommand` spells both).
 */
const buildResumeCommand = async (
  sessionId: string,
  accountLabel: string | undefined,
  // Required, not optional: the memory redirect below is per project, and a
  // call site that forgot to pass it must be a type error rather than a
  // session that silently keeps writing to the wrong memory directory.
  projectPath: string,
  // Timing log only: this is where a resume's account is decided, so this
  // is where the log learns it (it can differ from the label passed in).
  timing?: SwitchTiming,
): Promise<{ command: string; codexUnsure: boolean }> => {
  const { configDirEnv: configDir, account } = resumeAccountFor(
    sessionId,
    accountLabel,
  );
  timing?.set({ account: account?.label ?? null });
  // The Codex account is chosen again at resume, by the same rule as a
  // launch: an explicit `--codex` given at the original launch is not
  // remembered (docs/codex-accounts-design.md §5).
  const codex = await askCodexHomeForLaunch(account?.label, projectPath);
  return {
    // The command itself is spelled in ONE place, shared with the CLI.
    command: formatResumeCommand(
      sessionId,
      configDir,
      memoryArgFor(account, projectPath),
      codex.home,
    ),
    codexUnsure: !!codex.unsure,
  };
};

/** When that was last said: git can be broken as a whole, and "Reopen N" starts many. */
let codexUnsureSaidAt = -Infinity;
const sayCodexUnsure = (projectPath: string): void => {
  const late = Date.now() - codexUnsureSaidAt > 60_000;
  codexUnsureSaidAt = Date.now();
  noteSwitchNotice(
    codexUnsureMessage(path.basename(projectPath)),
    late ? { late } : undefined,
  );
};

/** The command for a start CodeV makes now. When its Codex account is a guess, the person is told. */
const resumeCommandToStart = async (
  ...args: Parameters<typeof buildResumeCommand>
): Promise<string> => {
  const { command, codexUnsure } = await buildResumeCommand(...args);
  if (codexUnsure) sayCodexUnsure(args[2]);
  return command;
};

/**
 * The registration of `pid` when it is a background session's (`claude
 * --bg`) and names this session; null otherwise. Read from the file, not a
 * cache: two small reads, and a background process is never in a tab, so
 * the answer must not depend on how old a detection is.
 */
export const backgroundRegistrationOf = (
  sessionId: string,
  pid: number,
): Registration | null =>
  readRegistrations(getScannableAccounts(), pid).find(
    (r) => r.sessionId === sessionId && isBackgroundKind(r.kind),
  ) ?? null;

/** `claude attach <id>` under the registration's own account; null without a usable id. */
export const backgroundAttachCommand = (reg: Registration): string | null => {
  const id = attachIdOf(reg);
  if (!id) return null;
  const account = getAccounts().find((a) => a.dir === reg.accountDir);
  return formatAttachCommand(id, account ? account.configDirEnv : null);
};

/**
 * Bring forward the tab of a `claude attach` viewer of this background
 * session, if one runs. By the viewer's tty only — no title, no cwd: those
 * would find some other session's tab. The answer tells "no viewer runs"
 * (one may be opened) from "one runs, or may, but its tab was not reached"
 * (opening another would make two).
 */
const switchToAttachViewer = async (
  sessionId: string,
  projectPath: string,
): Promise<ViewerSwitch> => {
  let viewer: ReturnType<typeof viewerOf>;
  try {
    viewer = viewerOf((await collectLiveSessions()).live, sessionId);
  } catch {
    return 'unreachable'; // could not look: one may be open
  }
  if (viewer === 'unknown') return 'unreachable';
  if (viewer === 'none') return 'none';
  return switchToTabOf(viewer.pid, projectPath);
};

/**
 * Bring forward the terminal tab a program runs in, by its process and tty
 * and nothing else: an attach viewer, a Codex TUI.
 */
export const switchToTabOf = async (
  pid: number,
  projectPath: string,
): Promise<Exclude<ViewerSwitch, 'none'>> => {
  const { terminal } = await resolveSwitchTerminal(pid);
  const driven = drivenTerminal(terminal);
  if (driven) {
    const result = await driven.switchTo(pid);
    console.log(`[switch] pid ${pid} in ${terminal}: ${result.kind}`);
    if (result.kind === 'switched') return 'switched';
    return result.found ? { message: result.message } : 'unreachable';
  }
  if (terminal === 'cmux') {
    // The tree first: a process that still has its tty after that had it all
    // along. The other way round, its tab could close and a new one get the tty.
    const { out } = await askCmux(CMUX_TREE);
    const tty = out ? await ttyOf(pid) : null;
    const at = tty && findCmuxSurfaceByTty(out, tty);
    const error = at && (await showCmuxSurface(at)).error;
    console.log(`[switch] pid ${pid} in cmux: ${!at ? 'not found' : error ? 'not shown' : 'switched'}`);
    if (!at) return 'unreachable';
    if (!error) return 'switched';
    // Its tab is there, so it needs no second one.
    return { message: error.killed ? switchKilledMessage('cmux') : CMUX_NOT_SHOWN_MESSAGE };
  }
  const script =
    terminal === 'ghostty'
      ? buildGhosttySwitchScript(pid, undefined, 'tty-first', projectPath, false)
      : terminal === 'iterm2'
        ? buildITerm2SwitchScript(pid, undefined, 'tty-first')
        : terminal === 'terminal'
          ? buildTerminalAppSwitchScript(pid, undefined, 'tty-first')
          : null;
  if (!script) {
    console.log(`[switch] pid ${pid} runs in ${terminal}, which this cannot switch to`);
    return 'unreachable';
  }
  const { execFile } = require('child_process');
  const out = await new Promise<string>((resolve) => {
    execFile(
      'osascript',
      ['-e', script],
      // The same allowance as the session's own switch in that terminal.
      { encoding: 'utf-8', timeout: scriptTimeoutS(terminal, 'switch') * 1000 },
      (error: any, stdout: string) => {
        noteSwitchKilled(error, terminal);
        resolve(error ? '' : stdout || '');
      },
    );
  });
  const found = splitSwitchOutput(out).result === 'found-by-tty';
  console.log(`[switch] pid ${pid} in ${terminal}: ${found ? 'switched' : 'not found'}`);
  return found ? 'switched' : 'unreachable';
};

/**
 * The OS effects of a background session's switch, behind one object so the
 * tests can replace them (the clipboard is the user's, osascript drives real
 * terminals).
 */
export const backgroundSwitchDeps = {
  copy: (text: string): void => {
    const { execFileSync } = require('child_process');
    execFileSync('pbcopy', { input: text });
  },
  switchToViewer: (sessionId: string, projectPath: string): Promise<ViewerSwitch> =>
    switchToAttachViewer(sessionId, projectPath),
  /** Run the attach command in a new tab of the launch terminal. */
  launch: (command: string, cwd: string, app: string, mode: string): Promise<void> =>
    runCommandInTerminal(cdAndResume(cwd, command), command, cwd, app, mode),
};

/** One new viewer per session at a time (background-session.ts). */
const viewerOpens = new ViewerOpenGuard(() => Date.now());

/**
 * `ps -o tty= -p <pid>`, raw: `ttys004`, `??` for a process with no
 * controlling terminal, '' when it is gone or `ps` failed. Replaceable so
 * the tests need no real process.
 */
export const terminalGoneSwitchDeps = {
  psTty: (pid: number, timeoutMs = 2000): Promise<string> =>
    new Promise((resolve) => {
      const { execFile } = require('child_process');
      execFile(
        'ps',
        ['-o', 'tty=', '-p', String(pid)],
        { encoding: 'utf-8', timeout: timeoutMs },
        (err: unknown, stdout: string) => resolve(err ? '' : stdout || ''),
      );
    }),
};

/**
 * The tty of a process (`ttys004`), or null: it has none, or `ps` could not
 * say. Without it a switch gives up, so it may take as long as a cmux command.
 */
const ttyOf = async (pid: number): Promise<string | null> => {
  const tty = (await terminalGoneSwitchDeps.psTty(pid, scriptTimeoutS('cmux') * 1000)).trim();
  return tty && tty !== '??' ? tty : null;
};

/** The registration of `pid` when it names this session; after a `/branch` the same process has another one. */
const registrationOf = (sessionId: string, pid: number): Registration | undefined =>
  readRegistrations(getScannableAccounts(), pid).find((r) => r.sessionId === sessionId);

/**
 * True when `pid` is this terminal session's registered process and that
 * process has lost its terminal (#94: the tab was closed, the process lives
 * on with tty `??`). The rule is the live report's (`isTerminalGone`). Only
 * an exact `??` counts: a gone process or a failed `ps` prints nothing, and
 * then the switch runs as before. The process must also be the one the file
 * describes (the shared `isLive` rule, #175): a later process holding a
 * reused pid is not this session's.
 */
export const terminalGoneRegistrationOf = async (
  sessionId: string,
  pid: number,
): Promise<boolean> => {
  const reg = registrationOf(sessionId, pid);
  if (!reg) return false;
  const shape = {
    registered: true,
    entrypoint: reg.entrypoint || 'cli',
    background: isBackgroundKind(reg.kind),
  };
  // VS Code, Desktop and background sessions never qualify: no `ps` for them.
  if (!isTerminalGone({ ...shape, tty: null })) return false;
  if ((await terminalGoneSwitchDeps.psTty(pid)).trim() !== '??') return false;
  // Only a `??` pays for this second `ps`. Unanswered → not proven: switch as before.
  const running = await runningCheck([pid]);
  return !!running && running(reg);
};

export type AttachBackgroundResult =
  | { ok: true; command: string }
  | { ok: false; reason: 'not-background' | 'no-attach-id' | 'launch-failed' | 'opening'; message: string };

/**
 * Attach a running background session in a NEW tab (or window, per the
 * launch setting) of the configured terminal: `claude attach <id>`, the
 * same launcher a resume uses, so Ghostty gets a tab in the running copy
 * (`new tab … with configuration`). The session must still be a background
 * process under `pid` — checked here, not trusted from the renderer.
 */
export const attachBackgroundSession = async (
  sessionId: string,
  pid: number,
  terminalApp: string,
  terminalMode: string,
): Promise<AttachBackgroundResult> => {
  const bg = backgroundRegistrationOf(sessionId, pid);
  const running = bg ? await runningCheck([pid]) : null;
  if (!bg || (running && !running(bg))) {
    return {
      ok: false,
      reason: 'not-background',
      message: 'That session is no longer running in the background; nothing was opened.',
    };
  }
  const command = backgroundAttachCommand(bg);
  if (!command) {
    return { ok: false, reason: 'no-attach-id', message: 'Its registration names no id to attach to.' };
  }
  // Start where the session works; its own cwd, or home when that cannot be
  // embedded in the launch strings (isSafeLaunchPath).
  const cwd = bg.cwd && isSafeLaunchPath(bg.cwd) && fs.existsSync(bg.cwd) ? bg.cwd : os.homedir();
  // The launchers that know no terminal (VS Code, CodeV's own Term tab) are
  // not where a person attaches: those fall back to iTerm2, as a resume does.
  const app = takesAttachCommand(terminalApp) ? terminalApp : 'iterm2';
  if (!viewerOpens.claim(sessionId)) {
    return { ok: false, reason: 'opening', message: VIEWER_OPENING_MESSAGE };
  }
  try {
    await backgroundSwitchDeps.launch(command, cwd, app, terminalMode);
    viewerOpens.launched(sessionId);
    return { ok: true, command };
  } catch (err) {
    // A script killed by its timeout may still have opened the tab
    // (switchKilledMessage): keep the claim, so a second click cannot
    // open another. Any other failure opened nothing.
    if ((err as { killed?: unknown } | null)?.killed === true) viewerOpens.launched(sessionId);
    else viewerOpens.release(sessionId);
    return { ok: false, reason: 'launch-failed', message: `Could not open a tab: ${String(err)}` };
  }
};

/**
 * One resume of a stopped session at a time, whichever way it is asked for
 * (a row, a saved list, a reply): each starts a process that writes the
 * transcript. Measured on a busy Mac: three `claude --resume` of one session
 * within 7 s, because each launch took 5 to 9 s and nothing was on screen.
 * The guard is claimed before the first `await`, and holds while the launch
 * runs and until the new process has had time to register.
 */
/**
 * `claude --resume` alone took up to about 30 s to start at a load of 40 to 60
 * (background-reply.ts), and until it registers nothing shows that it runs.
 */
const RESUME_START_MS = 60_000;
const resumeGuard = new ViewerOpenGuard(() => Date.now(), RESUME_START_MS);

export const RESUME_OPENING_MESSAGE =
  'This session is being opened already; no second one was started. Its tab may take a while on a busy Mac.';

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The registered process that runs this session now, whatever the list on screen says. */
const runningPidOf = async (sessionId: string): Promise<number | undefined> => {
  const regs = readAllRegistrations(getScannableAccounts()).filter((r) => r.sessionId === sessionId);
  if (!regs.length) return undefined;
  // A listing of its own, as in `runningSessionIds`: one already under way can be
  // older than a session that has just registered, and would not have it.
  const check = await runningCheck(regs.map((r) => r.pid), (pids) =>
    readProcessesAsync(pids, undefined, { listing: runProcessListing }),
  );
  // Without a check `ps` did not answer.
  return regs.find((r) => (check ? check(r) : isAlive(r.pid)))?.pid;
};

/**
 * The process that runs this session now, for a switch that goes by it. The
 * one of the row (`listed`) comes first, since a session can run twice, with
 * a row for each. It does not count when its registration names another
 * session (after a `/branch` the same process goes on as that one), or when
 * it has none and was only guessed: without a registration its command line
 * must have named the session.
 */
const processOf = async (sessionId: string, listed?: number): Promise<number | undefined> => {
  const regs = listed ? readRegistrations(getScannableAccounts(), listed) : [];
  const exact = regs.length
    ? regs.some((r) => r.sessionId === sessionId)
    : !!listed && !isGuessedPid(listed) && isAlive(listed);
  return exact ? listed : runningPidOf(sessionId);
};

/**
 * Open a Claude Code session in the configured terminal: switch to it when it
 * runs, else resume it, once.
 */
export const openSession = async (...args: Parameters<typeof openSessionUnguarded>): Promise<void> => {
  const [sessionId, projectPath, isActive, activePid, terminalApp = 'iterm2', terminalMode, customTitle, accountLabel, timing, inTerminal = false] = args;
  const entrypoint = cachedEntrypoints?.get(sessionId) ?? knownTranscriptOnlyEntrypoints.get(sessionId);
  // Claude Desktop, a running VS Code session and CodeV's own Term tab show a
  // session by its id and start no second process for it.
  if (
    !isActive &&
    opensInDesktop(entrypoint, inTerminal) &&
    resumeGuard.opening(sessionId)
  ) {
    // But Desktop starts one for a session that is being resumed in a terminal.
    noteSwitchNotice(RESUME_OPENING_MESSAGE);
    return undefined;
  }
  if (
    (isActive && (activePid || entrypoint === 'claude-vscode')) ||
    opensInDesktop(entrypoint, inTerminal) ||
    terminalApp === 'codev'
  ) {
    return openSessionUnguarded(...args);
  }
  const goTo = (pid: number) =>
    openSessionUnguarded(sessionId, projectPath, true, pid, terminalApp, terminalMode, customTitle, accountLabel, timing);
  if (isActive || terminalApp === 'vscode') {
    // Said to run, with no process known: never a resume. And VS Code's
    // extension would resume a session that runs in a terminal; it opens one
    // tab for a session however often it is asked, so no guard is needed.
    const pid = await runningPidOf(sessionId);
    if (pid !== undefined) return goTo(pid);
    if (!isActive) return openSessionUnguarded(...args);
    noteSwitchNotice(switchMissedMessage(launchTerminalLabel(terminalApp, getCurrentIDEMode()), null));
    return undefined;
  }
  const mine = resumeGuard.claim(sessionId);
  try {
    // The row can be older than the process: then go there.
    const pid = await runningPidOf(sessionId);
    if (pid !== undefined) {
      if (mine) resumeGuard.launched(sessionId); // there will be no launch
      resumeGuard.seen(sessionId);
      return await goTo(pid);
    }
    if (!mine) {
      timing?.set({ branch: null });
      noteSwitchNotice(RESUME_OPENING_MESSAGE);
      return undefined;
    }
    noteSwitchNotice(`Opening in ${launchTerminalLabel(terminalApp)}…`, { progress: true });
    await openSessionUnguarded(...args);
    resumeGuard.launched(sessionId);
  } catch (err) {
    if (mine) endResume(sessionId, err);
    noteLaunchFailed(terminalApp, err);
    throw err;
  }
  return undefined;
};

/** The terminals driven by scripts say nothing of a failure but a timeout; the others have said it. */
const noteLaunchFailed = (terminalApp: string, err: unknown): void => {
  if (drivenTerminal(terminalApp)) return;
  const { killed, message } = (err ?? {}) as { killed?: unknown; message?: string };
  if (killed !== true) noteSwitchNotice(`Could not open a tab in ${launchTerminalLabel(terminalApp)}: ${(message ?? String(err)).split('\n')[0].slice(0, 200)}`, { late: true });
};

/** After a launch that failed: free at once, unless the tab may be there all the same. */
const endResume = (sessionId: string, err: unknown): void => {
  if ((err as { killed?: unknown } | null)?.killed === true) resumeGuard.launched(sessionId);
  else resumeGuard.release(sessionId);
};

const openSessionUnguarded = async (
  sessionId: string,
  projectPath: string,
  isActive: boolean,
  activePid?: number,
  terminalApp: string = 'iterm2',
  terminalMode: string = 'tab',
  customTitle?: string,
  accountLabel?: string,
  // Optional timing collector (switch-timing.ts). Absent for every caller
  // but the click path; every use is `timing?.…`, which never throws.
  timing?: SwitchTiming,
  // ⌘↩ / ⌘-click on a Claude Desktop row (issue #167): resume it in the
  // terminal like a closed CLI session instead of opening it in Desktop.
  // Never for a running session — Desktop's process would be a second
  // writer of the transcript (desktop-terminal-resume.ts).
  inTerminal = false,
): Promise<void> => {
  if (refusesTerminalResume(isActive, inTerminal)) {
    console.warn('[openSession] refusing a terminal resume of a running session:', sessionId);
    return;
  }
  // A background session (`claude --bg`) is in no terminal tab, so every
  // key a switch script could try — tty, title, cwd — can only find some
  // other session's tab. Go to its `claude attach` viewer, or open one
  // (background-session.ts).
  if (isActive && activePid) {
    const bg = backgroundRegistrationOf(sessionId, activePid);
    if (bg) {
      timing?.set({ terminal: 'background', branch: null });
      // A `claude attach` viewer open in a tab is where the session is
      // shown: go there, by that tab's tty and nothing else.
      const viewer = await backgroundSwitchDeps.switchToViewer(sessionId, projectPath);
      if (viewer === 'switched') {
        viewerOpens.release(sessionId); // it is up: closing it may be followed by a new one
        return;
      }
      if (typeof viewer === 'object') {
        noteSwitchNotice(viewer.message, { late: true });
        return;
      }
      // None is open: open one in the launch terminal. A launch terminal
      // that takes no command (VS Code, CodeV's own Term tab), a viewer
      // whose tab was not reached, or a failed launch: copy the command.
      let cut = false;
      if (viewer === 'none' && takesAttachCommand(terminalApp)) {
        const r = await attachBackgroundSession(sessionId, activePid, terminalApp, terminalMode);
        if (r.ok === true) {
          console.log(`[openSession] background session ${sessionId} (pid ${activePid}): opened an attach viewer`);
          return;
        }
        if (r.reason === 'opening' || r.reason === 'not-background') {
          noteSwitchNotice(r.message);
          return;
        }
        cut = viewerOpens.opening(sessionId);
      }
      // The launch was cut short and has said so ("may still be opening").
      if (cut) return;
      const command = backgroundAttachCommand(bg);
      let copied = false;
      if (command) {
        try {
          backgroundSwitchDeps.copy(command);
          copied = true;
        } catch {
          // The notice then says only what to do, not that it was copied.
        }
      }
      console.log(`[openSession] background session ${sessionId} (pid ${activePid}): no tab to switch to`);
      noteSwitchNotice(backgroundSwitchMessage(copied));
      return;
    }
    // A terminal session whose terminal is gone (#94) is in no tab either:
    // its tty prints `??`, which no tab has, and the title and cwd steps
    // would raise the first tab in its directory — another session's.
    if (await terminalGoneRegistrationOf(sessionId, activePid)) {
      timing?.set({ terminal: 'terminal-gone', branch: null });
      console.log(`[openSession] session ${sessionId} (pid ${activePid}): terminal closed, no tab to switch to`);
      noteSwitchNotice(TERMINAL_GONE_SWITCH_MESSAGE);
      return;
    }
  }

  let effectiveTerminal = terminalApp;

  // A resume of a session whose transcript Claude Code cleaned up but CodeV
  // archived: put the transcript back first, or `claude --resume` cannot
  // find it. A running session is switched to, never resumed. When the
  // restore fails, nothing is launched: `claude --resume` would only say
  // "No conversation found".
  if (!isActive) {
    const restoreError = archivedRestoreError(sessionId, projectPath, accountLabel);
    if (restoreError !== null) {
      noteSwitchNotice(archiveRestoreFailedMessage(restoreError));
      resumeGuard.release(sessionId); // nothing was launched
      return;
    }
  }

  // For active sessions, auto-detect which terminal they're running in
  if (isActive && activePid) {
    // A terminal the app already worked out for this very process is
    // reused; otherwise one process listing decides (terminal-detect.ts).
    const { terminal: detected, src } = await resolveSwitchTerminal(activePid);
    timing?.mark('detect');
    timing?.set({ detectSrc: src });
    if (detected !== 'unknown') {
      effectiveTerminal = detected;
      console.log(`[openSession] auto-detected terminal: ${detected} for pid ${activePid}`);
    }
  }
  timing?.set({ terminal: effectiveTerminal });

  // Check if this is an active VS Code session — switch via URI handler
  // Always pass projectPath so the correct VS Code window gets focused first
  const entrypoint =
    cachedEntrypoints?.get(sessionId) ?? knownTranscriptOnlyEntrypoints.get(sessionId);
  if (isActive && entrypoint === 'claude-vscode') {
    timing?.set({ terminal: 'vscode' });
    return showInItsIDE(sessionId, projectPath, activePid, timing);
  }
  // A Claude Desktop Code-tab session, running or not, opens in Desktop: its
  // deep link names the session, so sessions sharing a directory cannot be
  // confused, and Desktop starts the process itself for a closed one — the
  // way its own sidebar does. Resuming it in a terminal instead moved the
  // conversation out of Desktop — so only the explicit modifier does that.
  if (opensInDesktop(entrypoint, inTerminal)) {
    timing?.set({ terminal: 'claude-desktop', tool: 'open', branch: 'deep-link' });
    openSessionInClaudeDesktop(sessionId);
    return;
  }

  const driven = drivenTerminal(effectiveTerminal);
  if (driven) {
    return openSessionInDriven(driven, sessionId, projectPath, isActive, activePid, accountLabel, timing);
  }

  switch (effectiveTerminal) {
    case 'vscode':
      // Running after all (the row was older than its process), or in a
      // terminal nobody could name: only ever shown where it runs.
      if (isActive) return showInItsIDE(sessionId, projectPath, activePid, timing);
      // User selected VS Code as launch terminal — open project first, then resume
      timing?.set({ tool: 'open', branch: 'deep-link' });
      openSessionInVSCode(sessionId, projectPath);
      return;
    case 'codev':
      // Session is in CodeV's embedded terminal — notify renderer to switch to Term tab
      timing?.set({ tool: 'pty', branch: 'embedded' });
      openSessionInCodeV(sessionId);
      break;
    case 'cmux':
      return openSessionInCmux(
        sessionId,
        projectPath,
        isActive,
        activePid,
        customTitle,
        accountLabel,
        timing,
      );
    case 'ghostty':
      return openSessionInGhostty(
        sessionId,
        projectPath,
        isActive,
        activePid,
        terminalMode,
        customTitle,
        accountLabel,
        timing,
      );
    case 'terminal':
      return openSessionInTerminalApp(
        sessionId,
        projectPath,
        isActive,
        activePid,
        terminalMode,
        customTitle,
        accountLabel,
        timing,
      );
    case 'iterm2':
    default:
      return openSessionInITerm2(
        sessionId,
        projectPath,
        isActive,
        activePid,
        terminalMode,
        customTitle,
        accountLabel,
        timing,
      );
  }
};

/**
 * Open a Claude Code session in iTerm2
 * If the session is already active, switch to its tab
 * Otherwise, open a new tab and run claude --resume
 */
/**
 * Refresh session preview: reads the last 100 lines to extract both last user message
 * and last assistant message in a single read. Used by status handler for
 * real-time updates without duplicate file reads.
 */
export const refreshSessionPreview = async (
  sessions: { sessionId: string; project: string; accountDir?: string }[]
): Promise<Map<string, { lastUserMessage: string; lastAssistantMessage: string; lastTimestamp: number }>> => {
  const results = new Map<string, { lastUserMessage: string; lastAssistantMessage: string; lastTimestamp: number }>();
  const promises = sessions.map(async (session) => {
    const encodedProject = session.project.replace(/[^a-zA-Z0-9-]/g, '-');
    const jsonlPath = path.join(
      getProjectsDir(session.accountDir),
      encodedProject,
      `${session.sessionId}.jsonl`,
    );
    if (!fs.existsSync(jsonlPath)) return;

    // No answer: the row keeps what it shows.
    const output = await orNull(lastLines(jsonlPath, 100, 10 * 1024 * 1024));
    if (!output?.trim()) return;

    const lines = output.split('\n').filter(Boolean);
    const lastUserMessage = parseUserMessageFromLines(lines, true);
    const lastAssistantMessage = parseAssistantMessageFromLines(lines);
    // When the transcript last moved — what the row's time should say.
    const lastTimestamp = lastTimestampOfLines(lines);

    if (lastUserMessage || lastAssistantMessage) {
      results.set(session.sessionId, { lastUserMessage, lastAssistantMessage, lastTimestamp });
    }
  });

  await Promise.all(promises);
  return results;
};

/**
 * Callback for opening sessions in CodeV's embedded terminal.
 * Set by main.ts to avoid circular dependency.
 */
let codevTerminalCallback: ((sessionId: string) => void) | null = null;

export const setCodevTerminalCallback = (cb: (sessionId: string) => void) => {
  codevTerminalCallback = cb;
};

/**
 * Callback for launching a new claude session in CodeV's embedded terminal.
 * Set by main.ts — sends cd + claude command to the PTY, then switches to Term tab.
 */
let launchInCodevTerminalCallback: ((projectPath: string) => void) | null = null;

export const setLaunchInCodevTerminalCallback = (cb: (projectPath: string) => void) => {
  launchInCodevTerminalCallback = cb;
};

/**
 * Run a shell command in a terminal app (new tab or window).
 * Shared by session resume and new session launch.
 * For Ghostty: `claudeCmd` is the bare command (no cd), projectPath sets initial working directory.
 * For others: `fullCommand` is the full command string (cd + claude).
 */
// One script file per launch. A fixed name was fine while launches were one
// click apart; opening a saved list runs several a few hundred ms apart, and
// each callback deletes its file, so a shared name could delete the script
// osascript was about to read.
let launchScriptSeq = 0;
const launchScriptPath = (name: string): string =>
  path.join(os.tmpdir(), `codev-${name}-${process.pid}-${++launchScriptSeq}.scpt`);

export const runCommandInTerminal = (
  fullCommand: string,
  claudeCmd: string,
  projectPath: string,
  terminalApp: string = 'iterm2',
  terminalMode: string = 'tab',
  timing?: SwitchTiming,
): Promise<void> => {
  const exec = execLine;
  // One osascript launch as a promise: the script file is removed either
  // way, and an error REJECTS, so a caller that counts launches (`open N`)
  // learns about a failure instead of counting it as opened.
  const runOsascript = (
    tmpScript: string,
    script: string,
    label: string,
  ): Promise<void> => {
    // The launch scripts return nothing, so the branch is what was asked for.
    timing?.mark('script');
    timing?.set({
      tool: 'osascript',
      branch: terminalMode === 'window' ? 'new-window' : 'new-tab',
    });
    fs.writeFileSync(tmpScript, script);
    return new Promise<void>((resolve, reject) => {
      timing?.spawned();
      exec(
        `osascript ${tmpScript}`,
        { encoding: 'utf-8', timeout: 5000 },
        (error: any) => {
          timing?.exited(undefined, !!error?.killed);
          noteSwitchKilled(error, label, 'launch');
          try {
            fs.unlinkSync(tmpScript);
          } catch {}
          if (error) {
            console.error(`[runCommandInTerminal] ${label} error:`, error.message);
            reject(error);
          } else {
            resolve();
          }
        },
      );
    });
  };

  const driven = drivenTerminal(terminalApp);
  if (driven) {
    // With the `cd`, so that a folder that is gone stops the command.
    return driven.launch(projectPath, fullCommand).then(({ notShown }) => {
      if (notShown) noteSwitchNotice(notShown, { late: true });
    }, (err: Error & { killed?: boolean }) => {
      console.error(`[runCommandInTerminal] ${terminalApp} error:`, err.message);
      noteSwitchNotice(
        err.killed
          ? `${driven.label} did not confirm the new tab (${err.message}). The session may still be opening — check before trying again.`
          : `${driven.label} could not open a tab: ${err.message}`,
        { late: true },
      );
      throw err;
    });
  }

  switch (terminalApp) {
    case 'ghostty': {
      const tmpScript = launchScriptPath('ghostty-launch');
      const launchScript = terminalMode === 'window'
        ? `tell application "Ghostty"
  set cfg to new surface configuration from {initial working directory:"${escapeAppleScript(projectPath)}", initial input:"${escapeAppleScript(claudeCmd)}\\n"}
  new window with configuration cfg
  activate
end tell`
        : `tell application "Ghostty"
  set cfg to new surface configuration from {initial working directory:"${escapeAppleScript(projectPath)}", initial input:"${escapeAppleScript(claudeCmd)}\\n"}
  if (count windows) > 0 then
    activate
    new tab in front window with configuration cfg
  else
    new window with configuration cfg
    activate
  end if
end tell`;
      return runOsascript(tmpScript, launchScript, 'ghostty');
    }
    case 'terminal': {
      const tmpScript = launchScriptPath('terminal-launch');
      const escapedCommand = escapeAppleScript(fullCommand);
      const launchScript = terminalMode === 'window'
        ? `set wasRunning to (do shell script "pgrep -x Terminal >/dev/null 2>&1 && echo 1 || echo 0")
tell application "Terminal"
  if wasRunning is "0" then
    activate
    delay 0.3
    do script "${escapedCommand}" in front window
  else
    do script "${escapedCommand}"
    activate
  end if
end tell`
        : `tell application "Terminal"
  activate
  if (count of windows) > 0 then
    tell application "System Events"
      keystroke "t" using command down
    end tell
    delay 0.3
    do script "${escapedCommand}" in front window
  else
    do script "${escapedCommand}"
    activate
  end if
end tell`;
      return runOsascript(tmpScript, launchScript, 'Terminal.app');
    }
    case 'cmux': {
      return new Promise<void>((resolve, reject) => {
        const launchInCmux = () => {
          const cmuxCmd = `${CMUX_CLI} new-workspace --cwd ${shellQuote(projectPath)} --command ${shellQuote(claudeCmd)}`;
          console.log('[cmux] launch cmd:', cmuxCmd);
          exec(
            cmuxCmd,
            { encoding: 'utf-8', timeout: 5000 },
            (error: any, stdout: string, stderr: string) => {
              console.log('[cmux] launch result:', { error: error?.message, stdout, stderr });
              if (error) {
                console.error('cmux new-workspace failed:', error.message);
                reject(error);
                return;
              }
              const wsMatch = stdout.match(/workspace:\d+/);
              if (wsMatch) {
                exec(`${CMUX_CLI} select-workspace --workspace ${wsMatch[0]}`);
              }
              exec('osascript -e \'tell application "cmux" to activate\'');
              resolve();
            },
          );
        };
        exec('pgrep -x cmux', (error: any) => {
          if (error) {
            console.log('[cmux] not running, launching...');
            exec('open -a cmux');
            let attempts = 0;
            const waitForCmux = () => {
              attempts++;
              exec(`${CMUX_CLI} tree 2>/dev/null`, { timeout: 2000 }, (err: any) => {
                if (!err) {
                  console.log(`[cmux] ready after ${attempts * 500}ms`);
                  launchInCmux();
                } else if (attempts < 10) {
                  setTimeout(waitForCmux, 500);
                } else {
                  console.error('[cmux] timed out waiting for cmux');
                  reject(new Error('cmux did not start'));
                }
              });
            };
            setTimeout(waitForCmux, 500);
          } else {
            launchInCmux();
          }
        });
      });
    }
    case 'iterm2':
    default: {
      const tmpScript = launchScriptPath('iterm-launch');
      const escapedCommand = escapeAppleScript(fullCommand);
      const launchScript = terminalMode === 'window'
        ? `set wasRunning to (do shell script "pgrep -x iTerm2 >/dev/null 2>&1 && echo 1 || echo 0")
tell application "iTerm2"
  if wasRunning is "0" then
    activate
    delay 0.3
    tell current session of current window
      write text "${escapedCommand}"
    end tell
  else
    set newWindow to (create window with default profile)
    tell current session of newWindow
      write text "${escapedCommand}"
    end tell
    activate
  end if
end tell`
        : `tell application "iTerm2"
  activate
  tell current window
    create tab with default profile
    tell current session
      write text "${escapedCommand}"
    end tell
  end tell
end tell`;
      return runOsascript(tmpScript, launchScript, 'iTerm2');
    }
  }
};

/**
 * The link that shows a Claude Code tab in an IDE: a session's, or a new one.
 * The extension reads its path and query only, so VS Code and Cursor differ in
 * the scheme alone.
 */
const claudeTabLink = (ide: IDEMode, sessionId?: string): string =>
  `${IDE_APPS[ide].scheme}://anthropic.claude-code/open${
    sessionId ? `?session=${sessionId}` : ''
  }`;

/**
 * Launch a new Claude Code session (not resume) in the specified terminal.
 * Fire-and-forget: opens terminal, cd's to project, runs `claude`.
 */
export const launchNewClaudeSession = (
  projectPath: string,
  terminalApp: string = 'iterm2',
  terminalMode: string = 'tab',
  accountLabel?: string,
): void => {
  if (terminalApp === 'vscode') {
    const { execFile } = require('child_process');
    const ide = getCurrentIDEMode();
    if (isProjectOpenIn(ide, projectPath)) {
      // Project already open → instant
      execFile('open', [claudeTabLink(ide)]);
      return;
    }
    // Launch VS Code, poll for extension ready, then open new session
    const { bundleId } = IDE_APPS[ide];
    execFile('open', ['-b', bundleId, projectPath], (error: any) => {
      if (error) {
        console.error('[launchNewClaudeSession] failed to open VS Code:', error);
        return;
      }
      waitForVSCodeExtensionReady(ide, projectPath).then(() => {
        execFile('open', [claudeTabLink(ide)]);
      });
    });
    return;
  }
  // The line is typed into a terminal, where a control character is a key.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(projectPath)) {
    noteSwitchNotice('The folder has a line break or a control character in its name, so CodeV cannot start a session there.');
    return;
  }
  if (terminalApp === 'codev') {
    // Embedded terminal spawns the user's shell; the account override isn't
    // threaded through it yet (the 2c-lite picker targets external terminals).
    if (accountLabel) {
      console.log(
        '[launchNewClaudeSession] account override ignored for codev terminal:',
        accountLabel,
      );
    }
    if (launchInCodevTerminalCallback) {
      launchInCodevTerminalCallback(projectPath);
    }
    return;
  }
  const launch = (claudeCmd: string) =>
    // Pass claudeCmd as the 2nd arg too — Ghostty/cmux build their launch
    // scripts from it (iTerm2/Terminal.app use fullCommand), so the account
    // env prefix must be present in both.
    runCommandInTerminal(
      cdAndResume(projectPath, claudeCmd),
      claudeCmd,
      projectPath,
      terminalApp,
      terminalMode,
    ).catch((err) =>
      console.error('[launchNewClaudeSession] launch failed:', err),
    );
  // No accountLabel: bare `claude` → the accounts.sh dispatcher → the user's
  // global default (2e). With an explicit account (2c-lite picker): bypass the
  // dispatcher via explicit env, like buildResumeCommand.
  if (accountLabel) {
    const account = getAccountByLabel(accountLabel);
    if (account?.label !== accountLabel) {
      // Stale/unknown label (e.g. the account was removed after the picker
      // loaded) — getAccountByLabel falls back to the default account, so
      // abort instead of silently launching a different identity.
      console.error(
        '[launchNewClaudeSession] unknown account label, aborting:',
        accountLabel,
      );
      return;
    }
    // Explicit pick of the default account: clear any inherited
    // CLAUDE_CONFIG_DIR too (matches the generated accounts.sh launchers).
    // The memory redirect is appended for the same reason it is on resume —
    // this launch bypasses the accounts.sh dispatcher, so the dispatcher's
    // copy of the rule never runs.
    const memory = memoryArgFor(account, projectPath);
    // This launch bypasses the dispatcher, so it also applies the dispatcher's
    // Codex rule itself (docs/codex-accounts-design.md §5). Without an
    // account, bare `claude` reaches the dispatcher, which applies it there.
    askCodexHomeForLaunch(accountLabel, projectPath).then(
      ({ home, unsure }) => {
        if (unsure) sayCodexUnsure(projectPath);
        const codex = codexEnvPrefix(home);
        return launch(
          account.configDirEnv
            ? `${codex}CLAUDE_CONFIG_DIR='${account.configDirEnv.replace(/'/g, "'\\''")}' command claude${memory}`
            : `${codex}env -u CLAUDE_CONFIG_DIR claude${memory}`,
        );
      },
    );
    return;
  }
  launch('claude');
};

/**
 * Check if an IDE has a specific project open by reading IDE lock files.
 * Lock files are created by Claude Code extension per VS Code or Cursor window.
 * Returns true if a lock file with matching workspaceFolders + alive PID exists.
 */
const isProjectOpenIn = (ide: IDEMode, projectPath: string): boolean => {
  const ideDir = path.join(os.homedir(), '.claude', 'ide');
  if (!fs.existsSync(ideDir)) return false;
  try {
    for (const file of fs.readdirSync(ideDir)) {
      if (!file.endsWith('.lock')) continue;
      try {
        const content = JSON.parse(fs.readFileSync(path.join(ideDir, file), 'utf-8'));
        if (!content.pid || !content.workspaceFolders) continue;
        const hasFolder = content.workspaceFolders.some((f: string) => f === projectPath);
        if (!hasFolder) continue;
        // The app's name. All but Cursor count as VS Code (Insiders, a fork).
        const isCursor = /^cursor\b/i.test(content.ideName ?? '');
        if (isCursor !== (ide === IDEMode.Cursor)) continue;
        // Verify PID is alive
        try { process.kill(content.pid, 0); return true; } catch { /* dead PID */ }
      } catch {}
    }
  } catch {}
  return false;
};

/**
 * Poll IDE lock files until a matching project appears (extension ready).
 * Resolves when lock file with matching workspaceFolders + alive PID is found,
 * or after timeout (fallback).
 */
const waitForVSCodeExtensionReady = (
  ide: IDEMode,
  projectPath: string,
  timeoutMs = 5000,
  intervalMs = 250,
): Promise<void> => {
  return new Promise((resolve) => {
    // Quick check — maybe it's already ready
    if (isProjectOpenIn(ide, projectPath)) {
      resolve();
      return;
    }

    // If IDE lock dir doesn't exist, lock file mechanism may not be available
    // Fall back to fixed 2s delay instead of waiting 8s
    const ideDir = path.join(os.homedir(), '.claude', 'ide');
    if (!fs.existsSync(ideDir)) {
      setTimeout(resolve, 2000);
      return;
    }

    const startTime = Date.now();
    const timer = setInterval(() => {
      if (
        isProjectOpenIn(ide, projectPath) ||
        Date.now() - startTime > timeoutMs
      ) {
        clearInterval(timer);
        resolve();
      }
    }, intervalMs);
  });
};

/**
 * The IDE a process runs in, by the app it runs under; null when that is not
 * known (`ps` did not answer, the process is gone) or is neither of the two
 * whose links CodeV can open (a terminal, VS Code Insiders, a fork).
 */
const ideOfProcess = async (pid: number): Promise<IDEMode | null> => {
  // As long as the running check waits (`readProcessesAsync`): without an
  // answer nothing is opened, and `ps` is slow on a busy Mac.
  // A listing of its own, as in `runningPidOf`: one already under way can be
  // older than the process, and says nothing about it.
  const ran = await runProcessListing(10_000);
  const table = parseProcessTable(ran.error ? '' : ran.stdout);
  const app = table.get(appAncestorPid(table, pid))?.comm ?? '';
  // Finder names a second copy `Cursor 2.app`.
  if (/\/Cursor( \d+)?\.app\//.test(app)) return IDEMode.Cursor;
  if (/\/Visual Studio Code( \d+)?\.app\//.test(app)) return IDEMode.VSCode;
  return null;
};

/**
 * Show a running session in the IDE it runs in, also when Settings name the
 * other one. The link resumes a session that the extension there does not
 * run, so it would start a second process on the transcript in the wrong IDE,
 * and for a session in the IDE's own terminal. Where nobody can say which IDE
 * it is, nothing is opened: Settings are no answer to that.
 */
const showInItsIDE = async (
  sessionId: string,
  projectPath: string,
  activePid?: number,
  timing?: SwitchTiming,
): Promise<void> => {
  const pid = await processOf(sessionId, activePid);
  const ide = pid ? await ideOfProcess(pid) : null;
  const linked = !!ide && registrationOf(sessionId, pid)?.entrypoint === 'claude-vscode';
  timing?.set({ tool: 'open', branch: linked ? 'deep-link' : null });
  if (!ide) {
    noteSwitchNotice(IDE_NOT_KNOWN_MESSAGE, { late: true });
  } else if (linked) {
    openSessionInVSCode(sessionId, projectPath, true, ide);
  } else {
    // In the IDE's own terminal: only its window.
    const { execFile } = require('child_process');
    execFile('open', ['-b', IDE_APPS[ide].bundleId, projectPath]);
  }
};

/**
 * Open a Claude Code session in VS Code, or in Cursor, via URI handler.
 * - Active sessions: instant switch via URI handler.
 * - Active + project open: focus window + URI handler (instant switch).
 * - Active + project not open: just open -b (let VS Code restore handle the session tab).
 * - Closed + project open: focus window + 500ms delay + URI handler.
 * - Closed + project not open: open -b + poll extension ready + 500ms delay + URI handler.
 */
export const openSessionInVSCode = (
  sessionId: string,
  projectPath?: string,
  isActiveSession = false,
  ide = getCurrentIDEMode(),
): void => {
  const { execFile } = require('child_process');
  const { bundleId } = IDE_APPS[ide];
  const uri = claudeTabLink(ide, sessionId);

  if (!projectPath) {
    execFile('open', [uri], (error: any) => {
      if (error) console.error('[openSessionInVSCode] failed:', error);
    });
    return;
  }

  // Check if VS Code already has this project open (extension ready)
  if (isProjectOpenIn(ide, projectPath)) {
    // Focus the correct window, then URI handler after short delay
    execFile('open', ['-b', bundleId, projectPath], () => {
      setTimeout(() => {
        execFile('open', [uri]);
      }, 500);
    });
    return;
  }

  // Project not open → need to open it
  execFile('open', ['-b', bundleId, projectPath], (error: any) => {
    if (error) {
      console.error('[openSessionInVSCode] failed to open project:', error);
      return;
    }

    if (isActiveSession) {
      // Active session: VS Code restore will reopen the session tab automatically.
      // Don't fire URI handler — it would create a duplicate.
      return;
    }

    // Closed session: poll for extension ready, then URI handler to resume
    // Extra 1.5s delay after extension ready to let VS Code finish restoring
    // session tabs (avoids duplicate if tab was restored by VS Code)
    waitForVSCodeExtensionReady(ide, projectPath).then(() => {
      setTimeout(() => {
        execFile('open', [uri]);
      }, 1500);
    });
  });
};

/**
 * Desktop's own id for a Claude Code session, which its deep link needs.
 * Desktop keeps one record per Code session at
 * `claude-code-sessions/<a>/<b>/local_<desktop id>.json`, holding its id in
 * `sessionId` and the Claude Code one in `cliSessionId`; the two differ
 * (measured 2026-10 on all 14 records that carry both). Older records have
 * no `cliSessionId` — Desktop used the same id then, which is why the link
 * worked with the Claude Code id when first tried (2026-04) — so with no
 * record, fall back to that.
 */
export const findClaudeDesktopRouteId = (
  cliSessionId: string,
  sessionsRoot = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions'),
): string => {
  const fallback = `local_${cliSessionId}`;
  try {
    for (const a of fs.readdirSync(sessionsRoot)) {
      const aDir = path.join(sessionsRoot, a);
      if (!fs.statSync(aDir).isDirectory()) continue;
      for (const b of fs.readdirSync(aDir)) {
        const bDir = path.join(aDir, b);
        if (!fs.statSync(bDir).isDirectory()) continue;
        for (const f of fs.readdirSync(bDir)) {
          if (!/^local_[0-9a-f-]+\.json$/i.test(f)) continue;
          const text = fs.readFileSync(path.join(bDir, f), 'utf-8');
          // Cheap filter before parsing; the records run to hundreds of KB.
          if (!text.includes(cliSessionId)) continue;
          try {
            const record = JSON.parse(text);
            if (
              record.cliSessionId === cliSessionId &&
              typeof record.sessionId === 'string' &&
              /^local_[0-9a-f-]+$/i.test(record.sessionId)
            ) {
              return record.sessionId;
            }
          } catch {}
        }
      }
    }
  } catch {}
  return fallback;
};

/**
 * Bring a Claude Desktop Code-tab session to the front. The deep link is
 * Desktop's own in-app route for the session (found by trial in 2026-04,
 * #111), not a documented API; if `open` fails, focus the app instead. A
 * route Desktop no longer knows fails silently — Desktop shows "This session
 * couldn't be found" and `open` still exits 0.
 */
export const openSessionInClaudeDesktop = (sessionId: string): void => {
  const { execFile } = require('child_process');
  const focusApp = () =>
    execFile('open', ['-a', 'Claude'], (error: any) => {
      if (error) console.error('[openSessionInClaudeDesktop] failed to focus Claude:', error);
    });
  if (!/^[0-9a-f-]+$/i.test(sessionId)) {
    focusApp();
    return;
  }
  const routeId = findClaudeDesktopRouteId(sessionId);
  execFile('open', [`claude://claude.ai/claude-code-desktop/${routeId}`], (error: any) => {
    if (!error) return;
    console.error('[openSessionInClaudeDesktop] deep link failed, focusing the app:', error);
    focusApp();
  });
};

/**
 * "Open" a session that's running in CodeV's embedded terminal.
 * Switches to the Terminal tab instead of opening an external terminal.
 */
export const openSessionInCodeV = (sessionId: string): void => {
  if (codevTerminalCallback) {
    codevTerminalCallback(sessionId);
  }
};

export const openSessionInITerm2 = async (
  sessionId: string,
  projectPath: string,
  isActive: boolean,
  activePid?: number,
  terminalMode: string = 'tab',
  customTitle?: string,
  accountLabel?: string,
  timing?: SwitchTiming,
): Promise<void> => {
  const exec = execLine;

  if (isActive && activePid) {
    // tty and title, in the order the pid's provenance calls for (see
    // terminal-switch.ts): exact pid → tty first; guessed → title first.
    // Neither found → nothing is raised, and a banner says so.
    const order = switchOrderFor(!isGuessedPid(activePid));
    const tmpScript = '/tmp/codev-iterm-switch.scpt';
    const switchScript = buildITerm2SwitchScript(activePid, customTitle, order);
    timing?.mark('script');
    timing?.set({ tool: 'osascript', order, hasTitle: !!customTitle });
    console.log(
      `[iTerm2] switch: pid=${activePid}, order=${order}, customTitle=${customTitle || 'none'}`,
    );
    fs.writeFileSync(tmpScript, switchScript);
    timing?.spawned();
    exec(`osascript ${tmpScript}`, { encoding: 'utf-8' }, (error: any, stdout: string) => {
      timing?.exited(stdout, !!error?.killed);
      console.log(`[iTerm2] switch result: ${(stdout || '').trim()}`, error?.message || '');
      if (splitSwitchOutput(stdout).result === 'not found') reportSwitchMiss('iTerm2');
      try { fs.unlinkSync(tmpScript); } catch {}
    });
  } else {
    const resumeCmd = await resumeCommandToStart(
      sessionId,
      accountLabel,
      projectPath,
      timing,
    );
    return runCommandInTerminal(cdAndResume(projectPath, resumeCmd), resumeCmd, projectPath, 'iterm2', terminalMode, timing);
  }
};

/**
 * Load custom titles for a list of sessions.
 * Reads each session's JSONL file and greps for "custom-title" entries.
 * Returns a map of sessionId -> customTitle.
 */
export interface PRLinkInfo {
  prNumber: number;
  prUrl: string;
}

/**
 * The one-line "where we are, what's next" recap Claude Code writes into the
 * transcript (`"type":"system","subtype":"away_summary"`) when you come back
 * to an unfocused terminal. Measured 2026-09-05: 65 of 66 non-trivial
 * sessions carry one; the misses are ≤29-line stubs that never reached the
 * three turns it needs. It can be switched off in /config, so it is a
 * primary source with a fallback, never the only one.
 */
export interface RecapInfo {
  text: string;
  /** ISO time it was written — a recap never repeats back-to-back, so it can lag the session's last turn. */
  at: string;
}

export interface SessionEnrichment {
  titles: Map<string, string>;
  branches: Map<string, string>;
  prLinks: Map<string, PRLinkInfo>;
  recaps: Map<string, RecapInfo>;
  /**
   * For every session of THIS call: true when its transcript is gone from
   * every account (#135) — Claude Code cleaned it up, so it cannot be
   * resumed — false otherwise. Per call, not accumulated, so a later call
   * can clear a mark.
   */
  expired: Map<string, boolean>;
  /**
   * Same calls, same per-call rule: true when the transcript is gone but
   * CodeV's transcript archive has a copy — resumable, since a resume
   * restores it first. A session is never both expired and archived.
   */
  archived: Map<string, boolean>;
}

// Cache for branches, PR links, recaps and mined PR references
let cachedBranches: Map<string, string> | null = null;
let cachedPRLinks: Map<string, PRLinkInfo> | null = null;
let cachedRecaps: Map<string, RecapInfo> | null = null;
let cachedPRRefs: Map<string, string[]> | null = null;
// A `/branch` copy's parent id, '' for a session that is not a copy (#142
// C1). Read from the transcript's HEAD (cli/forked-from.ts), which never
// changes, so it is read once per session — not on every changed scan.
let cachedForkedFrom: Map<string, string> | null = null;

// Per-file enrichment scan state: a transcript unchanged since its last scan
// (same mtime+size) is never re-grepped — the stat check IS the freshness
// test. Replaces the 5s wall-clock TTL, which broke once a full scan took
// longer than the TTL itself: the just-written cache was already stale, so
// every popup interaction kicked off another multi-second full rescan.
const enrichedFileState = new Map<string, { mtimeMs: number; size: number }>();
// How far the PR-reference miner has read each transcript (whole lines).
// Transcripts are append-only, so the next pass reads only what was added.
const prRefBytes = new Map<string, number>();
// Serialize scans: concurrent callers queue up and then mostly hit the
// accumulated cache (correct even when they pass different session sets).
let enrichmentQueue: Promise<void> = Promise.resolve();

// --- Persisted cache (issue #134) ---
// Everything above is written to ~/.config/codev/enrichment-cache.json a few
// seconds after a scan changed it, and read back on the first scan of the
// next run, so a launch starts warm: the stat check alone decides what to
// re-read. A cache, not a store — a bad file is a cold start, never a refusal.
let enrichmentLoadedFromDisk = false;
let enrichmentCacheDirty = false;
let enrichmentSaveTimer: ReturnType<typeof setTimeout> | null = null;
const ENRICHMENT_SAVE_DEBOUNCE_MS = 3000;

const currentEnrichmentState = (): EnrichmentState => ({
  fileState: enrichedFileState,
  titles: (cachedCustomTitles ??= new Map()),
  branches: (cachedBranches ??= new Map()),
  prLinks: (cachedPRLinks ??= new Map()),
  recaps: (cachedRecaps ??= new Map()),
  prRefs: (cachedPRRefs ??= new Map()),
  prRefBytes,
  forkedFrom: (cachedForkedFrom ??= new Map()),
});

const ensureEnrichmentLoaded = (): void => {
  if (enrichmentLoadedFromDisk) return;
  enrichmentLoadedFromDisk = true;
  const t0 = Date.now();
  const disk = readEnrichmentCacheFile(getEnrichmentCachePath());
  const mem = currentEnrichmentState();
  // In-memory wins: it is at least as fresh as anything on disk.
  const fill = <K, V>(into: Map<K, V>, from: Map<K, V>) => {
    for (const [k, v] of from) if (!into.has(k)) into.set(k, v);
  };
  fill(mem.fileState, disk.fileState);
  fill(mem.titles, disk.titles);
  fill(mem.branches, disk.branches);
  fill(mem.prLinks, disk.prLinks);
  fill(mem.recaps, disk.recaps);
  fill(mem.prRefs, disk.prRefs);
  fill(mem.prRefBytes, disk.prRefBytes);
  fill(mem.forkedFrom, disk.forkedFrom);
  if (disk.fileState.size > 0) {
    console.log(
      `[enrichment] cache loaded: ${disk.fileState.size} sessions in ${Date.now() - t0}ms`,
    );
  }
};

/** Write the cache now if anything changed since the last write. */
export const flushEnrichmentCache = (): void => {
  if (enrichmentSaveTimer) {
    clearTimeout(enrichmentSaveTimer);
    enrichmentSaveTimer = null;
  }
  if (!enrichmentCacheDirty) return;
  enrichmentCacheDirty = false;
  try {
    // Sessions gone from history leave the cache with them.
    const keep = new Set(
      readClaudeSessions(Number.MAX_SAFE_INTEGER).map((s) => s.sessionId),
    );
    writeEnrichmentCacheFile(getEnrichmentCachePath(), currentEnrichmentState(), keep);
  } catch (err) {
    console.error('[enrichment] cache write failed:', err);
  }
};

const scheduleEnrichmentSave = (): void => {
  enrichmentCacheDirty = true;
  if (enrichmentSaveTimer) return;
  enrichmentSaveTimer = setTimeout(() => {
    enrichmentSaveTimer = null;
    flushEnrichmentCache();
  }, ENRICHMENT_SAVE_DEBOUNCE_MS);
};

// Mine PR references from `[from, size)` of a transcript, whole lines only,
// in 4MB chunks with a yield between them so a 65MB cold pass never holds
// the event loop for long. Returns the offset just past the last complete
// line, which is where the next pass starts. Byte-level carry, so a
// multi-byte character split by a chunk boundary is neither mangled nor
// counted twice.
const PR_MINE_CHUNK_BYTES = 4 * 1024 * 1024;
const minePrRefsFromFile = async (
  filePath: string,
  from: number,
  size: number,
  seen: Set<string>,
): Promise<{ refs: string[]; scannedTo: number } | null> => {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const refs: string[] = [];
    let pos = from;
    let carry: Buffer = Buffer.alloc(0);
    while (pos < size) {
      const len = Math.min(PR_MINE_CHUNK_BYTES, size - pos);
      const buf = Buffer.alloc(len);
      // Cast: this @types/node version mistypes Buffer vs ArrayBufferView.
      const { bytesRead } = await fh.read(buf as unknown as Uint8Array, 0, len, pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      // Casts: same @types/node Buffer-vs-Uint8Array mismatch as above.
      const chunk = Buffer.concat([carry, buf.subarray(0, bytesRead)] as unknown as Uint8Array[]);
      const lastNl = chunk.lastIndexOf(0x0a);
      if (lastNl === -1) {
        carry = chunk;
        continue;
      }
      refs.push(...minePrRefs(chunk.toString('utf-8', 0, lastNl + 1), seen));
      carry = Buffer.from(chunk.subarray(lastNl + 1) as unknown as Uint8Array);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return { refs, scannedTo: pos - carry.length };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
};

// Run per-session async work in bounded batches. ~100 sessions × several
// exec() greps each used to spawn hundreds of concurrent processes at once,
// starving the biggest (busiest) transcripts into the exec timeout — whose
// errors resolve to '' — which is why titles/branches vanished at random.
const runInBatches = async <T>(
  items: T[],
  batchSize: number,
  worker: (item: T) => Promise<void>,
): Promise<void> => {
  for (let i = 0; i < items.length; i += batchSize) {
    await Promise.all(items.slice(i, i + batchSize).map(worker));
  }
};

/** How long one whole-file grep may run: 5 s, plus 100 ms per MB, at most 60 s. */
export const grepTimeoutMs = (sizeBytes: number): number =>
  Math.min(60_000, 5_000 + Math.ceil(sizeBytes / (1024 * 1024)) * 100);

// A failed grep used to be silent, which hid why the largest transcripts
// never got a title. Logged once per file per run, not on every rescan.
const loggedGrepFailures = new Set<string>();
const logGrepFailureOnce = (
  filePath: string,
  pattern: string,
  size: number,
  timeout: number,
  err: any,
): void => {
  if (loggedGrepFailures.has(filePath)) return;
  loggedGrepFailures.add(filePath);
  const why = err?.killed ? `timed out after ${timeout} ms` : String(err?.code ?? err?.message ?? err);
  console.warn(
    `[enrichment] grep ${pattern} failed on ${filePath} (${Math.round(size / 1048576)} MB): ${why}; retried on the next scan`,
  );
};

// Read the last `bytes` of a file without spawning a process. Async so the
// main process event loop is never blocked by transcript reads.
const readTailUtf8 = async (
  filePath: string,
  bytes: number,
): Promise<string | null> => {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const size = (await fh.stat()).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    // Cast: this @types/node version mistypes Buffer vs ArrayBufferView.
    await fh.read(buf as unknown as Uint8Array, 0, len, size - len);
    return buf.toString('utf-8');
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
};

export const loadSessionEnrichment = async (
  sessions: ClaudeSession[],
): Promise<SessionEnrichment> => {
  ensureEnrichmentLoaded();
  // Accumulator maps persist across calls; scans only fill/refresh entries.
  const titles = (cachedCustomTitles ??= new Map());
  const branches = (cachedBranches ??= new Map());
  const prLinks = (cachedPRLinks ??= new Map());
  const recaps = (cachedRecaps ??= new Map());
  const prRefs = (cachedPRRefs ??= new Map());
  const forkedFrom = (cachedForkedFrom ??= new Map());

  const { execFile } = require('child_process');
  // Shell-free (no interpolated paths anywhere near a shell). Resolves null
  // on real failures (timeout/spawn) so they are distinguishable from
  // no-match: grep exits 1 for "no match", a successful empty read.
  // The timeout grows with the file: a flat 5 s failed every pass on an
  // 89 MB transcript (one grep took 2.8–6.1 s under heavy swap), and a
  // timed-out file is re-scanned on every call, so it never caught up.
  const grepFileP = (
    pattern: string,
    filePath: string,
    size: number,
  ): Promise<string | null> =>
    new Promise((resolve) => {
      const timeout = grepTimeoutMs(size);
      execFile(
        'grep',
        [pattern, filePath],
        { encoding: 'utf-8', timeout, maxBuffer: 10 * 1024 * 1024 },
        (err: any, stdout: string) => {
          if (err && err.code !== 1) {
            logGrepFailureOnce(filePath, pattern, size, timeout, err);
            resolve(null);
          } else resolve(stdout || '');
        },
      );
    });
  const lastLine = (out: string): string => {
    const lines = out.trim().split('\n');
    return lines[lines.length - 1] || '';
  };

  const expired = new Map<string, boolean>();
  const archived = new Map<string, boolean>();
  const scan = async () => {
    let changed = false;
    // Read once per scan, and only when a transcript is missing.
    let accountDirs: string[] | null = null;
    // Re-scan only transcripts that are new or changed since their last scan.
    const toScan: {
      session: ClaudeSession;
      jsonlPath: string;
      mtimeMs: number;
      size: number;
    }[] = [];
    // Transcripts whose `/branch` parent is not known yet (one head read each).
    const toReadHead: { id: string; jsonlPath: string }[] = [];
    for (const session of sessions) {
      const encodedProject = session.project.replace(/[^a-zA-Z0-9-]/g, '-');
      const jsonlPath = path.join(
        getProjectsDir(session.accountDir),
        encodedProject,
        `${session.sessionId}.jsonl`,
      );
      let stat: fs.Stats;
      try {
        stat = fs.statSync(jsonlPath);
      } catch {
        // Not under the simple slug. Gone, or only elsewhere (another slug
        // rule, a /branch child filed under the parent's directory), or only
        // in CodeV's archive? The CLI's `✗` / `a` check, so the tab and
        // `codev session list` agree.
        const loc = isSessionId(session.sessionId)
          ? locateTranscriptAnywhere(
              [
                session.accountDir,
                ...(accountDirs ??= getScannableAccounts().map((a) => a.dir)),
              ].filter((d): d is string => !!d),
              session.project,
              session.sessionId,
              sharedTranscriptIndex(),
              sharedArchiveIndex(),
            )
          : null;
        expired.set(session.sessionId, isSessionId(session.sessionId) && !loc);
        archived.set(session.sessionId, !!loc && !isLiveTranscript(loc));
        continue;
      }
      expired.set(session.sessionId, false);
      archived.set(session.sessionId, false);
      // Outside the freshness check: an unchanged transcript whose parent was
      // never read (a cache from before #142 C1) still gets its head read once.
      if (!forkedFrom.has(session.sessionId)) {
        toReadHead.push({ id: session.sessionId, jsonlPath });
      }
      const prev = enrichedFileState.get(session.sessionId);
      // A file whose miner pass failed has state but no offset; it is
      // re-read rather than skipped forever.
      if (
        prev &&
        prev.mtimeMs === stat.mtimeMs &&
        prev.size === stat.size &&
        prRefBytes.has(session.sessionId)
      ) {
        continue;
      }
      toScan.push({
        session,
        jsonlPath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
    }

    await runInBatches(
      toScan,
      25,
      async ({ session, jsonlPath, mtimeMs, size }) => {
        // The title is read back from the end of the file by the same scan
        // the CLI uses (custom-title > ai-title, the LAST record of each);
        // it stops at the last custom title, which Claude Code re-appends
        // near the end, so a renamed 100 MB transcript costs one 1 MB read
        // instead of two whole-file greps (which timed out on the largest
        // ones and left them untitled). PR-link and recap greps run in
        // parallel; the branch comes from an in-process tail read (~256KB
        // reaches far beyond the old 50-line window — an active session's
        // tail is often tool output with no gitBranch field: measured
        // tail -5 hit 0, tail -20 hit 12).
        const [found, prLinkOutput, recapOutput, tailOutput] =
          await Promise.all([
            readTranscriptTitleAsync(jsonlPath, 1024 * 1024),
            grepFileP('"type":"pr-link"', jsonlPath, size),
            grepFileP('"subtype":"away_summary"', jsonlPath, size),
            readTailUtf8(jsonlPath, 256 * 1024),
          ]);

        if (found?.title) titles.set(session.sessionId, found.title);

        if (tailOutput) {
          const all = [...tailOutput.matchAll(/"gitBranch":"([^"]*)"/g)];
          const branch = all.length > 0 ? all[all.length - 1][1] : '';
          if (branch && branch !== 'HEAD') {
            branches.set(session.sessionId, branch);
          } else if (branch === 'HEAD') {
            // Explicit detached HEAD: drop the stale branch. A tail with NO
            // gitBranch line at all keeps the old value on purpose — it is
            // usually transient tool output (measured), not a branch change.
            branches.delete(session.sessionId);
          }
        }

        if (prLinkOutput) {
          try {
            const parsed = JSON.parse(lastLine(prLinkOutput));
            if (parsed.prNumber && parsed.prUrl) {
              prLinks.set(session.sessionId, {
                prNumber: parsed.prNumber,
                prUrl: parsed.prUrl,
              });
            }
          } catch {}
        }

        if (recapOutput) {
          try {
            const parsed = JSON.parse(lastLine(recapOutput));
            // The line ends with a UI hint that is not part of the summary.
            const text = withoutRecapHint(String(parsed.content || ''))
              .trim();
            if (text) {
              recaps.set(session.sessionId, {
                text,
                at: typeof parsed.timestamp === 'string' ? parsed.timestamp : '',
              });
            }
          } catch {
            // A malformed recap line is skipped; the session keeps its
            // previous recap, if any.
          }
        }

        // PR references the assistant mentioned (issue #140): incremental
        // from the last offset; from the start when the file shrank (a
        // rewritten transcript), in which case the old references go too.
        const id = session.sessionId;
        const prevBytes = prRefBytes.get(id) ?? 0;
        const from = prevBytes <= size ? prevBytes : 0;
        const known = from === 0 ? [] : (prRefs.get(id) ?? []);
        const mined = await minePrRefsFromFile(jsonlPath, from, size, new Set(known));
        if (mined) {
          const all = [...known, ...mined.refs];
          if (all.length > 0) prRefs.set(id, all);
          else prRefs.delete(id);
          prRefBytes.set(id, mined.scannedTo);
        }

        // Mark fresh ONLY when every read succeeded — a timed-out or failed
        // pass stays unrecorded so the next call retries it.
        if (
          found !== null &&
          prLinkOutput !== null &&
          recapOutput !== null &&
          tailOutput !== null
        ) {
          enrichedFileState.set(id, { mtimeMs, size });
          changed = true;
        }
      },
    );
    await runInBatches(toReadHead, 25, async ({ id, jsonlPath }) => {
      const parent = await readForkedFromAsync(jsonlPath);
      // null: unreadable, or no whole line yet — asked again next scan.
      if (parent === null) return;
      forkedFrom.set(id, parent === id ? '' : parent);
      // Persisted only with the session's scan state (serializeEnrichment);
      // marking dirty covers the unchanged transcripts of an older cache.
      changed = true;
    });
    if (changed) scheduleEnrichmentSave();
  };

  enrichmentQueue = enrichmentQueue.then(scan, scan);
  await enrichmentQueue;
  return { titles, branches, prLinks, recaps, expired, archived };
};

/**
 * One pass over EVERY session in history (issue #140, "one background full
 * scan"), in small chunks with a pause between them so foreground calls —
 * which share the scan queue — interleave rather than wait. With the
 * persisted cache this is a stat pass on the second launch; the first one
 * reads every transcript once. Runs at most once per process.
 */
let backgroundScanStarted = false;
export const runBackgroundEnrichmentScan = async (
  opts: { chunk?: number; pauseMs?: number } = {},
): Promise<{ sessions: number; ms: number } | null> => {
  if (backgroundScanStarted) return null;
  backgroundScanStarted = true;
  const chunk = opts.chunk ?? 10;
  const pauseMs = opts.pauseMs ?? 400;
  const t0 = Date.now();
  const all = readClaudeSessions(Number.MAX_SAFE_INTEGER);
  for (let i = 0; i < all.length; i += chunk) {
    await loadSessionEnrichment(all.slice(i, i + chunk));
    await new Promise<void>((resolve) => setTimeout(resolve, pauseMs));
  }
  const ms = Date.now() - t0;
  console.log(`[enrichment] background scan: ${all.length} sessions in ${ms}ms`);
  return { sessions: all.length, ms };
};

/**
 * Where a session's transcript is, or null when no account has it. Tries the
 * account history knows the session by, then the account a saved list
 * captured, then every account — a `/branch` child is in no history yet.
 */
export const findTranscriptPath = (
  sessionId: string,
  project: string,
  accountLabel?: string,
): string | null => {
  // The project's own slug only — this answers "can it be resumed from this
  // project", so the read-anywhere fallback is deliberately not used here.
  return (
    locateTranscript(transcriptSearchDirs(sessionId, accountLabel), project, sessionId)
      ?.path ?? null
  );
};

/**
 * A session's custom or AI title, or '' when it has none: the enrichment
 * cache when the Sessions tab has loaded it, else read back from the end of
 * the transcript (low milliseconds, see getSessionIdentity). The notch pill
 * names a waiting session with it.
 */
export const sessionTitleOf = (
  sessionId: string,
  project: string,
  accountLabel?: string,
): string => {
  const cached = cachedCustomTitles?.get(sessionId);
  if (cached) return cached;
  const file = locateTranscript(
    transcriptSearchDirs(sessionId, accountLabel),
    project,
    sessionId,
  )?.path;
  return file ? readTranscriptTitle(file).title : '';
};

/** Config dirs to look for a session's transcript in, best first. */
const transcriptSearchDirs = (
  sessionId: string,
  accountLabel?: string,
): string[] => {
  const known = readClaudeSessions(Number.MAX_SAFE_INTEGER).find(
    (s) => s.sessionId === sessionId,
  );
  return [
    known?.accountDir,
    accountLabel ? getAccountByLabel(accountLabel).dir : undefined,
    ...getScannableAccounts().map((a) => a.dir),
  ].filter((d): d is string => !!d);
};

// The index behind the "not under its own slug" transcript fallback: one
// synchronous read of every project directory (measured 3–12 ms for 100
// directories across two accounts). A session whose transcript is gone takes
// that fallback on every details open, so the index is kept for a short while
// instead of being rebuilt each time. Short, because it is a snapshot — a
// transcript that appears elsewhere is seen once this one expires.
const TRANSCRIPT_INDEX_TTL_MS = 30000;
let transcriptIndexCache: { index: TranscriptIndex; at: number } | null = null;
const sharedTranscriptIndex = (): TranscriptIndex => {
  const now = Date.now();
  if (
    !transcriptIndexCache ||
    now - transcriptIndexCache.at >= TRANSCRIPT_INDEX_TTL_MS
  ) {
    transcriptIndexCache = { index: createTranscriptIndex(), at: now };
  }
  return transcriptIndexCache.index;
};

// CodeV's transcript archive, read the same way and kept as long: a resume
// or a conversation-view open of an archived session looks it up, and the
// Sessions tab's enrichment looks up every session whose transcript is gone.
let archiveIndexCache: { index: ArchiveIndex; at: number } | null = null;
const sharedArchiveIndex = (): ArchiveIndex => {
  const now = Date.now();
  if (!archiveIndexCache || now - archiveIndexCache.at >= TRANSCRIPT_INDEX_TTL_MS) {
    archiveIndexCache = { index: createArchiveIndex(), at: now };
  }
  return archiveIndexCache.index;
};

/** Forget the archive snapshot: a run just wrote to it, or a restore just used it. */
export const invalidateArchiveIndex = (): void => {
  archiveIndexCache = null;
};

/**
 * Where a session's transcript is, or its archived copy when only the
 * archive has it, or null — `locateTranscriptAnywhere`, the one check, over
 * the accounts this session could belong to.
 */
export const locateSessionTranscript = (
  sessionId: string,
  project: string,
  accountLabel?: string,
): ReturnType<typeof locateTranscriptAnywhere> =>
  locateTranscriptAnywhere(
    transcriptSearchDirs(sessionId, accountLabel),
    project,
    sessionId,
    sharedTranscriptIndex(),
    sharedArchiveIndex(),
  );

/**
 * Before a resume: when the transcript is gone but archived, put it back at
 * its original path (never replacing a file). Returns false only when a
 * restore was needed and failed — the resume would then fail too.
 */
export const restoreArchivedBeforeResume = (
  sessionId: string,
  project: string,
  accountLabel?: string,
): boolean => archivedRestoreError(sessionId, project, accountLabel) === null;

/** The notice when an archived transcript could not be put back, so nothing was resumed. */
export const archiveRestoreFailedMessage = (why: string): string =>
  `Could not restore this session's archived transcript, so it was not resumed: ${why}`;

/**
 * `restoreArchivedBeforeResume`, with the reason: null when nothing had to
 * be restored or the restore worked (a file already there included), the
 * error message when a restore was needed and failed (a full disk, no
 * permission, a damaged copy).
 */
export const archivedRestoreError = (
  sessionId: string,
  project: string,
  accountLabel?: string,
): string | null => {
  if (!isSessionId(sessionId)) return null;
  // The usual case, on the click path: the transcript is under the
  // project's own slug — a few stats, no history read.
  const quickDirs = [
    accountLabel ? getAccountByLabel(accountLabel).dir : undefined,
    ...getScannableAccounts().map((a) => a.dir),
  ].filter((d): d is string => !!d);
  if (locateTranscript(quickDirs, project, sessionId)) return null;
  const loc = locateSessionTranscript(sessionId, project, accountLabel);
  if (!loc || isLiveTranscript(loc)) return null;
  const result = restoreTranscript(loc);
  // The transcript index snapshot predates the restored file.
  transcriptIndexCache = null;
  if (result.ok === true) {
    console.log(`[restore] ${sessionId}: restored from the archive to ${result.path}`);
    return null;
  }
  if (result.reason === 'exists') return null;
  console.error(`[restore] ${sessionId}: ${result.message}`);
  return result.message;
};

const resolveIdentity = (
  sessionId: string,
  project: string,
  accountLabel: string | undefined,
  fallbackTitle: string | undefined,
  resumeCommand: string,
): SessionIdentity =>
  resolveSessionIdentity({
    sessionId,
    project,
    account: resumeAccountFor(sessionId, accountLabel).account,
    accountLabel,
    accountDirs: transcriptSearchDirs(sessionId, accountLabel),
    transcriptIndex: sharedTranscriptIndex(),
    // Read back from the end of the file, so this stays in the low
    // milliseconds for any session that was ever renamed.
    title: readTranscriptTitle,
    fallbackTitle,
    resumeCommand,
    anchorDir: getAnchorDir(),
  });

/**
 * A session's title, account, reference and transcript, for whoever needs no
 * resume command: that one takes a git with a rule for repository owners
 * (`askCodexHomeForLaunch`), which would be waited for in vain here.
 */
export const lookUpSession = (
  sessionId: string,
  project: string,
  accountLabel?: string,
  fallbackTitle?: string,
): Omit<SessionIdentity, 'resumeCommand'> =>
  resolveIdentity(sessionId, project, accountLabel, fallbackTitle, '');

/**
 * Everything that names one session — title, id, account, project path,
 * transcript path, resume command — for the Sessions tab's copy menu and
 * detail view. The same resolver backs `codev session show`.
 */
export const getSessionIdentity = async (
  sessionId: string,
  project: string,
  accountLabel?: string,
  fallbackTitle?: string,
): Promise<SessionIdentity> => {
  const resume = await buildResumeCommand(sessionId, accountLabel, project);
  const identity = resolveIdentity(
    sessionId,
    project,
    accountLabel,
    fallbackTitle,
    resume.command,
  );
  const branchedFrom = branchedFromOf(
    sessionId,
    project,
    identity.transcriptPath,
    accountLabel,
  );
  return {
    ...identity,
    ...(branchedFrom && { branchedFrom }),
    ...(resume.codexUnsure &&
      identity.resumeCommand && { codexUnsure: true as const }),
  };
};

/**
 * The `/branch` parent of a session, with its title (#142 C1): the
 * enrichment's answer when the Sessions tab has scanned it, else one read of
 * the transcript's head (≤64 KB). The parent is looked for under the child's
 * project, where `/branch` leaves both; its title is '' when it has none or
 * its transcript is gone.
 */
const branchedFromOf = (
  sessionId: string,
  project: string,
  transcriptPath: string | null,
  accountLabel?: string,
): { sessionId: string; title: string } | null => {
  let parent = cachedForkedFrom?.get(sessionId);
  if (parent === undefined && transcriptPath) {
    parent = readForkedFrom(transcriptPath) ?? undefined;
  }
  if (!parent || parent === sessionId) return null;
  return { sessionId: parent, title: sessionTitleOf(parent, project, accountLabel) };
};

export interface OpenListMember {
  sessionId: string;
  project: string;
  accountLabel?: string;
  title?: string;
  /** Captured as a background session (`claude --bg`): reopened as one. */
  background?: boolean;
  /**
   * The person asked for its stopped `/loop` to start again: the command they
   * were shown (member-loops.ts).
   */
  restartLoop?: string;
}

/**
 * `cd <project> && claude --bg --resume <id>` under the session's own
 * account (the same account and memory rules as every other resume), with
 * `prompt`, when given, as its first message.
 */
export const buildBackgroundResumeLine = (
  sessionId: string,
  projectPath: string,
  accountLabel?: string,
  prompt?: string,
): string => {
  const { configDirEnv, account } = resumeAccountFor(sessionId, accountLabel);
  const line = cdAndResume(
    projectPath,
    formatBackgroundResumeCommand(sessionId, configDirEnv, memoryArgFor(account, projectPath)),
  );
  return prompt ? `${line} ${shellQuote(prompt)}` : line;
};

/**
 * Run a background resume with no terminal: `--bg` prints the job id and
 * returns. A non-zero exit (a bad id, a refused account) is a launch failure.
 * It runs in the person's login shell with `claude`'s usual install
 * directories on PATH, as a terminal tab would find it: a Finder or
 * login-item launch has only launchd's PATH (buildHeadlessCommandSpawn).
 */
const runBackgroundResume = (line: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const { execFile } = require('child_process');
    const plan = buildHeadlessCommandSpawn(line, process.env);
    execFile(
      plan.file,
      plan.args,
      { timeout: 30000, env: plan.env },
      (err: (Error & { code?: unknown; killed?: boolean; signal?: unknown }) | null, _stdout: string, stderr: string) => {
        if (err) {
          // Not err.message: it holds the whole line, the loop's text included,
          // and this error goes to the log.
          const why = err.code ?? (err.killed ? 'timed out' : err.signal ?? 'failed');
          const message = `claude --bg did not start (${why})${stderr ? `: ${String(stderr).trim().slice(0, 200)}` : ''}`;
          // After a timeout the job may have been handed over all the same.
          reject(Object.assign(new Error(message), { killed: err.killed === true }));
          return;
        }
        resolve();
      },
    );
  });

export interface LaunchListMemberDeps {
  openInTerminal: (m: OpenListMember, prompt?: string) => Promise<void>;
  runBackground: (line: string) => Promise<void>;
  backgroundLine: (m: OpenListMember, prompt?: string) => string;
}

/**
 * One member: a background member is continued in the background
 * (`claude --bg --resume`), anything else opens in the terminal as before.
 * `prompt` is the first message it is resumed with (its `/loop …`).
 */
export const launchListMember = async (
  m: OpenListMember,
  deps: LaunchListMemberDeps,
  prompt?: string,
): Promise<'background' | 'terminal'> => {
  if (m.background === true) {
    await deps.runBackground(deps.backgroundLine(m, prompt));
    return 'background';
  }
  await deps.openInTerminal(m, prompt);
  return 'terminal';
};

export interface OpenListMembersResult {
  opened: string[];
  skipped: { sessionId: string; reason: string }[];
  /** Opened with their `/loop …` running again. */
  loopsRestarted: string[];
  /** Opened, but the loop asked for was not started, and why. */
  loopsLeft: { sessionId: string; reason: string }[];
}

/** The stopped loop of a member that is not running (member-loops.ts). */
const stoppedLoopOfMember = (
  m: Pick<OpenListMember, 'sessionId' | 'project' | 'accountLabel'>,
  resumes: ReadonlySet<string>,
): MemberLoop | null =>
  isSessionId(m.sessionId)
    ? stoppedLoopOf(
        m.sessionId,
        findTranscriptPath(m.sessionId, m.project, m.accountLabel),
        resumes,
        Date.now(),
      )
    : null;

/**
 * The ⟳ marks of a list being viewed: the stopped loop of each member that
 * has one. Whether a member is running is the renderer's to say (it shows no
 * mark on those). One read of a transcript's end per member, with a pause in
 * between so that a long list does not hold up the main process.
 */
export const loadStoppedLoops = async (
  members: Pick<OpenListMember, 'sessionId' | 'project' | 'accountLabel'>[],
): Promise<Record<string, MemberLoop>> => {
  const resumes = scheduledResumes(defaultScheduleDir(), new Date());
  const loops: Record<string, MemberLoop> = {};
  for (const m of members) {
    const loop = stoppedLoopOfMember(m, resumes);
    if (loop) loops[m.sessionId] = loop;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return loops;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Sessions a list-open is launching right now. A second invocation that
// overlaps the first (the renderer disables the button, but the IPC does not
// know that) must not launch the same session again before it registers.

const runningSessionIds = async (): Promise<Set<string>> => {
  const running = new Set<string>();
  const regs = readSessionRegistrations();
  // The shared rule (#175); when `ps` cannot answer, "the pid exists".
  // Asked right before launching, so from a listing begun now: neither the one
  // a window open has run a moment ago nor one that is under way.
  const check = await runningCheck(regs.map((r) => r.pid), (pids) =>
    readProcessesAsync(pids, undefined, { listing: runProcessListing }),
  );
  for (const reg of regs) {
    if (check) {
      if (check(reg)) running.add(reg.sessionId);
      continue;
    }
    try {
      process.kill(reg.pid, 0);
      running.add(reg.sessionId);
    } catch {
      // dead pid: a stale registration, not a running session
    }
  }
  return running;
};

/**
 * Resume the members of a saved list that are not running (issue #145:
 * after a reboot, after closing everything to reclaim memory, or to move the
 * set to another terminal app). The renderer already dropped the running
 * ones by the ps join; the registrations are checked again here because the
 * renderer's report can be seconds old. Launches are staggered — twenty
 * osascripts in one tick is rough on the terminal app — and a member whose
 * project folder or transcript is gone is reported, not launched (`cd` would
 * fail and `claude --resume` would then look in the wrong project).
 *
 * A member with `restartLoop` is resumed with its stopped `/loop …` as the
 * first prompt. Its transcript is read for that right before the launch: a
 * loop that went on or was restarted meanwhile must not run twice.
 */
export const openSessionListMembers = async (
  members: OpenListMember[],
  terminalApp: string,
  terminalMode: string,
  staggerMs = 700,
): Promise<OpenListMembersResult> => {
  const result: OpenListMembersResult = {
    opened: [],
    skipped: [],
    loopsRestarted: [],
    loopsLeft: [],
  };
  for (const m of members) {
    const id = m.sessionId;
    const skip = (reason: string) => result.skipped.push({ sessionId: id, reason });
    // Re-read per launch: the previous launch may have registered by now.
    const isRunning = (await runningSessionIds()).has(id);
    if (isRunning || resumeGuard.opening(id)) {
      skip(isRunning ? 'already running' : 'already being opened');
      continue;
    }
    if (!m.project || !fs.existsSync(m.project)) {
      skip('project folder missing');
      continue;
    }
    if (!isSafeLaunchPath(m.project)) {
      skip('unsafe project path');
      continue;
    }
    if (m.accountLabel && !findAccountByLabel(m.accountLabel)) {
      skip(`unknown account "${m.accountLabel}"`);
      continue;
    }
    if (
      !findTranscriptPath(id, m.project, m.accountLabel) &&
      // Gone but archived: restored here, then found like any other.
      !(
        restoreArchivedBeforeResume(id, m.project, m.accountLabel) &&
        findTranscriptPath(id, m.project, m.accountLabel)
      )
    ) {
      skip('transcript missing');
      continue;
    }
    // Claimed BEFORE the stagger wait: an overlapping call arriving during
    // the wait must see this session as taken.
    resumeGuard.claim(id);
    try {
      if (result.opened.length > 0) {
        await sleep(staggerMs);
        // Asked again: it may have been started elsewhere during the wait.
        if ((await runningSessionIds()).has(id)) {
          skip('already running');
          resumeGuard.release(id);
          continue;
        }
      }
      const loop = m.restartLoop
        ? loopLaunch(
            stoppedLoopOfMember(m, scheduledResumes(defaultScheduleDir(), new Date())),
            m.restartLoop,
            {
              background: m.background === true,
              terminalApp,
              inDesktop: opensInDesktop(
                cachedEntrypoints?.get(id) ?? knownTranscriptOnlyEntrypoints.get(id),
                false,
              ),
            },
          )
        : null;
      const prompt = loop && 'prompt' in loop ? loop.prompt : undefined;
      await launchListMember(
        m,
        {
          openInTerminal: async (x, first) => {
            if (first === undefined) {
              await openSessionUnguarded(
                x.sessionId,
                x.project,
                false,
                undefined,
                terminalApp,
                terminalMode,
                x.title,
                x.accountLabel,
              );
              return;
            }
            const r = await resumeWithPromptUnguarded(
              x.sessionId,
              x.project,
              x.accountLabel,
              first,
              terminalApp,
              terminalMode,
            );
            if (!r.ok) throw Object.assign(new Error(r.message), { killed: r.killed });
          },
          runBackground: runBackgroundResume,
          backgroundLine: (x, first) =>
            buildBackgroundResumeLine(x.sessionId, x.project, x.accountLabel, first),
        },
        prompt,
      );
      result.opened.push(id);
      if (prompt !== undefined) result.loopsRestarted.push(id);
      else if (loop && 'left' in loop) {
        result.loopsLeft.push({ sessionId: id, reason: loop.left });
      }
      resumeGuard.launched(id);
    } catch (err) {
      // Reported, not swallowed: "opened 5" must not hide a sixth that threw
      // — and the claim is released at once, so a retry is not told "already
      // running" for a session that never started.
      console.error('[open-session-list-members] launch failed:', id, err);
      skip('launch failed');
      endResume(id, err);
    }
  }
  return result;
};

/**
 * Load last assistant response for active sessions.
 * Uses tail -n 100 to read the end of the JSONL file (fast even on 80MB files).
 * Benchmark: 100 sessions parallel via Promise.all = ~150ms. tail -n 100 finds same hit rate as -n 200.
 * Returns a map of sessionId -> last assistant text.
 */
export const loadLastAssistantResponses = async (
  sessions: ClaudeSession[]
): Promise<Map<string, string>> => {
  const responses = new Map<string, string>();
  // Read in this process and kept per file until it changes
  // (last-assistant.ts); one `stat` for a transcript that did not change.
  await runInBatches(sessions, 25, async (session) => {
    const encodedProject = session.project.replace(/[^a-zA-Z0-9-]/g, '-');
    const jsonlPath = path.join(
      getProjectsDir(session.accountDir),
      encodedProject,
      `${session.sessionId}.jsonl`,
    );
    const text = await lastAssistantReader.read(jsonlPath);
    if (text) responses.set(session.sessionId, text);
  });

  return responses;
};

/**
 * Open a Claude Code session in Ghostty.
 * Full AppleScript support: working directory matching, focus, new tab with command.
 */
export const openSessionInGhostty = async (
  sessionId: string,
  projectPath: string,
  isActive: boolean,
  activePid?: number,
  terminalMode: string = 'tab',
  customTitle?: string,
  accountLabel?: string,
  timing?: SwitchTiming,
): Promise<void> => {
  const exec = execLine;

  if (isActive) {
    // tty and title in the order the pid's provenance calls for (see
    // terminal-switch.ts), then cwd. tty needs a Ghostty tip build (#63);
    // on stable Ghostty the tty block fails quietly and title/cwd run.
    const order = switchOrderFor(!!activePid && !isGuessedPid(activePid));
    const tmpScript = '/tmp/codev-ghostty-switch.scpt';
    const switchScript = buildGhosttySwitchScript(activePid, customTitle, order, projectPath);
    timing?.mark('script');
    timing?.set({ tool: 'osascript', order, hasTitle: !!customTitle });
    console.log(
      `[ghostty] switch: pid=${activePid ?? 'none'}, order=${order}, customTitle=${customTitle || 'none'}`,
    );
    fs.writeFileSync(tmpScript, switchScript);
    timing?.spawned();
    // Longer than the other scripts' 5 s: Ghostty answers slowly on a busy
    // machine (GHOSTTY_SWITCH_TIMEOUT_S).
    const timeout = scriptTimeoutS('ghostty', 'switch') * 1000;
    exec(`osascript ${tmpScript}`, { encoding: 'utf-8', timeout }, (error: any, stdout: string) => {
      timing?.exited(stdout, !!error?.killed);
      noteSwitchKilled(error, 'Ghostty');
      const result = (stdout || '').trim();
      console.log('[ghostty] switch result:', result, error?.message || '');
      // `not found (loop)` too: the suffix only says how the script looked.
      // No resume command goes on the clipboard: the session is running, and
      // pasting one would start a second process on its transcript.
      if (splitSwitchOutput(result).result === 'not found') reportSwitchMiss('Ghostty');
      try { fs.unlinkSync(tmpScript); } catch {}
    });
  } else {
    const resumeCmd = await resumeCommandToStart(
      sessionId,
      accountLabel,
      projectPath,
      timing,
    );
    return runCommandInTerminal(cdAndResume(projectPath, resumeCmd), resumeCmd, projectPath, 'ghostty', terminalMode, timing);
  }
};

/**
 * Open a Claude Code session in macOS Terminal.app.
 * Similar to iTerm2 but simpler structure: window → tab (no session layer).
 * TTY matching works via `tty of tab`. Uses `do script` for command execution.
 */
export const openSessionInTerminalApp = async (
  sessionId: string,
  projectPath: string,
  isActive: boolean,
  activePid?: number,
  terminalMode: string = 'tab',
  customTitle?: string,
  accountLabel?: string,
  timing?: SwitchTiming,
): Promise<void> => {
  const exec = execLine;

  if (isActive && activePid) {
    // Same two keys and the same provenance rule as the iTerm2 switch.
    const order = switchOrderFor(!isGuessedPid(activePid));
    const tmpScript = '/tmp/codev-terminal-switch.scpt';
    const switchScript = buildTerminalAppSwitchScript(
      activePid,
      customTitle,
      order,
    );
    timing?.mark('script');
    timing?.set({ tool: 'osascript', order, hasTitle: !!customTitle });
    console.log(
      `[Terminal.app] switch: pid=${activePid}, order=${order}, customTitle=${customTitle || 'none'}`,
    );
    fs.writeFileSync(tmpScript, switchScript);
    timing?.spawned();
    exec(`osascript ${tmpScript}`, { encoding: 'utf-8', timeout: 5000 }, (error: any, stdout: string) => {
      timing?.exited(stdout, !!error?.killed);
      noteSwitchKilled(error, 'Terminal.app');
      console.log(`[Terminal.app] switch result: ${(stdout || '').trim()}`, error?.message || '');
      if (splitSwitchOutput(stdout).result === 'not found') reportSwitchMiss('Terminal.app');
      try { fs.unlinkSync(tmpScript); } catch {}
    });
  } else {
    const resumeCmd = await resumeCommandToStart(
      sessionId,
      accountLabel,
      projectPath,
      timing,
    );
    return runCommandInTerminal(cdAndResume(projectPath, resumeCmd), resumeCmd, projectPath, 'terminal', terminalMode, timing);
  }
};

const CMUX_CLI = '/Applications/cmux.app/Contents/Resources/bin/cmux';
/** Every window's workspaces and surfaces, with title and tty (cmux-tree.ts). */
const CMUX_TREE = 'tree --all 2>/dev/null';

/** What a command gave. With an `error` (it failed, or was cut short) `out` is '', never a part of an answer. */
interface CmuxAnswer {
  out: string;
  error: { killed?: unknown } | null;
}

const runForCmux = (command: string): Promise<CmuxAnswer> =>
  new Promise((resolve) => {
    execLine(
      command,
      // The limit the banner names (`noteSwitchKilled`).
      { encoding: 'utf-8', timeout: scriptTimeoutS('cmux') * 1000, maxBuffer: 1024 * 1024 },
      (error: any, out: string) =>
        resolve({ out: error ? '' : out || '', error: error ?? null }),
    );
  });

const askCmux = (args: string): Promise<CmuxAnswer> => runForCmux(`${CMUX_CLI} ${args}`);

const activateCmux = (): Promise<CmuxAnswer> =>
  runForCmux('osascript -e \'tell application "cmux" to activate\'');

/**
 * Go to a surface, and bring cmux forward once it has confirmed that. The
 * first step that fails ends it, and its `error` is the answer.
 */
const showCmuxSurface = async ({ workspace, surface }: CmuxPlace): Promise<CmuxAnswer> => {
  // select-workspace must come first — focus-panel only works on the active workspace
  const selected = await askCmux(`select-workspace --workspace ${workspace}`);
  if (selected.error) return selected;
  const focused = await askCmux(`focus-panel --panel ${surface} --workspace ${workspace}`);
  return focused.error ? focused : activateCmux();
};

/**
 * Open a Claude Code session in cmux.
 * Requires cmux socket mode set to 'automation' or 'allowAll'. When cmux
 * does not answer, a switch to a running session says what to check (it
 * never copies a resume command: that would be a second process on the
 * running session's transcript).
 */
export const openSessionInCmux = async (
  sessionId: string,
  projectPath: string,
  isActive: boolean,
  activePid?: number,
  customTitle?: string,
  accountLabel?: string,
  timing?: SwitchTiming,
): Promise<void> => {
  console.log('[cmux] openSession:', { sessionId, projectPath, isActive, activePid, customTitle });
  if (isActive) {
    // Through cmux's CLI: it has an AppleScript dictionary too, but testing
    // shows `count windows` returns 0. So the tab is looked up here, which
    // names the branch itself, and "exited" is the end of the last command,
    // which is the closing `activate` (until 1.0.105 the CLI call before it).
    timing?.mark('script');
    timing?.set({ tool: 'cmux-cli', hasTitle: !!customTitle });
    timing?.spawned();
    (async () => {
      const tree = await askCmux(CMUX_TREE);
      if (tree.error?.killed) {
        // Too slow, which says nothing about its settings.
        noteSwitchKilled(tree.error, 'cmux');
        return;
      }
      if (!tree.out) {
        // cmux did not answer (socket access denied, or not running). No
        // resume command: the session may still be running, and a second
        // process must not write its transcript. Say what to check instead.
        noteSwitchNotice(CMUX_NO_ANSWER_MESSAGE);
        activateCmux();
        return;
      }
      const pid = await processOf(sessionId, activePid);
      const tty = pid ? await ttyOf(pid) : null;
      const at = findSessionSurface(tree.out, tty, customTitle);
      const error = at && (await showCmuxSurface(at)).error;
      console.log('[cmux] switch:', { tty, found: at, error });
      timing?.set({ branch: !at ? 'none' : error ? null : at.by });
      // Not found: nothing is brought forward, as in the other terminals.
      if (!at) noteSwitchMissed('cmux', null);
      else if (error?.killed) noteSwitchKilled(error, 'cmux');
      else if (error) noteSwitchNotice(CMUX_NOT_SHOWN_MESSAGE);
    })().finally(() => timing?.exited());
  } else {
    const resumeCmd = await resumeCommandToStart(
      sessionId,
      accountLabel,
      projectPath,
      timing,
    );
    // The cmux launch is several CLI calls behind one promise; time it whole.
    timing?.mark('script');
    timing?.set({ tool: 'cmux-cli', branch: 'new-workspace' });
    timing?.spawned();
    return runCommandInTerminal(cdAndResume(projectPath, resumeCmd), resumeCmd, projectPath, 'cmux').finally(
      () => timing?.exited(),
    );
  }
};

/**
 * Open a Claude Code session in a terminal CodeV drives through its CLI
 * (terminals/driven-terminal.ts). A switch that did not reach the tab says
 * so in a banner; like the other terminals it never offers a resume command
 * for a running session (that would be a second writer of its transcript).
 */
const openSessionInDriven = async (
  terminal: DrivenTerminal,
  sessionId: string,
  projectPath: string,
  isActive: boolean,
  activePid?: number,
  accountLabel?: string,
  timing?: SwitchTiming,
): Promise<void> => {
  const resumeCmd = isActive
    ? ''
    : await resumeCommandToStart(sessionId, accountLabel, projectPath, timing);
  timing?.mark('script');
  timing?.set({ tool: 'driven-cli', branch: isActive ? null : 'new-tab' });
  timing?.spawned();
  try {
    if (!isActive) {
      return await runCommandInTerminal(cdAndResume(projectPath, resumeCmd), resumeCmd, projectPath, terminal.id);
    }
    // A guessed process may be another session's, and the terminal can only
    // confirm the pane of the process, not whose session it is.
    const result = activePid && !isGuessedPid(activePid)
      ? await terminal.switchTo(activePid)
      : { kind: 'missed' as const, message: switchMissedMessage(terminal.label, null), late: undefined };
    console.log(`[${terminal.id}] switch: pid=${activePid ?? 'none'} ${result.kind}`);
    if (result.kind === 'missed') noteSwitchNotice(result.message, result.late && { late: true });
  } finally {
    timing?.exited();
  }
};

/**
 * The command line that hands `prompt` to a running background session as
 * its next turn: `cd <project> && <account's claude --resume <id>> '<prompt>'`
 * (background-reply.ts runs it in a hidden pty). Null when the directory
 * cannot be put on a command line safely. It can take seconds (git), so it
 * is asked for before the last look at the session, not after it.
 */
export const hiddenResumeLine = async (
  sessionId: string,
  projectPath: string,
  accountLabel: string | undefined,
  prompt: string,
): Promise<string | null> => {
  if (!projectPath || !isSafeLaunchPath(projectPath) || !/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const label = accountLabel && findAccountByLabel(accountLabel) ? accountLabel : undefined;
  // A prompt starting with `-` would be read as an option (as below).
  const arg = prompt.startsWith('-') ? ` ${prompt}` : prompt;
  // The session's own process takes the prompt and has its Codex account; the
  // one here counts only if that process ends in this very moment.
  const { command } = await buildResumeCommand(sessionId, label, projectPath);
  return `${cdAndResume(projectPath, command)} ${shellQuote(arg)}`;
};

/**
 * Resume a stopped session with `prompt` as its first message (the
 * conversation view's "Resume with this message", via session-reply.ts).
 *
 * The prompt is free text, and every launcher below embeds its command in a
 * shell string and most in an AppleScript literal too — Ghostty's without
 * any escaping. So the prompt never enters those strings: the whole line
 * (`cd <project> && <resume command> '<prompt>'`, the resume command from
 * `buildResumeCommand`, the prompt single-quoted) goes into a script file in
 * a fresh private temp directory, and the terminal is given only
 * `bash '<that file>'`. The script deletes its directory before it resumes.
 * `terminalApp` 'codev' runs it through `runInCodev` (main.ts owns the pty);
 * 'vscode' has no command line to run it in.
 */
const resumeWithPromptUnguarded = async (
  sessionId: string,
  projectPath: string,
  accountLabel: string | undefined,
  prompt: string,
  terminalApp: string,
  terminalMode: string,
  runInCodev?: (command: string) => Promise<boolean>,
): Promise<{ ok: boolean; via: string; message: string; maybeDelivered?: true; killed?: boolean }> => {
  const via = `resume:${terminalApp}`;
  if (!projectPath || !isSafeLaunchPath(projectPath) || !fs.existsSync(projectPath)) {
    return { ok: false, via: 'error', message: 'Cannot resume: the project directory is missing.' };
  }
  if (terminalApp === 'vscode') {
    return {
      ok: false,
      via: 'unsupported',
      message: `Resuming with a message needs a terminal app; the session terminal setting is ${launchTerminalLabel(terminalApp, getCurrentIDEMode())}.`,
    };
  }
  const label = accountLabel && findAccountByLabel(accountLabel) ? accountLabel : undefined;
  // A transcript Claude Code cleaned up but CodeV archived is put back first;
  // when that fails, nothing is launched (the resume could not find it).
  const restoreError = archivedRestoreError(sessionId, projectPath, label);
  if (restoreError !== null) {
    return { ok: false, via: 'error', message: archiveRestoreFailedMessage(restoreError) };
  }
  // A prompt starting with `-` would be read as an option; a leading space
  // keeps it an argument and changes nothing the model sees.
  const arg = prompt.startsWith('-') ? ` ${prompt}` : prompt;
  const { command: resume, codexUnsure } = await buildResumeCommand(
    sessionId,
    label,
    projectPath,
  );
  const line = `${cdAndResume(projectPath, resume)} ${shellQuote(arg)}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-resume-'));
  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  };
  const file = path.join(dir, 'resume.sh');
  if (!isSafeLaunchPath(file) || file.includes("'")) {
    cleanup();
    return { ok: false, via: 'error', message: 'Cannot resume: unusable temp directory.' };
  }
  fs.writeFileSync(
    file,
    `#!/bin/bash\n# Written by CodeV: resume one session with a first prompt; removes itself.\nrm -rf ${shellQuote(dir)}\n${line}\n`,
    { mode: 0o600 },
  );
  const command = `bash ${shellQuote(file)}`;
  try {
    if (terminalApp === 'codev') {
      if (!runInCodev || !(await runInCodev(command))) {
        cleanup();
        return {
          ok: false,
          via,
          message: "CodeV's Term tab is not at a shell prompt (a claude or another program has it); finish that first, or pick another terminal in Settings.",
        };
      }
    } else {
      await runCommandInTerminal(command, command, projectPath, terminalApp, terminalMode);
    }
  } catch (err) {
    const killed = (err as { killed?: unknown } | null)?.killed === true;
    // A tab that opened late still has to find the script; it removes itself.
    if (!killed) cleanup();
    return { ok: false, via, message: `Could not open the terminal: ${(err as Error)?.message ?? String(err)}`, killed, ...(killed ? { maybeDelivered: true as const } : {}) };
  }
  // In the answer too: the full conversation lies over the banner. And in the
  // banner: nobody reads the answer of a loop, or in a view that was closed.
  if (codexUnsure) sayCodexUnsure(projectPath);
  const unsure = codexUnsure
    ? ` ${codexUnsureMessage(path.basename(projectPath))}`
    : '';
  return {
    ok: true,
    via,
    message: `Resuming in ${terminalApp} with your message as its first prompt.${unsure}`,
  };
};

/** The same, once at a time for a session (`resumeGuard`): for a caller that does not hold its claim. */
export const resumeSessionWithPrompt = async (
  ...args: Parameters<typeof resumeWithPromptUnguarded>
): Promise<{ ok: boolean; via: string; message: string; maybeDelivered?: true }> => {
  const [sessionId] = args;
  if (!resumeGuard.claim(sessionId)) {
    return { ok: false, via: 'error', message: `${RESUME_OPENING_MESSAGE} Nothing was sent: send again when it runs.` };
  }
  try {
    const { killed, ...result } = await resumeWithPromptUnguarded(...args);
    if (result.ok || killed) resumeGuard.launched(sessionId);
    else resumeGuard.release(sessionId);
    return result;
  } catch (err) {
    resumeGuard.release(sessionId);
    throw err;
  }
};

/**
 * Copy resume command to clipboard (fallback for unsupported terminals)
 */
export const copyResumeCommand = async (
  sessionId: string,
  projectPath: string,
  accountLabel?: string,
): Promise<string> => {
  const command = cdAndResume(
    projectPath,
    await resumeCommandToStart(sessionId, accountLabel, projectPath),
  );
  const { execFileSync } = require('child_process');
  execFileSync('pbcopy', { input: command });
  return command;
};
