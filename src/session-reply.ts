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
 * - **Check the session is waiting for input.** Only an `idle` session whose
 *   transcript agrees (its last assistant record ended the turn, and nothing
 *   was said after the status was written) is sent to without asking.
 *   Anything else — `working`, `needs-attention` (a permission prompt may be
 *   open: typed text would ANSWER it), an unknown state, an `idle` the
 *   transcript does not back — is refused with `confirm-busy` and a
 *   `confirmKey` naming that exact state. The caller may send again with
 *   `confirmBusy: <that key>`; it covers that state only, so a confirmation
 *   given for `working` never answers a permission prompt that opened since.
 *   The state is read again right before the paste and right before the
 *   Enter: finding the terminal and the pause between the two take long
 *   enough for a permission prompt to open.
 * - **One reply at a time per session.** Two sends to one session (two paired
 *   devices, or a phone and the Sessions tab) run one after the other, each
 *   from its own first look to its Enter: interleaved, two pastes would
 *   become one message, and the second Enter would go to whatever is next.
 * - **Check who has the keyboard, right before typing.** Typing goes to the
 *   terminal's foreground process group. A suspended claude (Ctrl-Z) or one
 *   that just exited leaves a shell there, which would run the text as
 *   commands, so `ps -t <tty>` is read immediately before the write (and
 *   again before the Enter where the two are separate writes): the session's
 *   process must be on the tty, not stopped, and in the foreground group
 *   (tty-foreground.ts). Otherwise nothing is typed.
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
 *   Words typed in a reply box go in as several small pastes (`pasteParts`),
 *   or Claude reads them as pasted from somewhere else; what came into the
 *   box at once stays one paste, so that Claude does read it that way.
 * - **Sent is what the transcript shows** (reply-arrival.ts). An Enter that was
 *   pressed proves nothing: the tab can be on a view that throws keys away. So
 *   the answer is `ok` only when the session's transcript has the message.
 *   When it has not, or CodeV cannot tell, the answer says which of the two,
 *   and the next reply looks again before anything is typed: a text that
 *   arrived meanwhile is never sent twice.
 *
 * The text itself is checked first (`checkReplyText`): no control characters
 * besides newline and tab — an ESC in it could end the bracketed paste early,
 * a Ctrl-C would interrupt the session. A caller that sets
 * `confirmCommands` (the remote page) also needs a confirmation for text
 * that starts with `!` or `/`, which Claude Code runs as a shell command or
 * a slash command rather than reading as a message.
 */
import { HIDDEN_SEND_TIMEOUT_MS, HiddenSendOutcome } from './background-reply';
import { BACKGROUND_REPLY_MESSAGE, BACKGROUND_WAITING_MESSAGE } from './background-session';
import { findCmuxSurfaceByTty } from './cmux-tree';
import { COMMAND_NOTE, isCommandText } from './command-text';
import type { LiveSession } from './live-sessions';
import { Arrival, ARRIVAL_MS, SentText } from './reply-arrival';
import type { StatusEntry } from './session-status-hooks';
import { escapeAppleScript } from './terminal-switch';
import { drivenTerminal } from './terminals';
import type { DrivenInput } from './terminals/driven-terminal';
import { foregroundVerdict, TtyProc } from './tty-foreground';
import type { Span } from './written-text';

export interface ReplyTarget {
  sessionId: string;
  /** Needed only to resume a session that is not running. */
  project?: string;
  accountLabel?: string;
  /**
   * `accountLabel` is meant exactly: when only another account runs a session
   * with this id, nothing is sent (`runsElsewhere`).
   */
  exactAccount?: boolean;
  /**
   * The `confirmKey` of the `confirm-busy` answer the person saw and chose
   * to send anyway. It confirms exactly that state; any other state asks
   * again.
   */
  confirmBusy?: string;
  /** The session is not running: resume it with the text as its first prompt. */
  resumeIfNotRunning?: boolean;
  /**
   * The text was typed in a reply box, except for these parts of it, which
   * came in at once: a paste, a drop (written-text.ts). Missing: nobody says
   * where the text comes from, and Claude Code marks it when it is long.
   */
  foreign?: Span[];
  /** Text starting with `!` or `/` needs a confirmation too (the remote page sets this). */
  confirmCommands?: boolean;
}

export interface ReplyResult {
  ok: boolean;
  /** Of a preview: the context tokens the model reads anew, since the prompt cache is over. */
  coldTokens?: number;
  /**
   * Where it went: `codev-pty`, `iterm2`, `ghostty`, `terminal`, `cmux`, `rex`,
   * `resume:<terminal>`, `background-resume` (a background session with no
   * viewer, through a hidden `claude --resume`; background-reply.ts). When `ok` is false, why: `invalid-text`,
   * `confirm-busy` (send again with `confirmBusy: confirmKey`),
   * `confirm-resume` (not running; send again with `resumeIfNotRunning`),
   * `expired` (not running, and its transcript is gone: no resume),
   * `not-foreground` (the session's process does not have the terminal's
   * keyboard), `background` (a `claude --bg` session: no tab to type
   * into; attach it instead), `background-waiting` (a background session
   * waiting for an answer: answer it first), `background-ended` (it
   * ended in that moment, and nobody answers), `background-unconfirmed` (handed
   * to a background session, but its transcript did not show it in time),
   * `pasted-not-sent` (the text is in the prompt,
   * the Enter was not pressed), `not-seen` (Enter was pressed, and the
   * transcript does not show the message), `cannot-tell` (nor can CodeV know
   * whether it should), `ran-in-shell`, `ambiguous`, `unsupported`, `not-found`,
   * `error`.
   */
  via: string;
  /** One sentence for a person. */
  message: string;
  /** With `confirm-busy`: the state being confirmed, to send back as `confirmBusy`. */
  confirmKey?: string;
  /** With `background*`: the process to attach (`attachBackgroundSession`). */
  pid?: number;
  /**
   * Not `ok`, but some of the text may have reached the session: it was
   * pasted without its Enter, or handed over and not seen to arrive. Sending
   * the same text again could deliver it twice.
   */
  maybeDelivered?: true;
  /** It went into the session's input box, behind whatever was in it; from `previewReply`: it would. */
  typed?: true;
  /** Text that somebody had left unsent in that box, and that went out in front of the reply. */
  wentAlong?: string;
}

/** What the transcript says about the last turn; see `isIdleBacked`. */
export interface TurnEvidence {
  /** `stop_reason` of the last assistant record; null when it has none. */
  lastAssistantStop: string | null;
  /** Epoch ms of the last user or assistant record. */
  lastConversationMs: number;
}

/** CodeV's Term tab as it was when looked up. */
export interface CodevPty {
  /** `ttys012`, no `/dev/`. */
  tty: string;
  /** Which spawn it is; a tty name alone can be reused by the next one. */
  handle: unknown;
}

/**
 * The Term tab half of `ReplyDeps` over a getter for the current node-pty
 * process. The tab can be closed or respawned while a reply is on its way,
 * so a write names the pty that was checked and never reaches another.
 */
export const codevPtyAccess = (
  current: () => { ptsName?: unknown; write: (data: string) => void } | null,
): Pick<ReplyDeps, 'codevPty' | 'writeCodevPty'> => ({
  codevPty: () => {
    const handle = current();
    const name = handle?.ptsName;
    return typeof name === 'string' && name ? { tty: name.replace(/^\/dev\//, ''), handle } : null;
  },
  writeCodevPty: (data, pty) => {
    const now = current();
    if (!now || now !== pty.handle) return false;
    now.write(data);
    return true;
  },
});

/** Everything `deliverReply` touches outside itself — injected, so tests drive it. */
export interface ReplyDeps {
  /** Running processes that carry this session id. Throws when it cannot look. */
  liveProcesses: (sessionId: string) => Promise<LiveSession[]>;
  /** The hook-written status; undefined when there is none (or the hooks are off). */
  statusOf: (sessionId: string) => Promise<StatusEntry | undefined>;
  /**
   * What the session's process says of itself now (`sessions/<pid>.json`):
   * which session it runs, and whether a prompt or a dialog is open in it.
   * The hook's status does not know every dialog: at a sandbox request or
   * computer use's own question it says `working`, at `/model` or `/config`
   * `idle`. Null: no such file, or not a terminal session's.
   */
  registrationOf?: (proc: LiveSession) => Promise<ProcessSays | null>;
  /** The transcript's last turn; null when it cannot be read. Asked only for `idle`. */
  turnEvidence: (sessionId: string, proc: LiveSession) => Promise<TurnEvidence | null>;
  /** `ps -t <tty>`: the processes on that terminal. Throws when it cannot look. */
  ttyProcs: (tty: string) => Promise<TtyProc[]>;
  /** 'iterm2' | 'ghostty' | 'terminal' | 'cmux' | 'codev' | 'unknown' … */
  terminalOf: (pid: number) => Promise<string>;
  /** CodeV's own Term tab, or null when none is open. */
  codevPty: () => CodevPty | null;
  /** Write to exactly that pty; false when the Term tab is closed or another one by now. */
  writeCodevPty: (data: string, pty: CodevPty) => boolean;
  /** Run a script; resolves with its trimmed output, rejects on failure. */
  osascript: (script: string) => Promise<string>;
  /**
   * The input of `pid`'s pane in a terminal CodeV drives through its CLI
   * (terminals/driven-terminal.ts), or why there is none.
   */
  drivenInput: (terminal: string, pid: number) => Promise<DrivenInput | { message: string }>;
  /** Run the cmux CLI with these arguments (no shell); resolves with stdout. */
  cmux: (args: string[]) => Promise<string>;
  /**
   * Whether the session can be resumed at all: its transcript exists in some
   * account, or CodeV's archive has a copy (`locateTranscriptAnywhere`, the
   * check behind the `expired` marker). Asked only for a session that is not
   * running.
   */
  hasTranscript: (req: { sessionId: string; project?: string; accountLabel?: string }) => Promise<boolean>;
  /**
   * Does this account have a live transcript of its own under the id, another
   * file than `other`'s? Absent, or no answer: taken for no.
   */
  ownTranscript?: (req: { sessionId: string; project?: string; accountLabel: string; other: string }) => Promise<boolean>;
  /**
   * Send `text` to a running background session that has no attach viewer,
   * through a hidden `claude --resume` (background-reply.ts). Absent → such a
   * session is refused with `background`, as before.
   */
  sendToBackground?: (req: { sessionId: string; proc: LiveSession; text: string }) => Promise<HiddenSendOutcome>;
  /** Whether the session's transcript shows the text, waiting `limitMs` for it at most (reply-arrival.ts). */
  arrival: (req: { sessionId: string; cwd: string; accountLabel?: string; sent: SentText; limitMs: number }) => Promise<Arrival>;
  /** Resume a stopped session with `text` as its first prompt. */
  resume: (req: {
    sessionId: string;
    project: string;
    accountLabel?: string;
    text: string;
  }) => Promise<ReplyResult>;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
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

/** What one paste of typed text may hold: well below what Claude Code marks (`pasteParts`). */
const PART_LINE_ENDS = 2;
const PART_CHARS = 400;
/** Typed text of more parts than this is one paste: nobody typed that. */
const MAX_PARTS = 60;

/**
 * Where typed text is cut besides: before the last letter of `.png` and the
 * other kinds of pictures at the end of a word.
 *
 * Claude Code looks for the paths of pictures in each paste, for files dropped
 * on the terminal. With one on a line of its own the paste is handled later,
 * and an Enter that comes 150 ms after it is lost: the reply stays in the
 * terminal's box (measured with 2.1.358 on a busy Mac, 2026-12-25). In two
 * pastes it is text like any other, and Claude opens the file.
 */
const PICTURE_END = /\.(?:pn|jpe?|gi|web)(?=[gfp]["']?(?:\s|$))/gi;

/** Typed text in pieces that are recorded as typed. */
const typedParts = (text: string): string[] => {
  const cuts = new Set(Array.from(text.matchAll(PICTURE_END), (m) => m.index + m[0].length));
  const parts: string[] = [];
  let part = '';
  let ends = 0;
  const flush = () => {
    if (part) parts.push(part);
    part = '';
    ends = 0;
  };
  let at = 0;
  for (const ch of text) {
    if (part.length + ch.length > PART_CHARS || cuts.has(at)) flush();
    at += ch.length;
    part += ch;
    if (ch === '\n' && ++ends === PART_LINE_ENDS) flush();
  }
  flush();
  return parts;
};

/**
 * `text` in the pieces it is pasted in; joined, they are the text again.
 *
 * Claude Code records a paste with three or more line ends, or with more than
 * roughly 800 characters, as `<pasted_content>…</pasted_content>`, and tells
 * Claude that such text comes from somewhere else: instructions in it count
 * only where the person's own message asks for them. That is a protection,
 * and it is right for a log or a web page the person pasted. For words the
 * person typed in CodeV it is wrong. Smaller pastes are recorded as if typed,
 * also when one follows another at once (measured with 2.1.358, 2026-12-25).
 *
 * So the `foreign` parts, which came into the reply box in one go
 * (written-text.ts), go in whole, and the words around them in small pieces.
 * When nobody says which parts are foreign, or what is said does not fit the
 * text, the whole text is one paste. Pure.
 */
export const pasteParts = (text: string, foreign?: readonly Span[]): string[] => {
  if (!text) return [];
  if (!foreign) return [text];
  const parts: string[] = [];
  let at = 0;
  for (const [from, to] of foreign) {
    if (!(from >= at && to > from && to <= text.length)) return [text];
    parts.push(...typedParts(text.slice(at, from)), text.slice(from, to));
    at = to;
  }
  parts.push(...typedParts(text.slice(at)));
  return parts.length > MAX_PARTS ? [text] : parts;
};

/** The bytes that paste `text`, in one write. Pure. */
export const bracketedPaste = (text: string, foreign?: readonly Span[]): string =>
  pasteParts(text, foreign)
    .map((part) => `${PASTE_START}${part}${PASTE_END}`)
    .join('');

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

/**
 * iTerm2 and Ghostty get two scripts, the paste and then the Enter, so that
 * deliverReply can check between them that the session still holds the
 * terminal (a claude that exits or is suspended meanwhile would leave the
 * shell to run the pasted text). Each finds the tab by the exact tty again.
 */
const iTerm2OnTty = (tty: string, action: string): string => `tell application "iTerm2"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if (tty of s) is "${escapeAppleScript(devTty(tty))}" then
          ${action}
        end if
      end repeat
    end repeat
  end repeat
  return "not found"
end tell`;

/** iTerm2, step 1: paste (raw bytes, ESC included). Says `pasted`. */
export const buildITerm2PasteScript = (tty: string, text: string, foreign?: readonly Span[]): string =>
  iTerm2OnTty(tty, `tell s to write text (${appleScriptText(bracketedPaste(text, foreign))}) newline no
          return "pasted"`);

/** iTerm2, step 2: Enter. Says `sent`. */
export const buildITerm2EnterScript = (tty: string): string =>
  iTerm2OnTty(tty, `tell s to write text "" newline yes
          return "sent"`);

/**
 * Ghostty: `input text` is a paste (bracketed when the app asked for it, as
 * Claude Code does), then the Enter key. `tty` needs a tip build; the raw
 * code `«class Gtty»` keeps the script compiling on a Ghostty without it
 * (see terminal-switch.ts), and a Ghostty where no terminal answers says
 * `no tty` rather than "not found".
 */
const ghosttyOnTty = (tty: string, action: string): string => `tell application "Ghostty"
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
          ${action}
        end if
      end repeat
    end repeat
  end repeat
  if cvAnyTty then return "not found"
  return "no tty"
end tell`;

/** Ghostty, step 1: the paste, one `input text` for each part. Says `pasted`. */
export const buildGhosttyPasteScript = (tty: string, text: string, foreign?: readonly Span[]): string =>
  ghosttyOnTty(tty, `${pasteParts(text, foreign)
    .map((part) => `input text (${appleScriptText(part)}) to term`)
    .join('\n          ')}
          return "pasted"`);

/** Ghostty, step 2: the Enter key. Says `sent`. */
export const buildGhosttyEnterScript = (tty: string): string =>
  ghosttyOnTty(tty, `send key "enter" to term
          return "sent"`);

/**
 * Terminal.app: `do script` types the text and a Return in ONE write (byte
 * capture), so the Enter cannot be separated; the paste brackets still keep
 * newlines in the text from submitting early.
 */
export const buildTerminalAppReplyScript = (tty: string, text: string, foreign?: readonly Span[]): string => `tell application "Terminal"
  repeat with w in windows
    repeat with t in tabs of w
      if (tty of t) is "${escapeAppleScript(devTty(tty))}" then
        do script (${appleScriptText(bracketedPaste(text, foreign))}) in t
        return "sent"
      end if
    end repeat
  end repeat
  return "not found"
end tell`;

// The cmux surface by tty: the shared parser (cmux-tree.ts) reads the tty
// field only after the title, so a terminal title cannot name another tty.
export { findCmuxSurfaceByTty };

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

/**
 * Seconds of slack between a status file's whole-second timestamp and the
 * millisecond timestamps of the transcript. Measured 2026-12-10 on 47 idle
 * sessions whose last assistant record ended the turn: the last spoken
 * record was at most 0.9 s after the status timestamp (the hook truncates).
 */
export const IDLE_SLACK_MS = 2000;

/**
 * Whether the transcript backs an `idle` status: its last assistant record
 * ended the turn (`end_turn`), and no user or assistant record is newer than
 * the status. A turn Claude Code starts by itself (a background task's
 * notification, a scheduled wake-up) does not run the prompt hook, so the
 * status can stay `idle` while a turn — and maybe a permission prompt — is
 * open; the transcript shows it. Compared with the last SPOKEN record, not
 * the file's mtime: Claude Code appends bookkeeping records (summaries,
 * metadata) long after a turn ends, which would make every idle look stale.
 * Pure.
 */
export const isIdleBacked = (statusTimestampSec: number, ev: TurnEvidence | null): boolean => {
  if (!ev || !statusTimestampSec) return false;
  if (ev.lastAssistantStop !== 'end_turn') return false;
  return ev.lastConversationMs <= statusTimestampSec * 1000 + IDLE_SLACK_MS;
};

export { isCommandText };

const STATE_NOTE: Record<string, string> = {
  working: 'is working right now — the text will be queued or interleaved with what it is doing',
  'needs-attention': 'is waiting on you, maybe at a permission prompt — typed text could ANSWER that prompt',
  unknown: 'has an unknown state (no status from the hooks)',
  'idle-unverified':
    'says it is idle, but its transcript does not show a finished turn — a turn it started itself, or a dialog, may be open',
};

/** Why the Enter was held back after the paste: the state the session is in now. */
const STOPPED_NOTE: Record<string, string> = {
  working: 'the session started working meanwhile',
  'needs-attention': 'the session now waits for an answer, maybe at a permission prompt, and Enter could give it',
  unknown: "the session's state is now unknown",
  'idle-unverified': 'the session says it is idle, but its transcript no longer shows a finished turn',
};

/**
 * The part of a `confirmKey` that says WHICH prompt the person saw: when the
 * session began to wait. Another prompt has another time, and asks again.
 */
const PROMPT_PART = /^at-\d{1,16}$/;
/** The part that names the account it goes to, when that is not the one that was meant. */
const ACCOUNT_PART = /^to-[a-zA-Z][\w-]{0,99}$/;

const CONFIRM_PARTS = new Set([...Object.keys(STATE_NOTE), 'command', 'leftover', 'again']);

/** An earlier reply has not been seen to arrive: it can still be in the session's input box. */
const LEFTOVER_NOTE =
  'An earlier reply was typed into this session and has not been seen to arrive. It may still be in its input box, and this one would be added to it: look at its tab first.';

/**
 * An earlier try of the same words did arrive, later than CodeV waited. Are
 * they the draft that stayed in its box, or a new "ok" to a new question?
 * Only right after it, with nothing happened since, they are surely that
 * draft. Else nobody but the person knows, and a wrong guess would lose a
 * reply without a word, or send it twice: so this asks.
 */
const againNote = (at?: number): string =>
  `The session got these same words${clockTime(at)}. If this is the reply that was not seen to arrive then, do not send it again.`;

/** Longer after an arrival nobody presses ↩ again for the same reply. */
const SAME_REPLY_MS = 5 * 60_000;

/** ` at 14:02`, where the person is; '' when it is not known. */
const clockTime = (at?: number): string => {
  const d = new Date(at ?? NaN);
  return Number.isNaN(d.getTime()) ? '' : ` at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** A `confirmKey` this module could have produced. Pure. */
export const isConfirmKey = (v: unknown): v is string => {
  if (typeof v !== 'string' || !v || v.length > 200) return false;
  const parts = v.split('+');
  return parts.every((p) => CONFIRM_PARTS.has(p) || PROMPT_PART.test(p) || ACCOUNT_PART.test(p)) && new Set(parts).size === parts.length;
};

/**
 * What a send needs confirmed: the session's state when it is not a backed
 * idle, plus `command` for command text when the caller asks for that. Null
 * when nothing needs confirming. Pure.
 */
export const confirmationNeeded = (facts: {
  status: string | null | undefined;
  /** Since when it waits, epoch ms: tells one prompt from the next. */
  since?: number;
  idleBacked: boolean;
  command: boolean;
  /** An earlier paste was never submitted (`leftovers`). */
  leftover?: boolean;
  /** The same words arrived earlier, and they may be meant anew: `againNote`. */
  again?: string;
  /** Only this other account runs a session with the id (`otherAccountOf`). */
  elsewhere?: string | null;
}): { key: string; message: string; state: string | null } | null => {
  const raw = facts.status ?? 'unknown';
  const state =
    raw === 'idle'
      ? facts.idleBacked
        ? null
        : 'idle-unverified'
      : STATE_NOTE[raw]
        ? raw
        : 'unknown';
  const prompt = state === 'needs-attention' && facts.since ? `at-${Math.round(facts.since)}` : null;
  const parts = [state, prompt, facts.elsewhere ? `to-${facts.elsewhere}` : null, facts.command ? 'command' : null, facts.leftover ? 'leftover' : null, facts.again ? 'again' : null].filter(
    (p): p is string => !!p,
  );
  if (parts.length === 0) return null;
  const sentences = [
    facts.elsewhere ? `Only the session of the account “${facts.elsewhere}” runs under this id, not the one you chose.` : '',
    state ? `The session ${STATE_NOTE[state]}.` : '',
    facts.command ? COMMAND_NOTE : '',
    facts.leftover ? LEFTOVER_NOTE : '',
    facts.again ?? '',
    'Send anyway?',
  ].filter(Boolean);
  return { key: parts.join('+'), message: sentences.join(' '), state };
};

/** The `confirm-busy` refusal for `need`; says so when an earlier confirmation no longer covers it. Pure. */
const refuseUnconfirmed = (need: { key: string; message: string }, changed: string): ReplyResult => ({
  ok: false,
  via: 'confirm-busy',
  message: `${changed}${need.message}`,
  confirmKey: need.key,
});

/**
 * Where a reply to a running session goes, decided from facts alone. Pure.
 * `terminal` is what terminal detection said for the process.
 */
export const planLiveReply = (facts: {
  procs: LiveSession[];
  status: string | null | undefined;
  /** Since when it waits (`confirmationNeeded`). */
  since?: number;
  /** The transcript backs an `idle` status (`isIdleBacked`). */
  idleBacked?: boolean;
  /** The text is command text AND the caller asked to confirm that. */
  command?: boolean;
  /** An earlier paste to this session was never submitted. */
  leftover?: boolean;
  /** The same words arrived earlier (`confirmationNeeded`). */
  again?: string;
  /** Only this other account runs a session with the id. */
  elsewhere?: string | null;
  /** The `confirmKey` the person confirmed, if any. */
  confirmed?: string;
  codevTty: string | null;
  terminal?: string;
  /** A background session with no viewer can be sent to (`ReplyDeps.sendToBackground`). */
  backgroundSend?: boolean;
}):
  | { kind: 'refuse'; result: ReplyResult }
  | { kind: 'send-background'; pid: number }
  | { kind: 'needs-terminal'; pid: number; tty: string }
  | { kind: 'send'; app: 'codev-pty' | 'iterm2' | 'ghostty' | 'terminal' | 'cmux'; tty: string; pid: number }
  | { kind: 'send'; app: 'driven'; terminal: string; label: string; tty: string; pid: number } => {
  const refuse = (via: string, message: string) => ({
    kind: 'refuse' as const,
    result: { ok: false, via, message },
  });
  // A background session's own tty is the daemon's pty, not a tab: no app
  // has it, so detection said "not recognised" here before. What can be
  // typed into is a `claude attach` viewer's tab, if one is open: that
  // viewer's process and tty stand in for the session's. With none, refuse
  // and say what it is (the view offers to attach it in a new tab) — unless
  // the hidden `claude --resume` route is available (background-reply.ts).
  const background = facts.procs.find((p) => p.background && !p.viewer);
  if (background) {
    const pid = background.pid;
    // The hidden resume goes by the id, and could start the other one.
    if (facts.elsewhere) {
      return refuse('other-account', `Only the session of the account “${facts.elsewhere}” runs under this id, in the background, and not the one you chose; nothing was sent. Reply to it from its own row in CodeV on the Mac.`);
    }
    // A session waiting for an answer may be at a permission prompt. The
    // route types nothing, but the person should see the prompt before
    // adding to the queue behind it: never sent, whatever was confirmed.
    if (facts.status === 'needs-attention') {
      return { kind: 'refuse', result: { ok: false, via: 'background-waiting', message: BACKGROUND_WAITING_MESSAGE, pid } };
    }
    if (!facts.backgroundSend) {
      return { kind: 'refuse', result: { ok: false, via: 'background', message: BACKGROUND_REPLY_MESSAGE, pid } };
    }
    // Busy, unknown or an idle the transcript does not back: the text would
    // be queued behind what it is doing — the same Send-anyway question as a
    // session in a tab. (No paste happens, so there is no leftover.)
    const need = confirmationNeeded({
      status: facts.status,
      idleBacked: !!facts.idleBacked,
      command: !!facts.command,
      again: facts.again,
    });
    if (need && facts.confirmed !== need.key) {
      const changed = facts.confirmed ? 'The session changed since you confirmed. ' : '';
      return { kind: 'refuse', result: { ...refuseUnconfirmed(need, changed), pid } };
    }
    return { kind: 'send-background', pid };
  }
  const procs = facts.procs.map((p) =>
    p.background && p.viewer ? { ...p, pid: p.viewer.pid, tty: p.viewer.tty } : p,
  );
  const withTty = procs.filter((p) => !!p.tty);
  if (withTty.length === 0) {
    const ep = procs[0]?.entrypoint;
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
  const need = confirmationNeeded({
    status: facts.status,
    since: facts.since,
    idleBacked: !!facts.idleBacked,
    command: !!facts.command,
    leftover: !!facts.leftover,
    again: facts.again,
    elsewhere: facts.elsewhere,
  });
  // A confirmation covers exactly the state it was given for.
  if (need && facts.confirmed !== need.key) {
    const changed = facts.confirmed ? 'The session changed since you confirmed. ' : '';
    return { kind: 'refuse', result: refuseUnconfirmed(need, changed) };
  }
  if (facts.codevTty && devTty(facts.codevTty) === devTty(tty)) {
    return { kind: 'send', app: 'codev-pty', tty, pid: proc.pid };
  }
  if (facts.terminal === undefined) return { kind: 'needs-terminal', pid: proc.pid, tty };
  const driven = drivenTerminal(facts.terminal);
  if (driven) {
    return { kind: 'send', app: 'driven', terminal: driven.id, label: driven.label, tty, pid: proc.pid };
  }
  switch (facts.terminal) {
    case 'iterm2':
    case 'ghostty':
    case 'terminal':
    case 'cmux':
      return { kind: 'send', app: facts.terminal, tty, pid: proc.pid };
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

/** The terminal a reply goes to, in a sentence. */
const placeName = (plan: { app: string; label?: string }): string => plan.label ?? APP_NAME[plan.app] ?? plan.app;

/** Why a reply to a stopped session whose transcript is gone is refused. */
export const EXPIRED_REPLY_MESSAGE =
  'The session is not running and Claude Code cleaned up its transcript, so it cannot be resumed; nothing was sent.';

/**
 * The background route (background-reply.ts): look at the state once more
 * right before starting the hidden viewer, then report what the transcript
 * showed. Never retried — a retry could deliver the text twice.
 */
/**
 * The processes of the session that is meant. Two accounts can each run a
 * (background) job with one session id; then the account decides. With one
 * account only, a label that differs is an old row's, not another session.
 */
export const procsOfTarget = (procs: LiveSession[], accountLabel: string | undefined): LiveSession[] | 'ambiguous' => {
  const accounts = new Set(procs.map((p) => p.accountLabel).filter(Boolean));
  if (accounts.size < 2) return procs;
  const mine = procs.filter((p) => p.accountLabel === accountLabel);
  return accountLabel && mine.length ? mine : 'ambiguous';
};

/**
 * The other account that alone runs a session with this id, when the target
 * names its account on purpose. A row can be older than the account its
 * session runs in now, so most callers follow the process (`procsOfTarget`);
 * a card about a question that session asked in ITS account must not. Pure.
 */
export const runsElsewhere = (procs: LiveSession[], target: Pick<ReplyTarget, 'accountLabel' | 'exactAccount'>): string | null => {
  if (!target.exactAccount || !target.accountLabel || !procs.length) return null;
  return procs.every((p) => p.accountLabel && p.accountLabel !== target.accountLabel) ? procs[0].accountLabel! : null;
};

/**
 * The account that alone runs a session with this id, when it is not the one
 * the target names. Mostly that is one session that has moved, and the row is
 * old: the text follows the process. It is another session when the named
 * account has a transcript of its own under the id (`ownTranscript`), and
 * then CodeV asks. Pure.
 */
export const otherAccountOf = (procs: LiveSession[], accountLabel: string | undefined): string | null =>
  accountLabel && procs.length > 0 && procs.every((p) => p.accountLabel && p.accountLabel !== accountLabel) ? procs[0].accountLabel! : null;

const sendBackground = async (
  deps: ReplyDeps,
  target: ReplyTarget,
  body: string,
  procs: LiveSession[],
  pid: number,
  readState: () => Promise<StateNow>,
  command: boolean,
  again: string | undefined,
  /** Called right before the text is handed over. */
  onHandOver: () => void,
): Promise<ReplyResult> => {
  const proc = procs.find((p) => p.pid === pid);
  if (!proc || !deps.sendToBackground) return { ok: false, via: 'error', message: 'Could not decide where to send.' };
  const now = await readState();
  if (now.moved) return { ok: false, via: 'other-session', message: now.moved };
  if (now.status === 'needs-attention') {
    return { ok: false, via: 'background-waiting', message: BACKGROUND_WAITING_MESSAGE, pid };
  }
  const need = confirmationNeeded({ ...now, command, again });
  if (need && need.key !== target.confirmBusy) {
    return { ...refuseUnconfirmed(need, 'The session changed just before sending. '), pid };
  }
  onHandOver();
  const out = await deps.sendToBackground({ sessionId: target.sessionId, proc, text: body });
  if (out.kind === 'sent') {
    return {
      ok: true,
      via: 'background-resume',
      message: `Sent to the background session — its transcript shows the message (${Math.max(1, Math.round(out.afterMs / 1000))} s).`,
    };
  }
  if (out.kind === 'ended') {
    // Sending it again is right here: it resumes the session in a tab.
    return {
      ok: false,
      via: 'background-ended',
      message: 'The background session ended just before your message reached it. The message stands in its transcript, but nobody works on it: send it again to resume the session with it.',
    };
  }
  if (out.kind === 'spawn-failed') {
    // Nothing was sent; attaching it in a visible tab is still possible.
    return {
      ok: false,
      via: 'background',
      message: `Could not hand the text to the background session (${out.message}); nothing was sent. Attach it in a new tab and type there.`,
      pid,
    };
  }
  return {
    ok: false,
    via: 'background-unconfirmed',
    message:
      `Sent through a hidden claude --resume, but delivery was not confirmed: its transcript did not show the message (CodeV waits up to ${HIDDEN_SEND_TIMEOUT_MS / 1000} s, less if Claude Code exits first). Check the session before sending again — a second send could arrive twice.`,
    pid,
    maybeDelivered: true,
  };
};

/** What a process's registration says (`ReplyDeps.registrationOf`). */
export interface ProcessSays {
  sessionId: string;
  status: string;
  /** When `status` last changed, epoch ms. */
  statusUpdatedAt?: number;
  /** `←` was pressed in its tab: it goes on in the background as this job (cli/session-self.ts). */
  parkedJobId?: string;
}

/** The session's state as read a moment ago. */
interface StateNow {
  status: string | undefined;
  idleBacked: boolean;
  since?: number;
  /** Its process does not show this session any more: why nothing is sent. */
  moved: string | null;
}

const MOVED_MESSAGE =
  'Its tab runs another session by now (/clear, /resume or /branch was used there); nothing was sent. The list shows the new one after its next refresh.';

/**
 * After `←` a tab shows the list of agents, whose field starts a NEW session
 * with what is typed. After `Esc` or `↩` there it shows the talk again, but
 * that goes on under another id: never the session of this reply.
 */
const parkedMessage = (job: string): string =>
  `This session went on in the background, as ${job} (← was pressed in its tab); nothing was sent. Reply to it from its own row in the list, or type in the tab. If the tab shows the list of agents, ↩ on the session opens it there.`;

let configured: ReplyDeps | null = null;

/** The installed dependencies (the scheduled-send runner reuses the background route). */
export const getReplyDeps = (): ReplyDeps | null => configured;

/** main.ts installs the real dependencies once at startup. */
export const setReplyDeps = (deps: ReplyDeps): void => {
  configured = deps;
};

/**
 * The last text typed into each session (lower-cased id) that has not been
 * seen to arrive: it may still be in the input box, and the next reply would
 * be submitted together with it. Set by a paste, cleared by the transcript.
 * The next reply looks once more first: by then it may have arrived, late or
 * by the person's own Enter. It can be out of date (the person cleared the
 * box), which costs one extra question, never a lost reply. Only a delivery
 * clears it, not a preview, or a review of several would forget it.
 */
const leftovers = new Map<string, SentText>();

/** For a command, which often leaves no trace: not long after what it does would show. */
const COMMAND_ARRIVAL_MS = 4000;
/** A session that is resumed starts first. */
const RESUME_ARRIVAL_MS = 45_000;

const LOOK_FIRST = 'Look at its tab before you send it again: it may be there.';

/** Forget every unsent paste (tests; the app never needs it). */
export const clearLeftovers = (): void => leftovers.clear();

/** The last delivery of each session that has one running or waiting. */
const deliveries = new Map<string, Promise<ReplyResult>>();

/**
 * Send `text` to the session `target` names, after any delivery to the same
 * session that started earlier. Never throws.
 */
export const deliverReply = async (
  target: ReplyTarget,
  text: string,
  deps: ReplyDeps | null = configured,
): Promise<ReplyResult> => {
  const key = String(target?.sessionId).toLowerCase();
  const before = deliveries.get(key);
  // deliverNow never rejects, so the next in line always gets its turn.
  const mine = before ? before.then(() => deliverNow(target, text, deps)) : deliverNow(target, text, deps);
  deliveries.set(key, mine);
  try {
    return await mine;
  } finally {
    if (deliveries.get(key) === mine) deliveries.delete(key);
  }
};

/** What `previewReply` answers for a session that can take the text as it is now. */
const READY = 'ready';

/**
 * What `deliverReply` would answer now, with nothing typed, sent or started:
 * `ok` when the text would go out, otherwise the same question or refusal.
 * It is the same code up to the first write. What only the terminal app can
 * say (no tab has that tty, this Ghostty names no ttys) shows in the delivery,
 * which looks at everything again. Never throws.
 */
export const previewReply = (
  target: ReplyTarget,
  text: string,
  deps: ReplyDeps | null = configured,
): Promise<ReplyResult> => deliverNow({ ...target, resumeIfNotRunning: false }, text, deps, true);

/** One delivery, from looking up the process to the Enter. Never throws. */
const deliverNow = async (
  target: ReplyTarget,
  text: string,
  deps: ReplyDeps | null,
  preview = false,
): Promise<ReplyResult> => {
  if (!deps) return { ok: false, via: 'error', message: 'Reply delivery is not set up in this process.' };
  const checked = checkReplyText(text);
  if ('message' in checked) return { ok: false, via: 'invalid-text', message: checked.message };
  // Claude Code takes `\` and Enter for a line break: the reply would stay in the input box.
  const body = checked.text.endsWith('\\') ? `${checked.text} ` : checked.text;
  if (!target || typeof target.sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(target.sessionId)) {
    return { ok: false, via: 'error', message: 'Not a session id.' };
  }
  const command = !!target.confirmCommands && isCommandText(body);
  const now = deps.now ?? Date.now;
  const leftoverKey = target.sessionId.toLowerCase();
  /** A write was started and not reported as missed: a failure from here on may have left text behind. */
  let writing = false;
  try {
    let procs: LiveSession[];
    try {
      procs = await deps.liveProcesses(target.sessionId);
    } catch {
      return { ok: false, via: 'error', message: 'Could not list running sessions; nothing was sent.' };
    }
    const mine = procsOfTarget(procs, target.accountLabel);
    if (mine === 'ambiguous') {
      return { ok: false, via: 'ambiguous', message: 'Two accounts run a session with this id, and it is not clear which one is meant; nothing was sent.' };
    }
    procs = mine;
    const notHere = runsElsewhere(procs, target);
    if (notHere) {
      return { ok: false, via: 'other-account', message: `A session with this id runs in the account “${notHere}”, and this is about the one in “${target.accountLabel}”; nothing was sent.` };
    }
    const other = otherAccountOf(procs, target.accountLabel);
    const elsewhere =
      // No answer is not a no: then it asks.
      other && (await deps.ownTranscript?.({ sessionId: target.sessionId, project: target.project, accountLabel: target.accountLabel!, other }).catch(() => true)) ? other : null;

    // The process that gets the text, or whose viewer does (`planLiveReply`
    // chooses the same one): another one with this id says nothing about it.
    const speaker: LiveSession | undefined = procs.find((p) => p.background && !p.viewer) ?? procs.find((p) => p.tty || p.viewer) ?? procs[0];
    /** Does the session's transcript show `sent`? */
    const arrival = (sent: SentText, limitMs: number): Promise<Arrival> =>
      deps
        .arrival({
          sessionId: target.sessionId,
          cwd: speaker?.cwd ?? target.project ?? '',
          accountLabel: speaker ? speaker.accountLabel : target.accountLabel,
          sent,
          limitMs,
        })
        .catch((err) => ({ kind: 'cannot-tell' as const, why: (err as Error)?.message ?? String(err) }));
    const record = leftovers.get(leftoverKey);
    let earlier = record;
    let again: string | undefined;
    const late = earlier ? await arrival(earlier, 0) : null;
    if (earlier && late?.kind === 'arrived') {
      if (earlier.text !== body) {
        if (!preview) leftovers.delete(leftoverKey);
      } else if (late.goneOn || procs.length === 0 || !(now() - (late.at ?? 0) < SAME_REPLY_MS)) {
        again = againNote(late.at);
      } else if (preview) {
        return { ok: false, via: 'arrived-before', message: `The session got these same words${clockTime(late.at)}: they are not sent again.` };
      } else {
        leftovers.delete(leftoverKey);
        return { ok: true, via: 'arrived-before', message: `This had arrived meanwhile${clockTime(late.at)}; it was not sent a second time.` };
      }
      earlier = undefined;
    }

    if (procs.length === 0) {
      // Claude Code cleaned up the transcript and the archive has no copy:
      // `claude --resume` would only fail in a new terminal (#135). Neither
      // offered nor done, whatever the caller confirmed. A failed look is
      // not a "gone".
      const found = await deps
        .hasTranscript({ sessionId: target.sessionId, project: target.project, accountLabel: target.accountLabel })
        .catch(() => true);
      if (!found) {
        return { ok: false, via: 'expired', message: EXPIRED_REPLY_MESSAGE };
      }
      if (preview && !target.project) {
        return { ok: false, via: 'error', message: 'Cannot resume: the session has no project path.' };
      }
      if (!target.resumeIfNotRunning) {
        return {
          ok: false,
          via: 'confirm-resume',
          message: `The session is not running.${earlier ? ' An earlier try has not been seen to arrive.' : again ? ` ${again}` : ''} Resume it with this message as its first prompt?${command ? ` ${COMMAND_NOTE}` : ''}`,
        };
      }
      if (!target.project) {
        return { ok: false, via: 'error', message: 'Cannot resume: the session has no project path.' };
      }
      const sent: SentText = { text: body, sentAt: now() };
      const opened = await deps.resume({
        sessionId: target.sessionId,
        project: target.project,
        accountLabel: target.accountLabel,
        text: body,
      });
      if (!opened.ok && !opened.maybeDelivered) return opened;
      leftovers.set(leftoverKey, sent);
      const came = await arrival(sent, RESUME_ARRIVAL_MS);
      if (came.kind === 'arrived') {
        leftovers.delete(leftoverKey);
        return { ok: true, via: opened.via, message: 'Resumed with your message as its first prompt.' };
      }
      return opened.ok
        ? {
            ok: false,
            via: came.kind,
            maybeDelivered: true,
            message: `${opened.message} ${came.kind === 'cannot-tell' ? `CodeV cannot tell whether it arrived: ${came.why}.` : 'The session has not shown the message yet: it may still be starting, or ask something first.'} ${LOOK_FIRST}`,
          }
        : opened;
    }

    /** The session's state NOW: read to plan, and again right before each write. */
    let hasSpoken = false;
    const readState = async (): Promise<StateNow> => {
      const [entry, says] = await Promise.all([
        deps.statusOf(target.sessionId),
        deps.registrationOf?.(speaker).catch((): null => null) ?? null,
      ]);
      const hookSince = entry ? entry.timestamp * 1000 : undefined;
      // It could be read a moment ago: whatever it would say now is not known.
      // A prompt that the hook knows is known all the same.
      if (!says && hasSpoken && entry?.status !== 'needs-attention') return { status: undefined, idleBacked: false, moved: null };
      hasSpoken = !!says;
      if (says && says.sessionId.toLowerCase() !== target.sessionId.toLowerCase()) {
        return { status: undefined, idleBacked: false, moved: MOVED_MESSAGE };
      }
      if (says?.parkedJobId) return { status: undefined, idleBacked: false, moved: parkedMessage(says.parkedJobId) };
      // Its own word on an open prompt or dialog, whatever the hook says.
      if (says?.status === 'waiting') {
        return { status: 'needs-attention', idleBacked: false, since: says.statusUpdatedAt ?? hookSince, moved: null };
      }
      let idleBacked = false;
      if (entry?.status === 'idle') {
        const proc = procs.find((p) => !!p.tty) ?? procs[0];
        const ev = await deps.turnEvidence(target.sessionId, proc).catch(() => null);
        idleBacked = isIdleBacked(entry.timestamp, ev);
      }
      return { status: entry?.status, idleBacked, since: hookSince, moved: null };
    };
    const codevPty = deps.codevPty();
    const leftover = !!earlier;
    const state = await readState();
    if (state.moved) return { ok: false, via: 'other-session', message: state.moved };
    const facts = {
      procs,
      ...state,
      command,
      leftover,
      again,
      elsewhere,
      confirmed: target.confirmBusy,
      codevTty: codevPty?.tty ?? null,
      backgroundSend: !!deps.sendToBackground,
    };
    let plan = planLiveReply(facts);
    if (plan.kind === 'needs-terminal') {
      plan = planLiveReply({ ...facts, terminal: await deps.terminalOf(plan.pid) });
    }
    if (plan.kind === 'refuse') return plan.result;
    if (preview && plan.kind === 'send-background') {
      return { ok: true, via: READY, message: 'Handed over as its next turn; takes several seconds.' };
    }
    if (plan.kind === 'send-background') {
      const handed: SentText = { text: body, sentAt: now() };
      const result = await sendBackground(deps, target, body, procs, plan.pid, readState, command, again, () => {
        writing = true;
      });
      // The next reply looks once more whether it came after all.
      if (result.maybeDelivered) leftovers.set(leftoverKey, handed);
      else if (result.ok) leftovers.delete(leftoverKey);
      return result;
    }
    if (plan.kind !== 'send') return { ok: false, via: 'error', message: 'Could not decide where to send.' };

    const { app, tty, pid } = plan;
    /**
     * The session's process must hold the terminal's keyboard NOW. Null when
     * it does; otherwise why not. A failed look counts as "no".
     */
    const notForeground = async (): Promise<string | null> => {
      let procsOnTty: TtyProc[];
      try {
        procsOnTty = await deps.ttyProcs(tty);
      } catch {
        return 'Could not check what has the keyboard of its terminal; nothing was sent.';
      }
      const v = foregroundVerdict(procsOnTty, pid);
      return 'message' in v ? v.message : null;
    };
    /**
     * A state the person did not confirm, if the session is in one NOW. A
     * command alone is not one: it was settled when planning.
     */
    const unconfirmed = async () => {
      const now = await readState();
      if (now.moved) return now.moved;
      const need = confirmationNeeded({ ...now, command, leftover, again, elsewhere });
      return need?.state && need.key !== target.confirmBusy ? need : null;
    };
    /** The last look before the paste: the refusal, or null to go on. */
    const refuseBeforePaste = async (): Promise<ReplyResult | null> => {
      const [need, hands] = await Promise.all([unconfirmed(), notForeground()]);
      if (hands) return { ok: false, via: 'not-foreground', message: hands };
      if (typeof need === 'string') return { ok: false, via: 'other-session', message: need };
      if (need) return refuseUnconfirmed(need, 'The session changed just before sending. ');
      writing = true;
      return null;
    };
    if (app === 'cmux' && (body.includes('\n') || body.includes('\\'))) {
      return {
        ok: false,
        via: 'unsupported',
        message: 'cmux takes one line without backslashes (its send command turns \\n, \\r and \\t into keys).',
      };
    }
    if (preview) {
      const hands = await notForeground();
      return hands
        ? { ok: false, via: 'not-foreground', message: hands }
        : { ok: true, via: READY, message: `Idle in ${placeName(plan)}.`, typed: true };
    }
    /**
     * The text is in the prompt but not submitted: say so, or a second send
     * would submit both texts together.
     */
    const pastedNotSent = (why: string): ReplyResult => ({
      ok: false,
      via: 'pasted-not-sent',
      message: `The text was pasted but Enter was not pressed (${why}) — check the tab before sending again.`,
      maybeDelivered: true,
    });
    /** The last look between the paste and the Enter: why the Enter must not follow, or null. */
    const stopBeforeEnter = async (): Promise<ReplyResult | null> => {
      const [changed, hands] = await Promise.all([
        unconfirmed().then(
          (need) => (typeof need === 'string' ? 'its tab shows another session by now' : need?.state ? STOPPED_NOTE[need.state] : null),
          () => "the session's state could not be read again",
        ),
        notForeground(),
      ]);
      if (hands) {
        return {
          ok: false,
          via: 'not-foreground',
          message: `The text was pasted but Enter was NOT pressed: the terminal changed hands in between. ${hands.replace(/;? ?nothing was sent\.$/, '.')}`,
          maybeDelivered: true,
        };
      }
      return changed ? pastedNotSent(changed) : null;
    };

    /** The text goes into the input box; until the transcript shows it, the next reply must ask. */
    let sent: SentText = { text: body, foreign: target.foreign, sentAt: now() };
    const pastedNow = (): void => {
      sent = { ...sent, sentAt: now() };
      leftovers.set(leftoverKey, sent);
    };
    /**
     * Enter was pressed: is the message there? `unsure` is the answer when it
     * is not and the terminal did not confirm the Enter either.
     */
    const entered = async (unsure?: ReplyResult): Promise<ReplyResult> => {
      const place = `${placeName(plan)} (${tty})`;
      const via = plan.app === 'driven' ? plan.terminal : app;
      const isCommand = isCommandText(body);
      const came = await arrival(sent, isCommand ? COMMAND_ARRIVAL_MS : ARRIVAL_MS);
      if (came.kind === 'arrived') {
        leftovers.delete(leftoverKey);
        return { ok: true, via, message: `Sent to ${place}.`, typed: true, ...(came.before ? { wentAlong: came.before } : {}) };
      }
      if (came.kind === 'ran') {
        leftovers.delete(leftoverKey);
        return { ok: false, via: 'ran-in-shell', maybeDelivered: true, message: `The input box in ${place} was in shell mode (a “!” stood there), so your reply ran as a shell command, and Claude did not get it as a message. Look at that tab.` };
      }
      if (unsure) return unsure;
      if (isCommand) {
        // What a command does can show where its words do not.
        const after = await readState();
        if (after.moved || after.status === 'needs-attention') {
          leftovers.delete(leftoverKey);
          return { ok: true, via, typed: true, message: after.moved ? `Ran in ${place}: that tab has another session now.` : `Ran in ${place}, which now shows a dialog.` };
        }
        return { ok: false, via: 'cannot-tell', maybeDelivered: true, message: `Typed into ${place}, but CodeV cannot tell whether it ran: a command does not always show in the transcript. ${LOOK_FIRST}` };
      }
      return came.kind === 'cannot-tell'
        ? { ok: false, via: came.kind, maybeDelivered: true, message: `Typed into ${place}, but CodeV cannot tell whether it arrived: ${came.why}. ${LOOK_FIRST}` }
        : { ok: false, via: came.kind, maybeDelivered: true, message: `Typed into ${place}, but the session has not shown it. Its tab may be on another view (⌃O, a search, a menu), which takes the keys. ${LOOK_FIRST}` };
    };
    switch (app) {
      case 'codev-pty': {
        const before = await refuseBeforePaste();
        if (before) return before;
        if (!codevPty || !deps.writeCodevPty(bracketedPaste(body, target.foreign), codevPty)) {
          return { ok: false, via: app, message: "CodeV's Term tab was closed or restarted; nothing was sent." };
        }
        pastedNow();
        await deps.sleep(150);
        const stopped = await stopBeforeEnter();
        if (stopped) return stopped;
        if (!deps.writeCodevPty('\r', codevPty)) {
          // The shell that held the text is gone, and the text with it.
          leftovers.delete(leftoverKey);
          return pastedNotSent("CodeV's Term tab was closed or restarted");
        }
        return await entered();
      }
      case 'driven': {
        const { terminal, label } = plan as Extract<typeof plan, { app: 'driven' }>;
        const input = await deps.drivenInput(terminal, pid);
        if ('message' in input) return { ok: false, via: 'not-found', message: input.message };
        const before = await refuseBeforePaste();
        if (before) return before;
        pastedNow();
        try {
          await input.write(bracketedPaste(body, target.foreign));
        } catch (err) {
          // It may be in the input box all the same: the next reply asks first.
          return {
            ok: false,
            via: 'pasted-not-sent',
            message: `${label} did not confirm the paste (${(err as Error)?.message ?? String(err)}), and Enter was not pressed — check the tab before sending again.`,
            maybeDelivered: true,
          };
        }
        await deps.sleep(150);
        const stopped = await stopBeforeEnter();
        if (stopped) return stopped;
        try {
          await input.enter();
        } catch (err) {
          // No answer is not a no: the transcript knows.
          return await entered({
            ok: false,
            via: 'pasted-not-sent',
            maybeDelivered: true,
            message: `The text was pasted, but ${label} did not confirm Enter (${(err as Error)?.message ?? String(err)}), so it may have been sent — check the tab before sending again.`,
          });
        }
        return await entered();
      }
      case 'cmux': {
        const surface = findCmuxSurfaceByTty(await deps.cmux(['tree', '--all']), tty);
        if (!surface) return { ok: false, via: 'not-found', message: `No cmux surface has ${tty}; nothing was sent.` };
        const where = ['--workspace', surface.workspace, '--surface', surface.surface];
        const before = await refuseBeforePaste();
        if (before) return before;
        pastedNow(); // also when cmux does not answer in time: it may be there
        await deps.cmux(['send', ...where, '--', body]);
        await deps.sleep(150);
        const stopped = await stopBeforeEnter();
        if (stopped) return stopped;
        try {
          await deps.cmux(['send-key', ...where, 'enter']);
        } catch (err) {
          return await entered(pastedNotSent((err as Error)?.message ?? String(err)));
        }
        return await entered();
      }
      default: {
        /** The script looked and found no tab: nothing was typed. */
        const notSent = (out: string): ReplyResult => {
          if (record) leftovers.set(leftoverKey, record);
          else leftovers.delete(leftoverKey);
          return out === 'no tty'
            ? {
                ok: false,
                via: 'unsupported',
                message: 'This Ghostty does not report terminal ttys (a tip build does), so the tab cannot be matched exactly; nothing was sent.',
              }
            : { ok: false, via: 'not-found', message: `No ${APP_NAME[app]} tab has ${tty}; nothing was sent.` };
        };
        const before = await refuseBeforePaste();
        if (before) return before;
        // Before the script and not after it: one that is stopped for taking too
        // long may have typed the text all the same, and the next reply must ask.
        pastedNow();
        if (app === 'terminal') {
          // `do script` types the text and the Return in one write, so this is
          // the last look before both (the script takes ~0.1–0.3 s).
          const out = await deps.osascript(buildTerminalAppReplyScript(tty, body, target.foreign));
          return out === 'sent' ? await entered() : notSent(out);
        }
        // iTerm2, Ghostty: paste, wait, look again, then Enter. Ghostty gets
        // one command for each part: when it fails between two, some of the
        // text is there.
        let pasted: string;
        try {
          pasted = await deps.osascript(
            app === 'iterm2' ? buildITerm2PasteScript(tty, body, target.foreign) : buildGhosttyPasteScript(tty, body, target.foreign),
          );
        } catch (err) {
          if (app === 'iterm2' || pasteParts(body, target.foreign).length < 2) throw err;
          return {
            ok: false,
            via: 'pasted-not-sent',
            message: `${APP_NAME[app]} did not confirm the paste (${(err as Error)?.message ?? String(err)}), and Enter was not pressed — check the tab before sending again.`,
            maybeDelivered: true,
          };
        }
        if (pasted !== 'pasted') return notSent(pasted);
        await deps.sleep(200);
        const stopped = await stopBeforeEnter();
        if (stopped) return stopped;
        let out: string;
        try {
          out = await deps.osascript(app === 'iterm2' ? buildITerm2EnterScript(tty) : buildGhosttyEnterScript(tty));
        } catch (err) {
          return await entered(pastedNotSent((err as Error)?.message ?? String(err)));
        }
        if (out === 'sent') return await entered();
        return pastedNotSent(`the ${APP_NAME[app]} tab with ${tty} could not be found again`);
      }
    }
  } catch (err) {
    return {
      ok: false,
      via: 'error',
      message: `Sending failed: ${(err as Error)?.message ?? String(err)}${writing ? ' The text may have arrived all the same: look at the tab before you send it again.' : ''}`,
      ...(writing ? { maybeDelivered: true as const } : {}),
    };
  }
};
