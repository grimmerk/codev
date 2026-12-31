/**
 * What the Term tab shows: CodeV's own shell, or a pane of Rex. The shell
 * unless a pane was chosen, and always the shell again when something is
 * run in it, or when the setting is off.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { MenuItem } from '../session-identity-ui';
import type { OpenTarget } from './live-service';
import { readRexLive, REX_LIVE_EVENT } from './setting';

export interface RexSource {
  target: OpenTarget;
  /** What it was called where it was chosen, until Rex says it. */
  label: string;
}

/** Another terminal's session cannot be shown: its app gives nobody its screen (docs/rex-terminal-design.md § 8). */
export const notInRex = (terminal: string | undefined): string =>
  `Only a session in Rex can be shown here${terminal !== 'unknown' ? `, this one runs in ${NAMES[terminal] ?? terminal}` : ''}`;

const NAMES: Record<string, string> = {
  iterm2: 'iTerm2',
  terminal: 'Terminal.app',
  ghostty: 'Ghostty',
  cmux: 'cmux',
  vscode: 'VS Code',
  codev: 'CodeV’s own shell',
};

/** Why a session cannot be shown live, or null when it can, or when its terminal is not known yet (Rex is asked then). */
export const whyNotLive = (running: boolean, terminal: string | undefined): string | null =>
  !running ? 'It does not run now' : !terminal || terminal === 'rex' ? null : notInRex(terminal);

export const useRexLive = (opts: { toTermTab: () => void; notify: (message: string) => void }) => {
  const [on, setOn] = useState(readRexLive);
  const [source, setSource] = useState<RexSource | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const onSetting = (e: Event) => {
      const now = (e as CustomEvent<boolean>).detail === true;
      setOn(now);
      if (!now) setSource(null);
    };
    window.addEventListener(REX_LIVE_EVENT, onSetting);
    // Something was started in CodeV's own shell, or its session was asked for.
    window.electronAPI.onSwitchToTerminal((_event, own: unknown) => {
      if (own === true) setSource(null);
    });
    return () => window.removeEventListener(REX_LIVE_EVENT, onSetting);
  }, []);

  const show = useCallback((next: RexSource) => {
    setSource(next);
    optsRef.current.toTermTab();
  }, []);
  const showShell = useCallback(() => setSource(null), []);

  /** The selected row's live terminal: ⇧⌘O, the palette and the right-click menu. */
  const showSession = useCallback(
    (row: { pid?: number; title: string; terminal?: string } | null) => {
      const why = !row ? 'Select a session first (↑↓ or hover)' : whyNotLive(!!row.pid, row.terminal);
      if (why) optsRef.current.notify(why);
      else show({ target: { pid: row.pid }, label: row.title });
    },
    [show],
  );

  /** For the right-click menu: nothing while the setting is off or the session does not run. */
  const menuItems = (row: { pid?: number; title: string; terminal?: string } | null): MenuItem[] => {
    if (!on || !row?.pid) return [];
    const why = whyNotLive(true, row.terminal);
    return [
      {
        kind: 'action',
        label: 'Show terminal here',
        ...(why ? { hint: 'only sessions in Rex', disabled: true } : { hint: '⇧⌘O' }),
        run: () => showSession(row),
      },
    ];
  };

  return { on, source, show, showShell, showSession, menuItems, setSource };
};
export type RexLive = ReturnType<typeof useRexLive>;
