/** The line after a restart: how many sessions were running before it, and one press to have them back. */
import { CSSProperties, FC, ReactNode } from 'react';

import { ACCENT, FONT, HINT_TEXT_COLOR, TEXT } from '../ui-tokens';
import type { BeforeRestart } from './use-before-restart';

const link: CSSProperties = { background: 'none', border: 'none', padding: 0, fontSize: FONT.sm, cursor: 'pointer', textDecoration: 'underline' };

const Button: FC<{ onClick: () => void; children: ReactNode; color?: string; tip?: string; label?: string }> = ({ onClick, children, color = HINT_TEXT_COLOR, tip, label }) => (
  <button type="button" tabIndex={-1} aria-label={label} data-tip={tip} onMouseDown={(e) => e.preventDefault()} onClick={onClick} style={{ ...link, color }}>
    {children}
  </button>
);

const two = (n: number): string => String(n).padStart(2, '0');
/** `09:12`, whatever the language of the Mac: the sentence around it is English. */
const clock = (t: number): string => `${two(new Date(t).getHours())}:${two(new Date(t).getMinutes())}`;

export const BeforeRestartNotice: FC<{ offer: BeforeRestart; reopen: () => void; look: () => void; dismiss: () => void }> = ({ offer, reopen, look, dismiss }) => {
  const { list, missing, bootAt } = offer;
  const n = missing.length;
  return (
    <div data-before-restart style={{ margin: '4px 15px 0', display: 'flex', gap: '10px', alignItems: 'baseline', flexWrap: 'wrap', color: TEXT.secondary, fontSize: FONT.sm }}>
      <span data-tip={`From the automatic backup of ${new Date(list.createdAt).toLocaleString()}`}>
        {`${list.members.length} session${list.members.length === 1 ? ' was' : 's were'} running before this Mac restarted at ${clock(bootAt)}`}
        {n < list.members.length ? `, ${n} of them not open yet` : ''}
      </span>
      <Button onClick={reopen} color={ACCENT.text} tip={`Resumes ${n === 1 ? 'it' : `all ${n}`} under the account of each, one every 0.7 s; background sessions in the background. A stopped /loop is not restarted`}>
        {`Reopen ${n}`}
      </Button>
      <Button onClick={look} tip="Shows them as a list, to pick from">Pick</Button>
      <Button onClick={dismiss} label="Do not offer them again" tip="Not again for this restart; the backup stays under Saved lists">✕</Button>
    </div>
  );
};
