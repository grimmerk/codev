/**
 * Phases 3 to 6 of the switcher split (docs/refactor-split-plan.md §5.2).
 *
 *   yarn split:switcher-ui <pass> --check          # report only
 *   yarn split:switcher-ui <pass>                  # write
 *   yarn split:switcher-ui <pass> --verify <ref> [--at <commit>]
 *
 * <pass> is a key of PASSES (switcher-passes.ts). `--verify` re-derives the
 * pass from the commit before it and compares with the working tree, or with
 * the commit after it when `--at` names one. Exit codes: 0 done, 2 refused
 * (the message says why), 1 crashed.
 */
import * as path from 'path';

import { fail, Refusal, verify, write } from './component-engine';
import { PASSES } from './switcher-passes';

const main = async () => {
  const [name, ...rest] = process.argv.slice(2);
  const root = path.resolve(__dirname, '..', '..');
  if (!name || !Object.hasOwn(PASSES, name))
    fail(`name a pass: ${Object.keys(PASSES).join(', ')} (got ${name})`);
  // Exactly the documented forms: a mistyped --check must not write.
  const commit = (s: string | undefined) => !!s && !s.startsWith('-');
  const pass = PASSES[name];
  if (rest.length === 0) return write(root, pass, false);
  if (rest.length === 1 && rest[0] === '--check')
    return write(root, pass, true);
  if (rest[0] === '--verify' && commit(rest[1])) {
    if (rest.length === 2) return verify(root, pass, rest[1]);
    if (rest.length === 4 && rest[2] === '--at' && commit(rest[3]))
      return verify(root, pass, rest[1], rest[3]);
  }
  return fail(
    `not understood: ${rest.join(' ')} (--check, or --verify <ref> [--at <commit>])`,
  );
};

main().catch((e) => {
  if (e instanceof Refusal) {
    console.error(`split-switcher-ui: REFUSED — ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});
