/** "To…": the picker, and what happens when a session is chosen. switcher-ui.tsx calls it once. */
import { ReactNode, useState } from 'react';

import { countUse } from '../count-use';
import { addItem, withQuotes } from '../quote-reply/quote-draft';
import { draftNotes, replyDrafts, sendsInFlight } from '../reply-drafts';
import { writtenText } from '../written-text';
import { accountNote, fromSession, readRecent, rememberRecent, SendToSource, SendToTarget } from './send-to';
import { SessionPicker } from './SessionPicker';

export const useSendTo = (host: {
  /** Asked when the picker opens; it keeps that list, so rows do not move under the pointer. */
  targets: () => SendToTarget[];
  showAccounts: boolean;
  /** Show the session with its reply box, the keys in it. */
  goTo: (target: SendToTarget) => void;
  /** Nothing was chosen: the keys go back to where they were. */
  restoreFocus: () => void;
}): {
  isOpen: boolean;
  start: (text: string, source: SendToSource) => void;
  layer: ReactNode;
} => {
  const [open, setOpen] = useState<{ text: string; source: SendToSource; targets: SendToTarget[]; recent: string[] } | null>(null);
  const choose = (target: SendToTarget) => {
    if (!open) return;
    const { text, source } = open;
    setOpen(null);
    const box = target.sessionId;
    const draft = replyDrafts.get(box);
    // A reply that is on its way still stands in the draft: this is the next one.
    const onWay = sendsInFlight.get(box)?.text;
    const from = onWay && draft.startsWith(onWay) ? onWay.length + 1 : 0;
    const next = `${from ? `${onWay}\n` : ''}${addItem(draft.slice(from), fromSession(source, text)).text}`;
    // Words of another session: a longer text keeps Claude Code's mark for
    // text from somewhere else. So does the whole of a draft of unknown making.
    const written = draft ? writtenText.get(box) : { text: '', foreign: [] };
    writtenText.set(box, written.text === draft ? withQuotes(written, next, from, text) : { text: next, foreign: [[0, next.length]] });
    replyDrafts.set(box, next);
    // What was said about the rest of the draft still holds.
    const said = draft ? draftNotes.get(box) : '';
    const note = accountNote(source.accountLabel, target.accountLabel);
    draftNotes.set(box, note && !said.includes(note) ? `${said} ${note}`.trim() : said);
    rememberRecent(window.localStorage, target.sessionId);
    countUse('quote.handover');
    host.goTo(target);
  };
  return {
    isOpen: !!open,
    start: (text, source) => setOpen({ text, source, targets: host.targets(), recent: readRecent(window.localStorage) }),
    layer: open && (
      <SessionPicker
        source={open.source}
        text={open.text}
        targets={open.targets}
        recent={open.recent}
        showAccounts={host.showAccounts}
        onChoose={choose}
        onClose={() => {
          setOpen(null);
          setTimeout(host.restoreFocus, 0);
        }}
      />
    ),
  };
};
