/**
 * The account picker of ⌥⌘↩ on the Projects tab: which Claude account a new
 * session starts with.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 3). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { ACCENT, FONT, LINE, RADIUS, SURFACE, TEXT } from '../ui-tokens';

// 2c-lite: ⌥⌘+Enter — pick the account for a new-session launch.
export type LaunchAccount = {
  label: string;
  email?: string;
  loggedIn?: boolean;
  isCurrentDefault: boolean;
};

/** What LaunchAccountPicker reads from one render of SwitcherApp. */
export interface LaunchAccountPickerProps {
  setLaunchPicker: (picker: null) => void;
  setLaunchPickerIndex: Dispatch<SetStateAction<number>>;
  launchPicker: { path: string; accounts: LaunchAccount[] };
  pickLaunchAccount: (account: LaunchAccount) => void;
  launchPickerIndex: number;
}

/** State and actions of the picker. It is shown while `launchPicker` is set. */
export const useLaunchAccountPicker = () => {
  const [launchPicker, setLaunchPicker] = useState<{
    path: string;
    accounts: LaunchAccount[];
  } | null>(null);
  const [launchPickerIndex, setLaunchPickerIndex] = useState(0);
  // Multi-account? → advertise ⌥⌘+Enter in the search-bar hint (single-account
  // users see the unchanged short hint — no extra clutter).
  const [isMultiAccountUI, setIsMultiAccountUI] = useState(false);

  const openAccountPickerForLaunch = async (projectPath: string) => {
    try {
      const r = await window.electronAPI.getAccounts();
      if (!r.ok) {
        // The user explicitly asked to pick — don't guess an identity when
        // the account list can't be loaded.
        console.error('[account-picker] failed to load accounts:', r.error);
        return;
      }
      const accounts = (r.accounts || []) as LaunchAccount[];
      if (accounts.length <= 1) {
        // Single account (or no registry): nothing to pick — launch as usual.
        window.electronAPI.launchNewClaudeSession(projectPath);
        return;
      }
      setLaunchPickerIndex(0);
      setLaunchPicker({ path: projectPath, accounts });
    } catch (e) {
      console.error('[account-picker] failed to load accounts:', e);
    }
  };

  const pickLaunchAccount = (account: LaunchAccount) => {
    if (!launchPicker) return;
    window.electronAPI.launchNewClaudeSession(launchPicker.path, account.label);
    setLaunchPicker(null);
  };
  return {
    launchPicker,
    setLaunchPicker,
    launchPickerIndex,
    setLaunchPickerIndex,
    isMultiAccountUI,
    setIsMultiAccountUI,
    openAccountPickerForLaunch,
    pickLaunchAccount,
  };
};

/** Rendered only while `launchPicker` is set. */
export const LaunchAccountPicker = (props: LaunchAccountPickerProps) => {
  const {
    setLaunchPicker,
    setLaunchPickerIndex,
    launchPicker,
    pickLaunchAccount,
    launchPickerIndex,
  } = props;

  return (
    <div
      data-settings-panel
      onClick={() => setLaunchPicker(null)}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.45)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pick the account"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            setLaunchPicker(null);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setLaunchPickerIndex((i) => (i + 1) % launchPicker.accounts.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setLaunchPickerIndex(
              (i) => (i - 1 + launchPicker.accounts.length) % launchPicker.accounts.length,
            );
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pickLaunchAccount(launchPicker.accounts[launchPickerIndex]);
          }
        }}
        tabIndex={0}
        ref={(el) => el?.focus()}
        style={{
          marginTop: '120px',
          minWidth: '320px',
          background: SURFACE.panel,
          border: `1px solid ${LINE.default}`,
          borderRadius: RADIUS.window,
          padding: '8px',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
          outline: 'none',
        }}
      >
        <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '2px 8px 6px' }}>
          New Claude in {launchPicker.path.split('/').pop()} as… (↑↓ · Enter · Esc)
        </div>
        {launchPicker.accounts.map((a, i) => (
          <div
            key={a.label}
            onClick={() => pickLaunchAccount(a)}
            onMouseEnter={() => setLaunchPickerIndex(i)}
            style={{
              padding: '6px 8px',
              borderRadius: RADIUS.control,
              cursor: 'pointer',
              backgroundColor: i === launchPickerIndex ? SURFACE.cursor : 'transparent',
              display: 'flex',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <span style={{ color: TEXT.primary, fontSize: FONT.heading }}>
              {a.label}
              {a.isCurrentDefault && (
                <span style={{ color: ACCENT.base, fontSize: FONT.xs, marginLeft: '6px' }}>
                  default
                </span>
              )}
            </span>
            <span style={{ color: TEXT.hint, fontSize: FONT.sm }}>
              {a.loggedIn ? a.email || '' : 'not logged in'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};
