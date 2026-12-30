/**
 * Settings → General: how the app starts and shows itself, the folder, the
 * terminal and the IDE.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { LAUNCH_TERMINALS, launchTerminalLabel } from '../launch-terminals';
import { openFolderSelector } from '../switcher/electron-actions';
import { SHOW_PROJECTS_TAB_EVENT, SHOW_PROJECTS_TAB_KEY } from '../tab-order';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, TEXT } from '../ui-tokens';
import { FeatureUseSetting } from './FeatureUseSetting';
import { labelStyle, rowStyle, selectStyle, THEME } from './styles';
import type { useGeneralSettings } from './use-general-settings';

type Props = ReturnType<typeof useGeneralSettings> & {
  workingFolderPath: string | undefined;
};

export const GeneralTab = ({
  workingFolderPath,
  launchAtLogin,
  sessionTerminalApp,
  setSessionTerminalApp,
  sessionTerminalMode,
  setSessionTerminalMode,
  defaultSwitcherMode,
  setDefaultSwitcherMode,
  showProjectsTab,
  setShowProjectsTabSetting,
  idePreference,
  setIdePreference,
  leftClickBehavior,
  setLeftClickBehavior,
  isMASBuild,
  appModeState,
  setAppModeState,
  ideDataAccessGranted,
  setIdeDataAccessGranted,
  handleLaunchAtLoginChange,
}: Props) => {
  return (
    <div style={{ padding: '4px 0' }}>
      <div style={rowStyle}>
        <span style={labelStyle}>Launch at Login</span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={launchAtLogin}
            onChange={(e) => handleLaunchAtLoginChange(e.target.checked)}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: launchAtLogin ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: launchAtLogin ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      <div style={rowStyle}>
        <span style={labelStyle}>App Mode</span>
        <select
          value={appModeState}
          onChange={(e) => {
            const mode = e.target.value;
            setAppModeState(mode);
            window.electronAPI.setAppMode(mode);
          }}
          style={selectStyle}
        >
          <option value="normal">Normal App</option>
          <option value="menubar">Menu Bar</option>
        </select>
      </div>
      <div style={rowStyle}>
        <span style={labelStyle}>Left-Click <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(tray)</span></span>
        <select
          value={leftClickBehavior}
          onChange={(e) => {
            const behavior = e.target.value;
            setLeftClickBehavior(behavior);
            window.electronAPI.setLeftClickBehavior(behavior);
          }}
          style={selectStyle}
        >
          <option value="switcher_window">Quick Switcher</option>
          <option value="ai_assistant">AI Insight Chat</option>
          <option value="pure_chat">AI Smart Chat</option>
        </select>
      </div>
      <div style={rowStyle}>
        <span style={labelStyle}>Default Tab</span>
        <select
          value={defaultSwitcherMode}
          onChange={(e) => {
            const mode = e.target.value;
            setDefaultSwitcherMode(mode);
            window.electronAPI.setDefaultSwitcherMode(mode);
          }}
          style={selectStyle}
        >
          <option value="projects">Projects</option>
          <option value="sessions">Sessions</option>
          <option value="terminal">Terminal</option>
        </select>
      </div>
      <div style={rowStyle}>
        <span style={labelStyle} title="Hidden: no Projects button in the header, and Tab / ⌃Tab pass it by. ⌘1 and the palette's Go to Projects still open it.">
          Projects Tab
        </span>
        <select
          value={showProjectsTab ? 'shown' : 'hidden'}
          onChange={(e) => {
            const show = e.target.value === 'shown';
            setShowProjectsTabSetting(show);
            try {
              localStorage.setItem(SHOW_PROJECTS_TAB_KEY, show ? '1' : '0');
            } catch {
              // Best effort, like the switcher's own chips.
            }
            window.dispatchEvent(new CustomEvent(SHOW_PROJECTS_TAB_EVENT, { detail: show }));
          }}
          style={selectStyle}
        >
          <option value="shown">Shown</option>
          <option value="hidden">Hidden</option>
        </select>
      </div>
      <div style={{ ...rowStyle, gap: '8px' }}>
        <span style={labelStyle}>Working Dir <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(projects/term)</span></span>
          <div style={{ color: TEXT.secondary, fontSize: FONT.md, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'right' }}>
            {workingFolderPath || 'None'}
          </div>
          <button
            onClick={() => openFolderSelector()}
            style={{ backgroundColor: 'transparent', border: `1px solid ${LINE.strong}`, borderRadius: RADIUS.control, padding: '2px 6px', cursor: 'pointer', fontSize: FONT.md, color: THEME.text.primary, flexShrink: 0 }}
            title="Change Folder"
          >
            📁
          </button>
      </div>
      <div style={rowStyle}>
        <span style={labelStyle}>Launch Terminal <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(projects/sessions)</span></span>
        <select
          value={sessionTerminalApp}
          onChange={(e) => {
            const app = e.target.value;
            setSessionTerminalApp(app);
            window.electronAPI.setSessionTerminalApp(app);
          }}
          style={selectStyle}
        >
          {/* The Term tab holds one session: not a choice for every launch. */}
          {LAUNCH_TERMINALS.filter((t) => t.id !== 'codev').map((t) => (
            <option key={t.id} value={t.id}>{launchTerminalLabel(t.id, idePreference)}</option>
          ))}
        </select>
      </div>
      {(sessionTerminalApp === 'iterm2' || sessionTerminalApp === 'terminal' || sessionTerminalApp === 'ghostty') && (
        <div style={rowStyle}>
          <span style={{ ...labelStyle, paddingLeft: '12px', fontSize: FONT.heading, color: TEXT.secondary }}>{'\u21B3'} Open In</span>
          <select
            value={sessionTerminalMode}
            onChange={(e) => {
              const mode = e.target.value;
              setSessionTerminalMode(mode);
              window.electronAPI.setSessionTerminalMode(mode);
            }}
            style={selectStyle}
          >
            <option value="tab">New Tab</option>
            <option value="window">New Window</option>
          </select>
        </div>
      )}
      {sessionTerminalApp === 'rex' && (
        <div data-rex-note style={{ padding: '0 16px 6px 28px', fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
          Opens a new tab in the session Rex shows. To go to the right tab, CodeV needs Remote Control turned on in Rex: Settings → General.
        </div>
      )}
      <div style={{ ...rowStyle, gap: '6px' }}>
        <span style={labelStyle}>IDE <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(projects)</span></span>
        <select
          value={idePreference}
          onChange={(e) => {
            const ide = e.target.value;
            setIdePreference(ide);
            window.electronAPI.notifyIDEPreferenceChanged(ide);
            if (isMASBuild) {
              window.electronAPI.checkIDEDataAccess(ide).then((granted: boolean) => {
                setIdeDataAccessGranted(granted);
              });
            }
          }}
          style={selectStyle}
        >
          <option value="VSCode">VS Code</option>
          <option value="Cursor">Cursor</option>
        </select>
        {isMASBuild && (
          <button
            onClick={() => window.electronAPI.openIDEDataSelector(idePreference)}
            style={{
              backgroundColor: ideDataAccessGranted ? STATE.live.line : THEME.primary,
              color: 'white',
              border: 'none',
              borderRadius: RADIUS.chip,
              padding: '3px 6px',
              fontSize: FONT.xs,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {ideDataAccessGranted ? '✓' : 'Grant'}
          </button>
        )}
      </div>
      <FeatureUseSetting />
    </div>
  );
};
