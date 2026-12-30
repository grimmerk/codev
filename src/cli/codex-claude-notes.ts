/**
 * Which file of Claude Code's own notes a Codex thread is pointed at
 * (docs/session-send-design.md § 7c): the auto-memory index of the repository
 * the thread works in. Opt-in, per Codex account:
 * `codev account codex mcp install <label> --claude-notes`.
 *
 * What the thread reads goes to OpenAI, under that Codex account, and the
 * index can hold what several Claude accounts noted (shared memory). So the
 * file is named only to the Codex account that EVERY Claude account would use
 * in that repository, and never when something needed to tell it is missing.
 */
import * as fs from 'fs';
import * as path from 'path';

import { chooseCodexAccount, CodexRegistryFields, resolveCodexHome } from './codex-accounts';
import { readGitRemotes } from './codex-launch';
import { anchorMemoryDir, repositoryRootByFiles } from './memory-dir';

/** Set in the server's command by the installer. A variable: an older server ignores it, and refuses an unknown argument. */
export const CLAUDE_NOTES_VAR = 'CODEV_CLAUDE_NOTES';

export interface NotesFacts {
  folder: string;
  /** The Codex home this server serves; undefined when it does not know. */
  home: string | undefined;
  /** `~/.codex`. */
  defaultHome: string;
  /** CodeV's registry; null when it cannot be read. */
  registry: CodexRegistryFields | null;
  anchorDir: string;
  remotes?: typeof readGitRemotes;
}

/** The index to read, or why none is named. */
export const claudeNotesFor = (f: NotesFacts): { file: string } | { why: string } => {
  if (!f.home) return { why: 'the Codex home is not known' };
  if (!f.registry) return { why: 'the account registry cannot be read' };
  // By files, not by git: Codex does not wait for a slow server.
  const root = repositoryRootByFiles(f.folder);
  // A folder that is no repository (`~/git`) can have notes about many of them.
  if (!root) return { why: root === null ? 'not in a repository' : 'the repository has a layout that only git can read' };
  const file = path.join(anchorMemoryDir(f.anchorDir, f.folder, root), 'MEMORY.md');
  if (/[\r\n]/.test(file) || !fs.existsSync(file)) return { why: 'no notes on this repository' };

  const home = resolveCodexHome(f.home);
  if (!f.registry.codexAccounts?.length) {
    // Nobody registered a Codex account: there is one, the default home.
    return home === resolveCodexHome(f.defaultHome) ? { file } : { why: 'this Codex home is not registered' };
  }
  const hasRules = Object.keys(f.registry.codexOrgs ?? {}).length > 0;
  const remotes = hasRules ? (f.remotes ?? readGitRemotes)(f.folder) : { urls: [], answered: true };
  if (!remotes.answered) return { why: 'git did not say whose repository this is' };
  const claudeAccounts = f.registry.accounts?.length ? f.registry.accounts.map((a) => a.label) : [undefined];
  const homes = claudeAccounts.map((claudeLabel) => {
    const { account } = chooseCodexAccount(f.registry as CodexRegistryFields, { claudeLabel, remotes: remotes.urls });
    return account && resolveCodexHome(account.home);
  });
  return homes.every((h) => h === home)
    ? { file }
    : { why: 'not every Claude account uses this Codex account here (codev account codex org <owner> <label> decides it)' };
};
