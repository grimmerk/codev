/**
 * The terminals of a Rex server, as CodeV lists them: which pane, and what to
 * call it. The names are Rex's own (session, tab), so that they are the ones
 * seen in Rex. Asking changes nothing there.
 */
import type { RexControl } from './rex-connection';
import type { PaneRef } from './pane-view';

export interface PaneInfo extends PaneRef {
  /** `api tests`, or `api tests › logs` in a session with several tabs. */
  name: string;
  /** What runs in it, for the second line: the program and its folder. */
  about: string;
  /** The program in front, to find the Claude session it is. */
  pid?: number;
}

const TERMINAL = 'com.superlogical.terminal';

/** Rex calls a tab nobody named after its id: `Window eb963ab7`. */
const UNNAMED_TAB = /^Window [0-9a-f]{8}$/;

const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The terminals in a `session.view` answer, in Rex's order. */
export const panesOfView = (view: any): (PaneRef & { name: string })[] => {
  const session = text(view?.session_id);
  const windows = list(view?.windows);
  return windows.flatMap((w, i) => {
    const blocks = list(w?.layers).flatMap((l) => list(l?.blocks)).filter((b) => b?.creator_name === TERMINAL && text(b.block_id));
    const label = text(w?.label);
    const tab = windows.length > 1 ? (label && !UNNAMED_TAB.test(label) ? label : `tab ${i + 1}`) : '';
    return blocks.map((b, n) => ({
      session,
      block: b.block_id as string,
      name: [text(view?.label) || 'unnamed', tab, blocks.length > 1 ? `pane ${n + 1}` : ''].filter(Boolean).join(' › '),
    }));
  });
};

/** `claude · codev`, from a `process` answer. */
export const aboutOf = (process: any): string => {
  const p = process?.foreground ?? process?.child;
  const folder = text(p?.cwd).split('/').filter(Boolean).pop() ?? '';
  return [text(p?.name), folder].filter(Boolean).join(' · ');
};

/** Every terminal of the server. A session that goes away meanwhile is left out. */
export const listPanes = async (control: RexControl): Promise<PaneInfo[]> => {
  // Not `session.attach`: that would make CodeV one of each session's clients.
  const { sessions } = (await control.call('session.attach_all', { event_scope: 'session' })) ?? {};
  const perSession = await Promise.all(
    list(sessions).map(async (s): Promise<PaneInfo[]> => {
      const view = await control.call('session.view', { session_id: s?.session_id }).catch((): null => null);
      return Promise.all(
        panesOfView(view).map(async (pane) => {
          const process = await control
            .call(`${TERMINAL}.process`, { session_id: pane.session, block_id: pane.block, args: {} })
            .catch((): null => null);
          const pid = process?.foreground?.pid;
          return { ...pane, about: aboutOf(process), ...(Number.isInteger(pid) ? { pid } : {}) };
        }),
      );
    }),
  );
  return perSession.flat();
};

/** What `pane` is called now, or null when it is gone from its session. */
export const nameOfPane = async (control: RexControl, pane: PaneRef): Promise<string | null> => {
  const view = await control.call('session.view', { session_id: pane.session });
  return panesOfView(view).find((p) => p.block === pane.block)?.name ?? null;
};
