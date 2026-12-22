/**
 * The header of the pinned zone: fold, unpin all, only.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { ListViewSession } from '../session-list-view';
import {
  PINNED_HEADER_STYLE,
  PINNED_ONLY_CHIP_ACTIVE_STYLE,
  PINNED_ONLY_CHIP_STYLE,
  UNPIN_ALL_CONFIRM_STYLE,
} from './styles';

/** What PinnedHeader reads from one render of SwitcherApp. */
export interface PinnedHeaderProps {
  canGroupPins: boolean;
  togglePinnedCollapsed: () => void;
  pinnedCollapsed: boolean;
  isSearchingSessions: boolean;
  displayedSessions: ListViewSession[];
  pinnedRows: ListViewSession[];
  confirmUnpinAll: boolean;
  unpinAll: () => Promise<void>;
  armUnpinAll: () => void;
  pinnedOnlyActive: boolean;
  togglePinnedOnly: () => void;
}

/** Rendered only over a pinned zone, and in the pinned-only scope. */
export const PinnedHeader = (props: PinnedHeaderProps) => {
  const {
    canGroupPins,
    togglePinnedCollapsed,
    pinnedCollapsed,
    isSearchingSessions,
    displayedSessions,
    pinnedRows,
    confirmUnpinAll,
    unpinAll,
    armUnpinAll,
    pinnedOnlyActive,
    togglePinnedOnly,
  } = props;

  return (
    <div className="codev-pinned-header" style={PINNED_HEADER_STYLE}>
      <span
        role="button"
        tabIndex={0}
        data-tip={
          canGroupPins
            ? 'Click to group pins at the top / leave them in time order · ⌘D pin/unpin · ⌘G pin to group / move · ⇧⌘D hide'
            : 'Grouping applies while browsing every session'
        }
        onMouseDown={(e) => e.preventDefault()}
        onClick={canGroupPins ? togglePinnedCollapsed : undefined}
        onKeyDown={(e) => {
          if (
            canGroupPins &&
            (e.key === 'Enter' || e.key === ' ')
          ) {
            e.preventDefault();
            togglePinnedCollapsed();
          }
        }}
        style={{ cursor: canGroupPins ? 'pointer' : 'default' }}
      >
        {canGroupPins ? (pinnedCollapsed ? '▸ ' : '▾ ') : ''}📌 Pinned (
        {isSearchingSessions ? `${displayedSessions.length} of ${pinnedRows.length}` : pinnedRows.length})
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <span
          role="button"
          tabIndex={0}
          className="codev-pinned-unpin-all"
          data-armed={confirmUnpinAll || undefined}
          data-tip={
            confirmUnpinAll
              ? `Click again to unpin all ${pinnedRows.length} — you can undo it for a few seconds`
              : 'Unpin every pinned session (asks first)'
          }
          onMouseDown={(e) => e.preventDefault()}
          onClick={confirmUnpinAll ? unpinAll : armUnpinAll}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (confirmUnpinAll) unpinAll();
              else armUnpinAll();
            }
          }}
          style={confirmUnpinAll ? UNPIN_ALL_CONFIRM_STYLE : PINNED_ONLY_CHIP_STYLE}
        >
          {confirmUnpinAll ? `unpin all ${pinnedRows.length}?` : 'unpin all'}
        </span>
        <span
          role="button"
          tabIndex={0}
          aria-pressed={pinnedOnlyActive}
          data-tip={
            pinnedOnlyActive
              ? 'Show every session again'
              : 'Show — and search — pinned sessions only'
          }
          onMouseDown={(e) => e.preventDefault()}
          onClick={togglePinnedOnly}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              togglePinnedOnly();
            }
          }}
          style={
            pinnedOnlyActive
              ? PINNED_ONLY_CHIP_ACTIVE_STYLE
              : PINNED_ONLY_CHIP_STYLE
          }
        >
          only
        </span>
      </span>
    </div>
  );
};
