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

const kindOf = (minutes: number | null | undefined): string =>
  minutes === 300 ? 'five_hour' : minutes === 10_080 ? 'seven_day' : !isNumber(minutes) ? 'usage' : minutes % 1440 === 0 ? `${minutes / 1440}_day` : `${Math.round(minutes / 60)}_hour`;

/** The account's limits. Codex lists its general one first; those of single models carry their name. An account can have none. */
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
/** Control characters have no place in a terminal's footer; a name can be long. */
const plain = (s: string, max: number): string => {
  // eslint-disable-next-line no-control-regex
  const clean = [...s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()];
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
export const footerTree = (state: FooterState, account: string, now: number): Node => {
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

export interface UsageFile {
  version: 1;
  at: string;
  /** The Codex home: tells the account, whatever it is called. */
  configDir: string;
  windows: UsageWindow[];
}

const sameWindow = (a: UsageWindow, b: UsageWindow): boolean =>
  a.kind === b.kind && Math.abs(Date.parse(a.resetsAt ?? '') - Date.parse(b.resetsAt ?? '')) < 60_000;

/**
 * Does `mine` tell something that `there` does not? Every open thread of the
 * account sends its own snapshot each second, an idle one the numbers of an
 * hour ago. Within one window use only grows, so the higher figure is the
 * newer one; a window with a later reset is a newer window.
 */
export const isNews = (mine: readonly UsageWindow[], there: readonly UsageWindow[]): boolean =>
  mine.some((m) => {
    const same = there.find((t) => sameWindow(m, t));
    if (same) return m.percent > same.percent;
    const other = there.find((t) => t.kind === m.kind);
    return !other || Date.parse(m.resetsAt ?? '') > Date.parse(other.resetsAt ?? '');
  });

/**
 * Writes the limits of the snapshots to the account's file, only when they say
 * something new: `at` is then the time they were first seen, never a later one.
 */
export const createUsageKeeper = (io: {
  configDir: string;
  read: () => unknown;
  write: (file: UsageFile) => void;
  now: () => number;
}) => {
  let last = '';
  return (state: FooterState): void => {
    const windows = usageWindows(state);
    const said = JSON.stringify(windows);
    // Once a second the same: nothing is read or written for that.
    if (!windows.length || said === last) return;
    last = said;
    const file = io.read() as Partial<UsageFile> | null;
    const there = Array.isArray(file?.windows) ? file?.windows ?? [] : [];
    if (!isNews(windows, there)) return;
    // Of each window the newer one: mine can be newer in one and older in another.
    const kept = there.filter((t) => !windows.some((m) => m.kind === t.kind && isNews([m], [t])));
    const news = windows.filter((m) => !kept.some((t) => t.kind === m.kind));
    io.write({ version: 1, at: new Date(io.now()).toISOString(), configDir: io.configDir, windows: [...news, ...kept] });
  };
};
