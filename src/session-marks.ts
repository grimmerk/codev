/**
 * Pin / hide marks for Claude Code sessions (session-finding Batch 1 PR-2,
 * docs/session-finding-plan.md §4.4).
 *
 * Single cross-account store at ~/.config/codev/session-marks.json (the same
 * directory as the accounts registry; ~/.config/codev-<name> in a test
 * instance, see `currentConfigDir()`), pushed to the renderer via fs.watch —
 * the same pattern as the status files. sessionIds are stable across resumes
 * (`--resume`/`--continue` reuse the id); `--fork-session` and `/branch` mint
 * a new one, which is why pins drift across a branch (issue #142) — plain
 * sessionId keying stays, and the drift is a display problem, not a store one.
 *
 * Pure helpers (normalize / with* transitions) are separated from fs wrappers
 * so they are unit-testable; fs functions take an explicit file path with
 * default-path wrappers for the app (same layout as share-manager.ts). The
 * authority invariant, atomic write and directory watch are shared with the
 * saved-lists store — see `atomic-json-store.ts` for why they must be one.
 *
 * Pin groups (item 18) are NOT a third store and not a second list: a group
 * is only the `group` name carried by each pin, and the set of groups is
 * derived from the pins. Two reasons. (1) The field has been in the file
 * since v1 and every released build preserves it, so a store written by this
 * build stays authoritative for an older build running beside it — a new
 * top-level `groups` array would make every older build refuse every write
 * (the authority rule refuses any field it would drop). (2) No empty-group
 * state to keep in step: a group exists while a pin is in it. Creating a
 * group is moving a pin into a new name; deleting one ungroups its pins and
 * never unpins them. `normalizeMarks` is deliberately unchanged — group names
 * are cleaned when they are WRITTEN (`cleanGroupName`), never on read, so a
 * read stays a fixed point of itself.
 */

import * as path from 'path';

import {
  isAuthoritativeRead as isAuthoritativeStoreRead,
  mutateStoreFile,
  readStoreResult,
  watchStoreFile,
  writeStoreFile,
} from './atomic-json-store';
import { cleanGroupName, groupKeyOf, groupNamesOf } from './pin-groups';
import { currentConfigDir } from './instance';

export interface PinInfo {
  pinnedAt: string; // ISO timestamp
  cwd: string;
  accountLabel?: string;
  /** Named group in the pinned zone (item 18); null = ungrouped. See `groupKeyOf`. */
  group: string | null;
}

export interface SessionMarks {
  version: 1;
  pins: Record<string, PinInfo>;
  hidden: string[];
}

export const emptyMarks = (): SessionMarks => ({
  version: 1,
  pins: {},
  hidden: [],
});

/** Coerce unknown JSON into a valid SessionMarks (drops malformed entries). */
export const normalizeMarks = (raw: unknown): SessionMarks => {
  const marks = emptyMarks();
  if (!raw || typeof raw !== 'object') return marks;
  const obj = raw as Record<string, unknown>;
  const pins = obj.pins;
  if (pins && typeof pins === 'object' && !Array.isArray(pins)) {
    for (const [id, info] of Object.entries(pins as Record<string, unknown>)) {
      if (!id || !info || typeof info !== 'object') continue;
      const p = info as Record<string, unknown>;
      marks.pins[id] = {
        pinnedAt:
          typeof p.pinnedAt === 'string'
            ? p.pinnedAt
            : new Date(0).toISOString(),
        cwd: typeof p.cwd === 'string' ? p.cwd : '',
        accountLabel:
          typeof p.accountLabel === 'string' ? p.accountLabel : undefined,
        group: typeof p.group === 'string' ? p.group : null,
      };
    }
  }
  if (Array.isArray(obj.hidden)) {
    marks.hidden = [
      ...new Set(
        obj.hidden.filter(
          (x: unknown): x is string => typeof x === 'string' && x.length > 0,
        ),
      ),
    ];
  }
  return marks;
};

// Pin and hide are mutually exclusive: pinning unhides, hiding unpins —
// a pinned-but-hidden session has no sensible rendering.

export const withPin = (
  marks: SessionMarks,
  sessionId: string,
  info: { pinnedAt: string; cwd: string; accountLabel?: string },
): SessionMarks => ({
  version: 1,
  pins: {
    ...marks.pins,
    [sessionId]: {
      pinnedAt: info.pinnedAt,
      cwd: info.cwd,
      accountLabel: info.accountLabel,
      // Pinning an already pinned session keeps it in its group.
      group: marks.pins[sessionId]?.group ?? null,
    },
  },
  hidden: marks.hidden.filter((id) => id !== sessionId),
});

// --- Pin groups (item 18) ---

/** Every group in use, in zone order. */
export const pinGroups = (marks: Pick<SessionMarks, 'pins'>): string[] =>
  groupNamesOf(marks.pins);

/**
 * An existing group's spelling for `name`, when one differs only in case —
 * so typing `work` into the picker joins `Work` instead of starting a twin.
 */
const existingSpelling = (marks: SessionMarks, name: string): string => {
  const lower = name.toLowerCase();
  return pinGroups(marks).find((g) => g.toLowerCase() === lower) ?? name;
};

const withGroupOf = (
  marks: SessionMarks,
  pick: (id: string, info: PinInfo) => boolean,
  group: string | null,
): SessionMarks => {
  const pins: Record<string, PinInfo> = {};
  for (const [id, info] of Object.entries(marks.pins)) {
    pins[id] = pick(id, info) ? { ...info, group } : { ...info };
  }
  return { version: 1, pins, hidden: [...marks.hidden] };
};

/**
 * Move pinned sessions into a group (`null` / blank = ungroup). Ids that are
 * not pinned are ignored: grouping never pins anything.
 */
export const withPinGroup = (
  marks: SessionMarks,
  sessionIds: readonly string[],
  group: unknown,
): SessionMarks => {
  const clean = cleanGroupName(group);
  const target = clean ? existingSpelling(marks, clean) : null;
  const ids = new Set(sessionIds);
  return withGroupOf(marks, (id) => ids.has(id), target);
};

/**
 * Rename a group: every pin in `from` moves to `to`. Renaming onto another
 * existing group merges the two (that is what the user asked for). A blank
 * `to` changes nothing — removing a group is `withoutGroup`, a separate and
 * deliberate action.
 */
export const withRenamedGroup = (
  marks: SessionMarks,
  from: string,
  to: unknown,
): SessionMarks => {
  const fromKey = groupKeyOf(from);
  const clean = cleanGroupName(to);
  if (!fromKey || !clean) return withGroupOf(marks, () => false, null);
  // Joining another group keeps that group's spelling; a case-only rename of
  // this group itself is taken as typed.
  const target =
    clean.toLowerCase() === fromKey.toLowerCase()
      ? clean
      : existingSpelling(marks, clean);
  return withGroupOf(marks, (_id, info) => groupKeyOf(info.group) === fromKey, target);
};

/** Delete a group: its pins become ungrouped. Never unpins. */
export const withoutGroup = (
  marks: SessionMarks,
  group: string,
): SessionMarks => {
  const key = groupKeyOf(group);
  return withGroupOf(
    marks,
    (_id, info) => !!key && groupKeyOf(info.group) === key,
    null,
  );
};

export const withoutPin = (
  marks: SessionMarks,
  sessionId: string,
): SessionMarks => {
  const pins = { ...marks.pins };
  delete pins[sessionId];
  return { version: 1, pins, hidden: [...marks.hidden] };
};

/**
 * Unpin several sessions at once ("unpin all"). Removes exactly the ids
 * given — the pins the user saw when confirming — not whatever the file holds
 * at write time, so a pin added meanwhile (another window, another account's
 * session) survives. Ids that are not pinned are ignored.
 */
export const withoutPins = (
  marks: SessionMarks,
  sessionIds: readonly string[],
): SessionMarks => {
  const pins = { ...marks.pins };
  for (const id of sessionIds) delete pins[id];
  return { version: 1, pins, hidden: [...marks.hidden] };
};

/** The pin records of these ids that are currently pinned — what an undo puts back. */
export const pinsOf = (
  marks: SessionMarks,
  sessionIds: readonly string[],
): Record<string, PinInfo> => {
  const out: Record<string, PinInfo> = {};
  for (const id of sessionIds) {
    if (marks.pins[id]) out[id] = { ...marks.pins[id] };
  }
  return out;
};

/**
 * Undo of `withoutPins`: put the removed pin records back as they were
 * (original `pinnedAt`, cwd, account). A session that is pinned now keeps
 * its newer pin, and one that is hidden now stays hidden — both are later
 * decisions than the one being undone. Only the store as it is now is
 * checked: a pin made and removed again since is restored like the rest.
 */
export const withRestoredPins = (
  marks: SessionMarks,
  removed: Record<string, PinInfo>,
): SessionMarks => {
  const pins = { ...marks.pins };
  for (const [id, info] of Object.entries(removed)) {
    if (pins[id] || marks.hidden.includes(id)) continue;
    pins[id] = { ...info };
  }
  return { version: 1, pins, hidden: [...marks.hidden] };
};

export const withHidden = (
  marks: SessionMarks,
  sessionId: string,
): SessionMarks => {
  const pins = { ...marks.pins };
  delete pins[sessionId];
  return {
    version: 1,
    pins,
    hidden: marks.hidden.includes(sessionId)
      ? [...marks.hidden]
      : [...marks.hidden, sessionId],
  };
};

export const withoutHidden = (
  marks: SessionMarks,
  sessionId: string,
): SessionMarks => ({
  version: 1,
  pins: { ...marks.pins },
  hidden: marks.hidden.filter((id) => id !== sessionId),
});

// --- fs layer (path-based, testable; default-path wrappers below) ---

const MARKS_FILENAME = 'session-marks.json';

/**
 * A read plus whether its result is authoritative.
 *
 * `known: false` means the pin set is UNKNOWN, not empty. Callers that act on
 * emptiness — clearing a stored browse preference, broadcasting a change —
 * must not act on an unknown read, or a transient filesystem failure destroys
 * user state that is still perfectly intact on disk.
 */
export interface MarksRead {
  marks: SessionMarks;
  known: boolean;
}

/**
 * Is a parsed value a marks store we may treat as AUTHORITATIVE? The rule —
 * normalization must be a no-op — is the shared store's; kept as a named
 * export because the tests exercise it against `normalizeMarks` directly.
 */
export const isAuthoritativeRead = (
  raw: unknown,
  marks: SessionMarks,
): boolean => isAuthoritativeStoreRead(raw, marks);

export const readMarksFileResult = (filePath: string): MarksRead => {
  const read = readStoreResult(filePath, normalizeMarks, emptyMarks);
  return { marks: read.value, known: read.known };
};

export const readMarksFile = (filePath: string): SessionMarks =>
  readMarksFileResult(filePath).marks;

export const writeMarksFile = (filePath: string, marks: SessionMarks): void =>
  writeStoreFile(filePath, marks);

const defaultMarksPath = (): string =>
  path.join(currentConfigDir(), MARKS_FILENAME);

export const readSessionMarks = (): SessionMarks =>
  readMarksFile(defaultMarksPath());

export const readSessionMarksResult = (): MarksRead =>
  readMarksFileResult(defaultMarksPath());

/**
 * Read-modify-write that REFUSES to write when the store could not be read —
 * one keystroke against an unreadable store would otherwise erase every other
 * pin and hidden id on disk. Collapsing the four callers onto this one path is
 * deliberate: four copies of read-modify-write are four chances to forget the
 * guard.
 */
export const mutateMarksFile = (
  filePath: string,
  mutate: (marks: SessionMarks) => SessionMarks,
): MarksRead => {
  const read = mutateStoreFile(filePath, normalizeMarks, emptyMarks, mutate);
  return { marks: read.value, known: read.known };
};

/** `mutateMarksFile` for "unpin all", plus the records it removed (empty when refused). */
export interface UnpinManyResult extends MarksRead {
  removed: Record<string, PinInfo>;
}

export const unpinManyInFile = (
  filePath: string,
  sessionIds: readonly string[],
): UnpinManyResult => {
  // Captured from the same read the write is based on, so the undo restores
  // exactly what this write took away.
  let removed: Record<string, PinInfo> = {};
  const read = mutateMarksFile(filePath, (prev) => {
    removed = pinsOf(prev, sessionIds);
    return withoutPins(prev, sessionIds);
  });
  return { ...read, removed: read.known ? removed : {} };
};

/**
 * Undo of `unpinManyInFile`. `removed` comes back from the renderer, so it is
 * coerced through the store's own normalizer before it is written.
 */
export const restorePinsInFile = (
  filePath: string,
  removed: unknown,
): MarksRead => {
  const pins = normalizeMarks({ pins: removed }).pins;
  return mutateMarksFile(filePath, (prev) => withRestoredPins(prev, pins));
};

export const mutateSessionMarks = (
  mutate: (marks: SessionMarks) => SessionMarks,
): MarksRead => mutateMarksFile(defaultMarksPath(), mutate);

export const unpinManySessionMarks = (
  sessionIds: readonly string[],
): UnpinManyResult => unpinManyInFile(defaultMarksPath(), sessionIds);

export const restoreSessionPins = (removed: unknown): MarksRead =>
  restorePinsInFile(defaultMarksPath(), removed);

export const writeSessionMarks = (marks: SessionMarks): void =>
  writeMarksFile(defaultMarksPath(), marks);

/** Watch a marks file for changes (path-based, testable). */
export const watchMarksFile = (
  filePath: string,
  onChange: (marks: SessionMarks) => void,
  onError?: (err: Error) => void,
): (() => void) =>
  watchStoreFile(
    filePath,
    (p) => readStoreResult(p, normalizeMarks, emptyMarks),
    onChange,
    onError,
  );

export const watchSessionMarks = (
  onChange: (marks: SessionMarks) => void,
  onError?: (err: Error) => void,
): (() => void) => watchMarksFile(defaultMarksPath(), onChange, onError);
