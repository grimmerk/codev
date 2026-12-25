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
  /**
   * Work-organisation rule: a git remote owner (lower case) → the Codex
   * label a Claude session launched in that repository uses.
   */
  codexOrgs?: Record<string, string>;
  /**
   * Organisations whose rule is ENFORCED: nothing overrides it, not even an
   * explicit per-command choice (issue #265). A separate list, so a registry
   * written by a build without it keeps `codexOrgs` readable unchanged.
   */
  codexEnforcedOrgs?: string[];
  /** The Claude accounts; only `label` and `defaultCodex` are read here. */
  accounts?: { label: string; defaultCodex?: string }[];
}

// Organisation names as GitHub allows them (letters, digits, single
// hyphens), plus `.` and `_` for other hosts. Embedded in `case` patterns.
const ORG_RE = /^[a-z0-9][a-z0-9._-]*$/;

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
  // Not path.resolve for an absolute path: it collapses `..` lexically, and
  // `alias/../home` must follow the symlink first (realpath does).
  const e = expandHome(p);
  const abs = path.isAbsolute(e) ? e : path.resolve(e);
  const rest: string[] = [];
  let dir = abs;
  for (;;) {
    try {
      // .native (libc realpath): the JS version collapses `..` first.
      return path.join(fs.realpathSync.native(dir), ...rest);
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
  // Nothing may keep pointing at a label that no longer exists: a launch
  // would otherwise fall through to a different account without a word.
  for (const a of reg.accounts || []) {
    if (a.defaultCodex === label) delete a.defaultCodex;
  }
  for (const [org, l] of Object.entries(reg.codexOrgs || {})) {
    if (l === label) {
      delete reg.codexOrgs?.[org];
      reg.codexEnforcedOrgs = (reg.codexEnforcedOrgs || []).filter((x) => x !== org);
    }
  }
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
  for (const a of reg.accounts || []) {
    if (a.defaultCodex === oldLabel) a.defaultCodex = newLabel;
  }
  for (const [org, l] of Object.entries(reg.codexOrgs || {})) {
    if (l === oldLabel && reg.codexOrgs) reg.codexOrgs[org] = newLabel;
  }
}

/**
 * Set (or, with `codexLabel` undefined, clear) the Codex account a Claude
 * account's sessions use by default. Mutates `reg`.
 */
export function setDefaultCodexIn(
  reg: CodexRegistryFields,
  claudeLabel: string,
  codexLabel: string | undefined,
): void {
  const acct = (reg.accounts || []).find((a) => a.label === claudeLabel);
  if (!acct) {
    const known = (reg.accounts || []).map((a) => a.label).join(', ') || 'none';
    throw new Error(`No Claude account "${claudeLabel}" (known: ${known})`);
  }
  if (codexLabel === undefined) {
    delete acct.defaultCodex;
    return;
  }
  findCodexAccount(reg, codexLabel);
  acct.defaultCodex = codexLabel;
}

/** Normalise an organisation name, or throw. */
export function normaliseOrg(org: unknown): string {
  const o = typeof org === 'string' ? org.trim().toLowerCase() : '';
  if (!ORG_RE.test(o)) {
    throw new Error(
      `Invalid organisation ${JSON.stringify(org)} — the owner part of a remote, e.g. github.com/<org>/repo`,
    );
  }
  return o;
}

/**
 * Map a git remote owner to a Codex account (or, with `codexLabel`
 * undefined, remove the mapping). Mutates `reg`.
 */
export function setCodexOrgIn(
  reg: CodexRegistryFields,
  org: string,
  codexLabel: string | undefined,
  // Setting a rule states its enforcement every time: re-adding a rule
  // without it turns enforcement off. New rules are not enforced.
  enforce = false,
): void {
  const o = normaliseOrg(org);
  const enforced = (reg.codexEnforcedOrgs || []).filter((x) => x !== o);
  if (codexLabel === undefined) {
    if (!reg.codexOrgs || !Object.prototype.hasOwnProperty.call(reg.codexOrgs, o)) {
      throw new Error(`No work-organisation rule for "${o}"`);
    }
    delete reg.codexOrgs[o];
    reg.codexEnforcedOrgs = enforced;
    return;
  }
  findCodexAccount(reg, codexLabel);
  reg.codexOrgs = { ...(reg.codexOrgs || {}), [o]: codexLabel };
  reg.codexEnforcedOrgs = enforce ? [...enforced, o] : enforced;
}

/** Is this organisation's rule enforced? */
export const isEnforcedOrg = (reg: CodexRegistryFields, org: string): boolean =>
  (reg.codexEnforcedOrgs || []).includes(org);

/**
 * The owner of a git remote URL, lower-cased: `acme` for
 * `git@github.com:Acme/repo.git`, `https://github.com/acme/repo` and
 * `ssh://git@host:2222/acme/repo`. The generated shell computes the same
 * thing with parameter expansions (`_codev_codex_org_home`); a test runs
 * both on the same URLs, so change them together. Steps: with a scheme
 * (`…://`), drop it and any `user@`, and the host ends at the first `/` (a
 * `:port` stays inside the host); without one (scp form `user@host:path`),
 * drop any `user@`, and the host ends at the first `:`. The owner is what is
 * left up to the next `/`. A plain local path has no owner.
 */
export function remoteOwner(url: string): string {
  let u = url.toLowerCase();
  const scheme = u.indexOf('://');
  if (scheme >= 0) {
    u = u.slice(scheme + 3);
    // The authority ends at the first `/`; a `user@` is stripped only there.
    const slash = u.indexOf('/');
    const authority = slash >= 0 ? u.slice(0, slash) : u;
    if (authority.includes('@')) u = u.slice(u.indexOf('@') + 1);
    const host = u.indexOf('/');
    u = host >= 0 ? u.slice(host + 1) : u;
  } else {
    // scp form `user@host:path` only when nothing before the first `:` is a
    // `/` (git's own rule); otherwise it is a local path, with no owner.
    const colon = u.indexOf(':');
    const before = colon >= 0 ? u.slice(0, colon) : '';
    if (colon < 0 || before.includes('/')) return '';
    u = u.slice(colon + 1);
  }
  const slash = u.indexOf('/');
  return slash >= 0 ? u.slice(0, slash) : u;
}

export type CodexChoice =
  | { account: CodexAccount; why: 'enforced'; org: string }
  | { account: CodexAccount; why: 'explicit' }
  | { account: CodexAccount; why: 'org'; org: string }
  | { account: CodexAccount; why: 'launch' }
  | { account: CodexAccount; why: 'default' }
  | { account: undefined; why: 'none' };

/**
 * Which Codex account to use (issue #265), first match wins:
 *  1. an ENFORCED work-organisation rule for one of the remotes — nothing
 *     overrides it;
 *  2. an explicit per-command choice (`explicit`, the patched plugin's
 *     `--codex <label>`);
 *  3. an ordinary work-organisation rule;
 *  4. the session's launch choice (`launch`, `claude <account> --codex X`) —
 *     below ordinary rules because it lasts the whole session, so a session
 *     that later moves into a work repository must not take its personal
 *     account there;
 *  5. the Claude account's `defaultCodex`; else none (CODEX_HOME inherited).
 * A rule is found on the first remote (origin first) whose owner is mapped.
 * An unknown `explicit` or `launch` label throws, whichever row wins, so a
 * typo is never silent. A rule or default that names a removed label is
 * skipped. Pure.
 */
export function chooseCodexAccount(
  reg: CodexRegistryFields,
  opts: { claudeLabel?: string; remotes?: string[]; launch?: string; explicit?: string },
): CodexChoice {
  // `!== undefined`: an explicit empty label is refused, as the shell does.
  const explicit = opts.explicit !== undefined ? findCodexAccount(reg, opts.explicit) : undefined;
  const launch = opts.launch !== undefined ? findCodexAccount(reg, opts.launch) : undefined;
  const byLabel = (l: string | undefined) =>
    l ? getCodexAccounts(reg).find((a) => a.label === l) : undefined;
  const orgs = reg.codexOrgs || {};
  // An enforced rule on ANY remote wins; otherwise the first remote (origin
  // first) with an ordinary rule. The generated shell does the same.
  let rule: { account: CodexAccount; org: string } | undefined;
  let enforced: { account: CodexAccount; org: string } | undefined;
  for (const url of opts.remotes || []) {
    const org = remoteOwner(url);
    const account = Object.prototype.hasOwnProperty.call(orgs, org)
      ? byLabel(orgs[org])
      : undefined;
    if (!account) continue;
    if (!rule) rule = { account, org };
    if (!enforced && isEnforcedOrg(reg, org)) enforced = { account, org };
  }
  if (enforced) return { ...enforced, why: 'enforced' };
  if (explicit) return { account: explicit, why: 'explicit' };
  if (rule) return { ...rule, why: 'org' };
  if (launch) return { account: launch, why: 'launch' };
  const claude = (reg.accounts || []).find((a) => a.label === opts.claudeLabel);
  const account = byLabel(claude?.defaultCodex);
  if (account) return { account, why: 'default' };
  return { account: undefined, why: 'none' };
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

/**
 * Shell helpers that choose the Codex account of a Claude launch, emitted
 * only when a Codex account exists (see chooseCodexAccount for the rule,
 * which these mirror):
 *  - `_codev_codex_org_home` prints the home mapped to the owner of the
 *    first matching remote (origin first), computed like remoteOwner;
 *  - `_codev_codex_pick <claude-label> "$@"` sets `_codev_cx_home` (empty =
 *    leave CODEX_HOME alone) and `_codev_cx_shift` (how many arguments the
 *    `--codex <label>` / `--codex=<label>` override took); status 2 for an
 *    unknown label;
 *  - `_codev_run <cmd…>` runs the command with CODEX_HOME set when chosen.
 * Pure.
 */
export function generateCodexLaunchSh(reg: CodexRegistryFields): string[] {
  const list = getCodexAccounts(reg);
  if (list.length === 0) return [];
  const homeOf = (l: string | undefined) =>
    l ? list.find((a) => a.label === l)?.home : undefined;
  const orgs = Object.entries(reg.codexOrgs || {})
    .map(([org, l]) => [normaliseOrg(org), homeOf(l)] as const)
    .filter((e): e is readonly [string, string] => !!e[1]);
  const defaults = (reg.accounts || [])
    .map((a) => [a.label, homeOf(a.defaultCodex)] as const)
    .filter((e): e is readonly [string, string] => !!e[1]);
  const L: string[] = [];
  L.push('# --- Codex account of a Claude launch (docs/codex-accounts-design.md §5) ---');
  L.push('#   a remote owned by a work organisation wins, else');
  L.push('#   claude <account> --codex <codex-account> …, else the account default');
  if (orgs.length) {
    // Each matching remote prints E:<home> (enforced rule) or O:<home>; the
    // first E wins, else the first O — as chooseCodexAccount.
    // (Two functions: bash 3.2 cannot parse a `case` inside `$( … )`.)
    L.push('_codev_codex_org_matches() {');
    L.push('  local _u');
    L.push(
      // GIT_DIR and friends would point git at another repository.
      "  { env -u GIT_DIR -u GIT_COMMON_DIR -u GIT_WORK_TREE -u GIT_CEILING_DIRECTORIES -u GIT_DISCOVERY_ACROSS_FILESYSTEM git remote get-url origin 2>/dev/null; env -u GIT_DIR -u GIT_COMMON_DIR -u GIT_WORK_TREE -u GIT_CEILING_DIRECTORIES -u GIT_DISCOVERY_ACROSS_FILESYSTEM git remote -v 2>/dev/null | LC_ALL=C awk '{print $2}'; } | LC_ALL=C tr '[:upper:]' '[:lower:]' |",
    );
    L.push('  while IFS= read -r _u; do');
    L.push('    case "$_u" in');
    L.push('      *://*)');
    L.push('        _u=${_u#*://}');
    L.push('        case "${_u%%/*}" in *@*) _u=${_u#*@} ;; esac');
    L.push('        case "$_u" in */*) _u=${_u#*/} ;; esac ;;');
    L.push('      *:*)');
    L.push('        case "${_u%%:*}" in */*) _u= ;; *) _u=${_u#*:} ;; esac ;;');
    L.push('      *) _u= ;;');
    L.push('    esac');
    L.push('    _u=${_u%%/*}');
    L.push('    case "$_u" in');
    const enforcedSet = new Set((reg.codexEnforcedOrgs || []).map((o) => o.toLowerCase()));
    for (const [org, home] of orgs) {
      L.push(`      ${org}) echo "${enforcedSet.has(org) ? 'E' : 'O'}:${home}" ;;`);
    }
    L.push('    esac');
    L.push('  done');
    L.push('}');
    L.push('_codev_codex_org_home() {');
    // By the shell itself: a `claude` on a busy Mac waits for every program here.
    // A pipe and no here-document, which needs a file in the temp folder: where
    // none can be written, an enforced rule would be skipped without a word.
    L.push('  _codev_codex_org_matches | {');
    L.push('    local _h _e= _o=');
    L.push('    while IFS= read -r _h; do');
    L.push('      case "$_h" in');
    L.push('        E:*) [ -n "$_e" ] || _e="${_h#E:}" ;;');
    L.push('        O:*) [ -n "$_o" ] || _o="${_h#O:}" ;;');
    L.push('      esac');
    L.push('    done');
    L.push('    _h="${_e:-$_o}"');
    L.push('    [ -z "$_h" ] || echo "$_h"');
    L.push('  }');
    L.push('  return 0');
    L.push('}');
  }
  const known = list.map((a) => a.label).join(' ');
  L.push('_codev_codex_pick() {');
  L.push('  _codev_cx_home=; _codev_cx_shift=0');
  L.push('  local _cl="$1" _x=');
  L.push('  shift');
  L.push('  case "${1-}" in');
  L.push('    --codex) _x="${2-}"; _codev_cx_shift=2 ;;');
  L.push('    --codex=*) _x="${1#--codex=}"; _codev_cx_shift=1 ;;');
  L.push('  esac');
  // #265: a launch --codex is the session default (row 4). It is checked
  // first (an unknown label stops the launch), but a work-organisation rule
  // for the launch folder (rows 1 and 3) still wins over it.
  L.push('  local _lx=');
  L.push('  if [ "$_codev_cx_shift" != 0 ]; then');
  L.push('    case "$_x" in');
  for (const a of list) L.push(`      ${a.label}) _lx="${a.home}" ;;`);
  L.push(
    `      *) echo "codev: no Codex account '$_x' (known: ${known})" >&2; return 2 ;;`,
  );
  L.push('    esac');
  L.push('  fi');
  if (orgs.length) {
    L.push('  _codev_cx_home=$(_codev_codex_org_home)');
    L.push('  [ -n "$_codev_cx_home" ] && return 0');
  }
  L.push('  if [ -n "$_lx" ]; then _codev_cx_home="$_lx"; return 0; fi');
  if (defaults.length) {
    L.push('  case "$_cl" in');
    for (const [label, home] of defaults) {
      L.push(`    ${label}) _codev_cx_home="${home}" ;;`);
    }
    L.push('  esac');
  }
  L.push('  return 0');
  L.push('}');
  L.push(
    '_codev_run() { if [ -n "$_codev_cx_home" ]; then CODEX_HOME="$_codev_cx_home" "$@"; else "$@"; fi; }',
  );
  return L;
}

/**
 * What a generated Claude launcher puts before its command: choose the
 * Codex account, drop the override arguments, run with CODEX_HOME. Empty
 * without Codex accounts, so the launchers stay as they were.
 */
export const codexLaunchPrefix = (
  reg: CodexRegistryFields,
  claudeLabel: string | undefined,
): string =>
  getCodexAccounts(reg).length === 0
    ? ''
    : `_codev_codex_pick ${claudeLabel || '""'} "$@" || return $?; shift $_codev_cx_shift; _codev_run `;

/** Does this home hold a login file? Checks existence only, never reads it. */
export const codexHomeHasLogin = (home: string): boolean => {
  try {
    return fs.existsSync(path.join(home, 'auth.json'));
  } catch {
    return false;
  }
};
