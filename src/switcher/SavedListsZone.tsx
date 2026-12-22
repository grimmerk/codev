/**
 * The saved lists above the rows: one line per list, and the auto backups.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { SessionList } from '../session-lists';
import { FONT, HINT_TEXT_COLOR, STATE, SURFACE, TEXT } from '../ui-tokens';
import { formatRelativeTime } from './format';
import {
  LIST_CONTROL_STYLE,
  LIST_OPENER_STYLE,
  LIST_ROW_STYLE,
  LIST_WRAPPER_STYLE,
  LISTS_CHIP_STYLE,
  LISTS_HEADER_STYLE,
  PINNED_ONLY_CHIP_STYLE,
  SCOPE_CHIP_STYLE,
  THEME,
} from './styles';

/** What SavedListsZone reads from one render of SwitcherApp. */
export interface SavedListsZoneProps {
  manualLists: SessionList[];
  openList: (id: string) => void;
  openRenameListPrompt: (id: string) => void;
  confirmDeleteListId: string | null;
  deleteList: (id: string) => Promise<void>;
  setConfirmDeleteListId: Dispatch<SetStateAction<string | null>>;
  autoLists: SessionList[];
  autoBackupsExpanded: boolean;
  setAutoBackupsExpanded: Dispatch<SetStateAction<boolean>>;
}

/** Rendered while the lists chip is on and no list is viewed. */
export const SavedListsZone = (props: SavedListsZoneProps) => {
  const {
    manualLists,
    openList,
    openRenameListPrompt,
    confirmDeleteListId,
    deleteList,
    setConfirmDeleteListId,
    autoLists,
    autoBackupsExpanded,
    setAutoBackupsExpanded,
  } = props;

  return (
    <>
      <div style={LISTS_HEADER_STYLE}>
        <span>🗂 Lists ({manualLists.length})</span>
      </div>
      {manualLists.length === 0 && (
        <div style={{ ...LIST_ROW_STYLE, cursor: 'default', color: THEME.text.secondary }}>
          No saved lists yet — turn on <span style={SCOPE_CHIP_STYLE}>● live</span>, <span style={PINNED_ONLY_CHIP_STYLE}>only</span> or type a search, then click <span style={LISTS_CHIP_STYLE}>save list…</span>
        </div>
      )}
      {(() => {
        const listRow = (l: SessionList) => (
        // See LIST_WRAPPER_STYLE: opener + two controls as siblings.
        <div
          key={l.id}
          className="codev-list-row"
          style={LIST_WRAPPER_STYLE}
          onClick={(e) => {
            // Only a click that landed on the wrapper itself; the
            // opener and the controls handle their own.
            if (e.target === e.currentTarget) openList(l.id);
          }}
        >
          <div
            role="button"
            tabIndex={0}
            aria-label={`Open list ${l.name}, ${l.members.length} sessions`}
            data-tip={`${l.members.length} sessions · saved ${new Date(l.createdAt).toLocaleString()} · click or Enter to view`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => openList(l.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openList(l.id);
              }
            }}
            style={LIST_OPENER_STYLE}
          >
            <span style={{ color: STATE.list.text, fontWeight: 500, flexShrink: 0 }}>{l.name}</span>
            <span style={{ color: THEME.text.secondary, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {l.members.length} sessions · {formatRelativeTime(l.createdAt)}
              {' · '}
              {l.members.slice(0, 4).map((m) => m.title || m.projectName).join(' · ')}
              {l.members.length > 4 ? ' …' : ''}
            </span>
          </div>
          <span
            role="button"
            tabIndex={0}
            aria-label={`Rename list ${l.name}`}
            data-tip="Rename this list"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              openRenameListPrompt(l.id);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                openRenameListPrompt(l.id);
              }
            }}
            style={{ ...LIST_CONTROL_STYLE, color: HINT_TEXT_COLOR }}
          >
            ✎
          </span>
          <span
            role="button"
            tabIndex={0}
            aria-label={`Delete list ${l.name}`}
            data-tip={confirmDeleteListId === l.id ? 'Click again to delete this list' : 'Delete this list'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              if (confirmDeleteListId === l.id) deleteList(l.id);
              else setConfirmDeleteListId(l.id);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                if (confirmDeleteListId === l.id) deleteList(l.id);
                else setConfirmDeleteListId(l.id);
              }
            }}
            style={{
              ...LIST_CONTROL_STYLE,
              paddingRight: '10px',
              color: confirmDeleteListId === l.id ? STATE.danger.text : HINT_TEXT_COLOR,
            }}
          >
            {confirmDeleteListId === l.id ? 'delete?' : '✕'}
          </span>
        </div>
        );
        return (
          <>
            {manualLists.map(listRow)}
            {autoLists.length > 0 && (
              <div
                role="button"
                tabIndex={0}
                aria-expanded={autoBackupsExpanded}
                data-tip="Written by CodeV when the running sessions change, every 15 minutes and on quit; the newest 10 are kept (Settings → Sessions)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setAutoBackupsExpanded((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setAutoBackupsExpanded((v) => !v);
                  }
                }}
                style={{ ...LIST_ROW_STYLE, color: TEXT.hint, fontSize: FONT.sm }}
              >
                {autoBackupsExpanded ? '▾' : '▸'} Auto backups ({autoLists.length})
              </div>
            )}
            {autoBackupsExpanded && autoLists.map(listRow)}
          </>
        );
      })()}
      <div style={{ borderTop: `1px solid ${SURFACE.raised}`, margin: '4px 2px 3px' }} />
    </>
  );
};
