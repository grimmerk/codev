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
