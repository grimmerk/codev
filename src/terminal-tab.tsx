import { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';

import { handleProgramStatusOsc, PROGRAM_STATUS_OSC } from './program-status';
import { ACCENT, LINE, STATE, SURFACE, TEXT } from './ui-tokens';

const SEARCH_DECORATIONS = {
  matchBackground: '#515C6A',
  matchBorder: '#515C6A',
  matchOverviewRuler: '#d186167e',
  activeMatchBackground: '#A8AC94',
  activeMatchBorder: '#A8AC94',
  activeMatchColorOverviewRuler: '#A8AC94',
};

const searchButtonStyle: React.CSSProperties = {
  width: '20px',
  height: '20px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'transparent',
  border: 'none',
  borderRadius: '2px',
  color: TEXT.body,
  fontSize: '12px',
  cursor: 'pointer',
  padding: 0,
  lineHeight: 1,
};

const TerminalTab = ({ visible, onLaunchExternal }: { visible: boolean; onLaunchExternal?: () => void }) => {
  const termRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const searchResultDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const spawnedRef = useRef(false);
  const initializedRef = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResult, setSearchResult] = useState<{ resultIndex: number; resultCount: number } | null>(null);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResult(null);
    searchAddonRef.current?.clearDecorations();
    xtermRef.current?.focus();
  }, []);

  const findNext = useCallback((query: string) => {
    if (!searchAddonRef.current) return;
    if (!query) {
      searchAddonRef.current.clearDecorations();
      setSearchResult(null);
      return;
    }
    searchAddonRef.current.findNext(query, {
      decorations: SEARCH_DECORATIONS,
    });
  }, []);

  const findPrevious = useCallback((query: string) => {
    if (!searchAddonRef.current || !query) return;
    searchAddonRef.current.findPrevious(query, {
      decorations: SEARCH_DECORATIONS,
    });
  }, []);

  // Initialize xterm once when first visible
  useEffect(() => {
    if (!visible || !termRef.current || initializedRef.current) return;
    initializedRef.current = true;

    const term = new Terminal({
      fontSize: 13,
      fontFamily: '"Meslo LG S for Powerline", "MesloLGS NF", "Hack Nerd Font", Menlo, Monaco, "Courier New", monospace',
      theme: {
        background: SURFACE.base,
        foreground: '#e9e9e9',
        cursor: '#C0C0C0',
        selectionBackground: 'rgba(0, 188, 212, 0.3)',
      },
      cursorBlink: false,
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.open(termRef.current);

    // OSC 7501 (Program Status): answer the probe, so Claude Code reports
    // its state here, and hand every report to main, which lays it over the
    // session's hook status. Registered before the pty is attached, so the
    // probe Claude Code sends at startup is never missed. Design:
    // src/program-status.ts.
    term.parser.registerOscHandler(PROGRAM_STATUS_OSC, (data) =>
      handleProgramStatusOsc(data, {
        reply: (s) => term.input(s, false),
        forward: (s) => window.electronAPI.terminalProgramStatus(s),
      }),
    );

    searchResultDisposableRef.current = searchAddon.onDidChangeResults((result) => {
      setSearchResult(result);
    });

    // Let tab-switching shortcuts pass through to parent
    term.attachCustomKeyEventHandler((e) => {
      if (e.metaKey && ['1', '2', '3', '[', ']'].includes(e.key)) return false;
      if (e.ctrlKey && e.key === 'Tab') return false;
      // Cmd+F → open search overlay (handled in React, not in PTY)
      if (e.type === 'keydown' && e.metaKey && e.key === 'f') {
        setSearchOpen(true);
        // Defer focus until React renders the input
        setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 0);
        return false;
      }
      // Cmd+←/→ → beginning/end of line
      if (e.type === 'keydown' && e.metaKey && e.key === 'ArrowLeft') { term.input('\x01'); return false; }
      if (e.type === 'keydown' && e.metaKey && e.key === 'ArrowRight') { term.input('\x05'); return false; }
      if (e.type === 'keydown' && e.metaKey && e.key === 'k') { term.clear(); return false; }
      // Shift+Enter → Ctrl+J (line feed) for Claude Code multi-line input
      if (e.shiftKey && e.key === 'Enter') { if (e.type === 'keydown') term.input('\x0a'); return false; }
      return true;
    });

    // Terminal input → main process
    term.onData((data) => {
      window.electronAPI.terminalInput(data);
    });

    // Main process → terminal output
    window.electronAPI.onTerminalData((_event: any, data: string) => {
      term.write(data);
    });

    // Terminal process exited
    window.electronAPI.onTerminalExit(() => {
      spawnedRef.current = false;
    });

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;
    searchAddonRef.current = searchAddon;

    // Handle container resize
    const resizeObserver = new ResizeObserver(() => {
      if (fitAddonRef.current && xtermRef.current) {
        fitAddonRef.current.fit();
        window.electronAPI.terminalResize(xtermRef.current.cols, xtermRef.current.rows);
      }
    });
    resizeObserver.observe(termRef.current);

    // Fit, focus, and connect to PTY
    setTimeout(async () => {
      fitAddon.fit();
      term.focus();
      window.electronAPI.terminalResize(term.cols, term.rows);

      const alreadySpawned = await window.electronAPI.terminalIsSpawned();
      spawnedRef.current = true;
      if (!alreadySpawned) {
        window.electronAPI.terminalSpawn({ cols: term.cols, rows: term.rows });
      } else {
        window.electronAPI.terminalAttach(term.cols, term.rows);
      }
    }, 50);
  }, [visible]);

  // Re-focus when switching back to terminal tab (no re-fit needed — visibility preserves layout)
  useEffect(() => {
    if (!visible || !initializedRef.current || !xtermRef.current) return;
    xtermRef.current.focus();
  }, [visible]);

  // Dispose search result listener on unmount
  useEffect(() => {
    return () => {
      searchResultDisposableRef.current?.dispose();
      searchResultDisposableRef.current = null;
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative', backgroundColor: SURFACE.base }}>
      <div
        ref={termRef}
        style={{
          width: '100%',
          height: '100%',
          overflow: 'hidden',
        }}
      />
      {searchOpen && (
        <div
          style={{
            position: 'absolute',
            top: '6px',
            right: '8px',
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            backgroundColor: SURFACE.panel,
            border: `1px solid ${LINE.default}`,
            borderRadius: '3px',
            padding: '4px 6px',
            zIndex: 20,
            fontSize: '12px',
            color: TEXT.body,
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.4)',
          }}
        >
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            placeholder="Find"
            aria-label="Find in terminal"
            onChange={(e) => {
              setSearchQuery(e.target.value);
              findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeSearch();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (e.shiftKey) findPrevious(searchQuery);
                else findNext(searchQuery);
              }
            }}
            style={{
              width: '180px',
              padding: '2px 6px',
              backgroundColor: SURFACE.hover,
              border: `1px solid ${LINE.strong}`,
              borderRadius: '2px',
              color: TEXT.body,
              fontSize: '12px',
              outline: 'none',
            }}
            onFocus={(e) => { e.currentTarget.style.borderColor = ACCENT.base; }}
            onBlur={(e) => { e.currentTarget.style.borderColor = LINE.strong; }}
          />
          <span
            aria-live="polite"
            style={{
              minWidth: '52px',
              textAlign: 'center',
              fontSize: '11px',
              color: searchQuery && searchResult && searchResult.resultCount === 0 ? STATE.danger.text : TEXT.hint,
            }}
          >
            {searchQuery
              ? searchResult && searchResult.resultCount > 0
                ? // resultIndex is -1 when matches exceed the highlight limit (default 1000).
                  // Show just the count in that case, otherwise show "current of total".
                  searchResult.resultIndex < 0
                  ? `${searchResult.resultCount}+ results`
                  : `${searchResult.resultIndex + 1} of ${searchResult.resultCount}`
                : 'No results'
              : ''}
          </span>
          <button
            onClick={() => findPrevious(searchQuery)}
            title="Previous match (Shift+Enter)"
            aria-label="Previous match"
            style={searchButtonStyle}
            onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = SURFACE.hover; }}
            onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; }}
          >
            ↑
          </button>
          <button
            onClick={() => findNext(searchQuery)}
            title="Next match (Enter)"
            aria-label="Next match"
            style={searchButtonStyle}
            onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = SURFACE.hover; }}
            onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; }}
          >
            ↓
          </button>
          <button
            onClick={closeSearch}
            title="Close (Escape)"
            aria-label="Close search"
            style={searchButtonStyle}
            onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = SURFACE.hover; }}
            onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; }}
          >
            ✕
          </button>
        </div>
      )}
      <button
        onClick={() => onLaunchExternal?.()}
        title="Open new Claude session in external terminal (uses current working directory)"
        style={{
          position: 'absolute',
          bottom: '6px',
          right: '8px',
          // Opaque: over a bright full-screen program, 85% let the label drop
          // to 3.1:1.
          backgroundColor: SURFACE.base,
          border: `1px solid ${LINE.default}`,
          borderRadius: '3px',
          padding: '2px 8px',
          fontSize: '11px',
          color: TEXT.hint,
          cursor: 'pointer',
          lineHeight: '18px',
          zIndex: 10,
          // Quiet by its hint grey (5.0:1), not by opacity: at 0.6 the label
          // was about 2.5:1 over the terminal.
          transition: 'border-color 0.2s, color 0.2s',
        }}
        onMouseEnter={(e) => { e.currentTarget.style.borderColor = ACCENT.base; e.currentTarget.style.color = TEXT.primary; }}
        onMouseLeave={(e) => { e.currentTarget.style.borderColor = LINE.default; e.currentTarget.style.color = TEXT.hint; }}
      >
        Claude in Terminal
      </button>
    </div>
  );
};

export default TerminalTab;
