/** The lines above the rows of "Waiting for you": the count, what is folded, and the way out. */
import { CSSProperties, FC, ReactNode } from 'react';

import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import type { WaitingViewState } from './use-waiting-view';

const link: CSSProperties = { background: 'none', border: 'none', padding: 0, color: HINT_TEXT_COLOR, fontSize: FONT.sm, cursor: 'pointer', textDecoration: 'underline' };

/** The search box keeps the focus. */
const Button: FC<{ onClick: () => void; children: ReactNode; label?: string; tip?: string }> = ({ onClick, children, label, tip }) => (
  <button type="button" tabIndex={-1} aria-label={label} data-tip={tip} onMouseDown={(e) => e.preventDefault()} onClick={onClick} style={link}>
    {children}
  </button>
);

export const WaitingHeader: FC<{ waiting: WaitingViewState; onDecide: () => void }> = ({ waiting, onDecide }) => {
  const { view, folds, setFolds } = waiting;
  return (
    <div
      data-waiting-header
      style={{ position: 'sticky', top: 0, zIndex: 2, background: SURFACE.list, borderBottom: `1px solid ${LINE.default}`, padding: '6px 10px', fontSize: FONT.sm, color: TEXT.secondary }}
    >
      <div style={{ display: 'flex', gap: '10px', alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ color: TEXT.primary, fontWeight: 600 }}>Waiting for you</span>
        <span>
          {waiting.loading
            ? 'looking…'
            : waiting.searching
              ? `searching all ${view?.shown.length ?? 0}, the folded ones too`
              : `${view?.shown.filter((i) => !i.putAway).length ?? 0} listed`}
          {waiting.checkedAt > 0 && ` · checked ${new Date(waiting.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
          {waiting.scanning && !waiting.loading && ' · looking again…'}
        </span>
        {!!view?.old && !waiting.searching && (
          <Button tip="Asked more than 2 days ago, or stopped by a usage limit that ended more than a day ago" onClick={() => setFolds({ ...folds, old: !folds.old })}>
            {`${folds.old ? 'fold' : 'show'} ${view.old} older`}
          </Button>
        )}
        {!!view?.away && !waiting.searching && <Button onClick={() => setFolds({ ...folds, away: !folds.away })}>{`${folds.away ? 'fold' : 'show'} ${view.away} put away`}</Button>}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: '10px' }}>
          {!waiting.searching && !!view?.shown.length && <span style={{ color: HINT_TEXT_COLOR }}>↑↓ then r answers, d puts away</span>}
          {!!view?.shown.length && (
            <Button onClick={onDecide} tip="Each session as a card: read, answer, and the next one comes (a on a row picked with ↑↓)">One at a time</Button>
          )}
          <Button onClick={waiting.refresh}>Look again</Button>
          <Button onClick={waiting.leave} label="Leave Waiting for you">✕</Button>
        </span>
      </div>
      {view?.limits.map((l) => (
        <div key={l.account} style={{ display: 'flex', gap: '8px', alignItems: 'baseline', marginTop: '3px' }}>
          <span style={{ color: STATE.warn.text, border: `1px solid ${STATE.warn.line}`, borderRadius: RADIUS.chip, padding: '0 4px', fontSize: FONT.xs, whiteSpace: 'nowrap', flexShrink: 0 }}>{l.over ? 'limit over' : 'usage limit'}</span>
          <span data-tip={l.text} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
            {`${l.account}: ${l.reset ? `${l.reset} · ` : ''}${l.count} session${l.count === 1 ? '' : 's'} stopped${l.over ? ' and waiting for a word from you' : ''}${l.reset ? '' : ` · ${l.text}`}`}
          </span>
          {!waiting.searching && <Button
            onClick={() => {
              const next = new Set(folds.limits);
              if (l.open) next.delete(l.account);
              else next.add(l.account);
              setFolds({ ...folds, limits: next });
            }}
          >
            {l.open ? 'fold' : 'show'}
          </Button>}
        </div>
      ))}
      {waiting.warnings.length > 0 && (
        <div style={{ color: STATE.warn.text, marginTop: '3px' }} data-tip={waiting.warnings.join('\n')}>
          {`Not everything could be looked at: ${waiting.warnings[0]}${waiting.warnings.length > 1 ? ` (and ${waiting.warnings.length - 1} more)` : ''}`}
        </div>
      )}
      {waiting.note && <div style={{ color: STATE.danger.text, marginTop: '3px' }}>{waiting.note}</div>}
      {waiting.error && <div style={{ color: STATE.danger.text, marginTop: '3px' }}>{`Could not look: ${waiting.error}.${waiting.checkedAt ? ' The list below is from the last time.' : ''}`}</div>}
    </div>
  );
};
