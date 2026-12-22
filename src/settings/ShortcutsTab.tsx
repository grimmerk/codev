/**
 * Settings → Shortcuts: the editable global shortcuts, then every in-app key.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { formatAccelerator } from '../key-labels';
import {
  SHORTCUT_KEYS,
  SHORTCUT_LABELS,
  withShortcutDefaults,
} from '../shortcut-defaults';
import {
  ACCENT,
  buttonStyle,
  FONT,
  HINT_TEXT_COLOR,
  LINE,
  RADIUS,
  STATE,
  SURFACE,
  TEXT,
} from '../ui-tokens';
import { KEY_SECTIONS } from './key-sections';
import { THEME } from './styles';
import type { useShortcutSettings } from './use-shortcut-settings';

type Props = ReturnType<typeof useShortcutSettings>;

export const ShortcutsTab = ({
  shortcuts,
  setShortcuts,
  editingShortcut,
  setEditingShortcut,
  shortcutError,
  setShortcutError,
}: Props) => {
  // macOS order and spelling (\u2303\u2325\u21E7\u2318, no "+"), the same as the header's.
  const acceleratorToDisplay = (acc: string): string => formatAccelerator(acc);

  const handleShortcutKeyDown = async (e: React.KeyboardEvent) => {
    if (!editingShortcut) return;
    e.preventDefault();

    if (e.key === 'Escape') {
      // Resume the paused shortcut
      window.electronAPI.resumeShortcut(editingShortcut);
      setEditingShortcut(null);
      setShortcutError('');
      // The capture field unmounts: keep focus inside Settings, so the next
      // Esc reaches the panel and closes it.
      setTimeout(() => {
        document
          .querySelector<HTMLElement>('[data-settings-panel] [data-settings-tab="shortcuts"]')
          ?.focus({ preventScroll: true });
      }, 0);
      return;
    }

    // Skip if only modifier key pressed
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return;

    const parts: string[] = [];
    if (e.metaKey) parts.push('Command');
    if (e.ctrlKey) parts.push('Control');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');

    if (parts.length === 0) {
      setShortcutError('Need ⌘, ⌃, ⌥, or ⇧');
      return;
    }

    let key = e.key;
    if (key.length === 1) key = key.toUpperCase();
    parts.push(key);
    const accelerator = parts.join('+');

    const result = await window.electronAPI.setShortcut(editingShortcut, accelerator);
    if (result.success) {
      setShortcuts((prev) => ({ ...prev, [editingShortcut]: accelerator }));
      setEditingShortcut(null);
      setShortcutError('');
    } else {
      setShortcutError(result.error || 'Failed to set shortcut');
    }
  };

  const handleResetShortcuts = async () => {
    const defaults = await window.electronAPI.resetShortcuts();
    if (defaults) {
      setShortcuts(withShortcutDefaults(defaults));
    }
    setEditingShortcut(null);
    setShortcutError('');
  };

  const shortcutRows = SHORTCUT_KEYS.map((key) => ({ key, label: SHORTCUT_LABELS[key] }));

  return (
    <div style={{ padding: '10px 16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
        <span style={{ fontSize: FONT.heading, fontWeight: 600, color: THEME.text.secondary }}>Global Shortcuts</span>
        {/* Review P12: real buttons, so they are in the tab order and
            answer Enter / Space. A mouse press keeps focus where it
            was, as the plain text did. */}
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleResetShortcuts}
          title="Reset every global shortcut to its default"
          style={{ ...buttonStyle('quiet'), padding: '0 4px' }}
        >
          Reset
        </button>
      </div>
      {shortcutRows.map((row) => (
        <div
          key={row.key}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '3px 0',
            gap: '8px',
          }}
        >
          {editingShortcut === row.key ? (
            <div
              tabIndex={0}
              onKeyDown={handleShortcutKeyDown}
              ref={(el) => el?.focus()}
              style={{
                fontSize: FONT.md,
                fontFamily: 'monospace',
                color: shortcutError ? STATE.danger.text : THEME.primary,
                backgroundColor: SURFACE.control,
                border: `1px solid ${shortcutError ? STATE.danger.line : THEME.primary}`,
                borderRadius: RADIUS.chip,
                padding: '2px 6px',
                minWidth: '90px',
                textAlign: 'center',
                outline: 'none',
                animation: shortcutError ? 'none' : 'pulse 1.5s infinite',
              }}
            >
              {shortcutError || 'Press keys...'}
            </div>
          ) : (
            <span style={{ fontSize: FONT.md, color: THEME.text.secondary, minWidth: '52px' }}>
              {acceleratorToDisplay(shortcuts[row.key as keyof typeof shortcuts])}
            </span>
          )}
          <span style={{ fontSize: FONT.md, color: THEME.text.secondary, flex: 1 }}>{row.label}</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (editingShortcut === row.key) {
                window.electronAPI.resumeShortcut(row.key);
                setEditingShortcut(null);
                setShortcutError('');
              } else {
                if (editingShortcut) {
                  window.electronAPI.resumeShortcut(editingShortcut);
                }
                window.electronAPI.pauseShortcut(row.key);
                setEditingShortcut(row.key);
                setShortcutError('');
              }
            }}
            style={{ ...buttonStyle('quiet'), color: editingShortcut === row.key ? STATE.danger.text : ACCENT.text, padding: '0 4px', flexShrink: 0 }}
          >
            {editingShortcut === row.key ? 'Cancel' : 'Edit'}
          </button>
        </div>
      ))}
      {/* Every in-app key, one table per place it works. Keys are
          written the macOS way (⌃⌥⇧⌘, no "+"), in the UI font: in the
          monospace font ⌘+O read as ⌘+0. */}
      {KEY_SECTIONS.map((section, i) => (
        <div
          key={section.title}
          style={{ borderTop: `1px solid ${LINE.subtle}`, marginTop: i === 0 ? '8px' : '6px', paddingTop: '6px' }}
        >
          <span style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
            {section.title} {section.where && <span style={{ color: HINT_TEXT_COLOR }}>({section.where})</span>}
          </span>
          {section.rows.map((row) => (
            <div key={row.keys} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '1px 0' }}>
              <span style={{ fontSize: FONT.sm, color: TEXT.muted, whiteSpace: 'nowrap' }}>{row.keys}</span>
              <span style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR, textAlign: 'right' }}>{row.label}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
};
