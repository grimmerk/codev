/**
 * The PermissionRequest hook CodeV installs when "Answer permission prompts
 * from the pill" is on (Settings → Sessions, off by default), and the
 * settings.json registration for it. Main process only, no Electron.
 *
 * It is its own script and its own registration, apart from the status hook
 * (`session-status-hooks.ts`): turning the feature off removes exactly this
 * entry, and the status hook's install, health check and removal never see
 * it. Decision protocol: `permission-approval.ts`; design:
 * docs/pill-permission-approval-design.md.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { decisionOutput, HOOK_TIMEOUT_SEC, QUESTION_HOLD_MS } from './permission-approval';
import { QUESTION_TOOL } from './pill-question';
import {
  editSettings,
  getSettingsPaths,
  isPlainObject,
  withoutCommands,
  writeFileAtomic,
} from './session-status-hooks';

const CLAUDE_DIR = path.join(os.homedir(), '.claude');

export const PERMISSION_HOOK_PATH = path.join(CLAUDE_DIR, 'codev-permission-hook.sh');

/** The socket directory: 0700, under the user's own home. */
export const PERMISSION_SOCKET_DIR = path.join(CLAUDE_DIR, 'codev-permission');

/**
 * The socket a CodeV listens on: `codev.sock` for the installed app,
 * `codev-<instance>.sock` for a test instance — which the installed hook
 * never dials, so a test build cannot receive a real session's prompt.
 */
export const permissionSocketPath = (instance: string | null, dir = PERMISSION_SOCKET_DIR): string =>
  path.join(dir, instance ? `codev-${instance.replace(/[^A-Za-z0-9_-]/g, '_')}.sock` : 'codev.sock');

/** A shell word for `s`: single-quoted, with any `'` closed, escaped and reopened. */
const shellSingleQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** How long the hook itself waits for CodeV: a little over the longest hold. */
const HOOK_READ_SEC = Math.ceil(QUESTION_HOLD_MS / 1000) + 5;

/** How `answerOutput` (permission-approval.ts) starts. */
const ANSWER_LINE_START =
  '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":{"questions":[';

/**
 * The hook. zsh, because macOS ships it with a Unix-socket client
 * (`zsh/net/socket`): `nc -U` on macOS exits as soon as its input ends, so it
 * cannot wait for an answer, and node or python are not guaranteed.
 *
 * Every way out but a decision line from CodeV prints nothing, which Claude
 * Code reads as "no decision" and shows its own prompt: no socket (CodeV not
 * running, or the feature off), a socket nobody listens on (CodeV crashed),
 * CodeV closing the connection (timeout, answered in the terminal), or its
 * own read timing out. Claude Code's hook input is one JSON object; raw line
 * breaks in it can only be whitespace between tokens, so removing them makes
 * it one line without changing it.
 *
 * Only the exact decision lines CodeV writes are passed on, and for a
 * question a line that starts and ends as an answer does, when the hook's
 * own input names AskUserQuestion (such a line changes the tool's input; the
 * broker has checked the tool already, this is a second net). Anything else on the socket
 * — a partial line, another shape — is dropped.
 *
 * The socket path is written into the script, not read from the environment,
 * so a session cannot be pointed at another listener by an inherited variable.
 * Tests write a script for their own socket.
 */
export const permissionHookScript = (socketPath: string): string => `#!/bin/zsh -f
# CodeV permission hook — asks CodeV's notch pill to answer a permission
# prompt. Prints nothing (the terminal prompt decides) unless CodeV answers.
# Auto-managed by CodeV. Do not edit manually.
SOCK=${shellSingleQuote(socketPath)}
[[ -S $SOCK ]] || exit 0
zmodload zsh/net/socket 2>/dev/null || exit 0
INPUT=$(cat)
zsocket "$SOCK" 2>/dev/null || exit 0
fd=$REPLY
print -r -u $fd -- "\${INPUT//[$'\\r\\n']/}" 2>/dev/null || exit 0
IFS= read -r -t ${HOOK_READ_SEC} -u $fd line
exec {fd}>&-
case $line in
  '${decisionOutput('allow')}'|'${decisionOutput('deny')}'|'${decisionOutput('deny', true)}') print -r -- "$line" ;;
  '${ANSWER_LINE_START}'*'}}}}}') [[ $INPUT =~ '"tool_name": *"${QUESTION_TOOL}"' ]] && print -r -- "$line" ;;
esac
exit 0
`;

/** The installed app's hook: dials `codev.sock` and nothing else. */
export const PERMISSION_HOOK_SCRIPT = permissionHookScript(permissionSocketPath(null));

const isOurs = (command: unknown, scriptPath: string): boolean => command === scriptPath;

/** One pass of the install: the new settings text, or null to write nothing. */
const withPermissionHook = (scriptPath: string, bytes: Buffer | null): string | null => {
  let settings: any = {};
  if (bytes) settings = JSON.parse(bytes.toString('utf-8')); // unparsable: throws, file left alone
  if (!isPlainObject(settings)) throw new Error('settings.json root is not an object');
  if (settings.hooks == null) settings.hooks = {};
  if (!isPlainObject(settings.hooks)) throw new Error('"hooks" is not an object');
  const list = settings.hooks.PermissionRequest ?? [];
  if (!Array.isArray(list)) throw new Error('"hooks.PermissionRequest" is not a list');
  const want = { type: 'command', command: scriptPath, timeout: HOOK_TIMEOUT_SEC };
  const found = list.some((e: any) =>
    e?.hooks?.some?.(
      (h: any) => isOurs(h?.command, scriptPath) && h?.timeout === HOOK_TIMEOUT_SEC,
    ),
  );
  if (found) return null;
  // An older entry (another timeout): replace it.
  const { list: kept } = withoutCommands(list, (c) => isOurs(c, scriptPath));
  kept.push({ matcher: '', hooks: [want] });
  settings.hooks.PermissionRequest = kept;
  return JSON.stringify(settings, null, 2);
};

/** One pass of the removal: the new settings text, or null when clean. */
const withoutPermissionHook = (scriptPath: string, bytes: Buffer | null): string | null => {
  if (!bytes) return null;
  const settings: any = JSON.parse(bytes.toString('utf-8'));
  if (!isPlainObject(settings) || !isPlainObject(settings.hooks)) return null;
  let modified = false;
  for (const event of Object.keys(settings.hooks)) {
    const { list, removed } = withoutCommands(settings.hooks[event], (c) => isOurs(c, scriptPath));
    if (removed === 0) continue;
    modified = true;
    if (list.length === 0) delete settings.hooks[event];
    else settings.hooks[event] = list;
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  return modified ? JSON.stringify(settings, null, 2) : null;
};

/**
 * Write the script (when it differs) and register it in each settings.json.
 * One account that fails does not stop the others; the first error is
 * thrown after the loop.
 */
export const installPermissionHookAt = (scriptPath: string, settingsPaths: string[]): void => {
  let same = false;
  try {
    same = fs.readFileSync(scriptPath, 'utf-8') === PERMISSION_HOOK_SCRIPT;
  } catch {
    // missing
  }
  if (!same) writeFileAtomic(scriptPath, PERMISSION_HOOK_SCRIPT, 0o755);
  else fs.chmodSync(scriptPath, 0o755);
  let first: unknown;
  for (const p of settingsPaths) {
    try {
      editSettings(p, (bytes) => withPermissionHook(scriptPath, bytes));
    } catch (err) {
      console.error(`[permission-hook] could not register in ${p}:`, err);
      first ??= err;
    }
  }
  if (first !== undefined) throw first;
};

/**
 * Unregister the script from each settings.json, under every event. The
 * script stays on disk: with nothing listening it exits at once, and a
 * registration left in a file CodeV could not write must not point at a
 * missing file (Claude Code would report a hook error on every prompt).
 * Returns false when a file could not be cleaned.
 */
export const removePermissionHookAt = (scriptPath: string, settingsPaths: string[]): boolean => {
  let clean = true;
  for (const p of settingsPaths) {
    try {
      editSettings(p, (bytes) => withoutPermissionHook(scriptPath, bytes));
    } catch (err) {
      console.error(`[permission-hook] could not unregister from ${p}:`, err);
      clean = false;
    }
  }
  return clean;
};

/** Is the hook registered in this settings.json? */
export const isPermissionHookRegistered = (settingsPath: string, scriptPath: string): boolean => {
  try {
    const s = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    const list = s?.hooks?.PermissionRequest;
    return (
      Array.isArray(list) &&
      list.some((e: any) => e?.hooks?.some?.((h: any) => isOurs(h?.command, scriptPath)))
    );
  } catch {
    return false;
  }
};

export const installPermissionHook = (): void =>
  installPermissionHookAt(PERMISSION_HOOK_PATH, getSettingsPaths());

/** Unregister from every account; throws when a settings.json could not be cleaned. */
export const removePermissionHook = (): void => {
  if (!removePermissionHookAt(PERMISSION_HOOK_PATH, getSettingsPaths())) {
    throw new Error('a settings.json could not be cleaned; the hook may still be registered there');
  }
};
