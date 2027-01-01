/**
 * Above the reply box of a conversation: what the session has running in the
 * background, and what it handed over in the last day
 * (docs/session-work-design.md). One quiet line with two parts, each of which
 * opens its list. Nothing here moves, and nothing is there when there is
 * nothing to say.
 */
import { FC } from 'react';

import type { HandedItem, SessionWork as Work, ShownWork } from '../session-work-service';
import { clockTime } from '../cli/turn-lines';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import type { WorkList } from './use-session-work';
import { lastWords, nameOf, stateWords, tookWords, workCounts } from './work-words';

const oneLine = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } as const;
const plain = { background: 'transparent', border: 'none', padding: '1px 0', fontFamily: 'inherit', fontSize: FONT.sm, textAlign: 'left', cursor: 'pointer' } as const;
const list = { listStyle: 'none', margin: '2px 0 3px', padding: '2px 0', overflowY: 'auto', background: SURFACE.list, borderRadius: RADIUS.control } as const;

const COLOR: Record<ShownWork['state'], string> = {
  running: STATE.working.text,
  waiting: STATE.working.text,
  finished: TEXT.secondary,
  failed: STATE.danger.text,
  stopped: HINT_TEXT_COLOR,
  unknown: HINT_TEXT_COLOR,
};

const KINDS = { agent: 'agent', command: 'command' } as const;

/** Which of the results ⌥⌘1 to ⌥⌘9 means, from 0; null for another key. By the key's place: with ⌥ it types another sign. */
export const handedKey = (e: { metaKey: boolean; altKey: boolean; ctrlKey: boolean; shiftKey: boolean; code: string }): number | null =>
  e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code) ? Number(e.code.slice(5)) - 1 : null;

// A press here must not take the focus out of the reply box.
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

const WorkRow: FC<{ item: ShownWork }> = ({ item }) => {
  const last = lastWords(item);
  const what = item.what || item.id;
  return (
    <li onMouseDown={keepFocus} style={{ padding: '2px 8px' }} title={[what, stateWords(item), tookWords(item), last && `Last: ${last}`].filter(Boolean).join('\n')}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
        <span style={{ color: HINT_TEXT_COLOR, width: '56px', flexShrink: 0 }}>{KINDS[item.kind]}</span>
        <span style={{ flex: 1, minWidth: 0, color: item.state === 'running' || item.state === 'waiting' ? TEXT.primary : TEXT.secondary, ...oneLine }}>{what}</span>
        <span style={{ color: COLOR[item.state], flexShrink: 0, maxWidth: '55%', ...oneLine }}>{stateWords(item)}</span>
      </div>
      {last && <div style={{ padding: '0 0 1px 64px', color: HINT_TEXT_COLOR, ...oneLine }}>{last}</div>}
    </li>
  );
};

const HandedRow: FC<{ item: HandedItem; n: number; onOpen: (item: HandedItem) => void }> = ({ item, n, onOpen }) => {
  const key = n <= 9 ? ` (⌥⌘${n})` : '';
  return (
    <li>
      <button
        onMouseDown={keepFocus}
        onClick={() => onOpen(item)}
        title={`${item.target}\n${item.click === 'open' ? 'Opens it' : 'Shows it in the Finder: a program, a script, or nothing CodeV knows as a document'}${key}`}
        style={{ ...plain, width: '100%', display: 'flex', alignItems: 'baseline', gap: '8px', padding: '2px 8px' }}
      >
        <span style={{ color: HINT_TEXT_COLOR, width: '14px', flexShrink: 0, textAlign: 'right' }}>{n <= 9 ? n : ''}</span>
        <span style={{ color: STATE.info.text, maxWidth: '60%', flexShrink: 0, ...oneLine }}>{nameOf(item.target)}</span>
        <span style={{ flex: 1, minWidth: 0, color: TEXT.secondary, ...oneLine }}>{item.about}</span>
        <span style={{ color: HINT_TEXT_COLOR, flexShrink: 0 }}>
          {item.click === 'show' ? 'in the Finder · ' : ''}
          {clockTime(new Date(item.at).toISOString())}
        </span>
      </button>
    </li>
  );
};

export const SessionWork: FC<{
  now: Work;
  open: Record<WorkList, boolean>;
  onFold: (list: WorkList) => void;
  onOpen: (item: HandedItem) => void;
}> = ({ now, open, onFold, onOpen }) => {
  const { work, handed, partial, more } = now;
  if (!work.length && !handed.length) return null;
  const counts = workCounts(work);
  // Both at once share the room, or a small window has none left for the reply box.
  const height = open.work && work.length && open.handed && handed.length ? '16vh' : '26vh';
  return (
    <div data-session-work style={{ borderTop: `1px solid ${LINE.subtle}`, padding: '3px 10px', fontSize: FONT.sm, color: TEXT.secondary }}>
      <div style={{ display: 'flex', gap: '16px' }}>
        {work.length > 0 && (
          <button aria-expanded={open.work} onMouseDown={keepFocus} onClick={() => onFold('work')} title="The agents and commands this session ran in the background in the last day" style={{ ...plain, color: TEXT.secondary, minWidth: 0, ...oneLine }}>
            {open.work ? '▾' : '▸'} Work: {counts.running && <span style={{ color: STATE.working.text }}>{counts.running}</span>}
            {counts.running && counts.rest && ', '}
            {counts.rest}
          </button>
        )}
        {handed.length > 0 && (
          <button aria-expanded={open.handed} onMouseDown={keepFocus} onClick={() => onFold('handed')} title="Files, folders and links that its replies of the last day name as results" style={{ ...plain, color: TEXT.secondary, minWidth: 0, ...oneLine }}>
            {open.handed ? '▾' : '▸'} Handed over: {handed.length}
            {more && '+'}
            {!open.handed && <span style={{ color: HINT_TEXT_COLOR }}> · {nameOf(handed[0].target)}</span>}
          </button>
        )}
      </div>
      {open.work && work.length > 0 && (
        <ul style={{ ...list, maxHeight: height }}>
          {work.map((w) => (
            <WorkRow key={w.id} item={w} />
          ))}
          {partial && <li style={{ padding: '2px 8px', color: HINT_TEXT_COLOR }}>This was a long day: what is older was not read.</li>}
        </ul>
      )}
      {open.handed && handed.length > 0 && (
        <ul style={{ ...list, maxHeight: height }}>
          {handed.map((h, i) => (
            <HandedRow key={h.target} item={h} n={i + 1} onOpen={onOpen} />
          ))}
          {more && <li style={{ padding: '2px 8px', color: HINT_TEXT_COLOR }}>The newest ones. Its replies named more.</li>}
        </ul>
      )}
    </div>
  );
};
