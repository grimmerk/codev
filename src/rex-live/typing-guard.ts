/**
 * When may keys go into the Rex pane on screen? The pane is a running
 * session of yours, often with a question on it that one key answers. So the
 * view opens **watching**: nothing is sent. Typing begins with a click into
 * the terminal or with ⌘↩, and it ends when the window or the tab is left.
 *
 * What the rule is for: a key that was meant for something else, because the
 * focus was not where you thought, or because it was pressed twice.
 *
 * | Danger | Rule |
 * | --- | --- |
 * | You take the pane for CodeV's own shell, press ↩ for a new line and type | ↩ begins nothing, as no key of a shell does; ⌘↩ is none |
 * | ↩ comes along with what began the typing | No ↩ is sent for `SETTLE_MS` |
 * | A key is held down while typing begins | Its repeats are not sent |
 */
export const SETTLE_MS = 500;

export interface GuardKey {
  key: string;
  code: string;
  repeat: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** `start`: typing begins with this key, which is not sent. `stray`: say that nothing was sent. `pass`: not a key for a terminal. */
export type WatchVerdict = 'start' | 'stray' | 'pass';

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn']);

/** A key while watching. */
export const watchKey = (e: GuardKey): WatchVerdict => {
  if (e.metaKey && e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.shiftKey) return e.repeat ? 'stray' : 'start';
  return MODIFIERS.has(e.key) || e.metaKey || (e.ctrlKey && e.key === 'Tab') ? 'pass' : 'stray';
};

export const createTypingGuard = (now: () => number) => {
  let typing = false;
  let startedAt = 0;
  /** Keys pressed since typing began; only their repeats count. */
  const fresh = new Set<string>();
  return {
    typing: () => typing,
    start: () => {
      typing = true;
      startedAt = now();
      fresh.clear();
    },
    stop: () => {
      typing = false;
    },
    /** A key while typing: may it be sent? */
    allows: (e: GuardKey): boolean => {
      if (!typing) return false;
      if (e.key === 'Enter' && now() - startedAt < SETTLE_MS) return false;
      if (e.repeat) return fresh.has(e.code);
      fresh.add(e.code);
      return true;
    },
  };
};
export type TypingGuard = ReturnType<typeof createTypingGuard>;
