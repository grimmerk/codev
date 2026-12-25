#!/usr/bin/env node
/**
 * Smoke-test the BUILT standalone CLI (`yarn build:cli` first):
 *   node scripts/smoke-cli.js [path/to/codev.js]   (default cli-dist/codev.js)
 *
 * Runs the bundle as a CLI-only user would — a temporary HOME with synthetic
 * Claude Code data and no CodeV registry — so it checks what unit tests of
 * the sources cannot: that the bundle starts on plain Node, that importing
 * both CLIs into one file did not make either run on its own, and that the
 * no-registry fallback (~/.claude, plus CLAUDE_CONFIG_DIR) finds sessions.
 * Filesystem-only (no `ps` fixtures), so it runs on a Linux CI runner.
 */

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const bundle = path.resolve(
  process.argv[2] || path.join(ROOT, 'cli-dist', 'codev.js'),
);
assert.ok(fs.existsSync(bundle), `${bundle} not found — run yarn build:cli`);

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-cli-smoke-'));
const project = path.join(home, 'proj');
fs.mkdirSync(project);

// Record shapes follow real files; every value is invented.
const ID_MAIN = '5a5a0000-1111-4aaa-8aaa-000000000001';
const ID_WORK = '5b5b0000-2222-4bbb-8bbb-000000000002';
const addSession = (configDir, sessionId, title, at) => {
  fs.mkdirSync(configDir, { recursive: true });
  fs.appendFileSync(
    path.join(configDir, 'history.jsonl'),
    JSON.stringify({
      display: 'hello',
      pastedContents: {},
      timestamp: at,
      project,
      sessionId,
    }) + '\n',
  );
  const dir = path.join(
    configDir,
    'projects',
    project.replace(/[^a-zA-Z0-9]/g, '-'),
  );
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${sessionId}.jsonl`),
    [
      {
        type: 'user',
        message: { role: 'user', content: 'hello' },
        cwd: project,
        sessionId,
      },
      { type: 'custom-title', customTitle: title, sessionId },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n') + '\n',
  );
};
addSession(
  path.join(home, '.claude'),
  ID_MAIN,
  'smoke main',
  Date.now() - 60000,
);
addSession(path.join(home, '.claude-work'), ID_WORK, 'smoke work', Date.now());

const run = (args, env = {}) => {
  const r = spawnSync(process.execPath, [bundle, ...args], {
    encoding: 'utf-8',
    env: { PATH: process.env.PATH, HOME: home, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const json = (r) => {
  assert.strictEqual(r.code, 0, r.err);
  return JSON.parse(r.out);
};

let checks = 0;
const check = (name, fn) => {
  fn();
  checks++;
  console.log(`ok  ${name}`);
};

try {
  check('session help prints session usage only', () => {
    const r = run(['session', 'help']);
    assert.strictEqual(r.code, 0, r.err);
    assert.match(r.out, /^codev session — /);
    // The account CLI is in the same bundle; it must not run as well.
    assert.doesNotMatch(r.out + r.err, /codev account — /);
  });

  check('account help prints account usage only', () => {
    const r = run(['account', 'help']);
    assert.strictEqual(r.code, 0, r.err);
    assert.match(r.out, /^codev account — /);
    assert.doesNotMatch(r.out + r.err, /codev session — /);
  });

  check('no registry: ~/.claude alone', () => {
    const { sessions } = json(run(['session', 'list']));
    assert.deepStrictEqual(
      sessions.map((s) => [s.sessionId, s.account, s.title]),
      [[ID_MAIN, 'default', 'smoke main']],
    );
  });

  check('no registry: CLAUDE_CONFIG_DIR adds its account', () => {
    const env = { CLAUDE_CONFIG_DIR: path.join(home, '.claude-work') };
    const { sessions } = json(run(['session', 'list'], env));
    assert.deepStrictEqual(
      sessions.map((s) => [s.sessionId, s.account]),
      [
        [ID_WORK, 'work'],
        [ID_MAIN, 'default'],
      ],
    );
  });

  check('resume prints the command on stdout, under the right account', () => {
    const env = { CLAUDE_CONFIG_DIR: path.join(home, '.claude-work') };
    const main = run(['session', 'resume', 'smoke main'], env);
    assert.strictEqual(main.code, 0, main.err);
    assert.match(
      main.out.trim(),
      new RegExp(`env -u CLAUDE_CONFIG_DIR claude --resume ${ID_MAIN}$`),
    );
    const work = run(['session', 'resume', ID_WORK.slice(0, 8)], env);
    assert.strictEqual(work.code, 0, work.err);
    assert.match(
      work.out.trim(),
      new RegExp(
        `CLAUDE_CONFIG_DIR='[^']*\\.claude-work' command claude --resume ${ID_WORK}$`,
      ),
    );
  });

  check('session waiting answers from the transcripts', () => {
    const slug = project.replace(/[^a-zA-Z0-9]/g, '-');
    fs.appendFileSync(
      path.join(home, '.claude', 'projects', slug, `${ID_MAIN}.jsonl`),
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: {
          id: 'm1',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Done.\n\nShould I delete the old file?' }],
        },
      }) + '\n',
    );
    assert.strictEqual(json(run(['session', 'waiting'])).total, 0);
    const { items } = json(run(['session', 'waiting', '--ended', '1']));
    assert.deepStrictEqual(
      items.map((i) => [i.kind, i.session.sessionId, i.text]),
      [['question', ID_MAIN, 'Should I delete the old file?']],
    );
  });

  check('session suggest offers files and sessions, and names itself', () => {
    fs.writeFileSync(path.join(project, 'hello.ts'), '');
    const env = { CODEV_SUGGEST_DIR: path.join(home, 'suggest') };
    const r = spawnSync(process.execPath, [bundle, 'session', 'suggest'], {
      input: JSON.stringify({ query: '', cwd: project }),
      encoding: 'utf-8',
      env: { PATH: process.env.PATH, HOME: home, ...env },
    });
    assert.strictEqual(r.status, 0, r.stderr);
    const rows = r.stdout.trim().split('\n');
    assert.strictEqual(rows[0], 'hello.ts');
    // Built by the refresh, a process of the same bundle.
    const ref = rows.find((l) => l.includes(ID_MAIN.slice(0, 8)));
    assert.ok(ref, r.stdout);
    assert.ok(fs.readFileSync(ref.replace(/^~/, home), 'utf-8').includes(ID_MAIN));
    // The query may arrive after the program has started.
    const late = spawnSync(
      '/bin/sh',
      ['-c', `(sleep 0.3; printf '%s' "$1") | "$2" "$3" session suggest`, 'sh', JSON.stringify({ query: 'hello', cwd: project }), process.execPath, bundle],
      { encoding: 'utf-8', env: { PATH: process.env.PATH, HOME: home, ...env } },
    );
    assert.strictEqual(late.stdout.trim(), 'hello.ts', late.stderr);
    const { fileSuggestion } = json(run(['session', 'suggest', '--setting']));
    assert.ok(fileSuggestion.command.includes(`'${bundle}' 'session' 'suggest'`), fileSuggestion.command);
  });

  check('account list without a registry writes nothing', () => {
    const r = run(['account', 'list']);
    assert.strictEqual(r.code, 0, r.err);
    assert.match(r.out, /No accounts configured yet/);
    assert.ok(!fs.existsSync(path.join(home, '.config')), 'created ~/.config');
  });

  check('queue runs a command and hands its status back', () => {
    const env = { CODEV_QUEUE_DIR: path.join(home, 'queue') };
    const r = run(['queue', 'run', '--', process.execPath, '-e', 'console.log("ran"); process.exit(7)'], env);
    assert.deepStrictEqual([r.out, r.err, r.code], ['ran\n', '', 7]);
    const { running, waiting } = json(run(['queue'], env));
    assert.deepStrictEqual([running, waiting], [[], []]);
  });

  check('--version is the package version', () => {
    // The package's own package.json, else the app's: build-cli.js gives
    // both the same version, and the check must never pass comparing nothing.
    const besideBundle = path.join(path.dirname(bundle), 'package.json');
    const pkg = fs.existsSync(besideBundle)
      ? besideBundle
      : path.join(ROOT, 'package.json');
    const r = run(['--version']);
    assert.strictEqual(r.code, 0, r.err);
    assert.strictEqual(
      r.out.trim(),
      JSON.parse(fs.readFileSync(pkg, 'utf-8')).version,
    );
  });
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
console.log(
  `${checks} checks passed (${process.version}, ${path.relative(process.cwd(), bundle)})`,
);
