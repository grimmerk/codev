/**
 * Which file of Claude Code's own notes a Codex thread is pointed at
 * (docs/session-send-design.md § 7c): the auto-memory index of the repository
 * the thread works in. Opt-in, per Codex account:
 * `codev account codex mcp install <label> --claude-notes`.
 *
 * What the thread reads goes to OpenAI, under that Codex account. So the file
 * is named only to the account that belongs to the folder, by the rule a
 * launch uses (`codexChoiceForLaunch`), and never when that cannot be told.
 */
import * as path from 'path';

/** Set in the server's command by the installer. A variable: an older server ignores it, and refuses an unknown argument. */
export const CLAUDE_NOTES_VAR = 'CODEV_CLAUDE_NOTES';

export interface NotesFacts {
  /** The Codex home this server serves (realpath); undefined when it does not know. */
  home: string | undefined;
  /** `~/.codex` (realpath). */
  defaultHome: string;
  /** Codex accounts in CodeV's registry; null when the registry cannot be read. */
  registered: number | null;
  /** The home a launch in this folder would use; undefined: no rule names one. */
  chosenHome: () => string | undefined;
  /** The anchor account's memory folder for this repository. */
  memoryDir: () => string;
  isFile: (file: string) => boolean;
}

/** The index to read, or null: nothing is said about it then. */
export const claudeNotesFor = (f: NotesFacts): string | null => {
  if (!f.home || f.registered === null) return null;
  const file = path.join(f.memoryDir(), 'MEMORY.md');
  if (/[\r\n]/.test(file) || !f.isFile(file)) return null;
  // Last, since it can start git. Nobody registered a Codex account: there is one, the default home.
  const belongs = f.registered === 0 ? f.home === f.defaultHome : f.chosenHome() === f.home;
  return belongs ? file : null;
};
