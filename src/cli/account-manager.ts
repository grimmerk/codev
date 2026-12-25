/**
 * CodeV multi-account registry manager (shared).
 *
 * The SINGLE source of truth for:
 *   1. reading/writing  ~/.config/codev/accounts.json  (the registry), and
 *   2. generating       ~/.config/codev/accounts.sh    (the shell integration).
 *
 * Consumed by BOTH the standalone `codev account` CLI (src/cli/codev-account.ts)
 * and — later — CodeV's Electron main process (Accounts UI, Batch 2b). Keeping
 * one generator here avoids two implementations drifting apart. The reader in
 * src/accounts.ts consumes the same accounts.json.
 *
 * Account model (docs/multi-account-support-design.md §3.4):
 *   - DEFAULT account = ~/.claude, launched with NO CLAUDE_CONFIG_DIR
 *                       (its .claude.json is at ~/.claude.json, HOME level).
 *   - EXTRA accounts   = ~/.claude-<label>, launched with CLAUDE_CONFIG_DIR=<dir>
 *                       (self-contained, <dir>/.claude.json).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  addCodexAccountTo,
  assertCodexHome,
  assertCodexLabel,
  type CodexAccount,
  codexLaunchPrefix,
  codexHomeHasLogin,
  defaultCodexHome,
  generateCodexLaunchSh,
  generateCodexSh,
  getCodexAccounts,
  removeCodexAccountFrom,
  renameCodexAccountIn,
  normaliseOrg,
  setCodexOrgIn,
  setDefaultCodexIn,
  resolveCodexHome,
  withRealCodexHomes,
} from './codex-accounts';
import { memoryShellHelper } from './memory-dir';

export interface RegistryAccount {
  label: string;
  dir: string; // config dir (session data lives under <dir>/projects, /sessions)
  identityFile: string; // .claude.json path
  configDirEnv: string | null; // CLAUDE_CONFIG_DIR at launch; null => anchor account
  // The anchor is the machine's ~/.claude account (identity at HOME
  // .claude.json, launched with NO CLAUDE_CONFIG_DIR). Distinct from the
  // GLOBAL DEFAULT (`defaultAccount` below, what bare `claude` opens) — the
  // field was historically called `isDefault`, which conflated the two.
  isAnchor: boolean;
  // Redirect this account's auto-memory to the anchor's, per project, at every
  // launch (see memory-dir.ts). Anchor accounts ignore it — their memory is
  // already the shared copy.
  shareMemoryWithAnchor?: boolean;
  // The Codex account (label in `codexAccounts`) this account's sessions use
  // when no work-organisation rule applies (docs/codex-accounts-design.md §5).
  defaultCodex?: string;
  email?: string;
  org?: string;
  subscription?: string;
  loggedIn?: boolean;
}

export interface Registry {
  version: number;
  defaultAccount?: string; // label bare `claude` resolves to
  appPath?: string; // CodeV.app bundle root (recorded by the app on launch)
  appExec?: string; // full app-binary path (survives .app renames)
  accounts: RegistryAccount[];
  // Codex accounts, a separate list (docs/codex-accounts-design.md): one
  // CODEX_HOME per account, stored as its realpath.
  codexAccounts?: CodexAccount[];
  // Work-organisation rule: git remote owner (lower case) → Codex label.
  codexOrgs?: Record<string, string>;
  // Organisations whose rule is enforced (#265): nothing overrides them.
  codexEnforcedOrgs?: string[];
}

type Identity = Partial<Pick<RegistryAccount, 'email' | 'org' | 'loggedIn'>>;

export const CONFIG_DIR = path.join(os.homedir(), '.config', 'codev');
export const REGISTRY_PATH = path.join(CONFIG_DIR, 'accounts.json');
export const ACCOUNTS_SH_PATH = path.join(CONFIG_DIR, 'accounts.sh');
export const ZSHRC_PATH = path.join(os.homedir(), '.zshrc');

const ZSHRC_BEGIN = '# >>> codev accounts >>>';
const ZSHRC_END = '# <<< codev accounts <<<';

// Labels become shell function names + case branches, so keep them safe.
const LABEL_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

// 'default' is reserved: it already names the dispatcher's global-default
// concept (the `default` badge, `codev account default`) — an account with
// that name would be permanently confusing.
const RESERVED_LABELS = new Set(['default']);

export const expandHome = (p: string): string =>
  typeof p === 'string' && p.startsWith('~')
    ? path.join(os.homedir(), p.slice(1))
    : p;

const defaultDir = (): string => path.join(os.homedir(), '.claude');

/** Absolute path under $HOME → `$HOME/…` for generated shell (expands at runtime). */
const toShellPath = (p: string): string => {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep)
    ? '$HOME' + p.slice(home.length)
    : p;
};

/** Absolute path under $HOME → `~/…` for human-readable display. */
const toTildePath = (p: string): string => {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep)
    ? '~' + p.slice(home.length)
    : p;
};

/** Is this dir the ANCHOR account's (~/.claude, HOME .claude.json)? */
const isAnchorDir = (dir: string): boolean =>
  path.resolve(expandHome(dir)) === defaultDir();

// Registry dirs get embedded (double-quoted) into the generated accounts.sh and
// into `case` patterns. Reject shell-dangerous characters so a hand-edited
// registry or a crafted `--dir` can't inject code when accounts.sh is sourced.
const SHELL_UNSAFE_DIR = /["`$\\\r\n;|&<>()]/;
const assertSafeDir = (dir: unknown): void => {
  if (typeof dir !== 'string' || dir.length === 0) {
    throw new Error(
      `Invalid account path ${JSON.stringify(dir)} (must be a non-empty string)`,
    );
  }
  if (SHELL_UNSAFE_DIR.test(dir)) {
    throw new Error(
      `Unsafe shell characters in account dir "${dir}" (quotes, $, backticks, ; | & < > ( ) are not allowed)`,
    );
  }
};

// Labels are embedded as function names (`claude-<label>`) and `case` patterns.
// `add` already enforces LABEL_RE, but a hand-edited registry bypasses `add`,
// so re-validate at generation time too.
const assertSafeLabel = (label: unknown): void => {
  if (typeof label !== 'string' || !LABEL_RE.test(label)) {
    throw new Error(
      `Invalid account label ${JSON.stringify(label)} — must start with a letter and use only letters/digits/-/_`,
    );
  }
};

function stripUndefined<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// registry read / write
// ---------------------------------------------------------------------------

/**
 * Normalize a parsed registry (shape defaults + anchor inference for partial
 * hand-written entries). Pure — returns a normalized copy.
 */
export function normalizeRegistry(raw: unknown): Registry {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Registry;
  const accounts = (Array.isArray(src.accounts) ? src.accounts : []).map(
    (a: RegistryAccount) => ({
      ...a,
      // When the flag is absent (partial hand-written entry), the dir is the
      // ground truth: ~/.claude IS the anchor by definition.
      isAnchor: a.isAnchor ?? isAnchorDir(String(a.dir || '')),
    }),
  );
  return { ...src, version: src.version || 1, accounts };
}

export function readRegistry(): Registry {
  if (!fs.existsSync(REGISTRY_PATH)) {
    // No hardcoded default — the first added account becomes the default, and
    // resolveDefaultLabel falls back to the anchor. Avoids a dangling reference.
    return { version: 1, accounts: [] };
  }
  return normalizeRegistry(JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf-8')));
}

export function writeRegistry(reg: Registry): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(reg, null, 2) + '\n', 'utf-8');
}

/** Best-effort identity from an account's .claude.json (email/org/loggedIn). */
export function readIdentity(identityFile: string): Identity {
  try {
    const j = JSON.parse(fs.readFileSync(expandHome(identityFile), 'utf-8'));
    const o = j.oauthAccount || {};
    return stripUndefined({
      email: o.emailAddress,
      org: o.organizationName,
      loggedIn: o.emailAddress ? true : undefined,
    });
  } catch {
    return {};
  }
}

/** An account's settings.json lives inside its config dir (anchor included). */
export const getSettingsPath = (
  account: Pick<RegistryAccount, 'dir'>,
): string => path.join(expandHome(account.dir), 'settings.json');

/** Label bare `claude` maps to (defaultAccount if valid, else the anchor). */
export function resolveDefaultLabel(reg: Registry): string | undefined {
  const accounts = reg.accounts || [];
  if (
    reg.defaultAccount &&
    accounts.some((a) => a.label === reg.defaultAccount)
  ) {
    return reg.defaultAccount;
  }
  const anchor = accounts.find((a) => a.isAnchor) || accounts[0];
  return anchor ? anchor.label : undefined;
}

// ---------------------------------------------------------------------------
// accounts.sh generation (the ONE generator)
// ---------------------------------------------------------------------------

/**
 * Full command that launches an account's claude, bypassing the claude()
 * dispatcher. `env` runs the real binary (no shell-function recursion) and lets
 * us set — or explicitly unset — CLAUDE_CONFIG_DIR.
 */
function launchCmd(
  account: RegistryAccount | undefined,
  // A session launch, as opposed to `claude-whoami`'s `auth status`: only a
  // session needs its auto-memory redirected.
  forSession = false,
): string {
  if (!account || !account.configDirEnv) {
    // Default/anchor account: unset CLAUDE_CONFIG_DIR so a stray exported value
    // can't hijack it (§3.4). The anchor's memory is already the shared one.
    return 'env -u CLAUDE_CONFIG_DIR claude ';
  }
  // Computed per launch, not baked in: the directory depends on the repository
  // the shell is sitting in when the command runs.
  const memory =
    forSession && account.shareMemoryWithAnchor === true
      ? '--settings "$(_codev_memory_settings)" '
      : '';
  return `env CLAUDE_CONFIG_DIR="${toShellPath(expandHome(account.configDirEnv))}" claude ${memory}`;
}

/** Render the accounts.sh contents from a registry object. Pure function. */
export function generateAccountsSh(reg: Registry): string {
  const accounts = reg.accounts || [];
  // Validate EVERY value embedded into the shell: dir (whoami case + list
  // display) AND configDirEnv (the launcher's CLAUDE_CONFIG_DIR). They usually
  // match, but a hand-edited registry could diverge them.
  accounts.forEach((a) => {
    assertSafeLabel(a.label);
    assertSafeDir(expandHome(a.dir));
    // null configDirEnv = the default account (no env); any other value must be
    // a valid, non-empty, injection-free path.
    if (a.configDirEnv !== null) assertSafeDir(expandHome(a.configDirEnv));
  });
  const defaultLabel = resolveDefaultLabel(reg);
  const defaultAccount = accounts.find((a) => a.label === defaultLabel);
  const pad = Math.max(0, ...accounts.map((a) => a.label.length));

  const L: string[] = [];
  L.push(
    '# CodeV multi-account shell integration — GENERATED FILE (safe to delete).',
  );
  L.push('# Source of truth: ~/.config/codev/accounts.json');
  L.push(
    '# Regenerated by `codev account` / CodeV — manual edits here will be lost.',
  );
  L.push(
    '# To uninstall: `codev account uninstall` (removes the ~/.zshrc block).',
  );
  L.push('#');
  L.push(
    '# Model: one Claude Code config dir per account (CLAUDE_CONFIG_DIR).',
  );
  L.push(
    '#   - DEFAULT account: NO CLAUDE_CONFIG_DIR (config at ~/.claude.json + ~/.claude/).',
  );
  L.push(
    '#   - EXTRA accounts:  CLAUDE_CONFIG_DIR=<dir>, fully self-contained.',
  );
  L.push('#');
  L.push('# Usage:');
  L.push(
    `#   claude              -> ${defaultLabel || '(none)'} (default account)`,
  );
  L.push('#   claude <account> …  -> that account   (e.g. claude work -r)');
  L.push('#   claude-<account> …  -> equivalent function form');
  L.push(
    '#   claude-whoami       -> which account bare `claude` resolves to here',
  );
  L.push('#   claude-accounts     -> list configured accounts');
  L.push(
    '# All native flags pass through, e.g. `claude work -r`, `claude-work mcp list`.',
  );
  L.push('');
  // The helper the launchers below call. Emitted only when an account shares
  // memory, so the generated file stays as short as it was for everyone else.
  // The launchers below call the helper whenever an account carries the flag,
  // so the helper has to exist in exactly those cases — including a partial
  // registry with no anchor marked, which falls back the way getAnchorDir does.
  if (
    accounts.some((a) => a.shareMemoryWithAnchor === true && a.configDirEnv)
  ) {
    const anchor = accounts.find((a) => a.isAnchor);
    L.push(
      memoryShellHelper(
        path.resolve(
          anchor ? expandHome(anchor.dir) : path.join(os.homedir(), '.claude'),
        ),
      ),
    );
    L.push('');
  }
  const codexLaunch = generateCodexLaunchSh(reg);
  if (codexLaunch.length) {
    L.push(...codexLaunch);
    L.push('');
  }
  const cx = (label: string | undefined): string =>
    codexLaunchPrefix(reg, label);
  L.push('# --- per-account launchers (full passthrough via "$@") ---');
  for (const a of accounts) {
    L.push(`claude-${a.label}() { ${cx(a.label)}${launchCmd(a, true)}"$@"; }`);
  }
  L.push('');
  L.push(
    '# --- dispatcher: `claude <account> [args...]`, else the default account ---',
  );
  L.push(
    '# `env` runs the real claude binary, bypassing this function (no recursion).',
  );
  L.push('claude() {');
  L.push('  case "$1" in');
  for (const a of accounts) {
    L.push(`    ${a.label}) shift; ${cx(a.label)}${launchCmd(a, true)}"$@" ;;`);
  }
  L.push(`    *) ${cx(defaultLabel)}${launchCmd(defaultAccount, true)}"$@" ;;`);
  L.push('  esac');
  L.push('}');
  L.push('');
  // #161: a shell integration that loads after ~/.zshrc can replace the
  // dispatcher above — cmux's does — and then `claude work` hands "work" to
  // Claude Code as the first prompt, under the default account, silently.
  // Re-defining claude() would fight that integration, so this only warns:
  // a preexec hook that, when claude() is no longer the function defined
  // here and the command line is `claude <account> …`, prints one line
  // before it runs. Costs one string compare per command otherwise. zsh only
  // (the body is parsed but never run by bash).
  const caseLabels = accounts.map((a) => a.label).join('|');
  if (caseLabels) {
    L.push('# --- warn when something replaced the dispatcher (e.g. cmux, #161) ---');
    L.push('if [ -n "${ZSH_VERSION:-}" ]; then');
    L.push('  typeset -g _codev_claude_fn="${functions[claude]-}"');
    L.push('  _codev_claude_replaced() {');
    L.push(
      '    [[ "${functions[claude]-}" != "$_codev_claude_fn" || -n "${aliases[claude]-}" ]]',
    );
    L.push('  }');
    L.push('  _codev_claude_check() {');
    L.push('    _codev_claude_replaced || return 0');
    L.push('    local -a _w');
    L.push('    _w=(${(z)1})');
    L.push('    [[ "${_w[1]-}" == claude ]] || return 0');
    L.push('    case "${_w[2]-}" in');
    L.push(
      `      ${caseLabels}) print -u2 -r -- "codev: 'claude' in this shell is not CodeV's account dispatcher (something loaded after ~/.zshrc replaced it; cmux does), so 'claude \${_w[2]}' starts the default account with '\${_w[2]}' as its first prompt. Use claude-\${_w[2]} instead." ;;`,
    );
    L.push('    esac');
    L.push('  }');
    L.push(
      '  autoload -Uz add-zsh-hook 2>/dev/null && add-zsh-hook preexec _codev_claude_check',
    );
    L.push('fi');
    L.push('');
  }
  L.push(
    '# claude-whoami: which account bare `claude` resolves to here (the default).',
  );
  L.push(
    '# Bare `claude` always routes through the dispatcher `*)` to the default,',
  );
  L.push('# regardless of any CLAUDE_CONFIG_DIR already set in this shell.');
  L.push('claude-whoami() {');
  L.push(`  echo "bare 'claude' here -> ${defaultLabel || '(none)'}"`);
  L.push('  if [ -n "$CLAUDE_CONFIG_DIR" ]; then');
  L.push(
    '    echo "  note: shell exports CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR (affects command claude, not the dispatcher)"',
  );
  L.push('  fi');
  if (caseLabels) {
    // The line above is the dispatcher's answer; with it replaced (#161),
    // bare claude goes wherever the replacement sends it.
    L.push(
      '  if [ -n "${ZSH_VERSION:-}" ] && _codev_claude_replaced 2>/dev/null; then',
    );
    L.push(
      '    echo "  warning: claude() was replaced after accounts.sh loaded (cmux does this), so claude <account> does not switch accounts here; use claude-<account>"',
    );
    L.push('  fi');
  }
  L.push(`  ${launchCmd(defaultAccount)}auth status 2>/dev/null`);
  L.push('}');
  L.push('');
  L.push('# claude-accounts: list configured accounts.');
  L.push('claude-accounts() {');
  L.push(
    `  echo "codev accounts (bare 'claude' = ${defaultLabel || 'none'}):"`,
  );
  for (const a of accounts) {
    const star = a.label === defaultLabel ? '*' : ' ';
    L.push(`  echo "  ${star} ${a.label.padEnd(pad)}   ${toTildePath(a.dir)}"`);
  }
  L.push(
    '  echo "  identity: run claude-whoami, or claude <acct> auth status"',
  );
  L.push('}');
  const codexLines = generateCodexSh(reg);
  if (codexLines.length) {
    L.push('');
    L.push(...codexLines);
  }
  if (reg.appPath) {
    assertSafeDir(expandHome(reg.appPath));
    const appPath = toShellPath(expandHome(reg.appPath));
    // Prefer the recorded binary path: the executable inside Contents/MacOS
    // keeps its original name ("CodeV") even if the user renames the .app
    // bundle, so deriving it from the bundle name would break on rename.
    let exec: string;
    if (reg.appExec) {
      assertSafeDir(expandHome(reg.appExec));
      exec = toShellPath(expandHome(reg.appExec));
    } else {
      const exe = path.basename(expandHome(reg.appPath), '.app');
      exec = `${appPath}/Contents/MacOS/${exe}`;
    }
    L.push('');
    L.push('# codev CLI — `codev account` and `codev session`, bundled inside the');
    L.push('# CodeV app.');
    L.push(
      '# ELECTRON_RUN_AS_NODE runs the app binary as plain Node (no system',
    );
    L.push(
      '# Node needed). CodeV refreshes this file on every launch, so a moved',
    );
    L.push('# app self-heals the path below.');
    const cli = (name: string): string =>
      `ELECTRON_RUN_AS_NODE=1 "${exec}" "${appPath}/Contents/Resources/cli/${name}.js"`;
    L.push('codev() {');
    L.push('  case "$1" in');
    L.push('    session)');
    L.push('      shift');
    // `resume` prints the command and THIS shell runs it, so claude is a
    // child of the user's shell — not of the app binary, which CodeV's
    // terminal detection would otherwise find in the process tree. The CLI
    // keeps stdout for the command alone (help and errors go to stderr), and
    // a non-zero status means there is nothing to run.
    L.push('      if [ "$1" = "resume" ]; then');
    L.push('        local _codev_resume');
    L.push(`        _codev_resume=$(${cli('codev-session')} "$@") || return $?`);
    L.push('        [ -n "$_codev_resume" ] || return 0');
    L.push('        eval "$_codev_resume"');
    L.push('      else');
    L.push(`        ${cli('codev-session')} "$@"`);
    L.push('      fi');
    L.push('      ;;');
    L.push(`    queue) shift; ${cli('codev-queue')} "$@" ;;`);
    L.push(`    *) ${cli('codev-account')} "$@" ;;`);
    L.push('  esac');
    L.push('}');
    // Tab completion (zsh). Labels are baked in and refresh on regenerate,
    // like everything else in this file. The function body is only PARSED by
    // bash (never registered/executed there), so the file stays
    // bash-sourceable; registration is guarded for zsh + a loaded compinit.
    const allLabels = accounts.map((a) => a.label).join(' ');
    const removable = accounts
      .filter((a) => !a.isAnchor)
      .map((a) => a.label)
      .join(' ');
    L.push('');
    L.push('# Tab completion for codev (zsh; needs compinit loaded).');
    L.push('_codev() {');
    L.push('  if (( CURRENT == 2 )); then');
    L.push('    compadd account session queue');
    L.push('  elif (( CURRENT == 3 )) && [ "${words[2]}" = "session" ]; then');
    L.push('    compadd list show view search self resume send threads help');
    L.push('  elif (( CURRENT == 3 )) && [ "${words[2]}" = "queue" ]; then');
    L.push('    compadd run show hold release install help');
    L.push('  elif (( CURRENT == 3 )) && [ "${words[2]}" = "account" ]; then');
    L.push(
      '    compadd list add default remove rm rename share unshare share-memory sync-settings regenerate show install uninstall codex help',
    );
    L.push('  elif (( CURRENT == 4 )) && [ "${words[2]}" = "account" ]; then');
    L.push('    case "${words[3]}" in');
    L.push('      codex) compadd list add remove rm rename default org which ;;');
    if (allLabels) L.push(`      default|rename) compadd ${allLabels} ;;`);
    if (removable) {
      L.push(
        `      remove|rm|share|unshare|share-memory|sync-settings) compadd ${removable} ;;`,
      );
    }
    L.push('    esac');
    L.push('  elif (( CURRENT == 5 )) && [ "${words[2]}" = "account" ]; then');
    L.push('    case "${words[3]}" in');
    L.push('      share|unshare) compadd claude-md skills commands ;;');
    L.push('      share-memory) compadd on off ;;');
    L.push(
      '      sync-settings) compadd statusLine model effortLevel theme ;;',
    );
    const codexLabels = getCodexAccounts(reg)
      .map((a) => a.label)
      .join(' ');
    if (codexLabels) {
      L.push(
        `      codex) case "\${words[4]}" in remove|rm|rename) compadd ${codexLabels} ;;${allLabels ? ` default) compadd ${allLabels} ;;` : ''} esac ;;`,
      );
    }
    L.push('    esac');
    if (codexLabels) {
      L.push(
        '  elif (( CURRENT == 6 )) && [ "${words[3]}" = "codex" ] && [ "${words[4]}" = "default" ]; then',
      );
      L.push(`    compadd ${codexLabels}`);
    }
    L.push('  fi');
    L.push('}');
    L.push(
      'if [ -n "${ZSH_VERSION:-}" ] && (( ${+functions[compdef]} )); then',
    );
    L.push('  compdef _codev codev');
    L.push('fi');
  }
  // Account-label completion for the `claude <label>` dispatcher. Registered
  // only when nothing else completes `claude` (checked via _comps), so an
  // official Claude Code completion — if one ever ships — wins automatically.
  // Independent of appPath — the dispatcher exists whenever accounts do.
  const allLabelsForClaude = accounts.map((a) => a.label).join(' ');
  if (allLabelsForClaude) {
    L.push('');
    L.push('# Complete account names for `claude <TAB>` (labels only; native');
    L.push('# claude flags/subcommands still work — just not suggested).');
    L.push('_claude_codev_accounts() {');
    L.push('  if (( CURRENT == 2 )); then');
    L.push('    # no label matches the typed prefix -> fall back to files');
    L.push(`    compadd ${allLabelsForClaude} || _files`);
    L.push('  else');
    L.push('    # keep the default file completion for every other position');
    L.push('    _files');
    L.push('  fi');
    L.push('}');
    L.push(
      'if [ -n "${ZSH_VERSION:-}" ] && (( ${+functions[compdef]} )) && [ -z "${_comps[claude]:-}" ]; then',
    );
    L.push('  compdef _claude_codev_accounts claude');
    L.push('fi');
  }
  L.push('');
  return L.join('\n');
}

/**
 * Record where the CodeV.app bundle lives (called by the app on launch, with
 * the app's real location — wherever the user installed/moved it). No-op
 * unless a registry already exists (single-account users never get one).
 * Returns true when the stored path changed.
 */
export function setAppPath(appPath: string, appExec?: string): boolean {
  if (!fs.existsSync(REGISTRY_PATH)) return false;
  const reg = readRegistry();
  if (reg.appPath === appPath && reg.appExec === appExec) return false;
  reg.appPath = appPath;
  if (appExec) reg.appExec = appExec;
  writeRegistry(reg);
  return true;
}

/**
 * Remove recorded app metadata. MAS builds call this so a stale appPath from
 * a previous direct-download install can't keep advertising a codev()
 * launcher that can't run under the MAS sandbox.
 */
export function clearAppPath(): boolean {
  if (!fs.existsSync(REGISTRY_PATH)) return false;
  const reg = readRegistry();
  if (reg.appPath === undefined && reg.appExec === undefined) return false;
  delete reg.appPath;
  delete reg.appExec;
  writeRegistry(reg);
  return true;
}

/**
 * The registry as the shell should see it: Codex homes re-resolved to their
 * realpath (a hand-edited registry may name a symlink). Reads the file
 * system; the registry file itself is not rewritten.
 */
export const forShell = (reg: Registry): Registry => withRealCodexHomes(reg);

export function regenerate(reg?: Registry): string {
  const r = reg || readRegistry();
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(ACCOUNTS_SH_PATH, generateAccountsSh(forShell(r)), 'utf-8');
  return ACCOUNTS_SH_PATH;
}

// ---------------------------------------------------------------------------
// self-check: does accounts.sh on disk say what the registry says? (#163)
// ---------------------------------------------------------------------------

/**
 * How accounts.sh on disk compares with what this build generates for the
 * registry. Another build can write the file (an older installed CodeV
 * rewrites it at every launch), and the registry alone cannot tell: the
 * Settings checkbox reads the registry, the shell reads the file.
 * - `ok`: byte for byte what `generateAccountsSh(registry)` gives.
 * - `missing`: no file (or unreadable).
 * - `differs`: anything else — another generator wrote it, or it was edited.
 *   `memoryNotApplied` names the accounts whose memory sharing the registry
 *   turns on and whose launcher in the file does not carry it: the one
 *   difference that silently changes what a new shell does today.
 */
export type AccountsShCheck =
  | { state: 'ok' }
  | { state: 'missing' }
  | { state: 'differs'; memoryNotApplied: string[] };

/** The accounts whose memory sharing `onDisk` does not implement. Pure. */
export function memoryNotAppliedIn(reg: Registry, onDisk: string): string[] {
  const lines = onDisk.split('\n');
  const hasHelper = lines.some((l) => l.startsWith('_codev_memory_settings() {'));
  return (reg.accounts || [])
    .filter((a) => a.shareMemoryWithAnchor === true && a.configDirEnv)
    .filter((a) => {
      const launcher = lines.find((l) => l.startsWith(`claude-${a.label}() {`));
      return !hasHelper || !launcher || !launcher.includes('_codev_memory_settings');
    })
    .map((a) => a.label);
}

/** Compare a file's contents (null = no file) with the registry. Pure. */
export function checkAccountsSh(
  reg: Registry,
  onDisk: string | null,
): AccountsShCheck {
  if (onDisk === null) return { state: 'missing' };
  if (onDisk === generateAccountsSh(reg)) return { state: 'ok' };
  return { state: 'differs', memoryNotApplied: memoryNotAppliedIn(reg, onDisk) };
}

/** `checkAccountsSh` on the real file. Reads only; never writes. */
export function readAccountsShCheck(
  reg?: Registry,
  file: string = ACCOUNTS_SH_PATH,
): AccountsShCheck {
  let onDisk: string | null;
  try {
    onDisk = fs.readFileSync(file, 'utf-8');
  } catch {
    onDisk = null;
  }
  return checkAccountsSh(forShell(reg || readRegistry()), onDisk);
}

// ---------------------------------------------------------------------------
// mutations
// ---------------------------------------------------------------------------

export function addAccount(
  label: string,
  opts: { dir?: string; anchorName?: string } = {},
): RegistryAccount {
  if (!label) throw new Error('add: <label> is required');
  if (!LABEL_RE.test(label)) {
    throw new Error(
      `Invalid label "${label}" — use a letter followed by letters/digits/-/_`,
    );
  }
  if (RESERVED_LABELS.has(label)) {
    throw new Error(
      `"${label}" is reserved (it names the bare-claude target) — pick another name`,
    );
  }
  const reg = readRegistry();
  if (reg.accounts.some((a) => a.label === label)) {
    throw new Error(`Account "${label}" already exists`);
  }
  const dir = expandHome(
    opts.dir || path.join(os.homedir(), `.claude-${label}`),
  );
  assertSafeDir(dir);
  // One folder = one account: a second mapping to the same dir would make
  // CodeV double-scan its sessions and blur attribution.
  const dupDir = reg.accounts.find(
    (a) => path.resolve(expandHome(a.dir)) === path.resolve(dir),
  );
  if (dupDir) {
    throw new Error(
      `That folder is already registered as "${dupDir.label}" (${dir})`,
    );
  }
  const isAnchor = isAnchorDir(dir);
  // Fresh registry + adding an EXTRA account: seed the anchor (~/.claude)
  // account first, so the machine's existing default install stays registered
  // and keeps the global default (instead of it silently moving to a
  // brand-new, not-yet-logged-in account).
  if (reg.accounts.length === 0 && !isAnchor) {
    // The anchor's name is the USER'S choice (UI first-add field / CLI
    // --anchor-name); 'main' is only the neutral prefill — never assume
    // 'personal' (the machine's first login may well be a company account).
    const anchorLabel =
      opts.anchorName || (label === 'main' ? 'primary' : 'main');
    if (!LABEL_RE.test(anchorLabel) || RESERVED_LABELS.has(anchorLabel)) {
      throw new Error(
        `Invalid name "${anchorLabel}" for the existing ~/.claude account`,
      );
    }
    if (anchorLabel === label) {
      throw new Error(
        'The new account and your existing (~/.claude) account need different names',
      );
    }
    const anchorIdentity = path.join(os.homedir(), '.claude.json');
    reg.accounts.push({
      label: anchorLabel,
      dir: defaultDir(),
      identityFile: anchorIdentity,
      configDirEnv: null,
      isAnchor: true,
      ...readIdentity(anchorIdentity),
    });
    reg.defaultAccount = anchorLabel;
  }
  const identityFile = isAnchor
    ? path.join(os.homedir(), '.claude.json')
    : path.join(dir, '.claude.json');
  const entry: RegistryAccount = {
    label,
    dir,
    identityFile,
    configDirEnv: isAnchor ? null : dir,
    isAnchor,
    loggedIn: false,
    ...readIdentity(identityFile),
  };
  reg.accounts.push(entry);
  // Set the global default only if the current one doesn't name a real account
  // (fresh registry, or a stale/dangling reference) — never clobber a valid one.
  if (!reg.accounts.some((a) => a.label === reg.defaultAccount)) {
    reg.defaultAccount = label;
  }
  writeRegistry(reg);
  regenerate(reg);
  return entry;
}

export function removeAccount(label: string): string | undefined {
  const reg = readRegistry();
  const idx = reg.accounts.findIndex((a) => a.label === label);
  if (idx < 0) throw new Error(`No account "${label}"`);
  if (reg.accounts.length === 1) {
    throw new Error('Refusing to remove the only configured account');
  }
  if (reg.accounts[idx].isAnchor) {
    throw new Error(
      `"${label}" is the anchor (~/.claude) account and can't be unregistered`,
    );
  }
  reg.accounts.splice(idx, 1);
  // Report the new default only when this removal actually reassigned it —
  // removing a non-default account leaves the default untouched.
  let reassignedDefault: string | undefined;
  if (reg.defaultAccount === label) {
    const anchor = reg.accounts.find((a) => a.isAnchor) || reg.accounts[0];
    reg.defaultAccount = anchor.label;
    reassignedDefault = anchor.label;
  }
  writeRegistry(reg);
  regenerate(reg);
  return reassignedDefault;
}

/**
 * Rename an account's label (the folder is NOT moved — `dir` is stored in the
 * registry, so extra accounts keep working even when label ≠ folder suffix).
 * This is also the only way to rename the anchor (~/.claude) account, whose
 * auto-seeded "personal" label can't be changed via remove+add (the anchor is
 * protected from removal).
 */
export function renameAccount(oldLabel: string, newLabel: string): void {
  if (!newLabel || !LABEL_RE.test(newLabel)) {
    throw new Error(
      `Invalid label "${newLabel}" — use a letter followed by letters/digits/-/_`,
    );
  }
  if (RESERVED_LABELS.has(newLabel)) {
    throw new Error(
      `"${newLabel}" is reserved (it names the bare-claude target) — pick another name`,
    );
  }
  const reg = readRegistry();
  const acct = reg.accounts.find((a) => a.label === oldLabel);
  if (!acct) throw new Error(`No account "${oldLabel}"`);
  if (reg.accounts.some((a) => a.label === newLabel)) {
    throw new Error(`Account "${newLabel}" already exists`);
  }
  acct.label = newLabel;
  if (reg.defaultAccount === oldLabel) reg.defaultAccount = newLabel;
  writeRegistry(reg);
  regenerate(reg);
}

export function setDefault(label: string): void {
  const reg = readRegistry();
  if (!reg.accounts.some((a) => a.label === label)) {
    throw new Error(`No account "${label}"`);
  }
  reg.defaultAccount = label;
  writeRegistry(reg);
  regenerate(reg);
}

/**
 * Turn shared auto-memory on or off for one non-anchor account, then
 * regenerate accounts.sh so the shell dispatcher agrees with CodeV's own
 * launchers. Refuses the anchor: its memory already IS the shared copy, so a
 * flag there would only look like it did something.
 */
export function setShareMemory(label: string, on: boolean): void {
  const reg = readRegistry();
  const account = reg.accounts.find((a) => a.label === label);
  if (!account) throw new Error(`No account "${label}"`);
  if (account.isAnchor || !account.configDirEnv) {
    throw new Error(
      `"${label}" is the anchor account — its memory is the one others share`,
    );
  }
  account.shareMemoryWithAnchor = on;
  writeRegistry(reg);
  regenerate(reg);
}

// ---------------------------------------------------------------------------
// Codex accounts (the registry-file wrappers around codex-accounts.ts)
// ---------------------------------------------------------------------------

/**
 * Register a Codex account. The home defaults to `~/.codex-<label>`; it is
 * created when missing (Codex refuses a CODEX_HOME that does not exist) and
 * stored as its realpath. Nothing inside it is touched — logging in is the
 * user's step (`codex <label> login --device-auth`).
 */
export function addCodexAccount(
  label: string,
  opts: { home?: string } = {},
): CodexAccount & { created: boolean; givenHome: string } {
  const reg = readRegistry();
  // Only `~` is expanded: a relative path stays relative, so the absolute-
  // path check below refuses it instead of resolving it against whatever
  // directory the command ran in.
  // `??`, not `||`: an explicit empty home is refused, not defaulted.
  const givenHome = expandHome(opts.home ?? defaultCodexHome(label));
  assertCodexLabel(label);
  assertCodexHome(givenHome);
  // Validate before creating anything, so a bad label leaves no folder. The
  // existing homes are compared as realpaths, so a symlink alias of a
  // registered home is caught too.
  addCodexAccountTo(
    {
      codexAccounts: getCodexAccounts(reg).map((a) => ({
        ...a,
        home: resolveCodexHome(String(a.home || '')),
      })),
    },
    label,
    resolveCodexHome(givenHome),
  );
  const created = !fs.existsSync(givenHome);
  if (!created && !fs.statSync(givenHome).isDirectory()) {
    throw new Error(`CODEX_HOME must be a folder (${givenHome} is a file)`);
  }
  if (created) fs.mkdirSync(givenHome, { recursive: true, mode: 0o700 });
  const entry = addCodexAccountTo(reg, label, resolveCodexHome(givenHome));
  writeRegistry(reg);
  regenerate(reg);
  return { ...entry, created, givenHome };
}

export function removeCodexAccount(label: string): CodexAccount {
  const reg = readRegistry();
  const removed = removeCodexAccountFrom(reg, label);
  writeRegistry(reg);
  regenerate(reg);
  return removed;
}

export function renameCodexAccount(oldLabel: string, newLabel: string): void {
  const reg = readRegistry();
  renameCodexAccountIn(reg, oldLabel, newLabel);
  writeRegistry(reg);
  regenerate(reg);
}

/** Set (codexLabel) or clear (undefined) a Claude account's default Codex account. */
export function setDefaultCodex(
  claudeLabel: string,
  codexLabel: string | undefined,
): void {
  const reg = readRegistry();
  setDefaultCodexIn(reg, claudeLabel, codexLabel);
  writeRegistry(reg);
  regenerate(reg);
}

/** Map (codexLabel) or unmap (undefined) a work organisation. */
/**
 * Map (codexLabel) or unmap (undefined) a work organisation. `enforce` is
 * stated every time: leaving it out (false) turns enforcement OFF for a rule
 * that had it. Returns whether the rule was enforced before the change.
 */
export function setCodexOrg(
  org: string,
  codexLabel: string | undefined,
  enforce = false,
): boolean {
  const reg = readRegistry();
  const was = (reg.codexEnforcedOrgs || []).includes(normaliseOrg(org));
  setCodexOrgIn(reg, org, codexLabel, enforce);
  writeRegistry(reg);
  regenerate(reg);
  return was;
}

export interface ListedCodexAccount extends CodexAccount {
  /** auth.json exists in the home (existence only; never read). */
  hasLogin: boolean;
  /** The stored home is no longer its own realpath (moved, or a symlink). */
  realHome?: string;
}

export function listCodexAccounts(): ListedCodexAccount[] {
  return getCodexAccounts(readRegistry()).map((a) => {
    const real = resolveCodexHome(a.home);
    return {
      ...a,
      hasLogin: codexHomeHasLogin(real),
      ...(real !== a.home ? { realHome: real } : {}),
    };
  });
}

export interface ListedAccount extends RegistryAccount {
  isCurrentDefault: boolean;
}

/** Registry accounts enriched with live identity + a current-default flag. */
export function listAccounts(): ListedAccount[] {
  const reg = readRegistry();
  const defaultLabel = resolveDefaultLabel(reg);
  return reg.accounts.map((a) => ({
    ...a,
    ...readIdentity(a.identityFile),
    isCurrentDefault: a.label === defaultLabel,
  }));
}

// ---------------------------------------------------------------------------
// shell hook install / uninstall (the ~/.zshrc source block)
// ---------------------------------------------------------------------------

export function isShellHookInstalled(): boolean {
  try {
    return fs.readFileSync(ZSHRC_PATH, 'utf-8').includes(ZSHRC_BEGIN);
  } catch {
    return false;
  }
}

export function installShellHook(): { changed: boolean; path: string } {
  regenerate();
  if (isShellHookInstalled()) return { changed: false, path: ZSHRC_PATH };
  const block = [
    '',
    ZSHRC_BEGIN,
    '[ -f "$HOME/.config/codev/accounts.sh" ] && source "$HOME/.config/codev/accounts.sh"',
    ZSHRC_END,
    '',
  ].join('\n');
  fs.appendFileSync(ZSHRC_PATH, block, 'utf-8');
  return { changed: true, path: ZSHRC_PATH };
}

export function uninstallShellHook(): { changed: boolean; path: string } {
  let content: string;
  try {
    content = fs.readFileSync(ZSHRC_PATH, 'utf-8');
  } catch {
    return { changed: false, path: ZSHRC_PATH };
  }
  if (!content.includes(ZSHRC_BEGIN)) {
    return { changed: false, path: ZSHRC_PATH };
  }
  const re = new RegExp(`\\n?${ZSHRC_BEGIN}[\\s\\S]*?${ZSHRC_END}\\n?`, 'g');
  fs.writeFileSync(ZSHRC_PATH, content.replace(re, '\n'), 'utf-8');
  return { changed: true, path: ZSHRC_PATH };
}
