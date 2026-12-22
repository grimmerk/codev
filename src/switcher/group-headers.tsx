/**
 * The sub-headers inside the Sessions list: one per named pin group, one per
 * project.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { RowGroup } from '../row-groups';
import type { ListViewSession, PinSection } from '../session-list-view';
import { HINT_TEXT_COLOR, STATE, TEXT } from '../ui-tokens';
import { formatRelativeTime } from './format';
import {
  PIN_GROUP_HEADER_STYLE,
  PINNED_ONLY_CHIP_STYLE,
  PROJECT_GROUP_HEADER_STYLE,
  UNPIN_ALL_CONFIRM_STYLE,
} from './styles';

/** What createGroupHeaders reads from one render of SwitcherApp. */
export interface CreateGroupHeadersContext {
  setProjectCollapsed: (key: string, collapsed: boolean) => void;
  setSelectedSessionIndex: Dispatch<SetStateAction<number>>;
  displayedSessions: ListViewSession[];
  confirmGroupAction: { group: string; action: 'ungroup' | 'unpin' } | null;
  togglePinGroupCollapsed: (group: string) => void;
  openRenamePinGroup: (group: string) => void;
  runGroupAction: (
    section: PinSection,
    action: 'ungroup' | 'unpin',
  ) => Promise<void>;
}

/** Made in each render; the two functions are called while the rows are built. */
export const createGroupHeaders = (ctx: CreateGroupHeadersContext) => {
  const {
    setProjectCollapsed,
    setSelectedSessionIndex,
    displayedSessions,
    confirmGroupAction,
    togglePinGroupCollapsed,
    openRenamePinGroup,
    runGroupAction,
  } = ctx;

  // One keyboard-reachable chip: Enter / Space act like a click, and a mouse
  // press never takes focus from the search box. The click stops at the chip
  // because `rename` opens a dialog: the document-level click handler would
  // otherwise pull focus back to the search box (same as `save list…`).
  const headerChip = (
    label: string,
    tip: string,
    onActivate: () => void,
    style: Record<string, string | number>,
  ) => (
    <span
      role="button"
      tabIndex={0}
      data-tip={tip}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onActivate();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate();
        }
      }}
      style={style}
    >
      {label}
    </span>
  );

  const renderProjectGroupHeader = (g: RowGroup) => (
    <div
      key={`project-group:${g.key}`}
      role="button"
      tabIndex={0}
      aria-expanded={!g.collapsed}
      data-project-group={g.key}
      data-tip={
        g.collapsed
          ? `Show ${g.count} session${g.count > 1 ? 's' : ''} of ${g.key} (→ on the row below)`
          : `Fold ${g.key} (← on one of its rows)`
      }
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        setProjectCollapsed(g.key, !g.collapsed);
        setSelectedSessionIndex(Math.min(g.headerIndex, Math.max(displayedSessions.length - 1, 0)));
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setProjectCollapsed(g.key, !g.collapsed);
        }
      }}
      style={PROJECT_GROUP_HEADER_STYLE}
    >
      <span style={{ width: '10px', color: TEXT.hint }}>{g.collapsed ? '▸' : '▾'}</span>
      <span style={{ color: '#c8d2dc', fontWeight: 500 }}>{g.key}</span>
      <span style={{ color: HINT_TEXT_COLOR }}>
        · {g.count}
        {g.lastTimestamp ? ` · ${formatRelativeTime(g.lastTimestamp)}` : ''}
      </span>
      {g.liveCount > 0 && (
        <span style={{ color: STATE.live.text }} data-tip={`${g.liveCount} running`}>
          ● {g.liveCount}
        </span>
      )}
    </div>
  );
  const renderPinGroupHeader = (section: PinSection) => {
    const group = section.group as string;
    const n = section.sessionIds.length;
    const armed = confirmGroupAction?.group === group ? confirmGroupAction.action : null;
    return (
      <div key={`pin-group:${group}`} className="codev-pin-group-header" style={PIN_GROUP_HEADER_STYLE}>
        <span
          role="button"
          tabIndex={0}
          aria-expanded={!section.collapsed}
          data-tip={`${section.collapsed ? 'Show' : 'Fold'} this group · rename, ungroup and unpin appear on hover`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => togglePinGroupCollapsed(group)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              togglePinGroupCollapsed(group);
            }
          }}
          style={{
            cursor: 'pointer',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {section.collapsed ? '▸ ' : '▾ '}
          {group} ({n})
        </span>
        <span
          className="codev-pin-group-actions"
          data-armed={armed ? '' : undefined}
          style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}
        >
          {headerChip('rename', 'Rename this group (a name in use merges the two)', () => openRenamePinGroup(group), PINNED_ONLY_CHIP_STYLE)}
          {headerChip(
            armed === 'ungroup' ? 'ungroup?' : 'ungroup',
            armed === 'ungroup'
              ? `Click again: the ${n} pin${n === 1 ? '' : 's'} stay pinned, without a group`
              : 'Remove the group — its sessions stay pinned (asks first)',
            () => runGroupAction(section, 'ungroup'),
            armed === 'ungroup' ? UNPIN_ALL_CONFIRM_STYLE : PINNED_ONLY_CHIP_STYLE,
          )}
          {headerChip(
            armed === 'unpin' ? `unpin ${n}?` : `unpin ${n}`,
            armed === 'unpin'
              ? `Click again to unpin the ${n} session${n === 1 ? '' : 's'} in this group — you can undo it for a few seconds`
              : 'Unpin every session in this group (asks first)',
            () => runGroupAction(section, 'unpin'),
            armed === 'unpin' ? UNPIN_ALL_CONFIRM_STYLE : PINNED_ONLY_CHIP_STYLE,
          )}
        </span>
      </div>
    );
  };
  return { renderProjectGroupHeader, renderPinGroupHeader };
};
