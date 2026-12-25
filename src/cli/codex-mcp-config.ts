/**
 * The `[mcp_servers.codev]` table in a Codex home's config.toml — the one
 * place `codev account codex mcp install|remove|status` writes. Design:
 * docs/session-send-design.md § 7b.
 *
 * Codex reads `$CODEX_HOME/config.toml` and starts every `[mcp_servers.<name>]`
 * as a child of its app-server daemon, OUTSIDE the command sandbox (measured,
 * codex 0.178) — which is why a Codex thread can answer through the codev MCP
 * tool `send` where `codev session send` in its shell is blocked.
 *
 * The file is hand-curated, so this module edits it as text, not through a
 * TOML parser that would re-emit it: everything outside our own table stays
 * byte for byte (a file without a final newline gets one). Our table is the header `[mcp_servers.codev]` (any quoting)
 * and its sub-tables (`[mcp_servers.codev.tools.send]`), each running to the
 * next table header. A codev server written in any other form (an inline
 * table, dotted keys under `[mcp_servers]`) is refused: it is the user's own
 * and editing it by line would break it.
 *
 * Pure apart from `applyCodexMcp`, whose file system and validation come in
 * through `ConfigIo`.
 */

import * as fs from 'fs';
import * as path from 'path';

import { CLAUDE_NOTES_VAR } from './codex-claude-notes';
import { FOOTER_VAR } from './codex-footer';

export const SERVER_NAME = 'codev';

/** What the table says: how Codex starts the server, and which tools need no prompt. */
export interface McpServerSpec {
  command: string;
  args: string[];
  /** Tools written with `approval_mode = "approve"` (Codex asks for the others). */
  approvedTools: string[];
}

/** A TOML basic string. Pure. */
export const tomlString = (s: string): string =>
  '"' +
  s.replace(/[\\"\u0000-\u001f\u007f]/g, (c) => {
    switch (c) {
      case '\\':
        return '\\\\';
      case '"':
        return '\\"';
      case '\n':
        return '\\n';
      case '\t':
        return '\\t';
      case '\r':
        return '\\r';
      default:
        return `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
    }
  }) +
  '"';

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const tomlKey = (k: string): string => (BARE_KEY.test(k) ? k : tomlString(k));

/** The lines of our table, without a trailing blank line. Pure. */
export const renderCodexMcpBlock = (spec: McpServerSpec): string[] => {
  const L = [
    `[mcp_servers.${SERVER_NAME}]`,
    '# Written by CodeV (codev account codex mcp install): lets a Codex thread',
    '# message Claude Code sessions and other Codex threads. Remove it with',
    '# codev account codex mcp remove. CodeV rewrites only this table.',
    `command = ${tomlString(spec.command)}`,
    `args = [${spec.args.map(tomlString).join(', ')}]`,
  ];
  for (const tool of spec.approvedTools) {
    L.push('', `[mcp_servers.${SERVER_NAME}.tools.${tomlKey(tool)}]`, 'approval_mode = "approve"');
  }
  return L;
};

/**
 * The key path of a table header line (`[a."b c".d]` → ['a', 'b c', 'd']),
 * or null when the line is not a `[table]` header. An array-of-tables header
 * (`[[x]]`) is a header too: returned with `array: true`. Pure.
 */
export const parseHeader = (line: string): { path: string[]; array: boolean } | null => {
  const m = /^\s*(\[\[?)(.*?)(\]\]?)\s*(#.*)?$/.exec(line);
  if (!m) return null;
  const array = m[1] === '[[';
  if (array !== (m[3] === ']]')) return null;
  const keys = splitDottedKey(m[2]);
  return keys ? { path: keys, array } : null;
};

/** `a."b.c".'d'` → ['a', 'b.c', 'd']; null when it is not a key. Pure. */
export const splitDottedKey = (raw: string): string[] | null => {
  const out: string[] = [];
  let i = 0;
  const s = raw.trim();
  if (!s) return null;
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    let seg = '';
    if (s[i] === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) {
          const n = s[i + 1];
          seg += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          i += 2;
        } else seg += s[i++];
      }
      if (s[i] !== '"') return null;
      i++;
    } else if (s[i] === "'") {
      i++;
      while (i < s.length && s[i] !== "'") seg += s[i++];
      if (s[i] !== "'") return null;
      i++;
    } else {
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) seg += s[i++];
      if (!seg) return null;
    }
    out.push(seg);
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i >= s.length) break;
    if (s[i] !== '.') return null;
    i++;
  }
  return out;
};

const isOurs = (p: string[]): boolean => p.length >= 2 && p[0] === 'mcp_servers' && p[1] === SERVER_NAME;

/** The leading key of a `key = value` line (dotted), or null. Pure. */
const lineKey = (line: string): string[] | null => {
  const t = line.trim();
  if (!t || t.startsWith('#') || t.startsWith('[')) return null;
  // The key ends at the first `=` outside quotes.
  let q: string | null = null;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '=') return splitDottedKey(t.slice(0, i));
  }
  return null;
};

export interface ConfigScan {
  /** Line ranges [start, end) of our table and its sub-tables, in order. */
  blocks: Array<{ start: number; end: number }>;
  /** Set when a codev server is defined in a form this module does not edit. */
  foreign: string | null;
}

/**
 * Find our table(s) in config.toml's lines. A block runs from its header to
 * the next header; lines inside a multi-line string are never headers. Pure.
 */
export const scanConfig = (lines: string[]): ConfigScan => {
  const blocks: Array<{ start: number; end: number }> = [];
  let foreign: string | null = null;
  let current: string[] = []; // the table the line is in ([] = root)
  let openStart = -1;
  let inMulti: MultiState = null;
  const close = (at: number) => {
    if (openStart >= 0) blocks.push({ start: openStart, end: at });
    openStart = -1;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inMulti) {
      inMulti = lineEndState(line, inMulti);
      continue;
    }
    const header = parseHeader(line);
    if (header) {
      close(i);
      current = header.path;
      if (isOurs(header.path)) {
        if (header.array) foreign = `line ${i + 1}: [[${header.path.join('.')}]] is an array of tables`;
        else openStart = i;
      }
      continue;
    }
    const key = lineKey(line);
    if (key && !isOurs(current)) {
      const full = [...current, ...key];
      if (full.length >= 2 && full[0] === 'mcp_servers' && full[1] === SERVER_NAME) {
        foreign = `line ${i + 1}: the codev MCP server is defined with ${line.trim().slice(0, 60)}`;
      } else if (full.length === 1 && full[0] === 'mcp_servers') {
        foreign = `line ${i + 1}: mcp_servers is an inline table`;
      }
    }
    inMulti = lineEndState(line, null);
  }
  close(lines.length);
  return { blocks, foreign };
};

type MultiState = null | '"""' | "'''";

/**
 * Whether a multi-line string is still open at the end of `line`, given the
 * state at its start. Single-line strings and comments are skipped, so a
 * `"""` inside `# …` or inside `"…"` opens nothing. Pure.
 */
export const lineEndState = (line: string, start: MultiState): MultiState => {
  let state = start;
  let i = 0;
  while (i < line.length) {
    if (state === '"""') {
      // Escapes count inside a multi-line basic string.
      while (i < line.length && !line.startsWith('"""', i)) i += line[i] === '\\' ? 2 : 1;
      if (i >= line.length) return state;
      i += 3;
      state = null;
      continue;
    }
    if (state === "'''") {
      const j = line.indexOf("'''", i);
      if (j < 0) return state;
      i = j + 3;
      state = null;
      continue;
    }
    const c = line[i];
    if (c === '#') return null;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state = line.slice(i, i + 3) as MultiState;
      i += 3;
    } else if (c === '"') {
      i++;
      while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1;
      i++;
    } else if (c === "'") {
      const j = line.indexOf("'", i + 1);
      i = j < 0 ? line.length : j + 1;
    } else i++;
  }
  return state;
};

const isBlankOrComment = (line: string): boolean => {
  const t = line.trim();
  return t === '' || t.startsWith('#');
};

/**
 * The lines of a block without its trailing blank and comment lines: a
 * comment just above the next table describes that table, and stays. Pure.
 */
const trimBlock = (lines: string[], b: { start: number; end: number }): { start: number; end: number } => {
  let end = b.end;
  while (end > b.start + 1 && isBlankOrComment(lines[end - 1])) end--;
  return { start: b.start, end };
};

/** True when the lines after a trimmed block, up to the next header, are all blank. */
const blankTail = (lines: string[], t: { end: number }, b: { end: number }): boolean =>
  lines.slice(t.end, b.end).every((l) => l.trim() === '');

export type EditResult =
  | { ok: true; changed: boolean; text: string }
  | { ok: false; error: string };

const splitLines = (text: string): { lines: string[]; eol: string } => {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  // A final newline leaves an empty last element; the join puts it back.
  return { lines, eol };
};

/**
 * config.toml text with our table set to `spec`: replaced in place when it
 * is there, appended (after one blank line) when it is not. Text outside our
 * table is unchanged. Idempotent. Pure.
 */
export const installCodexMcp = (text: string, spec: McpServerSpec): EditResult => {
  const { lines, eol } = splitLines(text);
  const scan = scanConfig(lines);
  if (scan.foreign) return { ok: false, error: `${scan.foreign}; edit it by hand or remove it first` };
  const block = renderCodexMcpBlock(spec);
  if (scan.blocks.length) {
    // Our tables may be split (a sub-table moved elsewhere by hand): the
    // first keeps its place, the rest go.
    const out: string[] = [];
    let at = 0;
    scan.blocks.forEach((b, n) => {
      const t = trimBlock(lines, b);
      out.push(...lines.slice(at, t.start));
      if (n === 0) out.push(...block);
      // A later sub-table goes with its blank lines, not with a comment
      // that belongs to the table after it.
      at = n === 0 || !blankTail(lines, t, b) ? t.end : b.end;
    });
    out.push(...lines.slice(at));
    const next = out.join(eol);
    return { ok: true, changed: next !== text, text: next };
  }
  let head = text;
  if (head && !head.endsWith('\n')) head += eol;
  const sep = head ? eol : '';
  return { ok: true, changed: true, text: head + sep + block.join(eol) + eol };
};

/**
 * config.toml text without our table. When the table was the last thing in
 * the file, the one blank line `installCodexMcp` put before it goes too, so
 * install then remove gives the file back. Pure.
 */
export const removeCodexMcp = (text: string): EditResult => {
  const { lines, eol } = splitLines(text);
  const scan = scanConfig(lines);
  if (scan.foreign) return { ok: false, error: `${scan.foreign}; edit it by hand` };
  if (!scan.blocks.length) return { ok: true, changed: false, text };
  const drop = new Set<number>();
  let toEnd = false;
  for (const b of scan.blocks) {
    const t = trimBlock(lines, b);
    const whole = blankTail(lines, t, b);
    for (let i = b.start; i < (whole ? b.end : t.end); i++) drop.add(i);
    toEnd = whole && b.end === lines.length;
  }
  let kept = lines.filter((_, i) => !drop.has(i));
  if (toEnd) {
    // `kept` ends where the block began: drop the blank separator line.
    if (kept.length >= 1 && kept[kept.length - 1] === '') kept = kept.slice(0, -1);
    kept.push('');
    if (kept.length === 1) kept = [];
  }
  const next = kept.length ? kept.join(eol) : '';
  return { ok: true, changed: next !== text, text: next };
};

export interface CodexMcpStatus {
  installed: boolean;
  command: string | null;
  args: string[];
  /**
   * An app binary that gets ELECTRON_RUN_AS_NODE only from the `env` key, as
   * CodeV wrote it before `/usr/bin/env` (see codevMcpSpec): to be renewed.
   */
  oldForm: boolean;
  approvedTools: string[];
  /** The thread is told where Claude's notes on its repository are. */
  claudeNotes: boolean;
  /** The server offers a footer for `/statusline`. */
  footer: boolean;
  /** The Codex home our table names; null: none. Another one than the file's own: a copied config.toml. */
  servesHome: string | null;
  /** `enabled = false` in our table. */
  disabled: boolean;
  foreign: string | null;
}

const readValue = (line: string): string | null => {
  const m = /^\s*[A-Za-z_]+\s*=\s*(.*)$/.exec(line);
  return m ? m[1].trim() : null;
};

const parseStringArray = (raw: string): string[] => {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) out.push(m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2]);
  return out;
};

const RUN_AS_NODE = 'ELECTRON_RUN_AS_NODE';

/** What our table in config.toml says. Pure. */
export const codexMcpStatus = (text: string): CodexMcpStatus => {
  const { lines } = splitLines(text);
  const scan = scanConfig(lines);
  const st: CodexMcpStatus = {
    installed: false,
    command: null,
    args: [],
    oldForm: false,
    approvedTools: [],
    claudeNotes: false,
    footer: false,
    servesHome: null,
    disabled: false,
    foreign: scan.foreign,
  };
  for (const b of scan.blocks) {
    const header = parseHeader(lines[b.start]);
    if (!header) continue;
    const sub = header.path.slice(2);
    for (let i = b.start + 1; i < b.end; i++) {
      const key = lineKey(lines[i]);
      const value = readValue(lines[i]);
      if (!key || value === null) continue;
      if (sub.length === 0) {
        st.installed = true;
        if (key[0] === 'command') st.command = parseStringArray(value)[0] ?? null;
        if (key[0] === 'args') {
          st.args = parseStringArray(value);
          st.claudeNotes = st.args.includes(`${CLAUDE_NOTES_VAR}=1`);
          st.footer = st.args.includes(`${FOOTER_VAR}=1`);
          st.servesHome = st.args.find((a) => a.startsWith('CODEV_CODEX_HOME='))?.slice('CODEV_CODEX_HOME='.length) ?? null;
        }
        if (key[0] === 'env' && value.includes(RUN_AS_NODE)) st.oldForm = true;
        if (key[0] === 'enabled' && /^false\b/.test(value)) st.disabled = true;
      } else if (sub.length === 1 && sub[0] === 'env') {
        if (key[0] === RUN_AS_NODE) st.oldForm = true;
      } else if (sub.length === 2 && sub[0] === 'tools' && key[0] === 'approval_mode') {
        if (/^["']approve["']/.test(value)) st.approvedTools.push(sub[1]);
      }
    }
  }
  return st;
};

/** True when a Codex home's config.toml starts the codev MCP server. */
export const homeHasCodevMcp = (home: string): boolean => {
  try {
    const st = codexMcpStatus(fs.readFileSync(path.join(home, 'config.toml'), 'utf-8'));
    return st.installed && !st.disabled;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Writing the file
// ---------------------------------------------------------------------------

export interface ConfigIo {
  read: (file: string) => string | null;
  /** Atomic replace (temp file + rename), keeping the file's mode. */
  write: (file: string, text: string) => void;
  copy: (from: string, to: string) => void;
  remove: (file: string) => void;
  now: () => Date;
  /**
   * Ask Codex itself whether the edited file still loads (`codex mcp list
   * --json` on this home). Absent: no check.
   */
  validate?: (home: string) => Validation;
}

/** Codex loaded the file · could not (why) · was not asked (why: no codex binary). */
export type Validation = { ok: true } | { ok: false; why: string } | { ok: 'skipped'; why: string };

export type ApplyResult =
  | { ok: true; changed: boolean; file: string; backup: string | null; checked: Validation | null }
  | { ok: false; error: string; file: string; backup: string | null };

const stamp = (d: Date): string =>
  d.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

/**
 * Install or remove our table in `<home>/config.toml`: back the file up
 * first (`config.toml.codev-backup-<UTC time>`), write it atomically, let
 * Codex check that it still loads, and put the backup back when it does not
 * — a config.toml Codex cannot read stops every Codex session of that home.
 */
export const applyCodexMcp = (
  home: string,
  edit: (text: string) => EditResult,
  io: ConfigIo,
): ApplyResult => {
  const file = path.join(home, 'config.toml');
  const before = io.read(file);
  const r = edit(before ?? '');
  if (r.ok === false) return { ok: false, error: r.error, file, backup: null };
  if (!r.changed) return { ok: true, changed: false, file, backup: null, checked: null };
  let backup: string | null = null;
  if (before !== null) {
    // Never over an earlier backup (two changes within one second): each
    // change keeps its own copy of the file it started from.
    const base = `${file}.codev-backup-${stamp(io.now())}`;
    backup = base;
    for (let n = 2; io.read(backup) !== null; n++) backup = `${base}-${n}`;
    io.copy(file, backup);
  }
  io.write(file, r.text);
  const checked = io.validate ? io.validate(home) : null;
  if (checked && checked.ok === false) {
    if (backup) io.copy(backup, file);
    else io.remove(file);
    return {
      ok: false,
      error: `Codex could not load the edited config.toml, so it was put back: ${checked.why}`,
      file,
      backup,
    };
  }
  return { ok: true, changed: true, file, backup, checked };
};

export const realConfigIo = (validate?: (home: string) => Validation): ConfigIo => ({
  read: (file) => {
    try {
      return fs.readFileSync(file, 'utf-8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  },
  write: (file, text) => {
    let mode = 0o600;
    try {
      mode = fs.statSync(file).mode & 0o777;
    } catch {
      // new file
    }
    const tmp = `${file}.codev-tmp-${process.pid}`;
    fs.writeFileSync(tmp, text, { mode });
    fs.renameSync(tmp, file);
  },
  copy: (from, to) => fs.copyFileSync(from, to),
  remove: (file) => fs.rmSync(file, { force: true }),
  now: () => new Date(),
  validate,
});

// ---------------------------------------------------------------------------
// What the table names
// ---------------------------------------------------------------------------

/** The tools pre-approved by default: `send` (the others are read-only and never ask). */
export const DEFAULT_APPROVED_TOOLS = ['send'];

/**
 * How Codex should start `codev session mcp` for `home`. The installed app
 * (the registry's appPath/appExec, which the app refreshes on every launch)
 * is preferred, so a test build or a moved checkout does not end up in a
 * long-lived config; `self` (or no recorded app) names the CLI that is
 * running now: the app's Resources/cli/codev-session.js under
 * ELECTRON_RUN_AS_NODE, or the standalone codev.js under node. Null when
 * neither is known (run from source). CODEV_CODEX_HOME tells the server
 * which home it serves: Codex does not pass CODEX_HOME to MCP servers
 * (measured, 0.178).
 *
 * Both variables are set by `/usr/bin/env` in the command itself, not by the
 * table's `env` key: the ChatGPT desktop app reads the same config.toml and
 * starts the server without them. The app binary without ELECTRON_RUN_AS_NODE
 * is the whole app, which brought the running CodeV forward while the user
 * was typing somewhere else (src/cli-launch.ts). Pure.
 */
export const codevMcpSpec = (o: {
  home: string;
  appPath?: string;
  appExec?: string;
  self: boolean;
  argv1?: string;
  execPath: string;
  isElectron: boolean;
  approve: boolean;
  /** Point threads at Claude's notes on their repository (codex-claude-notes.ts). */
  claudeNotes?: boolean;
  /** Offer a footer (codex-footer.ts). */
  footer?: boolean;
  /** Where the installer's CodeV keeps its files, when that is not the usual place: Codex does not pass these on. */
  storeEnv?: Record<string, string | undefined>;
}): McpServerSpec | null => {
  const approvedTools = o.approve ? [...DEFAULT_APPROVED_TOOLS] : [];
  const withEnv = (asNode: boolean, words: string[]): McpServerSpec => ({
    command: '/usr/bin/env',
    args: [
      ...(asNode ? [`${RUN_AS_NODE}=1`] : []),
      `CODEV_CODEX_HOME=${o.home}`,
      ...(o.claudeNotes ? [`${CLAUDE_NOTES_VAR}=1`] : []),
      ...(o.footer ? [`${FOOTER_VAR}=1`] : []),
      ...(o.footer && o.storeEnv?.CODEV_INSTANCE ? [`CODEV_INSTANCE=${o.storeEnv.CODEV_INSTANCE}`] : []),
      // Whole: the server runs in each thread's own folder.
      ...(o.footer && o.storeEnv?.CODEV_USAGE_DIR ? [`CODEV_USAGE_DIR=${path.resolve(o.storeEnv.CODEV_USAGE_DIR)}`] : []),
      ...words,
    ],
    approvedTools,
  });
  if (!o.self && o.appPath) {
    const exec = o.appExec || path.join(o.appPath, 'Contents', 'MacOS', path.basename(o.appPath, '.app'));
    return withEnv(true, [exec, path.join(o.appPath, 'Contents', 'Resources', 'cli', 'codev-session.js'), 'mcp']);
  }
  const script = o.argv1;
  if (!script || !path.isAbsolute(script) || !script.endsWith('.js')) return null;
  const base = path.basename(script);
  const args =
    base === 'codev.js'
      ? [script, 'session', 'mcp']
      : [path.join(path.dirname(script), 'codev-session.js'), 'mcp'];
  return withEnv(o.isElectron, [o.execPath, ...args]);
};
