/**
 * Under the title of a row in "Since you were away". First what was recorded
 * (tests, commits, pull requests), then the session's own words, set apart:
 * they are a claim.
 */
import { CSSProperties, FC } from 'react';

import { ageText } from '../cli/now';
import { FONT, STATE, TEXT } from '../ui-tokens';
import { AwayItem, AwayPull, isGood, isTrouble, rowFacts } from './away-view';

const line: CSSProperties = { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', marginTop: '1px', fontSize: FONT.sm };
const block: CSSProperties = { ...line, whiteSpace: 'normal', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' };

const askLabel = ({ asks, section }: AwayItem): string =>
  asks?.kind === 'usage-limit' ? 'usage limit' : asks?.kind === 'cut-off' ? 'cut off in a turn' : section === 'stopped' ? 'error' : asks?.recap ? 'asks, says its recap' : 'asks';

export const AwayRowLines: FC<{ item: AwayItem; pulls: AwayPull[] | null; now?: number }> = ({ item, pulls, now = Date.now() }) => {
  const facts = rowFacts(item, pulls);
  const says = item.facts?.says;
  const when = item.time ? `${item.section === 'working' ? 'last turn ended ' : ''}${ageText(now - item.time)} ago` : '';
  // A turn that runs has no end yet: only one that ended before it has a time.
  const time = item.section === 'working' && !item.facts?.lastTurnEnd ? '' : when;
  return (
    <>
      {item.asks && (
        <div data-away-asks style={block}>
          <span style={{ color: item.section === 'stopped' ? STATE.danger.text : STATE.attention.text }}>{askLabel(item)}</span>
          <span style={{ color: TEXT.primary }}>{'  '}{item.asks.text}</span>
        </div>
      )}
      {(!!time || facts.length > 0) && (
        <div data-away-facts style={line}>
          <span style={{ color: TEXT.hint }}>{time}</span>
          {facts.map((f, n) => (
            <span key={f}>
              {(n > 0 || !!time) && <span style={{ color: TEXT.hint }}> · </span>}
              <span style={{ color: isTrouble(f) ? STATE.danger.text : isGood(f) ? STATE.live.text : TEXT.muted }}>{f}</span>
            </span>
          ))}
        </div>
      )}
      {says && !item.asks && (
        <div data-away-says style={block} data-tip={says.text}>
          <span style={{ color: TEXT.hint }}>{says.recap ? 'recap, its own words: ' : 'says: '}</span>
          <span style={{ color: TEXT.secondary, fontStyle: 'italic' }}>{says.text}</span>
        </div>
      )}
    </>
  );
};
