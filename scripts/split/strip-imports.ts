/**
 * The one implementation of "this file, ignoring its import lines", used by
 * the `--verify` mode of every split script (split-switcher.ts,
 * split-switcher-phase2.ts, split-main-ipc.ts). The scripts must agree on it,
 * and a disagreement would be silent (a verify passing that should fail), so
 * there is one copy. Three copies existed until #274; two of them dropped a
 * statement written after an import on the same line.
 */
import * as ts from 'typescript';

/**
 * `text` with every top-level import declaration removed.
 *
 * The rest of an import's line goes with it only when it holds nothing but
 * blanks or a line comment: a statement after the import's `;` stays, so a
 * verify sees it. Blank lines are collapsed only at the seams the removals
 * make, never elsewhere (a literal's newlines are part of its value).
 */
export const withoutImports = (text: string, fileName: string): string => {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const ranges = sf.statements
    .filter(ts.isImportDeclaration)
    .map((s): [number, number] => {
      const end = s.getEnd();
      const nl = text.indexOf('\n', end);
      const lineEnd = nl === -1 ? text.length : nl;
      return /^[ \t]*(\/\/.*)?$/.test(text.slice(end, lineEnd))
        ? [s.getStart(), nl === -1 ? text.length : nl + 1]
        : [s.getStart(), end];
    });
  let out = text;
  for (const [a, b] of ranges.sort((x, y) => y[0] - x[0])) {
    const left = out.slice(0, a);
    const right = out.slice(b);
    const l = left.length - left.replace(/\n+$/, '').length;
    const r = right.length - right.replace(/^\n+/, '').length;
    const head = left.slice(0, left.length - l);
    out = head + '\n'.repeat(head ? Math.min(l + r, 2) : 0) + right.slice(r);
  }
  return out;
};
