/**
 * The header over the rows while a saved list is viewed: rename, open, keep,
 * close, and the reopen checklist line.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, SetStateAction } from 'react';
import {
  checklistSummary,
  loopSwitchLabel,
  openButtonState,
} from '../list-checklist';
import type { Checklist, LoopToRestart } from '../list-checklist';
import type { SessionList, SessionListMember } from '../session-lists';
import { FONT, HINT_TEXT_COLOR, LINE, STATE, TEXT } from '../ui-tokens';
import { formatMb, formatRelativeTime } from './format';
import {
  LIST_TICKS_LINE_STYLE,
  LIST_VIEW_HEADER_STYLE,
  LISTS_CHIP_ACTIVE_STYLE,
  LISTS_CHIP_STYLE,
  LISTS_HEADER_STYLE,
} from './styles';
import type { LiveReport } from './types';

/** What ListViewHeader reads from one render of SwitcherApp. */
export interface ListViewHeaderProps {
  viewingList: SessionList | null;
  openRenameListPrompt: (id: string) => void;
  checklist: Checklist<SessionListMember>;
  liveReport: LiveReport | null;
  openKey: string | null;
  armedOpenKey: string | null;
  openingList: boolean;
  loopsToRestart: LoopToRestart[];
  openListMembers: (
    members: SessionListMember[],
    loops: readonly LoopToRestart[],
  ) => Promise<boolean>;
  setArmedOpenKey: Dispatch<SetStateAction<string | null>>;
  keepList: (id: string) => Promise<void>;
  closeList: () => void;
  tickAllMembers: (ticked: boolean) => void;
  restartLoops: boolean;
  setRestartLoops: Dispatch<SetStateAction<boolean>>;
}

/** Rendered only while a list is viewed. */
export const ListViewHeader = (props: ListViewHeaderProps) => {
  const {
    viewingList,
    openRenameListPrompt,
    checklist,
    liveReport,
    openKey,
    armedOpenKey,
    openingList,
    loopsToRestart,
    openListMembers,
    setArmedOpenKey,
    keepList,
    closeList,
    tickAllMembers,
    restartLoops,
    setRestartLoops,
  } = props;

  return (
    <div style={LIST_VIEW_HEADER_STYLE}>
    <div style={LISTS_HEADER_STYLE}>
      {/* One line whatever the name's length: the header's height is
          fixed (LIST_VIEW_HEADER_HEIGHT). */}
      <span
        data-tip={`${viewingList.name} · saved ${new Date(viewingList.createdAt).toLocaleString()}`}
        style={{ display: 'flex', gap: '4px', minWidth: 0, whiteSpace: 'nowrap' }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          🗂 {viewingList.name} ({viewingList.members.length}) · saved {formatRelativeTime(viewingList.createdAt)}
        </span>
        <span
          role="button"
          tabIndex={0}
          data-tip="Rename this list"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            openRenameListPrompt(viewingList.id);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openRenameListPrompt(viewingList.id);
            }
          }}
          style={{ cursor: 'pointer', color: HINT_TEXT_COLOR, fontSize: FONT.sm }}
        >
          ✎
        </span>
      </span>
      {(() => {
        // Only the ticked members NOT running, by the ps join:
        // pressing it twice opens nothing the second time. The
        // projected cost is on the button because that cost — a
        // process per session — is exactly why this is a
        // deliberate act.
        const n = checklist.openCount;
        const meanKb =
          liveReport && liveReport.live.length > 0
            ? liveReport.totalRssKb / liveReport.live.length
            : 145 * 1024;
        const projected = formatMb(n * meanKb);
        const armed = openKey !== null && armedOpenKey === openKey;
        const { label, idle } = openButtonState(checklist, {
          opening: openingList,
          armed,
          projected,
          loops: loopsToRestart.length,
        });
        const loopNote =
          loopsToRestart.length > 0
            ? ` · starts the stopped /loop of ${loopsToRestart.length} of them again`
            : '';
        const hiddenNote =
          checklist.hiddenTicked > 0
            ? ` · includes ${checklist.hiddenTicked} ticked but not shown`
            : '';
        const fire = () => {
          if (idle) return;
          if (armed) openListMembers(checklist.toOpen, loopsToRestart);
          else setArmedOpenKey(openKey);
        };
        return (
          <span
            role="button"
            tabIndex={idle ? -1 : 0}
            aria-disabled={idle}
            data-tip={
              checklist.tickableIds.size === 0
                ? 'Every member of this list has a running process'
                : n === 0
                  ? checklist.expiredCount > 0
                    ? 'Every ticked member is expired: its transcript is gone, so it cannot be reopened — tick another one'
                    : 'Tick the members to reopen'
                  : armed
                    ? `Click again to resume ${n} session${n === 1 ? '' : 's'} in the configured terminal (~${projected} of processes, one every 0.7s)${loopNote}${hiddenNote}`
                    : `Resume the ${n} ticked member${n === 1 ? '' : 's'} not running · ~${projected} of processes${loopNote}${hiddenNote}`
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              fire();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fire();
              }
            }}
            style={{
              ...LISTS_CHIP_STYLE,
              marginLeft: 'auto',
              marginRight: '6px',
              flexShrink: 0,
              whiteSpace: 'nowrap',
              cursor: idle ? 'default' : 'pointer',
              color: idle ? TEXT.hint : armed ? STATE.pin.text : LISTS_CHIP_STYLE.color,
              border: `1px solid ${idle ? LINE.default : armed ? STATE.pin.text : STATE.list.line}`,
            }}
          >
            {label}
          </span>
        );
      })()}
      {viewingList.kind === 'auto' && (
        <span
          role="button"
          tabIndex={0}
          data-tip="Keep this backup: it becomes a saved list, and rotation (newest 10) no longer deletes it"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            keepList(viewingList.id);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              keepList(viewingList.id);
            }
          }}
          style={{ ...LISTS_CHIP_STYLE, marginRight: '6px', flexShrink: 0 }}
        >
          keep
        </span>
      )}
      <span
        role="button"
        tabIndex={0}
        data-tip="Back to every session"
        onMouseDown={(e) => e.preventDefault()}
        onClick={closeList}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            closeList();
          }
        }}
        style={{ ...LISTS_CHIP_STYLE, flexShrink: 0, whiteSpace: 'nowrap' }}
      >
        ✕ close
      </span>
    </div>
    {/* The reopen checklist: a box on every row not running. */}
    {checklist.tickableIds.size > 0 && (
      <div style={LIST_TICKS_LINE_STYLE}>
        <span
          data-tip="▶ open resumes the ticked members, also the ones a search or a folded project hides"
          style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        >
          {checklistSummary(checklist)}
        </span>
        {([true, false] as const).map((ticked) => {
          const what = ticked ? 'Tick' : 'Untick';
          return (
            <span
              key={what}
              role="button"
              tabIndex={0}
              data-tip={
                checklist.partlyShown
                  ? `${what} the rows shown; the others keep their ticks`
                  : `${what} every member`
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => tickAllMembers(ticked)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  tickAllMembers(ticked);
                }
              }}
              style={{ ...LISTS_CHIP_STYLE, flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              {ticked ? 'all' : 'none'}{checklist.partlyShown ? ' shown' : ''}
            </span>
          );
        })}
        <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>⌥X: the selected row</span>
        {checklist.anyLoop && (
          <span
            role="switch"
            aria-checked={restartLoops}
            tabIndex={0}
            data-tip={
              restartLoops
                ? 'On: ▶ open also starts the stopped /loop of the ticked ⟳ members. Click to open them without it'
                : 'Off: ▶ open only resumes the sessions. Click to also start the stopped /loop of the ticked ⟳ members, each with its own command'
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setRestartLoops((on) => !on)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setRestartLoops((on) => !on);
              }
            }}
            style={{
              ...(restartLoops ? LISTS_CHIP_ACTIVE_STYLE : LISTS_CHIP_STYLE),
              marginLeft: 'auto',
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            {loopSwitchLabel(checklist)}
          </span>
        )}
      </div>
    )}
    </div>
  );
};
