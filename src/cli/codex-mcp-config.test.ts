import * as path from 'path';
import { execFileSync } from 'child_process';
import { describe, expect, it } from 'vitest';

import {
  applyCodexMcp,
  codevMcpSpec,
  codexMcpStatus,
  ConfigIo,
  installCodexMcp,
  lineEndState,
  McpServerSpec,
  parseHeader,
  removeCodexMcp,
  scanConfig,
  splitDottedKey,
  tomlString,
} from './codex-mcp-config';

const SPEC: McpServerSpec = {
  command: '/usr/bin/env',
  args: [
    'ELECTRON_RUN_AS_NODE=1',
    'CODEV_CODEX_HOME=/Users/me/.codex',
    '/Applications/CodeV.app/Contents/MacOS/CodeV',
    '/Applications/CodeV.app/Contents/Resources/cli/codev-session.js',
    'mcp',
  ],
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
        'command = "/usr/bin/env"',
        'args = ["ELECTRON_RUN_AS_NODE=1", "CODEV_CODEX_HOME=/Users/me/.codex", "/Applications/CodeV.app/Contents/MacOS/CodeV", "/Applications/CodeV.app/Contents/Resources/cli/codev-session.js", "mcp"]',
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
    expect(r).toEqual({ ok: true, changed: true, file: '/h/config.toml', backup: '/h/config.toml.codev-backup-20261222-010203', checked: null });
    expect(io.files['/h/config.toml.codev-backup-20261222-010203']).toBe(CURATED);
    expect(io.files['/h/config.toml']).toContain('[mcp_servers.codev]');
    const again = applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io);
    expect(again).toMatchObject({ ok: true, changed: false, backup: null });
  });

  it('puts the old file back when Codex cannot load the new one', () => {
    const io = memIo({ '/h/config.toml': CURATED }, () => ({ ok: false, why: 'unknown variant `bogus`' }));
    const r = applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io);
    expect(r.ok).toBe(false);
    expect(io.files['/h/config.toml']).toBe(CURATED);
    // A file that did not exist is removed again.
    const fresh = memIo({}, () => ({ ok: false, why: 'broken' }));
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
      command: '/usr/bin/env',
      args: ['CODEV_CODEX_HOME=/Users/me/.codex', '/usr/bin/node', '/x/cli-dist/codev.js', 'session', 'mcp'],
      approvedTools: ['send'],
    });
    expect(
      codevMcpSpec({ ...base, self: true, isElectron: true, execPath: '/b/CodeV', appPath: '/Applications/CodeV.app', argv1: '/b/Resources/cli/codev-account.js', approve: false }),
    ).toEqual({
      command: '/usr/bin/env',
      args: [
        'ELECTRON_RUN_AS_NODE=1',
        'CODEV_CODEX_HOME=/Users/me/.codex',
        '/b/CodeV',
        '/b/Resources/cli/codev-session.js',
        'mcp',
      ],
      approvedTools: [],
    });
    expect(codevMcpSpec({ ...base, self: true, argv1: 'src/cli/codev-account.ts' })).toBeNull();
  });

  it('--claude-notes is a variable before the command (an older server ignores it), read back by status', () => {
    const at = { ...base, self: false, appPath: '/Applications/CodeV.app', appExec: '/Applications/CodeV.app/Contents/MacOS/CodeV' };
    const spec = codevMcpSpec({ ...at, claudeNotes: true });
    expect(spec?.args.slice(0, 4)).toEqual([
      'ELECTRON_RUN_AS_NODE=1', 'CODEV_CODEX_HOME=/Users/me/.codex', 'CODEV_CLAUDE_NOTES=1', '/Applications/CodeV.app/Contents/MacOS/CodeV',
    ]);
    const on = ok(installCodexMcp('', spec!));
    expect(codexMcpStatus(on)).toMatchObject({ claudeNotes: true, servesHome: '/Users/me/.codex' });
    const footer = ok(installCodexMcp(on, codevMcpSpec({ ...at, footer: true })!));
    expect(codexMcpStatus(footer)).toMatchObject({ claudeNotes: false, footer: true });
    // Codex does not hand these on, so a test instance or another folder must be in the command.
    const elsewhere = codevMcpSpec({ ...at, footer: true, storeEnv: { CODEV_INSTANCE: 'test', CODEV_USAGE_DIR: '/u' } })!;
    // The server runs in each thread's folder, so not "./usage" of here.
    const relative = codevMcpSpec({ ...at, footer: true, storeEnv: { CODEV_USAGE_DIR: 'usage' } })!;
    expect(relative.args).toContain(`CODEV_USAGE_DIR=${path.resolve('usage')}`);
    expect(elsewhere.args.slice(2, 5)).toEqual(['CODEV_FOOTER=1', 'CODEV_INSTANCE=test', 'CODEV_USAGE_DIR=/u']);
    expect(codevMcpSpec({ ...at, storeEnv: { CODEV_INSTANCE: 'test' } })!.args.join()).not.toContain('CODEV_INSTANCE');
    // Installed again without it: off.
    expect(codexMcpStatus(ok(installCodexMcp(on, codevMcpSpec(at)!))).claudeNotes).toBe(false);
  });
});

describe('a caller that drops the env table (the ChatGPT desktop app)', () => {
  const OLD = [
    '[mcp_servers.codev]',
    'command = "/Applications/CodeV.app/Contents/MacOS/CodeV"',
    'args = ["/Applications/CodeV.app/Contents/Resources/cli/codev-session.js", "mcp"]',
    'env = { ELECTRON_RUN_AS_NODE = "1", CODEV_CODEX_HOME = "/Users/me/.codex" }',
    '',
  ].join('\n');

  it('the command alone carries both variables: run with an empty environment, the server has them', () => {
    const spec = codevMcpSpec({
      home: '/Users/me/my codex',
      execPath: process.execPath,
      isElectron: true,
      approve: true,
      self: true,
      argv1: '/x/codev-session.js',
    });
    if (!spec) throw new Error('no spec');
    // The same command line, with the script replaced by a probe.
    const at = spec.args.indexOf(process.execPath);
    const probe = 'process.stdout.write([process.env.ELECTRON_RUN_AS_NODE, process.env.CODEV_CODEX_HOME].join("|"))';
    const out = execFileSync(spec.command, [...spec.args.slice(0, at + 1), '-e', probe], { env: {}, encoding: 'utf-8' });
    expect(out).toBe('1|/Users/me/my codex');
  });

  it('status knows the old table, however its env is written, and install renews it', () => {
    expect(codexMcpStatus(OLD).oldForm).toBe(true);
    const sub = '[mcp_servers.codev]\ncommand = "/a/CodeV"\n[mcp_servers.codev.env]\nELECTRON_RUN_AS_NODE = "1"\n';
    expect(codexMcpStatus(sub).oldForm).toBe(true);
    const next = ok(installCodexMcp(OLD, SPEC));
    expect(codexMcpStatus(next)).toMatchObject({ installed: true, oldForm: false, args: SPEC.args });
    expect(next).not.toMatch(/^env/m);
  });

  it('another server with that variable does not make our table old', () => {
    const other = '\n[mcp_servers.other]\nenv = { ELECTRON_RUN_AS_NODE = "1" }\n';
    expect(codexMcpStatus(ok(installCodexMcp(other, SPEC))).oldForm).toBe(false);
  });
});

describe('review round 1', () => {
  it('a comment just above the next table stays with it (install and remove)', () => {
    const text = `[mcp_servers.codev]\ncommand = "/old"\n\n# Settings for the next table\n[after]\nx = 1\n`;
    const next = ok(installCodexMcp(text, SPEC));
    expect(next).toContain('\n# Settings for the next table\n[after]\n');
    expect(next).not.toContain('/old');
    expect(ok(removeCodexMcp(next))).toBe('\n# Settings for the next table\n[after]\nx = 1\n');
    // A trailing comment after our last table at the end of the file stays too.
    const tail = ok(installCodexMcp('a = 1\n', SPEC)) + '# my note\n';
    expect(ok(removeCodexMcp(tail))).toBe('a = 1\n\n# my note\n');
  });

  it('a triple quote inside a comment or a one-line string opens no multi-line string', () => {
    const text = [
      '[x]',
      'note = "say \\"\\"\\" here" # and here: """',
      "# Example delimiter: '''",
      '',
      '[mcp_servers.codev]',
      'command = "/old"',
      '',
      '[after]',
      'y = 2',
      '',
    ].join('\n');
    expect(scanConfig(text.split('\n')).blocks).toHaveLength(1);
    const next = ok(installCodexMcp(text, SPEC));
    expect(next).toContain('\n[after]\ny = 2\n');
    expect(next).not.toContain('/old');
    expect(lineEndState('a = """start', null)).toBe('"""');
    expect(lineEndState('end""" # """', '"""')).toBeNull();
    expect(lineEndState("b = '''x", null)).toBe("'''");
  });

  it('two changes in one second keep two backups', () => {
    const files: Record<string, string> = { '/h/config.toml': CURATED };
    const io: ConfigIo = {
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
    };
    const a = applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io);
    const b = applyCodexMcp('/h', removeCodexMcp, io);
    expect(a.backup).toBe('/h/config.toml.codev-backup-20261222-010203');
    expect(b.backup).toBe('/h/config.toml.codev-backup-20261222-010203-2');
    expect(files[a.backup as string]).toBe(CURATED);
    expect(files[b.backup as string]).toContain('[mcp_servers.codev]');
  });

  it('says when Codex was not asked to check the file', () => {
    const files: Record<string, string> = {};
    const io: ConfigIo = {
      read: (f) => (f in files ? files[f] : null),
      write: (f, t) => {
        files[f] = t;
      },
      copy: () => undefined,
      remove: () => undefined,
      now: () => new Date(0),
      validate: () => ({ ok: 'skipped', why: 'codex is not on PATH' }),
    };
    expect(applyCodexMcp('/h', (x) => installCodexMcp(x, SPEC), io)).toMatchObject({
      ok: true,
      checked: { ok: 'skipped', why: 'codex is not on PATH' },
    });
  });
});
