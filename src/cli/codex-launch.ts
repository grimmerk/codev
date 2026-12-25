/**
 * Which Codex account (CODEX_HOME) a Claude Code session that CodeV starts
 * or resumes runs with — the TypeScript side of the rule the generated
 * `claude` function applies in the shell (docs/codex-accounts-design.md §5).
 * The rule itself is `chooseCodexAccount`; this file adds the two reads it
 * needs: the registry and the project's git remotes.
 */

import { execFileSync } from 'child_process';

import { readRegistry } from './account-manager';
import {
  chooseCodexAccount,
  type CodexChoice,
  type CodexRegistryFields,
  getCodexAccounts,
  resolveCodexHome,
} from './codex-accounts';
import { repositoryRootByFiles } from './memory-dir';
import { patience } from './patience';
import { shellQuote } from './shell-quote';

/**
 * The project's remote URLs, origin first, the way the shell helper lists
 * them. `answered` is false when git was stopped at the limit, could not be
 * started, or failed inside a repository (a broken config, missing developer
 * tools): then an empty list does not mean "no remotes".
 */
export function readGitRemotes(dir: string, limitMs = patience(1000)): { urls: string[]; answered: boolean } {
  if (!dir) return { urls: [], answered: true };
  // In no repository: git has nothing to add, and a launch waits for this.
  if (repositoryRootByFiles(dir) === null) return { urls: [], answered: true };
  // An inherited GIT_DIR (or friends) would make git read another
  // repository's remotes whatever `-C` says; deleted, never set to ''.
  const env = { ...process.env };
  for (const k of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_CEILING_DIRECTORIES',
    'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  ]) {
    delete env[k];
  }
  let answered = false;
  const run = (args: string[]): string => {
    try {
      const out = execFileSync('git', ['-C', dir, ...args], {
        env,
        encoding: 'utf-8',
        timeout: limitMs,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      answered = true;
      return out;
    } catch {
      return '';
    }
  };
  // One call: `origin	<url> (fetch)`, … Origin first, whatever its place in the config.
  const lines = run(['remote', '-v'])
    .split('\n')
    .map((l) => l.split(/\s+/))
    .filter((w) => w[1]);
  const urls = [...lines.filter((w) => w[0] === 'origin'), ...lines.filter((w) => w[0] !== 'origin')].map((w) => w[1]);
  return { urls: [...new Set(urls)], answered };
}

const lastRemotes = new Map<string, string[]>();

/**
 * The remotes alone. A git that does not answer gives the ones it gave before;
 * without any, an owner rule may be missed, and that is said on stderr.
 */
export const gitRemotes = (dir: string, limitMs?: number): string[] => {
  const { urls, answered } = readGitRemotes(dir, limitMs);
  if (answered) lastRemotes.set(dir, urls);
  else if (!lastRemotes.has(dir)) {
    console.warn(`git did not say whose repository ${dir} is, so a rule for its owner may not have been applied`);
  }
  return answered ? urls : lastRemotes.get(dir) ?? urls;
};

/**
 * The choice for a launch of `claudeLabel` in `projectPath`. Reads the
 * registry (and runs git only when a work-organisation rule exists). Never
 * throws for a missing or broken registry — that means no choice; an
 * unknown `launch` or `explicit` label does throw. `launch` is the
 * session's `--codex` (row 4 of #265), which the generated shell refuses the
 * same way; `explicit` is a per-command choice (row 2), which exists only
 * here (asked by `which --explicit`), not in the shell.
 */
export function codexChoiceForLaunch(
  claudeLabel: string | undefined,
  projectPath: string,
  launch?: string,
  reg?: CodexRegistryFields,
  explicit?: string,
): CodexChoice {
  let r: CodexRegistryFields;
  try {
    r = reg || readRegistry();
  } catch {
    return { account: undefined, why: 'none' };
  }
  if (getCodexAccounts(r).length === 0) {
    // An explicit label is still checked (and refused) with no accounts.
    if (launch !== undefined || explicit !== undefined) {
      chooseCodexAccount(r, { launch, explicit });
    }
    return { account: undefined, why: 'none' };
  }
  const hasOrgs = Object.keys(r.codexOrgs || {}).length > 0;
  const choice = chooseCodexAccount(r, {
    claudeLabel,
    launch,
    explicit,
    remotes: hasOrgs ? gitRemotes(projectPath) : [],
  });
  // Exported as the realpath, as accounts.sh does.
  // (choice is a fresh object; its account is copied, not the registry's.)
  if (choice.account) {
    choice.account = {
      ...choice.account,
      home: resolveCodexHome(choice.account.home),
    };
  }
  return choice;
}

/** Just the home, or undefined to leave CODEX_HOME alone. */
export const codexHomeForLaunch = (
  claudeLabel: string | undefined,
  projectPath: string,
): string | undefined => {
  try {
    return codexChoiceForLaunch(claudeLabel, projectPath).account?.home;
  } catch {
    return undefined;
  }
};

/** `CODEX_HOME='<home>' ` to put before a launch command, or ''. */
export const codexEnvPrefix = (home: string | undefined): string =>
  home ? `CODEX_HOME=${shellQuote(home)} ` : '';
