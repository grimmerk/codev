/**
 * Which animal a session is, and which colour an account has. Pure, and kept
 * (localStorage): a session is the same animal every day, so that one learns
 * who is who, and no two running sessions look alike while there are animals
 * left.
 */
import { SPECIES } from './animals';
import { hash } from './pixels';

export const LOOKS_KEY = 'codev-room-looks';
/** Sessions remembered; the ones not seen for longest go first. */
const KEEP = 400;
const KINDS = SPECIES.length * 2;

export interface LooksStore {
  /** Session id → number of the animal, newest last. */
  sessions: Record<string, number>;
  /** Account → number of its colour. */
  accounts: Record<string, number>;
}

/** Jumpers: eight colours that differ also in lightness. */
export const CLOTHS = ['#3f8f9b', '#c4683f', '#8a6aa0', '#c29b3f', '#5f8252', '#4f6ea8', '#b5566a', '#a8967c'] as const;

export const readLooks = (text: string | null): LooksStore => {
  try {
    const o = JSON.parse(text ?? '');
    const numbers = (r: unknown, below: number): Record<string, number> =>
      Object.fromEntries(Object.entries(r && typeof r === 'object' ? r : {}).filter(([, n]) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < below)) as Record<string, number>;
    return { sessions: numbers(o?.sessions, KINDS), accounts: numbers(o?.accounts, CLOTHS.length) };
  } catch {
    return { sessions: {}, accounts: {} };
  }
};

/** From `wanted` on, the first number nobody has; `wanted` itself when all are taken. */
const free = (wanted: number, of: number, taken: ReadonlySet<number>): number => {
  for (let i = 0; i < of; i++) if (!taken.has((wanted + i) % of)) return (wanted + i) % of;
  return wanted;
};

/** Gives a look to everybody who has none yet. The same store back when nobody was new. */
export const withLooks = (store: LooksStore, sessionIds: readonly string[], accounts: readonly string[]): LooksStore => {
  const newOnes = [...new Set(sessionIds)].filter((id) => !(id in store.sessions));
  const newAccounts = [...new Set(accounts)].filter((a) => !(a in store.accounts));
  if (!newOnes.length && !newAccounts.length) return store;
  const colours = { ...store.accounts };
  for (const a of newAccounts) colours[a] = free(Object.keys(colours).length % CLOTHS.length, CLOTHS.length, new Set(Object.values(colours)));
  const sessions = { ...store.sessions };
  for (const id of newOnes) {
    // Another animal than those in the room; another species when that is possible.
    const here = sessionIds.filter((s) => s in sessions).map((s) => sessions[s]);
    const species = free(hash(id) % SPECIES.length, SPECIES.length, new Set(here.map((n) => n % SPECIES.length)));
    sessions[id] = free(species, KINDS, new Set(here));
  }
  const kept = Object.entries(sessions);
  const running = new Set(sessionIds);
  const drop = new Set(kept.filter(([id]) => !running.has(id)).slice(0, Math.max(0, kept.length - KEEP)).map(([id]) => id));
  return { sessions: Object.fromEntries(kept.filter(([id]) => !drop.has(id))), accounts: colours };
};

export const animalOf = (n: number): { species: (typeof SPECIES)[number]; coat: 0 | 1 } => ({
  species: SPECIES[n % SPECIES.length],
  coat: n >= SPECIES.length ? 1 : 0,
});
