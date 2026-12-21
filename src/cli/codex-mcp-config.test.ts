import { describe, expect, it } from 'vitest';

import {
  applyCodexMcp,
  codevMcpSpec,
  codexMcpStatus,
  ConfigIo,
  installCodexMcp,
  McpServerSpec,
  parseHeader,
  removeCodexMcp,
  scanConfig,
  splitDottedKey,
  tomlString,
} from './codex-mcp-config';

const SPEC: McpServerSpec = {
  command: '/Applications/CodeV.app/Contents/MacOS/CodeV',
  args: ['/Applications/CodeV.app/Contents/Resources/cli/codev-session.js', 'mcp'],
  env: { ELECTRON_RUN_AS_NODE: '1', CODEV_CODEX_HOME: '/Users/me/.codex' },
  approvedTools: ['send'],
};

// A hand-curated file: comments, odd spacing, a quoted key, another server,
// a multi-line string that contains a line looking like our header.
const CURATED = `# my settings
model = "gpt-5"   # trailing comment

[projects."/Users/me/git"]
trust_level = "trusted"

[mcp_servers.other]
command = "other-mcp"
args = []
notes = """
[mcp_servers.codev]
not a header: inside a string
"""

[mcp_servers.other.tools.read]
approval_mode = "approve"
`;

const ok = (r: ReturnType<typeof installCodexMcp>): string => {
  if (r.ok === false) throw new Error(r.error);
  return r.text;
};

describe('TOML pieces', () => {
  it('splits dotted keys with quotes and reads headers', () => {
    expect(splitDottedKey('mcp_servers."codev".tools')).toEqual(['mcp_servers', 'codev', 'tools']);
    expect(splitDottedKey(`a . 'b.c' . "d\\"e"`)).toEqual(['a', 'b.c', 'd"e']);
    expect(splitDottedKey('a..b')).toBeNull();
    expect(parseHeader('[ mcp_servers.codev ]  # x')).toEqual({ path: ['mcp_servers', 'codev'], array: false });
    expect(parseHeader('[[mcp_servers.codev]]')).toEqual({ path: ['mcp_servers', 'codev'], array: true });
    expect(parseHeader('args = ["[x]"]')).toBeNull();
  });

  it('escapes strings Codex will read back', () => {
    expect(tomlString('/a "b"\\c')).toBe('"/a \\"b\\"\\\\c"');
    expect(tomlString('x\ny')).toBe('"x\\ny"');
  });
});

describe('installCodexMcp / removeCodexMcp', () => {
  it('appends our table and leaves every other byte alone', () => {
    const next = ok(installCodexMcp(CURATED, SPEC));
    expect(next.startsWith(CURATED)).toBe(true);
    expect(next.slice(CURATED.length)).toBe(
      [
        '',
        '[mcp_servers.codev]',
        '# Written by CodeV (codev account codex mcp install): lets a Codex thread',
        '# message Claude Code sessions and other Codex threads. Remove it with',
        '# codev account codex mcp remove. CodeV rewrites only this table.',
        'command = "/Applications/CodeV.app/Contents/MacOS/CodeV"',
        'args = ["/Applications/CodeV.app/Contents/Resources/cli/codev-session.js", "mcp"]',
        'env = { ELECTRON_RUN_AS_NODE = "1", CODEV_CODEX_HOME = "/Users/me/.codex" }',
        '',
        '[mcp_servers.codev.tools.send]',
        'approval_mode = "approve"',
        '',
      ].join('\n'),
    );
  });

  it('is idempotent, and install → remove gives the file back exactly', () => {
    const once = ok(installCodexMcp(CURATED, SPEC));
    const twice = installCodexMcp(once, SPEC);
    expect(twice).toEqual({ ok: true, changed: false, text: once });
    expect(ok(removeCodexMcp(once))).toBe(CURATED);
    expect(removeCodexMcp(CURATED)).toEqual({ ok: true, changed: false, text: CURATED });
    // An empty or missing file.
    const fresh = ok(installCodexMcp('', SPEC));
    expect(fresh.startsWith('[mcp_servers.codev]\n')).toBe(true);
    expect(ok(removeCodexMcp(fresh))).toBe('');
  });

  it('replaces a changed table in place, keeping what follows it', () => {
    const before = `[mcp_servers."codev"]\ncommand = "/old/CodeV"\n\n[mcp_servers.codev.tools.send]\napproval_mode = "prompt"\n\n[after]\nx = 1\n`;
    const next = ok(installCodexMcp(before, { ...SPEC, approvedTools: [] }));
    expect(next.endsWith('\n\n[after]\nx = 1\n')).toBe(true);
    expect(next).not.toContain('/old/CodeV');
    expect(next).not.toContain('tools.send');
    expect(codexMcpStatus(next)).toMatchObject({ installed: true, command: SPEC.command, approvedTools: [] });
    // Removing it keeps the table after it.
    expect(ok(removeCodexMcp(next))).toBe('[after]\nx = 1\n');
  });

  it('a header-looking line inside a multi-line string is not our table', () => {
    expect(scanConfig(CURATED.split('\n')).blocks).toEqual([]);
    expect(codexMcpStatus(CURATED).installed).toBe(false);
  });

  it('refuses a codev server written in a form it does not edit', () => {
    for (const text of [
      '[mcp_servers]\ncodev = { command = "x" }\n',
      '[mcp_servers]\ncodev.command = "x"\n',
      'mcp_servers.codev.command = "x"\n',
      'mcp_servers = { codev = { command = "x" } }\n',
      '[[mcp_servers.codev]]\ncommand = "x"\n',
    ]) {
      const r = installCodexMcp(text, SPEC);
      expect(r.ok).toBe(false);
      expect(removeCodexMcp(text).ok).toBe(false);
    }
    // Another server under [mcp_servers] is fine.
    expect(installCodexMcp('[mcp_servers]\nother = { command = "x" }\n', SPEC).ok).toBe(true);
  });

  it('keeps CRLF line ends', () => {
    const crlf = 'a = 1\r\n';
    const next = ok(installCodexMcp(crlf, SPEC));
    expect(next.startsWith('a = 1\r\n\r\n[mcp_servers.codev]\r\n')).toBe(true);
    expect(next.replace(/\r\n/g, '')).not.toContain('\n');
    expect(ok(removeCodexMcp(next))).toBe(crlf);
  });

  it('status reads disabled and approvals', () => {
    const t = ok(installCodexMcp('', SPEC)).replace('command =', 'enabled = false\ncommand =');
    expect(codexMcpStatus(t)).toMatchObject({ installed: true, disabled: true, approvedTools: ['send'], args: SPEC.args });
  });
});

describe('applyCodexMcp', () => {
  const memIo = (files: Record<string, string>, validate?: ConfigIo['validate']): ConfigIo & { files: Record<string, string> } => ({
    files,
    read: (f) => (f in files ? files[f] : null),
    write: (f, t) => {
      files[f] = t;
    },
    copy: (a, b) => {
      files[b] = files[a];
    },
    remove: (f) => {
      delete files[f];
    },
    now: () => new Date('2026-12-22T01:02:03Z'),
    validate,
  });

  it('backs up, writes, and does nothing the second time', () => {
    const io = memIo({ '/h/config.toml': CURATED });
    const r = applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io);
    expect(r).toEqual({ ok: true, changed: true, file: '/h/config.toml', backup: '/h/config.toml.codev-backup-20261222-010203' });
    expect(io.files['/h/config.toml.codev-backup-20261222-010203']).toBe(CURATED);
    expect(io.files['/h/config.toml']).toContain('[mcp_servers.codev]');
    const again = applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io);
    expect(again).toMatchObject({ ok: true, changed: false, backup: null });
  });

  it('puts the old file back when Codex cannot load the new one', () => {
    const io = memIo({ '/h/config.toml': CURATED }, () => 'unknown variant `bogus`');
    const r = applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io);
    expect(r.ok).toBe(false);
    expect(io.files['/h/config.toml']).toBe(CURATED);
    // A file that did not exist is removed again.
    const fresh = memIo({}, () => 'broken');
    expect(applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), fresh).ok).toBe(false);
    expect(fresh.files['/h/config.toml']).toBeUndefined();
  });

  it('a refused edit writes nothing and makes no backup', () => {
    const io = memIo({ '/h/config.toml': '[mcp_servers]\ncodev = { command = "x" }\n' });
    expect(applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io).ok).toBe(false);
    expect(Object.keys(io.files)).toEqual(['/h/config.toml']);
  });
});

describe('codevMcpSpec', () => {
  const base = { home: '/Users/me/.codex', execPath: '/usr/bin/node', isElectron: false, approve: true };

  it('prefers the installed app the registry records', () => {
    expect(
      codevMcpSpec({ ...base, self: false, appPath: '/Applications/CodeV.app', appExec: '/Applications/CodeV.app/Contents/MacOS/CodeV', argv1: '/x/codev.js' }),
    ).toEqual(SPEC);
  });

  it('--self, or no recorded app: this CLI (app Resources or the standalone codev.js)', () => {
    expect(codevMcpSpec({ ...base, self: false, argv1: '/x/cli-dist/codev.js' })).toEqual({
      command: '/usr/bin/node',
      args: ['/x/cli-dist/codev.js', 'session', 'mcp'],
      env: { CODEV_CODEX_HOME: '/Users/me/.codex' },
      approvedTools: ['send'],
    });
    expect(
      codevMcpSpec({ ...base, self: true, isElectron: true, execPath: '/b/CodeV', appPath: '/Applications/CodeV.app', argv1: '/b/Resources/cli/codev-account.js', approve: false }),
    ).toEqual({
      command: '/b/CodeV',
      args: ['/b/Resources/cli/codev-session.js', 'mcp'],
      env: { ELECTRON_RUN_AS_NODE: '1', CODEV_CODEX_HOME: '/Users/me/.codex' },
      approvedTools: [],
    });
    expect(codevMcpSpec({ ...base, self: true, argv1: 'src/cli/codev-account.ts' })).toBeNull();
  });
});
