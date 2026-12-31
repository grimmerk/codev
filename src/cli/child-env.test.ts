import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { childEnv } from './child-env';
import { runCommand } from './run-command';
import { codexChildEnv } from './session-send';
import { readBackgroundAgents } from './waiting';

const versions = process.versions;
const runBy = (electron?: string) =>
  Object.defineProperty(process, 'versions', {
    value: { ...versions, electron },
    configurable: true,
  });

describe('what a program we start gets', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-child-env-'));
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1');
  });
  afterEach(() => {
    Object.defineProperty(process, 'versions', {
      value: versions,
      configurable: true,
    });
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const seen = async (opts = {}) =>
    (
      await runCommand(
        process.execPath,
        ['-p', 'process.env.ELECTRON_RUN_AS_NODE'],
        opts,
      )
    ).stdout.trim();

  it('not the variable that only made our own binary run this file', async () => {
    runBy('41.1.0');
    expect(childEnv({ A: '1', ELECTRON_RUN_AS_NODE: '1' })).toEqual({ A: '1' });
    expect(codexChildEnv({ ELECTRON_RUN_AS_NODE: '1' }, '/h')).toEqual({
      CODEX_HOME: '/h',
    });
    expect([await seen(), await seen({ env: { ...process.env } })]).toEqual([
      'undefined',
      'undefined',
    ]);
    // `claude agents` can start Claude Code's background service, which hands its environment to sessions.
    fs.writeFileSync(
      path.join(dir, 'claude'),
      `#!/bin/bash\necho "[$ELECTRON_RUN_AS_NODE]" > '${dir}/seen'\necho '[]'\n`,
      { mode: 0o755 },
    );
    fs.mkdirSync(path.join(dir, 'jobs/1f0e2c9a'), { recursive: true });
    vi.stubEnv('PATH', `${dir}:/usr/bin:/bin`);
    vi.stubEnv('HOME', dir);
    await readBackgroundAgents([
      {
        label: 'main',
        dir,
        configDirEnv: null,
        isAnchor: true,
        shareMemoryWithAnchor: false,
      },
    ]);
    expect(fs.readFileSync(path.join(dir, 'seen'), 'utf-8')).toBe('[]\n');
  });

  it('under plain Node it is the caller’s own, and stays', async () => {
    runBy(undefined);
    expect(await seen()).toBe('1');
  });
});
