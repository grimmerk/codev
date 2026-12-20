/**
 * Codex accounts in CodeV's registry (docs/codex-accounts-design.md).
 *
 * The Codex CLI keeps everything account-specific — the login (`auth.json`),
 * config, sessions, SQLite state, the app-server daemon socket — under
 * `CODEX_HOME` (default `~/.codex`). One home per account is the only scheme
 * that runs two accounts side by side, the same way CodeV runs one
 * `CLAUDE_CONFIG_DIR` per Claude account.
 *
 * Codex accounts are a SEPARATE list from the Claude accounts
 * (`codexAccounts` in accounts.json): the pairing between the two is not
 * one-to-one, and the labels live in a different namespace (`codex <label>`
 * vs `claude <label>`), so a Codex `main` and a Claude `main` can coexist.
 *
 * A home is always stored, and exported, as its realpath: a `CODEX_HOME`
 * that runs through a symlink makes the Codex desktop app leak workers until
 * it runs out of memory (openai/codex#39732).
 *
 * Everything here that takes a registry is pure; the file-system steps
 * (creating the folder, resolving the realpath) live in the thin wrappers in
 * account-manager.ts, so the rules can be tested without touching the user's
 * real registry.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface CodexAccount {
  label: string;
  /** Absolute realpath of this account's CODEX_HOME. */
  home: string;
}

/** The registry fields this module reads and writes. */
export interface CodexRegistryFields {
  codexAccounts?: CodexAccount[];
}

// Labels become shell function names (`codex-<label>`) and `case` patterns.
const LABEL_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

/**
 * Labels that would shadow a Codex subcommand in the `codex <label>`
 * dispatcher (`codex exec …` must still reach the real `exec`). Taken from
 * `codex --help` on codex-cli 0.178.0; `default` is reserved for the same
 * reason as on the Claude side.
 */
export const RESERVED_CODEX_LABELS = new Set([
  'default',
  // `codex-accounts` is the generated listing function.
  'accounts',
  'agents',
  'exec',
  'e',
  'review',
  'login',
  'logout',
  'mcp',
  'plugin',
  'app-server',
  'remote-control',
  'app',
  'completion',
  'update',
  'doctor',
  'sandbox',
  'debug',
  'resume',
  'queue',
  'archive',
  'delete',
  'migrate-rollouts',
  'migrate-nfs-db',
  'unarchive',
  'fork',
  'exec-server',
  'features',
  'help',
]);

// Homes are embedded, double-quoted, into the generated accounts.sh.
const SHELL_UNSAFE = /["`$\\\r\n;|&<>()]/;

export const expandHome = (p: string): string =>
  p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;

/** Throws unless `label` is usable as a Codex account label. */
export function assertCodexLabel(label: unknown): asserts label is string {
  if (typeof label !== 'string' || !LABEL_RE.test(label)) {
    throw new Error(
      `Invalid Codex account label ${JSON.stringify(label)} — use a letter followed by letters/digits/-/_`,
    );
  }
  if (RESERVED_CODEX_LABELS.has(label)) {
    throw new Error(
      `"${label}" is reserved: it is a codex subcommand (or 'default'), so \`codex ${label}\` could not mean the account`,
    );
  }
}

/** Throws unless `home` is an absolute path safe to embed in shell. */
export function assertCodexHome(home: unknown): asserts home is string {
  if (typeof home !== 'string' || home.length === 0) {
    throw new Error(
      `Invalid CODEX_HOME ${JSON.stringify(home)} (must be a non-empty path)`,
    );
  }
  if (!path.isAbsolute(home)) {
    throw new Error(`CODEX_HOME must be an absolute path (got "${home}")`);
  }
  if (SHELL_UNSAFE.test(home)) {
    throw new Error(
      `Unsafe shell characters in CODEX_HOME "${home}" (quotes, $, backticks, ; | & < > ( ) are not allowed)`,
    );
  }
}

/**
 * The path a home should be stored and exported as: its realpath (symlinks
 * resolved, `~` expanded). For a folder that does not exist yet, the
 * nearest existing ancestor is resolved and the rest appended, so a missing
 * home under a symlinked parent is canonical too. Reads the file system;
 * never writes.
 */
export function resolveCodexHome(p: string): string {
  const abs = path.resolve(expandHome(p));
  const rest: string[] = [];
  let dir = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return abs;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

/** The default home for a new label: `~/.codex-<label>`. */
export const defaultCodexHome = (label: string): string =>
  path.join(os.homedir(), `.codex-${label}`);

export const getCodexAccounts = (reg: CodexRegistryFields): CodexAccount[] =>
  Array.isArray(reg.codexAccounts) ? reg.codexAccounts : [];

/** The Codex account with this label; throws naming the known labels. */
export function findCodexAccount(
  reg: CodexRegistryFields,
  label: string,
): CodexAccount {
  const list = getCodexAccounts(reg);
  const found = list.find((a) => a.label === label);
  if (!found) {
    const known = list.map((a) => a.label).join(', ') || 'none';
    throw new Error(`No Codex account "${label}" (known: ${known})`);
  }
  return found;
}

/**
 * Add a Codex account to `reg` (mutates and returns the entry). `home` must
 * already be resolved (see resolveCodexHome); it is checked, not resolved.
 */
export function addCodexAccountTo(
  reg: CodexRegistryFields,
  label: string,
  home: string,
): CodexAccount {
  assertCodexLabel(label);
  assertCodexHome(home);
  const list = getCodexAccounts(reg);
  if (list.some((a) => a.label === label)) {
    throw new Error(`Codex account "${label}" already exists`);
  }
  // One home = one account: two labels on one home would be one login
  // under two names, and a session would show either one.
  const dup = list.find((a) => path.resolve(a.home) === path.resolve(home));
  if (dup) {
    throw new Error(
      `That CODEX_HOME is already registered as "${dup.label}" (${home})`,
    );
  }
  const entry: CodexAccount = { label, home };
  reg.codexAccounts = [...list, entry];
  return entry;
}

/** Remove a Codex account from `reg` (mutates). The home is left on disk. */
export function removeCodexAccountFrom(
  reg: CodexRegistryFields,
  label: string,
): CodexAccount {
  const removed = findCodexAccount(reg, label);
  reg.codexAccounts = getCodexAccounts(reg).filter((a) => a.label !== label);
  return removed;
}

/** Rename a Codex account's label in `reg` (mutates). The home is unchanged. */
export function renameCodexAccountIn(
  reg: CodexRegistryFields,
  oldLabel: string,
  newLabel: string,
): void {
  const acct = findCodexAccount(reg, oldLabel);
  assertCodexLabel(newLabel);
  if (getCodexAccounts(reg).some((a) => a.label === newLabel)) {
    throw new Error(`Codex account "${newLabel}" already exists`);
  }
  acct.label = newLabel;
}

/**
 * A copy of `reg` whose Codex homes are re-resolved to their realpath, so a
 * hand-edited registry that names a symlink still exports the real folder.
 */
export function withRealCodexHomes<T extends CodexRegistryFields>(
  reg: T,
  resolve: (p: string) => string = resolveCodexHome,
): T {
  if (!Array.isArray(reg.codexAccounts)) return reg;
  return {
    ...reg,
    // Only absolute homes are resolved. A missing or relative one is passed
    // on unchanged, so the generator refuses it rather than exporting a path
    // under the current directory.
    codexAccounts: reg.codexAccounts.map((a) => {
      const home = typeof a.home === 'string' ? expandHome(a.home) : a.home;
      return typeof home === 'string' && path.isAbsolute(home)
        ? { ...a, home: resolve(home) }
        : a;
    }),
  };
}

/** `env` prefix that launches the real codex binary on this account. */
export const codexEnv = (a: CodexAccount): string =>
  `env CODEX_HOME="${a.home}" codex `;

/**
 * The Codex section of accounts.sh: `codex-<label>` functions, the
 * `codex <label> …` dispatcher and `codex-accounts`. Empty when no Codex
 * account is configured, so the file stays exactly as before for everyone
 * else. Pure.
 *
 * Bare `codex` (no label) runs the real binary unchanged: it keeps whatever
 * CODEX_HOME the shell already has — inside a Claude session CodeV launched
 * with a Codex account, that is the session's account.
 */
export function generateCodexSh(reg: CodexRegistryFields): string[] {
  const list = getCodexAccounts(reg);
  if (list.length === 0) return [];
  list.forEach((a) => {
    assertCodexLabel(a.label);
    assertCodexHome(a.home);
  });
  const pad = Math.max(...list.map((a) => a.label.length));
  const L: string[] = [];
  L.push('# --- Codex accounts: one CODEX_HOME per account ---');
  L.push('#   codex <account> …   -> that account   (e.g. codex work resume)');
  L.push('#   codex-<account> …   -> equivalent function form');
  L.push('#   codex …             -> the real codex, CODEX_HOME as inherited');
  L.push('#   codex-accounts      -> list Codex accounts');
  for (const a of list) {
    L.push(`codex-${a.label}() { ${codexEnv(a)}"$@"; }`);
  }
  L.push('codex() {');
  L.push('  case "$1" in');
  for (const a of list) {
    L.push(`    ${a.label}) shift; ${codexEnv(a)}"$@" ;;`);
  }
  L.push('    *) command codex "$@" ;;');
  L.push('  esac');
  L.push('}');
  L.push('codex-accounts() {');
  L.push('  echo "codex accounts (CODEX_HOME per account):"');
  for (const a of list) {
    L.push(`  echo "  ${a.label.padEnd(pad)}   ${a.home}"`);
  }
  L.push('  echo "  this shell: CODEX_HOME=${CODEX_HOME:-(unset, codex uses ~/.codex)}"');
  L.push('}');
  return L;
}

/** Does this home hold a login file? Checks existence only, never reads it. */
export const codexHomeHasLogin = (home: string): boolean => {
  try {
    return fs.existsSync(path.join(home, 'auth.json'));
  } catch {
    return false;
  }
};
