/**
 * Typing a command line into CodeV's own Term tab, on CodeV's account: a new
 * session, a reply that resumes one, `cd` to a folder chosen in Settings. The
 * tab can hold anything by then, also a Claude session in the middle of its
 * work, and what is typed goes to whatever has the keyboard. So a line is
 * typed only while the tab's own shell has it, and nothing is ever ended to
 * make room. (`Run in Term tab`, where the person writes the line, asks
 * node-pty for the program's name: term-run.ts.)
 */
import { foregroundName, foregroundVerdict, readTtyProcs } from './tty-foreground';

export interface TermPty {
  pid: number;
  /** node-pty knows it, its types do not. */
  ptsName?: unknown;
  write: (data: string) => void;
}

/** `by`: what has the keyboard instead; '' when that is not known. */
export type Typed = { ok: true } | { ok: false; by: string };

/** Types `line` and Enter, or nothing. `current`: the tab's pty now; it can be closed or restarted during the look. */
export const typeAtPrompt = async (current: () => TermPty | null, line: string, read: typeof readTtyProcs = readTtyProcs): Promise<Typed> => {
  const pty = current();
  if (!pty?.pid || typeof pty.ptsName !== 'string' || !pty.ptsName) return { ok: false, by: '' };
  let by = '';
  try {
    const procs = await read(pty.ptsName);
    if (!foregroundVerdict(procs, pty.pid).ok) by = foregroundName(procs) || 'another program';
  } catch {
    return { ok: false, by: '' };
  }
  if (by || current() !== pty) return { ok: false, by };
  pty.write(`${line}\n`);
  return { ok: true };
};

/** Why nothing was typed, for the banner. Pure. */
export const termBusyMessage = (by: string, undone: string): string =>
  `${by ? `“${by}” runs in CodeV’s Term tab` : 'CodeV could not look what runs in its Term tab'}: ${undone}`;
