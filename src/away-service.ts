/**
 * The app's side of "Since you were away": `codev session now`, run as a
 * process of its own like the waiting list (waiting-service.ts), in two halves
 * so that the sessions need not wait for GitHub. No Electron imports.
 */
import type { Answer, AwayPulls, AwaySessions } from './away-view/away-view';

/** Runs a `codev session` command; its stdout. Rejects with a sentence. */
export type RunSession = (args: string[]) => Promise<string>;

const ask = async <T>(run: RunSession, part: string, since: string | null, field: string): Promise<Answer<T>> => {
  try {
    const value = JSON.parse(await run(['now', '--only', part, ...(since ? ['--since', since] : [])]));
    if (!value || typeof value !== 'object' || !(field in value) || !Array.isArray(value.warnings)) throw new Error('an answer CodeV cannot read');
    // A part that failed is null, with the reason among the warnings.
    if (value[field] === null) throw new Error(value.warnings[0] ?? 'the reason is not known');
    return { ok: true, value };
  } catch (err) {
    return { ok: false, message: (err as Error).message.split('\n')[0] };
  }
};

/** `since`: as `--since` takes it; null for the last break. */
export const readAwaySessions = (run: RunSession, since: string | null): Promise<Answer<AwaySessions>> => ask(run, 'sessions', since, 'sessions');
export const readAwayPulls = (run: RunSession, since: string | null): Promise<Answer<AwayPulls>> => ask(run, 'prs', since, 'prs');
