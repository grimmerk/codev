/**
 * The notch pill's window (issue #118). Main process only.
 *
 * One small transparent window, created when the setting is turned on and
 * destroyed when it is turned off. It is shown (without taking focus) while
 * at least one running session needs the user, and hidden otherwise.
 *
 * - It never takes focus by itself: `focusable: false`, `type: 'panel'` (a
 *   non-activating NSPanel) and `showInactive()`. Clicking it switches to a
 *   session without bringing CodeV forward — on macOS 27 only with the native
 *   help of `pill-no-activate.ts` (electron/electron#53889).
 * - One exception, by the user's click: the own-text field of a question
 *   needs the keyboard. `setKeyboard(true)` then makes the panel the key
 *   window; the app in front stays the active one (a panel can be key
 *   without its app being active), and gets the keyboard back when the text
 *   is sent, on Esc, on a click anywhere else, and whenever the card goes.
 * - It is not a window you can reach: no Dock or ⌘-Tab entry (a panel),
 *   `hiddenInMissionControl`, on every Space.
 * - It shows over full-screen apps too (`visibleOnFullScreen`): a full-screen
 *   terminal or editor is exactly where a waiting session elsewhere goes
 *   unnoticed. `skipTransformProcessType` keeps Electron from hiding the Dock
 *   icon to get there (it would, in the normal app mode, on every call).
 * - The window is larger than the pill (the hover list needs room), so it
 *   ignores the mouse except while the pointer is over the pill or its list:
 *   the renderer reports enter/leave and the window toggles
 *   `setIgnoreMouseEvents` (forwarded moves keep that report working).
 *
 * Which sessions, the text and the position are pure (`notch-pill.ts`).
 */
import * as path from 'path';

import { BrowserWindow, screen } from 'electron';

import type { PendingView } from './permission-approval';

import {
  attentionEntries,
  pillKeyAllowed,
  pillPlacement,
  pillTitle,
  pillView,
  type PillView,
} from './notch-pill';

/**
 * Room for the pill and a five-row hover list, or a permission card (T2).
 * The window lets the mouse through except over the pill, so its size
 * costs nothing where it is empty.
 */
export const PILL_WINDOW_SIZE = { width: 460, height: 540 };

/** A permission request as the pill's card shows it (T2). */
export interface RequestCard extends PendingView {
  /** The session's name (title, first prompt, project folder). */
  title: string;
}

/** While shown, look again this often for a session that exited while waiting. */
const RECHECK_MS = 10_000;

export interface PillSession {
  sessionId: string;
  project: string;
  pid: number;
  accountLabel?: string;
  /**
   * Best first: custom or AI title, first prompt, project folder. A function:
   * only the waiting sessions' titles are read, not every running one's.
   */
  titleCandidates: () => (string | undefined)[];
}

export interface NotchPillDeps {
  /** The renderer page (webpack entry) and the shared preload. */
  url: string;
  preload: string;
  /** Running sessions by id (the same detection the Sessions tab uses). */
  liveSessions: () => Promise<Map<string, PillSession>>;
  /** Switch to a running session through the Sessions tab's own path. */
  open: (s: PillSession, title: string) => void;
  /** The window title, so a test instance's window is told apart. */
  title: string;
  /**
   * Make clicks on the window with this native handle leave the active app
   * alone (pill-no-activate.ts). Called before each time the pill is shown.
   */
  preventActivation?: (handle: Buffer) => boolean;
  /** Allow / Deny / an answer on a request card (T2); the broker checks all of it. */
  decide?: (id: unknown, sessionId: unknown, nonce: unknown, behavior: unknown, choices?: unknown) => void;
}

export class NotchPill {
  private win: BrowserWindow | null = null;
  private statuses: Record<string, unknown> = {};
  private shown: Map<string, PillSession & { title: string }> = new Map();
  private view: PillView = { visible: false, label: '', items: [], more: 0 };
  private requests: RequestCard[] = [];
  private requestsSeq = 0;
  /** How many cards the window last drew (with `view.visible`: is it up). */
  private shownRequests = 0;
  /** The panel has the keyboard, for the own-text field of a question. */
  private keyboard = false;
  /** The request whose field was clicked. */
  private keyboardFor: unknown = null;
  private recheck: ReturnType<typeof setInterval> | null = null;
  private refreshing = false;
  private refreshAgain = false;
  private readonly onDisplays = () => this.place();

  constructor(private readonly deps: NotchPillDeps) {}

  get enabled(): boolean {
    return this.win !== null;
  }

  /** Turn the pill on (create its hidden window) or off (destroy it). */
  setEnabled(on: boolean): void {
    if (on && !this.win) this.create();
    if (!on && this.win) this.destroy();
  }

  /**
   * New statuses (hook files merged with the Term tab's record). Merged into
   * what is known, as the Sessions tab does: a status the JSONL scan found
   * exists only in the `get-session-statuses` answer, and a watcher update
   * without it must not drop it. A session that ended drops out by the
   * liveness check, not by its entry disappearing.
   */
  update(statuses: Record<string, unknown>): void {
    this.statuses = { ...this.statuses, ...statuses };
    void this.refresh();
  }

  /** Status hooks turned off: there is nothing to wait on any more. */
  clear(): void {
    this.statuses = {};
    void this.refresh();
  }

  /** The pill or one of its rows was clicked. */
  open(sessionId: unknown): void {
    if (typeof sessionId !== 'string') return;
    // Only a session the pill is showing: the id comes from a renderer.
    const s = this.shown.get(sessionId);
    if (!s) return;
    this.deps.open(s, s.title);
  }

  /**
   * The pending permission requests changed (T2). Titles come from the same
   * detection the pill uses for waiting sessions; a session it cannot find
   * (not detected yet) goes by its project folder.
   */
  async setRequests(pending: PendingView[]): Promise<void> {
    const seq = ++this.requestsSeq;
    let live = new Map<string, PillSession>();
    if (pending.length > 0) {
      try {
        live = await this.deps.liveSessions();
      } catch {
        // titles fall back to the folder
      }
    }
    if (seq !== this.requestsSeq) return; // a newer list arrived meanwhile
    this.requests = pending.map((p) => {
      const s = live.get(p.sessionId);
      const title = s
        ? pillTitle(p.sessionId, s.titleCandidates())
        : pillTitle(p.sessionId, [p.cwd ? path.basename(p.cwd) : '']);
      return { ...p, title };
    });
    // The question that was being typed into may be gone, others waiting or not.
    if (!this.requests.some((r) => r.id === this.keyboardFor)) this.setKeyboard(false);
    this.render(this.view);
  }

  /** A card's Allow, Deny or answer. */
  decide(id: unknown, sessionId: unknown, nonce: unknown, behavior: unknown, choices?: unknown): void {
    this.setKeyboard(false);
    this.deps.decide?.(id, sessionId, nonce, behavior, choices);
  }

  /**
   * The user clicked into the own-text field (true), or is done with it.
   * Only a pending question can ask for the keyboard: `id` comes from a
   * renderer.
   */
  setKeyboard(on: unknown, id?: unknown): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    if (on === true) {
      if (!win.isVisible() || !this.requests.some((r) => r.id === id && r.questions)) return;
      this.keyboardFor = id;
      if (this.keyboard) return;
      this.keyboard = true;
      win.setFocusable(true);
      // For a panel, Electron makes the window key and leaves the active app alone.
      win.focus();
      return;
    }
    if (!this.keyboard) return;
    this.keyboard = false;
    win.setFocusable(false);
    if (!win.isFocused()) return; // a click elsewhere has taken it already
    // `blur` takes the window off screen and puts it back behind the others:
    // the active app's window is the key window again. Then show it, inactive.
    const shown = win.isVisible();
    win.blur();
    if (shown) win.showInactive();
  }

  /** A card's "Open": switch to that session, if it is running. */
  async openRequest(sessionId: unknown): Promise<void> {
    if (typeof sessionId !== 'string') return;
    if (!this.requests.some((r) => r.sessionId === sessionId)) return;
    let s: PillSession | undefined;
    try {
      s = (await this.deps.liveSessions()).get(sessionId);
    } catch (err) {
      console.error('[notch-pill] could not find the session to open:', err);
      return;
    }
    if (!s) return;
    this.deps.open(s, pillTitle(sessionId, s.titleCandidates()));
  }

  /** For tests and diagnostics: the request cards shown now. */
  currentRequests(): RequestCard[] {
    return this.requests;
  }

  /** The pointer entered (true) or left (false) the pill or its list. */
  setInteractive(on: unknown): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (on === true) this.win.setIgnoreMouseEvents(false);
    else this.win.setIgnoreMouseEvents(true, { forward: true });
  }

  /** For tests and diagnostics: what the pill shows now. */
  currentView(): PillView {
    return this.view;
  }

  private async refresh(): Promise<void> {
    if (!this.win) return;
    // One refresh at a time; a burst of status changes coalesces into one
    // more pass rather than queueing a detection per file event.
    if (this.refreshing) {
      this.refreshAgain = true;
      return;
    }
    this.refreshing = true;
    try {
      do {
        this.refreshAgain = false;
        await this.refreshOnce();
      } while (this.refreshAgain);
    } catch (err) {
      console.error('[notch-pill] refresh failed:', err);
    } finally {
      this.refreshing = false;
    }
  }

  private async refreshOnce(): Promise<void> {
    // Detecting running sessions spawns `ps`; skip it when nothing waits.
    const waiting = attentionEntries(this.statuses, () => true);
    let live = new Map<string, PillSession>();
    if (waiting.length > 0) live = await this.deps.liveSessions();
    const entries = attentionEntries(this.statuses, (id) => live.has(id));
    const shown = new Map<string, PillSession & { title: string }>();
    const items = entries.map((e) => {
      const s = live.get(e.sessionId) as PillSession;
      const title = pillTitle(e.sessionId, s.titleCandidates());
      shown.set(e.sessionId, { ...s, title });
      return { sessionId: e.sessionId, title, since: e.since, detail: e.detail };
    });
    this.shown = shown;
    this.render(pillView(items));
  }

  private render(view: PillView): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const was = this.view.visible || this.shownRequests > 0;
    this.view = view;
    this.shownRequests = this.requests.length;
    win.webContents.send('notch-pill-state', view);
    win.webContents.send('notch-pill-requests', this.requests);
    const now = view.visible || this.requests.length > 0;
    if (now && !was) {
      this.place();
      this.deps.preventActivation?.(win.getNativeWindowHandle());
      win.showInactive();
      this.startRecheck();
    } else if (!now && was) {
      this.setKeyboard(false);
      win.hide();
      this.setInteractive(false);
      this.stopRecheck();
    }
  }

  private startRecheck(): void {
    if (this.recheck) return;
    // A session that exits while it waits fires no hook (SessionEnd may not
    // run on a killed terminal); look again while the pill is up.
    this.recheck = setInterval(() => void this.refresh(), RECHECK_MS);
  }

  private stopRecheck(): void {
    if (this.recheck) clearInterval(this.recheck);
    this.recheck = null;
  }

  private place(): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const { bounds, notched } = pillPlacement(screen, PILL_WINDOW_SIZE);
    win.setBounds(bounds);
    win.webContents.send('notch-pill-placement', { notched });
  }

  private create(): void {
    const win = new BrowserWindow({
      ...PILL_WINDOW_SIZE,
      title: this.deps.title,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      // Never `closable: false`: Electron cancels every quit (and update) of the
      // app at a window that refuses to close. ⌘W is stopped below.
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hiddenInMissionControl: true,
      // macOS: an NSPanel that does not activate the app when clicked (on
      // macOS 27 that takes `preventActivation`, see render).
      type: 'panel',
      webPreferences: {
        preload: this.deps.preload,
        backgroundThrottling: false,
      },
    });
    // The menu bar's own level: above normal and floating windows.
    win.setAlwaysOnTop(true, 'status');
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    win.setIgnoreMouseEvents(true, { forward: true });
    // While it has the keyboard, the app menu's shortcuts would act on it:
    // ⌘R reloads the page (the text is lost), ⌘W closes the pill, ⌘Q quits
    // CodeV while another app is the active one. Only editing keys pass.
    win.webContents.on('before-input-event', (event, input) => {
      if (!pillKeyAllowed(input)) event.preventDefault();
    });
    // A click in another window took the keyboard.
    win.on('blur', () => this.setKeyboard(false));
    win.webContents.on('did-finish-load', () => {
      // A reload (dev) or a late first load: send what is current.
      win.webContents.send('notch-pill-state', this.view);
      win.webContents.send('notch-pill-requests', this.requests);
      this.place();
    });
    void win.loadURL(this.deps.url);
    this.win = win;
    this.view = { visible: false, label: '', items: [], more: 0 };
    this.shownRequests = 0;
    screen.on('display-added', this.onDisplays);
    screen.on('display-removed', this.onDisplays);
    screen.on('display-metrics-changed', this.onDisplays);
    void this.refresh();
  }

  private destroy(): void {
    this.stopRecheck();
    screen.removeListener('display-added', this.onDisplays);
    screen.removeListener('display-removed', this.onDisplays);
    screen.removeListener('display-metrics-changed', this.onDisplays);
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.keyboard = false;
    this.shown = new Map();
    this.requests = [];
    this.shownRequests = 0;
    this.view = { visible: false, label: '', items: [], more: 0 };
  }
}
