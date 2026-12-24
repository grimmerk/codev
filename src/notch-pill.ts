/**
 * The notch pill (issue #118): a small always-on-top pill at the top of the
 * screen that says how many running sessions need you, and switches to one
 * on click. Opt-in (Settings → Sessions), off by default.
 *
 * This module is pure — which sessions, in what order, what the pill says,
 * and where on screen it goes — so it is unit-tested without Electron.
 * `notch-pill-window.ts` owns the window; `notch-pill-renderer.ts` draws it.
 */

/** At most this many sessions are listed when the pointer is over the pill. */
export const MAX_PILL_ITEMS = 5;

/** The newest session's title in the pill itself, in characters. */
export const MAX_PILL_TITLE = 40;

/** A title in the hover list, in characters. */
export const MAX_LIST_TITLE = 60;

/** The program's one-line reason (OSC 7501 `msg`) in the hover list. */
export const MAX_LIST_DETAIL = 80;

export interface AttentionEntry {
  sessionId: string;
  /** When the session started waiting, unix seconds (the status timestamp). */
  since: number;
  /** The program's own line (OSC 7501 `msg`), when the Term tab reported one. */
  detail?: string;
}

/**
 * The sessions that need the user now, newest first.
 *
 * `statuses` is what the Sessions tab's dots are drawn from: the hook status
 * files merged with the Term tab's OSC 7501 record (`mergeTermStatus`).
 * Only a session whose process is running counts: a status file outlives a
 * session that ended without its SessionEnd hook (a crash, a killed
 * terminal), and a test instance never cleans the directory, so an orange
 * file for a dead session is common — the pill must not wait on it.
 */
export const attentionEntries = (
  statuses: Record<string, unknown>,
  isLive: (sessionId: string) => boolean,
): AttentionEntry[] => {
  const out: AttentionEntry[] = [];
  for (const [sessionId, raw] of Object.entries(statuses || {})) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as { status?: unknown; timestamp?: unknown; msg?: unknown };
    if (e.status !== 'needs-attention') continue;
    if (!isLive(sessionId)) continue;
    const since =
      typeof e.timestamp === 'number' && Number.isFinite(e.timestamp) ? e.timestamp : 0;
    const entry: AttentionEntry = { sessionId, since };
    if (typeof e.msg === 'string' && e.msg.trim()) entry.detail = e.msg;
    out.push(entry);
  }
  // Newest first; the id breaks ties so the order (and the pill's text) does
  // not flicker between two sessions that started waiting in the same second.
  return out.sort(
    (a, b) => b.since - a.since || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
  );
};

/**
 * One line, at most `max` characters (code points, so an emoji or CJK title
 * is never cut in half), with an ellipsis when shortened. Newlines and runs
 * of whitespace collapse to one space: a first prompt is often several lines.
 */
export const clampText = (text: string, max: number): string => {
  const flat = (text || '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  if (chars.length <= max) return flat;
  if (max <= 0) return '';
  if (max === 1) return '…';
  return chars.slice(0, max - 1).join('').trimEnd() + '…';
};

/**
 * The name a session goes by in the pill: the first non-blank of the given
 * candidates (best first — custom or AI title, first prompt, project folder),
 * or its id's first 8 characters when every one is blank.
 */
export const pillTitle = (
  sessionId: string,
  candidates: (string | undefined | null)[],
): string => {
  for (const c of candidates) {
    const t = (c || '').replace(/\s+/g, ' ').trim();
    if (t) return t;
  }
  return sessionId.slice(0, 8);
};

/** "● 1 needs you · <title>", "● 3 need you · <newest title>". */
export const pillLabel = (count: number, newestTitle: string, maxTitle = MAX_PILL_TITLE): string => {
  const head = `● ${count} ${count === 1 ? 'needs' : 'need'} you`;
  const title = clampText(newestTitle, maxTitle);
  return title ? `${head} · ${title}` : head;
};

/**
 * The top line while request cards are up. A card can be there before the
 * session's status says so (the hook and the status file race), and the line
 * is what folds the card: so it is never empty while there is a request.
 */
export const topLine = (
  viewLabel: string,
  requests: readonly { sessionId: string; title: string }[],
): string => {
  if (viewLabel || requests.length === 0) return viewLabel;
  return pillLabel(new Set(requests.map((r) => r.sessionId)).size, requests[0].title);
};

export interface PillItemIn {
  sessionId: string;
  title: string;
  since: number;
  detail?: string;
}

export interface PillView {
  /** False: hide the pill. */
  visible: boolean;
  /** The pill's own text. */
  label: string;
  /** The hover list, newest first, at most MAX_PILL_ITEMS. */
  items: { sessionId: string; title: string; detail?: string; since: number }[];
  /** Sessions waiting beyond the list ("+2 more"). */
  more: number;
}

/** What the pill shows for `items` (already newest first). */
export const pillView = (items: PillItemIn[], max = MAX_PILL_ITEMS): PillView => {
  if (items.length === 0) return { visible: false, label: '', items: [], more: 0 };
  return {
    visible: true,
    label: pillLabel(items.length, items[0].title),
    items: items.slice(0, max).map((i) => {
      const out: PillView['items'][number] = {
        sessionId: i.sessionId,
        title: clampText(i.title, MAX_LIST_TITLE),
        since: i.since,
      };
      if (i.detail) out.detail = clampText(i.detail, MAX_LIST_DETAIL);
      return out;
    }),
    more: Math.max(0, items.length - max),
  };
};

/** "now", "45s", "12m", "3h", "2d" — how long a session has waited. */
export const waitedFor = (sinceSec: number, nowMs: number): string => {
  if (!sinceSec) return '';
  const s = Math.max(0, Math.floor(nowMs / 1000) - sinceSec);
  if (s < 10) return 'now';
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

/**
 * Is the pointer over the pill? Reported on change, so that the window takes
 * the mouse only then. By `mousemove`, not `mouseenter`: a click on Allow
 * hides the window under the pointer, the page gets no `mouseleave` for that,
 * and the next card would get no `mouseenter` either — its first click went
 * through to the app below (measured with real clicks, 2 of 2).
 */
export const createHoverReport = (report: (over: boolean) => void) => {
  let over = false;
  const set = (next: boolean) => {
    if (next === over) return;
    over = next;
    report(next);
  };
  return {
    move: () => set(true),
    leave: () => set(false),
    /** The window was hidden: main has already let go of the mouse. */
    hidden: () => {
      over = false;
    },
  };
};

const EDIT_KEYS = ['a', 'c', 'v', 'x', 'z', 'enter', 'backspace', 'delete', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'meta', 'shift', 'alt', 'control'];

/** A key press the pill's text field may have: with ⌘ only the editing ones, never an app shortcut. */
export const pillKeyAllowed = (input: { meta: boolean; key: string }): boolean =>
  !input.meta || EDIT_KEYS.includes(input.key.toLowerCase());

// --- where the pill goes ---

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayLike {
  id: number;
  bounds: Rect;
  workArea: Rect;
  /** Electron's `Display.internal`: the built-in panel. */
  internal?: boolean;
}

/**
 * The menu bar on a display with a camera notch is as tall as the notch
 * (37–38 pt on the 14" and 16" MacBook Pro and the 13"/15" Air); on every
 * other display it is 24–25 pt. Electron exposes no notch geometry
 * (`NSScreen.auxiliaryTopLeftArea` needs native code), so the menu bar's
 * height — `workArea.y - bounds.y` — is the signal.
 */
export const NOTCH_MENU_BAR_MIN = 30;

/**
 * How far down a built-in display's pill starts when the menu bar's height
 * says nothing (it is set to hide automatically, so the work area starts at
 * the top). The pill must never sit in the notch's own row, where the
 * camera housing would hide its middle.
 */
export const BUILT_IN_SAFE_TOP = 38;

export const menuBarHeight = (d: DisplayLike): number =>
  Math.max(0, d.workArea.y - d.bounds.y);

export const looksNotched = (d: DisplayLike): boolean =>
  !!d.internal && menuBarHeight(d) >= NOTCH_MENU_BAR_MIN;

/**
 * The pill window's bounds on `d`: horizontally centred (the notch is at the
 * centre of the display), its top edge right under the menu bar. On a
 * built-in display it is never higher than BUILT_IN_SAFE_TOP, so a hidden
 * menu bar cannot put it behind the notch.
 */
export const pillBounds = (d: DisplayLike, size: { width: number; height: number }): Rect => {
  const top = Math.max(menuBarHeight(d), d.internal ? BUILT_IN_SAFE_TOP : 0);
  const width = Math.min(size.width, d.bounds.width);
  return {
    x: Math.round(d.bounds.x + (d.bounds.width - width) / 2),
    y: d.bounds.y + top,
    width,
    height: size.height,
  };
};

/** The part of Electron's `screen` the placement reads. */
export interface ScreenLike {
  getPrimaryDisplay: () => DisplayLike;
}

/**
 * Where the pill goes: always on the main display (the one with the menu
 * bar), where the user is looking. With an external monitor as main, a
 * notched laptop screen beside it is not where the eye is
 * (grimmerk/codev#245), so the other displays are not consulted. When the
 * main display is itself a notched built-in one, the pill sits under the
 * notch and is drawn as the notch grown down (`notched`).
 */
export const pillPlacement = (
  screen: ScreenLike,
  size: { width: number; height: number },
): { bounds: Rect; notched: boolean } => {
  const primary = screen.getPrimaryDisplay();
  return { bounds: pillBounds(primary, size), notched: looksNotched(primary) };
};
