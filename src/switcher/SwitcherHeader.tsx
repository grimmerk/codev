/**
 * The window header: the app name, the shortcut hint, the tab buttons and
 * Settings.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { SettingsSection } from '../commands';
import PopupDefaultExample from '../popup';
import { asUserPrompt } from '../session-preview';
import type { SessionPreviewSettings } from '../session-preview';
import {
  ACCENT,
  FONT,
  HINT_TEXT_COLOR,
  LINE,
  RADIUS,
  STATE,
  SURFACE,
  TEXT,
} from '../ui-tokens';
import { THEME } from './styles';
import type { SwitcherMode } from './types';

/** What SwitcherHeader reads from one render of SwitcherApp. */
export interface SwitcherHeaderProps {
  currentAppMode: string;
  mode: SwitcherMode;
  quickSwitcherShortcut: string;
  setSettingsOpenToTab: Dispatch<SetStateAction<SettingsSection | null>>;
  resetWindowBounds: () => Promise<void>;
  showProjectsTab: boolean;
  modeRef: MutableRefObject<SwitcherMode>;
  setMode: Dispatch<SetStateAction<SwitcherMode>>;
  fetchClaudeSessions: () => Promise<void>;
  workingFolderPath: string;
  settingsOpenToTab: SettingsSection | null;
  forceFocusOnInput: () => void;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setSessionPreview: Dispatch<SetStateAction<SessionPreviewSettings>>;
}

/** Always on screen; it is also the drag area in normal mode. */
export const SwitcherHeader = (props: SwitcherHeaderProps) => {
  const {
    currentAppMode,
    mode,
    quickSwitcherShortcut,
    setSettingsOpenToTab,
    resetWindowBounds,
    showProjectsTab,
    modeRef,
    setMode,
    fetchClaudeSessions,
    workingFolderPath,
    settingsOpenToTab,
    forceFocusOnInput,
    setSettingsOpen,
    setSessionPreview,
  } = props;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '6px 15px',
        borderBottom: `1px solid ${LINE.subtle}`,
        backgroundColor: SURFACE.panel,
        // @ts-ignore — Electron-specific CSS property for frameless window dragging
        WebkitAppRegion: currentAppMode === 'normal' ? 'drag' : undefined,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          color: THEME.text.primary,
          fontWeight: 'bold',
          fontSize: FONT.display,
        }}
      >
        <span
          style={{
            color: THEME.primary,
            marginRight: '8px',
            fontSize: FONT.display,
          }}
        >
          {mode === 'sessions' ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" style={{ verticalAlign: 'middle' }}>
              {/* Anthropic-style starburst — organic, varied ray lengths */}
              {[
                { angle: 0, len: 10 }, { angle: 30, len: 5.5 }, { angle: 55, len: 7 },
                { angle: 90, len: 9.5 }, { angle: 125, len: 6 }, { angle: 155, len: 8 },
                { angle: 180, len: 10 }, { angle: 210, len: 5 }, { angle: 240, len: 7.5 },
                { angle: 270, len: 9 }, { angle: 305, len: 6.5 }, { angle: 335, len: 7 },
              ].map(({ angle, len }) => {
                const rad = (angle * Math.PI) / 180;
                return (
                  <line
                    key={angle}
                    x1="12" y1="12"
                    x2={12 + Math.cos(rad) * len}
                    y2={12 + Math.sin(rad) * len}
                    stroke={STATE.pin.star}
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                );
              })}
            </svg>
          ) : mode === 'terminal' ? '💻' : '📂'}
        </span>
        <span
          data-tip={currentAppMode ? (currentAppMode === 'normal' ? 'CodeV · normal mode (a window)' : 'CodeV · menu bar mode') : undefined}
        >
          CodeV
        </span>
      </div>
      {/* @ts-ignore */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', WebkitAppRegion: 'no-drag' }}>
        {quickSwitcherShortcut && (
          <span
            onClick={() => setSettingsOpenToTab('shortcuts')}
            data-tip="Click to customize shortcuts"
            style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR, cursor: 'pointer' }}
            onMouseEnter={(e) => { e.currentTarget.style.color = TEXT.body; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = HINT_TEXT_COLOR; }}
          >
            {quickSwitcherShortcut}
          </span>
        )}
        {currentAppMode === 'normal' && (
          <span
            role="button"
            tabIndex={0}
            aria-label="Reset the window to its default size and position"
            data-tip="Normal mode · reset the window to its default size and position"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void resetWindowBounds()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                void resetWindowBounds();
              }
            }}
            style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR, cursor: 'pointer' }}
            onMouseEnter={(e) => { e.currentTarget.style.color = TEXT.body; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = HINT_TEXT_COLOR; }}
          >
            ⤢
          </span>
        )}
        <div
          role="tablist"
          aria-label="CodeV tabs"
          style={{
            display: 'flex',
            gap: '2px',
            padding: '2px',
            backgroundColor: SURFACE.list,
            border: `1px solid ${LINE.subtle}`,
            borderRadius: RADIUS.panel,
            overflow: 'hidden',
          }}
        >
          {(showProjectsTab || mode === 'projects') && (
          <button
            role="tab"
            aria-selected={mode === 'projects'}
            onClick={() => { modeRef.current = 'projects'; setMode('projects'); }}
            style={{
              padding: '4px 12px',
              fontSize: FONT.md,
              fontWeight: mode === 'projects' ? 600 : 'normal',
              border: 'none',
              borderRadius: RADIUS.control,
              cursor: 'pointer',
              backgroundColor: mode === 'projects' ? ACCENT.base : 'transparent',
              color: mode === 'projects' ? TEXT.onAccent : TEXT.secondary,
              transition: 'background-color 0.15s',
              lineHeight: '16px',
              WebkitAppearance: 'none',
            }}
          >
            Projects
          </button>
          )}
          <button
            role="tab"
            aria-selected={mode === 'sessions'}
            onClick={() => { modeRef.current = 'sessions'; setMode('sessions'); fetchClaudeSessions(); }}
            style={{
              padding: '4px 12px',
              fontSize: FONT.md,
              fontWeight: mode === 'sessions' ? 600 : 'normal',
              border: 'none',
              borderRadius: RADIUS.control,
              cursor: 'pointer',
              backgroundColor: mode === 'sessions' ? ACCENT.base : 'transparent',
              color: mode === 'sessions' ? TEXT.onAccent : TEXT.secondary,
              transition: 'background-color 0.15s',
              lineHeight: '16px',
              WebkitAppearance: 'none',
            }}
          >
            Sessions
          </button>
          <button
            role="tab"
            aria-selected={mode === 'terminal'}
            onClick={() => { modeRef.current = 'terminal'; setMode('terminal'); }}
            style={{
              padding: '4px 12px',
              fontSize: FONT.md,
              fontWeight: mode === 'terminal' ? 600 : 'normal',
              border: 'none',
              borderRadius: RADIUS.control,
              cursor: 'pointer',
              backgroundColor: mode === 'terminal' ? ACCENT.base : 'transparent',
              color: mode === 'terminal' ? TEXT.onAccent : TEXT.secondary,
              transition: 'background-color 0.15s',
              lineHeight: '16px',
              WebkitAppearance: 'none',
            }}
          >
            Term
          </button>
        </div>
        <PopupDefaultExample
          workingFolderPath={workingFolderPath}
          switcherMode={mode}
          openToTab={settingsOpenToTab}
          onOpenToTabConsumed={() => setSettingsOpenToTab(null)}
          onClosed={forceFocusOnInput}
          onOpenChange={setSettingsOpen}
          saveCallback={(key: string, value: string | boolean) => {
            if (key === 'sessionPreviewUserPrompt') {
              const userPrompt = asUserPrompt(value);
              if (userPrompt) setSessionPreview((p) => ({ ...p, userPrompt }));
            } else if (key === 'sessionPreviewAssistantReply') {
              setSessionPreview((p) => ({ ...p, assistantReply: value === true }));
            }
          }}
        />
      </div>
    </div>
  );
};
