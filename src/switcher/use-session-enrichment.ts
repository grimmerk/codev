/**
 * What the transcripts say about each session: title, branch, pull request,
 * last reply, recap, expired or archived.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5a). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useState } from 'react';
import { mergeExpired } from '../session-expired';

/**
 * Main's answer laid over what was known. `asked` has a key for each session
 * that main looked at for this answer: one of those without a value has none
 * now (its transcript can have been replaced). The others keep what they had.
 */
export const withAnswer = <T>(
  prev: Record<string, T>,
  answer: Record<string, T>,
  asked: Record<string, unknown> = {},
): Record<string, T> => {
  const gone = Object.keys(asked).filter((id) => id in prev && !(id in answer));
  // The same object when there is nothing to say: no render for it.
  if (gone.length === 0 && Object.keys(answer).length === 0) return prev;
  const next = { ...prev, ...answer };
  for (const id of gone) delete next[id];
  return next;
};

/** Every map is by session id. An answer adds to it; `expired` and `archived` marks can also be taken back. `applyEnrichment` is the one way in. */
export const useSessionEnrichment = () => {
  const [customTitles, setCustomTitles] = useState<Record<string, string>>({});
  const [branches, setBranches] = useState<Record<string, string>>({});
  const [prLinks, setPrLinks] = useState<Record<string, { prNumber: number; prUrl: string }>>({});
  const [assistantResponses, setAssistantResponses] = useState<Record<string, string>>({});

  // The transcript's recap line per session (enrichment), captured into lists.
  const [recaps, setRecaps] = useState<Record<string, { text: string; at: string }>>({});
  // Sessions whose transcript Claude Code cleaned up (#135): marked, and a
  // resume is refused with a hint instead of a terminal that errors out.
  const [expiredSessions, setExpiredSessions] = useState<Record<string, true>>({});
  // Gone from Claude Code but kept in CodeV's transcript archive: resumable.
  const [archivedSessions, setArchivedSessions] = useState<Record<string, true>>({});

  // Every enrichment response lands the same way; one function so a field
  // added to the response (recaps) cannot be picked up at three call sites
  // and forgotten at the fourth.
  const applyEnrichment = (enrichment: {
    titles?: Record<string, string>;
    branches?: Record<string, string>;
    prLinks?: Record<string, { prNumber: number; prUrl: string }>;
    recaps?: Record<string, { text: string; at: string }>;
    expired?: Record<string, boolean>;
    archived?: Record<string, boolean>;
  }) => {
    if (enrichment.expired) {
      setExpiredSessions((prev) => mergeExpired(prev, enrichment.expired));
    }
    if (enrichment.archived) {
      setArchivedSessions((prev) => mergeExpired(prev, enrichment.archived));
    }
    if (enrichment.titles && Object.keys(enrichment.titles).length > 0) {
      setCustomTitles((prev: Record<string, string>) => ({ ...prev, ...enrichment.titles }));
    }
    if (enrichment.branches && Object.keys(enrichment.branches).length > 0) {
      setBranches((prev: Record<string, string>) => ({ ...prev, ...enrichment.branches }));
    }
    const { prLinks: links, recaps: said, expired: asked } = enrichment;
    // Not even asked for a render when it says nothing about anybody.
    const says = (part: object | undefined) => !!part && (!!asked || Object.keys(part).length > 0);
    if (says(links)) setPrLinks((prev) => withAnswer(prev, links, asked));
    if (says(said)) setRecaps((prev) => withAnswer(prev, said, asked));
  };
  return {
    customTitles,
    branches,
    prLinks,
    assistantResponses,
    setAssistantResponses,
    recaps,
    expiredSessions,
    archivedSessions,
    applyEnrichment,
  };
};
