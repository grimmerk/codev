/** "To…": the picker, and what happens when a session is chosen. switcher-ui.tsx calls it once. */
import { ReactNode, useState } from 'react';

import { countUse } from '../count-use';
import { addItem, withQuotes } from '../quote-reply/quote-draft';
import { draftNotes, replyDrafts } from '../reply-drafts';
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
    const next = addItem(draft, fromSession(source, text)).text;
    // Words of another session: a longer text keeps Claude Code's mark for
    // text from somewhere else. So does the whole of a draft of unknown making.
    const written = draft ? writtenText.get(box) : { text: '', foreign: [] };
    writtenText.set(box, written.text === draft ? withQuotes(written, next, 0, text) : { text: next, foreign: [[0, next.length]] });
    replyDrafts.set(box, next);
    draftNotes.set(target.sessionId, accountNote(source.accountLabel, target.accountLabel) ?? '');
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
