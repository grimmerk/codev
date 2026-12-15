// Guards on how the renderer files USE the tokens — mistakes a type check
// cannot see because every token is a plain string.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const SRC = __dirname;
// Every renderer-side source under src/, tests excluded: the remote page
// (src/remote-access/page.ts) builds its CSS in a .ts template too.
const walk = (dir: string): string[] =>
  readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
const files = walk('').filter(
  (f) => /\.(tsx?|html)$/.test(f) && !/\.test\.tsx?$/.test(f),
);
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');

/** Every `line:col  text` in the renderer files that matches `re`. */
const hits = (re: RegExp): string[] =>
  files.flatMap((f) =>
    read(f)
      .split('\n')
      .map((line, i) => ({ line, i }))
      .filter(({ line }) => re.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line))
      .map(({ line, i }) => `${f}:${i + 1}  ${line.trim()}`),
  );

describe('token usage in src/', () => {
  it('reads the renderer files', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it('never quotes an interpolation: `${a ? \'${TOKEN.x}\' : …}` is a literal string', () => {
    // Inside a template literal, '${LINE.strong}' in quotes is the text
    // "${LINE.strong}", so the CSS reads `1px solid ${LINE.strong}` and the
    // border silently disappears.
    expect(hits(/'\$\{[A-Z_]+\./)).toEqual([]);
  });

  it('never uses a line or decoration token as a text colour', () => {
    // `.line` and LINE.* are tuned for borders and dots, not for 4.5:1.
    expect(hits(/(?<![A-Za-z])color: [^,}]*(STATE\.[a-z]+\.line|LINE\.)/)).toEqual([]);
  });
});
