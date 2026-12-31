/**
 * Two facts that `deliverReply` (session-reply.ts) needs from Claude Code's
 * own files. Apart from session-reply-deps.ts, which loads half the app.
 */
import * as fs from 'fs';

import { IdentityAccount, locateTranscript } from './cli/session-identity';
import { readRegistrations } from './cli/session-self';
import type { LiveSession } from './live-sessions';
import type { ProcessSays } from './session-reply';

/** Claude Code writes the file anew at each change: one look can fall into that. */
const AGAIN_MS = 40;

/** What the process says of itself in `sessions/<pid>.json`; null when it says nothing that can be relied on. */
export const processSays = async (accounts: readonly IdentityAccount[], proc: LiveSession): Promise<ProcessSays | null> => {
  // `registered`: the live join has just matched the file to this process by
  // its start time. Without that, a file with this pid can be a dead one's.
  const account = proc.registered && accounts.find((a) => a.label === proc.accountLabel);
  if (!account) return null;
  let says = readRegistrations([account], proc.pid)[0];
  if (!says) {
    await new Promise((done) => setTimeout(done, AGAIN_MS));
    says = readRegistrations([account], proc.pid)[0];
  }
  // VS Code and Claude Desktop are not known to keep the status right.
  if (!says || (says.entrypoint && says.entrypoint !== 'cli')) return null;
  return { sessionId: says.sessionId, status: says.status, statusUpdatedAt: says.statusUpdatedAt, ...(says.parkedJobId ? { parkedJobId: says.parkedJobId } : {}) };
};

/** Does `accountLabel` have a transcript of this id that is another file than the one of `other`? */
export const hasOwnTranscript = (
  accounts: readonly IdentityAccount[],
  { sessionId, project, accountLabel, other }: { sessionId: string; project?: string; accountLabel: string; other: string },
): boolean => {
  // In the one account's folder, and the files themselves: two accounts can
  // share one projects folder through a link.
  const fileOf = (label: string): string | null => {
    const account = accounts.find((a) => a.label === label);
    const loc = account ? locateTranscript([account.dir], project ?? '', sessionId, { scanAllSlugs: true }) : null;
    return loc && fs.realpathSync(loc.path);
  };
  const own = fileOf(accountLabel);
  return own !== null && own !== fileOf(other);
};
