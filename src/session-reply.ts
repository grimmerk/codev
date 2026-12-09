/**
 * Typing a reply into a running Claude Code session — or resuming a stopped
 * one with the reply as its first prompt. Main process only.
 *
 * `deliverReply(target, text)` is the whole interface. The conversation view
 * (Sessions tab, ⌘O) calls it over IPC, and anything else in the main process
 * can import it as is. It never guesses where to type:
 *
 * - **Find the process.** The live join of `ps` and Claude Code's own
 *   `sessions/<pid>.json` (live-sessions.ts). Exactly one running process
 *   with a terminal must carry the session id; two (a /branch parent and
 *   child, a resumed copy) → refuse, the person opens the right one.
 * - **Find the terminal by its tty, and only by its tty.** A process has one
 *   controlling terminal, so the tty cannot name a sibling tab. No title, no
 *   cwd: those are fine for bringing a tab forward (terminal-switch.ts) and
 *   wrong for typing into one — a wrong guess sends the text to another
 *   session, or to a shell.
 * - **Check the session is waiting for input.** A session that is
 *   `working`, `needs-attention` (a permission prompt may be open: typed text
 *   would ANSWER it) or of unknown state is refused unless the caller passes
 *   `confirmBusy` — the view asks the person a second time, naming the risk.
 * - **Paste, then press Enter.** The text goes in as a bracketed paste
 *   (`ESC[200~ … ESC[201~`) so a newline in it is a newline and not a submit,
 *   and Enter follows as a separate write. Measured 2026-12-10 with a raw
 *   byte capture (`tty.setraw`, bracketed-paste mode on) in a throwaway tab
 *   of each app:
 *     - iTerm2 3.7.9 `write text … newline no` passes the bytes through
 *       unchanged, ESC included; `newline yes` sends `\r`.
 *     - Ghostty (tip 18371) `input text` arrives as a bracketed paste on its
 *       own; `send key "enter"` sends `\r`.
 *     - Terminal.app `do script` passes the bytes through and always appends
 *       `\r` in the same write — so the Enter cannot be separated there.
 *   cmux's `send` turns `\n`, `\r` and `\t` into keys, so it gets single-line
 *   text without backslashes only.
 *
 * The text itself is checked first (`checkReplyText`): no control characters
 * besides newline and tab — an ESC in it could end the bracketed paste early,
 * a Ctrl-C would interrupt the session.
 */
import type { LiveSession } from './live-sessions';
import type { SessionStatus } from './session-status-hooks';
import { escapeAppleScript } from './terminal-switch';

export interface ReplyTarget {
  sessionId: string;
  /** Needed only to resume a session that is not running. */
  project?: string;
  accountLabel?: string;
  /**
   * The person was told the session is busy (or its state is unknown) and
   * chose to send anyway.
   */
  confirmBusy?: boolean;
  /** The session is not running: resume it with the text as its first prompt. */
  resumeIfNotRunning?: boolean;
}

export interface ReplyResult {
  ok: boolean;
  /**
   * Where it went: `codev-pty`, `iterm2`, `ghostty`, `terminal`, `cmux`,
   * `resume:<terminal>`. When `ok` is false, why: `invalid-text`,
   * `confirm-busy` (send again with `confirmBusy`), `confirm-resume` (not
   * running; send again with `resumeIfNotRunning`), `ambiguous`,
   * `unsupported`, `not-found`, `error`.
   */
  via: string;
  /** One sentence for a person. */
  message: string;
}

/** Everything `deliverReply` touches outside itself — injected, so tests drive it. */
export interface ReplyDeps {
  /** Running processes that carry this session id. Throws when it cannot look. */
  liveProcesses: (sessionId: string) => Promise<LiveSession[]>;
  /** The hook-written status; undefined when there is none (or the hooks are off). */
  statusOf: (sessionId: string) => Promise<SessionStatus | undefined>;
  /** 'iterm2' | 'ghostty' | 'terminal' | 'cmux' | 'codev' | 'unknown' … */
  terminalOf: (pid: number) => Promise<string>;
  /** CodeV's own Term tab: its tty (`ttys012`, no `/dev/`), or null when none is open. */
  codevPtyTty: () => string | null;
  writeCodevPty: (data: string) => boolean;
  /** Run a script; resolves with its trimmed output, rejects on failure. */
  osascript: (script: string) => Promise<string>;
  /** Run the cmux CLI with these arguments (no shell); resolves with stdout. */
  cmux: (args: string[]) => Promise<string>;
  /** Resume a stopped session with `text` as its first prompt. */
  resume: (req: {
    sessionId: string;
    project: string;
    accountLabel?: string;
    text: string;
  }) => Promise<ReplyResult>;
  sleep: (ms: number) => Promise<void>;
}

// ---------------------------------------------------------------------------
// The text
// ---------------------------------------------------------------------------

export const MAX_REPLY_CHARS = 20000;

/**
 * The text as it will be sent (CRLF and lone CR become LF), or why it cannot
 * be. Pure.
 */
export const checkReplyText = (
  raw: unknown,
): { ok: true; text: string } | { ok: false; message: string } => {
  if (typeof raw !== 'string') return { ok: false, message: 'Nothing to send.' };
  const text = raw.replace(/\r\n?/g, '\n');
  if (!text.trim()) return { ok: false, message: 'Nothing to send.' };
  if (text.length > MAX_REPLY_CHARS) {
    return { ok: false, message: `Too long to type into a terminal (${text.length} characters; the limit is ${MAX_REPLY_CHARS}).` };
  }
  // C0 controls except tab and newline, DEL, and the C1 range (U+0080–U+009F,
  // which some terminals treat as ESC-equivalents).
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)) {
    return { ok: false, message: 'The text contains control characters, which would act as keys in the terminal.' };
  }
  return { ok: true, text };
};

export const PASTE_START = '\x1b[200~';
export const PASTE_END = '\x1b[201~';

/** The bytes of a bracketed paste of `text`. Pure. */
export const bracketedPaste = (text: string): string => `${PASTE_START}${text}${PASTE_END}`;

/**
 * `text` as an AppleScript expression: double-quoted pieces joined by
 * `(character id N)` for newline, tab and ESC. Not `linefeed` / `tab`: inside
 * `tell application "Ghostty"`, `tab` is Ghostty's tab CLASS and coerces to
 * the word "tab" (seen in the byte capture). Pure.
 */
export const appleScriptText = (text: string): string => {
  const parts: string[] = [];
  let buf = '';
  const flush = () => {
    if (buf) parts.push(`"${escapeAppleScript(buf)}"`);
    buf = '';
  };
  for (const ch of text) {
    const code = ch === '\n' ? 10 : ch === '\t' ? 9 : ch === '\x1b' ? 27 : ch === '\r' ? 13 : -1;
    if (code >= 0) {
      flush();
      parts.push(`(character id ${code})`);
    } else {
      buf += ch;
    }
  }
  flush();
  return parts.length ? parts.join(' & ') : '""';
};

/** `ttys012` and `/dev/ttys012` → `/dev/ttys012`. */
export const devTty = (tty: string): string => (tty.startsWith('/dev/') ? tty : `/dev/${tty}`);

const TTY_RE = /^(\/dev\/)?tty[a-z0-9]+$/;

// ---------------------------------------------------------------------------
// The scripts — one per app, all keyed on an exact tty
// ---------------------------------------------------------------------------

/** iTerm2: paste (raw bytes, ESC included), wait, Enter. */
export const buildITerm2ReplyScript = (tty: string, text: string): string => `tell application "iTerm2"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if (tty of s) is "${escapeAppleScript(devTty(tty))}" then
          tell s to write text (${appleScriptText(bracketedPaste(text))}) newline no
          delay 0.2
          tell s to write text "" newline yes
          return "sent"
        end if
      end repeat
    end repeat
  end repeat
  return "not found"
end tell`;

/**
 * Ghostty: `input text` is a paste (bracketed when the app asked for it, as
 * Claude Code does), then the Enter key. `tty` needs a tip build; the raw
 * code `«class Gtty»` keeps the script compiling on a Ghostty without it
 * (see terminal-switch.ts), and a Ghostty where no terminal answers says
 * `no tty` rather than "not found".
 */
export const buildGhosttyReplyScript = (tty: string, text: string): string => `tell application "Ghostty"
  set cvAnyTty to false
  repeat with w in windows
    repeat with t in tabs of w
      repeat with term in terminals of t
        set cvTty to ""
        try
          set cvTty to («class Gtty» of term)
          set cvAnyTty to true
        end try
        if cvTty is "${escapeAppleScript(devTty(tty))}" then
          input text (${appleScriptText(text)}) to term
          delay 0.2
          send key "enter" to term
          return "sent"
        end if
      end repeat
    end repeat
  end repeat
  if cvAnyTty then return "not found"
  return "no tty"
end tell`;

/**
 * Terminal.app: `do script` types the text and a Return in ONE write (byte
 * capture), so the Enter cannot be separated; the paste brackets still keep
 * newlines in the text from submitting early.
 */
export const buildTerminalAppReplyScript = (tty: string, text: string): string => `tell application "Terminal"
  repeat with w in windows
    repeat with t in tabs of w
      if (tty of t) is "${escapeAppleScript(devTty(tty))}" then
        do script (${appleScriptText(bracketedPaste(text))}) in t
        return "sent"
      end if
    end repeat
  end repeat
  return "not found"
end tell`;

/**
 * The cmux surface whose tty is exactly `tty`, from `cmux tree --all`
 * (workspace lines, then their surfaces with `tty=`). Pure.
 */
export const findCmuxSurfaceByTty = (
  tree: string,
  tty: string,
): { workspace: string; surface: string } | null => {
  const want = devTty(tty);
  let workspace: string | null = null;
  for (const line of tree.split('\n')) {
    const ws = line.match(/workspace (workspace:\d+)/);
    if (ws) workspace = ws[1];
    const sf = line.match(/surface (surface:\d+)/);
    const t = line.match(/tty=(\S+)/);
    if (sf && t && workspace && devTty(t[1]) === want) {
      return { workspace, surface: sf[1] };
    }
  }
  return null;
};

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

const BUSY_NOTE: Record<string, string> = {
  working: 'is working right now — the text will be queued or interleaved with what it is doing',
  'needs-attention': 'is waiting on you, maybe at a permission prompt — typed text could ANSWER that prompt',
  unknown: 'has an unknown state (no status from the hooks)',
};

/**
 * Where a reply to a running session goes, decided from facts alone. Pure.
 * `terminal` is what terminal detection said for the process.
 */
export const planLiveReply = (facts: {
  procs: LiveSession[];
  status: SessionStatus | undefined;
  confirmBusy: boolean;
  codevTty: string | null;
  terminal?: string;
}):
  | { kind: 'refuse'; result: ReplyResult }
  | { kind: 'needs-terminal'; pid: number; tty: string }
  | { kind: 'send'; app: 'codev-pty' | 'iterm2' | 'ghostty' | 'terminal' | 'cmux'; tty: string } => {
  const refuse = (via: string, message: string) => ({ kind: 'refuse' as const, result: { ok: false, via, message } });
  const withTty = facts.procs.filter((p) => !!p.tty);
  if (withTty.length === 0) {
    const ep = facts.procs[0]?.entrypoint;
    return refuse(
      'unsupported',
      ep && ep !== 'cli'
        ? `It runs in ${ep === 'claude-vscode' ? 'VS Code' : ep === 'claude-desktop' ? 'Claude Desktop' : ep}, which has no terminal to type into.`
        : 'Its process has no terminal to type into.',
    );
  }
  if (withTty.length > 1) {
    return refuse(
      'ambiguous',
      `It is running in ${withTty.length} terminals at once (${withTty.map((p) => p.tty).join(', ')}); open the one you mean and type there.`,
    );
  }
  const proc = withTty[0];
  const tty = proc.tty as string;
  if (!TTY_RE.test(tty)) return refuse('unsupported', `Unexpected terminal name "${tty}".`);
  const status = facts.status ?? 'unknown';
  if (status !== 'idle' && !facts.confirmBusy) {
    return refuse('confirm-busy', `The session ${BUSY_NOTE[status] ?? BUSY_NOTE.unknown}. Send anyway?`);
  }
  if (facts.codevTty && devTty(facts.codevTty) === devTty(tty)) {
    return { kind: 'send', app: 'codev-pty', tty };
  }
  if (facts.terminal === undefined) return { kind: 'needs-terminal', pid: proc.pid, tty };
  switch (facts.terminal) {
    case 'iterm2':
    case 'ghostty':
    case 'terminal':
    case 'cmux':
      return { kind: 'send', app: facts.terminal, tty };
    case 'codev':
      // A CodeV terminal, but not this app's Term tab (another CodeV
      // instance, or the tab was respawned).
      return refuse('unsupported', 'It runs in a CodeV terminal this window does not own.');
    default:
      return refuse(
        'unsupported',
        `It runs in a terminal CodeV cannot type into (${facts.terminal === 'unknown' ? 'not recognised' : facts.terminal}).`,
      );
  }
};

const APP_NAME: Record<string, string> = {
  'codev-pty': "CodeV's Term tab",
  iterm2: 'iTerm2',
  ghostty: 'Ghostty',
  terminal: 'Terminal.app',
  cmux: 'cmux',
};

let configured: ReplyDeps | null = null;

/** main.ts installs the real dependencies once at startup. */
export const setReplyDeps = (deps: ReplyDeps): void => {
  configured = deps;
};

/** Send `text` to the session `target` names. Never throws. */
export const deliverReply = async (
  target: ReplyTarget,
  text: string,
  deps: ReplyDeps | null = configured,
): Promise<ReplyResult> => {
  if (!deps) return { ok: false, via: 'error', message: 'Reply delivery is not set up in this process.' };
  const checked = checkReplyText(text);
  if ('message' in checked) return { ok: false, via: 'invalid-text', message: checked.message };
  const body = checked.text;
  if (!target || typeof target.sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(target.sessionId)) {
    return { ok: false, via: 'error', message: 'Not a session id.' };
  }
  try {
    let procs: LiveSession[];
    try {
      procs = await deps.liveProcesses(target.sessionId);
    } catch {
      return { ok: false, via: 'error', message: 'Could not list running sessions; nothing was sent.' };
    }

    if (procs.length === 0) {
      if (!target.resumeIfNotRunning) {
        return {
          ok: false,
          via: 'confirm-resume',
          message: 'The session is not running. Resume it with this message as its first prompt?',
        };
      }
      if (!target.project) {
        return { ok: false, via: 'error', message: 'Cannot resume: the session has no project path.' };
      }
      return await deps.resume({
        sessionId: target.sessionId,
        project: target.project,
        accountLabel: target.accountLabel,
        text: body,
      });
    }

    const facts = {
      procs,
      status: await deps.statusOf(target.sessionId),
      confirmBusy: !!target.confirmBusy,
      codevTty: deps.codevPtyTty(),
    };
    let plan = planLiveReply(facts);
    if (plan.kind === 'needs-terminal') {
      plan = planLiveReply({ ...facts, terminal: await deps.terminalOf(plan.pid) });
    }
    if (plan.kind === 'refuse') return plan.result;
    if (plan.kind !== 'send') return { ok: false, via: 'error', message: 'Could not decide where to send.' };

    const { app, tty } = plan;
    const sent: ReplyResult = {
      ok: true,
      via: app,
      message: `Sent to ${APP_NAME[app]} (${tty}).`,
    };
    switch (app) {
      case 'codev-pty': {
        if (!deps.writeCodevPty(bracketedPaste(body))) {
          return { ok: false, via: app, message: "CodeV's Term tab is not running." };
        }
        await deps.sleep(150);
        deps.writeCodevPty('\r');
        return sent;
      }
      case 'cmux': {
        if (body.includes('\n') || body.includes('\\')) {
          return {
            ok: false,
            via: 'unsupported',
            message: 'cmux takes one line without backslashes (its send command turns \\n, \\r and \\t into keys).',
          };
        }
        const surface = findCmuxSurfaceByTty(await deps.cmux(['tree', '--all']), tty);
        if (!surface) return { ok: false, via: 'not-found', message: `No cmux surface has ${tty}; nothing was sent.` };
        const where = ['--workspace', surface.workspace, '--surface', surface.surface];
        await deps.cmux(['send', ...where, '--', body]);
        await deps.sleep(150);
        await deps.cmux(['send-key', ...where, 'enter']);
        return sent;
      }
      default: {
        const script =
          app === 'iterm2'
            ? buildITerm2ReplyScript(tty, body)
            : app === 'ghostty'
              ? buildGhosttyReplyScript(tty, body)
              : buildTerminalAppReplyScript(tty, body);
        const out = await deps.osascript(script);
        if (out === 'sent') return sent;
        if (out === 'no tty') {
          return {
            ok: false,
            via: 'unsupported',
            message: 'This Ghostty does not report terminal ttys (a tip build does), so the tab cannot be matched exactly; nothing was sent.',
          };
        }
        return { ok: false, via: 'not-found', message: `No ${APP_NAME[app]} tab has ${tty}; nothing was sent.` };
      }
    }
  } catch (err) {
    return { ok: false, via: 'error', message: `Sending failed: ${(err as Error)?.message ?? String(err)}` };
  }
};
