/** Above the rows of the Sessions tab: that memory runs short, and what is paused. */
import type { CSSProperties, FC, ReactNode } from 'react';

import { INCOMPLETE, PAUSE_MEANS, programs } from '../cli/session-pause';
import { HINT_TEXT_COLOR, STATE, TEXT } from '../ui-tokens';
import { minutes, NOT_FROM_HERE, pausedLine, pausedNames, roughSize, swapText } from './memory';
import type { MemoryState } from './use-memory';

const link: CSSProperties = { background: 'none', border: 'none', padding: 0, color: HINT_TEXT_COLOR, font: 'inherit', cursor: 'pointer', textDecoration: 'underline', flexShrink: 0, whiteSpace: 'nowrap' };
const line: CSSProperties = { display: 'flex', gap: '4px', alignItems: 'baseline', marginTop: '3px', whiteSpace: 'nowrap', overflow: 'hidden', color: TEXT.secondary };
/** In a narrow window the title is cut, never the button. */
const cut: CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' };

/** The search box keeps the focus. */
const Button: FC<{ onClick: () => void; children: ReactNode; tip: string; style?: CSSProperties }> = ({ onClick, children, tip, style = link }) => (
  <button type="button" tabIndex={-1} data-tip={tip} onMouseDown={(e) => e.preventDefault()} onClick={onClick} style={style}>
    {children}
  </button>
);

const pauseTip = (count: number, kb: number): string =>
  [`Stops ${programs(count)} (${roughSize(kb)}) that this session started, until you continue them. Its claude process and small helpers go on.`, ...PAUSE_MEANS].join('\n');

/** Only while `stats` is on: nothing looks at the memory for the window otherwise. */
export const TightLine: FC<{ state: MemoryState; titleOf: (sessionId: string) => string; onShow: (pid: number) => void }> = ({ state, titleOf, onShow }) => {
  const { memory, users } = state;
  if (!memory) return null;
  const user = users?.users[0];
  const title = user?.sessionId && titleOf(user.sessionId);
  const { pid, sessionId, pausable } = user ?? {};
  return (
    <div data-memory-tight style={line}>
      <span
        style={{ color: STATE.warn.text, flexShrink: 0 }}
        data-tip="macOS has moved this much out of the memory to the disk. From about half of the memory’s size on everything gets slow, and in the end the Mac can freeze"
      >
        Memory nearly full: {swapText(memory)}.
      </span>
      {user && (
        <>
          {title && pid !== undefined ? <Button tip="Go to its row" onClick={() => onShow(pid)} style={{ ...link, ...cut, flexShrink: 1 }}>{`“${title}”`}</Button> : <span style={cut}>{title ? `“${title}”, which does not run now,` : `${user.within ? `In ${user.within}: ` : ''}${user.name}`}</span>}
          <span style={{ flexShrink: 0 }}>{`uses ${users?.memoryIs === 'resident' ? 'at least ' : ''}${roughSize(user.rssKb)}`}</span>
          {user.within && (
            <span style={cut} data-tip={`A session can have started it, or you: in ${user.within} nothing tells them apart, and a pause would stop what others run there`}>{`· ${NOT_FROM_HERE}`}</span>
          )}
          {users?.incomplete && <span style={cut}>{`(${INCOMPLETE})`}</span>}
          {pid !== undefined && sessionId && !!pausable?.programs && !state.isPaused(pid) && (
            <>
              <span>·</span>
              {state.busy === pid ? (
                <span>pausing…</span>
              ) : (
                <Button tip={pauseTip(pausable.programs, pausable.rssKb)} onClick={() => state.pause(pid, sessionId)}>{`pause its ${programs(pausable.programs)}`}</Button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};

/** In every scope of the tab for as long as something is paused: it must not be forgotten. */
export const PausedLines: FC<{ state: MemoryState; titleOf: (sessionId: string) => string }> = ({ state, titleOf }) => (
  <>
    {state.paused.map((r) => ({ r, line: pausedLine(r, titleOf) })).map(({ r, line: text }) => (
      <div key={`${r.sessionPid} ${r.sessionStart}`} data-paused style={line} data-tip={[pausedNames(r), ...PAUSE_MEANS].join('\n')}>
        <span style={{ color: STATE.warn.text, flexShrink: 0 }}>{text.since ? `${text.since} ${minutes(state.now - r.pausedAt)}:` : 'Pausing:'}</span>
        <span style={cut}>{text.what}</span>
        <span>·</span>
        {state.busy === r.sessionPid ? <span>continuing…</span> : <Button tip="Lets them go on where they were stopped" onClick={() => state.unpause(r)}>continue</Button>}
      </div>
    ))}
    {state.problem && <div style={{ ...line, color: STATE.danger.text }}>{`Paused programs: ${state.problem}`}</div>}
  </>
);
