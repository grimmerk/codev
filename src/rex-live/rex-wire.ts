/**
 * What goes over the wire between CodeV and a Rex server when CodeV shows a
 * pane live. Pure: no sockets, no timers (those are in rex-connection.ts).
 *
 * Two WebSockets on the server's Unix socket:
 *
 * - `/api/control` (`rex.control.v1`): JSON. A hello, then requests with an id
 *   and their responses, and events in between. The methods are documented by
 *   the server itself (`rex api describe <method>`).
 * - `/api/data` (`rex.data.terminal.v1`): binary. It opens with a one-time
 *   ticket from the control method `data.connect`, sends a snapshot of the
 *   terminal, then what the program writes, as it is written. Its form is
 *   NOT documented by Superlogical; it is described by several open-source
 *   clients (docs/rex-terminal-design.md § 3) and was measured with server
 *   1.0.1. So everything here refuses what it does not know instead of
 *   guessing, and the view then says that this Rex cannot be shown.
 */

export const CONTROL_PATH = '/api/control';
export const CONTROL_PROTOCOL = 'rex.control.v1';
export const DATA_PATH = '/api/data';
export const DATA_PROTOCOL = 'rex.data.terminal.v1';

/** The API revisions this was written against (server 1.0.1 offers 0 to 31). */
export const API_REVISION = 31;
/** Below it, block ownership and `client.action` are missing or differ. */
export const API_MIN_REVISION = 19;

export const helloMessage = (name: string): string =>
  JSON.stringify({
    type: 'hello',
    api_revision: API_REVISION,
    api_min_revision: API_MIN_REVISION,
    // `other`: only a Rex app is sent prompts and actions to perform.
    client: { kind: 'other', platform: 'macos', name, label: name },
  });

export type ControlMessage =
  | { kind: 'welcome'; clientId: string }
  | { kind: 'response'; id: string; payload: any; error?: { code: string; message: string } }
  /** Something happened in `session`: `type` and `payload` are the innermost event's. */
  | { kind: 'event'; session: string; block: string; type: string; payload: any }
  | { kind: 'other' };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** One text message of the control connection. */
export const parseControl = (text: string): ControlMessage => {
  let m: any;
  try {
    m = JSON.parse(text);
  } catch {
    return { kind: 'other' };
  }
  if (!m || typeof m !== 'object') return { kind: 'other' };
  if (m.type === 'welcome') return { kind: 'welcome', clientId: str(m.client?.id) };
  if (m.type === 'event') {
    // A session's event comes wrapped, a terminal's twice (reference/events in Rex's docs).
    let e = m.payload;
    let session = '';
    let block = '';
    if (e?.type === 'session_event') {
      session = str(e.payload?.session_id);
      e = e.payload?.event;
    }
    if (e?.type === 'block_event') {
      block = str(e.payload?.block_id);
      return { kind: 'event', session, block, type: str(e.payload?.name), payload: e.payload?.payload ?? {} };
    }
    return { kind: 'event', session, block: str(e?.payload?.block_id), type: str(e?.type), payload: e?.payload ?? {} };
  }
  if (typeof m.id === 'string') {
    const error = m.error ? { code: str(m.error.code), message: str(m.error.message) || 'refused' } : undefined;
    return { kind: 'response', id: m.id, payload: m.payload, ...(error ? { error } : {}) };
  }
  return { kind: 'other' };
};

/** The first message on a data connection: the ticket, 16 bytes behind a 1. Null when it is no such ticket. */
export const dataHello = (ticket: unknown): Buffer | null => {
  if (typeof ticket !== 'string') return null;
  const bytes = Buffer.from(ticket, 'base64url');
  return bytes.length === 16 ? Buffer.from([1, ...bytes]) : null;
};

/**
 * The server's answer to it. `nonce` marks what the server itself puts into
 * the stream, so that a program printing the same words is not taken for it.
 */
export const parseDataWelcome = (b: Buffer): { nonce: string } | { refused: string } => {
  if (b[0] === 0x82) return { refused: `Rex refused the connection to this terminal (reason ${b[1] ?? 0})` };
  if (b[0] !== 0x81 || b.length !== 32) return { refused: 'this version of Rex sends its terminals in a form CodeV does not know' };
  return { nonce: b.readBigUInt64LE(24).toString() };
};

const SNAPSHOT_HEAD = Buffer.from('GHOSTSNP\x01\x00', 'latin1');
const RECORD_HEAD = 10;
const FINISH = 6;

/**
 * The snapshot at the start of a data connection is in Ghostty's own binary
 * form, which xterm.js cannot read; CodeV asks for the screen as escape
 * sequences instead (`format`) and only has to know where the snapshot ends.
 * It is a run of records: tag (2 bytes), length (4), 4 more, then the content;
 * the last has the tag 6. Feed it every message until `rest` is there.
 */
export class SnapshotSkipper {
  /** Bytes of the current record still to come, its head included once known. */
  private head: Buffer = Buffer.alloc(0);
  private skip = 0;
  private started = false;
  private finishing = false;

  /** `rest`: what follows the snapshot in this message. `error`: not a snapshot CodeV knows. */
  feed(chunk: Buffer): { rest?: Buffer; error?: string } {
    let at = 0;
    for (;;) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, chunk.length - at);
        this.skip -= n;
        at += n;
        if (this.skip > 0) return {};
      }
      if (this.finishing) return { rest: chunk.subarray(at) };
      const want = this.started ? RECORD_HEAD : SNAPSHOT_HEAD.length;
      const take = Math.min(want - this.head.length, chunk.length - at);
      this.head = Buffer.concat([this.head, chunk.subarray(at, at + take)] as unknown as Uint8Array[]);
      at += take;
      if (this.head.length < want) return {};
      if (!this.started) {
        if (!this.head.equals(SNAPSHOT_HEAD as unknown as Uint8Array)) {
          return { error: 'this version of Rex sends its terminals in a form CodeV does not know' };
        }
        this.started = true;
      } else {
        this.finishing = this.head.readUInt16LE(0) === FINISH;
        this.skip = this.head.readUInt32LE(2);
      }
      this.head = Buffer.alloc(0);
    }
  }
}

export type StreamPiece =
  | { kind: 'output'; bytes: Buffer }
  /** The terminal has a new size from here on. */
  | { kind: 'size'; cols: number; rows: number };

const ESC = 0x1b;
/** A note of the server longer than this is none. */
const MAX_NOTE = 1024 * 1024;

/**
 * Takes Rex's own notes out of a terminal's output: `ESC _ rex1;<nonce>;<json> ESC \`,
 * at the exact place where they apply. A note can be cut anywhere by a message
 * boundary, so an unfinished one is held back until the rest comes. Only what carries the nonce of this connection is
 * held back: a program that prints the beginning of a note would otherwise stop the picture, and it would look live.
 */
export class StreamSplitter {
  private held: Buffer = Buffer.alloc(0);

  private readonly mark: string;

  constructor(nonce: string) {
    this.mark = `\x1b_rex1;${nonce};`;
  }

  feed(chunk: Buffer): StreamPiece[] {
    const out: StreamPiece[] = [];
    let b = this.held.length ? Buffer.concat([this.held, chunk] as unknown as Uint8Array[]) : chunk;
    this.held = Buffer.alloc(0);
    const text = (bytes: Buffer) => {
      if (bytes.length) out.push({ kind: 'output', bytes });
    };
    let from = 0;
    for (;;) {
      const at = b.indexOf(ESC, from);
      if (at < 0) break;
      const head = b.toString('latin1', at, at + this.mark.length);
      if (head !== this.mark) {
        if (at + head.length === b.length && this.mark.startsWith(head)) {
          // Could still become one.
          text(b.subarray(0, at));
          this.held = Buffer.from(b.subarray(at) as unknown as Uint8Array);
          return out;
        }
        from = at + 1;
        continue;
      }
      const end = b.indexOf('\x1b\\', at + this.mark.length, 'latin1');
      if (end < 0) {
        if (b.length - at > MAX_NOTE) {
          from = at + 1;
          continue;
        }
        text(b.subarray(0, at));
        this.held = Buffer.from(b.subarray(at) as unknown as Uint8Array);
        return out;
      }
      const note = this.read(b.toString('utf-8', at + this.mark.length, end));
      text(b.subarray(0, at));
      if (note) out.push(note);
      b = b.subarray(end + 2);
      from = 0;
    }
    text(b);
    return out;
  }

  /** Null for a note that says nothing CodeV needs. */
  private read(json: string): StreamPiece | null {
    try {
      const note = JSON.parse(json);
      return note?.type === 'resize' && isSize(note.cols) && isSize(note.rows)
        ? { kind: 'size', cols: note.cols, rows: note.rows }
        : null;
    } catch {
      return null;
    }
  }
}

const isSize = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 2000;

/** The size a `size` answer or a `size_changed` event names, or null. */
export const sizeOf = (v: any): { cols: number; rows: number } | null =>
  isSize(v?.columns) && isSize(v?.rows) ? { cols: v.columns, rows: v.rows } : null;

/** Modes and the like in front of the text, as `format` writes them; not colours (`m`), which are the first line's. */
// eslint-disable-next-line no-control-regex
const LEADING_SEQUENCES = /^(?:\x1b[[(][?>=<]?[\d;:]*[ -/]*[@-ln-~])*/;

/**
 * A long history is read from its end: `tail` starts in the middle of a line.
 * What is painted is the modes from the very beginning, then whole lines.
 */
export const paintFromTail = (beginning: string, tail: string): string => {
  const line = tail.indexOf('\r\n');
  return (LEADING_SEQUENCES.exec(beginning)?.[0] ?? '') + (line < 0 ? tail : tail.slice(line + 2));
};
