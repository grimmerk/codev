/**
 * What each session does, as a pose, and the words for it. Pure.
 *
 * No rule of its own about sessions. Three things are known already, and this
 * file only decides which of them speaks:
 *   - the dot, as the list shows it (the status hook, with the answers of the
 *     pill and the terminal laid over it);
 *   - Claude Code's own word in the session's registration, which comes first
 *     for "does a turn run", as in the conversation view (cli/session-turn.ts):
 *     the hook's `working` is as old as the turn, and says nothing at its end
 *     when no hook fires;
 *   - what `codev session waiting` found, as in "Waiting for you".
 * An answer that is older than the session's last change says nothing. A pose
 * never claims more than is known.
 */
import { itemKey, limitHolds, OLD_MS, WaitingItem } from '../waiting-view/waiting-view';
import { limitReset } from '../waiting-view/usage-limit';
import type { Pose } from './people';

/** After a turn ended, this long at the mug and the finished sheet; then asleep. */
export const DONE_MS = 30 * 60 * 1000;

/** A process that has just been started says `idle` too: no turn ended there. Starting took up to 30 s on a busy Mac. */
const STARTING_MS = 60_000;

export interface PoseFacts {
  /** The dot: `working`, `idle`, `needs-attention`, or none. */
  dot: string | undefined;
  /** When its entry was written, epoch ms; 0 when there is none. */
  dotAt: number;
  /** The dot is `idle` only because nothing was heard for long; the entry says `working`. */
  dotGuessed?: boolean;
  /** The entry's `idle` is not the end of a turn: CodeV read it out of the transcript, or its program has just started. */
  dotWithoutTurn?: boolean;
  /** Claude Code's own word, since when, and when it was read. Absent where it is not kept (VS Code, Claude Desktop). */
  own?: { status: string; at: number; startedAt: number; readAt: number };
  /** When its process started, where that is known. */
  processSince?: number;
  /** What `codev session waiting` found for this session, and when that look began. */
  item?: WaitingItem;
  lookedAt: number;
  terminalGone: boolean;
}

export interface PoseResult {
  pose: Pose;
  /** The state in words: a fact, with its time when that is known. */
  words: string;
  /** What it asks, for the bubble. Only with a raised hand. */
  ask?: string;
  /** Claude Code says it needs the user, its text does not say for what. */
  maybe?: boolean;
  /** Since when, for the order at the desk. */
  since: number;
  /** Stopped by a usage limit: when it ends, epoch ms, when that is certain. */
  until?: number;
}

/** `now`, `5 min`, `3 h`, `2 days`. */
export const span = (ms: number): string => {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'less than a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} days`;
};

export const poseOf = (f: PoseFacts, now: number): PoseResult => {
  // The entry has whole seconds: only a read after that second is newer for certain.
  const own = f.own && (!f.dotAt || f.own.readAt >= f.dotAt + 1000) ? f.own : undefined;
  const since = Math.max(f.dotAt, f.own?.at ?? 0);
  const item = f.item && !f.item.putAway && f.lookedAt >= since ? f.item : undefined;
  const at = item?.since ? Date.parse(item.since) : 0;
  const asked = at > 0 ? span(now - at) : null;
  // "Waiting for you" folds what is older; a paw that stays up for a week is not seen any more.
  const old = at > 0 && now - at > OLD_MS;

  // The hook's own word (or the program's) that a turn has ended in this
  // process, and when: 0 without one. A process that crashed leaves its entry
  // to the one that resumes the session.
  const saidIdle = f.dot === 'idle' && !f.dotGuessed && f.dotAt > 0;
  const older = f.dotAt < (f.processSince ?? f.own?.startedAt ?? 0);
  const ended = saidIdle && !f.dotWithoutTurn && !older ? f.dotAt : 0;
  const afterTurn = (end: number): PoseResult =>
    now - end < DONE_MS
      ? { pose: 'done', words: `its turn ended ${span(now - end)} ago`, since }
      : { pose: 'asleep', words: `idle for ${span(now - end)}`, since };

  if (own?.status === 'busy') return { pose: 'typing', words: f.terminalGone ? 'working; its terminal is closed' : 'working', since };
  if (f.terminalGone) return { pose: 'reading', words: 'its terminal is closed; the process still runs', since };
  if (f.dot === 'needs-attention') {
    return { pose: 'hand-up', words: `needs you${since ? ` for ${span(now - since)}` : ''}`, ask: item?.text || 'A permission prompt or a question is open in its terminal', since };
  }
  // Without Claude Code's word the entry can stay `working` after a turn that
  // ended with no hook (a usage limit): then the end of the transcript is newer.
  if (!own && f.dot === 'working' && !(item && at > since)) return { pose: 'typing', words: 'working', since };
  if (item && old && item.kind !== 'usage-limit') return { pose: 'asleep', words: `asked ${asked} ago, and nothing since`, ask: item.text, since: at };
  if (item) {
    switch (item.kind) {
      case 'prompt':
      case 'question':
        return { pose: 'hand-up', words: asked ? `asked ${asked} ago` : 'asks', ask: item.text, since: at || since };
      case 'error':
        return { pose: 'hand-up', words: `stopped by an error${asked ? `, ${asked} ago` : ''}`, ask: item.text, since: at || since };
      case 'cut-off':
        return { pose: 'hand-up', words: `was cut off in a turn${asked ? `, ${asked} ago` : ''}`, ask: item.text, since: at || since };
      case 'usage-limit':
        if (limitHolds(item, now)) {
          const reset = limitReset(item.text, at || null);
          return { pose: 'stopped', words: reset?.phrase ?? 'stopped by a usage limit', since: at || since, ...(reset?.at ? { until: reset.at } : {}) };
        }
        return { pose: 'asleep', words: 'stopped by a usage limit that is over by now', since: at || since };
      case 'unsure':
        return { pose: 'reading', words: `maybe waits for you${item.text ? `: ${item.text}` : ''}`, since: at || since, maybe: true };
      default:
        break; // A kind this version does not know says nothing.
    }
  }
  if (own) {
    if (own.status === 'waiting') return { pose: 'reading', words: 'a dialog is open in its terminal', since };
    // Closing a dialog, or a background command that ends, gives `idle` a new
    // time. The hook wrote its own at the turn's end, and none since.
    const idleSince = saidIdle ? Math.min(own.at, f.dotAt) : own.at;
    // No turn has ended in it: `idle` from its first seconds, or the last end
    // that a hook has told was in the process before it.
    if (
      (own.at - own.startedAt <= STARTING_MS && !ended) ||
      (saidIdle && older)
    )
      return {
        pose: 'asleep',
        words: `idle for ${span(now - idleSince)}`,
        since,
      };
    return afterTurn(idleSince);
  }
  // The registration was read before that, or in the same second, or there is none.
  if (ended) return afterTurn(ended);
  // Only an entry that tells of no turn: its time is not told.
  if (f.dot === 'idle') return f.dotGuessed ? { pose: 'reading', words: `nothing heard from it for ${span(now - f.dotAt)}`, since } : { pose: 'asleep', words: 'idle', since };
  return { pose: 'reading', words: 'running; what it does is not known', since };
};

/**
 * What fits in a bubble: a long line often ends in the question, and two
 * lines of it would show everything but that.
 */
export const bubbleText = (ask: string, room = 60): string => {
  if (Array.from(ask).length <= room) return ask;
  const sentences = ask.split(/(?<=[.!?])\s+|(?<=[。！？])/).filter((s) => s.trim());
  const last = sentences[sentences.length - 1]?.trim() ?? '';
  return sentences.length > 1 && /[?？][)）"”」]?$/.test(last) ? `… ${last}` : ask;
};

/** The item of one session: by account and id, or by id when the row does not know its account. */
export const itemFor = (items: readonly WaitingItem[], sessionId: string, account: string | undefined): WaitingItem | undefined =>
  account
    ? items.find((i) => itemKey(i) === `${account}/${sessionId}`)
    : items.find((i) => i.session.sessionId === sessionId);

export const standOf = (pose: Pose): 'front' | 'hatch' | 'seat' => (pose === 'hand-up' ? 'front' : pose === 'stopped' ? 'hatch' : 'seat');

/** Nobody needs the user, and that is known. `looked`: every account was asked. */
export const allQuiet = (all: readonly PoseResult[], looked: boolean): boolean => looked && !all.some((r) => r.pose === 'hand-up' || r.maybe);

/** The line above the room: how many of each, those that need the user first. */
export const headline = (all: readonly PoseResult[], looked: boolean): string => {
  const n = (pose: Pose) => all.filter((r) => r.pose === pose && !r.maybe).length;
  const up = n('hand-up');
  const maybe = all.filter((r) => r.maybe).length;
  const parts = [
    up > 0 ? `${up} need${up === 1 ? 's' : ''} you` : allQuiet(all, looked) ? 'nobody needs you' : '',
    maybe > 0 && `${maybe} may need you`,
    n('typing') > 0 && `${n('typing')} working`,
    n('stopped') > 0 && `${n('stopped')} at a limit`,
    n('done') > 0 && `${n('done')} just ended`,
    n('asleep') > 0 && `${n('asleep')} idle`,
    n('reading') > 0 && `${n('reading')} not known`,
  ];
  return parts.filter(Boolean).join(' · ');
};
