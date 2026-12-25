/**
 * The footer of a Codex window, drawn by CodeV's MCP server, and the usage
 * readings that come with it (docs/session-send-design.md § 7d). Opt-in:
 * `codev account codex mcp install <label> --footer`, then `/statusline` in Codex.
 *
 * Codex (0.178 and later) asks the chosen server for its footer about once a
 * second, with a snapshot of the thread: model, context, limits. So the footer
 * costs no process of its own, and no request to anybody. Shapes: Codex's own
 * reference, `create-statusline/references/statusline.d.ts` in its source.
 *
 * Pure, but for `createUsageKeeper`'s `read` and `write`.
 */

/** Set in the server's command by the installer (a variable, as CODEV_CLAUDE_NOTES). */
export const FOOTER_VAR = 'CODEV_FOOTER';

export const FOOTER_URI = 'ui://codev/footer';
export const FOOTER_STATE_KEY = 'com.openai/codex-statusline-state';

/** What Codex reads from a tool to offer it in `/statusline`. */
export const FOOTER_META = { 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: FOOTER_URI }] } };

interface CodexWindow {
  used_percent: number;
  window_minutes: number | null;
  /** Epoch seconds. */
  resets_at: number | null;
}

/** The parts of Codex's snapshot used here. All of it is optional: Codex says so for some, and other versions may differ. */
export interface FooterState {
  account?: { rate_limits?: { limit_id?: string; limit_name?: string | null; primary_limit?: CodexWindow | null; secondary_limit?: CodexWindow | null }[] };
  thread?: {
    id?: string;
    name?: string | null;
    agent?: { state?: string };
    model?: { display_name?: string; reasoning_level?: string };
    workspace?: { cwd?: string };
    usage?: { context?: { used_tokens?: number; used_percentage?: number } };
  };
}

/** One window of a reading, in the form usage-reading.ts reads. */
export interface UsageWindow {
  kind: string;
  percent: number;
  /** ISO 8601. */
  resetsAt: string | null;
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Codex itself takes a window for five hours or a week when its length is within 5% of that. */
const kindOf = (minutes: number | null | undefined): string => {
  if (!isNumber(minutes) || minutes <= 0) return 'usage';
  const near = (length: number) => Math.abs(minutes - length) <= length * 0.05;
  if (near(300)) return 'five_hour';
  if (near(10_080)) return 'seven_day';
  return minutes >= 1440 ? `${Math.round(minutes / 1440)}_day` : `${Math.max(1, Math.round(minutes / 60))}_hour`;
};

/** The account's limits. Codex 0.180 sends one, the general one; another would carry its name. An account can have none. */
export const usageWindows = (state: FooterState): UsageWindow[] =>
  (Array.isArray(state.account?.rate_limits) ? state.account?.rate_limits ?? [] : []).flatMap((limit, i) =>
    [limit?.primary_limit, limit?.secondary_limit].flatMap((w) =>
      w && isNumber(w.used_percent)
        ? [{
            kind: `${kindOf(w.window_minutes)}${i > 0 ? `_${(limit.limit_name || limit.limit_id || String(i)).toLowerCase().replace(/[^a-z0-9]+/g, '_')}` : ''}`,
            percent: w.used_percent,
            resetsAt: isNumber(w.resets_at) && w.resets_at > 0 ? new Date(w.resets_at * 1000).toISOString() : null,
          }]
        : [],
    ),
  );

type Node = string | null | { type: string; props?: Record<string, unknown>; children?: Node[] };

const text = (color: string | null, ...children: string[]): Node => ({ type: 'text', props: color ? { color } : {}, children });
const row = (...children: (Node | false | undefined)[]): Node => ({
  type: 'row',
  props: { gap: 2, rowGap: 0, wrap: 'wrap' },
  children: children.filter((c): c is Node => !!c),
});
/** Control characters and marks that turn the writing direction have no place in a footer; a name can be long. */
const plain = (s: string, max: number): string => {
  // eslint-disable-next-line no-control-regex
  const clean = [...s.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim()];
  return clean.length > max ? `${clean.slice(0, max - 1).join('')}…` : clean.join('');
};
const thousands = (n: number): string => (n >= 1_000_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

const two = (n: number): string => String(n).padStart(2, '0');
/** `14:20` today, `Thu 14:20` within a week, else the date. */
const when = (iso: string, now: number): string => {
  const d = new Date(iso);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === new Date(now).toDateString()) return clock;
  return d.getTime() - now < 6 * 86_400_000 ? `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${clock}` : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${clock}`;
};

const NAMES: Record<string, string> = { five_hour: '5h', seven_day: 'week' };

/**
 * Two lines: which thread, and what it runs with.
 *
 *   [work]  invoice parser  019b7d6d  shop
 *   gpt-x high  context 20k (10%)  5h 42% → 14:20  week 61% → Thu 09:00
 */
const treeOf = (state: FooterState, account: string, now: number): Node => {
  const t = state.thread ?? {};
  const folder = t.workspace?.cwd?.split('/').filter(Boolean).pop();
  const context = t.usage?.context;
  // Codex's own percentage: it leaves out what a new thread needs anyway, so it is not tokens by window.
  const share = isNumber(context?.used_percentage) ? ` (${Math.round(context?.used_percentage as number)}%)` : '';
  const model = [t.model?.display_name, t.model?.reasoning_level].filter((s): s is string => typeof s === 'string' && !!s).join(' ');
  return {
    type: 'col',
    props: { gap: 0 },
    children: [
      row(
        { type: 'badge', props: { color: 'info' }, children: [plain(account, 20)] },
        !!t.name && { type: 'bold', children: [plain(t.name, 60)] },
        !!t.id && text('status-thread', plain(t.id, 40).slice(0, 8)),
        !!folder && text('status-path', plain(folder, 40)),
      ),
      row(
        !!model && text('status-model', plain(model, 40)),
        isNumber(context?.used_tokens) && text('status-usage', `context ${thousands(context?.used_tokens as number)}${share}`),
        ...usageWindows(state)
          // A window past its reset says nothing any more.
          .filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now)
          .map((w) =>
            text(
              w.percent >= 100 ? 'red' : w.percent >= 80 ? 'yellow' : 'status-limit',
              `${NAMES[w.kind] ?? w.kind.replace(/_/g, ' ')} ${Math.floor(w.percent)}%${w.resetsAt ? ` → ${when(w.resetsAt, now)}` : ''}`,
            ),
          ),
      ),
    ],
  };
};

/** The footer; for a snapshot of another shape at least the account, since Codex stops asking after an error. */
export const footerTree = (state: FooterState, account: string, now: number): Node => {
  try {
    return treeOf(state, account, now);
  } catch {
    return row({ type: 'badge', props: { color: 'info' }, children: [plain(account, 20) || 'codex'] });
  }
};

export interface UsageFile {
  version: 1;
  at: string;
  /** The Codex home: tells the account, whatever it is called. */
  configDir: string;
  windows: UsageWindow[];
}

/** A window open all day says the same: the file then gets a new time this often. */
export const REFRESH_MS = 10 * 60_000;
/** Figures the file does not agree with count after this long; Codex reads them anew at least once a minute. */
export const SETTLED_MS = 3 * 60_000;
const LOOK_AGAIN_MS = 10_000;

/** One moment's reset time can shift by seconds from one read to the next. */
const sameReset = (a: UsageWindow, b: UsageWindow): boolean =>
  a.resetsAt === b.resetsAt || Math.abs(Date.parse(a.resetsAt ?? '') - Date.parse(b.resetsAt ?? '')) < 5 * 60_000;
const sameFigures = (a: readonly UsageWindow[], b: readonly UsageWindow[]): boolean =>
  a.length === b.length && a.every((x) => b.some((y) => x.kind === y.kind && x.percent === y.percent && sameReset(x, y)));
/** Nothing in `mine` is behind `there`: use only grows until a window's reset, and then a later one begins. */
const goesOn = (mine: readonly UsageWindow[], there: readonly UsageWindow[]): boolean =>
  mine.every((m) => {
    const t = there.find((x) => x.kind === m.kind);
    return !t || (sameReset(m, t) ? m.percent >= t.percent : Date.parse(m.resetsAt ?? '') > Date.parse(t.resetsAt ?? ''));
  });

/**
 * Keeps the limits of the snapshots in the account's file: always a whole
 * snapshot, so that its time is true for every figure in it.
 *
 * Codex reads the limits of an account anew at least once a minute in every
 * open window (0.178 and 0.180), so the figures of a snapshot are current,
 * unless that read fails: then a window goes on with old ones. A snapshot
 * therefore counts at once when it goes on from what the file says, or when it
 * has just changed; one that contradicts the file counts when it has stood for
 * some minutes and no other window has written meanwhile. That is what a new
 * login in the same home, or a limit reset early, looks like.
 */
export const createUsageKeeper = (io: {
  configDir: string;
  read: () => unknown;
  write: (file: UsageFile) => void;
  now: () => number;
}) => {
  let said = '';
  let since = 0;
  let changed = false;
  let notBefore = 0;
  return (state: FooterState): void => {
    const windows = usageWindows(state);
    if (!windows.length) return;
    const now = io.now();
    const says = JSON.stringify(windows);
    if (says !== said) {
      changed = said !== '';
      said = says;
      since = now;
      notBefore = 0;
    }
    // Asked once a second: the file is not, not even read.
    if (now < notBefore) return;
    notBefore = now + LOOK_AGAIN_MS;
    const file = io.read() as Partial<UsageFile> | null;
    const there = file?.configDir === io.configDir && Array.isArray(file.windows) ? file.windows : null;
    const at = Date.parse(file?.at ?? '') || 0;
    if (there && sameFigures(windows, there)) {
      if (now - at < REFRESH_MS) {
        notBefore = at + REFRESH_MS;
        return;
      }
    } else if (there && !goesOn(windows, there) && !(changed && since > at) && !(now - since >= SETTLED_MS && now - at >= SETTLED_MS)) {
      return;
    }
    // A write that fails throws, and is tried again after LOOK_AGAIN_MS.
    io.write({ version: 1, at: new Date(now).toISOString(), configDir: io.configDir, windows });
    notBefore = now + REFRESH_MS;
  };
};
