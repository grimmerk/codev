import { describe, expect, it } from 'vitest';

import { dataHello, paintFromTail, parseControl, parseDataWelcome, SnapshotSkipper, StreamPiece, StreamSplitter } from './rex-wire';

const bytes = (s: string) => Buffer.from(s, 'utf-8');
/** A record of a snapshot, as server 1.0.1 writes them: tag, length, a checksum. */
const record = (tag: number, body: string) => {
  const head = Buffer.alloc(10);
  head.writeUInt16LE(tag, 0);
  head.writeUInt32LE(Buffer.byteLength(body), 2);
  return Buffer.concat([head, bytes(body)] as unknown as Uint8Array[]);
};
const cat = (...parts: Buffer[]) => Buffer.concat(parts as unknown as Uint8Array[]);
const snapshot = cat(Buffer.from('GHOSTSNP\x01\x00', 'latin1'), record(1, 'x'.repeat(300)), record(2, ''), record(6, 'end'));

/** Every way to cut `b` in two, and byte by byte. */
const cuts = (b: Buffer): Buffer[][] => [
  ...Array.from({ length: b.length + 1 }, (_, i) => [b.subarray(0, i), b.subarray(i)]),
  Array.from(b, (_, i) => b.subarray(i, i + 1)),
];

describe('the snapshot in front of the stream', () => {
  it('is skipped to its last byte, however it is cut', () => {
    const all = cat(snapshot, bytes('live'));
    for (const parts of cuts(all)) {
      const skipper = new SnapshotSkipper();
      let after: Buffer | null = null;
      for (const p of parts) {
        if (after) after = cat(after, p);
        else after = skipper.feed(p).rest ?? null;
      }
      expect(after?.toString()).toBe('live');
    }
  });
  it('in a form that is not known is an error, not a guess', () => {
    expect(new SnapshotSkipper().feed(Buffer.from('GHOSTSNP\x02\x00more', 'latin1')).error).toMatch(/does not know/);
  });
});

/** Neighbouring output joined, since a cut may split it. */
const joined = (pieces: StreamPiece[]) =>
  pieces.reduce<(string | object)[]>((out, p) => {
    if (p.kind !== 'output') return [...out, { cols: p.cols, rows: p.rows }];
    const last = out[out.length - 1];
    return typeof last === 'string' ? [...out.slice(0, -1), last + p.bytes.toString('latin1')] : [...out, p.bytes.toString('latin1')];
  }, []);

describe("Rex's notes in the stream", () => {
  const note = (nonce: string, json: string) => `\x1b_rex1;${nonce};${json}\x1b\\`;
  it('a new size comes at its place between the output, however it is cut', () => {
    const all = bytes(`before\x1b[1m${note('7', '{"type":"resize","cols":150,"rows":40}')}after`);
    for (const parts of cuts(all)) {
      const s = new StreamSplitter('7');
      expect(joined(parts.flatMap((p) => s.feed(p)))).toEqual(['before\x1b[1m', { cols: 150, rows: 40 }, 'after']);
    }
  });
  it('the same words printed by a program are output', () => {
    const fake = note('8', '{"type":"resize","cols":2,"rows":2}');
    expect(joined(new StreamSplitter('7').feed(bytes(fake)))).toEqual([fake]);
  });
  it('a program that prints the beginning of a note holds nothing back', () => {
    const s = new StreamSplitter('7');
    // These few could still become a note; the next byte decides.
    expect(joined(s.feed(bytes('\x1b_rex1;')))).toEqual([]);
    expect(joined(s.feed(bytes('Do you want to go on?')))).toEqual(['\x1b_rex1;Do you want to go on?']);
    expect(joined(s.feed(bytes('\x1b_rex1;8;{"type":"resize"')))).toEqual(['\x1b_rex1;8;{"type":"resize"']);
  });
  it('other notes are taken out; other sequences of that kind are left in', () => {
    const image = '\x1b_Gf=100;AAAA\x1b\\';
    expect(joined(new StreamSplitter('7').feed(bytes(`a${note('7', '{"type":"theme"}')}${image}b`)))).toEqual([`a${image}b`]);
  });
  it('a size that makes no sense is no size', () => {
    expect(joined(new StreamSplitter('7').feed(bytes(note('7', '{"type":"resize","cols":0,"rows":40}'))))).toEqual([]);
  });
});

describe('the handshakes', () => {
  it('a ticket is 16 bytes behind a 1', () => {
    expect(dataHello('AAECAwQFBgcICQoLDA0ODw')).toEqual(Buffer.from([1, ...Array(16).keys()]));
    expect(dataHello('AAEC')).toBeNull();
    expect(dataHello(undefined)).toBeNull();
  });
  it('the welcome gives the mark of the notes; a refusal and anything else a sentence', () => {
    const welcome = Buffer.alloc(32);
    welcome[0] = 0x81;
    welcome.writeBigUInt64LE(12818008337225062971n, 24);
    expect(parseDataWelcome(welcome)).toEqual({ nonce: '12818008337225062971' });
    expect(parseDataWelcome(Buffer.from([0x82, 7]))).toEqual({ refused: expect.stringContaining('reason 7') });
    expect(parseDataWelcome(welcome.subarray(0, 31))).toEqual({ refused: expect.stringContaining('does not know') });
  });
  it('an event of a terminal is unwrapped, twice', () => {
    const inner = { type: 'block_event', payload: { block_id: 'block:1', creator_name: 'x', name: 'title_changed', payload: { title: 'hi' } } };
    expect(parseControl(JSON.stringify({ type: 'event', seq: 1, payload: { type: 'session_event', payload: { session_id: 'session:1', event: inner } } }))).toEqual({
      kind: 'event',
      session: 'session:1',
      block: 'block:1',
      type: 'title_changed',
      payload: { title: 'hi' },
    });
    expect(parseControl('nonsense')).toEqual({ kind: 'other' });
  });
});

describe('a long history', () => {
  it('is painted from whole lines, with the modes of its beginning', () => {
    expect(paintFromTail('\x1b[?1h\x1b[?2004hfirst line', 'f a line\r\nnext\r\nlast')).toBe('\x1b[?1h\x1b[?2004hnext\r\nlast');
  });
});
