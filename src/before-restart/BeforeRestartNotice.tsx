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
/** With the day in front when it is not today. */
const when = (t: number, now: number): string => {
  const d = new Date(t);
  return d.toDateString() === new Date(now).toDateString() ? clock(t) : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock(t)}`;
};

export const BeforeRestartNotice: FC<{ offer: BeforeRestart; reopen: () => void; look: () => void; dismiss: () => void; now?: number }> = ({ offer, reopen, look, dismiss, now = Date.now() }) => {
  const { list, missing, bootAt } = offer;
  const n = missing.length;
  return (
    <div data-before-restart style={{ margin: '4px 15px 0', display: 'flex', gap: '10px', alignItems: 'baseline', flexWrap: 'wrap', color: TEXT.secondary, fontSize: FONT.sm }}>
      <span data-tip="From CodeV's automatic backups: written when the running sessions change, so an older one is still right when nothing changed. What you closed yourself before the restart is offered too">
        {`${list.members.length} session${list.members.length === 1 ? ' was' : 's were'} running at the backup of ${when(Date.parse(list.createdAt), now)}, before this Mac restarted (${when(bootAt, now)})`}
        {n < list.members.length ? `; ${n} not opened since` : ''}
      </span>
      <Button onClick={reopen} color={ACCENT.text} tip={`Resumes ${n === 1 ? 'it' : `all ${n}`} under the account of each, one every 0.7 s; background sessions in the background. A stopped /loop is not restarted`}>
        {`Reopen ${n}`}
      </Button>
      <Button onClick={look} tip="Shows them as a list, to pick from">Pick</Button>
      <Button onClick={dismiss} label="Do not offer them again" tip="Not again for this restart; the backup stays under Saved lists">✕</Button>
    </div>
  );
};
