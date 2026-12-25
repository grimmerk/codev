/**
 * Unsent replies in the conversation view (⌘O), kept per session while the
 * app runs.
 *
 * Esc closes the view from anywhere in it, the reply box included, and the
 * reply lived in the view's own state — so a reflexive Esc threw away a
 * half-written reply. The draft now outlives the view: reopening the same
 * session brings it back, and a reply that was sent clears it. Memory only
 * (a restart drops drafts); a bounded number, oldest dropped first.
 */

export interface DraftStore {
  get(sessionId: string): string;
  /** Empty or whitespace-only text removes the draft. */
  set(sessionId: string, text: string): void;
  clear(sessionId: string): void;
  size(): number;
}

export const createDraftStore = (max = 50): DraftStore => {
  const drafts = new Map<string, string>();
  return {
    get: (id) => drafts.get(id) ?? '',
    set: (id, text) => {
      drafts.delete(id); // re-insert, so the Map's order is least recently written first
      if (!text.trim()) return;
      drafts.set(id, text);
      while (drafts.size > max) drafts.delete(drafts.keys().next().value as string);
    },
    clear: (id) => {
      drafts.delete(id);
    },
    size: () => drafts.size,
  };
};

export const replyDrafts = createDraftStore();

/** Boxes that show a draft, for a change that did not come from them. */
const boxes = new Set<(sessionId: string) => void>();

/** For a mounted box: `reread` is called when CodeV has added to a draft. Returns the way out. */
export const onDraftAdded = (reread: (sessionId: string) => void): (() => void) => {
  boxes.add(reread);
  return () => void boxes.delete(reread);
};

/** CodeV added to the draft of a session that has no box here: one that is open somewhere else shows it. */
export const draftAdded = (sessionId: string): void => boxes.forEach((reread) => reread(sessionId));

/** What the person should know about a draft that CodeV put together, shown over its box (send-to/). */
export const draftNotes = createDraftStore();

/**
 * The note after an edit of a box that held `was`. It is about the words, so
 * it is over when new ones are typed into the empty box, and not when ⌘Z
 * brings the old ones back.
 */
export const noteAfterEdit = (sessionId: string, was: string, inputType?: string): string => {
  if (!was.trim()) {
    if (inputType !== 'historyUndo' && inputType !== 'historyRedo') {
      if (draftNotes.get(sessionId)) notesAside.set(sessionId, draftNotes.get(sessionId));
      draftNotes.clear(sessionId);
    } else if (inputType === 'historyUndo' && !draftNotes.get(sessionId)) draftNotes.set(sessionId, notesAside.get(sessionId));
  }
  return draftNotes.get(sessionId);
};

/** Notes of words that were deleted, while ⌘Z can still bring them back from behind newer ones. */
const notesAside = createDraftStore();

/**
 * Replies on their way, by session. A box can go away while its reply is
 * being sent (a background session takes up to a minute) and another one open
 * for the same session, whose draft is still that text: it joins the reply
 * here, instead of offering it to be sent again.
 */
export interface SendInFlight<Result> {
  text: string;
  /** Never rejects; null when the request failed. */
  done: Promise<Result | null>;
  /** Boxes that joined it and are still open. */
  joined: number;
}

export const sendsInFlight = new Map<string, SendInFlight<unknown>>();
