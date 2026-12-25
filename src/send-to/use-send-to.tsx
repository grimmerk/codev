/** "To…": the picker, and what happens when a session is chosen. switcher-ui.tsx calls it once. */
import { ReactNode, useState } from 'react';

import { countUse } from '../count-use';
import { pastedText } from '../pasted-text';
import { addItem } from '../quote-reply/quote-draft';
import { draftNotes, replyDrafts } from '../reply-drafts';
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
    // Words of another session, however they got there: a long text keeps
    // Claude Code's mark for text from somewhere else (pasted-text.ts).
    pastedText.add(target.sessionId, text);
    replyDrafts.set(target.sessionId, addItem(replyDrafts.get(target.sessionId), fromSession(source, text)).text);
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
