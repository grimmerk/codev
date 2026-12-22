/**
 * The dialog that names a new saved list, or renames one.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 3). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { SessionList } from '../session-lists';
import { FONT, LINE, RADIUS, SURFACE, TEXT } from '../ui-tokens';
import { nextListName } from './format';
import { THEME } from './styles';

/** The dialog's one state: a new list's `count`, or the list renamed. */
export type SaveListPrompt = { name: string; count: number; renameId?: string };

/** What SaveListDialog reads from one render of SwitcherApp. */
export interface SaveListDialogProps {
  closeSaveListPrompt: () => void;
  saveListPrompt: SaveListPrompt;
  saveList: () => Promise<void>;
  setSaveListPrompt: Dispatch<SetStateAction<SaveListPrompt | null>>;
  sessionLists: SessionList[];
}

/** Rendered only while `saveListPrompt` is set. */
export const SaveListDialog = (props: SaveListDialogProps) => {
  const {
    closeSaveListPrompt,
    saveListPrompt,
    saveList,
    setSaveListPrompt,
    sessionLists,
  } = props;

  return (
    <div
      data-settings-panel
      onClick={closeSaveListPrompt}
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
        aria-label={saveListPrompt.renameId ? 'Rename the list' : 'Save the list'}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            closeSaveListPrompt();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            saveList();
          }
        }}
        style={{
          marginTop: '120px',
          minWidth: '360px',
          background: SURFACE.panel,
          border: `1px solid ${LINE.default}`,
          borderRadius: RADIUS.window,
          padding: '10px',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
        }}
      >
        <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '2px 4px 8px' }}>
          {saveListPrompt.renameId
            ? `Rename this list (${saveListPrompt.count} session${saveListPrompt.count === 1 ? '' : 's'}) — Enter · Esc`
            : `Save ${saveListPrompt.count} session${saveListPrompt.count === 1 ? '' : 's'} as a list (Enter · Esc)`}
        </div>
        <input
          autoFocus
          value={saveListPrompt.name}
          onChange={(e) => setSaveListPrompt({ ...saveListPrompt, name: e.target.value })}
          onFocus={(e) => e.target.select()}
          placeholder={
            saveListPrompt.renameId
              ? sessionLists.find((l) => l.id === saveListPrompt.renameId)?.name
              : nextListName(sessionLists.map((l) => l.name))
          }
          style={{
            width: '100%',
            boxSizing: 'border-box',
            backgroundColor: SURFACE.field,
            border: `1px solid ${LINE.default}`,
            borderRadius: RADIUS.control,
            padding: '8px 10px',
            color: THEME.text.primary,
            fontSize: FONT.heading,
            outline: 'none',
          }}
        />
      </div>
    </div>
  );
};
