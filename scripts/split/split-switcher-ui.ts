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
  const argv = process.argv.slice(2);
  const root = path.resolve(__dirname, '..', '..');
  const pass =
    PASSES[argv[0]] ??
    fail(`name a pass: ${Object.keys(PASSES).join(', ')} (got ${argv[0]})`);
  const opt = (name: string) => {
    const i = argv.indexOf(name);
    return i < 0 ? undefined : (argv[i + 1] ?? fail(`${name} needs a commit`));
  };
  const ref = opt('--verify');
  if (ref) return verify(root, pass, ref, opt('--at'));
  return write(root, pass, argv.includes('--check'));
};

main().catch((e) => {
  if (e instanceof Refusal) {
    console.error(`split-switcher-ui: REFUSED — ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});
