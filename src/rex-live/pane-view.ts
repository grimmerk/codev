/**
 * One Rex pane shown live: the screen as it is, then everything its program
 * writes, and what is typed on its way back.
 *
 * ```
 *  data connection ──► pieces ──┐
 *                               ├─► in order, a few ms together ──► the view (xterm.js)
 *  control: `format` ──► paint ─┘
 *  the view ──► text / key / paste ──► control ──► this pane, by its id
 * ```
 *
 * **Paint and stream must fit together.** The stream starts with a snapshot
 * xterm.js cannot read, so the screen is asked for as escape sequences. That
 * answer comes on another connection than the output, and neither says where
 * in the other it belongs. So a paint counts only when nothing was written
 * from the question until a moment after the answer (`QUIET_MS`); then it is
 * exact. A program that writes without a pause gets a paint that may be off
 * by a few characters, and another try as soon as it pauses, or at growing
 * distances while it does not.
 */
import type { RexControl, RexEvent } from './rex-connection';
import { paintFromTail, sizeOf, StreamPiece } from './rex-wire';

const TERMINAL = 'com.superlogical.terminal.';

/** Which pane, in Rex's own ids. */
export interface PaneRef {
  session: string;
  block: string;
}

export type PaneMessage =
  /** Start anew at this size and draw `text`. */
  | { kind: 'paint'; cols: number; rows: number; text: string }
  | { kind: 'size'; cols: number; rows: number }
  | { kind: 'output'; bytes: Uint8Array }
  /** A new picture was due and could not be taken: what is shown may differ from the terminal, until `false`. */
  | { kind: 'old'; old: boolean }
  /** Nothing comes any more. */
  | { kind: 'ended'; message: string };

export type PaneInput =
  | { kind: 'text'; text: string }
  | { kind: 'paste'; text: string }
  /** A key by Rex's names (`enter`, `arrow_up`, `key_c`); Rex turns it into what the program expects. */
  | { kind: 'key'; key: string; mods: string; codepoint?: number };

export interface PaneConnection {
  control: RexControl;
  /** Starts the stream; pieces may come before it resolves. */
  stream: (handlers: { onPieces: (pieces: StreamPiece[]) => void; onClose: () => void }) => Promise<{ close: () => void }>;
}

export interface PaneDeps {
  connect: (onEvent: (event: RexEvent) => void, onClose: () => void) => Promise<PaneConnection>;
  sleep: (ms: number) => Promise<void>;
  /** Runs `f` after `ms`; the answer cancels it. */
  after: (ms: number, f: () => void) => () => void;
}

/** After the answer to `format`, this long without output makes the paint exact. */
export const QUIET_MS = 15;
const TRIES = 6;
/**
 * An inexact picture is painted again when nothing was written for the first of these; while the program goes on, after
 * that time, then twice as long, and so on up to the second.
 */
export const REPAINT_MS = [250, 8000] as const;
/** Output is handed on at most this often; the first after a pause at once. */
export const BATCH_MS = 8;
/**
 * More than this in one batch nobody can read: it is left out, and the end is painted. It is also about what xterm.js
 * gets through in that time (8 MB a second); what it cannot keep up with it would store, and in the end refuse.
 */
export const MAX_BATCH = 64 * 1024;
/** How much of a long history is painted. */
const HISTORY_BYTES = 300_000;
/** One answer: `max_bytes` counts the text as JSON, where an ESC takes six bytes, so the history comes in several. */
const ANSWER_BYTES = 600_000;

export interface PaneView {
  /** The connection it uses, for questions about the pane. */
  control: RexControl;
  /** Resolves when Rex has taken it. */
  type: (input: PaneInput) => Promise<void>;
  /** Paint anew. */
  redraw: () => void;
  close: () => void;
}

export const openPane = async (
  pane: PaneRef,
  handlers: {
    onMessages: (messages: PaneMessage[]) => void;
    /** Names or tabs of its session changed. */
    onChanged?: () => void;
    /** Another program is in front in the pane: Rex's `process_changed`, with `foreground` and `ancestors`. */
    onFront?: (process: any) => void;
  },
  deps: PaneDeps,
): Promise<PaneView> => {
  let closed = false;
  let connection: PaneConnection | null = null;
  let stream: { close: () => void } | null = null;
  /** Pieces that came so far; what `count` was tells whether anything came since. */
  let count = 0;
  /** While a paint is being fetched, output waits here. */
  let held: { at: number; piece: StreamPiece }[] | null = [];
  let exact = false;
  let cancelRepaint: (() => void) | null = null;
  let repaintMs: number = REPAINT_MS[0];
  let cancelQuiet: (() => void) | null = null;

  // --- to the view, a few milliseconds together ---
  let batch: PaneMessage[] = [];
  let batchBytes = 0;
  let resting = true;
  const flush = () => {
    if (!batch.length || closed) return;
    const messages = batch;
    batch = [];
    batchBytes = 0;
    handlers.onMessages(messages);
  };
  const push = (message: PaneMessage) => {
    if (closed) return;
    if (message.kind === 'output') {
      batchBytes += message.bytes.length;
      if (batchBytes > MAX_BATCH) {
        batch = batch.filter((m) => m.kind !== 'output');
        batchBytes = 0;
        exact = false;
        repaintSoon();
        return;
      }
    }
    batch.push(message);
    if (!resting) return;
    resting = false;
    flush();
    const next = () => {
      if (closed) return;
      if (!batch.length) {
        resting = true;
        return;
      }
      flush();
      deps.after(BATCH_MS, next);
    };
    deps.after(BATCH_MS, next);
  };

  const end = (message: string) => {
    if (closed) return;
    push({ kind: 'ended', message });
    flush();
    close();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    cancelRepaint?.();
    cancelQuiet?.();
    stream?.close();
    connection?.control.close();
  };

  const show = (piece: StreamPiece) => {
    if (piece.kind === 'size') {
      push({ kind: 'size', cols: piece.cols, rows: piece.rows });
      // Two terminals wrap the old lines anew each in their own way.
      exact = false;
    } else {
      push({ kind: 'output', bytes: new Uint8Array(piece.bytes) });
    }
  };
  const onPieces = (pieces: StreamPiece[]) => {
    if (closed) return;
    for (const piece of pieces) {
      count++;
      if (held) held.push({ at: count, piece });
      else show(piece);
    }
    if (!held && !exact) {
      repaintSoon();
      repaintWhenQuiet();
    }
  };

  const onEvent = (event: RexEvent) => {
    // It follows every change of a name, a tab or a pane (reference/events in Rex's docs).
    if (event.type === 'session_view_changed' && event.session === pane.session) handlers.onChanged?.();
    if (event.block !== pane.block) return;
    if (event.type === 'process_changed') handlers.onFront?.(event.payload);
    else if (event.type === 'block_closed') end('This terminal was closed in Rex.');
  };

  const lost = () => end('The connection to Rex was lost.');
  connection = await deps.connect(onEvent, lost);
  const { control, stream: startStream } = connection;
  const method = (name: string, args: object = {}): Promise<any> =>
    control.call(TERMINAL + name, { session_id: pane.session, block_id: pane.block, args });

  /** The screen and the end of its history, as escape sequences. */
  const picture = async (): Promise<PaneMessage> => {
    const [size, shot] = await Promise.all([
      method('size'),
      method('format', {
        format: 'vt',
        extra_cursor: true,
        extra_modes: true,
        extra_style: true,
        extra_scrolling_region: true,
        extra_charsets: true,
        max_bytes: ANSWER_BYTES,
      }),
    ]);
    const is = sizeOf(size);
    if (!is || typeof shot?.content !== 'string') throw new Error('Rex gave an answer CodeV cannot read');
    let text: string = shot.content;
    if (shot.id) {
      // Longer than one answer: its end is what is on screen.
      let tail = '';
      let offset = Math.max(0, Number(shot.total) - HISTORY_BYTES);
      for (let eof = false; !eof; ) {
        const part = await method('blob_read', { id: shot.id, offset, max_bytes: ANSWER_BYTES });
        if (typeof part?.data !== 'string' || (!part.data && !part.eof)) throw new Error('Rex gave an answer CodeV cannot read');
        // The first part can begin inside a character: Rex gives U+FFFD, three bytes long, for each single byte of it.
        const cut = tail ? 0 : /^\uFFFD{0,3}/.exec(part.data)[0].length;
        tail += part.data;
        offset += Buffer.byteLength(part.data) - 2 * cut;
        eof = part.eof === true;
      }
      text = paintFromTail(shot.content, tail);
    }
    return { kind: 'paint', ...is, text };
  };

  /** What waited goes on to the view, but for what the picture already has. */
  const release = (upTo: number) => {
    const waiting = held ?? [];
    held = null;
    for (const h of waiting) if (h.at > upTo) show(h.piece);
  };

  let painting = false;
  let old = false;
  const paint = async (): Promise<void> => {
    if (painting || closed) return;
    painting = true;
    held ??= [];
    try {
      for (let i = 1; ; i++) {
        const before = count;
        const p = await picture();
        const then = count;
        await deps.sleep(QUIET_MS);
        if (closed) return;
        exact = count === before;
        if (!exact && i < TRIES) continue;
        push(p);
        if (old) push({ kind: 'old', old: (old = false) });
        release(then);
        break;
      }
    } catch (e) {
      // The picture stays as it was, what came meanwhile is shown, and it is tried again later.
      exact = false;
      release(0);
      painting = false;
      if (!old) push({ kind: 'old', old: (old = true) });
      repaintSoon();
      throw e;
    }
    painting = false;
    if (exact) {
      repaintMs = REPAINT_MS[0];
      return;
    }
    repaintSoon();
    repaintWhenQuiet();
  };
  /** The end of the output is where a question stands: it must not wait for the longer distances. */
  const repaintWhenQuiet = () => {
    if (closed) return;
    cancelQuiet?.();
    cancelQuiet = deps.after(REPAINT_MS[0], () => {
      cancelQuiet = null;
      if (exact || painting) return;
      cancelRepaint?.();
      cancelRepaint = null;
      paint().catch(() => undefined);
    });
  };
  const repaintSoon = () => {
    if (cancelRepaint || painting || closed) return;
    const ms = repaintMs;
    repaintMs = Math.min(ms * 2, REPAINT_MS[1]);
    cancelRepaint = deps.after(ms, () => {
      cancelRepaint = null;
      paint().catch(() => undefined);
    });
  };

  try {
    await control.call('session.attach', { session_id: pane.session });
    stream = await startStream({ onPieces, onClose: () => end('This terminal ended.') });
    if (closed) {
      stream.close();
      throw new Error('Rex closed the connection');
    }
    await paint();
  } catch (e) {
    close();
    throw e;
  }
  return {
    control,
    type: async (input) => {
      if (closed) throw new Error('this terminal is not connected');
      const to = { session_id: pane.session, block_id: pane.block };
      // `client.action` and `block.event` keep one order on a connection (`rex api describe client.action`).
      if (input.kind === 'text') {
        await control.call('client.action', { action: `${TERMINAL}write`, ...to, args: { data: input.text } });
      } else if (input.kind === 'paste') {
        await control.call('block.event', { ...to, event: { type: 'paste', payload: { text: input.text } } });
      } else {
        const { key, mods, codepoint } = input;
        const payload = { key, mods, ...(codepoint ? { unshifted_codepoint: codepoint } : {}) };
        const press = control.call('block.event', { ...to, event: { type: 'key', payload: { ...payload, action: 'press' } } });
        const release = control.call('block.event', { ...to, event: { type: 'key', payload: { ...payload, action: 'release' } } });
        await Promise.all([press, release]);
      }
    },
    redraw: () => void paint().catch(() => undefined),
    close,
  };
};
