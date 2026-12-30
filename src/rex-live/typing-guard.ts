/**
 * When may keys go into the Rex pane on screen? The pane is a running
 * session of yours, often with a question on it that one key answers. So the
 * view opens **watching**: nothing is sent. Typing begins with a click into
 * the terminal or with ↩, and it ends when the window or the tab is left.
 *
 * What the rule is for: a key that was meant for something else, because the
 * focus was not where you thought, or because it was pressed twice.
 *
 * | Danger | Rule |
 * | --- | --- |
 * | You type a command, thinking of CodeV's own shell, and press ↩ | A ↩ soon after other keys starts nothing (`STRAY_MS`) |
 * | ↩ is pressed twice, or held | The ↩ that starts typing is not sent, and no other one until it was let go and `SETTLE_MS` have passed |
 * | A key is held down while typing begins | Its repeats are not sent |
 */
export const STRAY_MS = 2000;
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

export const createTypingGuard = (now: () => number) => {
  let typing = false;
  let startedAt = 0;
  let strayAt = -Infinity;
  let enterDown = false;
  /** Keys pressed since typing began; only their repeats count. */
  const fresh = new Set<string>();

  const start = () => {
    typing = true;
    startedAt = now();
    fresh.clear();
  };
  return {
    typing: () => typing,
    /** By a click into the terminal. */
    start,
    stop: () => {
      typing = false;
      fresh.clear();
    },
    /** A key while watching. */
    watch: (e: GuardKey): WatchVerdict => {
      if (MODIFIERS.has(e.key) || e.metaKey || (e.ctrlKey && e.key === 'Tab')) return 'pass';
      const plainEnter = e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat;
      if (plainEnter && now() - strayAt >= STRAY_MS) {
        enterDown = true;
        start();
        return 'start';
      }
      strayAt = now();
      return 'stray';
    },
    /** A key while typing: may it be sent? */
    allows: (e: GuardKey): boolean => {
      if (!typing) return false;
      if (e.key === 'Enter' && (enterDown || now() - startedAt < SETTLE_MS)) return false;
      if (e.repeat) return fresh.has(e.code);
      fresh.add(e.code);
      return true;
    },
    keyUp: (key: string) => {
      if (key === 'Enter') enterDown = false;
    },
  };
};
export type TypingGuard = ReturnType<typeof createTypingGuard>;
