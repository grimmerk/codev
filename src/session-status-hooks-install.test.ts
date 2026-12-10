/**
 * Installing, migrating and removing the status hook across versions, on
 * temp files: two accounts' settings.json, the scripts, and Claude Code
 * itself simulated by running every command settings.json registers for an
 * event. Nothing here touches the real ~/.claude.
 *
 * The case that matters: CodeV 1.0.102 rewrites ~/.claude/codev-status-hook.sh
 * with its own script at every start, and that script writes `unknown` for
 * an event it does not know. PostToolBatch (added after 1.0.102) is therefore
 * registered to a second file an older CodeV never writes or deletes.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  batchScriptPathFor,
  checkHookHealth,
  HOOK_SCRIPT,
  installHookIntoSettings,
  installHooksAt,
  removeHooksAt,
  writeFileAtomic,
} from './session-status-hooks';

/** The script CodeV 1.0.102 (the last release before PostToolBatch) installs. */
const OLD_SCRIPT = fs.readFileSync(
  path.join(__dirname, 'test-fixtures', 'codev-status-hook-1.0.102.sh'),
  'utf-8',
);
const OLD_EVENTS = ['Stop', 'UserPromptSubmit', 'PermissionRequest', 'SubagentStart', 'SessionEnd'];
const EVENTS = checkHookHealth({ scriptPath: '/nonexistent', accounts: [] }).events;
/** Events registered to the batch script, which no older CodeV rewrites. */
const BATCH = ['PostToolBatch', 'Interrupt'];

let home: string;
let scriptPath: string;
let batchPath: string;
let mainSettings: string;
let workSettings: string;

const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf-8'));
const writeJson = (p: string, v: unknown) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2));
};
const entry = (command: string) => ({
  matcher: '',
  hooks: [{ type: 'command', command, timeout: 5 }],
});
/** Every command registered for `event`, in order. */
const commands = (settingsPath: string, event: string): string[] =>
  (readJson(settingsPath).hooks?.[event] ?? []).flatMap((e: any) =>
    (e.hooks ?? []).map((h: any) => h.command),
  );

/** What Claude Code does: run each command registered for the event. */
const fire = (settingsPath: string, event: string, input: object) => {
  for (const command of commands(settingsPath, event)) {
    if (!fs.existsSync(command)) throw new Error(`${event} points at a missing ${command}`);
    const r = spawnSync('/bin/bash', [command], {
      input: JSON.stringify({ ...input, hook_event_name: event }),
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
      encoding: 'utf-8',
    });
    expect(r.status).toBe(0);
  }
};
const statusFile = (sid: string) => path.join(home, '.claude', 'codev-status', `${sid}.json`);
const status = (sid: string) =>
  fs.existsSync(statusFile(sid)) ? readJson(statusFile(sid)).status : null;

/** CodeV 1.0.102 at start: rewrites the main script; registers its five events. */
const oldAppStarts = () => {
  fs.writeFileSync(scriptPath, OLD_SCRIPT, { mode: 0o755 });
  for (const p of [mainSettings, workSettings]) {
    const s = readJson(p);
    s.hooks ??= {};
    for (const ev of OLD_EVENTS) {
      s.hooks[ev] ??= [];
      if (!s.hooks[ev].some((e: any) => e.hooks?.some((h: any) => h.command === scriptPath))) {
        s.hooks[ev].push(entry(scriptPath));
      }
    }
    writeJson(p, s);
  }
};

/** CodeV 1.0.102 turning Session Status off: deletes its script, unregisters its five events. */
const oldAppRemoves = () => {
  fs.unlinkSync(scriptPath);
  fs.rmSync(path.join(home, '.claude', 'codev-status'), { recursive: true, force: true });
  for (const p of [mainSettings, workSettings]) {
    const s = readJson(p);
    for (const ev of OLD_EVENTS) {
      if (!s.hooks?.[ev]) continue;
      s.hooks[ev] = s.hooks[ev].filter(
        (e: any) => !e.hooks?.some((h: any) => h.command === scriptPath),
      );
      if (s.hooks[ev].length === 0) delete s.hooks[ev];
    }
    writeJson(p, s);
  }
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-hook-install-'));
  scriptPath = path.join(home, '.claude', 'codev-status-hook.sh');
  batchPath = batchScriptPathFor(scriptPath);
  mainSettings = path.join(home, '.claude', 'settings.json');
  workSettings = path.join(home, '.claude-work', 'settings.json');
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('installHooksAt', () => {
  it('registers PostToolBatch and Interrupt to the batch script and the rest to the main one', () => {
    installHooksAt(scriptPath, [mainSettings, workSettings]);
    expect(fs.readFileSync(batchPath, 'utf-8')).toBe(HOOK_SCRIPT);
    for (const p of [mainSettings, workSettings]) {
      for (const ev of EVENTS) {
        expect(commands(p, ev)).toEqual([BATCH.includes(ev) ? batchPath : scriptPath]);
      }
    }
    expect(
      checkHookHealth({
        scriptPath,
        accounts: [
          { label: 'main', settingsPath: mainSettings },
          { label: 'work', settingsPath: workSettings },
        ],
      }).healthy,
    ).toBe(true);
  });

  it('moves a PostToolBatch registered to the main script, in both accounts, once', () => {
    // What the nightly build before the split registered.
    for (const p of [mainSettings, workSettings]) {
      writeJson(p, {
        model: 'opus',
        hooks: {
          ...Object.fromEntries(EVENTS.map((ev) => [ev, [entry(scriptPath)]])),
          // Another tool's hook, in the same entry as ours, stays.
          PostToolBatch: [
            { matcher: '', hooks: [{ type: 'command', command: '/other/tool.sh' }, { type: 'command', command: scriptPath, timeout: 5 }] },
          ],
        },
      });
    }
    const health = () =>
      checkHookHealth({ scriptPath, accounts: [{ label: 'main', settingsPath: mainSettings }] });
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(scriptPath, HOOK_SCRIPT, { mode: 0o755 });
    fs.writeFileSync(batchPath, HOOK_SCRIPT, { mode: 0o755 });
    expect(health().accounts[0]).toMatchObject({ state: 'partial', missingEvents: BATCH });

    installHooksAt(scriptPath, [mainSettings, workSettings]);
    for (const p of [mainSettings, workSettings]) {
      expect(commands(p, 'PostToolBatch')).toEqual(['/other/tool.sh', batchPath]);
      expect(commands(p, 'Interrupt')).toEqual([batchPath]);
      expect(commands(p, 'Stop')).toEqual([scriptPath]);
      expect(readJson(p).model).toBe('opus');
    }
    expect(health().healthy).toBe(true);

    // Idempotent: a second start writes nothing.
    const bytes = fs.readFileSync(mainSettings, 'utf-8');
    const ino = fs.statSync(mainSettings).ino;
    installHooksAt(scriptPath, [mainSettings, workSettings]);
    expect(fs.readFileSync(mainSettings, 'utf-8')).toBe(bytes);
    expect(fs.statSync(mainSettings).ino).toBe(ino);
  });

  it('rewrites a script only when its text differs', () => {
    installHooksAt(scriptPath, [mainSettings]);
    const ino = fs.statSync(scriptPath).ino;
    installHooksAt(scriptPath, [mainSettings]);
    expect(fs.statSync(scriptPath).ino).toBe(ino); // not replaced
    fs.writeFileSync(scriptPath, OLD_SCRIPT);
    fs.chmodSync(batchPath, 0o644);
    installHooksAt(scriptPath, [mainSettings]);
    expect(fs.readFileSync(scriptPath, 'utf-8')).toBe(HOOK_SCRIPT);
    expect(fs.statSync(batchPath).mode & 0o111).not.toBe(0);
    expect(fs.readdirSync(path.dirname(scriptPath)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});

describe('side by side with CodeV 1.0.102', () => {
  it('after the old app rewrites the main script, a tool batch still clears a request and never writes unknown', () => {
    // The nightly before the split had registered PostToolBatch to the main script.
    writeJson(mainSettings, { hooks: Object.fromEntries(EVENTS.map((ev) => [ev, [entry(scriptPath)]])) });
    writeJson(workSettings, {});
    installHooksAt(scriptPath, [mainSettings, workSettings]);
    oldAppStarts();
    expect(fs.readFileSync(scriptPath, 'utf-8')).toBe(OLD_SCRIPT);

    for (const p of [mainSettings, workSettings]) {
      const sid = `s-${path.basename(path.dirname(p))}`;
      const base = { session_id: sid, cwd: '/p' };
      fire(p, 'PermissionRequest', base); // the old script writes it
      expect(status(sid)).toBe('needs-attention');
      fire(p, 'PostToolBatch', { ...base, tool_calls: [] });
      expect(status(sid)).toBe('working');
      fire(p, 'Stop', base);
      fire(p, 'PostToolBatch', { ...base, tool_calls: [] });
      expect(status(sid)).toBe('idle');
    }
  });

  // The old script would write `unknown` for Interrupt; registered to the
  // batch script, a denied request still turns the session idle.
  it('after the old app rewrites the main script, a denied request still turns idle', () => {
    installHooksAt(scriptPath, [mainSettings, workSettings]);
    oldAppStarts();
    expect(fs.readFileSync(scriptPath, 'utf-8')).toBe(OLD_SCRIPT);
    for (const p of [mainSettings, workSettings]) {
      const sid = `i-${path.basename(path.dirname(p))}`;
      const base = { session_id: sid, transcript_path: '/t.jsonl', cwd: '/p' };
      fire(p, 'PermissionRequest', { ...base, hook_event_name: 'PermissionRequest' });
      expect(status(sid)).toBe('needs-attention');
      fire(p, 'Interrupt', {
        ...base,
        hook_event_name: 'Interrupt',
        source: 'user',
        reason: 'permission_denied',
        via: 'terminal',
      });
      expect(status(sid)).toBe('idle');
    }
  });

  it('after the old app turns Session Status off, nothing points at a missing file', () => {
    installHooksAt(scriptPath, [mainSettings, workSettings]);
    oldAppStarts();
    oldAppRemoves();
    for (const p of [mainSettings, workSettings]) {
      // fire() throws for a registration whose file is gone.
      fire(p, 'PostToolBatch', { session_id: 'r1', cwd: '/p', tool_calls: [] });
      fire(p, 'Interrupt', { session_id: 'r1', cwd: '/p', reason: 'stop' });
    }
    // With no status file, the batch script wrote nothing.
    expect(fs.existsSync(path.join(home, '.claude', 'codev-status'))).toBe(false);
  });
});

describe('removeHooksAt', () => {
  it('removes both scripts under every event key, and keeps other tools', () => {
    writeJson(mainSettings, {
      hooks: {
        Stop: [entry('/other/tool.sh')],
        // A key this build does not register (a newer build might).
        SomeFutureEvent: [entry(scriptPath), entry(batchPath)],
      },
    });
    installHooksAt(scriptPath, [mainSettings, workSettings]);
    removeHooksAt(scriptPath, [mainSettings, workSettings]);
    expect(readJson(mainSettings)).toEqual({ hooks: { Stop: [entry('/other/tool.sh')] } });
    expect(readJson(workSettings)).toEqual({});
    expect(fs.existsSync(scriptPath)).toBe(false);
    expect(fs.existsSync(batchPath)).toBe(false);
  });
});

describe('writing settings.json', () => {
  it('keeps a symlinked settings.json a symlink, and its mode', () => {
    const real = path.join(home, 'dotfiles', 'claude-settings.json');
    writeJson(real, { model: 'opus' });
    fs.chmodSync(real, 0o600);
    fs.mkdirSync(path.dirname(mainSettings), { recursive: true });
    fs.symlinkSync(real, mainSettings);

    installHookIntoSettings(mainSettings, scriptPath);
    expect(fs.lstatSync(mainSettings).isSymbolicLink()).toBe(true);
    expect(readJson(real).model).toBe('opus');
    expect(commands(real, 'Stop')).toEqual([scriptPath]);
    expect(fs.statSync(real).mode & 0o777).toBe(0o600);

    removeHooksAt(scriptPath, [mainSettings]);
    expect(fs.lstatSync(mainSettings).isSymbolicLink()).toBe(true);
    expect(readJson(real)).toEqual({ model: 'opus' });
    expect(fs.readdirSync(path.dirname(real)).sort()).toEqual(['claude-settings.json']);
  });

  it('replaces the file in one rename, leaving no temp file behind', () => {
    const p = path.join(home, 'f.json');
    fs.writeFileSync(p, 'old');
    const ino = fs.statSync(p).ino;
    writeFileAtomic(p, 'new');
    expect(fs.readFileSync(p, 'utf-8')).toBe('new');
    expect(fs.statSync(p).ino).not.toBe(ino); // a new file, renamed into place
    expect(fs.readdirSync(home)).toEqual(['f.json']);
  });
});
