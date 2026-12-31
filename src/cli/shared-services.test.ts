import { describe, expect, it } from 'vitest';

import {
  mayBeService,
  serviceByCommand,
  serviceByName,
  SHARED_SERVICES,
} from './shared-services';

// `ps -o comm=` and `ps -ww -o command=` of the real programs on macOS (codex 0.180, tmux, Rex); paths shortened.
const CODEX =
  '/Users/dev/.codex/packages/app-server-daemon/releases/0.180.0/bin/codex';
const NODE = '/Users/dev/.nvm/versions/node/v24.0.0/bin/node';

describe('shared services', () => {
  it('each says who else would stand still', () => {
    for (const s of SHARED_SERVICES)
      expect(s.why.length, s.name).toBeGreaterThan(20);
  });

  it('by name: tmux and Rex wherever they stand, Claude Code only without a parent', () => {
    const at = (ppid: number, comm: string) => serviceByName({ ppid, comm });
    for (const [comm, name] of [
      ['tmux', 'tmux'],
      ['/opt/homebrew/bin/tmux', 'tmux'],
      ['tmux: server', 'tmux'],
      ['SCREEN', 'screen'],
      [
        '/Users/dev/Library/Application Support/x/Versions/Current/Rex Server.app/Contents/MacOS/rex',
        'the Rex server',
      ],
    ]) {
      expect([at(1, comm), at(90, comm)], comm).toEqual([name, name]);
    }
    expect([at(1, 'claude'), at(90, 'claude')]).toEqual([
      'Claude Code’s background service',
      null,
    ]);
    for (const comm of [
      'node',
      'tmuxinator',
      'redis-server unixsocket:/tmp/r.sock',
      '/Applications/Rex.app/Contents/MacOS/Rex',
    ])
      expect(at(1, comm), comm).toBeNull();
  });

  it('by command line: Codex’s server on a socket and the plugin’s broker', () => {
    const is = (comm: string, args: string) =>
      mayBeService({ ppid: 1, comm }) &&
      serviceByCommand({ ppid: 1, comm }, `${comm} ${args}`) !== null;
    expect(
      is(
        CODEX,
        'app-server --listen unix:// --analytics-default-enabled --managed-daemon',
      ),
    ).toBe(true);
    expect(is(CODEX, '-c model=x app-server --listen=ws://127.0.0.1:1')).toBe(
      true,
    );
    expect(is(CODEX, 'app-server daemon pid-update-loop')).toBe(true);
    expect(is('/Users/dev/My Tools/codex', 'app-server --listen unix://')).toBe(
      true,
    );
    expect(
      is(
        NODE,
        '/plugins/codex/1.0.6/scripts/app-server-broker.mjs serve --endpoint unix:/tmp/b.sock --cwd /p',
      ),
    ).toBe(true);
    // One on stdio serves only the program that started it; the rest only speak of it.
    expect(is(CODEX, 'app-server --listen stdio:// -c mcp_servers={}')).toBe(
      false,
    );
    expect(is(CODEX, 'app-server')).toBe(false);
    expect(is(CODEX, 'exec repair the app-server --listen unix://')).toBe(
      false,
    );
    expect(is(NODE, '/p/node_modules/.bin/vitest app-server-broker.mjs')).toBe(
      false,
    );
    expect(is('/bin/zsh', '-c codex app-server --listen unix://')).toBe(false);
  });
});
