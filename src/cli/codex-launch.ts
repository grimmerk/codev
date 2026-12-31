/**
 * Which Codex account (CODEX_HOME) a Claude Code session that CodeV starts
 * or resumes runs with — the TypeScript side of the rule the generated
 * `claude` function applies in the shell (docs/codex-accounts-design.md §5).
 * The rule itself is `chooseCodexAccount`; this file adds the two reads it
 * needs: the registry and the project's git remotes.
 */

import { execFile, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { readRegistry } from './account-manager';
import {
  chooseCodexAccount,
  type CodexChoice,
  type CodexRegistryFields,
  getCodexAccounts,
  resolveCodexHome,
} from './codex-accounts';
import { commonDirByFiles, repositoryRootByFiles } from './memory-dir';
import { patience } from './patience';
import { shellQuote } from './shell-quote';

/**
 * The project's remote URLs, origin first, the way the shell helper lists
 * them. `answered` is false when git was stopped at the limit, could not be
 * started, or failed inside a repository (a broken config, missing developer
 * tools): then an empty list does not mean "no remotes".
 */
interface RemotesRead {
  urls: string[];
  answered: boolean;
}

/** In no repository: git has nothing to add, and a launch waits for this. */
const inNoRepository = (dir: string): boolean =>
  !dir || repositoryRootByFiles(dir) === null;

/** One call: `origin	<url> (fetch)`, … */
const remotesCall = (dir: string, limitMs: number) => {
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
  return {
    args: ['-C', dir, 'remote', '-v'],
    options: { env, encoding: 'utf-8' as const, timeout: limitMs },
  };
};

/** Origin's first address before all others, then git's order, as the generated shell functions have it. */
const urlsOf = (out: string): string[] => {
  const lines = out
    .split('\n')
    .map((l) => l.split(/\s+/))
    .filter((w) => w[1]);
  const urls = [...lines.filter((w) => w[0] === 'origin').slice(0, 1), ...lines].map((w) => w[1]);
  return [...new Set(urls)];
};

/** Waits for git: for the command line and the MCP server, never in the app. */
export function readGitRemotes(
  dir: string,
  limitMs = patience(1000),
): RemotesRead {
  if (inNoRepository(dir)) return { urls: [], answered: true };
  const { args, options } = remotesCall(dir, limitMs);
  try {
    const out = execFileSync('git', args, {
      ...options,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { urls: urlsOf(out), answered: true };
  } catch {
    return { urls: [], answered: false };
  }
}

/** The same without holding the caller: the app draws, listens and answers its phone page meanwhile. */
const readGitRemotesAsync = async (
  dir: string,
  limitMs = patience(1000),
): Promise<RemotesRead> => {
  if (inNoRepository(dir)) return { urls: [], answered: true };
  const { args, options } = remotesCall(dir, limitMs);
  const begun = Date.now();
  return new Promise((resolve) => {
    execFile('git', args, options, (error, out) => {
      // Node can end a call at its limit without an error and without its
      // output, when the app itself was busy for that long.
      const cut = !out && Date.now() - begun >= limitMs;
      resolve(
        error || cut
          ? { urls: [], answered: false }
          : { urls: urlsOf(out), answered: true },
      );
    });
  });
};

const lastRemotes = new Map<string, { urls: string[]; config: string }>();

/** Changes when the repository's config does, so with its remotes; '' when that cannot be told. */
const configStamp = (dir: string): string => {
  try {
    const gitDir = commonDirByFiles(dir);
    if (!gitDir) return '';
    const file = path.join(gitDir, 'config');
    const { ino, mtimeMs, size } = fs.statSync(file);
    return `${file} ${ino} ${mtimeMs} ${size}`;
  } catch {
    return '';
  }
};

/**
 * A git that does not answer gives the remotes it gave before, as long as the
 * config is the same file still: whose repository it is decides which account
 * gets the session. Null: that is not known.
 */
const orAsBefore = (
  dir: string,
  config: string,
  { urls, answered }: RemotesRead,
): string[] | null => {
  if (answered) {
    lastRemotes.set(dir, { urls, config });
    return urls;
  }
  const last = lastRemotes.get(dir);
  return last && config && last.config === config ? last.urls : null;
};

/** The remotes alone, for the command line. When they are not known an owner rule may be missed, and that is said on stderr. */
export const gitRemotes = (dir: string, limitMs?: number): string[] => {
  const config = configStamp(dir);
  const urls = orAsBefore(dir, config, readGitRemotes(dir, limitMs));
  if (!urls) {
    console.warn(
      `git did not say whose repository ${dir} is, so a rule for its owner may not have been applied`,
    );
  }
  return urls ?? [];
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
  const choice = chooseCodexAccount(r, {
    claudeLabel,
    launch,
    explicit,
    remotes: hasOwnerRules(r) ? gitRemotes(projectPath) : [],
  });
  return withRealHome(choice);
}

const hasOwnerRules = (r: CodexRegistryFields): boolean =>
  Object.keys(r.codexOrgs || {}).length > 0;

/** Exported as the realpath, as accounts.sh does. (The choice is a fresh object; its account is copied, not the registry's.) */
const withRealHome = (choice: CodexChoice): CodexChoice => {
  if (choice.account) {
    choice.account = {
      ...choice.account,
      home: resolveCodexHome(choice.account.home),
    };
  }
  return choice;
};

/** Just the home, or undefined to leave CODEX_HOME alone. Waits for git: in the app, `askCodexHomeForLaunch`. */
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

export interface CodexHomeAnswer {
  home?: string;
  /** Git did not say whose repository it is, and a rule for its owner would have chosen another account. */
  unsure?: true;
}

/**
 * The same for the app itself, which must never wait for git: it would stand
 * still meanwhile, 0.6 s on a busy Mac and up to 8 s at the limit. It can
 * also say `unsure` where a person sees it; the stderr of an app nobody reads.
 */
export const askCodexHomeForLaunch = async (
  claudeLabel: string | undefined,
  projectPath: string,
  reg?: CodexRegistryFields,
  limitMs?: number,
): Promise<CodexHomeAnswer> => {
  try {
    const r = reg ?? readRegistry();
    if (!getCodexAccounts(r).length) return {};
    const config = configStamp(projectPath);
    const remotes = hasOwnerRules(r)
      ? orAsBefore(
          projectPath,
          config,
          await readGitRemotesAsync(projectPath, limitMs).catch(() => ({
            urls: [],
            answered: false,
          })),
        )
      : [];
    const { account } = withRealHome(
      chooseCodexAccount(r, { claudeLabel, remotes: remotes ?? [] }),
    );
    const others = getCodexAccounts(r).some(
      (a) =>
        a.label !== account?.label &&
        Object.values(r.codexOrgs || {}).includes(a.label),
    );
    return {
      home: account?.home,
      ...(!remotes && others ? { unsure: true as const } : {}),
    };
  } catch {
    return {};
  }
};

/** `CODEX_HOME='<home>' ` to put before a launch command, or ''. */
export const codexEnvPrefix = (home: string | undefined): string =>
  home ? `CODEX_HOME=${shellQuote(home)} ` : '';
