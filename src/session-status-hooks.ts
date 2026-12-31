/**
 * Session Status Hooks — manages Claude Code hook configuration
 * for detecting session status (working/idle/needs-attention).
 *
 * Hooks write status files to ~/.claude/codev-status/{sessionId}.json
 * CodeV watches this directory via fs.watch for real-time updates.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getScannableAccounts, getProjectsDir } from './accounts';
import { lastLines } from './transcript-ends';

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const STATUS_DIR = path.join(CLAUDE_DIR, 'codev-status');
const HOOK_SCRIPT_PATH = path.join(CLAUDE_DIR, 'codev-status-hook.sh');
const HOOK_MARKER = 'codev-status-hook';

const HOOK_EVENTS = [
  'Stop',
  'UserPromptSubmit',
  'PermissionRequest',
  'SubagentStart',
  'SessionEnd',
  // Clears a needs-attention once the batch that asked has resolved. Added
  // after 1.0.102; installHooks adds it to an existing install at app start.
  'PostToolBatch',
  // Denying a permission request, or Esc at one or while Claude works, fires
  // only this (Claude Code 2.1.335+): no Stop, no PostToolBatch. Without it
  // a denied request stayed needs-attention until the next prompt.
  'Interrupt',
];

/**
 * Events registered to a second copy of the script, at its own path, instead
 * of `codev-status-hook.sh`: PostToolBatch and Interrupt. CodeV 1.0.102 and
 * older rewrite that path with their own script at every start and know only
 * the first five events: their script writes `unknown` for any other event
 * (and reads all of a batch's tool output first), and their uninstall leaves a registration they do not
 * know pointing at the file they delete. A path an older CodeV never writes
 * or deletes keeps PostToolBatch working while an older build runs, side by
 * side or after a downgrade.
 */
const BATCH_EVENTS = new Set(['PostToolBatch', 'Interrupt']);
const BATCH_SCRIPT_NAME = 'codev-status-hook-batch.sh';

/** The batch script's path: beside the main script. */
export const batchScriptPathFor = (scriptPath: string): string =>
  path.join(path.dirname(scriptPath), BATCH_SCRIPT_NAME);

const BATCH_SCRIPT_PATH = batchScriptPathFor(HOOK_SCRIPT_PATH);

/** The script an event is registered to, for a main script at `scriptPath`. */
const scriptForEvent = (event: string, scriptPath: string): string =>
  BATCH_EVENTS.has(event) ? batchScriptPathFor(scriptPath) : scriptPath;

const VSCODE_INDEX_PATH = path.join(STATUS_DIR, 'vscode-sessions.jsonl');

export const HOOK_SCRIPT = `#!/bin/bash
# CodeV session status hook — writes status for CodeV to watch
# Auto-managed by CodeV. Do not edit manually.
#
# Claude Code waits for this hook before it goes on (before it sends the
# prompt, for UserPromptSubmit) and drops it after its 5 s timeout. So it
# parses with bash builtins and starts only two processes, date and mv: on
# a machine short of memory each process start can take hundreds of ms.
# Written for /bin/bash 3.2 (macOS): no $EPOCHSECONDS, no printf %(%s)T.
#
# Only the first 16 KB is read. Every field used here comes before the end
# of hook_event_name (paths are at most 1 KB on macOS), and read takes one
# byte per system call from a pipe: a PostToolBatch carries its tools'
# output, and reading 1 MB of it took ~0.6 s. Claude Code does not mind a
# hook that leaves the rest unread.
IFS= read -r -n 16384 -d '' INPUT
NOW=''  # set once, below; never taken from the environment

# The first "name":"value" in the input, as a whole JSON string: an escaped
# quote or backslash (\\" \\\\) is part of the value, not its end. The value is
# kept exactly as it came, still JSON-escaped, so it can be written back
# into a JSON string as is — escaping it again would double every backslash.
field() {
  local re='"'$1'":"(([^"\\\\]|\\\\.)*)"'
  if [[ $INPUT =~ $re ]]; then VALUE=\${BASH_REMATCH[1]}; else VALUE=''; fi
}

field session_id; SESSION_ID=$VALUE
field hook_event_name; EVENT=$VALUE
field cwd; CWD=$VALUE  # still JSON-escaped (see field)

# The id becomes a file name below: one holding a "/" could write or delete
# outside the status directory. An empty one ends here too.
re='^[A-Za-z0-9_-]+$'
[[ $SESSION_ID =~ $re ]] || exit 0

# What each event means. An event this script does not know writes nothing,
# and neither does an empty one (no hook_event_name in the first 16 KB): a
# newer CodeV may register this file for an event added after it, and a
# status of "unknown" would overwrite a real one.
case "$EVENT" in
  UserPromptSubmit|SubagentStart|PostToolBatch) STATUS="working" ;;
  Stop|Interrupt)                STATUS="idle" ;;
  PermissionRequest)             STATUS="needs-attention" ;;
  SessionEnd)                    STATUS='' ;;
  *)                             exit 0 ;;
esac

# Set only for an event from inside a subagent (empty for the main thread).
# Claude Code puts it before hook_event_name; a tool's own input, after it,
# may hold a key of the same name, so only that first part is searched.
HEAD=\${INPUT%%'"hook_event_name"'*}
re='"agent_id":"([^"]*)"'
if [[ $HEAD =~ $re ]]; then AGENT=\${BASH_REMATCH[1]}; else AGENT=''; fi

STATUS_DIR="$HOME/.claude/codev-status"
STATUS_FILE="$STATUS_DIR/$SESSION_ID.json"

# PostToolBatch runs after every batch of tool calls, so it must cost almost
# nothing: it reads the status file with bash's own read (no process) and
# writes only to clear a needs-attention that the same agent raised — the
# main thread, or one subagent. That batch has now resolved: the request was
# approved and the tool ran, or it was denied. Any other status is left as
# it is; a late batch from a background subagent must not undo a Stop.
if [ "$EVENT" = PostToolBatch ]; then
  LINE=''
  [ -f "$STATUS_FILE" ] && IFS= read -r LINE < "$STATUS_FILE"
  case "$LINE" in '{"status":"needs-attention",'*) ;; *) exit 0 ;; esac
  re='"agent":"([^"]*)"'
  if [[ $LINE =~ $re ]]; then OWNER=\${BASH_REMATCH[1]}; else OWNER=''; fi
  [ "$OWNER" = "$AGENT" ] || exit 0
fi

# Interrupt is registered to the batch script, which an older CodeV does not
# know: turning Session Status off there removes the status directory but
# leaves this registration. Without the directory, write nothing.
if [ "$EVENT" = Interrupt ] && [ ! -d "$STATUS_DIR" ]; then exit 0; fi

[ -d "$STATUS_DIR" ] || mkdir -p "$STATUS_DIR"

# Track VS Code sessions in index file (for CodeV to discover closed sessions)
if [ "$CLAUDE_CODE_ENTRYPOINT" = "claude-vscode" ]; then
  VS_MARKER="$STATUS_DIR/.vs-$SESSION_ID"
  if [ ! -f "$VS_MARKER" ]; then
    : > "$VS_MARKER"
    NOW=$(date +%s)
    printf '%s\\n' "{\\"sessionId\\":\\"$SESSION_ID\\",\\"cwd\\":\\"$CWD\\",\\"timestamp\\":$NOW}" >> "$STATUS_DIR/vscode-sessions.jsonl"
  fi
fi

if [ "$EVENT" = SessionEnd ]; then
  rm -f "$STATUS_DIR/$SESSION_ID.json" "$STATUS_DIR/.vs-$SESSION_ID"
  exit 0
fi

# Atomic write via temp file + mv (the VS Code branch may have read the time)
[ -n "$NOW" ] || NOW=$(date +%s)
# One temp file per process: two hooks of one session (a subagent's and the
# main thread's) can run at once, and a shared name lets one move the
# other's half-written file into place, or fail its mv.
TMPFILE="$STATUS_DIR/.$SESSION_ID.$$.tmp"
# A needs-attention names the agent that raised it, right after the status,
# so that only that agent's PostToolBatch clears it (see above).
OWNER_FIELD=''
[ "$STATUS" = needs-attention ] && OWNER_FIELD=",\\"agent\\":\\"$AGENT\\""
# PostToolBatch: another hook of this session (a subagent's new request, a
# SessionEnd) may have written since the read above, while date ran. Write
# only if the file still holds the line read then. A builtin read, before
# the temp file: a skip starts no process after date, and leaves nothing to
# remove.
if [ "$EVENT" = PostToolBatch ]; then
  AGAIN=''
  [ -f "$STATUS_FILE" ] && IFS= read -r AGAIN < "$STATUS_FILE"
  [ "$AGAIN" = "$LINE" ] || exit 0
fi
# printf, not echo: an echo that expands backslash escapes (xpg_echo, as in
# sh mode) would turn the cwd's \\\\ into one backslash.
printf '%s\\n' "{\\"status\\":\\"$STATUS\\"$OWNER_FIELD,\\"timestamp\\":$NOW,\\"cwd\\":\\"$CWD\\"}" > "$TMPFILE"
mv -f "$TMPFILE" "$STATUS_FILE"
`;

/**
 * All accounts' settings.json paths. The hook script + status dir stay at
 * ~/.claude (fixed — the script always writes to ~/.claude/codev-status), but
 * the hook must be REGISTERED in each account's settings.json so status fires
 * for sessions running under any account.
 */
export const getSettingsPaths = (): string[] =>
  getScannableAccounts().map((a) => path.join(a.dir, 'settings.json'));

/** Back up a settings.json before we modify it. */
const backupSettings = (settingsPath: string): void => {
  try {
    if (fs.existsSync(settingsPath)) {
      fs.copyFileSync(settingsPath, `${settingsPath}.codev-bak`);
    }
  } catch {
    // best-effort backup
  }
};

/**
 * Replace a file's contents in one step: written to a temp file beside it,
 * then renamed over it, so a reader (Claude Code reading settings.json, bash
 * reading a script it is running) sees the old bytes or the new, never half.
 * A symlink is followed and its target replaced, so a settings.json kept
 * elsewhere and linked into the config dir stays linked; the file keeps its
 * mode unless `mode` is given. `stillValid` is asked last, right before the
 * rename: on false nothing is replaced. Returns whether it replaced the file.
 */
export const writeFileAtomic = (
  target: string,
  text: string,
  mode?: number,
  stillValid: () => boolean = () => true,
): boolean => {
  let real = target;
  try {
    real = fs.realpathSync(target);
  } catch {
    // not there yet: create it at `target`
  }
  let fileMode = mode;
  if (fileMode === undefined) {
    try {
      fileMode = fs.statSync(real).mode & 0o7777;
    } catch {
      fileMode = 0o644;
    }
  }
  fs.mkdirSync(path.dirname(real), { recursive: true });
  const tmp = `${real}.codev-${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: fileMode });
    fs.chmodSync(tmp, fileMode); // writeFileSync's mode is masked by the umask
    if (!stillValid()) {
      fs.unlinkSync(tmp);
      return false;
    }
    fs.renameSync(tmp, real);
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
};

/** A settings.json's bytes, or null when there is no such file. */
const readSettingsBytes = (settingsPath: string): Buffer | null => {
  try {
    return fs.readFileSync(settingsPath);
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
};

/** How often an edit is redone when the file changes under it. */
const SETTINGS_ATTEMPTS = 5;

/**
 * Read a settings.json, edit it, write it back — without undoing a change
 * someone else (Claude Code, the user's editor) saved in between. The file is
 * read again right before the rename; if its bytes are not the ones the edit
 * started from, the whole edit is redone on the new content. After a few
 * attempts it throws and leaves the file as the others wrote it. What is left
 * is the rename itself: a save between that last read and the rename is still
 * lost, since neither rename nor Claude Code offers a compare-and-swap or a
 * lock.
 *
 * `edit` gets the current bytes (null: no file) and returns the new text, or
 * null when there is nothing to write — which is also only true of the bytes it
 * got, so they are read again then too. `redo` is true after a collision.
 */
export const editSettings = (
  settingsPath: string,
  edit: (bytes: Buffer | null, redo: boolean) => string | null,
): void => {
  for (let attempt = 0; attempt < SETTINGS_ATTEMPTS; attempt++) {
    const before = readSettingsBytes(settingsPath);
    const text = edit(before, attempt > 0);
    // latin1 maps each byte to one character, so this compares bytes.
    const unchanged = () =>
      readSettingsBytes(settingsPath)?.toString('latin1') === before?.toString('latin1');
    if (text === null) {
      if (unchanged()) return;
      continue;
    }
    backupSettings(settingsPath);
    if (writeFileAtomic(settingsPath, text, undefined, unchanged)) return;
  }
  throw new Error(`${settingsPath} kept changing while CodeV edited it; left as it is`);
};

/**
 * Write a hook script only when its text differs (an older CodeV, or a hand
 * edit), and make sure it is executable. Returns whether it wrote.
 */
const writeScript = (scriptPath: string): boolean => {
  let same = false;
  try {
    same = fs.readFileSync(scriptPath, 'utf-8') === HOOK_SCRIPT;
  } catch {
    // missing: write it
  }
  if (same) {
    try {
      fs.accessSync(scriptPath, fs.constants.X_OK);
    } catch {
      fs.chmodSync(scriptPath, 0o755);
    }
    return false;
  }
  writeFileAtomic(scriptPath, HOOK_SCRIPT, 0o755);
  return true;
};

/**
 * Remove, from a list of settings.json hook entries, every hook whose command
 * `drop` matches. An entry left with no hook goes too; an entry that also
 * runs another tool's hook keeps that hook. Returns the new list and how many
 * hooks were removed.
 */
export const withoutCommands = (
  entries: unknown,
  drop: (command: unknown) => boolean,
): { list: any[]; removed: number } => {
  if (!Array.isArray(entries)) return { list: entries as any, removed: 0 };
  let removed = 0;
  const list: any[] = [];
  for (const entry of entries) {
    if (!Array.isArray(entry?.hooks)) {
      list.push(entry);
      continue;
    }
    const kept = entry.hooks.filter((h: any) => !drop(h?.command));
    if (kept.length === entry.hooks.length) {
      list.push(entry);
      continue;
    }
    removed += entry.hooks.length - kept.length;
    if (kept.length > 0) list.push({ ...entry, hooks: kept });
  }
  return { list, removed };
};

export const isPlainObject = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Why a parsed settings.json is not a shape the installer may edit, or ''
 * when it is: the root must be an object, `hooks` absent or an object, and
 * each event this build registers absent or a list. `null` counts as
 * absent, as it always has: the installer fills it in.
 */
const settingsShapeProblem = (settings: unknown): string => {
  if (!isPlainObject(settings)) return 'its root is not an object';
  const hooks = (settings as any).hooks;
  if (hooks === undefined || hooks === null) return '';
  if (!isPlainObject(hooks)) return '"hooks" is not an object';
  const odd = HOOK_EVENTS.find((e) => hooks[e] != null && !Array.isArray(hooks[e]));
  return odd ? `"hooks.${odd}" is not a list` : '';
};

/**
 * Merge our hook into one account's settings.json (idempotent). `scriptPath`
 * is the main script registered: always `HOOK_SCRIPT_PATH` in the app; a
 * test passes a temp path. A BATCH_EVENTS event goes to the batch script
 * beside it; a registration of it to the main script (made by a build
 * before the split) is moved over.
 */
export const installHookIntoSettings = (
  settingsPath: string,
  scriptPath: string = HOOK_SCRIPT_PATH,
): void =>
  editSettings(settingsPath, (bytes, redo) =>
    withHooksInstalled(settingsPath, scriptPath, bytes, redo),
  );

/** One pass of `installHookIntoSettings`: the new text, or null to write nothing. */
const withHooksInstalled = (
  settingsPath: string,
  scriptPath: string,
  bytes: Buffer | null,
  redo: boolean,
): string | null => {
  // Abort if the file exists but can't be parsed (don't overwrite). After a
  // collision that may be another program's half-written file: report it.
  let settings: any = {};
  try {
    if (bytes) settings = JSON.parse(bytes.toString('utf-8'));
  } catch (err) {
    if (redo) throw err;
    return null;
  }

  // A file of another shape is left as it is, like one that does not parse:
  // a root that is not an object (`null`, a list), or a `hooks` value, or
  // one event's value, that is not what Claude Code reads (`null` there
  // counts as absent). Rewriting it
  // would mean guessing what its writer meant.
  const shapeProblem = settingsShapeProblem(settings);
  if (shapeProblem) {
    console.warn(`[session-status] not changing ${settingsPath}: ${shapeProblem}`);
    return null;
  }

  if (!settings.hooks) settings.hooks = {};

  let modified = false;
  const ours = new Set([scriptPath, batchScriptPathFor(scriptPath)]);

  for (const event of HOOK_EVENTS) {
    if (!settings.hooks[event]) settings.hooks[event] = [];
    const want = scriptForEvent(event, scriptPath);

    // Our other script registered for this event: move it to the right one.
    const moved = withoutCommands(
      settings.hooks[event],
      (command) => ours.has(command as string) && command !== want,
    );
    if (moved.removed > 0) {
      settings.hooks[event] = moved.list;
      modified = true;
    }

    // Check if our hook is already installed
    const hasOurHook = settings.hooks[event].some((entry: any) =>
      entry?.hooks?.some?.((h: any) => h?.command === want)
    );

    if (!hasOurHook) {
      settings.hooks[event].push({
        matcher: '',
        hooks: [{ type: 'command', command: want, timeout: 5 }],
      });
      modified = true;
    }
  }

  return modified ? JSON.stringify(settings, null, 2) : null;
};

/**
 * Write both scripts (when they differ) and register them in each
 * settings.json. The scripts come first, so a registration never points at
 * a file that is not there yet. One account that cannot be written does not
 * stop the others: each is tried, and the first failure is thrown after the
 * loop (Settings → Reinstall reports it).
 */
export const installHooksAt = (scriptPath: string, settingsPaths: string[]): void => {
  writeScript(scriptPath);
  writeScript(batchScriptPathFor(scriptPath));
  let firstError: unknown;
  for (const settingsPath of settingsPaths) {
    try {
      installHookIntoSettings(settingsPath, scriptPath);
    } catch (err) {
      console.error(`[session-status] could not register the hook in ${settingsPath}:`, err);
      firstError ??= err;
    }
  }
  if (firstError !== undefined) throw firstError;
};

/**
 * Install hooks into every configured account's settings.json (idempotent).
 * The hook scripts + status dir are shared at ~/.claude.
 */
export const installHooks = (): void => {
  fs.mkdirSync(STATUS_DIR, { recursive: true });
  installHooksAt(HOOK_SCRIPT_PATH, getSettingsPaths());
};

/**
 * Remove our hooks from one account's settings.json: either script, under
 * EVERY event key, not only the ones this build registers — a newer build
 * may have registered one this build does not know. Returns false when a
 * registration may be left: the file could not be read, parsed or written.
 */
export const removeHookFromSettings = (
  settingsPath: string,
  scriptPath: string = HOOK_SCRIPT_PATH,
): boolean => {
  try {
    editSettings(settingsPath, (bytes) => withHooksRemoved(scriptPath, bytes));
    return true;
  } catch (err) {
    console.error(`[session-status] could not unregister the hook from ${settingsPath}:`, err);
    return false;
  }
};

/** One pass of `removeHookFromSettings`: the new text, or null when clean. */
const withHooksRemoved = (scriptPath: string, bytes: Buffer | null): string | null => {
  // Only a file that is not there is clean; one that cannot be read threw.
  if (!bytes) return null;
  const settings: any = JSON.parse(bytes.toString('utf-8'));
  // Not an object, or no hooks object: Claude Code finds no hook of ours.
  if (!isPlainObject(settings)) return null;
  if (!settings.hooks || typeof settings.hooks !== 'object') return null;

  const ours = new Set([scriptPath, batchScriptPathFor(scriptPath)]);
  let modified = false;
  for (const event of Object.keys(settings.hooks)) {
    const { list, removed } = withoutCommands(settings.hooks[event], (command) =>
      ours.has(command as string),
    );
    if (removed === 0) continue;
    modified = true;
    if (list.length === 0) delete settings.hooks[event];
    else settings.hooks[event] = list;
  }

  if (Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }
  return modified ? JSON.stringify(settings, null, 2) : null;
};

/**
 * Unregister both scripts from each settings.json, then delete them — only
 * when every account unregistered cleanly. A registration left behind (a
 * read-only settings.json) pointing at a deleted script would fail on every
 * event; a script kept on disk does no harm.
 */
export const removeHooksAt = (scriptPath: string, settingsPaths: string[]): void => {
  let clean = true;
  for (const settingsPath of settingsPaths) {
    if (!removeHookFromSettings(settingsPath, scriptPath)) clean = false;
  }
  if (!clean) {
    console.error(
      `[session-status] keeping ${scriptPath} and its batch script: a settings.json may still register them`,
    );
    return;
  }
  try { fs.unlinkSync(scriptPath); } catch {}
  try { fs.unlinkSync(batchScriptPathFor(scriptPath)); } catch {}
};

/**
 * Every name the hook script or the app has ever written in the status dir:
 * `<session>.json`, the temp files `.<session>.<pid>.tmp` (hook),
 * `.<session>.tmp` (1.0.102 and older) and `.codev-<session>.tmp` (app),
 * the `.vs-<session>` markers and the VS Code index.
 */
const STATUS_DIR_FILE =
  /^(?:[A-Za-z0-9_-]+\.json|\.[A-Za-z0-9_-]+(?:\.[0-9]+)?\.tmp|\.vs-[A-Za-z0-9_-]+|vscode-sessions\.jsonl)$/;

/**
 * Delete the status dir: only the files CodeV writes there, then the dir if
 * nothing else is in it. A symlink is left alone, with all it points to: the
 * files there may be another program's.
 */
const removeStatusDir = (): void => {
  try {
    if (!fs.lstatSync(STATUS_DIR).isDirectory()) return;
    for (const f of fs.readdirSync(STATUS_DIR)) {
      if (!STATUS_DIR_FILE.test(f)) continue;
      try { fs.unlinkSync(path.join(STATUS_DIR, f)); } catch {}
    }
    fs.rmdirSync(STATUS_DIR);
  } catch {
    // not there, or not empty
  }
};

/**
 * Remove our hooks from every account's settings.json + delete the shared
 * hook scripts and status dir.
 */
export const removeHooks = (): void => {
  removeHooksAt(HOOK_SCRIPT_PATH, getSettingsPaths());
  removeStatusDir();
};

/**
 * Check if our hooks are currently installed
 */
export const isHooksInstalled = (): boolean => {
  // Consistent with multi-account install/remove: installed if any account's
  // settings.json has our hook.
  return getSettingsPaths().some((settingsPath) => {
    try {
      if (!fs.existsSync(settingsPath)) return false;
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      return HOOK_EVENTS.some((event) =>
        settings.hooks?.[event]?.some((entry: any) =>
          entry?.hooks?.some?.(
            (h: any) => h?.command === scriptForEvent(event, HOOK_SCRIPT_PATH),
          ),
        ),
      );
    } catch {
      return false;
    }
  });
};

// ---------------------------------------------------------------------------
// Health (#93): is the hook in place, for every account?
// ---------------------------------------------------------------------------

/**
 * The script on disk:
 * - `ok` — the bytes this build installs, and executable;
 * - `missing` — no file (deleted by hand, or by another tool);
 * - `outdated` — another text: an older CodeV wrote it, or it was edited;
 * - `not-executable` — the right text without the execute bit: Claude Code
 *   cannot run it.
 */
export type HookScriptState = 'ok' | 'missing' | 'outdated' | 'not-executable';

/**
 * One account's `settings.json`:
 * - `ok` — the hook is registered for every event this build uses;
 * - `missing` — registered for none (or the file does not exist);
 * - `partial` — for some events only: an older CodeV, or a hand edit;
 * - `unreadable` — not JSON. The installer never rewrites a file it cannot
 *   parse, so reinstalling cannot fix this one; it needs a hand fix.
 */
export type HookRegistrationState = 'ok' | 'missing' | 'partial' | 'unreadable';

export interface HookHealth {
  /** The first script that is not `ok`, else the main one. */
  script: { path: string; state: HookScriptState };
  /** Each script: the main one, then the batch one (BATCH_EVENTS). */
  scripts: { path: string; state: HookScriptState }[];
  accounts: {
    label: string;
    settingsPath: string;
    state: HookRegistrationState;
    /** Events the hook is not registered for (all of them when `missing`). */
    missingEvents: string[];
  }[];
  /** Both scripts `ok` and every account `ok`. */
  healthy: boolean;
  /** Every event this build registers the hook for. */
  events: string[];
}

/** What `checkHookHealth` reads; injectable so the check runs on temp files. */
export interface HookHealthDeps {
  scriptPath?: string;
  accounts?: { label: string; settingsPath: string }[];
}

const scriptState = (scriptPath: string): HookScriptState => {
  let text: string;
  try {
    text = fs.readFileSync(scriptPath, 'utf-8');
  } catch {
    return 'missing';
  }
  if (text !== HOOK_SCRIPT) return 'outdated';
  try {
    fs.accessSync(scriptPath, fs.constants.X_OK);
  } catch {
    return 'not-executable';
  }
  return 'ok';
};

const registrationState = (
  settingsPath: string,
  scriptPath: string,
): { state: HookRegistrationState; missingEvents: string[] } => {
  let settings: any = {};
  try {
    if (fs.existsSync(settingsPath)) {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    }
  } catch {
    return { state: 'unreadable', missingEvents: [...HOOK_EVENTS] };
  }
  // The same test the installer uses to decide it has nothing to add: each
  // event registered to its own script (a PostToolBatch still registered to
  // the main script is missing, and Reinstall moves it).
  const missingEvents = HOOK_EVENTS.filter(
    (event) =>
      !(Array.isArray(settings?.hooks?.[event]) &&
        settings.hooks[event].some((entry: any) =>
          entry?.hooks?.some?.(
            (h: any) => h?.command === scriptForEvent(event, scriptPath),
          ),
        )),
  );
  const state: HookRegistrationState =
    missingEvents.length === 0
      ? 'ok'
      : missingEvents.length === HOOK_EVENTS.length
        ? 'missing'
        : 'partial';
  return { state, missingEvents };
};

/**
 * Read-only: is the status hook script present and current, and is it
 * registered in each account's `settings.json`? Writes nothing.
 */
export const checkHookHealth = (deps: HookHealthDeps = {}): HookHealth => {
  const scriptPath = deps.scriptPath ?? HOOK_SCRIPT_PATH;
  const accounts =
    deps.accounts ??
    getScannableAccounts().map((a) => ({
      label: a.label,
      settingsPath: path.join(a.dir, 'settings.json'),
    }));
  const scripts = [scriptPath, batchScriptPathFor(scriptPath)].map((p) => ({
    path: p,
    state: scriptState(p),
  }));
  const script = scripts.find((s) => s.state !== 'ok') ?? scripts[0];
  const rows = accounts.map((a) => ({
    label: a.label,
    settingsPath: a.settingsPath,
    ...registrationState(a.settingsPath, scriptPath),
  }));
  return {
    script,
    scripts,
    accounts: rows,
    healthy: scripts.every((s) => s.state === 'ok') && rows.every((r) => r.state === 'ok'),
    events: [...HOOK_EVENTS],
  };
};

export type ReinstallResult =
  | { ok: true; health: HookHealth }
  | {
      ok: false;
      /**
       * `test-instance` — a test instance never writes the hook (it is shared
       * with the installed app); `disabled` — Session Status is off, and
       * reinstalling would turn it back on behind the toggle's back;
       * `failed` — the installer threw (a write was refused).
       */
      reason: 'test-instance' | 'disabled' | 'failed';
      error?: string;
      health: HookHealth;
    };

export interface ReinstallDeps {
  testInstance: boolean;
  enabled: () => Promise<boolean>;
  /** The existing installer: `installHooks`. */
  install?: () => void;
  check?: () => HookHealth;
}

/**
 * Settings → Sessions → Reinstall (#93): rewrite the script and add any
 * missing registration through the SAME installer the app runs at start
 * (`installHooks`) — never another writer of `settings.json`. A test instance
 * refuses before touching anything. The answer carries a fresh health check
 * either way, so the panel shows what is on disk now.
 */
export const reinstallHooks = async (deps: ReinstallDeps): Promise<ReinstallResult> => {
  const check = deps.check ?? (() => checkHookHealth());
  if (deps.testInstance) return { ok: false, reason: 'test-instance', health: check() };
  if (!(await deps.enabled())) return { ok: false, reason: 'disabled', health: check() };
  try {
    (deps.install ?? installHooks)();
  } catch (err) {
    return {
      ok: false,
      reason: 'failed',
      error: String((err as Error)?.message ?? err).slice(0, 200),
      health: check(),
    };
  }
  return { ok: true, health: check() };
};

export type SessionStatus = 'working' | 'idle' | 'needs-attention' | 'unknown' | null;

/**
 * Read VS Code session index (written by hooks when CLAUDE_CODE_ENTRYPOINT=claude-vscode).
 * Returns a Map of sessionId -> cwd.
 */
export const readVSCodeIndex = (): Map<string, string> => {
  const index = new Map<string, string>();
  try {
    if (!fs.existsSync(VSCODE_INDEX_PATH)) return index;
    const content = fs.readFileSync(VSCODE_INDEX_PATH, 'utf-8');
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.sessionId && entry.cwd) {
          index.set(entry.sessionId, entry.cwd);
        }
      } catch {}
    }
  } catch {}
  return index;
};

export interface StatusEntry {
  status: SessionStatus;
  timestamp: number; // unix seconds from status file
  /** CodeV read it out of the transcript, no hook told it: the time is that of the look, not of a turn's end. */
  scanned?: true;
}

/** A status file's content. The hook names the session's folder; what a scan wrote (`writeStatusFile`) has none. */
const entryOf = (content: any): StatusEntry => ({
  status: content.status as SessionStatus,
  timestamp: content.timestamp || 0,
  ...(content.cwd === '' && { scanned: true as const }),
});

/**
 * Read all status files from codev-status directory
 */
/** One session's entry, or null: no hook, no file, or not readable. */
export const readStatus = (sessionId: string): StatusEntry | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  try {
    return entryOf(
      JSON.parse(
        fs.readFileSync(path.join(STATUS_DIR, `${sessionId}.json`), 'utf-8'),
      ),
    );
  } catch {
    return null;
  }
};

export const readAllStatuses = (): Map<string, StatusEntry> => {
  const statuses = new Map<string, StatusEntry>();
  try {
    if (!fs.existsSync(STATUS_DIR)) return statuses;
    for (const file of fs.readdirSync(STATUS_DIR)) {
      if (!file.endsWith('.json')) continue;
      const sessionId = file.replace('.json', '');
      try {
        const content = JSON.parse(fs.readFileSync(path.join(STATUS_DIR, file), 'utf-8'));
        statuses.set(sessionId, entryOf(content));
      } catch {}
    }
  } catch {}
  return statuses;
};

/**
 * Watch the status directory for changes.
 * Returns a cleanup function to stop watching.
 */
export const watchStatusDir = (
  onChange: (statuses: Map<string, StatusEntry>) => void,
): (() => void) => {
  fs.mkdirSync(STATUS_DIR, { recursive: true });

  // Debounce: fs.watch on macOS fires 3-6 times per file change
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const watcher = fs.watch(STATUS_DIR, { persistent: false }, () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      onChange(readAllStatuses());
    }, 50);
  });

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    watcher.close();
  };
};

/**
 * Scan active sessions' JSONL files to determine initial status
 * (for sessions started before CodeV or before hooks were installed).
 * Reads last ~15 lines of each session's JSONL to check:
 * - Pending AskUserQuestion tool use → needs-attention
 * - Last assistant message with stop_reason "end_turn" → idle
 * - Otherwise → working
 */
export const scanInitialStatuses = async (
  activeSessions: { sessionId: string; project: string; accountDir?: string }[],
): Promise<Map<string, SessionStatus>> => {
  const tailFile = (filePath: string): Promise<string> =>
    // The last ~5-10 lines are usually system entries; assistant entry is typically within 15.
    lastLines(filePath, 15, 5 * 1024 * 1024).catch((err) => {
      console.error(`[session-status] tailFile error for ${path.basename(filePath)}:`, err.message || err);
      return '';
    });

  const statuses = new Map<string, SessionStatus>();

  const startTime = Date.now();

  await Promise.all(activeSessions.map(async (session) => {
    // Already have a status file? Skip.
    const statusFile = path.join(STATUS_DIR, `${session.sessionId}.json`);
    if (fs.existsSync(statusFile)) return;

    // Find JSONL file
    const encodedProject = session.project.replace(/[^a-zA-Z0-9-]/g, '-');
    const jsonlPath = path.join(
      getProjectsDir(session.accountDir),
      encodedProject,
      `${session.sessionId}.jsonl`,
    );
    if (!fs.existsSync(jsonlPath)) return;

    // Read last 15 lines
    const tail = await tailFile(jsonlPath);
    if (!tail.trim()) return;

    const lines = tail.trim().split('\n');

    // Walk backwards to find last assistant message
    let status: SessionStatus = 'working';
    let understood = false;
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const entry = JSON.parse(lines[i]);
        understood = true;

        // Check for pending AskUserQuestion
        if (entry.type === 'assistant' && entry.message?.content) {
          const toolUses = entry.message.content
            .filter((c: any) => c.type === 'tool_use' && c.name === 'AskUserQuestion')
            .map((c: any) => c.id);

          if (toolUses.length > 0) {
            // Check if any AskUserQuestion lacks a ToolResult
            const toolResults = new Set<string>();
            for (let j = i + 1; j < lines.length; j++) {
              try {
                const r = JSON.parse(lines[j]);
                if (r.type === 'tool_result' || (r.type === 'user' && r.message?.content)) {
                  const contents = Array.isArray(r.message?.content) ? r.message.content : [];
                  for (const c of contents) {
                    if (c.type === 'tool_result') toolResults.add(c.tool_use_id);
                  }
                }
              } catch {}
            }
            const pending = toolUses.some((id: string) => !toolResults.has(id));
            if (pending) {
              status = 'needs-attention';
              break;
            }
          }

          // Last assistant message with no pending tools → idle
          // (stop_reason may be null/undefined in some JSONL entries)
          status = 'idle';
          break;
        }
      } catch {}
    }

    // Only the end of one huge record: that says nothing about the session.
    if (understood) statuses.set(session.sessionId, status);
  }));

  const elapsed = Date.now() - startTime;
  if (elapsed > 10) {
    console.log(`[session-status] Initial scan: ${activeSessions.length} sessions in ${elapsed}ms`);
  }

  return statuses;
};

/**
 * Clean up stale status files for sessions that are no longer active.
 * Call on startup to prevent accumulation from crashed sessions or missing SessionEnd hooks.
 * Also removes a hook's temp file (`.<session>.<pid>.tmp`) older than a
 * minute: one is left when the hook is killed between writing it and the mv.
 */
export const cleanupStaleStatuses = (
  activeSessionIds: Set<string>,
  statusDir: string = STATUS_DIR,
  /** When the look that found them began: a status written since can be a session's that look does not know. */
  lookedAt = Infinity,
): void => {
  try {
    // A symlinked directory holds someone else's files (as on uninstall):
    // a `*.json` in it that is no active session is not ours to delete.
    if (!fs.lstatSync(statusDir, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const file of fs.readdirSync(statusDir)) {
      if (file.startsWith('.') && file.endsWith('.tmp')) {
        const tmp = path.join(statusDir, file);
        try {
          // A younger one may be a hook's write in progress.
          if (Date.now() - fs.statSync(tmp).mtimeMs > 60_000) fs.unlinkSync(tmp);
        } catch {}
        continue;
      }
      if (!file.endsWith('.json')) continue;
      const sessionId = file.replace('.json', '');
      if (!activeSessionIds.has(sessionId)) {
        const stale = path.join(statusDir, file);
        if ((fs.statSync(stale, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) >= lookedAt) continue;
        console.log(`[session-status] cleanup: removing stale status file ${file}`);
        try { fs.unlinkSync(stale); } catch (err) {
          console.error(`[session-status] cleanup: failed to delete ${file}:`, err);
        }
      }
    }
  } catch (err) {
    console.error('[session-status] cleanup error:', err);
  }
};

/** A session id that is safe as a file name: the same rule as the hook script's. */
const SESSION_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Write a status file for a session that has none (used to persist
 * JSONL-scanned statuses). The scan takes a while, and a hook may have
 * written meanwhile: that status is live, the scanned one a guess, so a file
 * that is there is kept. The complete temp file is linked into place: link,
 * unlike rename, fails when the name is taken, in one step, and a reader
 * never sees half a file.
 */
export const writeStatusFile = (sessionId: string, status: string): void => {
  if (!SESSION_ID.test(sessionId)) return;
  try {
    fs.mkdirSync(STATUS_DIR, { recursive: true });
    const tmpFile = path.join(STATUS_DIR, `.codev-${sessionId}.tmp`);
    const targetFile = path.join(STATUS_DIR, `${sessionId}.json`);
    // One left by a crash between link and unlink is the status file itself.
    fs.rmSync(tmpFile, { force: true });
    try {
      fs.writeFileSync(tmpFile, JSON.stringify({ status, timestamp: Math.floor(Date.now() / 1000), cwd: '' }));
      fs.linkSync(tmpFile, targetFile);
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  } catch (err: any) {
    if (err?.code === 'EEXIST') return; // a hook wrote first: its status stays
    console.error(`[session-status] writeStatusFile failed for ${sessionId}:`, err);
  }
};

/**
 * The statuses to show for scanned sessions: each session's status file when
 * a hook wrote one while the scan ran, else what the scan found. `persist`
 * writes the scanned ones first (a test instance does not write).
 */
export const settleScannedStatuses = (
  scanned: Map<string, SessionStatus>,
  persist: boolean,
): Map<string, StatusEntry> => {
  if (persist) scanned.forEach((status, id) => writeStatusFile(id, status as string));
  const onDisk = readAllStatuses();
  const timestamp = Math.floor(Date.now() / 1000);
  return new Map(
    Array.from(scanned, ([id, status]) => [
      id,
      onDisk.get(id) ?? { status, timestamp, scanned: true as const },
    ]),
  );
};

export { STATUS_DIR, HOOK_SCRIPT_PATH, BATCH_SCRIPT_PATH };
