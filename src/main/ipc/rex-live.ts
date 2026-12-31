/**
 * The live Rex view of the Term tab (src/rex-live): the page asks, the
 * service in the main process holds the connections. Nothing here runs, and
 * no socket is opened, until the page asks for a pane or their list.
 */
import { ipcMain } from 'electron';
import type { WebContents } from 'electron';

import { getScannableAccounts } from '../../accounts';
import { readAllRegistrations } from '../../cli/session-self';
import { createLiveService, isAddress, LiveMessage, OpenTarget, PaneSession } from '../../rex-live/live-service';
import type { PaneInput } from '../../rex-live/pane-view';
import { rexTerminal } from '../../terminals/rex';

export interface RexLiveIpcDeps {
  page: () => WebContents | undefined;
  titleOf: (sessionId: string, cwd: string, accountLabel?: string) => Promise<string>;
}

const runs = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const KEY = /^[a-z0-9_]{1,30}$/;
const MODS = /^(?:(?:ctrl|alt|shift)(?:\+(?:ctrl|alt|shift))*)?$/;
const MAX_TEXT = 200_000;

/** What the page may type: text without control characters, a paste, or a named key. */
export const inputFrom = (v: any): PaneInput | null => {
  if (v?.kind === 'key') {
    const codepoint = Number.isInteger(v.codepoint) && v.codepoint > 31 ? { codepoint: v.codepoint as number } : {};
    return typeof v.key === 'string' && KEY.test(v.key) && typeof v.mods === 'string' && MODS.test(v.mods)
      ? { kind: 'key', key: v.key, mods: v.mods, ...codepoint }
      : null;
  }
  if ((v?.kind !== 'text' && v?.kind !== 'paste') || typeof v.text !== 'string' || !v.text || v.text.length > MAX_TEXT) return null;
  // eslint-disable-next-line no-control-regex
  if (v.kind === 'text' && /[\x00-\x1f\x7f]/.test(v.text)) return null;
  return { kind: v.kind, text: v.text };
};

const targetFrom = (v: any): OpenTarget | null => {
  if (Number.isInteger(v?.pid) && v.pid > 1) return { pid: v.pid };
  return isAddress(v?.address) ? { address: { endpoint: v.address.endpoint, session: v.address.session, block: v.address.block } } : null;
};

export const registerRexLiveIpc = (deps: RexLiveIpcDeps): void => {
  const readClaudes = () => {
    const registrations = readAllRegistrations(getScannableAccounts());
    return async (pids: number[]): Promise<PaneSession | null> => {
      for (const pid of pids) {
        const r = registrations.find((x) => x.pid === pid);
        if (!r || !runs(pid)) continue;
        const title = (!r.nameDerived && r.name) || (await deps.titleOf(r.sessionId, r.cwd, r.accountLabel).catch(() => ''));
        return { sessionId: r.sessionId, title: title || r.sessionId.slice(0, 8), pid };
      }
      return null;
    };
  };
  const service = createLiveService({
    endpoint: rexTerminal.endpoint,
    paneOf: rexTerminal.paneOf,
    readClaudes,
    send: (view, messages: LiveMessage[]) => {
      const page = deps.page();
      if (page && !page.isDestroyed()) page.send('rex-live', view, messages);
      else service.close();
    },
  });
  const pages = new WeakSet<WebContents>();
  ipcMain.handle('rex-live-panes', () => service.panes());
  ipcMain.handle('rex-live-open', (event, view: unknown, what: unknown) => {
    const target = targetFrom(what);
    if (!Number.isInteger(view) || !target) return { ok: false, message: 'no such terminal' };
    // A page that is loaded anew has no view any more.
    if (!pages.has(event.sender)) {
      pages.add(event.sender);
      event.sender.on('did-start-loading', () => service.close());
    }
    return service.open(view as number, target);
  });
  ipcMain.handle('rex-live-type', (_event, view: unknown, front: unknown, what: unknown) => {
    const input = inputFrom(what);
    if (!input) return { ok: false, message: 'that cannot be typed here' };
    return service.type(view as number, front as number, input);
  });
  ipcMain.on('rex-live-redraw', (_event, view: number) => service.redraw(view));
  ipcMain.on('rex-live-close', (_event, view: number) => service.close(view));
};
