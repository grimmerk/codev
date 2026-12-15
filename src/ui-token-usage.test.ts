// Guards on how the renderer files USE the tokens — mistakes a type check
// cannot see because every token is a plain string.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';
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

/** `line  text` of every match of `re` in `source`, which may span lines. */
const matchesIn = (source: string, re: RegExp): string[] => {
  // Comment lines are blanked, not removed, so line numbers stay right.
  const code = source.replace(/^[ \t]*(\/\/|\*|\/\*).*$/gm, '');
  return [...code.matchAll(re)].map(
    (m) => `${code.slice(0, m.index).split('\n').length}  ${m[0].replace(/\s+/g, ' ')}`,
  );
};

/**
 * `color: …` (an object key or CSS) or `style.color = …` up to the end of the
 * value, whitespace and line breaks included, that names a line token.
 */
const lineTokenAsText = (source: string): string[] =>
  matchesIn(source, /(?<![A-Za-z-])color\s*[:=](?!=)[^,;}]*?(?:STATE\.[a-z]+\.line|LINE\.)/g);

/**
 * Plain string literals that hold `${TOKEN.…}`. Read from the syntax tree: the
 * same quotes written directly in a template's text (`content="${SURFACE.base}"`
 * in the remote page) are text around a real interpolation, and fine.
 */
const quotedInterpolations = (source: string, file: string): string[] => {
  // Parsing every file is slow on a busy machine: skip those with no candidate.
  if (!/["'][^"'`\n]*\$\{\s*[A-Z_]+\./.test(source)) return [];
  // No script kind: the file name decides, and `<T>(` in a .ts file is not JSX.
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) && /\$\{\s*[A-Z_]+\./.test(node.text)) {
      const at = node.getStart(tree);
      found.push(`${tree.getLineAndCharacterOfPosition(at).line + 1}  ${node.getText(tree)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
};

const inFiles = (names: string[], find: (source: string, file: string) => string[]): string[] =>
  names.flatMap((f) => find(read(f), f).map((hit) => `${f}:${hit}`));

describe('token usage in src/', () => {
  it('reads the renderer files', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it('never quotes an interpolation: `${a ? \'${TOKEN.x}\' : …}` is a literal string', () => {
    // Inside a template literal, '${LINE.strong}' in quotes is the text
    // "${LINE.strong}", so the CSS reads `1px solid ${LINE.strong}` and the
    // border silently disappears.
    expect(inFiles(files.filter((f) => !f.endsWith('.html')), quotedInterpolations)).toEqual([]);
  }, 30_000);

  it('never uses a line or decoration token as a text colour', () => {
    // `.line` and LINE.* are tuned for borders and dots, not for 4.5:1.
    expect(inFiles(files, lineTokenAsText)).toEqual([]);
  });

  it('finds a quoted interpolation in either quote, and leaves a real one alone', () => {
    const find = (code: string) => quotedInterpolations(code, 'x.tsx').length;
    expect(find("const a = `1px solid ${on ? '${LINE.strong}' : 'red'}`;")).toBe(1);
    expect(find('const a = `1px solid ${on ? "${LINE.strong}" : "red"}`;')).toBe(1);
    expect(find('const a = <p style={{ border: "1px solid ${LINE.strong}" }} />;')).toBe(1);
    expect(find('const a = `<meta content="${SURFACE.base}">`;')).toBe(0);
    expect(find('const a = `1px solid ${on ? `${LINE.strong}` : "red"}`;')).toBe(0);
    // A generic arrow in a .ts file, which reads as a tag in a .tsx one.
    const generic = "const id = <T>(v: T): T => v;\nconst a = '1px solid ${LINE.strong}';";
    expect(quotedInterpolations(generic, 'x.ts')).toEqual(["2  '1px solid ${LINE.strong}'"]);
  });

  it('finds a line token used as a text colour however it is spaced', () => {
    const find = (code: string) => lineTokenAsText(code).length;
    expect(find('{ color: LINE.default }')).toBe(1);
    expect(find('{ color:LINE.default }')).toBe(1);
    expect(find('{ color:\n    LINE.default }')).toBe(1);
    expect(find('{ color: busy\n  ? TEXT.hint\n  : STATE.live.line }')).toBe(1);
    expect(find('.a { color: ${LINE.strong}; }')).toBe(1);
    expect(find('e.currentTarget.style.color = LINE.strong;')).toBe(1);
    // Borders and fills may use it, also right after a text colour.
    expect(find('{ borderColor: LINE.default, backgroundColor:\n LINE.strong }')).toBe(0);
    expect(find('.a { border-color: ${LINE.strong}; }')).toBe(0);
    expect(find('{ color: TEXT.hint,\n  border: LINE.default }')).toBe(0);
    expect(find('// color: LINE.default')).toBe(0);
    // Comments and blank lines before it do not move the reported line.
    expect(lineTokenAsText('\n\n  // note\n{ color: LINE.default }')[0]).toMatch(/^4 /);
  });
});
