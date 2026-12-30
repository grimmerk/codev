/**
 * Main-process glue for remote access: fills the server's data providers
 * with the same producers the Sessions tab's IPC handlers call
 * (`readClaudeSessions`, `searchClaudeSessions`, `loadSessionEnrichment`,
 * `collectLiveSessions`, `readAllStatuses`, `getSessionIdentity`), and
 * registers the Settings IPC. Kept out of main.ts so main.ts gains two lines.
 */
import { ipcMain } from 'electron';
import settings from 'electron-settings';

import {
  getSessionIdentity,
  loadSessionEnrichment,
  locateSessionTranscript,
  readClaudeSessions,
  searchClaudeSessions,
} from '../claude-session-utility';
import type { ClaudeSession } from '../claude-session-utility';
import { collectLiveSessions, LiveSession, LiveSessionsReport } from '../live-sessions';
import { readAllStatuses } from '../session-status-hooks';
import { readTurnState } from '../session-turn-service';
import { createRemoteAccessController, EnableOptions } from './controller';
import type { SessionAsks } from '../session-asks';
import { answerFromPhone, RemoteAnswer, RemoteAnswerResult } from './answer-adapter';
import { createPhoneReader, phoneAsk, phoneCall, withoutAsked } from './phone-items';
import { featureUse } from '../main/ipc/feature-use';
import { deliverRemoteReply, REPLY_AVAILABLE, RemoteReplyConfirm } from './reply-adapter';
import type { RemoteTranscript } from './server';
import { buildRemoteRows, RemoteStatus } from './session-rows';

/** The open questions; main.ts has the broker behind them. */
let sessionAsks: SessionAsks | null = null;

const LIST_LIMIT = 60;
// Measured with 50 live sessions: one `ps` join is ~1 s, so a phone polling
// every 4 s shares one join per 8 s.
const LIVE_TTL_MS = 8000;
// Enrichment greps every changed transcript; a phone polling every few
// seconds must not turn that into a constant scan of the live ones.
const ENRICH_TTL_MS = 30_000;
// A cold scan took 18 s on the first request (measured); the list does not
// wait that long — rows fall back to the first prompt until titles arrive.
const ENRICH_FIRST_WAIT_MS = 1500;
// A phone polls a session every 4 s. Its last messages are almost always in
// the transcript's last megabyte, but a tool-heavy turn can push them far
// back, and without a limit every poll would walk the whole file (hundreds
// of MB) to find them. Older messages than this are not reachable from the
// page; the Sessions tab's conversation view still reads all of it.
const READ_SESSION_MAX_BYTES = 16 * 1024 * 1024;
const readPhoneTranscript = createPhoneReader(READ_SESSION_MAX_BYTES);
// Session metadata by id (project, account, first prompt) from the merged
// history.jsonl files — a full parse of every account's history (13 MB here)
// on each poll otherwise. A session new since the last build is found by its
// running process (`locate` falls back to the ps join) until the next one.
const KNOWN_TTL_MS = 20_000;

let live: { at: number; report: LiveSessionsReport | null; pending: Promise<void> | null } = {
  at: 0,
  report: null,
  pending: null,
};

/**
 * The `ps` join, shared by concurrent callers; the last good report survives
 * a failure. Stale-while-refreshing: once there is a report, a request never
 * waits for `ps` (measured 1.3–2.3 s per join with 50 live sessions) — it
 * gets the last one and the refresh runs behind it.
 */
const liveReport = async (): Promise<LiveSessionsReport | null> => {
  if (Date.now() - live.at < LIVE_TTL_MS) return live.report;
  if (!live.pending) {
    live.pending = collectLiveSessions()
      .then((r) => {
        live = { at: Date.now(), report: r, pending: null };
      })
      .catch((err) => {
        console.error('[remote-access] live sessions failed:', err?.message || err);
        live = { ...live, at: Date.now(), pending: null };
      });
  }
  if (!live.report) await live.pending;
  return live.report;
};

let enrich: { at: number; titles: Map<string, string>; pending: Promise<void> | null } = {
  at: 0,
  titles: new Map(),
  pending: null,
};

const titlesFor = async (sessions: ClaudeSession[]): Promise<Map<string, string>> => {
  if (Date.now() - enrich.at >= ENRICH_TTL_MS && !enrich.pending) {
    enrich.pending = loadSessionEnrichment(sessions)
      .then((r) => {
        enrich = { at: Date.now(), titles: r.titles, pending: null };
      })
      .catch(() => {
        enrich = { ...enrich, at: Date.now(), pending: null };
      });
  }
  // Wait briefly, and only the first time; later calls use the (shared,
  // accumulating) map the last scan returned.
  if (enrich.titles.size === 0 && enrich.pending) {
    await Promise.race([
      enrich.pending,
      new Promise((resolve) => setTimeout(resolve, ENRICH_FIRST_WAIT_MS)),
    ]);
  }
  return enrich.titles;
};

const hooksEnabled = async (): Promise<boolean> =>
  (await settings.get('session-status-hooks')) !== false;

let known: { at: number; byId: Map<string, ClaudeSession> } = { at: 0, byId: new Map() };

/** `getSessionsByIds`, from a map rebuilt at most every KNOWN_TTL_MS. */
const knownSessions = (ids: string[]): ClaudeSession[] => {
  if (ids.length === 0) return [];
  if (Date.now() - known.at >= KNOWN_TTL_MS) {
    const all = readClaudeSessions(Number.MAX_SAFE_INTEGER);
    known = { at: Date.now(), byId: new Map(all.map((s) => [s.sessionId, s])) };
  }
  return ids.map((id) => known.byId.get(id)).filter((s): s is ClaudeSession => !!s);
};

const liveIdsOf = (r: LiveSessionsReport | null): Set<string> | null =>
  r ? new Set(r.live.map((l) => l.sessionId).filter((x): x is string => !!x)) : null;

const listSessions = async (query: string) => {
  const q = query.trim();
  const base = q ? searchClaudeSessions(q, LIST_LIMIT).sessions : readClaudeSessions(LIST_LIMIT);
  const report = await liveReport();
  const liveIds = liveIdsOf(report);
  let sessions = base;
  if (!q && liveIds) {
    // Every running session belongs on the remote list, even one older than the window.
    const have = new Set(base.map((s) => s.sessionId));
    const missing = [...liveIds].filter((id) => !have.has(id));
    if (missing.length) sessions = [...base, ...knownSessions(missing)];
  }
  const titles = await titlesFor(sessions);
  const statuses = (await hooksEnabled()) ? readAllStatuses() : new Map();
  return buildRemoteRows({ sessions, titles, liveIds, statuses });
};

const locate = async (id: string) => {
  const session = knownSessions([id])[0];
  const report = await liveReport();
  const proc: LiveSession | undefined = report?.live.find((l) => l.sessionId === id);
  return { known: session, proc, report };
};

const readSession = async (id: string, limit: number): Promise<RemoteTranscript | null> => {
  const { known, proc, report } = await locate(id);
  const project = known?.project ?? proc?.cwd ?? '';
  if (!project) return null;
  const identity = await getSessionIdentity(
    id,
    project,
    known?.accountLabel ?? proc?.accountLabel,
    known?.firstUserMessage,
  );
  const { items, hasMore } = identity.transcriptPath
    ? readPhoneTranscript(identity.transcriptPath, limit)
    : { items: [], hasMore: false };
  const isLive = report ? !!proc : null;
  // The same check as the row's `expired` marker: gone everywhere, archive included.
  const expired =
    isLive === false &&
    locateSessionTranscript(id, project, known?.accountLabel ?? proc?.accountLabel) === null;
  let status: RemoteStatus = null;
  if (isLive !== false && (await hooksEnabled())) {
    const s = readAllStatuses().get(id)?.status;
    status = s === 'working' || s === 'idle' || s === 'needs-attention' ? s : null;
  }
  const turn =
    isLive !== false && identity.transcriptPath ? await readTurnState(id, identity.transcriptPath) : null;
  // Claude Code's own word beats the hook's file, which may have missed an event or be off.
  if (turn?.state === 'running') status = 'working';
  else if (turn?.state === 'waiting') status = 'needs-attention';
  else if (turn?.state === 'none' && status === 'working') status = 'idle';
  const waits = isLive !== false && sessionAsks ? await sessionAsks.of(id, identity.transcriptPath ?? undefined) : null;
  const now = turn?.state === 'running' ? turn : null;
  return {
    title: identity.title || known?.firstUserMessage || id,
    project: known?.projectName || project,
    account: known?.accountIsAnchor ? '' : known?.accountLabel || proc?.accountLabel || '',
    live: isLive,
    status,
    turn: now && { startedAt: now.startedAt, tools: now.tools, ...(now.call ? { call: phoneCall(now.call) } : {}) },
    ask: waits?.ask ? phoneAsk(waits.ask) : null,
    why: status === 'needs-attention' ? (waits?.why ?? '') : '',
    items: withoutAsked(items, waits?.ask ?? null),
    hasMore,
    expired,
  };
};

const reply = async (id: string, text: string, confirm: RemoteReplyConfirm, typed: boolean) => {
  const { known, proc } = await locate(id);
  const result = await deliverRemoteReply(
    {
      sessionId: id,
      project: known?.project ?? proc?.cwd ?? '',
      accountLabel: known?.accountLabel ?? proc?.accountLabel,
      pid: proc?.pid,
      tty: proc?.tty,
      typed,
    },
    text,
    confirm,
  );
  if (result.ok) featureUse.count('reply.phone');
  return result;
};

const answer = async (a: RemoteAnswer): Promise<RemoteAnswerResult> => {
  if (!sessionAsks) return { ok: false, via: 'over', message: 'Nothing was sent.' };
  const result = answerFromPhone(sessionAsks, a);
  if (result.via !== 'confirm-answer') console.log(`[permission] answer from the phone page: ${result.via}`);
  if (result.ok) featureUse.count('answer.phone');
  return result;
};

export const remoteAccess = createRemoteAccessController({
  server: {
    listSessions,
    readSession,
    reply,
    answer,
    replyAvailable: () => REPLY_AVAILABLE,
  },
});

/**
 * At app quit: take CodeV's Serve entry down (it is added again at the next
 * start). Synchronous; never throws.
 */
export const shutdownRemoteAccess = (): void => remoteAccess.shutdownSync();

/** Register the Settings IPC and bring an enabled setup back up. Call once at startup. */
export const initRemoteAccess = (asks: SessionAsks): void => {
  sessionAsks = asks;
  ipcMain.handle('remote-access-get-state', () => remoteAccess.getState());
  ipcMain.handle('remote-access-enable', (_event, opts: unknown) => {
    const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>;
    const clean: EnableOptions = {};
    if (typeof o.localPort === 'number') clean.localPort = o.localPort;
    if (typeof o.httpsPort === 'number') clean.httpsPort = o.httpsPort;
    if (Array.isArray(o.allowedLogins)) {
      clean.allowedLogins = o.allowedLogins.filter((x): x is string => typeof x === 'string');
    }
    return remoteAccess.enable(clean);
  });
  ipcMain.handle('remote-access-disable', () => remoteAccess.disable());
  ipcMain.handle('remote-access-rotate-token', () => remoteAccess.rotateToken());
  remoteAccess.start().catch((err) => {
    console.error('[remote-access] start failed:', err?.message || err);
  });
};
