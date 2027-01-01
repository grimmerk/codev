/**
 * The app's side of the work inside a session (cli/session-work.ts has the
 * rules): reads the transcript, what a running task did last, and whether
 * what was handed over is still there.
 *
 * It is asked every few seconds while a conversation is on screen, so it
 * goes on where it stopped (transcript-mark.ts) and a file that did not
 * change is not read at all. The first look goes back one day, a slice at a
 * time, and lets other work of the main process go between two.
 * No Electron imports.
 */
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { FileKind, howToOpen, isLocalPage, isResult, Named } from './cli/handed-over';
import { addWorkEvent, emptyLog, forgetBefore, handedOver, mayHoldWork, WorkEvent, workEvents, WorkItem, workItems, WorkLog } from './cli/session-work';
import { completeEnd, MAX_PARSE_BYTES, scanBackwardFrom, toolSummary } from './cli/transcript-pages';
import { mayHavePieces, piecesOfRecord } from './cli/transcript-record';
import { runningRegistrations } from './session-turn-service';
import { goOnFrom, isUnchanged, markOf, ReadMark, tailAfter } from './transcript-mark';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A day is rarely more; what is further back is then said to be missing. */
const MAX_FIRST_BYTES = 96 * 1024 * 1024;
const SLICE_BYTES = 2 * 1024 * 1024;
const MAX_STEP_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 4096;

/** What a running task did last. */
export interface WorkStep {
  text: string;
  /** The part that may leave the Mac: a call by its name or its description, never what was said, searched for or printed. */
  brief: string;
  /** Its last sign of life, epoch ms. */
  at: number;
}

export interface ShownWork extends WorkItem {
  /** Only while it runs, and only when asked for. */
  last?: WorkStep;
}

export interface HandedItem extends Named {
  at: number;
  /** A click opens it; `show`: its folder, with it selected. */
  click: 'open' | 'show';
}

export interface SessionWork {
  work: ShownWork[];
  handed: HandedItem[];
  /** The day was longer than what was read. */
  partial: boolean;
  /** More was named than is listed. */
  more: boolean;
}

const oneLine = (text: string, max = 160): string => {
  const points = Array.from(text.replace(/\s+/g, ' ').trim());
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : points.join('');
};

const parsed = (line: string): any => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const TIME = Buffer.from('"timestamp":"');

/** The record's own time, 0 when it has none. Looked at cheaply first: most lines are long and recent. */
const isBefore = (line: Buffer, since: number): boolean => {
  const at = line.indexOf(TIME as unknown as Uint8Array);
  if (at < 0) return false;
  const first = Date.parse(line.toString('latin1', at + TIME.length, at + TIME.length + 24));
  if (!(first < since)) return false;
  // Something in the record can be older than the record.
  const own = Date.parse(parsed(line.toString('utf-8'))?.timestamp);
  return own < since;
};

interface Place {
  /** Everything before this byte was read. */
  at: number;
  /** The text before it, for the mark. */
  tail: Buffer;
}

const pause = (): Promise<void> => new Promise((next) => setImmediate(next));

/** Hands the complete lines from a place on to `each`, a slice at a time, and lets other work go between two. */
const readOn = async (fd: number, from: Place, size: number, each: (line: Buffer) => void): Promise<Place> => {
  let { at, tail } = from;
  let length = SLICE_BYTES;
  while (at < size) {
    const slice = Buffer.alloc(Math.min(length, size - at));
    const read = fs.readSync(fd, slice as unknown as Uint8Array, 0, slice.length, at);
    const end = slice.subarray(0, read).lastIndexOf(10) + 1;
    if (!end) {
      // A line longer than the slice, or one that is still being written.
      if (read < length) break;
      length *= 2;
      continue;
    }
    for (let i = 0; i < end; ) {
      const nl = slice.indexOf(10, i);
      if (nl - i <= MAX_PARSE_BYTES) each(slice.subarray(i, nl));
      i = nl + 1;
    }
    at += end;
    tail = tailAfter(tail, slice.subarray(0, end));
    length = SLICE_BYTES;
    if (at < size) await pause();
  }
  return { at, tail };
};

/**
 * What is known from a file that is written on: `first` reads one that is new
 * here, or another one than before, `add` takes each line that came later.
 * Callers that ask at the same time share one look. Undefined: not there.
 */
const createFollower = <T>(first: (fd: number, size: number) => Promise<{ value: T; place: Place }>, add: (value: T, line: Buffer) => void, keep: number) => {
  const known = new Map<string, { mark: ReadMark; value: T }>();
  const looks = new Map<string, Promise<T>>();
  const look = async (file: string): Promise<T> => {
    const had = known.get(file);
    if (had && isUnchanged(had.mark, await fs.promises.stat(file))) return had.value;
    const handle = await fs.promises.open(file, 'r');
    try {
      const facts = await handle.stat();
      const from = await goOnFrom(handle, facts, had?.mark);
      const goesOn = had !== undefined && from.at > 0;
      const now = goesOn
        ? { value: had.value, place: await readOn(handle.fd, from, facts.size, (line) => add(had.value, line)) }
        : await first(handle.fd, facts.size);
      known.delete(file);
      known.set(file, { mark: markOf(facts, now.place.at, now.place.tail), value: now.value });
      if (known.size > keep) known.delete(known.keys().next().value as string);
      return now.value;
    } finally {
      await handle.close();
    }
  };
  return (file: string): Promise<T> => {
    const now = looks.get(file) ?? look(file).finally(() => looks.delete(file));
    looks.set(file, now);
    return now;
  };
};

interface Day {
  log: WorkLog;
  partial: boolean;
}

const addLine = ({ log }: Day, line: Buffer): void => {
  if (mayHoldWork(line)) for (const e of workEvents(parsed(line.toString('utf-8')))) addWorkEvent(log, e);
};

/** The last day of a transcript, backwards from its end: what is older can be hundreds of megabytes. */
const readDay = async (fd: number, size: number, since: number, maxBytes: number): Promise<{ value: Day; place: Place }> => {
  const end = completeEnd(fd, size);
  const before = Buffer.alloc(Math.min(64 * 1024, end));
  fs.readSync(fd, before as unknown as Uint8Array, 0, before.length, end - before.length);
  const found: WorkEvent[][] = [];
  const floor = Math.max(0, end - maxBytes);
  let at = end;
  let done = false;
  while (!done && at > floor) {
    const from = at;
    at = scanBackwardFrom(fd, from, (line, start, _length, clipped) => {
      if (!clipped) {
        if (isBefore(line, since)) return (done = true);
        const events = mayHoldWork(line) ? workEvents(parsed(line.toString('utf-8'))) : [];
        if (events.length) found.push(events);
      }
      return from - start >= SLICE_BYTES;
    });
    if (!done) await pause();
  }
  const log = emptyLog();
  for (const events of found.reverse()) for (const e of events) addWorkEvent(log, e);
  return { value: { log, partial: !done && at > 0 }, place: { at: end, tail: tailAfter(Buffer.alloc(0), before) } };
};

const GIT = Buffer.from('"gitOperation"');

/** The pull requests an agent made, from its own transcript. */
const addPull = (made: Set<string>, line: Buffer): void => {
  if (!line.includes(GIT)) return;
  const pr = parsed(line.toString('utf-8'))?.toolUseResult?.gitOperation?.pr;
  if (pr?.action === 'created' && typeof pr.url === 'string') made.add(pr.url);
};

/** The last thing an agent did, in its own transcript. Its records are marked as a side chain there. */
const readAgentStep = (file: string): WorkStep | null => {
  const fd = fs.openSync(file, 'r');
  try {
    const end = completeEnd(fd, fs.fstatSync(fd).size);
    let at = 0;
    let said = { text: '', brief: '' };
    scanBackwardFrom(fd, end, (line, start, _length, clipped) => {
      const raw = clipped ? '' : line.toString('utf-8');
      const r = mayHavePieces(raw) ? parsed(raw) : null;
      if (r) {
        at ||= Date.parse(r.timestamp) || 0;
        for (const p of piecesOfRecord({ ...r, isSidechain: false }).reverse()) {
          if (p.type === 'tool') said = stepOfCall(p.name, p.input);
          else if (p.type === 'said' && p.role === 'assistant') said = { text: oneLine(p.text), brief: '' };
          if (said.text) break;
        }
      }
      return !!said.text || end - start >= MAX_STEP_BYTES;
    });
    return at ? { ...said, at } : null;
  } finally {
    fs.closeSync(fd);
  }
};

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const stepOfCall = (name: string, input: any): Omit<WorkStep, 'at'> => {
  const described = name === 'Bash' && typeof input?.description === 'string' ? oneLine(input.description) : '';
  if (described) return { text: described, brief: described };
  const what = toolSummary(name, input);
  const short = oneLine(`${name} ${path.basename(what)}`);
  return FILE_TOOLS.has(name) ? { text: short, brief: short } : { text: oneLine(`${name} ${what}`), brief: name };
};

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0008\u000e-\u001f\u007f]/g;

/** The last line a command wrote. */
const readOutputStep = (file: string): WorkStep | null => {
  const fd = fs.openSync(file, 'r');
  try {
    const { size, mtimeMs } = fs.fstatSync(fd);
    const end = Buffer.alloc(Math.min(MAX_OUTPUT_BYTES, size));
    fs.readSync(fd, end as unknown as Uint8Array, 0, end.length, size - end.length);
    const lines = end.toString('utf-8').split(/[\r\n]+/).map((l) => l.replace(ANSI, '').trim());
    return { text: oneLine(lines.reverse().find((l) => l && l !== '\ufffd') ?? ''), brief: '', at: mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
};

/** Reads a file again only when it changed; null when it cannot be read. */
const readOnce = <T>(read: (file: string) => T, keep = 128) => {
  const known = new Map<string, { stamp: string; value: T }>();
  return (file: string): T | null => {
    try {
      // A link or a pipe under that name is not Claude Code's.
      const st = fs.lstatSync(file);
      if (!st.isFile()) return null;
      const stamp = `${st.ino}:${st.size}:${st.mtimeMs}`;
      const had = known.get(file);
      if (had?.stamp === stamp) return had.value;
      const value = read(file);
      known.delete(file);
      known.set(file, { stamp, value });
      if (known.size > keep) known.delete(known.keys().next().value as string);
      return value;
    } catch {
      return null;
    }
  };
};

/** Where an agent of this session writes its own transcript. An id is never a path. */
const agentFile = (transcript: string, id: string): string =>
  path.join(transcript.replace(/\.jsonl$/, ''), 'subagents', `agent-${id.replace(/\W/g, '')}.jsonl`);

/** Does a program answer at this address of the Mac itself? */
const answers = (url: string): Promise<boolean> =>
  new Promise((resolve) => {
    let port = 80;
    try {
      const u = new URL(url);
      port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    } catch {
      return resolve(false);
    }
    const socket = net.connect({ host: 'localhost', port });
    const end = (is: boolean) => {
      socket.destroy();
      resolve(is);
    };
    socket.setTimeout(500, () => end(false));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });

const isThere = (file: string): Promise<boolean> =>
  fs.promises.stat(file).then(
    () => true,
    () => false,
  );

/**
 * A Finder alias has any name and no execute bit, and opens what it points
 * to. New ones begin with these bytes, old ones are empty to a reader.
 */
const isAlias = async (file: string): Promise<boolean> => {
  const handle = await fs.promises.open(file, 'r');
  try {
    const head = Buffer.alloc(12);
    const { bytesRead } = await handle.read(head as unknown as Uint8Array, 0, head.length, 0);
    return bytesRead === 0 || head.toString('latin1') === 'book\0\0\0\0mark';
  } finally {
    await handle.close();
  }
};

/**
 * `closely`: right before it is opened, also by what is in the file. Not for
 * the list: reading in some folders makes macOS ask the person for leave.
 */
const kindOf = async (file: string, closely: boolean): Promise<{ real: string; kind: FileKind } | null> => {
  try {
    const real = await fs.promises.realpath(file);
    const st = await fs.promises.stat(real);
    const isDirectory = st.isDirectory();
    const [isBundle, isRepository] = isDirectory ? await Promise.all([isThere(path.join(real, 'Contents')), isThere(path.join(real, '.git'))]) : [false, false];
    const kind = {
      isDirectory,
      isFile: st.isFile(),
      isExecutable: (st.mode & 0o111) !== 0,
      isBundle,
      // What cannot be read is not opened.
      isAlias: closely && st.isFile() && (await isAlias(real).catch(() => true)),
      repositorySince: isRepository ? st.birthtimeMs : null,
    };
    return { real, kind };
  } catch {
    return null;
  }
};

/** `answers`, asked at most once in a while for each address: a server need not notice that somebody looks. */
const createDoorbell = (everyMs: number) => {
  const known = new Map<string, { at: number; is: Promise<boolean> }>();
  return (url: string): Promise<boolean> => {
    const had = known.get(url);
    if (had && Date.now() - had.at < everyMs) return had.is;
    if (known.size > 100) known.clear();
    const is = answers(url);
    known.set(url, { at: Date.now(), is });
    return is;
  };
};

interface Look {
  /** What the list calls it. */
  target: string;
  /** The file itself, behind any link. */
  real: string;
  click: 'open' | 'show';
}

/** What is there, and what a click on it does; null when it is not, or is no result. */
const lookAt = async (n: Named, home: string, since: number, isUp: (url: string) => Promise<boolean>, closely = false): Promise<Look | null> => {
  if (n.kind !== 'path') return !isLocalPage(n.target) || (await isUp(n.target)) ? { target: n.target, real: n.target, click: 'open' } : null;
  const target = path.normalize(n.target.startsWith('~/') ? path.join(home, n.target.slice(2)) : n.target).replace(/(.)\/+$/, '$1');
  const found = await kindOf(target, closely);
  if (!found || !isResult(target, found.kind, home, since)) return null;
  return { target, real: found.real, click: howToOpen([target, found.real], found.kind) };
};

export interface SessionWorkDeps {
  /** When the oldest process that runs this session now began; null when none does. */
  aliveSince: (sessionId: string) => Promise<number | null>;
  home: string;
  now: () => number;
  maxFirstBytes: number;
  /** How often a page of this Mac is asked for. */
  ringEveryMs: number;
}

const realDeps: SessionWorkDeps = {
  aliveSince: async (id) => {
    const began = (await runningRegistrations(id)).map((r) => r.startedAt);
    return began.length ? Math.min(...began) : null;
  },
  home: os.homedir(),
  now: Date.now,
  maxFirstBytes: MAX_FIRST_BYTES,
  ringEveryMs: 20_000,
};

/** Hundreds of names in one day are no list a person reads. */
const MAX_HANDED = 40;
/** A reply can also name what is no file here, the addresses of a service for one. */
const MAX_LOOKS = 400;

export const createSessionWorkReader = (given: Partial<SessionWorkDeps> = {}) => {
  const deps = { ...realDeps, ...given };
  const dayAgo = () => deps.now() - DAY_MS;
  const readLog = createFollower((fd, size) => readDay(fd, size, dayAgo(), deps.maxFirstBytes), addLine, 8);
  const readPulls = createFollower(
    async (fd, size) => {
      const value = new Set<string>();
      return { value, place: await readOn(fd, { at: 0, tail: Buffer.alloc(0) }, size, (line) => addPull(value, line)) };
    },
    addPull,
    512,
  );
  const agentStep = readOnce(readAgentStep);
  const outputStep = readOnce(readOutputStep);
  const isUp = createDoorbell(deps.ringEveryMs);

  /** A pull request can be an agent's work: looked for only when a reply names one that the session did not make itself. */
  const addAgentsPulls = async (file: string, log: WorkLog): Promise<void> => {
    const isStrange = () => [...log.named.values()].some((n) => n.kind === 'pull' && !log.made.has(n.target));
    for (const t of [...log.tasks.values()]) {
      if (t.kind !== 'agent' || !isStrange()) continue;
      const made = await readPulls(agentFile(file, t.id)).catch(() => []);
      for (const url of made) log.made.add(url);
    }
  };

  /** One more than the list shows, when there are more. */
  const handedOf = async (file: string, log: WorkLog, since: number): Promise<HandedItem[]> => {
    await addAgentsPulls(file, log);
    const named = handedOver(log).slice(0, MAX_LOOKS);
    const out = new Map<string, HandedItem>();
    for (let i = 0; i < named.length && out.size <= MAX_HANDED; i += MAX_HANDED) {
      const some = named.slice(i, i + MAX_HANDED);
      const looks = await Promise.all(some.map((n) => lookAt(n, deps.home, since, isUp)));
      some.forEach((n, k) => {
        const look = looks[k];
        // `~/a.png` and the same path in full are one file; the newer words stay.
        if (look && !out.has(look.target)) out.set(look.target, { ...n, target: look.target, click: look.click });
      });
    }
    return [...out.values()].slice(0, MAX_HANDED + 1);
  };

  return {
    /** The work and the results of the last day. `steps`: also what each running task did last. */
    read: async (sessionId: string, file: string, steps: boolean): Promise<SessionWork> => {
      const since = dayAgo();
      const { log, partial } = await readLog(file);
      forgetBefore(log, since);
      const handed = handedOf(file, log, since);
      const work = workItems(log, sessionId, await deps.aliveSince(sessionId))
        .filter((t) => t.state !== 'unknown' || (t.startedAt ?? 0) >= since)
        .map(({ runs: _runs, owner: _owner, seen: _seen, output, ...item }): ShownWork => {
          const isAgent = item.kind === 'agent';
          const own = agentFile(file, item.id);
          const what = item.what || (isAgent ? oneLine(String(parsed(readSmall(own.replace(/\.jsonl$/, '.meta.json')))?.description ?? '')) : '');
          const open = item.state === 'running' || item.state === 'waiting';
          if (!open || !(steps || item.state === 'waiting')) return { ...item, what };
          const last = isAgent
            ? agentStep(own)
            : output && path.basename(output) === `${item.id}.output` && outputStep(output);
          // What it waited for has come, and it went on: no notice says so.
          const state = item.state === 'waiting' && last && item.endedAt && last.at > item.endedAt + 2000 ? 'running' : item.state;
          return { ...item, what, state, endedAt: null, ...(last && steps ? { last } : {}) };
        });
      const all = await handed;
      return { work, handed: all.slice(0, MAX_HANDED), partial, more: all.length > MAX_HANDED };
    },

    /**
     * Opens one thing that this session handed over, or shows its folder.
     * Only what the list holds: a caller cannot name another file.
     */
    open: async (
      file: string,
      target: string,
      does: { open: (file: string) => Promise<string>; show: (file: string) => void; browse: (url: string) => Promise<void> },
    ): Promise<'opened' | 'shown' | 'gone'> => {
      const since = dayAgo();
      const { log } = await readLog(file);
      const item = (await handedOf(file, log, since)).find((h) => h.target === target);
      // Once more and closely, right before: it can be another file by now.
      const look = item && (await lookAt(item, deps.home, since, isUp, true));
      if (!item || !look) return 'gone';
      if (item.kind !== 'path') {
        await does.browse(look.real);
        return 'opened';
      }
      // `open` answers with what went wrong, '' when nothing did: no program for it, for one.
      if (look.click === 'open' && !(await does.open(look.real))) return 'opened';
      does.show(look.target);
      return 'shown';
    },
  };
};

const readSmall = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return '';
  }
};

export const sessionWork = createSessionWorkReader();
