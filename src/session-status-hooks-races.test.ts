/**
 * The status hook beside other programs' files: settings.json saved by Claude
 * Code or the user while CodeV edits it, a status directory that is a link to
 * someone else's, a hook that writes while the startup scan runs. `fs` is the real one; a test only
 * puts a step of its own right before CodeV's temp file gets its mode, which
 * is after the edit was computed and before the file is replaced, or right
 * after CodeV read a settings.json.
 *
 * HOME is a temp path before any module computes a path from it, so the real
 * ~/.claude is out of reach even for code that takes no path.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
  const realHome = process.env.HOME;
  const tmp = (process.env.TMPDIR || '/tmp').replace(/\/+$/, '');
  const home = `${tmp}/codev-hook-races-${process.pid}-${Date.now()}`;
  process.env.HOME = home;
  return { realHome, home, beforeReplace: null as null | ((tmp: string) => void), afterRead: null as null | ((p: string) => void) };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const chmodSync: typeof actual.chmodSync = (p, mode) => {
    if (String(p).endsWith('.tmp')) hoisted.beforeReplace?.(String(p));
    actual.chmodSync(p, mode);
  };
  const readFileSync = ((p: any, ...rest: any[]) => {
    const out = (actual.readFileSync as any)(p, ...rest);
    hoisted.afterRead?.(String(p));
    return out;
  }) as typeof actual.readFileSync;
  const mocked = { ...actual, chmodSync, readFileSync };
  return { ...mocked, default: mocked };
});

import {
  batchScriptPathFor,
  installHookIntoSettings,
  installHooks,
  installHooksAt,
  removeHookFromSettings,
  removeHooks,
  removeHooksAt,
  scanInitialStatuses,
  settleScannedStatuses,
  STATUS_DIR,
  writeStatusFile,
} from './session-status-hooks';

const { home } = hoisted;
const scriptPath = path.join(home, '.claude', 'codev-status-hook.sh');
const settingsPath = path.join(home, '.claude', 'settings.json');
const workSettings = path.join(home, '.claude-work', 'settings.json');

const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf-8'));
const writeJson = (p: string, v: unknown) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2));
};
const commands = (p: string, event: string): string[] =>
  (readJson(p).hooks?.[event] ?? []).flatMap((e: any) => e.hooks.map((h: any) => h.command));
const tempFiles = (p: string) =>
  fs.readdirSync(path.dirname(p)).filter((n) => n.endsWith('.tmp'));

/** `save(n)` runs while CodeV's nth edit of `p` waits to replace it. */
const whileEditing = (p: string, save: (n: number) => void) => {
  let n = 0;
  hoisted.beforeReplace = (tmp) => {
    // By its end: CodeV resolves symlinks, and macOS's temp dir is one.
    if (tmp.includes(`${path.relative(home, p)}.codev-`)) save(++n);
  };
  return () => n;
};

beforeEach(() => {
  expect(STATUS_DIR.startsWith(home)).toBe(true);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
});

afterEach(() => {
  hoisted.beforeReplace = null;
  hoisted.afterRead = null;
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('settings.json saved by someone else during the edit', () => {
  it('install keeps the change and registers on top of it', () => {
    writeJson(settingsPath, { model: 'opus' });
    const theirs = {
      model: 'opus',
      permissions: { allow: ['Bash(ls)'] },
      hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: '/other/tool.sh' }] }] },
    };
    const edits = whileEditing(settingsPath, (n) => {
      if (n === 1) writeJson(settingsPath, theirs);
    });
    installHookIntoSettings(settingsPath, scriptPath);
    expect(edits()).toBe(2);
    expect(readJson(settingsPath).permissions).toEqual(theirs.permissions);
    expect(commands(settingsPath, 'Stop')).toEqual(['/other/tool.sh', scriptPath]);
    expect(commands(settingsPath, 'PostToolBatch')).toEqual([batchScriptPathFor(scriptPath)]);
    // The backup is what was replaced, the other program's change included.
    expect(readJson(`${settingsPath}.codev-bak`)).toEqual(theirs);
    expect(tempFiles(settingsPath)).toEqual([]);
  });

  it('install keeps a file that was created during the edit', () => {
    whileEditing(settingsPath, (n) => {
      if (n === 1) writeJson(settingsPath, { model: 'opus' });
    });
    installHookIntoSettings(settingsPath, scriptPath);
    expect(readJson(settingsPath).model).toBe('opus');
    expect(commands(settingsPath, 'Stop')).toEqual([scriptPath]);
  });

  it('remove keeps the change and still unregisters', () => {
    installHookIntoSettings(settingsPath, scriptPath);
    whileEditing(settingsPath, (n) => {
      if (n === 1) writeJson(settingsPath, { ...readJson(settingsPath), model: 'opus' });
    });
    expect(removeHookFromSettings(settingsPath, scriptPath)).toBe(true);
    expect(readJson(settingsPath)).toEqual({ model: 'opus' });
    expect(tempFiles(settingsPath)).toEqual([]);
  });

  // Nothing to write, going by the bytes read: the file may be another by then.
  it('remove with nothing to remove still sees a registration saved meanwhile', () => {
    installHooksAt(scriptPath, [settingsPath]);
    const registered = fs.readFileSync(settingsPath, 'utf-8');
    writeJson(settingsPath, { model: 'opus' });
    hoisted.afterRead = (p) => {
      if (p !== settingsPath) return;
      hoisted.afterRead = null;
      fs.writeFileSync(settingsPath, registered);
    };
    removeHooksAt(scriptPath, [settingsPath]);
    expect(hoisted.afterRead).toBeNull();
    expect(readJson(settingsPath)).toEqual({});
    expect(fs.existsSync(scriptPath)).toBe(false);
  });

  it('install with nothing to add still sees a registration dropped meanwhile', () => {
    installHooksAt(scriptPath, [settingsPath]);
    hoisted.afterRead = (p) => {
      if (p !== settingsPath) return;
      hoisted.afterRead = null;
      writeJson(settingsPath, { model: 'opus' });
    };
    installHookIntoSettings(settingsPath, scriptPath);
    expect(readJson(settingsPath).model).toBe('opus');
    expect(commands(settingsPath, 'Stop')).toEqual([scriptPath]);
  });

  it('install gives up on a file that keeps changing, reports it, and does the next account', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const edits = whileEditing(settingsPath, (n) => writeJson(settingsPath, { n }));
    expect(() => installHooksAt(scriptPath, [settingsPath, workSettings])).toThrow(
      /kept changing/,
    );
    expect(edits()).toBeGreaterThan(1);
    expect(readJson(settingsPath)).toEqual({ n: edits() }); // the last save, untouched
    expect(tempFiles(settingsPath)).toEqual([]);
    expect(commands(workSettings, 'Stop')).toEqual([scriptPath]);
  });

  it('remove gives up the same way and keeps the scripts the file still names', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    installHooksAt(scriptPath, [settingsPath]);
    whileEditing(settingsPath, (n) =>
      writeJson(settingsPath, { ...readJson(settingsPath), n }),
    );
    removeHooksAt(scriptPath, [settingsPath]);
    expect(commands(settingsPath, 'Stop')).toEqual([scriptPath]);
    expect(fs.existsSync(scriptPath)).toBe(true);
    expect(fs.existsSync(batchScriptPathFor(scriptPath))).toBe(true);
  });

  // A program that writes in place: what CodeV reads next is half a file.
  it('reports a file it can no longer parse after a collision, and leaves it', () => {
    writeJson(settingsPath, {});
    whileEditing(settingsPath, () => fs.writeFileSync(settingsPath, '{"model": "op'));
    expect(() => installHookIntoSettings(settingsPath, scriptPath)).toThrow();
    expect(fs.readFileSync(settingsPath, 'utf-8')).toBe('{"model": "op');
  });
});

// Runs the real removeHooks, on the temp HOME.
describe('turning Session Status off', () => {
  // Every name in use, with the ones older versions left behind.
  const ours = [
    '0b1c2d3e-aaaa-bbbb-cccc-000000000001.json',
    '.0b1c2d3e-aaaa-bbbb-cccc-000000000001.4242.tmp',
    '.0b1c2d3e-aaaa-bbbb-cccc-000000000001.tmp',
    '.codev-0b1c2d3e-aaaa-bbbb-cccc-000000000001.tmp',
    '.vs-0b1c2d3e-aaaa-bbbb-cccc-000000000001',
    'vscode-sessions.jsonl',
  ];
  const fill = (dir: string, names: string[]) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const n of names) fs.writeFileSync(path.join(dir, n), 'x');
  };

  it('deletes the directory with every file CodeV writes there', () => {
    installHooks();
    fill(STATUS_DIR, ours);
    removeHooks();
    expect(fs.existsSync(STATUS_DIR)).toBe(false);
  });

  it('deletes nothing through a link to another directory, and keeps the link', () => {
    const other = path.join(home, 'dotfiles', 'status');
    const names = [...ours, 'notes.txt'].sort();
    fill(other, names);
    fs.symlinkSync(other, STATUS_DIR);
    installHooks();
    removeHooks();
    expect(fs.readdirSync(other).sort()).toEqual(names);
    expect(fs.lstatSync(STATUS_DIR).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(scriptPath)).toBe(false); // the hook itself is off
  });

  it('keeps a file it did not write, and deletes its own beside it', () => {
    fill(STATUS_DIR, [...ours, 'notes.txt', 'a.b.json', 'x.tmp']);
    fs.mkdirSync(path.join(STATUS_DIR, 'sub.json')); // ours by name, not a file
    removeHooks();
    expect(fs.readdirSync(STATUS_DIR).sort()).toEqual(['a.b.json', 'notes.txt', 'sub.json', 'x.tmp']);
  });
});

describe('the startup scan', () => {
  const statusFile = (id: string) => path.join(STATUS_DIR, `${id}.json`);
  /** A transcript whose last message is the assistant's: the scan says idle. */
  const idleSession = (id: string) => {
    const dir = path.join(home, '.claude', 'projects', '-p');
    fs.mkdirSync(dir, { recursive: true });
    const line = { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } };
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify(line)}\n`);
    return { sessionId: id, project: '/p', accountDir: path.join(home, '.claude') };
  };
  /** The real hook script, as Claude Code runs it. */
  const hook = (id: string, event: string, agent: string) => {
    const r = spawnSync('/bin/bash', [scriptPath], {
      input: JSON.stringify({ session_id: id, cwd: '/p', agent_id: agent, hook_event_name: event }),
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
    });
    expect(r.status).toBe(0);
  };

  it('writes the scanned status of a session with no file', async () => {
    const scanned = await scanInitialStatuses([idleSession('s1')]); // no status dir yet either
    const shown = settleScannedStatuses(scanned, true);
    expect(shown.get('s1')).toEqual({
      status: 'idle',
      timestamp: expect.any(Number),
      scanned: true,
    });
    expect(readJson(statusFile('s1'))).toMatchObject({ status: 'idle', cwd: '' });
    expect(fs.readdirSync(STATUS_DIR)).toEqual(['s1.json']);
  });

  it('keeps and shows what a hook wrote while the scan ran', async () => {
    installHooks();
    const scan = scanInitialStatuses([idleSession('s1'), idleSession('s2')]);
    hook('s1', 'PermissionRequest', 'agentA');
    const live = fs.readFileSync(statusFile('s1'), 'utf-8');
    const scanned = await scan;
    expect(scanned.get('s1')).toBe('idle'); // the scan did not see the hook
    const shown = settleScannedStatuses(scanned, true);
    expect(fs.readFileSync(statusFile('s1'), 'utf-8')).toBe(live);
    expect(shown.get('s1')).toEqual({
      status: 'needs-attention',
      timestamp: JSON.parse(live).timestamp,
    });
    expect(shown.get('s2')?.status).toBe('idle');
    expect(fs.readdirSync(STATUS_DIR).sort()).toEqual(['s1.json', 's2.json']);
  });

  it('a test instance writes nothing and shows the hook\'s status too', () => {
    installHooks();
    hook('s1', 'PermissionRequest', '');
    const shown = settleScannedStatuses(new Map([['s1', 'idle'], ['s2', 'working']]), false);
    expect(shown.get('s1')?.status).toBe('needs-attention');
    expect(shown.get('s2')).toMatchObject({ status: 'working', scanned: true });
    // The room asks: a hook's time is that of the turn, a scan's is not.
    expect(shown.get('s1')).not.toHaveProperty('scanned');
    expect(fs.readdirSync(STATUS_DIR)).toEqual(['s1.json']);
  });
});

describe('writeStatusFile', () => {
  // A crash after the link leaves the temp name on the status file itself.
  it('does not write through a temp name left linked to a live status file', () => {
    const file = path.join(STATUS_DIR, 's1.json');
    writeStatusFile('s1', 'working');
    fs.linkSync(file, path.join(STATUS_DIR, '.codev-s1.tmp'));
    writeStatusFile('s1', 'idle');
    expect(readJson(file).status).toBe('working');
    expect(fs.readdirSync(STATUS_DIR)).toEqual(['s1.json']);
  });

  it('writes nothing for a session id that is not a plain name', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fs.mkdirSync(path.join(STATUS_DIR, '.codev-..'), { recursive: true }); // the temp name's path
    writeJson(settingsPath, {});
    for (const id of ['../settings', '../new', 'a/b', 'a.b', '']) writeStatusFile(id, 'idle');
    expect(fs.readdirSync(STATUS_DIR)).toEqual(['.codev-..']);
    expect(fs.readdirSync(path.join(STATUS_DIR, '.codev-..'))).toEqual([]);
    expect(fs.readdirSync(path.dirname(STATUS_DIR)).sort()).toEqual(['codev-status', 'settings.json']);
    expect(readJson(settingsPath)).toEqual({});
  });
});
