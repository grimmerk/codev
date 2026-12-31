/**
 * Replying to a background session (`claude --bg`) that has no `claude
 * attach` viewer, without typing into anything. Main process; pure apart
 * from the injected dependencies, so the tests drive it with fakes.
 *
 * The route (study 1218 §T1, option T1-c′): run
 *   claude --resume <sessionId> "<text>"
 * in a hidden pseudo-terminal CodeV owns. Claude Code documents that resuming
 * a session that is still running opens it through `claude attach`, and that
 * a prompt passed on the command line "goes to it as its next turn" — queued
 * when the session is busy. Nothing is typed, so no keystroke can answer a
 * dialog. Then:
 *   ① watch the transcript, from where it ended before the spawn, for the
 *     record that carries this text: a `user` record, or — when the session
 *     was busy — an `attachment` of type `queued_command` (≤ 60 s);
 *   ② hang up the pty (close its master), which ends the viewer: `claude
 *     attach` ignores SIGTERM (measured), and a hang-up does not stop the
 *     session itself;
 *     — unless no background process holds the session any more. Claude Code
 *     ends one that nobody looks at, and when that falls into the start of
 *     `claude --resume`, this IS the session, as an ordinary one: it writes
 *     the record too, and the hang-up ends its turn (tried with 2.1.358).
 *     That is reported as "ended", and not as sent;
 *   ③ report "sent" when ① saw the record within the time limit, else "not
 *     confirmed". Never retry: the text may have arrived anyway, and a
 *     second send would deliver it twice.
 *
 * Measured 2026-12-19 on a test session (Claude Code 2.1.353): the `--resume`
 * process starts as a normal CLI for about 3 s — long enough to write its own
 * `sessions/<pid>.json` (`kind: interactive`, same session id) — then removes
 * it and turns into `claude attach`. The session process itself writes every
 * transcript record (the queue records, the user record, the reply), in one
 * chain; no second writer appeared. Delivery took 12–28 s with the machine at
 * load 40+, 7.6 s when it was quiet (study 1218).
 */

/**
 * How long the hidden viewer waits for the transcript to show the text. The
 * study proposed 30 s; measured 2026-12-19 at load average 40–60, the
 * `claude --resume` start-up alone took about 30 s: one message arrived just
 * after a 30 s window, and one sent while the session was busy was hung up
 * before Claude Code handed it over (lost, never delivered). A hang-up before
 * the handover delivers nothing, so a longer wait costs only time.
 */
export const HIDDEN_SEND_TIMEOUT_MS = 60000;
/** How often the transcript is read while waiting. */
export const HIDDEN_SEND_POLL_MS = 300;
/**
 * How many bytes just before the pre-spawn boundary must stay unchanged. A
 * rewrite that keeps the file as long (or longer) — metadata inserted before
 * older records, say — moves bytes across the boundary; an append never does.
 */
export const ANCHOR_BYTES = 4096;
/** After the hang-up, how long before the viewer is killed outright. */
export const HANGUP_GRACE_MS = 3000;

/** Text as a transcript record would carry it: line ends normalised, outer blanks trimmed. */
const normalise = (s: string): string => s.replace(/\r\n?/g, '\n').trim();

/** The text of a `user` record's message: a string, or its text blocks joined. */
const userText = (message: unknown): string | null => {
  if (!message || typeof message !== 'object') return null;
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts = content
      .filter((b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'text')
      .map((b) => String((b as { text?: unknown }).text ?? ''));
    return texts.length ? texts.join('\n') : null;
  }
  return null;
};

/**
 * Does this transcript record show `text` arriving as the person's turn?
 * A `user` record with exactly that text, or a `queued_command` attachment
 * with it as its prompt. A peer message or a record from another origin does
 * not count. Pure.
 */
export const recordDeliversText = (record: unknown, text: string): boolean => {
  if (!record || typeof record !== 'object') return false;
  const want = normalise(text);
  if (!want) return false;
  const r = record as Record<string, unknown>;
  const human = (origin: unknown) =>
    origin === undefined || (!!origin && typeof origin === 'object' && (origin as { kind?: unknown }).kind === 'human');
  if (r.type === 'user') {
    if (!human(r.origin)) return false;
    const got = userText(r.message);
    return got !== null && normalise(got) === want;
  }
  if (r.type === 'attachment') {
    const a = r.attachment as Record<string, unknown> | undefined;
    if (!a || a.type !== 'queued_command' || typeof a.prompt !== 'string') return false;
    if (!human(a.origin)) return false;
    return normalise(a.prompt) === want;
  }
  return false;
};

/**
 * Reads appended transcript text a piece at a time and says when a record
 * delivering `text` has gone by. A line cut at the end of a piece is kept
 * until the rest arrives.
 */
export const deliveryScanner = (text: string): { feed: (chunk: string) => boolean } => {
  let carry = '';
  let found = false;
  return {
    feed: (chunk: string) => {
      if (found) return true;
      const lines = (carry + chunk).split('\n');
      carry = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          if (recordDeliversText(JSON.parse(line), text)) {
            found = true;
            return true;
          }
        } catch {
          // A line that is not JSON is not a delivery.
        }
      }
      return false;
    },
  };
};

/** The hidden viewer, as `sendViaHiddenResume` needs it. */
export interface HiddenViewer {
  /** Close the pty master: the viewer gets SIGHUP and ends. */
  hangUp: () => void;
  /** The last resort if it is still there after the grace period. */
  kill: () => void;
  /** Resolves once the process has exited. */
  exited: Promise<void>;
}

export interface HiddenSendDeps {
  /** Spawn `line` (a shell command line) in a new hidden pty in `cwd`. Throws on failure. */
  spawn: (line: string, cwd: string) => HiddenViewer;
  /** The transcript's size in bytes now; null when it cannot be opened for reading. */
  transcriptSize: () => number | null;
  /**
   * `len` bytes of the transcript from byte `start`, as text; null when they
   * cannot be read. Used to check that what was there before the spawn is
   * still there (`ANCHOR_BYTES`).
   */
  readRange: (start: number, len: number) => string | null;
  /** Which file the path names now (device + inode); null when unknown. */
  identity: () => string | null;
  /**
   * Before the spawn, from ONE open of the file: its size, the `anchorBytes`
   * bytes before that size (as `readRange` would return them) and its
   * identity — so a replace between separate reads cannot mix two files.
   * Null when the file cannot be opened and read.
   */
  snapshot: (anchorBytes: number) => { size: number; anchor: string; id: string } | null;
  /**
   * The transcript from byte `offset` on, as text, and the byte offset it
   * read up to (whole lines only); `{ text: '', end: offset }` when unreadable.
   */
  readFrom: (offset: number) => { text: string; end: number };
  /** Does a background process hold this session now? */
  isHeld: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export type HiddenSendOutcome =
  | { kind: 'sent'; afterMs: number }
  /** The session had ended: the text stands in its transcript, and nobody works on it. */
  | { kind: 'ended' }
  | { kind: 'not-confirmed' }
  | { kind: 'spawn-failed'; message: string };

/** Wait for `p`, at most `ms`; true when it settled in time. */
const within = async (p: Promise<void>, ms: number, sleep: (ms: number) => Promise<void>): Promise<boolean> => {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  await Promise.race([p.catch(() => undefined), sleep(ms)]);
  return done;
};

/**
 * Run `line` (the account's `claude --resume <id> '<text>'`) in a hidden pty
 * and report whether the transcript shows the text. The viewer is always
 * hung up before this returns, whatever happened. Never retries.
 */
export const sendViaHiddenResume = async (
  deps: HiddenSendDeps,
  req: { line: string; cwd: string; text: string; timeoutMs?: number; pollMs?: number },
): Promise<HiddenSendOutcome> => {
  const timeoutMs = req.timeoutMs ?? HIDDEN_SEND_TIMEOUT_MS;
  const pollMs = req.pollMs ?? HIDDEN_SEND_POLL_MS;
  // Where the transcript ends now: only what is written after counts. No
  // boundary, no send — an older identical message could confirm it falsely.
  const snap = deps.snapshot(ANCHOR_BYTES);
  if (snap === null) return { kind: 'spawn-failed', message: 'its transcript could not be read' };
  const { size: boundary, anchor, id: fileId } = snap;
  const anchorStart = Math.max(0, boundary - ANCHOR_BYTES);
  let offset = boundary;
  const scan = deliveryScanner(req.text);
  let viewer: HiddenViewer;
  try {
    viewer = deps.spawn(req.line, req.cwd);
  } catch (err) {
    return { kind: 'spawn-failed', message: (err as Error)?.message ?? String(err) };
  }
  let exited = false;
  viewer.exited.then(
    () => (exited = true),
    () => (exited = true),
  );
  /**
   * Read what was appended since the last look; true once the text is seen.
   * A transcript that shrank, was replaced by another file, or no longer has
   * the bytes it had just before the boundary was rewritten: the boundary
   * means nothing any more, so nothing after that point is trusted (fail
   * closed).
   */
  let rewritten = false;
  const sawIt = (): boolean => {
    if (rewritten) return false;
    const size = deps.transcriptSize();
    if (size === null || size === offset) return false;
    const replaced = deps.identity() !== fileId;
    if (size < offset || replaced || deps.readRange(anchorStart, boundary - anchorStart) !== anchor) {
      rewritten = true;
      return false;
    }
    const read = deps.readFrom(offset);
    offset = read.end;
    return scan.feed(read.text);
  };
  const start = deps.now();
  let sentAt: number | null = null;
  let held = true;
  try {
    // Look, then stop if the viewer is gone or time is up, else wait. The
    // look comes first, so there is always one after the last wait (at the
    // deadline) and one after the viewer exited on its own (wrong account,
    // no such session — it may still have handed the text over).
    for (;;) {
      if (sawIt()) {
        sentAt = deps.now();
        held = deps.isHeld();
        break;
      }
      const left = timeoutMs - (deps.now() - start);
      if (exited || rewritten || left <= 0) break;
      await deps.sleep(Math.min(pollMs, left));
    }
  } finally {
    // Hang up — never SIGTERM, which `claude attach` ignores.
    try {
      viewer.hangUp();
    } catch {
      // already gone
    }
    if (!(await within(viewer.exited, HANGUP_GRACE_MS, deps.sleep))) {
      try {
        viewer.kill();
      } catch {
        // already gone
      }
    }
  }
  if (!held) return { kind: 'ended' };
  return sentAt !== null ? { kind: 'sent', afterMs: sentAt - start } : { kind: 'not-confirmed' };
};
