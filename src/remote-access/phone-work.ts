/**
 * The background work of a session, as the phone page shows it. What must not
 * leave the Mac is dropped here, as in phone-items.ts: what a command printed,
 * what an agent said or searched for and where (`brief` has neither), the
 * paths of files (a phone cannot open them), pages that only this Mac can
 * reach. Pure.
 */
import { isLocalPage } from '../cli/handed-over';
import type { SessionWork } from '../session-work-service';
import { nameOf, stateOf, workCounts } from '../session-work/work-words';

export interface PhoneWork {
  /** "2 running, 12 finished" */
  summary: string;
  /** What runs first, then the newest. The page adds the times in the phone's own clock. */
  rows: { id: string; what: string; word: string; at: number | null; more: string; running: boolean; last: string }[];
  links: { label: string; url: string }[];
}

const MAX_ROWS = 30;
const MAX_LINKS = 12;

export const phoneWork = ({ work, handed }: SessionWork): PhoneWork | null => {
  const links = handed
    .filter((h) => h.kind !== 'path' && h.target.startsWith('https://') && !isLocalPage(h.target))
    .slice(0, MAX_LINKS)
    .map((h) => ({ label: [nameOf(h.target), h.about].filter(Boolean).join(' · '), url: h.target }));
  if (!work.length && !links.length) return null;
  const { running, rest } = workCounts(work);
  return {
    summary: [running, rest].filter(Boolean).join(', '),
    rows: work.slice(0, MAX_ROWS).map((w) => ({
      id: w.id,
      what: w.what || w.id,
      ...stateOf(w),
      running: w.state === 'running' || w.state === 'waiting',
      last: w.last?.brief ?? '',
    })),
    links,
  };
};
