/**
 * What the main process does for the live Rex view: list the panes, open one,
 * pass on what is typed. One view at a time; it is known by the number the
 * page gave it, and everything typed names that number, so keys that were
 * meant for the view before never reach the new one.
 */
import type { RexPaneAddress } from '../terminals/rex';
import { connectControl, RexControl, socketPathOf, streamPane } from './rex-connection';
import { openPane, PaneInput, PaneMessage, PaneRef, PaneView } from './pane-view';
import { listPanes, nameOfPane, PaneInfo } from './panes';

/** The Claude session in a pane. */
export interface PaneSession {
  sessionId: string;
  title: string;
}

/** What is shown in the pane's place, beside what comes from the pane itself. */
export type LiveMessage = PaneMessage | { kind: 'is'; name: string; session: PaneSession | null };

export type ListedPane = RexPaneAddress & Pick<PaneInfo, 'name' | 'about'> & { session: string; claude?: PaneSession };

export type PanesAnswer = { ok: true; panes: ListedPane[] } | { ok: false; message: string };
export type OpenAnswer = { ok: true; name: string; claude: PaneSession | null; address: RexPaneAddress } | { ok: false; message: string };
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
  /** How long to wait for more changes before the pane is asked what it is now. */
  settleMs?: number;
}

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

const processOf = (control: RexControl, pane: PaneRef): Promise<any> =>
  control.call('com.superlogical.terminal.process', { session_id: pane.session, block_id: pane.block, args: {} });

export const createLiveService = (deps: LiveServiceDeps) => {
  let current: { id: number; view: PaneView | null } | null = null;

  const close = (id?: number) => {
    if (!current || (id !== undefined && current.id !== id)) return;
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
    const mine: { id: number; view: PaneView | null } = { id, view: null };
    current = mine;
    const gone = () => current !== mine;
    try {
      const address = 'pid' in target ? await deps.paneOf(target.pid) : target.address;
      if ('message' in address) throw new Error(address.message);
      const path = pathOf(address.endpoint);

      let is: { name: string; claude: PaneSession | null } | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let changedBefore = false;
      const lookAgain = () => {
        // Not known yet what it is: the answer on its way may be from before the change.
        if (!is) changedBefore = true;
        if (!is || timer || gone()) return;
        timer = setTimeout(async () => {
          timer = null;
          const now = await identify().catch((): null => null);
          if (!now || gone() || (now.name === is.name && now.claude?.sessionId === is.claude?.sessionId && now.claude?.title === is.claude?.title)) return;
          is = now;
          deps.send(id, [{ kind: 'is', name: now.name, session: now.claude }]);
        }, deps.settleMs ?? 300);
      };
      const identify = async () => {
        const control = mine.view?.control;
        if (!control) return null;
        const [name, process] = await Promise.all([nameOfPane(control, address), processOf(control, address)]);
        // The program in front, else the session it was opened for: a tool of it can be in front for a while.
        const pids = [...pidsOf(process), ...('pid' in target ? [target.pid] : [])];
        return { name: name ?? is?.name ?? 'a pane without a tab', claude: await deps.readClaudes()(pids) };
      };

      const view = await openPane(
        address,
        {
          onMessages: (messages) => {
            if (!gone()) deps.send(id, messages);
          },
          onChanged: lookAgain,
        },
        {
          connect: async (onEvent, onClose) => {
            const control = await connectControl(path, { onEvent, onClose });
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
      return { ok: true, name: found.name, claude: found.claude, address };
    } catch (e) {
      if (!gone()) close();
      return { ok: false, message: reason(e) };
    }
  };

  const type = async (id: number, input: PaneInput): Promise<InputAnswer> => {
    if (current?.id !== id || !current.view) return { ok: false, message: 'this terminal is not shown any more' };
    try {
      await current.view.type(input);
      return { ok: true };
    } catch (e) {
      return { ok: false, message: reason(e) };
    }
  };

  const redraw = (id: number) => {
    if (current?.id === id) current.view?.redraw();
  };

  return { panes, open, type, redraw, close };
};
