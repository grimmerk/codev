/**
 * The ⌘G picker that moves a pin to a group, and the rename of a group.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 3). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, SetStateAction } from 'react';
import { cleanGroupName } from '../pin-groups';
import { ACCENT, FONT, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { THEME } from './styles';

/** The dialog's one state: the pin to move, or the group renamed. */
export type GroupPrompt =
  | {
      mode: 'assign';
      session: { sessionId: string; project?: string; accountLabel?: string };
      pinned: boolean;
      current: string | null;
      name: string;
      active: number;
    }
  | { mode: 'rename'; from: string; name: string; active: number };

/** What PinGroupDialog reads from one render of SwitcherApp. */
export interface PinGroupDialogProps {
  groupPromptOptions: (
    p: GroupPrompt,
  ) => { label: string; value: string | null }[];
  groupPrompt: GroupPrompt;
  pinGroupNames: string[];
  closeGroupPrompt: () => void;
  submitGroupPrompt: (choice?: { value: string | null }) => Promise<void>;
  setGroupPrompt: Dispatch<SetStateAction<GroupPrompt | null>>;
}

/** Rendered only while `groupPrompt` is set. */
export const PinGroupDialog = (props: PinGroupDialogProps) => {
  const {
    groupPromptOptions,
    groupPrompt,
    pinGroupNames,
    closeGroupPrompt,
    submitGroupPrompt,
    setGroupPrompt,
  } = props;

  const options = groupPromptOptions(groupPrompt);
  const typedName = cleanGroupName(groupPrompt.name);
  const title =
    groupPrompt.mode === 'rename'
      ? `Rename the group “${groupPrompt.from}” — a name in use merges the two (Enter · Esc)`
      : groupPrompt.pinned
        ? 'Move to group — type a new name or pick one (↑↓ Enter · Esc)'
        : 'Pin to group — type a new name or pick one (↑↓ Enter · Esc)';
  // What Enter will do, said before it is pressed.
  const enterSays =
    groupPrompt.mode === 'rename'
      ? null
      : groupPrompt.active >= 0
        ? null
        : typedName
          ? pinGroupNames.some((g) => g.toLowerCase() === typedName.toLowerCase())
            ? `Enter: move to “${typedName}”`
            : `Enter: new group “${typedName}”`
          : groupPrompt.pinned
            ? groupPrompt.current
              ? 'Enter with no name: take it out of its group'
              : null
            : 'Enter with no name: pin without a group';
  return (
    <div
      data-settings-panel
      onClick={closeGroupPrompt}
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
        aria-label={
          groupPrompt.mode === 'rename'
            ? 'Rename the group'
            : groupPrompt.pinned
              ? 'Move to group'
              : 'Pin to group'
        }
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            closeGroupPrompt();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            submitGroupPrompt();
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (options.length === 0) return;
            const step = e.key === 'ArrowDown' ? 1 : -1;
            // -1 is the typed name; the options follow it.
            const next = Math.max(-1, Math.min(options.length - 1, groupPrompt.active + step));
            setGroupPrompt({ ...groupPrompt, active: next });
          }
        }}
        style={{
          marginTop: '120px',
          minWidth: '360px',
          maxWidth: '460px',
          background: SURFACE.panel,
          border: `1px solid ${LINE.default}`,
          borderRadius: RADIUS.window,
          padding: '10px',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
        }}
      >
        <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '2px 4px 8px' }}>{title}</div>
        <input
          autoFocus
          value={groupPrompt.name}
          onChange={(e) => setGroupPrompt({ ...groupPrompt, name: e.target.value, active: -1 })}
          onFocus={(e) => e.target.select()}
          placeholder={
            groupPrompt.mode === 'rename'
              ? groupPrompt.from
              : groupPrompt.current
                ? `in “${groupPrompt.current}”`
                : 'group name'
          }
          maxLength={120}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            backgroundColor: SURFACE.field,
            border: `1px solid ${groupPrompt.active < 0 ? ACCENT.base : LINE.default}`,
            borderRadius: RADIUS.control,
            padding: '8px 10px',
            color: THEME.text.primary,
            fontSize: FONT.heading,
            outline: 'none',
          }}
        />
        {enterSays && (
          <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '6px 4px 0' }}>{enterSays}</div>
        )}
        {options.length > 0 && (
          <div role="listbox" style={{ marginTop: '6px', maxHeight: '220px', overflowY: 'auto', overflowX: 'hidden' }}>
            {options.map((o, i) => (
              <div
                key={o.value === null ? 'none' : `group:${o.value}`}
                role="option"
                aria-selected={i === groupPrompt.active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setGroupPrompt({ ...groupPrompt, active: i })}
                onClick={() => submitGroupPrompt({ value: o.value })}
                style={{
                  padding: '4px 8px',
                  borderRadius: RADIUS.control,
                  cursor: 'pointer',
                  fontSize: FONT.md,
                  color: o.value === null ? TEXT.raisedHint : STATE.pin.text,
                  backgroundColor: i === groupPrompt.active ? SURFACE.cursor : 'transparent',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {o.value === null ? '✕ No group' : `📁 ${o.label}`}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
