/**
 * The command palette’s state: open, closed, recently used, and what it shows
 * that lives in main.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5d). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import {
  COMMAND_IDS,
  CommandState,
  MRU_KEY,
  parseMru,
  pushMru,
} from '../commands';
import type { SwitcherMode } from './types';

/** What useCommandPalette reads from one render of SwitcherApp. */
export interface UseCommandPaletteContext {
  modeRef: MutableRefObject<SwitcherMode>;
  setSessionSearchText: (val: string) => void;
  setInputValue: Dispatch<SetStateAction<string>>;
  forceFocusOnInput: () => void;
}

/** `paletteActionsRef` holds this render’s open and close, for the listeners registered once. */
export const useCommandPalette = (ctx: UseCommandPaletteContext) => {
  const {
    modeRef,
    setSessionSearchText,
    setInputValue,
    forceFocusOnInput,
  } = ctx;

  // Command mode of the search box (commands.ts, command-palette-ui.tsx).
  // `key` remounts the palette, so a second ⌘K / > starts it afresh. The
  // search text is never touched on the way in, so leaving restores it.
  const [palette, setPalette] = useState<{ query: string; key: number } | null>(null);
  const paletteOpenRef = useRef(false);
  const [commandMru, setCommandMru] = useState<string[]>(() => {
    try {
      return parseMru(localStorage.getItem(MRU_KEY), COMMAND_IDS);
    } catch {
      return [];
    }
  });
  // What the palette shows that lives in main: read each time it opens.
  const [paletteInfo, setPaletteInfo] = useState<{
    remoteAccess: CommandState['remoteAccess'];
    archive: CommandState['archive'];
    defaultTerminal: string;
    ide: string;
  }>({ remoteAccess: 'unknown', archive: 'unknown', defaultTerminal: 'iterm2', ide: '' });

  const openPalette = (query: string) => {
    if (modeRef.current === 'terminal') return;
    paletteOpenRef.current = true;
    setPalette({ query, key: Date.now() });
    // State that lives in main, read fresh each time (cheap: no I/O beyond
    // the settings file and the controllers' own memory).
    Promise.all([
      window.electronAPI.getRemoteAccessState().catch((): null => null),
      window.electronAPI.getTranscriptArchiveStatus().catch((): null => null),
      window.electronAPI.getSessionTerminalApp().catch((): null => null),
      window.electronAPI.getIDEPreference().catch((): null => null),
    ]).then(([remote, archive, terminal, ide]) => {
      setPaletteInfo({
        remoteAccess: remote ? (remote.enabled ? 'on' : 'off') : 'unknown',
        archive: archive ? (archive.running ? 'running' : archive.enabled ? 'on' : 'off') : 'unknown',
        defaultTerminal: typeof terminal === 'string' && terminal ? terminal : 'iterm2',
        ide: ide ?? '',
      });
    });
  };
  const closePalette = (search?: string) => {
    paletteOpenRef.current = false;
    setPalette(null);
    if (search !== undefined) {
      if (modeRef.current === 'sessions') setSessionSearchText(search);
      else setInputValue(search);
    }
    setTimeout(forceFocusOnInput, 0);
  };
  const recordCommandUse = (id: string) => {
    setCommandMru((prev) => {
      const next = pushMru(prev, id);
      try {
        localStorage.setItem(MRU_KEY, JSON.stringify(next));
      } catch {
        // Best effort, same as the other UI toggles.
      }
      return next;
    });
  };
  // For the listeners registered once at mount (stale-closure trap).
  const paletteActionsRef = useRef({ open: openPalette, close: () => closePalette() });
  paletteActionsRef.current = { open: openPalette, close: () => closePalette() };
  return {
    palette,
    paletteOpenRef,
    commandMru,
    paletteInfo,
    openPalette,
    closePalette,
    recordCommandUse,
    paletteActionsRef,
  };
};
