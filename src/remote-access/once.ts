/**
 * A reply from the phone whose answer got lost on the way is sent again by the
 * person, and must not go into the session twice. The page gives each try a
 * name of its own and keeps it for the same words after a failed request; the
 * answer of a name that was seen already is the first one's. `tapped`: what to
 * say of it when the person, not the browser, sent the name again.
 */
export const createOnce = <Result>(max = 50) => {
  const kept = new Map<string, Promise<Result>>();
  return (name: unknown, run: () => Promise<Result>, tapped?: (first: Result) => Result): Promise<Result> => {
    // A page from before gives none.
    if (typeof name !== 'string' || !/^[\w-]{8,64}$/.test(name)) return run();
    const before = kept.get(name);
    if (before) return tapped ? before.then(tapped) : before;
    const mine = run();
    kept.set(name, mine);
    // One that failed without an answer may be tried again.
    mine.catch(() => kept.delete(name));
    if (kept.size > max) kept.delete(kept.keys().next().value as string);
    return mine;
  };
};
