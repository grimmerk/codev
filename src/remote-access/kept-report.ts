/**
 * The list of running processes for the remote page, shared by everything
 * that asks within `ttlMs`. While it is young an answer does not wait for the
 * next look (1.3 to 2.3 s with 50 sessions). One older than `keepMs` is no
 * answer any more: the caller waits, and gets null when that look fails too.
 * What runs is then not known, which is not "nothing runs": a session begun
 * since would read as stopped, with its open prompt left out.
 */
export const createKeptReport = <T>(deps: {
  collect: () => Promise<T>;
  ttlMs: number;
  keepMs: number;
  now?: () => number;
  log?: (message: string) => void;
}) => {
  const now = deps.now ?? Date.now;
  let good: { at: number; report: T } | null = null;
  let triedAt = -Infinity;
  let pending: Promise<void> | null = null;
  const young = (): T | null => (good && now() - good.at < deps.keepMs ? good.report : null);

  return async (): Promise<T | null> => {
    if (!pending && now() - triedAt >= deps.ttlMs) {
      const begun = now();
      pending = deps
        .collect()
        .then(
          (report) => {
            good = { at: begun, report };
          },
          (err) => deps.log?.(`live sessions failed: ${(err as Error)?.message ?? err}`),
        )
        .then(() => {
          triedAt = now();
          pending = null;
        });
    }
    if (!young() && pending) await pending;
    return young();
  };
};
