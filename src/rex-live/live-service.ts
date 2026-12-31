/**
 * What the main process does for the live Rex view: list the panes, open one,
 * pass on what is typed. One view at a time; it is known by the number the
 * page gave it, and everything typed names that number, so keys that were
 * meant for the view before never reach the new one.
 */
import type { RexPaneAddress } from '../terminals/rex';
import { connectControl, RexCallError, RexControl, socketPathOf, streamPane } from './rex-connection';
import { openPane, PaneInput, PaneMessage, PaneRef, PaneView } from './pane-view';
import { listPanes, nameOfPane, PaneInfo } from './panes';

/** The Claude session in a pane. */
export interface PaneSession {
  /** '' while it has not registered: only its program is known. */
  sessionId: string;
  title: string;
  /** Its process: with another one in front, what is typed would go elsewhere. */
  pid: number;
}

/** What is shown in the pane's place, beside what comes from the pane itself. */
export type LiveMessage = PaneMessage | { kind: 'is'; name: string; session: PaneSession | null; front: number };

export type ListedPane = RexPaneAddress & Pick<PaneInfo, 'name' | 'about'> & { session: string; claude?: PaneSession };

export type PanesAnswer = { ok: true; panes: ListedPane[] } | { ok: false; message: string };
export type OpenAnswer = { ok: true; name: string; claude: PaneSession | null; front: number; address: RexPaneAddress } | { ok: false; message: string };
export type InputAnswer = { ok: true } | { ok: false; message: string };

/** A pane, or the process of a running session that is in one. */
export type OpenTarget = { address: RexPaneAddress } | { pid: number };

export interface LiveServiceDeps {
  /** Rex's own address; rejects when no server runs. */
  endpoint: () => Promise<string>;
  paneOf: (pid: number) => Promise<RexPaneAddress | { message: string }>;
  /**
   * Reads which processes are Claude sessions, once. The answer finds the session that is the first of some processes
   * that is one, and runs.
   */
  readClaudes: () => (pids: number[]) => Promise<PaneSession | null>;
  send: (view: number, messages: LiveMessage[]) => void;
  /** After a change, when the pane is asked what it is now. */
  looksMs?: readonly number[];
  /** How long Rex may take for an answer. */
  timeoutMs?: number;
}

/** Several times: a session registers, or gets its name, seconds after its program began. */
const LOOKS_MS = [300, 1000, 3000, 10_000] as const;

const reason = (e: unknown): string => ((e as Error)?.message ?? String(e)).split('\n')[0];

const SESSION_ID = /^session:[0-9a-f-]{36}$/i;
const BLOCK_ID = /^block:[0-9a-f-]{36}$/i;

export const isAddress = (a: any): a is RexPaneAddress =>
  typeof a?.endpoint === 'string' && SESSION_ID.test(a.session) && BLOCK_ID.test(a.block);

const pathOf = (endpoint: string): string => {
  const path = socketPathOf(endpoint);
  if (!path) throw new Error('its server is not on this Mac');
  return path;
};

const pidsOf = (process: any): number[] =>
  [process?.foreground, ...(Array.isArray(process?.ancestors) ? process.ancestors : [])].flatMap((p) => (Number.isInteger(p?.pid) ? [p.pid] : []));

const AGENTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' };

/** The agent in front by its program alone, when it is one. */
const agentOf = (process: any): PaneSession | null => {
  const p = process?.foreground;
  for (const said of [p?.script, p?.argv0, p?.name]) {
    const title = typeof said === 'string' ? AGENTS[said.split('/').pop()] : undefined;
    if (title && Number.isInteger(p.pid)) return { sessionId: '', title, pid: p.pid };
  }
  return null;
};

const processOf = (control: RexControl, pane: PaneRef): Promise<any> =>
  control.call('com.superlogical.terminal.process', { session_id: pane.session, block_id: pane.block, args: {} });

interface Shown {
  id: number;
  view: PaneView | null;
  /** Counts the programs in front that matter. What is typed names the one it is meant for. */
  front: number;
  /** Asks Rex which program is in front, and takes note of it. */
  askFront: () => Promise<void>;
  looks: (ReturnType<typeof setTimeout> | undefined)[];
}

/**
 * **Typing belongs to the program in front.** The page shows its name; as soon as Rex says that another one is in front
 * (the session ended, or was stopped with ⌃Z), nothing meant for the first is passed on, also not what is on its way.
 * Rex's event about it comes 0.2 to 1 second late, its answer to a question at once (0.3 ms): so each key asks first.
 */
export const createLiveService = (deps: LiveServiceDeps) => {
  let current: Shown | null = null;

  const close = (id?: number) => {
    if (!current || (id !== undefined && current.id !== id)) return;
    current.looks.forEach((t) => clearTimeout(t));
    current.view?.close();
    current = null;
  };

  const panes = async (): Promise<PanesAnswer> => {
    let control: RexControl | null = null;
    try {
      const endpoint = await deps.endpoint();
      control = await connectControl(pathOf(endpoint));
      const found = await listPanes(control);
      // One reading for all panes: it is a file for each session.
      const claudeOf = deps.readClaudes();
      return {
        ok: true,
        panes: await Promise.all(
          found.map(async ({ session, block, name, about, pid }) => {
            const claude = pid ? await claudeOf([pid]).catch((): null => null) : null;
            return { endpoint, session, block, name, about, ...(claude ? { claude } : {}) };
          }),
        ),
      };
    } catch (e) {
      return { ok: false, message: reason(e) };
    } finally {
      control?.close();
    }
  };

  const open = async (id: number, target: OpenTarget): Promise<OpenAnswer> => {
    close();
    const mine: Shown = { id, view: null, front: 0, askFront: async () => undefined, looks: [] };
    current = mine;
    const gone = () => current !== mine;
    try {
      const address = 'pid' in target ? await deps.paneOf(target.pid) : target.address;
      if ('message' in address) throw new Error(address.message);
      const path = pathOf(address.endpoint);

      let is: { name: string; claude: PaneSession | null } | null = null;
      let changedBefore = false;
      const nowIs = (now: { name: string; claude: PaneSession | null }) => {
        const [was, claude] = [is.claude, now.claude];
        if (now.name === is.name && claude?.pid === was?.pid && claude?.sessionId === was?.sessionId && claude?.title === was?.title) return;
        if (claude?.pid !== was?.pid) mine.front++;
        is = now;
        deps.send(id, [{ kind: 'is', name: now.name, session: claude, front: mine.front }]);
      };
      const lookAgain = () => {
        // Not known yet what it is: the answer on its way may be from before the change.
        if (!is) changedBefore = true;
        if (!is || gone()) return;
        (deps.looksMs ?? LOOKS_MS).forEach((ms, i) => {
          // Changes that keep coming do not put off the first look.
          if (i === 0 && mine.looks[0]) return;
          clearTimeout(mine.looks[i]);
          mine.looks[i] = setTimeout(async () => {
            mine.looks[i] = undefined;
            const now = await identify().catch((): null => null);
            if (now && !gone()) nowIs(now);
          }, ms);
        });
      };
      /** Rex names the program in front in the event itself: nothing is asked before typing stops. */
      const onFront = (process: any) => {
        if (!gone() && isOther(process)) nowIs({ name: is.name, claude: agentOf(process) });
        lookAgain();
      };
      /** The session that is shown is not in front any more, or one is that is not shown. */
      const isOther = (process: any): boolean => {
        const pids = pidsOf(process);
        if (!is || !pids.length) return false;
        return is.claude ? !pids.includes(is.claude.pid) : !!agentOf(process);
      };
      mine.askFront = async () => {
        const process = await processOf(mine.view.control, address);
        if (isOther(process)) onFront(process);
      };
      const identify = async () => {
        const control = mine.view?.control;
        if (!control) return null;
        const [name, process] = await Promise.all([nameOfPane(control, address), processOf(control, address)]);
        // The process the pane was opened for counts only while Rex names none: it can be stopped behind a shell.
        const inFront = pidsOf(process);
        const pids = inFront.length || !('pid' in target) ? inFront : [target.pid];
        return { name: name ?? is?.name ?? 'a pane without a tab', claude: (await deps.readClaudes()(pids)) ?? agentOf(process) };
      };

      const view = await openPane(
        address,
        {
          onMessages: (messages) => {
            if (!gone()) deps.send(id, messages);
          },
          onChanged: lookAgain,
          onFront,
        },
        {
          connect: async (onEvent, onClose) => {
            const control = await connectControl(path, { onEvent, onClose }, deps.timeoutMs);
            return { control, stream: (handlers) => streamPane(control, path, address, handlers) };
          },
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          after: (ms, f) => {
            const t = setTimeout(f, ms);
            return () => clearTimeout(t);
          },
        },
      );
      if (gone()) {
        view.close();
        return { ok: false, message: 'closed' };
      }
      mine.view = view;
      const found = await identify();
      if (!found || gone()) return { ok: false, message: 'closed' };
      is = found;
      if (changedBefore) lookAgain();
      return { ok: true, name: found.name, claude: found.claude, front: mine.front, address };
    } catch (e) {
      if (!gone()) close();
      return { ok: false, message: reason(e) };
    }
  };

  const typeNow = async (id: number, front: number, input: PaneInput): Promise<InputAnswer> => {
    const refused = (): InputAnswer | null => {
      if (current?.id !== id || !current.view) return { ok: false, message: 'this terminal is not shown any more' };
      return current.front === front ? null : { ok: false, message: 'another program is in this pane now' };
    };
    /** Rex hangs: a view that goes on would invite to type it once more. */
    const end = (message: string): InputAnswer => {
      if (current?.id === id) {
        deps.send(id, [{ kind: 'ended', message }]);
        close(id);
      }
      return { ok: false, message };
    };
    const no = refused();
    if (no) return no;
    try {
      await current.askFront();
    } catch {
      return refused() ?? end('Rex does not answer. Nothing was sent.');
    }
    const late = refused();
    if (late) return late;
    try {
      await current.view.type(input);
      return { ok: true };
    } catch (e) {
      if (e instanceof RexCallError) return { ok: false, message: `Rex did not take it: ${reason(e)}` };
      return end('Rex did not answer. What you typed last may still arrive: look before you type it again.');
    }
  };

  /** One after the other, or the question before each key would let them overtake each other. */
  let typing: Promise<unknown> = Promise.resolve();
  const type = (id: number, front: number, input: PaneInput): Promise<InputAnswer> => {
    // Never rejects: the next key waits for this one, in the next view too.
    const mine = typing.then(() => typeNow(id, front, input)).catch((e): InputAnswer => ({ ok: false, message: reason(e) }));
    typing = mine;
    return mine;
  };

  const redraw = (id: number) => {
    if (current?.id === id) current.view?.redraw();
  };

  return { panes, open, type, redraw, close };
};
