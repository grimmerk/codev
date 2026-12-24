/**
 * The Codex half of `codev session`: `list --codex`, and `show` / `view` /
 * `resume` of a target that starts with `codex:`. The Claude commands know
 * nothing of it; codev-session.ts hands these over before its own parsing.
 * Asynchronous, because the running threads are asked from Codex's daemon.
 */
import * as fs from 'fs';
import * as path from 'path';

import {
  CodexMessage,
  CodexRunning,
  CodexSession,
  codexResumeCommand,
  readCodexSessions,
  RunningThreads,
  runningStateOf,
} from './codex-sessions';
import { isFullSessionId, matchSessions, pickOne, shellQuote } from './session-identity';
import { codexAddress, CodexHome, looksLikePath } from './session-send';

export const CODEX_LIST_USAGE = `codev session list --codex [--path <dir>] [--account <label>] [--live | --not-live]
                           [--every-kind] [--all | --limit N] [--pretty]
codev session show | view | resume codex:<title | id> | codex:<label>/<title | id> | codex:<folder>`;

export interface CodexCliDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: () => string;
  homes: () => CodexHome[];
  read: (homes: CodexHome[], opts: { everyKind: boolean }) => ReturnType<typeof readCodexSessions>;
  messages: (s: CodexSession, count: number) => Promise<CodexMessage[]>;
  /** What runs in each home, by home folder. */
  running: (homes: CodexHome[]) => Promise<Map<string, RunningThreads>>;
}

/** Does this `codev session …` line belong to this file? Pure. */
export const isCodexCommand = (argv: string[]): boolean => {
  const [cmd, ...rest] = argv[0] === 'session' ? argv.slice(1) : argv;
  const end = rest.indexOf('--');
  const options = end < 0 ? rest : rest.slice(0, end);
  if (cmd === 'list' || cmd === 'ls') return options.includes('--codex');
  if (cmd !== 'show' && cmd !== 'view' && cmd !== 'resume') return false;
  // The first word that is no option, and not the value of `--last`.
  const target = options.find((a, i) => !a.startsWith('-') && options[i - 1] !== '--last');
  return !!target && target.startsWith('codex:');
};

export const isFolder = (p: string): boolean => {
  try {
    return !!p && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const realOrSelf = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

const iso = (ms: number): string | null => (ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null);

const localTime = (ms: number): string => {
  if (!iso(ms)) return '—'.padEnd(16);
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** One thread in the JSON, with the names the Claude lists use where they mean the same. */
export const codexSummary = (s: CodexSession, running: CodexRunning) => ({
  agent: 'codex' as const,
  sessionId: s.sessionId,
  title: s.title,
  titleKind: s.titleKind,
  account: s.home.label,
  codexHome: s.home.home,
  projectPath: s.project,
  kind: s.kind,
  originator: s.originator,
  archived: s.archived,
  transcriptPath: s.rolloutPath,
  created: iso(s.createdMs),
  lastActivity: iso(s.lastActivityMs),
  /** null: not known (codex-running.ts). */
  live: running.state === 'unknown' ? null : running.state === 'running',
  status: running.state === 'running' ? running.status : null,
  activeFlags: running.state === 'running' ? running.activeFlags : [],
  /** What `codev session send` takes, while it runs. */
  sendTo: running.state === 'running' && running.reachable ? codexAddress(s.home, s.sessionId) : null,
  branch: s.branch,
  model: s.model,
  firstPrompt: s.firstPrompt,
});

const liveWord = (r: CodexRunning): string =>
  r.state === 'unknown' ? '?' : r.state === 'stopped' ? '' : r.status === 'active' ? 'busy' : r.status === 'unknown' ? 'open' : r.status;

/** Run one Codex command; resolves to the exit status. Never rejects. */
export const runCodexSessionCli = async (argv: string[], deps: CodexCliDeps): Promise<number> => {
  const [word, ...args] = argv[0] === 'session' ? argv.slice(1) : argv;
  const cmd = word === 'ls' ? 'list' : word;
  const { out, err } = deps;
  const flags = new Map<string, string | true>();
  const words: string[] = [];
  const takesValue = cmd === 'list' ? ['--path', '--account', '--limit'] : cmd === 'view' ? ['--last'] : [];
  const switches =
    cmd === 'list' ? ['--codex', '--live', '--not-live', '--every-kind', '--all', '--pretty'] : cmd === 'resume' ? [] : ['--pretty'];
  const end = args.indexOf('--');
  const pretty = cmd === 'resume' || (end < 0 ? args : args.slice(0, end)).includes('--pretty');
  const fail = (code: number, message: string, matches: CodexSession[] = []): number => {
    if (pretty) {
      err(message);
      for (const m of matches) err(`  ${codexAddress(m.home, m.sessionId)}  ${localTime(m.lastActivityMs)}  ${m.title}`);
    } else {
      err(
        JSON.stringify({
          error: message,
          ...(matches.length
            ? { matches: matches.map((m) => ({ address: codexAddress(m.home, m.sessionId), title: m.title, projectPath: m.project })) }
            : {}),
        }),
      );
    }
    return code;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      words.push(...args.slice(i + 1));
      break;
    }
    const [name, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    if (name === '--help' || name === '-h') {
      // `resume`'s stdout is a command for the shell, never text.
      (cmd === 'resume' ? err : out)(CODEX_LIST_USAGE);
      return 0;
    }
    if (takesValue.includes(name)) {
      const v = inline ?? args[++i];
      // A forgotten value must not swallow the next option.
      if (!v || (inline === undefined && v.startsWith('-'))) return fail(2, `${cmd}: ${name} needs a value (one that starts with a dash: ${name}=<value>)`);
      flags.set(name, v);
    } else if (switches.includes(a)) flags.set(a, true);
    else if (a.startsWith('-')) return fail(2, `${cmd}: unknown option ${a} for Codex threads\n\n${CODEX_LIST_USAGE}`);
    else words.push(a);
  }

  try {
    const homes = deps.homes();
    const wantCount = (name: string, fallback: number): number | null => {
      const raw = flags.get(name);
      if (raw === undefined) return fallback;
      const n = Number(raw);
      return Number.isInteger(n) && n >= 1 ? n : null;
    };
    let listing = await deps.read(homes, { everyKind: flags.has('--every-kind') });
    const warn = () => {
      for (const w of listing.warnings) err(pretty ? w : JSON.stringify({ warning: w }));
    };

    if (cmd === 'list') {
      if (words.length) return fail(2, `list: unexpected argument "${words[0]}"`);
      const account = flags.get('--account');
      if (account !== undefined && !homes.some((h) => h.label === account)) {
        return fail(2, `list: no Codex account "${account}" (have: ${homes.map((h) => h.label).join(', ')})`);
      }
      if (flags.has('--live') && flags.has('--not-live')) return fail(2, 'list: --live and --not-live exclude each other');
      const wantPath = flags.get('--path');
      const dir = typeof wantPath === 'string' ? realOrSelf(path.resolve(deps.cwd(), wantPath)) : null;
      const limit = flags.has('--all') ? Infinity : wantCount('--limit', dir || flags.has('--live') ? Infinity : 30);
      if (limit === null) return fail(2, 'list: --limit needs a positive whole number');
      const running = await deps.running(homes);
      const all = listing.sessions
        .filter(
          (s) => (account === undefined || s.home.label === account) && (!dir || realOrSelf(s.project) === dir),
        )
        .map((s) => ({ s, r: runningStateOf(s, running) }))
        // Not known counts as neither.
        .filter(({ r }) => (!flags.has('--live') || r.state === 'running') && (!flags.has('--not-live') || r.state === 'stopped'));
      const rows = all.slice(0, limit);
      warn();
      if (!pretty) {
        out(JSON.stringify({ total: all.length, sessions: rows.map(({ s, r }) => codexSummary(s, r)) }));
        return 0;
      }
      if (!rows.length) out('No Codex threads found.');
      else {
        const pad = Math.max(7, ...rows.map(({ s }) => s.home.label.length));
        out(['ID'.padEnd(13), 'ACCOUNT'.padEnd(pad), 'LIVE', 'LAST ACTIVITY   ', 'PROJECT'.padEnd(44), 'TITLE'].join('  '));
        for (const { s, r } of rows) {
          // Codex ids start with their time: eight characters are the same for
          // threads started within a minute of each other.
          out(
            [
              s.sessionId.slice(0, 13),
              s.home.label.padEnd(pad),
              liveWord(r).padEnd(4),
              localTime(s.lastActivityMs),
              s.project.replace(process.env.HOME || '\0', '~').slice(-44).padEnd(44),
              `${s.title || '(no title)'}${s.kind === 'interactive' ? '' : `  [${s.kind}]`}${s.archived ? '  [archived]' : ''}`,
            ].join('  '),
          );
        }
      }
      const more = all.length - rows.length;
      out(
        `${rows.length} Codex thread${rows.length === 1 ? '' : 's'}${more ? `, ${more} older not shown (--all)` : ''}` +
          `${flags.has('--every-kind') ? '' : ' · codex exec and plugin runs, subagents and archived ones: --every-kind'}` +
          ' · details: codev session show codex:<id>',
      );
      return 0;
    }

    // show, view, resume: one target, which may contain spaces.
    const query = words.join(' ').replace(/^codex:/, '').trim();
    if (!query) return fail(2, `${cmd}: give a thread's title or the start of its id after codex:`);
    const last = wantCount('--last', 10);
    if (last === null) return fail(2, 'view: --last needs a positive whole number');
    const slash = query.indexOf('/');
    const home = slash > 0 ? homes.find((h) => h.label === query.slice(0, slash)) : undefined;
    const spec = home ? query.slice(slash + 1) : query;
    const inHome = () => (home ? listing.sessions.filter((s) => s.home.home === home.home) : listing.sessions);
    const find = (): CodexSession[] => {
      if (home || !looksLikePath(spec)) return matchSessions(spec, inHome());
      const dir = realOrSelf(path.resolve(deps.cwd(), spec.replace(/^~(?=\/|$)/, process.env.HOME || '~')));
      const there = listing.sessions.filter((s) => realOrSelf(s.project) === dir);
      // `.NET upgrade` is a title that looks like a path. The whole title only:
      // a folder without threads must not become some title that mentions it.
      return there.length ? there : listing.sessions.filter((s) => s.title.trim().toLowerCase() === spec.toLowerCase());
    };
    let matches = find();
    if (!matches.length) {
      // The hidden kinds are found too, but never beside one a person talked in.
      listing = await deps.read(homes, { everyKind: true });
      matches = find();
    }
    warn();
    if (!matches.length) return fail(1, `No Codex thread matches "${query}" (see: codev session list --codex). For a Claude session with that title: codev session ${cmd} -- 'codex:…'`);
    const running = await deps.running(homes);
    // One account that could not be read may have a thread that fits as well.
    const mayBeAnother = listing.warnings.length > 0 && !home && !isFullSessionId(spec);

    if (cmd === 'show') {
      const rows = matches.map((s) => {
        const state = runningStateOf(s, running);
        // Only what `resume` would print too: not for a thread that is open, or may be.
        const can = !mayBeAnother && state.state === 'stopped' && !s.archived && s.rolloutPath && isFolder(s.project);
        return { ...codexSummary(s, state), resumeCommand: can ? codexResumeCommand(s) : null };
      });
      if (!pretty) {
        out(JSON.stringify({ sessions: rows }));
        return 0;
      }
      rows.forEach((r, i) => {
        if (i) out('');
        const line = (k: string, v: string | null) => v && out(`${k.padEnd(14)}${v}`);
        line('Title', r.title || '(no title)');
        line('Thread id', r.sessionId);
        line('Codex account', `${r.account} (${r.codexHome})`);
        line('Project', r.projectPath);
        line('Running', r.live === null ? 'not known' : r.live ? `yes, ${r.status}` : 'no');
        line('Kind', `${r.kind}${r.originator ? `, started by ${r.originator}` : ''}${r.archived ? ', archived' : ''}`);
        line('Last activity', localTime(matches[i].lastActivityMs));
        line('Transcript', r.transcriptPath ?? 'gone');
        line('Send to', r.sendTo);
        line('Resume', r.resumeCommand);
      });
      return 0;
    }

    const picked = pickOne(matches);
    if (picked.ok === false) {
      return fail(2, `${matches.length} Codex threads match "${query}" — not guessing. Name one by id:`, matches);
    }
    const s = picked.session;
    if (!s.rolloutPath) return fail(1, `${s.sessionId}: its transcript is gone.`);

    if (cmd === 'view') {
      const messages = await deps.messages(s, last);
      if (!pretty) {
        out(JSON.stringify({ ...codexSummary(s, runningStateOf(s, running)), messages }));
        return 0;
      }
      out(`${s.title || '(no title)'} (${s.sessionId}) · Codex ${s.home.label} · ${s.project}`);
      for (const m of messages) {
        out('');
        out(`── ${m.role}${m.timestamp ? ` · ${localTime(Date.parse(m.timestamp))}` : ''} ──`);
        out(m.text);
      }
      return 0;
    }

    // resume
    const state = runningStateOf(s, running);
    if (state.state === 'running') {
      return fail(
        1,
        state.reachable
          ? `${s.sessionId} is running (${state.status}), so it was not opened a second time. ` +
              `To send it a message: codev session send '${codexAddress(s.home, s.sessionId)}' "<text>"`
          : `${s.sessionId} is open in another Codex window, app or run, so it was not opened a second time.`,
      );
    }
    if (state.state === 'unknown') {
      return fail(1, `Codex account "${s.home.label}" could not say whether ${s.sessionId} is running, so nothing was opened. Try again; if it stays so, start Codex once in that account.`);
    }
    if (s.archived) return fail(1, `${s.sessionId} is archived in Codex. Take it out first: CODEX_HOME=${shellQuote(s.home.home)} codex unarchive ${s.sessionId}`);
    const command = codexResumeCommand(s);
    if (!command) return fail(1, `Cannot resume: "${s.sessionId}" is not a usable thread id.`);
    if (mayBeAnother) {
      return fail(1, `Not every Codex account could be read, so "${query}" may fit another thread too; nothing was opened. If this is the one: codev session resume '${codexAddress(s.home, s.sessionId)}'`);
    }
    if (!isFolder(s.project)) {
      return fail(1, `Cannot resume ${s.sessionId}: its folder no longer exists (${s.project || 'unknown'}).`);
    }
    err(`Resuming ${s.title || s.sessionId} as Codex account ${s.home.label} in ${s.project}`);
    out(command);
    return 0;
  } catch (e) {
    return fail(1, `${cmd}: ${(e as Error).message}`);
  }
};
