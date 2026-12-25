import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { execLine, SHELL } from './shell-line';

const src = path.resolve(__dirname, '..');
const sources = (function under(dir: string): string[] {
  return fs
    .readdirSync(path.join(src, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? under(path.join(dir, e.name)) : [path.join(dir, e.name)]));
})('').filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));

describe('execLine', () => {
  it('runs a line in SHELL, with and without options, and says how it ended', async () => {
    // The shell's own name for itself: no program beside it.
    const name = await new Promise((done) => execLine('echo "$0"', (_e, out) => done(out)));
    expect(name).toBe(`${SHELL}\n`);
    const [code, out] = await new Promise<[unknown, string]>((done) =>
      execLine('echo "$ONLY"; exit 3', { env: { ONLY: 'this' }, encoding: 'utf-8' }, (e, said) => done([e?.code, said])),
    );
    expect([code, out]).toEqual([3, 'this\n']);
    // bash would read this file first, and its words would stand before the answer.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-shell-'));
    fs.writeFileSync(path.join(dir, 'env'), 'echo from BASH_ENV\n');
    const alone = await new Promise((done) => execLine('echo answer', { env: { BASH_ENV: path.join(dir, 'env') } }, (_e, said) => done(said)));
    fs.rmSync(dir, { recursive: true });
    expect(alone).toBe('answer\n');
  }, 60_000);
});

describe('every command line', () => {
  it('goes to SHELL: nothing starts /bin/sh, by name or as the default of exec', () => {
    const throughSh = [
      /\bexecSync\(/, // always a shell; use execFileSync
      /\{[^{}]*\bexec\b[^{}]*\}\s*=\s*require\('child_process'\)/,
      /import\s*\{[^{}]*\bexec\b[^{}]*\}\s*from\s*'child_process'/,
      /child_process'\)\.exec\(/,
      /promisify\(\s*exec\s*\)/,
      /shell:\s*true/,
      /['"`]\/bin\/sh['"`]/,
      /#!\/bin\/sh/,
    ];
    const found = sources
      .filter((f) => f !== path.join('cli', 'shell-line.ts'))
      .flatMap((f) => {
        const text = fs.readFileSync(path.join(src, f), 'utf-8');
        return throughSh.filter((r) => r.test(text)).map((r) => `${f}: ${r.source}`);
      });
    expect(sources.length).toBeGreaterThan(100);
    expect(found).toEqual([]);
  });
});
