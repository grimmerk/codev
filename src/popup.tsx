/** Enhanced popup menu for working folder selection and app settings */
import Button from '@atlaskit/button';
import Popup from '@atlaskit/popup';
import { useEffect, useRef, useState } from 'react';
import RemoteAccessSettings from './RemoteAccessSettings';
import { ACCENT, chipStyle, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from './ui-tokens';
import { THEME } from './settings/styles';
import { useAppUpdate } from './settings/use-app-update';
import { useShortcutSettings } from './settings/use-shortcut-settings';
import { SettingsTopBar } from './settings/SettingsTopBar';
import { ShortcutsTab } from './settings/ShortcutsTab';
import { useGeneralSettings } from './settings/use-general-settings';
import { useSessionSettings } from './settings/use-session-settings';
import { GeneralTab } from './settings/GeneralTab';
import { SessionsTab } from './settings/SessionsTab';
import { useAccounts } from './settings/use-accounts';
import { AccountsTab } from './settings/AccountsTab';

const PopupDefaultExample = ({
  workingFolderPath,
  saveCallback,
  openCallback,
  switcherMode,
  openToTab,
  onOpenToTabConsumed,
  onClosed,
  onOpenChange,
}: {
  workingFolderPath?: string;
  saveCallback?: (key: string, value: string | boolean) => void;
  openCallback?: any;
  switcherMode?: string;
  openToTab?: 'general' | 'sessions' | 'accounts' | 'shortcuts' | 'remote' | null;
  onOpenToTabConsumed?: () => void;
  onClosed?: () => void;
  /** Open or closed: the switcher counts an open Settings as a layer that owns the keys. */
  onOpenChange?: (open: boolean) => void;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen]);
  const [settingsTab, setSettingsTab] = useState<'general' | 'sessions' | 'accounts' | 'shortcuts' | 'remote'>('general');

  const appUpdate = useAppUpdate();
  const { updateStatus } = appUpdate;
  const shortcutSettings = useShortcutSettings();
  const { editingShortcut, setEditingShortcut, setShortcutError } =
    shortcutSettings;
  const generalSettings = useGeneralSettings({ isOpen });
  const sessionSettings = useSessionSettings({ settingsTab });

  const accountSettings = useAccounts({ isOpen, settingsTab });

  // Allow parent to open Settings on a specific tab
  useEffect(() => {
    if (openToTab) {
      setSettingsTab(openToTab);
      setIsOpen(true);
      onOpenToTabConsumed?.();
    }
  }, [openToTab]);

  // Hand focus back to the parent when the panel closes. While open, the
  // Popup's focus trap holds focus inside the panel; the Settings button that
  // closes it keeps focus afterwards, and the switcher's click-to-refocus
  // skips it (it is part of the panel), so typing went nowhere until the user
  // clicked elsewhere. The timeout runs after any focus the trap returns on
  // deactivate, which it also defers with a 0ms timeout.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;
    // Opened: the keyboard starts on the current tab's button, so Tab and
    // arrows move through Settings rather than from the panel itself.
    if (!wasOpen && isOpen) {
      const t = setTimeout(() => {
        document
          .querySelector<HTMLElement>(`[data-settings-panel] [data-settings-tab="${settingsTab}"]`)
          ?.focus({ preventScroll: true });
      }, 50);
      return () => clearTimeout(t);
    }
    if (!wasOpen || isOpen || !onClosed) return;
    const timer = setTimeout(onClosed, 0);
    return () => clearTimeout(timer);
  }, [isOpen]);

  const keyEventToAccelerator = (e: React.KeyboardEvent): string | null => {
    e.preventDefault();
    if (e.key === 'Escape') return null;

    const parts: string[] = [];
    if (e.metaKey) parts.push('Command');
    if (e.ctrlKey) parts.push('Control');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');

    if (parts.length === 0) return null;

    let key = e.key;
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(key)) return null;
    if (key.length === 1) key = key.toUpperCase();

    parts.push(key);
    return parts.join('+');
  };

  return (
    <Popup
      isOpen={isOpen}
      onClose={() => {}}
      placement="bottom-end"
      content={() => (
        <div
          data-settings-panel
          // Esc closes Settings first (focus goes back to the search box);
          // only the next Esc, from there, hides the window. A shortcut
          // being edited takes its own Esc (cancel) and keeps the panel.
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || editingShortcut) return;
            e.preventDefault();
            e.stopPropagation();
            setIsOpen(false);
          }}
          style={{
            width: 420,
            maxHeight: 560,
            overflowY: 'auto',
            overflowX: 'hidden',
            backgroundColor: SURFACE.panel,
            borderRadius: RADIUS.panel,
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)',
            border: `1px solid ${LINE.default}`,
          }}
        >
          <style>{`@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }`}</style>
          {/* Version + Update + Quit — compact top bar */}
          <SettingsTopBar {...appUpdate} />

          {/* Settings tabs */}
          <div style={{ display: 'flex', borderBottom: `1px solid ${LINE.subtle}`, padding: '0 16px' }}>
            {(['general', 'sessions', 'accounts', 'shortcuts', 'remote'] as const).map((tab) => (
              <button
                key={tab}
                data-settings-tab={tab}
                onClick={() => {
                  if (tab === settingsTab) return;
                  // Resume any paused shortcut when switching away from Shortcuts tab
                  if (editingShortcut) {
                    window.electronAPI.resumeShortcut(editingShortcut);
                    setEditingShortcut(null);
                    setShortcutError('');
                  }
                  setSettingsTab(tab);
                }}
                style={{
                  padding: '6px 12px',
                  fontSize: FONT.md,
                  border: 'none',
                  // No `outline: none`: a mouse click shows no ring
                  // (:focus-visible), and a keyboard user needs to see where
                  // focus is.
                  cursor: 'pointer',
                  backgroundColor: 'transparent',
                  color: settingsTab === tab ? THEME.primary : HINT_TEXT_COLOR,
                  borderBottom: settingsTab === tab ? `2px solid ${THEME.primary}` : '2px solid transparent',
                  transition: 'color 0.2s',
                  textTransform: 'capitalize' as const,
                }}
              >
                {tab}
              </button>
            ))}
          </div>

          {/* General tab */}
          {settingsTab === 'general' && (
            <GeneralTab
              {...generalSettings}
              workingFolderPath={workingFolderPath}
            />
          )}

          {/* Sessions tab */}
          {settingsTab === 'sessions' && <SessionsTab {...sessionSettings} saveCallback={saveCallback} />}

          {/* Accounts tab */}
          {settingsTab === 'accounts' && <AccountsTab {...accountSettings} />}

          {/* Remote access tab */}
          {settingsTab === 'remote' && <RemoteAccessSettings />}

          {/* Shortcuts tab */}
          {settingsTab === 'shortcuts' && <ShortcutsTab {...shortcutSettings} />}

        </div>
      )}
      trigger={(triggerProps) => (
        <div style={{ position: 'relative', display: 'inline-block' }}>
          <Button
            {...triggerProps}
            data-settings-panel
            appearance="subtle"
            isSelected={isOpen}
            onClick={() => {
              if (openCallback) {
                openCallback();
              }
              setIsOpen(!isOpen);
            }}
            aria-label="Settings"
            style={{
              // Review P11: a control the height of the tabs, not the
              // heaviest thing in the header. Filled only while open.
              backgroundColor: isOpen ? ACCENT.base : 'transparent',
              border: `1px solid ${isOpen ? ACCENT.base : LINE.default}`,
              fontSize: FONT.md,
              fontWeight: isOpen ? 600 : 'normal',
              color: isOpen ? TEXT.onAccent : TEXT.secondary,
              padding: '5px 10px',
              height: 'auto',
              borderRadius: RADIUS.panel,
              transition: 'background-color 0.15s',
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              lineHeight: '16px',
            }}
          >
            <span aria-hidden="true" style={{ fontSize: FONT.lg, lineHeight: '14px', marginRight: '5px', color: isOpen ? TEXT.onAccent : TEXT.secondary }}>⚙</span>
            <span style={{ color: isOpen ? TEXT.onAccent : TEXT.secondary }}>Settings</span>
          </Button>
          {updateStatus === 'ready' && !isOpen && (
            <span
              style={{
                position: 'absolute',
                top: '-2px',
                right: '-2px',
                width: '8px',
                height: '8px',
                backgroundColor: STATE.live.line,
                borderRadius: '50%',
                border: `1.5px solid ${SURFACE.base}`,
              }}
            />
          )}
        </div>
      )}
    />
  );
};

export default PopupDefaultExample;
