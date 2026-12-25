#!/usr/bin/env node
/**
 * `codev account` — manage CodeV's multi-account registry from the terminal.
 *
 * Run (dev):  yarn account <cmd> [args]
 * e.g.        yarn account list
 *             yarn account add work
 *             yarn account default work
 *             yarn account remove work
 *
 * It mutates ~/.config/codev/accounts.json and regenerates
 * ~/.config/codev/accounts.sh via the shared manager (src/cli/account-manager.ts),
 * so the shell integration and CodeV stay in sync. Distribution as a real
 * `codev account` binary on PATH is wired up in Batch 2b.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';

import * as manager from './account-manager';
import { resolveCodexHome } from './codex-accounts';
import { codexChoiceForLaunch } from './codex-launch';
import {
  applyCodexMcp,
  codevMcpSpec,
  codexMcpStatus,
  installCodexMcp,
  realConfigIo,
  removeCodexMcp,
  Validation,
} from './codex-mcp-config';
import { codexChildEnv, findCodexBinary } from './session-send';
import * as share from './share-manager';
import type { ShareItemKey, ShareState } from './share-manager';

const USAGE = `codev account — manage CodeV multi-account registry

Usage:
  codev account list                 List configured accounts
  codev account add <label> [--dir D] [--anchor-name N]
                                     Register a new account (default dir ~/.claude-<label>);
                                     on the first-ever add, N names your existing
                                     ~/.claude account (default: main — or primary
                                     when the new account itself is named main)
  codev account default <label>      Set which account bare \`claude\` resolves to
  codev account remove <label>       Unregister an account (leaves its dir on disk)
  codev account rename <old> <new>   Rename an account's label (folder is not moved)
  codev account share <name>         Sharing status (claude-md / skills / commands)
  codev account share <name> <item> --link|--copy [--entry E]
                                     Share the anchor's <item> into <name>
                                     (link = stay in sync; copy = independent fork)
  codev account unshare <name> <item> [--entry E] [--restore-backup|--keep-copy]
                                     Remove the link (source untouched);
                                     --restore-backup = undo a share that displaced
                                     own content; --keep-copy = keep a real copy
  codev account share-memory <name> on|off
                                     Point this account's auto-memory at the
                                     anchor's, per project, at every launch
  codev account sync-settings <name> <key...>
                                     Copy settings.json keys from the anchor
                                     (allowed: statusLine, model, effortLevel, theme)
  codev account regenerate           Rewrite ~/.config/codev/accounts.sh from the registry
  codev account show                 Print the generated accounts.sh (dry run, writes nothing)
  codev account install              Add the source line to ~/.zshrc (idempotent)
  codev account uninstall            Remove the ~/.zshrc block (keeps registry + dir)
  codev account codex list           List Codex accounts (one CODEX_HOME each)
  codev account codex add <label> [--home H] [--mcp]
                                     Register a Codex account (default home
                                     ~/.codex-<label>, created if missing, stored
                                     as its realpath); then \`codex <label> …\`;
                                     --mcp: also codex mcp install (below)
  codev account codex remove <label> Unregister a Codex account (home left on disk)
  codev account codex rename <old> <new>
                                     Rename a Codex account's label (home unchanged)
  codev account codex default <claude-account> <codex-account>|--clear
                                     The Codex account that Claude account's
                                     sessions use when no work organisation applies
  codev account codex org <org> <codex-account> [--enforce] | <org> --remove
                                     Sessions in a repository with a remote owned
                                     by <org> use that Codex account; --enforce:
                                     nothing overrides it, not even an explicit
                                     per-command choice (re-run without it to
                                     turn enforcement off)
  codev account codex which [--account A] [--codex C] [--explicit E] [--json] [dir]
                                     Which Codex account would be used in dir
                                     (default: here), and why. --codex: the
                                     session's launch choice; --explicit: a
                                     per-command choice (the patched plugin's);
                                     --json: one object for programs
  codev account codex mcp install <label> | --home H [--no-approve] [--claude-notes]
                                     [--footer] [--self]
                                     Let that Codex account's threads message
                                     Claude sessions and other Codex threads: writes
                                     one [mcp_servers.codev] table into its
                                     config.toml (backed up first; the rest of the
                                     file is kept as is), with the send tool
                                     pre-approved (--no-approve: Codex asks).
                                     --claude-notes: also tell a thread where
                                     Claude's memory index of its repository is
                                     (read by Codex, so it goes to OpenAI); only
                                     in repositories where every Claude account
                                     uses this Codex account (see org above).
                                     --footer: offer a footer for the Codex window
                                     (account, thread, model, context, limits);
                                     choose it there with /statusline.
                                     Run again without an option to turn it off.
                                     --self: this CLI instead of the installed app
  codev account codex mcp remove <label> | --home H
                                     Take that table out again
  codev account codex mcp status [<label> | --home H]
                                     Whether each Codex account has it
  codev account help                 Show this help

After add/default/remove: open a new shell or \`source ~/.zshrc\` to pick up changes.`;

function reloadHint(): void {
  console.log('  → open a new shell or run: source ~/.zshrc');
}

function getFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function assertShareItem(item: string): asserts item is ShareItemKey {
  if (!(share.SHARE_ITEMS as string[]).includes(item)) {
    throw new Error(
      `Unknown item "${item}" — one of: ${share.SHARE_ITEMS.join(', ')}`,
    );
  }
}

const tildify = (p: string): string =>
  p === os.homedir() || p.startsWith(os.homedir() + '/')
    ? `~${p.slice(os.homedir().length)}`
    : p;

function describeShareState(s: ShareState): string {
  switch (s.kind) {
    case 'none':
      return 'none';
    case 'own':
      return 'own (not shared)';
    case 'linked':
      return `linked → ${tildify(s.to)}`;
    case 'broken-link':
      return `BROKEN link → ${tildify(s.to)}`;
    case 'mixed':
      return `mixed (${s.linked.length} linked: ${s.linked.join(', ')}; ${s.own.length} own)`;
  }
}

function printShareStatus(name: string): void {
  const status = share.shareStatusFor(name);
  console.log(`Sharing status for "${name}" (source = anchor ~/.claude):`);
  for (const item of share.SHARE_ITEMS) {
    const st = status[item];
    const backups = st.backups.length
      ? `   [${st.backups.length} backup${st.backups.length > 1 ? 's' : ''}]`
      : '';
    console.log(
      `  ${item.padEnd(10)} ${describeShareState(st.state)}${backups}`,
    );
  }
  console.log(
    "  share with: codev account share <name> <item> --link (or --copy); plugins/settings keys via 'sync-settings'",
  );
}

function printCodexList(): void {
  const list = manager.listCodexAccounts();
  const reg = manager.readRegistry();
  if (list.length === 0) {
    console.log(
      'No Codex accounts configured. Add one with: codev account codex add <label> [--home ~/.codex]',
    );
    return;
  }
  const pad = Math.max(...list.map((a) => a.label.length), 5);
  console.log('codex accounts (CODEX_HOME per account)');
  for (const a of list) {
    const login = a.hasLogin
      ? 'auth.json present'
      : `not logged in — run: codex ${a.label} login --device-auth`;
    console.log(`    ${a.label.padEnd(pad)}  ${tildify(a.home)}  (${login})`);
    if (a.realHome) {
      console.log(
        `      warning: the stored home now resolves to ${a.realHome}; accounts.sh exports the resolved path`,
      );
    }
  }
  const defaults = reg.accounts.filter((a) => a.defaultCodex);
  if (defaults.length) {
    console.log('  default per Claude account:');
    for (const a of defaults) console.log(`    claude ${a.label} → codex ${a.defaultCodex}`);
  }
  const orgs = Object.entries(reg.codexOrgs || {});
  if (orgs.length) {
    console.log('  work organisations (checked first):');
    for (const [org, l] of orgs) {
      const enforced = (reg.codexEnforcedOrgs || []).includes(org);
      const note = enforced ? '  (enforced: nothing overrides it)' : '';
      console.log(`    ${org} → codex ${l}${note}`);
    }
  }
}

/**
 * Options of one `codev account codex …` command: `--name value` and
 * `--name=value` for `valued`, bare `--name` for `flags`. An unknown option,
 * or a valued one with a missing or empty value, is an error (the command
 * must not fall back to a default the user did not ask for).
 */
export function parseCodexOpts(
  args: string[],
  valued: string[],
  flags: string[] = [],
):
  | { ok: true; values: Record<string, string>; flags: Set<string>; positional: string[] }
  | { ok: false; error: string } {
  const values: Record<string, string> = {};
  const set = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = eq >= 0 ? a.slice(0, eq) : a;
    if (flags.includes(name) && eq < 0) {
      set.add(name);
    } else if (valued.includes(name)) {
      const v = eq >= 0 ? a.slice(eq + 1) : args[++i];
      if (v === undefined || v === '' || (eq < 0 && v.startsWith('-'))) {
        return { ok: false, error: `${name} needs a value` };
      }
      values[name] = v;
    } else {
      return { ok: false, error: `unknown option ${a}` };
    }
  }
  return { ok: true, values, flags: set, positional };
}

/**
 * `codex mcp list --json` on `home`: null when Codex can load the config,
 * else why not. Not `mcp get codev`, which also fails once the table is
 * removed (found in the live test).
 */
function validateWithCodex(home: string): Validation {
  const bin = findCodexBinary(process.env);
  if (!bin) return { ok: 'skipped', why: 'codex is not on PATH' };
  try {
    execFileSync(bin, ['mcp', 'list', '--json'], {
      env: codexChildEnv(process.env, home),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20000,
    });
    return { ok: true };
  } catch (e) {
    const x = e as { stderr?: unknown; message?: string };
    const why = String(x.stderr ?? '').trim() || x.message || 'codex failed';
    return { ok: false, why: why.split('\n').slice(0, 6).join(' ') };
  }
}

/** The Codex homes a `codex mcp` command names: one label, --home, or (status only) all. */
function mcpTargets(
  positional: string[],
  homeFlag: string | undefined,
  allowAll: boolean,
): { label: string; home: string }[] | string {
  if (homeFlag && positional.length) return 'give a <label> or --home, not both';
  if (positional.length > 1) return 'give one <label>';
  if (homeFlag) return [{ label: tildify(homeFlag), home: resolveCodexHome(manager.expandHome(homeFlag)) }];
  let accounts: ReturnType<typeof manager.listCodexAccounts>;
  try {
    accounts = manager.listCodexAccounts();
  } catch (e) {
    return `cannot read CodeV's accounts.json (${(e as Error).message}); give the folder with --home`;
  }
  if (!positional.length) {
    if (!allowAll) return 'give a Codex account <label> (codev account codex list) or --home <CODEX_HOME>';
    return accounts.map((a) => ({ label: a.label, home: a.realHome ?? a.home }));
  }
  const hit = accounts.find((a) => a.label === positional[0]);
  if (!hit) {
    return `no Codex account "${positional[0]}" (have: ${accounts.map((a) => a.label).join(', ') || 'none'})`;
  }
  return [{ label: hit.label, home: hit.realHome ?? hit.home }];
}

/** `codev account codex mcp install|remove|status …`; returns the exit status. */
export function runCodexMcpCli(args: string[]): number {
  const [cmd, ...rest] = args;
  // These shape what install writes; elsewhere they are errors.
  const o = parseCodexOpts(rest, ['--home'], cmd === 'install' ? ['--no-approve', '--claude-notes', '--footer', '--self'] : []);
  if ('error' in o) {
    console.error(`codex mcp: ${o.error}`);
    return 1;
  }
  const targets = mcpTargets(o.positional, o.values['--home'], cmd === 'status');
  if (cmd !== 'install' && cmd !== 'remove' && cmd !== 'status') {
    console.error('codex mcp: install | remove | status (codev account help)');
    return 1;
  }
  if (typeof targets === 'string') {
    console.error(`codex mcp ${cmd}: ${targets}`);
    return 1;
  }
  const io = realConfigIo(validateWithCodex);
  if (cmd === 'status') {
    if (!targets.length) console.log('No Codex accounts configured.');
    for (const t of targets) {
      const text = io.read(`${t.home}/config.toml`) ?? '';
      const st = codexMcpStatus(text);
      const state = st.foreign
        ? `defined by hand (${st.foreign})`
        : !st.installed
          ? 'not installed'
          : st.disabled
            ? 'installed but disabled (enabled = false)'
            : `installed — ${st.command} ${st.args.join(' ')}; ` +
              (st.approvedTools.length ? `pre-approved: ${st.approvedTools.join(', ')}` : 'Codex asks before send') +
              (st.claudeNotes ? "; names Claude's notes" : '') +
              (st.footer ? '; offers a footer (/statusline)' : '');
      console.log(`  ${t.label}  ${tildify(t.home)}  ${state}`);
      if (st.servesHome && resolveCodexHome(st.servesHome) !== resolveCodexHome(t.home)) {
        console.log(
          `    ! this table names another Codex account's folder (${tildify(st.servesHome)}), as a copied config.toml does: ` +
            `its threads pass as that account's. Install it again:  codev account codex mcp install ${o.values['--home'] ? '--home ' : ''}${t.label}`,
        );
      }
      if (st.oldForm && !st.foreign) {
        console.log(
          '    ! an old table: started by the ChatGPT app, it opens CodeV instead of the tools. Renew it:' +
            `  codev account codex mcp install ${o.values['--home'] ? '--home ' : ''}${t.label}${st.approvedTools.length ? '' : ' --no-approve'}${st.claudeNotes ? ' --claude-notes' : ''}${st.footer ? ' --footer' : ''}`,
        );
      }
    }
    return 0;
  }
  const t = targets[0];
  let reg: ReturnType<typeof manager.readRegistry> | null = null;
  try {
    reg = manager.readRegistry();
  } catch (e) {
    // A missing registry reads as empty; this is an unreadable one.
    console.error(`codex mcp: cannot read CodeV's accounts.json (${(e as Error).message}), so the installed app's path is not known`);
    reg = null;
  }
  let argv1 = process.argv[1];
  try {
    // Through an npm bin link the script is an extensionless `codev`.
    if (argv1) argv1 = fs.realpathSync(argv1);
  } catch {
    // keep it
  }
  const spec = codevMcpSpec({
    home: t.home,
    appPath: reg?.appPath ? manager.expandHome(reg.appPath) : undefined,
    appExec: reg?.appExec ? manager.expandHome(reg.appExec) : undefined,
    self: o.flags.has('--self'),
    argv1,
    execPath: process.execPath,
    isElectron: Boolean(process.versions.electron),
    approve: !o.flags.has('--no-approve'),
    claudeNotes: o.flags.has('--claude-notes'),
    footer: o.flags.has('--footer'),
    storeEnv: process.env,
  });
  if (cmd === 'install' && !spec) {
    console.error('codex mcp install: cannot tell where the codev CLI is (run it from the CodeV app or the codev package)');
    return 1;
  }
  const r = applyCodexMcp(t.home, cmd === 'install' && spec ? (x) => installCodexMcp(x, spec) : removeCodexMcp, io);
  if (r.ok === false) {
    console.error(`✗ codex mcp ${cmd} (${t.label}): ${r.error}`);
    return 1;
  }
  if (!r.changed) {
    console.log(`• ${tildify(r.file)}: ${cmd === 'install' ? 'already has this codev table' : 'has no codev table'} (no change)`);
    return 0;
  }
  console.log(`✓ ${cmd === 'install' ? 'Wrote' : 'Removed'} [mcp_servers.codev] in ${tildify(r.file)}`);
  if (r.backup) console.log(`  backup: ${tildify(r.backup)}`);
  if (r.checked && r.checked.ok === 'skipped') {
    console.log(`  not checked by Codex (${r.checked.why}): run  codex mcp list  with CODEX_HOME=${tildify(t.home)} to be sure it loads`);
  }
  console.log(
    cmd === 'install'
      ? '  New Codex threads of that account get the codev tools; a thread already running keeps its tool list.'
      : '  New Codex threads of that account start without the codev tools.',
  );
  if (cmd === 'install' && spec && o.flags.has('--footer')) {
    console.log('  The footer: in a new Codex window type /statusline, "Choose a status line provider", CodeV.');
  }
  return 0;
}

/** `codev account codex <cmd> …`; returns the exit status. */
function runCodexCli(args: string[]): number {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case 'list':
    case 'ls':
    case undefined:
      printCodexList();
      return 0;

    case 'add': {
      const o = parseCodexOpts(rest, ['--home'], ['--mcp']);
      if ('error' in o) {
        console.error(`codex add: ${o.error}`);
        return 1;
      }
      const home = o.values['--home'];
      const [label, ...extra] = o.positional;
      if (!label || extra.length) {
        console.error('codex add: give exactly one <label> (and optionally --home <folder>)');
        return 1;
      }
      const acct = manager.addCodexAccount(label, { home });
      console.log(`✓ Added Codex account "${acct.label}"  (CODEX_HOME=${acct.home})`);
      if (acct.created) console.log(`  created the folder ${acct.givenHome}`);
      if (acct.home !== acct.givenHome) {
        console.log(`  ${acct.givenHome} is a symlink; stored its realpath`);
      }
      if (!manager.listCodexAccounts().find((a) => a.label === label)?.hasLogin) {
        console.log(
          `  Log in with:  codex ${acct.label} login --device-auth   (one home at a time)`,
        );
      }
      if (o.flags.has('--mcp')) {
        const code = runCodexMcpCli(['install', acct.label]);
        if (code !== 0) {
          console.error(
            `  The account "${acct.label}" was added; only the MCP install failed. ` +
              `Fix the above and run: codev account codex mcp install ${acct.label}`,
          );
          reloadHint();
          return code;
        }
      } else {
        console.log(
          `  To let its threads message Claude sessions: codev account codex mcp install ${acct.label}`,
        );
      }
      reloadHint();
      return 0;
    }

    case 'mcp':
      return runCodexMcpCli(rest);

    case 'remove':
    case 'rm': {
      const removed = manager.removeCodexAccount(rest[0]);
      console.log(
        `✓ Unregistered Codex account "${removed.label}" (${removed.home} is left on disk)`,
      );
      // Sourcing would keep the removed codex-<label> (and codex()) defined.
      console.log(
        `  → open a NEW shell (sourcing would keep codex-${removed.label} defined here)`,
      );
      return 0;
    }

    case 'default': {
      const o = parseCodexOpts(rest, [], ['--clear']);
      if ('error' in o) {
        console.error(`codex default: ${o.error}`);
        return 1;
      }
      const operands = o.positional;
      const [claudeLabel, codexLabel] = operands;
      const clear = o.flags.has('--clear');
      // Exactly one of a Codex label or --clear, never both or extras.
      if (!claudeLabel || operands.length !== (clear ? 1 : 2)) {
        console.error(
          'codex default: give <claude-account> and either <codex-account> or --clear',
        );
        return 1;
      }
      manager.setDefaultCodex(claudeLabel, clear ? undefined : codexLabel);
      console.log(
        clear
          ? `✓ Claude account "${claudeLabel}" has no default Codex account`
          : `✓ Claude account "${claudeLabel}" sessions use Codex account "${codexLabel}" by default`,
      );
      console.log(
        clear
          ? '  sessions of that account launched from now on keep CODEX_HOME as their shell has it, unless a work organisation applies or `--codex <account>` is given'
          : '  applies to sessions launched from now on (their default Codex account)',
      );
      reloadHint();
      return 0;
    }

    case 'org': {
      const o = parseCodexOpts(rest, [], ['--remove', '--enforce']);
      if ('error' in o) {
        console.error(`codex org: ${o.error}`);
        return 1;
      }
      const operands = o.positional;
      const [org, codexLabel] = operands;
      const remove = o.flags.has('--remove');
      const enforce = o.flags.has('--enforce');
      const bad = !org || operands.length !== (remove ? 1 : 2);
      if (bad || (remove && enforce)) {
        console.error(
          'codex org: give <org> and either <codex-account> [--enforce] or --remove',
        );
        return 1;
      }
      const wasEnforced = manager.setCodexOrg(
        org,
        remove ? undefined : codexLabel,
        enforce,
      );
      console.log(
        remove
          ? `✓ Removed the rule for "${org.toLowerCase()}"`
          : `✓ Repositories with a remote owned by "${org.toLowerCase()}" use Codex account "${codexLabel}"` +
              (enforce
                ? ' — enforced: nothing overrides it'
                : ' — an explicit per-command --codex in a locally patched Codex plugin (design doc §5.5) can still choose another account'),
      );
      if (!remove && !enforce && wasEnforced) {
        console.log(
          '  note: this rule WAS enforced; it is not any more (add --enforce to keep it)',
        );
      }
      console.log(
        remove
          ? "  no longer used by sessions launched from now on, nor by a patched plugin's per-command check"
          : '  applies to sessions launched from now on, and, in a patched Codex plugin (design doc §5.5), to its commands in that repository, running sessions included',
      );
      reloadHint();
      return 0;
    }

    case 'which': {
      const o = parseCodexOpts(rest, ['--account', '--codex', '--explicit'], ['--json']);
      if ('error' in o) {
        console.error(`codex which: ${o.error}`);
        return 1;
      }
      if (o.positional.length > 1) {
        console.error('codex which: give at most one folder');
        return 1;
      }
      const account = o.values['--account'];
      // --codex: the session's launch choice (#265 row 4); --explicit: a
      // per-command choice, as the patched Codex plugin passes it (row 2).
      const launch = o.values['--codex'];
      const explicit = o.values['--explicit'];
      const dir = o.positional[0] || process.cwd();
      const reg = manager.readRegistry();
      if (account && !reg.accounts.some((a) => a.label === account)) {
        console.error(`codex which: no Claude account "${account}"`);
        return 1;
      }
      const claudeLabel = account || manager.resolveDefaultLabel(reg);
      const c = codexChoiceForLaunch(claudeLabel, dir, launch, reg, explicit);
      if (o.flags.has('--json')) {
        // For programs (the local Codex plugin patch asks this per command):
        // one JSON object on stdout, the same choice as the line below.
        console.log(
          JSON.stringify({
            dir,
            claudeAccount: claudeLabel ?? null,
            account: c.account?.label ?? null,
            home: c.account?.home ?? null,
            why: c.why,
            org: c.why === 'org' || c.why === 'enforced' ? c.org : null,
            enforced: c.why === 'enforced',
          }),
        );
        return 0;
      }
      // The `org` wording is unchanged from #260: a patched plugin reads this
      // line from builds that predate --json.
      const why =
        c.why === 'enforced'
          ? `a remote is owned by work organisation "${c.org}" (enforced rule)`
          : c.why === 'explicit'
            ? '--explicit'
            : c.why === 'org'
              ? `a remote is owned by work organisation "${c.org}"`
              : c.why === 'launch'
                ? '--codex (session launch)'
                : c.why === 'default'
                  ? `default of Claude account "${claudeLabel}"`
                  : 'no rule applies';
      console.log(
        c.account
          ? `Codex account: ${c.account.label}  (CODEX_HOME=${c.account.home})  — ${why}`
          : `Codex account: none — CODEX_HOME is left as the shell has it (${why})`,
      );
      return 0;
    }

    case 'rename': {
      const [oldLabel, newLabel] = rest;
      manager.renameCodexAccount(oldLabel, newLabel);
      console.log(`✓ Renamed Codex account "${oldLabel}" → "${newLabel}" (home unchanged)`);
      console.log(
        `  → open a NEW shell (sourcing would keep the old codex-${oldLabel} defined here)`,
      );
      return 0;
    }

    default:
      console.error(`Unknown codex command: ${cmd}\n`);
      console.log(USAGE);
      return 1;
  }
}

function printList(): void {
  const accounts = manager.listAccounts();
  if (accounts.length === 0) {
    console.log(
      manager.listCodexAccounts().length
        ? 'No Claude accounts configured. Add one with: codev account add <label>'
        : 'No accounts configured yet. Add one with: codev account add <label>',
    );
    if (manager.listCodexAccounts().length) {
      console.log('');
      printCodexList();
    }
    return;
  }
  const pad = Math.max(...accounts.map((a) => a.label.length), 5);
  console.log(`codev accounts (registry: ${manager.REGISTRY_PATH})`);
  for (const a of accounts) {
    const star = a.isCurrentDefault ? '*' : ' ';
    const who = a.loggedIn
      ? a.email || '(logged in)'
      : '(not logged in — run: claude ' + a.label + ')';
    const tags = [
      a.isAnchor ? 'anchor ~/.claude' : `CLAUDE_CONFIG_DIR=${a.dir}`,
    ];
    console.log(`  ${star} ${a.label.padEnd(pad)}  ${who}`);
    console.log(`      ${tags.join('  ')}`);
  }
  console.log("  ('*' = bare 'claude' resolves here)");
  if (manager.listCodexAccounts().length) {
    console.log('');
    printCodexList();
  }
}

/** Run one `codev account …` invocation; returns the exit status. */
export function runAccountCli(args: string[]): number {
  const argv = [...args];
  // Installed form is `codev account <cmd>`; the dev form `yarn account <cmd>`
  // passes <cmd> directly. Accept both.
  if (argv[0] === 'account') argv.shift();
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'list':
    case 'ls':
      printList();
      return 0;

    case 'add': {
      const dir = getFlag(rest, '--dir');
      const anchorName = getFlag(rest, '--anchor-name');
      // Skip tokens consumed by flags so `add --dir /foo work` still picks
      // `work` as the label (not `/foo`).
      const skip = new Set<number>();
      for (const flag of ['--dir', '--anchor-name']) {
        const i = rest.indexOf(flag);
        if (i >= 0) skip.add(i + 1);
      }
      const label = rest.find((a, i) => !a.startsWith('-') && !skip.has(i));
      const wasFresh = manager.readRegistry().accounts.length === 0;
      const acct = manager.addAccount(label as string, { dir, anchorName });
      console.log(`✓ Added "${acct.label}"  (${acct.dir})`);
      if (wasFresh && !acct.isAnchor) {
        const anchor = manager.listAccounts().find((x) => x.isAnchor);
        if (anchor) {
          console.log(
            `  Your existing ~/.claude login is registered as "${anchor.label}" (change: codev account rename ${anchor.label} <new>)`,
          );
        }
      }
      if (!acct.loggedIn) {
        console.log(
          `  Log in with:  claude ${acct.label}   (or claude-${acct.label})`,
        );
      }
      reloadHint();
      return 0;
    }

    case 'default': {
      const label = rest[0];
      manager.setDefault(label);
      console.log(`✓ bare 'claude' now resolves to "${label}"`);
      reloadHint();
      return 0;
    }

    case 'rename': {
      const [oldLabel, newLabel] = rest;
      manager.renameAccount(oldLabel, newLabel);
      console.log(`✓ Renamed "${oldLabel}" → "${newLabel}" (folder unchanged)`);
      // A plain `source ~/.zshrc` adds the new functions but does NOT unset
      // the old claude-<oldLabel> in the current shell — recommend a new one.
      console.log(
        `  → open a NEW shell (sourcing would keep the old claude-${oldLabel} defined here)`,
      );
      return 0;
    }

    case 'remove':
    case 'rm': {
      const label = rest[0];
      const newDefault = manager.removeAccount(label);
      console.log(`✓ Unregistered "${label}" (its dir is left on disk)`);
      if (newDefault) console.log(`  default account is now "${newDefault}"`);
      reloadHint();
      return 0;
    }

    case 'share': {
      const entry = getFlag(rest, '--entry');
      const skip = new Set<number>();
      const ei = rest.indexOf('--entry');
      if (ei >= 0) skip.add(ei + 1);
      const positional = rest.filter(
        (a, i) => !a.startsWith('-') && !skip.has(i),
      );
      const [name, item] = positional;
      if (!name) {
        console.error('share: <name> is required');
        return 1;
      }
      if (!item) {
        printShareStatus(name);
        return 0;
      }
      assertShareItem(item);
      const wantLink = rest.includes('--link');
      const wantCopy = rest.includes('--copy');
      if (wantLink === wantCopy) {
        // neither, or ambiguously both
        console.error(
          'share: pass exactly one of --link (stay in sync) or --copy (fork)',
        );
        return 1;
      }
      const mode = wantCopy ? ('copy' as const) : ('link' as const);
      const r = share.shareFor(name, item, mode, entry);
      console.log(
        `✓ ${mode === 'link' ? 'Linked' : 'Copied'} ${item}${entry ? `/${entry}` : ''} → ${r.target}`,
      );
      if (r.backedUpTo) {
        console.log(
          `  previous content backed up: ${r.backedUpTo} (unshare --restore-backup undoes this)`,
        );
      }
      console.log('  new Claude Code sessions pick this up immediately');
      return 0;
    }

    case 'unshare': {
      const entry = getFlag(rest, '--entry');
      const skip = new Set<number>();
      const ei = rest.indexOf('--entry');
      if (ei >= 0) skip.add(ei + 1);
      const positional = rest.filter(
        (a, i) => !a.startsWith('-') && !skip.has(i),
      );
      const [name, item] = positional;
      if (!name || !item) {
        console.error('unshare: <name> and <item> are required');
        return 1;
      }
      assertShareItem(item);
      const r = share.unshareFor(
        name,
        item,
        {
          restoreBackup: rest.includes('--restore-backup'),
          keepCopy: rest.includes('--keep-copy'),
        },
        entry,
      );
      console.log(`✓ Unshared ${item}${entry ? `/${entry}` : ''}`);
      if (r.restoredFrom) {
        console.log(`  restored your previous content from ${r.restoredFrom}`);
      } else if (rest.includes('--keep-copy')) {
        console.log('  kept an independent copy of the shared content');
      } else {
        console.log(
          '  the source is untouched — share --link again to re-attach',
        );
      }
      return 0;
    }

    case 'share-memory': {
      const [name, state] = rest.filter((a) => !a.startsWith('-'));
      if (!name) {
        console.error('share-memory: <name> is required');
        return 1;
      }
      if (state !== 'on' && state !== 'off') {
        console.error(
          `share-memory: state must be on or off (got "${state ?? ''}")`,
        );
        return 1;
      }
      manager.setShareMemory(name, state === 'on');
      console.log(
        state === 'on'
          ? `✓ "${name}" now uses the anchor's auto-memory, per project`
          : `✓ "${name}" uses its own auto-memory again`,
      );
      reloadHint();
      return 0;
    }

    case 'sync-settings': {
      const [name, ...keys] = rest.filter((a) => !a.startsWith('-'));
      if (!name || keys.length === 0) {
        console.error(
          `sync-settings: <name> and at least one key are required (allowed: ${share.SYNCABLE_SETTINGS_KEYS.join(', ')})`,
        );
        return 1;
      }
      const r = share.syncSettingsFor(name, keys);
      if (r.copied.length) {
        console.log(`✓ Copied from the anchor: ${r.copied.join(', ')}`);
      }
      if (r.missingInSource.length) {
        console.log(
          `  not set on the anchor (skipped): ${r.missingInSource.join(', ')}`,
        );
      }
      console.log('  applies to NEW Claude Code sessions of that account');
      return 0;
    }

    case 'codex':
      return runCodexCli(rest);

    case 'regenerate':
    case 'regen': {
      const p = manager.regenerate();
      console.log(`✓ Regenerated ${p}`);
      reloadHint();
      return 0;
    }

    case 'show':
    case 'preview':
      // Print what accounts.sh WOULD contain — a dry run, writes nothing.
      process.stdout.write(
        manager.generateAccountsSh(manager.forShell(manager.readRegistry())),
      );
      return 0;

    case 'install': {
      const r = manager.installShellHook();
      console.log(
        r.changed
          ? `✓ Added CodeV source block to ${r.path}`
          : `• ${r.path} already sources CodeV accounts (no change)`,
      );
      reloadHint();
      return 0;
    }

    case 'uninstall': {
      const r = manager.uninstallShellHook();
      console.log(
        r.changed
          ? `✓ Removed CodeV block from ${r.path} (registry + dirs kept)`
          : `• No CodeV block found in ${r.path} (no change)`,
      );
      return 0;
    }

    case 'help':
    case '--help':
    case '-h':
    case undefined:
      console.log(USAGE);
      return 0;

    default:
      console.error(`Unknown command: ${cmd}\n`);
      console.log(USAGE);
      return 1;
  }
}

// Run only as the process entry: the standalone `codev` bundle imports this
// module (src/cli/codev.ts) and must not have it act on its own argv.
if (require.main === module) {
  try {
    process.exit(runAccountCli(process.argv.slice(2)));
  } catch (e) {
    console.error(`✗ ${(e as Error).message}`);
    process.exit(1);
  }
}
