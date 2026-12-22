/**
 * Dropping the imports that only moved code used. Shared by the split
 * scripts that edit `src/switcher-ui.tsx`.
 */
import * as ts from 'typescript';

const parse = (text: string) =>
  ts.createSourceFile(
    'x.tsx',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );

/** Identifiers a file uses outside its import declarations. */
export const usedIdentifiers = (text: string): Set<string> => {
  const ids = new Set<string>();
  const walk = (n: ts.Node) => {
    if (ts.isImportDeclaration(n)) return;
    if (ts.isIdentifier(n)) ids.add(n.text);
    ts.forEachChild(n, walk);
  };
  walk(parse(text));
  return ids;
};

/** Remove the import specifiers in `names`, and an import left empty. */
export const pruneImports = (text: string, names: Set<string>): string => {
  let out = text;
  for (const s of [...parse(text).statements].reverse()) {
    if (!ts.isImportDeclaration(s) || !s.importClause) continue;
    const clause = s.importClause;
    const nb = clause.namedBindings;
    if (nb && ts.isNamespaceImport(nb)) continue;
    const def =
      clause.name && !names.has(clause.name.text) ? clause.name.text : '';
    const was = nb ? [...(nb as ts.NamedImports).elements] : [];
    const keep = was.filter((e) => !names.has(e.name.text));
    if (keep.length === was.length && !!def === !!clause.name) continue;
    const spec = (s.moduleSpecifier as ts.StringLiteral).text;
    const typeOnly = clause.isTypeOnly ? 'type ' : '';
    const texts = keep.map((e) => e.getText());
    const named = !keep.length
      ? ''
      : s.getText().includes('\n')
        ? `{\n${texts.map((t) => `  ${t},\n`).join('')}}`
        : `{ ${texts.join(', ')} }`;
    const line =
      def || named
        ? `import ${typeOnly}${[def, named].filter(Boolean).join(', ')} from '${spec}';`
        : '';
    // Take the rest of the line only when nothing but a comment is on it; a
    // statement after the import's `;` stays.
    const nl = out.indexOf('\n', s.getEnd());
    const eol = nl === -1 ? out.length : nl;
    const whole = /^[ \t]*(\/\/.*)?$/.test(out.slice(s.getEnd(), eol));
    out =
      out.slice(0, s.getStart()) +
      line +
      out.slice(!line && whole ? Math.min(eol + 1, out.length) : s.getEnd());
  }
  return out;
};
