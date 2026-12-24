/**
 * The interface of a terminal app that CodeV drives through its own
 * command-line tool, rather than with an AppleScript built from the tab's
 * tty or title.
 *
 * Everything a dispatcher (switch, launch, reply) needs from such a terminal
 * is here, so it asks `drivenTerminal(id)` once and knows nothing about the
 * app behind it. Adding a terminal is one module, one entry in `index.ts`,
 * one line in `../launch-terminals.ts` (the choices in Settings and in the
 * command palette) and one in `../process-tree.ts` (which processes are this
 * terminal).
 *
 * No Electron imports in this folder: it runs under vitest.
 */

/** What a switch to a running session's tab came to. */
export type DrivenSwitch =
  | { kind: 'switched' }
  /** Nothing was brought forward; `message` tells the user why. */
  | {
      kind: 'missed';
      message: string;
      /** The tab is there and could not be shown just now: `message` says what to do. */
      found?: true;
      /** It comes seconds after the click, when the window may be hidden again. */
      late?: true;
    };

/** An input line of one session's terminal, already proved to be that session's. */
export interface DrivenInput {
  /** Write these bytes as they are. Rejects when the terminal refused them. */
  write: (data: string) => Promise<void>;
  /** Press Enter. */
  enter: () => Promise<void>;
}

export interface DrivenTerminal {
  /** The id in settings, badges and detection results. */
  id: string;
  /** Its name in a sentence. */
  label: string;
  /** Bring the tab (and pane) of the program `pid` to the front. */
  switchTo: (pid: number) => Promise<DrivenSwitch>;
  /**
   * Open a new tab in `cwd` with the user's shell, type `command` into it and
   * press Enter, and bring it to the front. The shell stays when the command
   * ends. `notShown`: the command runs, only its tab did not come forward, and
   * this tells the user. Rejects when the command was not started; with `killed: true` on the error
   * when a tab may have opened all the same (attachBackgroundSession reads it).
   */
  launch: (cwd: string, command: string) => Promise<{ notShown?: string }>;
  /**
   * The input of the pane the program `pid` runs in, only when the terminal
   * itself reports that program there; otherwise the reason there is none.
   */
  inputFor: (pid: number) => Promise<DrivenInput | { message: string }>;
}
