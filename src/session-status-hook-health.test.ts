/**
 * #93: the hook health check and the Reinstall button's flow, on temp files.
 * Nothing here touches the real ~/.claude: every path is injected, and the
 * real installer (`installHooks`, which writes ~/.claude) is never called —
 * the flow gets a spy, and the per-file installer gets a temp script path.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  batchScriptPathFor,
  checkHookHealth,
  HOOK_SCRIPT,
  installHookIntoSettings,
  reinstallHooks,
} from './session-status-hooks';

let dir: string;
let scriptPath: string;
let mainSettings: string;
let workSettings: string;

// Every event this build registers, from the module itself: a new event (one
// was added after 1.0.102) must not need this test edited to stay true.
const EVENTS = checkHookHealth({ scriptPath: '/nonexistent', accounts: [] }).events;

const check = () =>
  checkHookHealth({
    scriptPath,
    accounts: [
      { label: 'main', settingsPath: mainSettings },
      { label: 'work', settingsPath: workSettings },
    ],
  });

const writeSettings = (p: string, value: unknown) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-hook-health-'));
  scriptPath = path.join(dir, 'claude', 'codev-status-hook.sh');
  mainSettings = path.join(dir, 'claude', 'settings.json');
  workSettings = path.join(dir, 'claude-work', 'settings.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// The main script gets `text`; the batch script beside it is always current.
const installScript = (text = HOOK_SCRIPT, mode = 0o755) => {
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, text, { mode });
  fs.writeFileSync(batchScriptPathFor(scriptPath), HOOK_SCRIPT, { mode: 0o755 });
};

describe('checkHookHealth', () => {
  it('what the installer writes, the check calls ok — and the rest of the file is kept', () => {
    installScript();
    writeSettings(mainSettings, {
      model: 'opus',
      hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: '/other/tool.sh' }] }] },
    });
    installHookIntoSettings(mainSettings, scriptPath);
    installHookIntoSettings(workSettings, scriptPath); // no file yet: created

    const h = check();
    expect(h.script.state).toBe('ok');
    expect(h.accounts.map((a) => [a.label, a.state])).toEqual([
      ['main', 'ok'],
      ['work', 'ok'],
    ]);
    expect(h.healthy).toBe(true);
    const kept = JSON.parse(fs.readFileSync(mainSettings, 'utf-8'));
    expect(kept.model).toBe('opus');
    expect(kept.hooks.Stop[0].hooks[0].command).toBe('/other/tool.sh');
  });

  it('names what is wrong with the script: missing, another text, no execute bit', () => {
    expect(check().script.state).toBe('missing');
    installScript('#!/bin/bash\n# an older CodeV\n');
    expect(check().script.state).toBe('outdated');
    installScript(HOOK_SCRIPT, 0o644);
    fs.chmodSync(scriptPath, 0o644);
    expect(check().script.state).toBe('not-executable');
    expect(check().healthy).toBe(false);
  });

  it('per account: missing (no file, or removed by another tool), partial, unreadable', () => {
    installScript();
    // main: an older CodeV registered only two of the events.
    writeSettings(mainSettings, {
      hooks: Object.fromEntries(
        ['Stop', 'UserPromptSubmit'].map((e) => [
          e,
          [{ matcher: '', hooks: [{ type: 'command', command: scriptPath }] }],
        ]),
      ),
    });
    // work: no file at all.
    let h = check();
    expect(h.accounts[0]).toMatchObject({
      state: 'partial',
      missingEvents: EVENTS.filter((e) => e !== 'Stop' && e !== 'UserPromptSubmit'),
    });
    expect(h.accounts[1]).toMatchObject({ state: 'missing', missingEvents: EVENTS });

    // Another tool rewrote work's settings without our hook; main is not JSON.
    writeSettings(workSettings, { hooks: { Stop: [] } });
    writeSettings(mainSettings, '{ "hooks": ');
    h = check();
    expect(h.accounts.map((a) => a.state)).toEqual(['unreadable', 'missing']);
    expect(h.healthy).toBe(false);
  });

  it('a hook pointing at another script does not count as ours', () => {
    installScript();
    writeSettings(mainSettings, {
      hooks: Object.fromEntries(
        EVENTS.map((e) => [e, [{ matcher: '', hooks: [{ type: 'command', command: '/elsewhere/codev-status-hook.sh' }] }]]),
      ),
    });
    expect(check().accounts[0].state).toBe('missing');
  });
});

describe('reinstallHooks — the Reinstall button', () => {
  it('a test instance refuses before writing anything', async () => {
    const install = vi.fn();
    const r = await reinstallHooks({ testInstance: true, enabled: async () => true, install, check });
    expect(r).toMatchObject({ ok: false, reason: 'test-instance' });
    expect(install).not.toHaveBeenCalled();
    expect(fs.existsSync(scriptPath)).toBe(false);
  });

  it('refuses while Session Status is off, rather than turning it back on', async () => {
    const install = vi.fn();
    const r = await reinstallHooks({ testInstance: false, enabled: async () => false, install, check });
    expect(r).toMatchObject({ ok: false, reason: 'disabled' });
    expect(install).not.toHaveBeenCalled();
  });

  it('runs the installer once and answers with a fresh check', async () => {
    const install = vi.fn(() => {
      installScript();
      installHookIntoSettings(mainSettings, scriptPath);
      installHookIntoSettings(workSettings, scriptPath);
    });
    expect(check().healthy).toBe(false);
    const r = await reinstallHooks({ testInstance: false, enabled: async () => true, install, check });
    expect(install).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: true });
    expect(r.health.healthy).toBe(true);
  });

  it('a failed write is reported with the health as it is', async () => {
    const r = await reinstallHooks({
      testInstance: false,
      enabled: async () => true,
      install: () => {
        throw new Error('EACCES: permission denied');
      },
      check,
    });
    expect(r).toMatchObject({ ok: false, reason: 'failed', error: 'EACCES: permission denied' });
    expect(r.health.healthy).toBe(false);
  });
});
