/**
 * Settings: the version, the update action and Quit.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { closeAppClick } from '../switcher/electron-actions';
import {
  ACCENT,
  buttonStyle,
  FONT,
  HINT_TEXT_COLOR,
  LINE,
  STATE,
  SURFACE,
} from '../ui-tokens';
import { UPDATE_ACTION_STYLE } from './styles';
import type { useAppUpdate } from './use-app-update';

type Props = ReturnType<typeof useAppUpdate>;

export const SettingsTopBar = ({
  appVersion,
  updateStatus,
  updateReleaseName,
  triggerUpdateCheck,
}: Props) => {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 16px', borderBottom: `1px solid ${LINE.subtle}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <a
          href="https://github.com/grimmerk/codev/releases"
          target="_blank"
          rel="noreferrer"
          style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR, textDecorationColor: SURFACE.hover }}
          title="View release notes"
        >v{appVersion}</a>
        {updateStatus === 'idle' && (
          <button
            type="button"
            onClick={triggerUpdateCheck}
            style={{ ...UPDATE_ACTION_STYLE, color: ACCENT.text }}
          >
            Check for update
          </button>
        )}
        {updateStatus === 'checking' && (
          <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>Checking...</span>
        )}
        {updateStatus === 'downloading' && (
          <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>Downloading...</span>
        )}
        {updateStatus === 'ready' && (
          <button
            type="button"
            onClick={() => window.electronAPI.installUpdate()}
            style={{ ...UPDATE_ACTION_STYLE, color: STATE.live.text, fontWeight: 600 }}
          >
            {updateReleaseName ? `${updateReleaseName} ready — ` : ''}Install & Restart
          </button>
        )}
        {updateStatus === 'up-to-date' && (
          <button
            type="button"
            onClick={triggerUpdateCheck}
            title="Up to date. Click to check again"
            style={{ ...UPDATE_ACTION_STYLE, color: HINT_TEXT_COLOR }}
          >
            Latest ↻
          </button>
        )}
        {updateStatus === 'error' && (
          <button
            type="button"
            onClick={triggerUpdateCheck}
            style={{ ...UPDATE_ACTION_STYLE, color: STATE.danger.text }}
          >
            Retry
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => closeAppClick()}
        title="Quit CodeV"
        style={{ ...buttonStyle('quiet'), color: STATE.danger.text, padding: '1px 6px' }}
      >
        Quit CodeV
      </button>
    </div>
  );
};
