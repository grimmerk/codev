/** The lines above the live rows while `stats` is on: what uses this Mac. */
import { CSSProperties, FC, ReactNode } from 'react';

import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, TEXT } from '../ui-tokens';
import { PausedLines, TightLine } from './MemoryLines';
import { isHeavy, leftTip, mainProgram, MANY_NEW, newProgramsText, percent, restTip, size, sumOf } from './load-view';
import type { MemoryState } from './use-memory';
import type { SessionLoadState } from './use-session-load';

const link: CSSProperties = { background: 'none', border: 'none', padding: 0, color: HINT_TEXT_COLOR, font: 'inherit', cursor: 'pointer', textDecoration: 'underline', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** The search box keeps the focus. */
const Button: FC<{ onClick: () => void; children: ReactNode; tip: string }> = ({ onClick, children, tip }) => (
  <button type="button" tabIndex={-1} data-tip={tip} onMouseDown={(e) => e.preventDefault()} onClick={onClick} style={link}>
    {children}
  </button>
);

export const LoadHeader: FC<{
  load: SessionLoadState;
  memory: MemoryState;
  /** What the list calls the session of this id. */
  titleOf: (sessionId: string) => string;
  /** Puts the selection on the row of this process. */
  onShow: (pid: number) => void;
}> = ({ load, memory, titleOf, onShow }) => {
  const report = load.reading?.report;
  const all = report && sumOf(report.sessions);
  const top = report?.sessions[0];
  const program = top && mainProgram(top);
  return (
    <div data-load-header style={{ padding: '4px 10px 5px', borderBottom: `1px solid ${LINE.default}`, fontSize: FONT.sm, color: TEXT.secondary, fontVariantNumeric: 'tabular-nums' }}>
      {/* One line whatever is in it: the rows below must not move while it changes. */}
      <div style={{ display: 'flex', gap: '12px', whiteSpace: 'nowrap', alignItems: 'baseline' }}>
        {!report || !all ? (
          <span>{load.error ? '' : 'Measuring for two seconds…'}</span>
        ) : (
          <>
            <span style={{ flexShrink: 0 }} data-tip="CPU and memory of every running session with all it started. 100% is one core. Read every few seconds while this is on screen; one reading takes 0.1 to 0.3 s of CPU.">
              Sessions <span style={{ color: TEXT.primary }}>{percent(all.cpu)} · {size(all.rssKb)}</span>
            </span>
            <span style={{ flexShrink: 0 }} data-tip={restTip(report)}>
              everything else <span style={{ color: TEXT.primary }}>{percent(report.rest.cpu)}</span>
            </span>
            <span style={{ flexShrink: 0 }} data-tip="How many programs want to run at once, on average over the last minute (macOS's load average), and how many cores there are for them">
              load {Math.round(load.reading?.loadAverage ?? 0)} on {load.reading?.cores} cores
            </span>
            {top && isHeavy(top) && (
              // In a narrow window the title is cut, never the figure.
              <span style={{ minWidth: 0, display: 'flex', gap: '4px', alignItems: 'baseline' }}>
                <span>most:</span>
                <Button tip="Go to its row" onClick={() => onShow(top.pid)}>{titleOf(top.sessionId)}</Button>
                <span style={{ flexShrink: 0 }}>
                  <span style={{ color: STATE.warn.text }}>{percent(top.cpu)}</span>
                  {program ? `, ${program}` : ''}
                </span>
              </span>
            )}
          </>
        )}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: '10px', flexShrink: 0 }}>
          {load.heaviestFirst && !!load.order && (
            <Button tip="The rows stay where they are while the figures change; this sorts them again" onClick={load.sortNow}>sort again</Button>
          )}
          <Button
            tip={load.heaviestFirst ? 'Back to the newest first' : 'The session that uses the most CPU at the top'}
            onClick={() => load.setHeaviestFirst(!load.heaviestFirst)}
          >
            {load.heaviestFirst ? 'newest first' : 'heaviest first'}
          </Button>
        </span>
      </div>
      <TightLine state={memory} titleOf={titleOf} onShow={onShow} />
      <PausedLines state={memory} titleOf={titleOf} />
      {load.newPrograms !== null && (
        // A line of its own: the one above has no room for it in a window of the usual width.
        <div
          data-tip="An estimate: how far macOS's process numbers moved between two looks. Most of them are gone before a look can show whose they are"
          style={{ marginTop: '3px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
        >
          <span style={load.newPrograms >= MANY_NEW ? { color: STATE.warn.text } : undefined}>{newProgramsText(load.newPrograms)}</span>
          {load.newPrograms >= MANY_NEW ? ': their starts alone slow the Mac down' : ''}
        </div>
      )}
      {load.leftBehind.slice(0, 3).map((l) => (
        <div key={l.sessionId} data-tip={leftTip(l)} style={{ display: 'flex', gap: '8px', alignItems: 'baseline', marginTop: '3px', whiteSpace: 'nowrap', overflow: 'hidden' }}>
          <span style={{ color: STATE.warn.text, border: `1px solid ${STATE.warn.line}`, borderRadius: RADIUS.chip, padding: '0 4px', fontSize: FONT.xs, flexShrink: 0 }}>left behind</span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {`${l.programs[0].name}${l.processes > 1 ? ` and ${l.processes - 1} more` : ''} · ${percent(l.cpu)} · ${size(l.rssKb)} · started by “${titleOf(l.sessionId)}”, which does not run now`}
          </span>
        </div>
      ))}
      {load.error && <div style={{ color: STATE.danger.text, marginTop: '3px' }}>{`Could not measure: ${load.error}.${report ? ' The figures are from the last time.' : ''}`}</div>}
    </div>
  );
};
