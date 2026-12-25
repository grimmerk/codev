/** The lines above the rows of "Since you were away": since when, the sum, the pull requests, and the way out. */
import { CSSProperties, FC, ReactNode, useState } from 'react';

import { ageText, clockText } from '../cli/now';
import { FONT, HINT_TEXT_COLOR, LINE, STATE, SURFACE, TEXT } from '../ui-tokens';
import { AwayPull, changeWords, isGood, isTrouble, standWords, summaryWords } from './away-view';
import { AwayViewState, CHOICES } from './use-away-view';

const link: CSSProperties = { background: 'none', border: 'none', padding: 0, color: HINT_TEXT_COLOR, fontSize: FONT.sm, cursor: 'pointer', textDecoration: 'underline' };

/** The search box keeps the focus. */
const Button: FC<{ onClick: () => void; children: ReactNode; label?: string; tip?: string; on?: boolean }> = ({ onClick, children, label, tip, on }) => (
  <button
    type="button"
    tabIndex={-1}
    aria-label={label}
    aria-pressed={on}
    data-tip={tip}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    style={on ? { ...link, color: TEXT.primary, textDecoration: 'none', cursor: 'default' } : link}
  >
    {children}
  </button>
);

/** More than these fold: the sessions are what this list is for. */
const PULL_LINES = 4;

const PullLine: FC<{ pull: AwayPull; open: (url: string) => void }> = ({ pull, open }) => {
  const words = [...changeWords(pull), ...standWords(pull)];
  return (
    <div
      role="button"
      tabIndex={-1}
      data-away-pull
      data-tip={`${pull.title}\n${pull.url}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => open(pull.url)}
      style={{ display: 'flex', gap: '8px', cursor: 'pointer', whiteSpace: 'nowrap', marginTop: '2px' }}
    >
      <span style={{ color: TEXT.muted, flexShrink: 0 }}>{`${pull.repo.split('/').pop()}#${pull.number}`}</span>
      {words.map((w) => (
        <span key={w} style={{ color: isTrouble(w) ? STATE.danger.text : isGood(w) ? STATE.live.text : TEXT.hint, flexShrink: 0 }}>{w}</span>
      ))}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{pull.title}</span>
    </div>
  );
};

export const AwayHeader: FC<{ away: AwayViewState; showWaiting: () => void; openUrl: (url: string) => void }> = ({ away, showWaiting, openUrl }) => {
  const [allPulls, setAllPulls] = useState(false);
  const { view, report } = away;
  const at = report ? Date.parse(report.at) : 0;
  const from = report ? Date.parse(report.since) : 0;
  const pulls = view?.pulls ?? [];
  const sum = report && view ? summaryWords(report, view) : '';
  return (
    // `contents`: the first line stays in place while the rows scroll. The rest
    // scrolls away with them: it can be higher than the list leaves room for.
    <div data-away-header style={{ display: 'contents' }}>
      <div style={{ position: 'sticky', top: 0, zIndex: 2, background: SURFACE.list, padding: '6px 10px 3px', fontSize: FONT.sm, color: TEXT.secondary, display: 'flex', gap: '10px', alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ color: TEXT.primary, fontWeight: 600 }}>Since you were away</span>
        <span
          data-tip={report?.sinceWhy === 'last-break' ? 'Your last message, in any session, before your last break of half an hour or more. It stays the same while you work through this list' : undefined}
        >
          {report ? `${clockText(from, at)} · ${ageText(at - from)} · looked at ${clockText(at, at)}` : away.loading ? 'reading…' : ''}
          {away.scanning && report && (away.pulls ? ' · looking again…' : ' · asking GitHub…')}
        </span>
        {CHOICES.map((c) => (
          <Button key={c.label} on={away.since === c.since} onClick={() => away.choose(c.since)} tip={`What happened since ${c.since ? `${c.label} ago` : 'your last break'}`}>
            {c.label}
          </Button>
        ))}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: '10px' }}>
          <Button onClick={away.refresh}>Look again</Button>
          <Button onClick={away.leave} label="Leave Since you were away">✕</Button>
        </span>
      </div>
      <div style={{ borderBottom: `1px solid ${LINE.default}`, padding: '0 10px 6px', fontSize: FONT.sm, color: TEXT.secondary }}>
      {(!!sum || !!view?.seen || !!view?.earlier) && (
        <div style={{ display: 'flex', gap: '10px', alignItems: 'baseline', marginTop: '3px', flexWrap: 'wrap' }}>
          {sum && <span style={{ color: TEXT.body }}>{sum}</span>}
          {!!view?.seen && !away.searching && (
            <Button tip="You have written in these since you came back, or after the last thing they did" onClick={() => away.setShowSeen(!away.showSeen)}>{`${away.showSeen ? 'fold' : 'show'} ${view.seen} you have been in`}</Button>
          )}
          {!!view?.earlier && <Button tip="They asked, or stopped, before this time" onClick={showWaiting}>{`${view.earlier} waiting from before`}</Button>}
        </div>
      )}
      {(allPulls ? pulls : pulls.slice(0, PULL_LINES)).map((p) => <PullLine key={p.url} pull={p} open={openUrl} />)}
      {pulls.length > PULL_LINES && <Button onClick={() => setAllPulls(!allPulls)}>{allPulls ? 'fold the pull requests' : `${pulls.length - PULL_LINES} more pull requests`}</Button>}
      {away.pullsError && <div style={{ color: STATE.warn.text, marginTop: '3px' }}>{`Pull requests not known: ${away.pullsError}.${away.pullsFrom ? ` What is shown of them is from ${clockText(away.pullsFrom, Date.now())}.` : ''}`}</div>}
      {away.warnings.length > 0 && (
        <div style={{ color: STATE.warn.text, marginTop: '3px' }} data-tip={away.warnings.join('\n')}>
          {`Not everything could be read: ${away.warnings[0]}${away.warnings.length > 1 ? ` (and ${away.warnings.length - 1} more)` : ''}`}
        </div>
      )}
      {away.error && <div style={{ color: STATE.danger.text, marginTop: '3px' }}>{`Could not look: ${away.error}.${report ? ' The list below is from the last time.' : ''}`}</div>}
      </div>
    </div>
  );
};

/** Over the first row of a section. */
export const AwayHeading: FC<{ label: string; count: number }> = ({ label, count }) => (
  <div data-away-section style={{ color: TEXT.hint, fontSize: FONT.xs, padding: '7px 12px 2px' }}>{`${label} · ${count}`}</div>
);
