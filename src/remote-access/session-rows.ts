/**
 * The rows the remote page shows, built from the same data the Sessions tab
 * reads (history scan, enrichment titles, the `ps` join, the status hooks).
 * Pure: `main.ts` gathers the inputs with the producers the renderer's IPC
 * handlers call, and this only shapes them.
 */
import { dotStatus } from '../session-dot-status';

export type RemoteStatus = 'working' | 'idle' | 'needs-attention' | null;

/** The statuses as the window has them (answered-status.ts laid over the hook's files), by session id. */
export type RemoteStatuses = Record<string, { status?: string; timestamp?: number; source?: string; busy?: boolean } | undefined>;

export interface RemoteSessionInput {
  sessionId: string;
  project: string;
  projectName: string;
  firstUserMessage: string;
  lastUserMessage: string;
  lastTimestamp: number;
  accountLabel?: string;
  accountIsAnchor?: boolean;
}

export interface RemoteSessionRow {
  id: string;
  title: string;
  /** True when `title` is a /rename or generated title, not the first prompt. */
  titled: boolean;
  lastPrompt: string;
  project: string;
  /** Empty for the anchor account, as in the Sessions tab. */
  account: string;
  /** null when the process list could not be read this time. */
  live: boolean | null;
  /** Only for live sessions; a dead session's leftover status file means nothing. */
  status: RemoteStatus;
  /** Epoch ms of the latest thing we know happened. */
  lastActivity: number;
}

export interface BuildRowsArgs {
  sessions: RemoteSessionInput[];
  titles: Map<string, string> | Record<string, string>;
  /** null when the `ps` join failed — unknown, never "nothing is running". */
  liveIds: Set<string> | null;
  statuses: RemoteStatuses;
}

const MAX_TEXT = 300;

export const clip = (text: string, max = MAX_TEXT): string => {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * What a session does, for its row and for its conversation: the colour its
 * dot has in the window. `live` false: a leftover file means nothing.
 */
export const remoteStatus = (statuses: RemoteStatuses, id: string, live: boolean | null, now = Date.now()): RemoteStatus => {
  const entry = live === false ? undefined : statuses[id];
  const s = entry && dotStatus(entry, now / 1000);
  return s === 'working' || s === 'idle' || s === 'needs-attention' ? s : null;
};

const rank = (r: RemoteSessionRow): number =>
  r.status === 'needs-attention' ? 0 : r.live ? 1 : 2;

/**
 * One row per session id (first occurrence wins), ordered: needs attention,
 * then the other live sessions, then the rest — each group newest first.
 */
export const buildRemoteRows = ({
  sessions,
  titles,
  liveIds,
  statuses,
}: BuildRowsArgs): RemoteSessionRow[] => {
  const titleOf = (id: string): string | undefined =>
    titles instanceof Map ? titles.get(id) : titles[id];
  const seen = new Set<string>();
  const rows: RemoteSessionRow[] = [];
  for (const s of sessions) {
    if (!s || seen.has(s.sessionId)) continue;
    seen.add(s.sessionId);
    const custom = titleOf(s.sessionId)?.trim();
    const live = liveIds ? liveIds.has(s.sessionId) : null;
    const status = remoteStatus(statuses, s.sessionId, live);
    const statusAt = status ? (statuses[s.sessionId]?.timestamp ?? 0) * 1000 : 0;
    rows.push({
      id: s.sessionId,
      title: clip(custom || s.firstUserMessage || s.projectName || s.sessionId, 160),
      titled: !!custom,
      lastPrompt: clip(s.lastUserMessage),
      project: s.projectName || s.project,
      account: s.accountIsAnchor ? '' : s.accountLabel || '',
      live,
      status,
      lastActivity: Math.max(s.lastTimestamp || 0, statusAt),
    });
  }
  return rows.sort((a, b) => rank(a) - rank(b) || b.lastActivity - a.lastActivity);
};
