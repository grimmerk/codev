/**
 * Codemod that splits one big React component into hooks and views
 * (docs/refactor-split-plan.md §6, §7; boxes ⑤ and ⑥). Its inputs are the
 * steps in `component-steps.ts`.
 *
 *   yarn split:component <step> [--check]        report / write
 *   yarn split:component <step> --verify <ref> [<result>]
 *                                                compare with the unsplit commit
 *
 * A HOOK takes statements of the component (`useState`, `useRef`, effects,
 * handlers) into the body of an exported `useX(ctx)`; the component calls it
 * once, unconditionally, at the place the step names. A VIEW takes one JSX
 * element, and the handlers only it uses, into a component without state of
 * its own: everything it reads from the parent is a prop.
 *
 * What the script guarantees:
 *  - Moved statements are slices of the original text. JSX is the original
 *    text with one constant indentation removed from every line; it refuses
 *    when a line has less, or when a literal spans lines (its spaces are
 *    part of the value). The one edit inside a slice is the path
 *    of an inline `import('./x')` type, rebased to the new folder.
 *  - What a unit reads from the component is resolved with the type checker,
 *    not by name. A hook's `ctx` and a view's props must be exactly those
 *    names: a missing one stops the run, and so does an unused one. No
 *    default values, refs as objects, setters as they are.
 *  - What a hook returns is computed: every moved name that is still read
 *    outside the hook.
 *  - A slice of a mount-once effect (`useEffect(…, [])`) can move into a
 *    mount-once effect of the hook. The script refuses any other effect.
 *  - `--verify <ref>` runs the step again on <ref> and requires every file
 *    it writes to equal the one in the working tree (or in the commit
 *    <result>, for a step that later steps built on), character for character.
 *
 * Type errors are not checked here: run `npx tsc --noEmit -p .` after it.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

import { STEPS } from './component-steps';

/** A statement of the component: the name it binds, or a unique piece of its text. */
export type StatementRef = string | { text: string };

/** Statements of a mount-once effect that move, each found by a unique piece of its text. */
export interface MountSlice {
  /** A unique piece of the effect's text. */
  effect: string;
  statements: string[];
}

export interface HookSpec {
  kind: 'hook';
  file: string;
  name: string;
  purpose: string;
  /** Names the moved statements read from the component; empty means no parameter. */
  ctx: string[];
  /** Import lines the types of `ctx` need. */
  typeImports?: string[];
  moves: StatementRef[];
  mount?: MountSlice;
  /** The component's variable that holds what the hook returns. */
  as: string;
  /** The call goes before this statement of the component. */
  before: StatementRef;
  /** A blank line after the call (the statement starts a paragraph of its own). */
  blankAfter?: boolean;
}

export interface ViewSpec {
  kind: 'view';
  file: string;
  name: string;
  purpose: string;
  /** Handlers and derived values only this view uses. */
  moves: StatementRef[];
  /** The JSX comment right before the element (or before `{cond && (…)}`). */
  comment?: string;
  /** Or: a unique condition text of `{<condition> && (…)}`. */
  condition?: string;
  /** Hooks of the same run whose whole return value is spread into the view. */
  from: string[];
  /** Other names it reads from the component, each with its type. */
  props: Record<string, string>;
  /** Import lines the prop types need. */
  typeImports?: string[];
}

export interface Step {
  source: string;
  component: string;
  units: (HookSpec | ViewSpec)[];
}

class Refusal extends Error {}
const fail = (msg: string): never => {
  throw new Refusal(msg);
};

type Range = [number, number];

const namesOf = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((e) =>
        ts.isBindingElement(e) ? namesOf(e.name) : [],
      );

const boundNames = (s: ts.Statement): string[] => {
  if (ts.isVariableStatement(s))
    return s.declarationList.declarations.flatMap((d) => namesOf(d.name));
  if (ts.isFunctionDeclaration(s) && s.name) return [s.name.text];
  if (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s))
    return [s.name.text];
  return [];
};

/** Whole lines of a statement, with the comments attached to it (no blank line between). */
const cutRange = (text: string, s: ts.Node): Range => {
  const start = s.getStart();
  let from = start;
  const comments = ts.getLeadingCommentRanges(text, s.getFullStart()) ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    if (/\n[ \t]*\n/.test(text.slice(comments[i].end, from))) break;
    from = comments[i].pos;
  }
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  let end = s.getEnd();
  const trailing = ts.getTrailingCommentRanges(text, end) ?? [];
  if (trailing.length) end = trailing[trailing.length - 1].end;
  const nl = text.indexOf('\n', end);
  if (
    text.slice(lineStart, from).trim() ||
    text.slice(end, nl === -1 ? text.length : nl).trim()
  )
    fail(`other code shares a line with: ${s.getText().slice(0, 60)}`);
  return [lineStart, nl === -1 ? text.length : nl + 1];
};

/** The component's function and its body. */
const componentFn = (
  sf: ts.SourceFile,
  name: string,
): ts.ArrowFunction | ts.FunctionDeclaration => {
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name?.text === name) return s;
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.name.text === name &&
          d.initializer &&
          ts.isArrowFunction(d.initializer)
        )
          return d.initializer;
  }
  return fail(`component ${name} not found`);
};

const makeProgram = (root: string, source: string, text: string) => {
  const cfg = ts.readConfigFile(path.join(root, 'tsconfig.json'), (f) =>
    fs.readFileSync(f, 'utf8'),
  );
  const opts = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root).options;
  const abs = path.join(root, source);
  const host = ts.createCompilerHost(opts, true);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (f, v, ...rest) =>
    path.resolve(f) === abs
      ? ts.createSourceFile(f, text, v, true, ts.ScriptKind.TSX)
      : read(f, v, ...rest);
  const program = ts.createProgram(
    [abs, path.join(root, 'src/electron-api.d.ts')],
    opts,
    host,
  );
  return {
    checker: program.getTypeChecker(),
    sf: program.getSourceFile(abs) as ts.SourceFile,
  };
};

interface Unit {
  spec: HookSpec | ViewSpec;
  /** Everything cut for this unit, as nodes (for reads) and ranges (for the cut). */
  statements: ts.Statement[];
  slices: ts.Statement[];
  jsx?: ts.JsxElement | ts.JsxSelfClosingElement;
  jsxContainer?: ts.Expression;
}

const generate = async (
  root: string,
  step: Step,
  text: string,
): Promise<{ files: Map<string, string>; report: string[] }> => {
  // Prettier formats only what this script writes itself, never moved code.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const prettier = require('prettier');
  const cfg =
    (await prettier.resolveConfig(path.join(root, step.source))) ?? {};
  const format = (code: string): Promise<string> =>
    prettier.format(code, { ...cfg, parser: 'typescript' });
  /** Lines of a component body: formatted inside a function, so the width counts the indent. */
  const formatBody = async (code: string): Promise<string> =>
    (await format(`function f() {\n${code}}\n`))
      .split('\n')
      .slice(1, -2)
      .map((l) => `${l}\n`)
      .join('');
  const { checker, sf } = makeProgram(root, step.source, text);
  const fn = componentFn(sf, step.component);
  const body = fn.body as ts.Block;
  const stmts = [...body.statements];
  const report: string[] = [];

  const find = (p: StatementRef, among: readonly ts.Statement[] = stmts) => {
    const hits = among.filter((s) =>
      typeof p === 'string'
        ? boundNames(s).includes(p)
        : s.getText().includes(p.text),
    );
    const what = typeof p === 'string' ? p : `"${p.text}"`;
    if (hits.length !== 1) fail(`${what}: ${hits.length} statements match`);
    return hits[0];
  };

  const mountBody = (text0: string): ts.Block => {
    const s = find({ text: text0 }, stmts.filter(ts.isExpressionStatement));
    const call = (s as ts.ExpressionStatement).expression;
    if (
      !ts.isCallExpression(call) ||
      call.expression.getText() !== 'useEffect' ||
      call.arguments[1]?.getText() !== '[]' ||
      !ts.isArrowFunction(call.arguments[0]) ||
      !ts.isBlock(call.arguments[0].body)
    )
      return fail(`"${text0}" is not a useEffect(…, []) with a block body`);
    return call.arguments[0].body;
  };

  const findJsx = (v: ViewSpec) => {
    const hits: ts.Node[] = [];
    const walk = (n: ts.Node) => {
      if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
        n.children.forEach((c, i) => {
          if (
            v.comment &&
            ts.isJsxExpression(c) &&
            !c.expression &&
            c.getText() === `{/* ${v.comment} */}`
          )
            hits.push(
              n.children.slice(i + 1).find((x) => !ts.isJsxText(x)) as ts.Node,
            );
          if (
            v.condition &&
            ts.isJsxExpression(c) &&
            c.expression &&
            ts.isBinaryExpression(c.expression) &&
            c.expression.left.getText() === v.condition
          )
            hits.push(c);
        });
      }
      ts.forEachChild(n, walk);
    };
    walk(fn);
    if (hits.length !== 1) fail(`${v.name}: ${hits.length} JSX places match`);
    let node = hits[0];
    let container: ts.Expression | undefined;
    if (ts.isJsxExpression(node)) {
      const e = node.expression;
      if (!e || !ts.isBinaryExpression(e))
        return fail(`${v.name}: not {cond && (…)}`);
      if (e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
        return fail(`${v.name}: not an && expression`);
      container = e.right;
      node = ts.isParenthesizedExpression(e.right)
        ? e.right.expression
        : e.right;
    }
    if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node))
      return fail(`${v.name}: the place is not a JSX element`);
    return { jsx: node, container };
  };

  const units: Unit[] = step.units.map((spec) => {
    const statements = spec.moves.map((m) => find(m));
    const pos = statements.map((s) => s.pos);
    if (pos.some((p, i) => i > 0 && p <= pos[i - 1]))
      fail(`${spec.name}: moves are not in source order`);
    if (spec.kind === 'hook') {
      const slices = spec.mount
        ? spec.mount.statements.map((t) =>
            find(
              { text: t },
              mountBody((spec.mount as MountSlice).effect).statements,
            ),
          )
        : [];
      return { spec, statements, slices };
    }
    const { jsx, container } = findJsx(spec);
    return {
      spec,
      statements,
      slices: [],
      jsx,
      jsxContainer: container,
    };
  });

  // --- who owns each node ---------------------------------------------------
  const nodesOf = (u: Unit): ts.Node[] => [
    ...u.statements,
    ...u.slices,
    ...(u.jsx ? [u.jsx] : []),
  ];
  const owned = units.flatMap((u) => nodesOf(u).map((n) => ({ n, u })));
  owned.forEach((a, i) =>
    owned.slice(i + 1).forEach((b) => {
      if (a.n.pos < b.n.end && b.n.pos < a.n.end)
        fail(`${a.u.spec.name} and ${b.u.spec.name} overlap`);
    }),
  );
  const ownerAt = (pos: number): Unit | undefined =>
    owned.find(({ n }) => pos >= n.getStart() && pos < n.end)?.u;

  const symbolOf = (id: ts.Identifier): ts.Symbol | undefined =>
    ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);

  /** The component's own bindings: its parameters and its body's top-level names. */
  const isComponentBinding = (d: ts.Declaration): boolean => {
    if (d.getSourceFile() !== sf) return false;
    let n: ts.Node = d;
    while (n.parent && n.parent !== body && n.parent !== fn) {
      if (
        ts.isBlock(n) ||
        ts.isFunctionLike(n) ||
        ts.isJsxElement(n) ||
        // A member of a local type or object is no binding (`a.label`).
        ts.isTypeElement(n) ||
        ts.isObjectLiteralElement(n)
      )
        return false;
      n = n.parent;
    }
    return n.parent === body || (n.parent === fn && n !== body);
  };

  /** name -> unit whose statements declare it (undefined: stays in the component) */
  const homeOf = (d: ts.Declaration): Unit | undefined => ownerAt(d.getStart());

  interface Use {
    name: string;
    from: Unit | undefined; // where it is declared
    by: Unit | undefined; // where it is read
  }
  const uses: Use[] = [];
  const fileNames = new Map<
    Unit,
    Map<string, 'type' | 'value'>
  >(); /* imports and file-level names each unit reads */
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n)) {
      const sym = symbolOf(n);
      const d = sym?.declarations?.[0];
      if (sym && d && d.getSourceFile() === sf) {
        const by = ownerAt(n.getStart());
        const isDeclName = (d as ts.NamedDeclaration).name === n;
        if (isComponentBinding(d)) {
          if (!isDeclName) uses.push({ name: n.text, from: homeOf(d), by });
        } else if (by && !isDeclName) {
          // An import, or a declaration of the file outside the component?
          let top: ts.Node = d;
          while (top.parent && top.parent !== sf) top = top.parent;
          const inComponent = d.pos >= fn.pos && d.end <= fn.end;
          if (ts.isImportDeclaration(top)) {
            const m = fileNames.get(by) ?? new Map();
            m.set(n.text, 'value');
            fileNames.set(by, m);
          } else if (!inComponent)
            fail(
              `${by.spec.name} reads ${n.text}, declared in ${step.source} outside the component`,
            );
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);

  const unique = <T>(xs: T[]): T[] => [...new Set(xs)];
  const readsOf = (u: Unit) =>
    unique(uses.filter((x) => x.by === u && x.from !== u).map((x) => x.name));
  const declOrder = (names: string[]): string[] => {
    const at = (n: string) => {
      const i = stmts.findIndex((s) => boundNames(s).includes(n));
      return i === -1 ? -1 : i * 1000 + boundNames(stmts[i]).indexOf(n);
    };
    return [...names].sort((a, b) => at(a) - at(b));
  };

  // --- hooks: ctx and returns ----------------------------------------------
  const returnsOf = new Map<Unit, string[]>();
  const readByRest = new Map<Unit, string[]>();
  for (const u of units) {
    if (u.spec.kind !== 'hook') {
      const leaked = uses.filter((x) => x.from === u && x.by !== u);
      if (leaked.length)
        fail(
          `${u.spec.name}: ${unique(leaked.map((x) => x.name)).join(', ')} is read outside the view`,
        );
      continue;
    }
    const spec = u.spec;
    const reads = readsOf(u);
    const missing = reads.filter((n) => !spec.ctx.includes(n));
    const unused = spec.ctx.filter((n) => !reads.includes(n));
    if (missing.length) fail(`${spec.name} reads ${missing.join(', ')}`);
    if (unused.length)
      fail(`${spec.name}: ctx lists ${unused.join(', ')}, not read`);
    const outside = uses.filter((x) => x.from === u && x.by !== u);
    returnsOf.set(u, declOrder(unique(outside.map((x) => x.name))));
    // Names the component itself (or another hook's ctx) still needs.
    const rest = outside.filter((x) => !x.by || x.by.spec.kind === 'hook');
    const viaProps = units.flatMap((v) =>
      v.spec.kind === 'view' && !v.spec.from.includes(spec.as)
        ? uses.filter((x) => x.from === u && x.by === v)
        : [],
    );
    readByRest.set(
      u,
      declOrder(unique([...rest, ...viaProps].map((x) => x.name))),
    );
  }

  // --- imports of a new file -------------------------------------------------
  const importsFor = (u: Unit, extra: string[]): string => {
    const dir = path.dirname(u.spec.file);
    const wanted = fileNames.get(u) ?? new Map<string, string>();
    const lines: { from: string; text: string }[] = [];
    for (const s of sf.statements) {
      if (!ts.isImportDeclaration(s) || !s.importClause) continue;
      const c = s.importClause;
      const spec0 = (s.moduleSpecifier as ts.StringLiteral).text;
      let from = spec0;
      if (spec0.startsWith('.')) {
        from = path.relative(dir, path.join(path.dirname(step.source), spec0));
        if (!from.startsWith('.')) from = `./${from}`;
      }
      const def = c.name && wanted.has(c.name.text) ? c.name.text : '';
      const nb = c.namedBindings;
      if (nb && ts.isNamespaceImport(nb) && wanted.has(nb.name.text)) {
        lines.push({ from, text: `import ${nb.getText()} from '${from}';` });
        continue;
      }
      const named =
        nb && ts.isNamedImports(nb)
          ? nb.elements.filter((e) => wanted.has(e.name.text))
          : [];
      if (!def && !named.length) continue;
      const parts = [
        def,
        named.length ? `{ ${named.map((e) => e.getText()).join(', ')} }` : '',
      ].filter(Boolean);
      lines.push({
        from,
        text: `import ${c.isTypeOnly ? 'type ' : ''}${parts.join(', ')} from '${from}';`,
      });
    }
    // A type import of a module that is imported for types already joins it.
    const out = lines.map((l) => l.text);
    for (const x of extra) {
      const m = /^import type \{ (.*) \} from (.*);$/.exec(x);
      const at = m
        ? out.findIndex(
            (l) => l.startsWith('import type {') && l.endsWith(`from ${m[2]};`),
          )
        : -1;
      if (m && at >= 0) out[at] = out[at].replace(' }', `, ${m[1]} }`);
      else out.push(x);
    }
    return out.join('\n');
  };

  /** The one edit inside a slice: `import('./x')` types point one folder up. */
  const slice = (range: Range, spec: HookSpec | ViewSpec): string => {
    const edits: { at: number; end: number; to: string }[] = [];
    const walk = (n: ts.Node) => {
      if (ts.isImportTypeNode(n) && n.getStart() >= range[0]) {
        const lit = (n.argument as ts.LiteralTypeNode)
          .literal as ts.StringLiteral;
        if (lit.end <= range[1] && lit.text.startsWith('.')) {
          const p = path.relative(
            path.dirname(spec.file),
            path.join(path.dirname(step.source), lit.text),
          );
          edits.push({
            at: lit.getStart(),
            end: lit.end,
            to: `'${p.startsWith('.') ? p : `./${p}`}'`,
          });
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(fn);
    let out = text.slice(...range);
    for (const e of edits.sort((a, b) => b.at - a.at)) {
      out = out.slice(0, e.at - range[0]) + e.to + out.slice(e.end - range[0]);
      report.push(`  ${spec.name}: import type path rebased to ${e.to}`);
    }
    return out;
  };

  /** Moved statements, with a blank line where the original had one beside them. */
  const joined = (list: ts.Statement[], spec: HookSpec | ViewSpec): string => {
    let out = '';
    let prevEnd = -1;
    for (const s of list) {
      const r = cutRange(text, s);
      const blankAfterPrev = prevEnd >= 0 && text[prevEnd] === '\n';
      const blankBefore = /\n\n$/.test(text.slice(0, r[0]));
      if (prevEnd >= 0 && (blankAfterPrev || blankBefore)) out += '\n';
      out += slice(r, spec);
      prevEnd = r[1];
    }
    return out;
  };

  const dedented = (u: Unit, to: number): string => {
    const jsx = u.jsx as ts.Node;
    const check = (n: ts.Node) => {
      if (
        (ts.isTemplateLiteralToken(n) || ts.isStringLiteral(n)) &&
        n.getText().includes('\n')
      )
        fail(`${u.spec.name}: a literal spans lines: ${n.getText()}`);
      ts.forEachChild(n, check);
    };
    check(jsx);
    const start = jsx.getStart();
    const indent = start - (text.lastIndexOf('\n', start - 1) + 1);
    const by = indent - to;
    const lines = text.slice(start, jsx.end).split('\n');
    const pad = ' '.repeat(Math.max(by, 0));
    if (by < 0) fail(`${u.spec.name}: the element is indented less than ${to}`);
    return lines
      .map((l, i) => {
        if (i === 0) return ' '.repeat(to) + l;
        if (l.trim() === '') return l;
        if (!l.startsWith(pad))
          fail(`${u.spec.name}: line with less indentation: ${l.trim()}`);
        return l.slice(by);
      })
      .join('\n');
  };

  const header = (purpose: string) =>
    [
      '/**',
      ...purpose.split('\n').map((l) => ` * ${l}`),
      ' *',
      ` * Split out of ${step.component} (${step.source}) by`,
      ' * scripts/split/split-component.ts (docs/refactor-split-plan.md).',
      ' */',
    ].join('\n');

  const list = (names: string[], indent: string): string =>
    names.map((n) => `${indent}  ${n},\n`).join('');

  const hookOf = (as: string): HookSpec => {
    const u = units.find((x) => x.spec.kind === 'hook' && x.spec.as === as);
    if (!u) return fail(`no hook in this step returns ${as}`);
    return u.spec as HookSpec;
  };

  // --- new files ---------------------------------------------------------------
  const files = new Map<string, string>();
  const edits: { range: Range; to: string }[] = [];
  const lineStartOf = (pos: number) => text.lastIndexOf('\n', pos - 1) + 1;

  for (const u of units) {
    const spec = u.spec;
    if (spec.kind === 'hook') {
      const ret = returnsOf.get(u) as string[];
      const ctxTypes = spec.ctx.map((n) => {
        const use = uses.find((x) => x.name === n && x.by === u);
        const s = stmts.find((x) => boundNames(x).includes(n));
        let id: ts.Node | undefined;
        const seek = (m: ts.Node) => {
          if (
            !id &&
            ts.isIdentifier(m) &&
            m.text === n &&
            (ts.isBindingElement(m.parent) ||
              ts.isVariableDeclaration(m.parent)) &&
            m.parent.name === m
          )
            id = m;
          ts.forEachChild(m, seek);
        };
        if (s) seek(s);
        else fn.parameters.forEach(seek);
        if (!use || !id) return fail(`${spec.name}: cannot type ${n}`);
        const t = checker.typeToString(
          checker.getTypeAtLocation(id),
          fn,
          ts.TypeFormatFlags.NoTruncation |
            ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope,
        );
        return `  ${n}: ${t};\n`;
      });
      const ctxName = `${spec.name.replace(/^use/, '')}Context`;
      const ctxDecl = spec.ctx.length
        ? `${await format(
            `/** What the hook reads from ${step.component}, as values of the current render. */\ninterface ${ctxName} {\n${ctxTypes.join('')}}\n`,
          )}\n`
        : '';
      // One line when it fits Prettier's 80 columns, else one name per line.
      const ctxLine = `{ ${spec.ctx.join(', ')} }: ${ctxName}`;
      const ctxParam = !spec.ctx.length
        ? ''
        : `export const ${spec.name} = (${ctxLine}) => {`.length <= 80
          ? ctxLine
          : `{\n${list(spec.ctx, '')}}: ${ctxName}`;
      const mount = spec.mount
        ? `\n  useEffect(() => {\n${joined(u.slices, spec)}  }, []);\n`
        : '';
      const imports = importsFor(u, spec.typeImports ?? []).split('\n');
      if (spec.mount && !imports.some((l) => /\buseEffect\b/.test(l))) {
        const i = imports.findIndex((l) => /from 'react';$/.test(l));
        if (i === -1) imports.unshift(`import { useEffect } from 'react';`);
        else
          imports[i] = imports[i].replace(
            /\{ (.*) \}/,
            (_m, names) =>
              `{ ${`${names}, useEffect`.split(', ').sort().join(', ')} }`,
          );
      }
      files.set(
        spec.file,
        `${header(spec.purpose)}\n${await format(imports.join('\n'))}\n${ctxDecl}export const ${spec.name} = (${ctxParam}) => {\n${joined(u.statements, spec)}${mount}${
          ret.length ? `\n  return {\n${list(ret, '  ')}  };\n` : ''
        }};\n`,
      );
      const at = cutRange(text, find(spec.before))[0];
      const rest = readByRest.get(u) as string[];
      const viewed = units.some(
        (v) => v.spec.kind === 'view' && v.spec.from.includes(spec.as),
      );
      const call = `${spec.name}(${spec.ctx.length ? `{ ${spec.ctx.join(', ')} }` : ''})`;
      const lines = viewed
        ? `  const ${spec.as} = ${call};\n${
            rest.length ? `  const { ${rest.join(', ')} } = ${spec.as};\n` : ''
          }`
        : ret.length
          ? `  const { ${rest.join(', ')} } = ${call};\n`
          : `  ${call};\n`;
      edits.push({
        range: [at, at],
        to: `${await formatBody(lines)}${spec.blankAfter ? '\n' : ''}`,
      });
      report.push(
        `  ${spec.file}: ${spec.name}(${spec.ctx.join(', ')}) ← ${u.statements.length} statements, ${u.slices.length} mount slices; returns ${ret.length}, the component still reads ${rest.join(', ') || 'none'}`,
      );
    } else {
      const reads = readsOf(u);
      const spread = spec.from.map(hookOf);
      const fromHooks = (n: string) =>
        uses.some(
          (x) =>
            x.name === n &&
            x.by === u &&
            x.from?.spec.kind === 'hook' &&
            spread.includes(x.from.spec),
        );
      const own = Object.keys(spec.props);
      const missing = reads.filter((n) => !fromHooks(n) && !own.includes(n));
      const unused = own.filter((n) => !reads.includes(n) || fromHooks(n));
      if (missing.length) fail(`${spec.name} reads ${missing.join(', ')}`);
      if (unused.length)
        fail(`${spec.name}: props list ${unused.join(', ')}, not read`);
      const dir = path.dirname(spec.file);
      const hookImports = spread.map((h) => {
        let p = path.relative(dir, h.file).replace(/\.tsx?$/, '');
        if (!p.startsWith('.')) p = `./${p}`;
        return `import type { ${h.name} } from '${p}';`;
      });
      const ownType = own.length
        ? `{\n${own.map((n) => `  ${n}: ${spec.props[n]};\n`).join('')}}`
        : '';
      const type =
        [...spread.map((h) => `ReturnType<typeof ${h.name}>`), ownType]
          .filter(Boolean)
          .join(' & ') || '';
      const handlers = joined(u.statements, spec);
      const params = declOrder(reads);
      files.set(
        spec.file,
        `${header(spec.purpose)}\n${await format(importsFor(u, [...hookImports, ...(spec.typeImports ?? [])]))}\n${
          type ? `${await format(`type Props = ${type};`)}\n` : ''
        }export const ${spec.name} = (${
          params.length ? `{\n${list(params, '')}}: Props` : ''
        }) => {\n${handlers}${handlers ? '\n' : ''}  return (\n${dedented(u, 4)}\n  );\n};\n`,
      );
      const target = (u.jsxContainer ?? u.jsx) as ts.Node;
      const attrs = [
        ...spread.map((h) => `{...${h.as}}`),
        ...own.map((n) => `${n}={${n}}`),
      ];
      const oneLine = `<${spec.name}${attrs.map((a) => ` ${a}`).join('')} />`;
      const ind = ' '.repeat(
        (/^ */.exec(text.slice(lineStartOf(target.getStart()))) as string[])[0]
          .length,
      );
      let to = oneLine;
      if (ind.length + oneLine.length > 78 || attrs.length > 3)
        to = u.jsxContainer
          ? `(\n${ind}  <${spec.name}\n${attrs.map((a) => `${ind}    ${a}\n`).join('')}${ind}  />\n${ind})`
          : `<${spec.name}\n${attrs.map((a) => `${ind}  ${a}\n`).join('')}${ind}/>`;
      edits.push({ range: [target.getStart(), target.end], to });
      report.push(
        `  ${spec.file}: ${spec.name} ← 1 element, ${u.statements.length} handlers; reads ${reads.length} (${own.length} besides ${spec.from.join(', ') || 'no hook'})`,
      );
    }
    for (const s of u.statements)
      edits.push({ range: cutRange(text, s), to: '' });
  }

  // Mount slices: cut them; an effect left empty goes away as a whole.
  const effects = new Map<ts.Block, ts.Statement[]>();
  for (const u of units)
    for (const s of u.slices) {
      const b = s.parent as ts.Block;
      effects.set(b, [...(effects.get(b) ?? []), s]);
    }
  effects.forEach((cut, b) => {
    if (cut.length === b.statements.length) {
      let s: ts.Node = b;
      while (s.parent !== body) s = s.parent;
      edits.push({ range: cutRange(text, s), to: '' });
      report.push(
        '  a mount-once effect of the component is empty and removed',
      );
    } else
      for (const s of cut) edits.push({ range: cutRange(text, s), to: '' });
  });

  // --- the component's file -----------------------------------------------------
  let out = text;
  // Descending; at one position the insertion (empty range) is applied last,
  // so the call lands before whatever was there.
  edits.reverse(); // calls inserted at one place keep the order of the units
  edits.sort((a, b) => b.range[0] - a.range[0] || b.range[1] - a.range[1]);
  for (const e of edits) {
    let left = out.slice(0, e.range[0]);
    const right = out.slice(e.range[1]);
    // A removed statement takes one of the two blank lines around it along.
    if (
      !e.to &&
      e.range[1] > e.range[0] &&
      /\n\n$/.test(left) &&
      /^\n/.test(right)
    )
      left = left.slice(0, -1);
    out = left + e.to + right;
  }
  out = tidyImports(out, text, step, files);
  files.set(step.source, out);

  return { files, report };
};

/** Drop imports the component's file no longer uses; import the new modules. */
const tidyImports = (
  out: string,
  before: string,
  step: Step,
  files: Map<string, string>,
): string => {
  const parse = (t: string) =>
    ts.createSourceFile(
      step.source,
      t,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
  const used = (t: string) => {
    const ids = new Set<string>();
    const walk = (n: ts.Node) => {
      if (ts.isImportDeclaration(n)) return;
      if (ts.isIdentifier(n)) ids.add(n.text);
      ts.forEachChild(n, walk);
    };
    walk(parse(t));
    return ids;
  };
  const was = used(before);
  const now = used(out);
  const gone = (n: string) => was.has(n) && !now.has(n);
  let text = out;
  const imports = parse(text).statements.filter(ts.isImportDeclaration);
  for (const s of [...imports].reverse()) {
    const c = s.importClause;
    if (!c) continue;
    const nb = c.namedBindings;
    const named = nb && ts.isNamedImports(nb) ? [...nb.elements] : [];
    const keep = named.filter((e) => !gone(e.name.text));
    const def = c.name && !gone(c.name.text) ? c.name.text : '';
    if (nb && ts.isNamespaceImport(nb)) continue;
    if (keep.length === named.length && (!c.name || def)) continue;
    const nl = text.indexOf('\n', s.end);
    const spec = s.moduleSpecifier.getText();
    const type = c.isTypeOnly ? 'type ' : '';
    const multi = /\{\n/.test(s.getText());
    const names = !keep.length
      ? ''
      : multi && keep.length > 2
        ? `{\n${keep.map((e) => `  ${e.getText()},\n`).join('')}}`
        : `{ ${keep.map((e) => e.getText()).join(', ')} }`;
    const clause = [def, names].filter(Boolean).join(', ');
    text =
      text.slice(0, s.getStart()) +
      (clause ? `import ${type}${clause} from ${spec};\n` : '') +
      text.slice(nl + 1);
  }
  const last = parse(text).statements.filter(ts.isImportDeclaration).pop();
  if (!last) return fail('no imports left');
  const at = text.indexOf('\n', last.end) + 1;
  const lines = step.units
    .filter((u) => files.has(u.file))
    .map((u) => {
      let p = path
        .relative(path.dirname(step.source), u.file)
        .replace(/\.tsx?$/, '');
      if (!p.startsWith('.')) p = `./${p}`;
      return `import { ${u.name} } from '${p}';\n`;
    });
  return text.slice(0, at) + lines.join('') + text.slice(at);
};

const main = async () => {
  const root = path.resolve(__dirname, '../..');
  const [name, flag, ref, result, ...extra] = process.argv.slice(2);
  const step = STEPS[name];
  if (
    !step ||
    extra.length ||
    !(
      (flag === undefined && !ref) ||
      (flag === '--check' && !ref) ||
      (flag === '--verify' && ref)
    )
  )
    fail(
      `usage: split-component <${Object.keys(STEPS).join('|')}> [--check | --verify <ref> [<result>]]`,
    );
  const verify = flag === '--verify';
  const show = (commit: string, file: string): string =>
    execFileSync('git', ['-C', root, 'show', `${commit}:${file}`], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const text = verify
    ? show(ref, step.source)
    : fs.readFileSync(path.join(root, step.source), 'utf8');
  const { files, report } = await generate(root, step, text);
  console.log(`${name}: ${step.source}`);
  report.forEach((l) => console.log(l));
  const count = (t: string) => t.split('\n').length - 1;
  console.log(
    `  ${step.source}: ${count(text)} → ${count(files.get(step.source) as string)} lines`,
  );
  let bad = 0;
  files.forEach((content, file) => {
    const abs = path.join(root, file);
    if (verify) {
      let current = '';
      try {
        current = result ? show(result, file) : fs.readFileSync(abs, 'utf8');
      } catch {
        // A missing file differs.
      }
      const same = current === content;
      if (!same) bad++;
      console.log(`  ${same ? 'same   ' : 'DIFFERS'} ${file}`);
    } else if (file !== step.source && fs.existsSync(abs))
      fail(`${file} exists already`);
  });
  if (verify) {
    console.log(`verify against ${ref}: ${bad ? 'NO' : 'yes'}`);
    process.exitCode = bad ? 2 : 0;
    return;
  }
  if (flag === '--check') return;
  files.forEach((content, file) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  });
};

main().catch((e) => {
  if (!(e instanceof Refusal)) throw e;
  console.error(`refused: ${e.message}`);
  process.exitCode = 2;
});
