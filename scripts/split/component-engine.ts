/**
 * The engine behind phases 3 to 6 of the switcher split
 * (docs/refactor-split-plan.md §5.2): it moves code that lives INSIDE
 * `SwitcherApp` — statements, JSX and the mount-once effect's body — into
 * modules under `src/switcher/`. What moves where is listed in
 * `switcher-passes.ts`; `split-switcher-ui.ts` is the command.
 *
 * What a unit may do, and what the engine checks:
 *  - The moved code is the original text, with one uniform indentation taken
 *    off (a multi-line template literal refuses, since its indentation is
 *    part of its value; the tokens are compared as well).
 *  - Everything the moved code reads from the component is found with the
 *    TypeScript checker, not listed by hand, and arrives as a property of one
 *    typed parameter: a component's `props`, a hook's or function's `ctx`.
 *    No default values: a missing one is a type error. State values are the
 *    same render's; refs and setters are the same objects.
 *  - A moved write to a component binding refuses.
 *  - `useEffect` / `useLayoutEffect` keep their order across the whole
 *    component: following the calls into the new hooks must meet the effects
 *    in the original order. `useState` / `useRef` have no order of their own
 *    beyond being called unconditionally, so a hook may gather them.
 *  - The written source must be exactly the original with each range replaced
 *    by its generated call; `--verify <ref>` re-derives all of it from <ref>.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

import { pruneImports, usedIdentifiers } from './prune-imports';
import { withoutImports } from './strip-imports';

export const SOURCE = 'src/switcher-ui.tsx';
const COMPONENT = 'SwitcherApp';

interface UnitBase {
  /** New module, relative to the checkout root. Units may share one. */
  file: string;
  /** The exported component, hook or function. */
  name: string;
  /** One sentence for the function's doc comment. */
  doc: string;
  /** Type text for a captured name, where the inferred one reads badly. */
  types?: Record<string, string>;
}

/** JSX (or an immediately called arrow in JSX) that becomes a component. */
export interface JsxUnit extends UnitBase {
  kind: 'jsx';
  /**
   * Which node: `guard` is the text left of `&&`, and the unit is what stands
   * right of it; `at` is the text a JSX element or a called arrow starts with
   * (whitespace runs count as one space). Exactly one node must match.
   */
  guard?: string;
  at?: string;
  /**
   * Pass the component's own bindings as one object, built once per render
   * right before SwitcherApp's `return`, under this name. Names bound in a
   * callback around the JSX (a row and its index) stay separate props.
   */
  contextVar?: string;
}

/** Statements of SwitcherApp that become the body of a hook or function. */
export interface StatementsUnit extends UnitBase {
  kind: 'statements';
  /**
   * Inclusive ranges, each `[first, last]`. A statement is named by a name it
   * binds, or `text:…` by a piece of its text that only it has.
   */
  ranges: [string, string][];
  /** Which range the call replaces (default: the first). */
  callAt?: number;
  /** Statements in a range that stay in the component, in place. */
  stays?: string[];
  /** Type aliases in a range that become exported types of the module. */
  hoist?: string[];
  /** Returned although the component does not read them (for tests). */
  alsoReturn?: string[];
}

/** The rest of an effect's body, after the statements that stay. */
export interface EffectBodyUnit extends UnitBase {
  kind: 'effect-body';
  /** Text only this effect has. */
  effect: string;
  /** How many of its statements stay in the component. */
  keepFirst: number;
}

export type Unit = JsxUnit | StatementsUnit | EffectBodyUnit;

export interface Pass {
  name: string;
  /** Doc-comment sentence per new module. */
  modules: Record<string, string>;
  /** Exported types written by hand at the top of a module, for `types`. */
  declare?: Record<string, string>;
  units: Unit[];
}

export class Refusal extends Error {}
export const fail = (msg: string): never => {
  throw new Refusal(msg);
};

// --- reading the source ----------------------------------------------------

interface Ctx {
  root: string;
  program: ts.Program;
  checker: ts.TypeChecker;
  sf: ts.SourceFile;
  text: string;
  app: ts.FunctionDeclaration;
  body: ts.Block;
}

const load = (root: string, text: string): Ctx => {
  const cfgPath = path.join(root, 'tsconfig.json');
  const cfg = ts.parseJsonConfigFileContent(
    ts.readConfigFile(cfgPath, ts.sys.readFile).config,
    ts.sys,
    root,
  );
  const srcPath = path.join(root, SOURCE);
  const host = ts.createCompilerHost(cfg.options, true);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, lang, ...rest) =>
    path.resolve(name) === srcPath
      ? ts.createSourceFile(name, text, lang, true, ts.ScriptKind.TSX)
      : read(name, lang, ...rest);
  const program = ts.createProgram(cfg.fileNames, cfg.options, host);
  const sf = program.getSourceFile(srcPath);
  if (!sf) return fail(`${SOURCE} is not in the program`);
  const apps = sf.statements.filter(
    (s): s is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(s) && s.name?.text === COMPONENT,
  );
  if (apps.length !== 1 || !apps[0].body) fail(`${COMPONENT} not found once`);
  const checker = program.getTypeChecker();
  return {
    root,
    program,
    checker,
    sf,
    text,
    app: apps[0],
    body: apps[0].body!,
  };
};

const namesOf = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((e) =>
        ts.isBindingElement(e) ? namesOf(e.name) : [],
      );

const boundNames = (s: ts.Statement): string[] => {
  if (ts.isVariableStatement(s))
    return s.declarationList.declarations.flatMap((d) => namesOf(d.name));
  if ((ts.isFunctionDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name)
    return [s.name.text];
  return [];
};

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

const lineOf = (n: ts.Node) =>
  ts.getLineAndCharacterOfPosition(n.getSourceFile(), n.getStart()).line + 1;

/** Start of the node, or of the comments attached to it (no blank line between). */
const startWithComments = (text: string, n: ts.Node): number => {
  let from = n.getStart();
  // Only comments on lines of their own. The rest of a line that opens the
  // expression (`&& ( // …`) belongs to what is around the node.
  const comments = ts.getLeadingCommentRanges(text, n.getFullStart()) ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    if (/\n[ \t]*\n/.test(text.slice(comments[i].end, from))) break;
    from = comments[i].pos;
  }
  return from;
};

/** Whole lines of a statement with its comments; other code on them refuses. */
const statementLines = (text: string, s: ts.Statement): [number, number] => {
  const from = startWithComments(text, s);
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  let end = s.getEnd();
  const trailing = ts.getTrailingCommentRanges(text, end) ?? [];
  if (trailing.length) end = trailing[trailing.length - 1].end;
  const nl = text.indexOf('\n', end);
  const lineEnd = nl === -1 ? text.length : nl;
  if (
    /\S/.test(text.slice(lineStart, from)) ||
    /\S/.test(text.slice(end, lineEnd))
  )
    fail(`line ${lineOf(s)}: other code shares a line with a moved statement`);
  return [lineStart, lineEnd + (nl === -1 ? 0 : 1)];
};

const findStatement = (stmts: readonly ts.Statement[], sel: string): number => {
  const hits = stmts
    .map((s, i) => {
      const hit = sel.startsWith('text:')
        ? squash(s.getText()).includes(squash(sel.slice(5)))
        : boundNames(s).includes(sel);
      return hit ? i : -1;
    })
    .filter((i) => i >= 0);
  if (hits.length !== 1)
    fail(`${sel}: matches ${hits.length} statements of ${COMPONENT}, not 1`);
  return hits[0];
};

/** `(() => { … })()` — the arrow, or null. */
const calledArrow = (n: ts.Node): ts.ArrowFunction | null => {
  if (!ts.isCallExpression(n) || n.arguments.length) return null;
  const f = ts.isParenthesizedExpression(n.expression)
    ? n.expression.expression
    : n.expression;
  return ts.isArrowFunction(f) && !f.parameters.length ? f : null;
};

const isJsx = (n: ts.Node) =>
  ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

const findJsx = (c: Ctx, u: JsxUnit): ts.Node => {
  const hits: ts.Node[] = [];
  const walk = (n: ts.Node) => {
    if (
      u.guard !== undefined &&
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      squash(n.left.getText()) === squash(u.guard)
    ) {
      let r: ts.Node = n.right;
      while (ts.isParenthesizedExpression(r)) r = r.expression;
      if (isJsx(r) || calledArrow(r)) hits.push(r);
    }
    if (
      u.at !== undefined &&
      (isJsx(n) || calledArrow(n)) &&
      squash(n.getText()).startsWith(squash(u.at))
    )
      hits.push(n);
    ts.forEachChild(n, walk);
  };
  walk(c.body);
  if (hits.length !== 1)
    fail(`${u.name}: ${hits.length} nodes match its selector, not 1`);
  return hits[0];
};

// --- what a piece of code reads --------------------------------------------

interface Reads {
  /** Names bound in SwitcherApp outside the moved code; true: a statement of its body binds it. */
  captured: Map<string, boolean>;
  /** Imports of the source file the code uses. */
  imports: Set<string>;
}

const inside = (n: ts.Node, nodes: readonly ts.Node[]) =>
  nodes.some(
    (m) =>
      n.getSourceFile() === m.getSourceFile() &&
      n.pos >= m.pos &&
      n.end <= m.end,
  );

/** Is `n` written: `n = …`, `n++`, or a target inside `[n] = …` / `({ n } = …)`? */
const isWrite = (n: ts.Node): boolean => {
  const p = n.parent;
  if (ts.isBinaryExpression(p) && p.left === n)
    return (
      p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      p.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p))
    return (
      p.operator === ts.SyntaxKind.PlusPlusToken ||
      p.operator === ts.SyntaxKind.MinusMinusToken
    );
  if (ts.isForInStatement(p) || ts.isForOfStatement(p))
    return p.initializer === n;
  if (
    ts.isParenthesizedExpression(p) ||
    ts.isArrayLiteralExpression(p) ||
    ts.isObjectLiteralExpression(p) ||
    ts.isShorthandPropertyAssignment(p) ||
    ts.isSpreadElement(p) ||
    ts.isSpreadAssignment(p) ||
    (ts.isPropertyAssignment(p) && p.initializer === n)
  )
    return isWrite(p);
  return false;
};

const readsOf = (
  c: Ctx,
  who: string,
  nodes: readonly ts.Node[],
  localTypes: Set<string>,
): Reads => {
  const captured = new Map<string, boolean>();
  const imports = new Set<string>();
  const topLevel = new Set(c.body.statements.flatMap(boundNames));
  const visit = (id: ts.Identifier) => {
    let sym: ts.Symbol | undefined;
    if (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id)
      sym = c.checker.getShorthandAssignmentValueSymbol(id.parent);
    else sym = c.checker.getSymbolAtLocation(id);
    for (const d of sym?.declarations ?? []) {
      if (d.getSourceFile() !== c.sf || inside(d, nodes)) continue;
      // A property of an object type or literal is not a binding.
      if (
        ts.isPropertyAssignment(d) ||
        ts.isPropertySignature(d) ||
        ts.isShorthandPropertyAssignment(d) ||
        ts.isMethodSignature(d) ||
        ts.isJsxAttribute(d)
      )
        continue;
      if (
        ts.isImportSpecifier(d) ||
        ts.isImportClause(d) ||
        ts.isNamespaceImport(d)
      ) {
        imports.add(id.text);
      } else if (inside(d, [c.app])) {
        if (ts.isTypeAliasDeclaration(d)) {
          if (!localTypes.has(id.text))
            fail(`${who}: uses the type ${id.text}, declared in ${COMPONENT}`);
          continue;
        }
        if (isWrite(id))
          fail(`${who}: assigns to ${id.text} (line ${lineOf(id)})`);
        const top =
          c.body.statements.some(
            (s) =>
              (ts.isVariableStatement(s) &&
                inside(
                  d,
                  s.declarationList.declarations.map((x) => x.name),
                )) ||
              s === d,
          ) ||
          (ts.isVariableDeclaration(d) &&
            c.body.statements.includes(d.parent.parent as ts.Statement));
        if (top !== topLevel.has(id.text) && top)
          fail(`${who}: cannot place ${id.text}`);
        captured.set(id.text, top);
      } else {
        fail(
          `${who}: reads ${id.text}, which stays at the top level of ${SOURCE}`,
        );
      }
    }
  };
  const walk = (n: ts.Node) => {
    if (ts.isIdentifier(n)) visit(n);
    ts.forEachChild(n, walk);
  };
  nodes.forEach(walk);
  return { captured, imports };
};

/** The type of a captured name, as text, and the names that text uses. */
const typeTextOf = (c: Ctx, u: Unit, name: string, at: ts.Node): string => {
  const given = u.types?.[name];
  if (given) return given;
  const sym = c.checker
    .getSymbolsInScope(at, ts.SymbolFlags.Value)
    .find(
      (s) => s.name === name && s.declarations?.some((d) => inside(d, [c.app])),
    );
  if (!sym) return fail(`${u.name}: ${name} is not in scope where it is read`);
  const d = sym.declarations![0];
  const t = c.checker.getTypeOfSymbolAtLocation(sym, d);
  return c.checker.typeToString(
    t,
    undefined,
    ts.TypeFormatFlags.NoTruncation |
      ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
      ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType |
      ts.TypeFormatFlags.WriteArrowStyleSignature,
  );
};

// --- text ------------------------------------------------------------------

const indentOf = (line: string) => /^ */.exec(line)![0].length;

/** Take `by` spaces off every line; refuses a line that has fewer. */
const shift = (block: string, by: number, who: string): string =>
  block
    .split('\n')
    .map((l) => {
      if (!l.trim()) return '';
      if (by > 0 && indentOf(l) < by)
        fail(
          `${who}: a moved line is indented less than its block: ${l.trim()}`,
        );
      return by >= 0 ? l.slice(by) : ' '.repeat(-by) + l;
    })
    .join('\n');

/** Tokens of a node, with JSX text's line breaks folded as JSX itself does. */
const tokensOf = (n: ts.Node, sf: ts.SourceFile): string[] => {
  const out: string[] = [];
  const walk = (m: ts.Node) => {
    if (ts.isJsxText(m)) out.push(m.text.replace(/\s*\n\s*/g, '\n'));
    else {
      const kids = m.getChildren(sf);
      if (kids.length) kids.forEach(walk);
      else out.push(m.getText(sf));
    }
  };
  walk(n);
  return out;
};

const refuseMultilineTemplates = (nodes: readonly ts.Node[], who: string) => {
  const walk = (n: ts.Node) => {
    if (
      (ts.isTemplateExpression(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isStringLiteral(n)) &&
      /\n/.test(n.getText()) &&
      // A template whose only line breaks are inside its ${…} is code.
      (!ts.isTemplateExpression(n) ||
        [n.head, ...n.templateSpans.map((s) => s.literal)].some((l) =>
          /\n/.test(l.getText()),
        ))
    )
      fail(
        `${who}: line ${lineOf(n)} has a multi-line string; its indentation is its value`,
      );
    ts.forEachChild(n, walk);
  };
  nodes.forEach(walk);
};

const prettier = async (root: string, code: string, file: string) => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const p = require('prettier');
  const cfg = (await p.resolveConfig(path.join(root, SOURCE))) ?? {};
  return (await p.format(code, {
    ...cfg,
    parser: 'typescript',
    filepath: file,
  })) as string;
};

// --- planning --------------------------------------------------------------

interface Planned {
  unit: Unit;
  /** Ranges cut from the source, and what stands there instead. */
  cuts: { range: [number, number]; text: string }[];
  /** The context object to build before SwitcherApp's return, if any. */
  beforeReturn: string;
  /** Moved text, dedented to stand in the new function. */
  moved: string;
  hoisted: string;
  captured: [string, boolean][];
  typeTexts: Record<string, string>;
  returns: string[];
  imports: Set<string>;
  effects: number[];
  callPos: number;
}

const pascal = (s: string) => s[0].toUpperCase() + s.slice(1);
const paramType = (u: Unit) =>
  `${pascal(u.name)}${u.kind === 'jsx' ? 'Props' : 'Context'}`;
const contextType = (u: Unit) => `${pascal(u.name)}Context`;

const isEffect = (s: ts.Statement): boolean =>
  ts.isExpressionStatement(s) &&
  ts.isCallExpression(s.expression) &&
  ['useEffect', 'useLayoutEffect'].includes(s.expression.expression.getText());

const planJsx = async (c: Ctx, u: JsxUnit): Promise<Planned> => {
  let node = findJsx(c, u);
  const arrow = calledArrow(node);
  refuseMultilineTemplates([node], u.name);
  const { captured, imports } = readsOf(c, u.name, [node], new Set());
  const names = [...captured];
  const typeTexts: Record<string, string> = {};
  for (const [n] of names) typeTexts[n] = typeTextOf(c, u, n, node);

  let moved: string;
  let range: [number, number];
  if (arrow) {
    if (!ts.isBlock(arrow.body))
      return fail(`${u.name}: its arrow has no block`);
    const stmts = arrow.body.statements;
    const from = statementLines(c.text, stmts[0])[0];
    const to = statementLines(c.text, stmts[stmts.length - 1])[1];
    const block = c.text.slice(from, to);
    moved = shift(
      block,
      indentOf(block.split('\n').find((l) => l.trim())!) - 2,
      u.name,
    );
    // `{(() => …)()}` as a child: the braces go with it.
    if (
      ts.isJsxExpression(node.parent) &&
      !ts.isJsxAttribute(node.parent.parent) &&
      node.parent.expression === node
    )
      node = node.parent;
    range = [node.getStart(), node.getEnd()];
  } else {
    const from = startWithComments(c.text, node);
    const lineStart = c.text.lastIndexOf('\n', from - 1) + 1;
    if (/\S/.test(c.text.slice(lineStart, from)))
      fail(`${u.name}: its JSX does not start a line (line ${lineOf(node)})`);
    const block = c.text.slice(lineStart, node.getEnd());
    moved = `${shift(block, indentOf(block) - 4, u.name)}\n`;
    range = [from, node.getEnd()];
  }

  const attrs = names
    .filter(([, top]) => !u.contextVar || !top)
    .map(([n]) => `${n}={${n}}`);
  if (u.contextVar) attrs.push(`ctx={${u.contextVar}}`);
  const lineStart = c.text.lastIndexOf('\n', range[0] - 1) + 1;
  const pad = indentOf(c.text.slice(lineStart));
  const startsLine = !/\S/.test(c.text.slice(lineStart, range[0]));
  const wrap = !startsLine;
  const at = wrap ? pad + 2 : pad;
  const one = `<${u.name}${attrs.map((a) => ` ${a}`).join('')} />`;
  const call =
    at + one.length <= 80
      ? one
      : `<${u.name}\n${attrs.map((a) => `${' '.repeat(at + 2)}${a}\n`).join('')}${' '.repeat(at)}/>`;
  const text = wrap ? `(\n${' '.repeat(at)}${call}\n${' '.repeat(pad)})` : call;
  const ctxNames = names.filter(([, top]) => top).map(([n]) => n);
  const beforeReturn = u.contextVar
    ? `  const ${u.contextVar}: ${contextType(u)} = {\n${ctxNames.map((n) => `    ${n},\n`).join('')}  };\n`
    : '';
  if (
    u.contextVar &&
    c.body.statements.some((s) => boundNames(s).includes(u.contextVar!))
  )
    fail(`${u.name}: ${u.contextVar} is already bound in ${COMPONENT}`);
  return {
    unit: u,
    cuts: [{ range, text }],
    beforeReturn,
    moved,
    hoisted: '',
    captured: names,
    typeTexts,
    returns: [],
    imports,
    effects: [],
    callPos: -1,
  };
};

/** Names among `candidates` that code outside `moved` reads. */
const readOutside = (
  c: Ctx,
  candidates: Set<string>,
  moved: readonly ts.Node[],
): Set<string> => {
  const out = new Set<string>();
  const walk = (n: ts.Node) => {
    if (moved.includes(n)) return;
    if (ts.isIdentifier(n) && candidates.has(n.text)) {
      const sym =
        ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n
          ? c.checker.getShorthandAssignmentValueSymbol(n.parent)
          : c.checker.getSymbolAtLocation(n);
      if (sym?.declarations?.some((d) => inside(d, moved))) out.add(n.text);
    }
    ts.forEachChild(n, walk);
  };
  walk(c.body);
  return out;
};

const callOf = async (
  c: Ctx,
  receive: string,
  u: Unit,
  names: string[],
  pad: number,
): Promise<string> => {
  const code = await prettier(
    c.root,
    `async function _() {\n${receive}${u.name}(${names.length ? `{ ${names.join(', ')} }` : ''});\n}\n`,
    SOURCE,
  );
  return `${shift(code.split('\n').slice(1, -2).join('\n'), 2 - pad, u.name)}\n`;
};

const planStatements = async (c: Ctx, u: StatementsUnit): Promise<Planned> => {
  const stmts = c.body.statements;
  const groups = u.ranges.map(([a, b]) => {
    const i0 = findStatement(stmts, a);
    const i1 = findStatement(stmts, b);
    if (i1 < i0) fail(`${u.name}: ${b} comes before ${a}`);
    return stmts.slice(i0, i1 + 1);
  });
  for (let i = 1; i < groups.length; i++)
    if (groups[i][0].pos < groups[i - 1][groups[i - 1].length - 1].end)
      fail(`${u.name}: its ranges overlap or are out of order`);
  const all = groups.flat();
  const pick = (sel: string) => all[findStatement(all, sel)];
  const stays = new Set((u.stays ?? []).map(pick));
  const hoist = new Set((u.hoist ?? []).map(pick));
  const moved = all.filter((s) => !stays.has(s));
  refuseMultilineTemplates(moved, u.name);
  const { captured, imports } = readsOf(
    c,
    u.name,
    moved,
    new Set(u.hoist ?? []),
  );
  const names = [...captured];
  const typeTexts: Record<string, string> = {};
  for (const [n] of names) typeTexts[n] = typeTextOf(c, u, n, c.body);
  const bound = new Set(moved.filter((s) => !hoist.has(s)).flatMap(boundNames));
  const outside = readOutside(c, bound, moved);
  for (const n of u.alsoReturn ?? [])
    if (!bound.has(n)) fail(`${u.name}: ${n} is not bound by what it moves`);
  const returns = [...bound].filter(
    (n) => outside.has(n) || u.alsoReturn?.includes(n),
  );

  const callAt = u.callAt ?? 0;
  const cuts: Planned['cuts'] = [];
  const chunks: string[] = [];
  let hoisted = '';
  let callPos = -1;
  for (const [gi, g] of groups.entries()) {
    const range: [number, number] = [
      statementLines(c.text, g[0])[0],
      statementLines(c.text, g[g.length - 1])[1],
    ];
    let block = c.text.slice(...range);
    let kept = '';
    for (const s of [...g].reverse()) {
      if (!stays.has(s) && !hoist.has(s)) continue;
      const [a, b] = statementLines(c.text, s);
      const own = c.text.slice(a, b);
      if (stays.has(s)) kept = own + kept;
      else {
        if (!ts.isTypeAliasDeclaration(s)) fail(`${u.name}: hoists a value`);
        hoisted = `${shift(own, 2, u.name).replace(/^(type )/m, 'export $1')}\n${hoisted}`;
      }
      block = block.slice(0, a - range[0]) + block.slice(b - range[0]);
    }
    chunks.push(block);
    let text = kept;
    if (gi === callAt) {
      callPos = range[0];
      const receive =
        returns.length === 0 ? '' : `const { ${returns.join(', ')} } = `;
      text += await callOf(
        c,
        receive,
        u,
        names.map(([n]) => n),
        2,
      );
    }
    cuts.push({ range, text });
  }
  return {
    unit: u,
    cuts,
    beforeReturn: '',
    moved: chunks.join('\n'),
    hoisted,
    captured: names,
    typeTexts,
    returns,
    imports,
    effects: moved.filter(isEffect).map((s) => s.pos),
    callPos,
  };
};

const planEffectBody = async (c: Ctx, u: EffectBodyUnit): Promise<Planned> => {
  const eff =
    c.body.statements[findStatement(c.body.statements, `text:${u.effect}`)];
  const fn =
    ts.isExpressionStatement(eff) &&
    ts.isCallExpression(eff.expression) &&
    eff.expression.arguments[0];
  if (!fn || !ts.isArrowFunction(fn) || !ts.isBlock(fn.body))
    return fail(`${u.name}: not an effect with a block body`);
  const moved = fn.body.statements.slice(u.keepFirst);
  refuseMultilineTemplates(moved, u.name);
  const { captured, imports } = readsOf(c, u.name, moved, new Set());
  for (const s of fn.body.statements.slice(0, u.keepFirst))
    for (const n of boundNames(s))
      if (captured.has(n))
        fail(`${u.name}: reads ${n}, bound in the part that stays`);
  const names = [...captured];
  const typeTexts: Record<string, string> = {};
  for (const [n] of names) typeTexts[n] = typeTextOf(c, u, n, c.body);
  const range: [number, number] = [
    statementLines(c.text, moved[0])[0],
    statementLines(c.text, moved[moved.length - 1])[1],
  ];
  return {
    unit: u,
    cuts: [
      {
        range,
        text: await callOf(
          c,
          'return ',
          u,
          names.map(([n]) => n),
          4,
        ),
      },
    ],
    beforeReturn: '',
    moved: shift(c.text.slice(...range), 2, u.name),
    hoisted: '',
    captured: names,
    typeTexts,
    returns: [],
    imports,
    effects: [],
    callPos: -1,
  };
};

/** Effects met in the new component, hooks followed, must be in the old order. */
const checkEffectOrder = (c: Ctx, planned: Planned[]) => {
  const movedPos = new Set(planned.flatMap((p) => p.effects));
  const seq: [number, number][] = c.body.statements
    .filter((s) => isEffect(s) && !movedPos.has(s.pos))
    .map((s) => [s.pos, s.pos]);
  for (const p of planned)
    for (const [i, e] of p.effects.entries())
      seq.push([p.callPos + i / 1000, e]);
  seq.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < seq.length; i++)
    if (seq[i][1] < seq[i - 1][1]) {
      const line = (pos: number) =>
        lineOf(c.body.statements.find((s) => s.pos === pos)!);
      fail(
        `effect order changes: the effect at line ${line(seq[i][1])} would run after the one at line ${line(seq[i - 1][1])}`,
      );
    }
};

const plan = async (c: Ctx, pass: Pass): Promise<Planned[]> => {
  const out: Planned[] = [];
  for (const u of pass.units)
    out.push(
      u.kind === 'jsx'
        ? await planJsx(c, u)
        : u.kind === 'statements'
          ? await planStatements(c, u)
          : await planEffectBody(c, u),
    );
  const cuts = out.flatMap((p) =>
    p.cuts.map((x) => ({ ...x, who: p.unit.name })),
  );
  cuts.sort((a, b) => a.range[0] - b.range[0]);
  for (let i = 1; i < cuts.length; i++)
    if (cuts[i].range[0] < cuts[i - 1].range[1])
      fail(
        `${cuts[i].who} overlaps ${cuts[i - 1].who}: put them in two passes`,
      );
  checkEffectOrder(c, out);
  return out;
};

// --- writing ---------------------------------------------------------------

const REACT_TYPES = new Set([
  'Dispatch',
  'SetStateAction',
  'MutableRefObject',
  'RefObject',
  'ReactNode',
  'KeyboardEvent',
  'MouseEvent',
  'SyntheticEvent',
]);

/** Type names a type text refers to. */
const typeNames = (text: string): Set<string> => {
  const sf = ts.createSourceFile(
    't.ts',
    `type _ = ${text};`,
    ts.ScriptTarget.Latest,
    true,
  );
  const out = new Set<string>();
  const walk = (n: ts.Node) => {
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName))
      out.add(n.typeName.text);
    if (ts.isTypeQueryNode(n) && ts.isIdentifier(n.exprName))
      fail(`type text needs a value: ${text}`);
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return out;
};

/** The type texts inside hand-written `export type X = …;` declarations. */
const declaredTypeTexts = (decls: string): string[] =>
  ts
    .createSourceFile('d.ts', decls, ts.ScriptTarget.Latest, true)
    .statements.map((s) =>
      ts.isTypeAliasDeclaration(s)
        ? s.type.getText()
        : ts.isInterfaceDeclaration(s)
          ? `{ ${s.members.map((m) => m.getText()).join(' ')} }`
          : fail(`declare: only types, not ${s.getText()}`),
    );

const rebase = (spec: string, fromFile: string, toFile: string): string => {
  if (!spec.startsWith('.')) return spec;
  const abs = path.posix.join(path.posix.dirname(fromFile), spec);
  const rel = path.posix.relative(path.posix.dirname(toFile), abs);
  return rel.startsWith('.') ? rel : `./${rel}`;
};

interface Imp {
  name: string;
  as: string;
  type: boolean;
  spec: string;
  isDefault: boolean;
}

const sourceImports = (sf: ts.SourceFile): Map<string, Imp> => {
  const out = new Map<string, Imp>();
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause) continue;
    const spec = (s.moduleSpecifier as ts.StringLiteral).text;
    const type = s.importClause.isTypeOnly;
    if (s.importClause.name) {
      const n = s.importClause.name.text;
      out.set(n, { name: n, as: n, type, spec, isDefault: true });
    }
    const nb = s.importClause.namedBindings;
    if (nb && ts.isNamedImports(nb))
      for (const e of nb.elements)
        out.set(e.name.text, {
          name: (e.propertyName ?? e.name).text,
          as: e.name.text,
          type: type || e.isTypeOnly,
          spec,
          isDefault: false,
        });
  }
  return out;
};

/** The module under `src/` that exports the type `name`, by its declaration. */
const declaringModule = (c: Ctx, name: string): string | null => {
  const hits: string[] = [];
  for (const f of c.program.getSourceFiles()) {
    const rel = path.relative(c.root, f.fileName);
    if (!rel.startsWith('src/') || f.isDeclarationFile) continue;
    for (const s of f.statements)
      if (
        (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) &&
        s.name.text === name &&
        s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      )
        hits.push(rel);
  }
  if (hits.length > 1)
    fail(
      `${name} is exported by ${hits.join(' and ')}: name the type in \`types\``,
    );
  return hits[0] ?? null;
};

const isGlobalType = (c: Ctx, name: string): boolean =>
  c.checker
    .getSymbolsInScope(c.sf.endOfFileToken, ts.SymbolFlags.Type)
    .some(
      (s) =>
        s.name === name &&
        s.declarations?.some((d) => d.getSourceFile() !== c.sf) &&
        !s.declarations?.some((d) => ts.isImportSpecifier(d)),
    );

const functionText = (p: Planned): string => {
  const u = p.unit;
  const destructure = (names: string[], from: string): string => {
    if (!names.length) return '';
    const one = `  const { ${names.join(', ')} } = ${from};\n`;
    return one.length <= 81
      ? one
      : `  const {\n${names.map((n) => `    ${n},\n`).join('')}  } = ${from};\n`;
  };
  const names = p.captured.map(([n]) => n);
  const doc = `/** ${u.doc} */\n`;
  if (u.kind === 'jsx') {
    const own = p.captured.filter(([, t]) => !t).map(([n]) => n);
    const top = p.captured.filter(([, t]) => t).map(([n]) => n);
    const head = u.contextVar
      ? destructure([...own, 'ctx'], 'props') + destructure(top, 'ctx')
      : destructure(names, 'props');
    const param = names.length ? `props: ${paramType(u)}` : '';
    // A called arrow's block already returns; an element is returned here.
    const isBlock =
      !/^\s*(<|\/\/|\/\*)/.test(p.moved) || /\n {2}return\b/.test(p.moved);
    const body = isBlock ? p.moved : `  return (\n${p.moved}  );\n`;
    return `${doc}export const ${u.name} = (${param}) => {\n${head}${head ? '\n' : ''}${body}};\n`;
  }
  const head = destructure(names, 'ctx');
  let ret = '';
  if (p.returns.length) {
    const one = `  return { ${p.returns.join(', ')} };\n`;
    ret =
      one.length <= 81
        ? one
        : `  return {\n${p.returns.map((n) => `    ${n},\n`).join('')}  };\n`;
  }
  const param = names.length ? `ctx: ${paramType(u)}` : '';
  return `${doc}export const ${u.name} = (${param}) => {\n${head}${head ? '\n' : ''}${p.moved}${ret}};\n`;
};

const typesText = (p: Planned): string => {
  const u = p.unit;
  const field = ([n]: [string, boolean]) => `  ${n}: ${p.typeTexts[n]};\n`;
  if (!p.captured.length) return p.hoisted;
  const decl = (name: string, doc: string, fields: string) =>
    `/** ${doc} */\nexport interface ${name} {\n${fields}}\n`;
  const from = `What ${u.name} reads from one render of ${COMPONENT}.`;
  if (u.kind === 'jsx' && u.contextVar) {
    const own = p.captured.filter(([, t]) => !t);
    const top = p.captured.filter(([, t]) => t);
    return (
      p.hoisted +
      decl(contextType(u), from, top.map(field).join('')) +
      '\n' +
      decl(
        paramType(u),
        `One of its places, and the context they share.`,
        own.map(field).join('') + `  ctx: ${contextType(u)};\n`,
      )
    );
  }
  return p.hoisted + decl(paramType(u), from, p.captured.map(field).join(''));
};

const header = (purpose: string, pass: Pass) =>
  [
    '/**',
    ...wrapWords(purpose, 75).map((l) => ` * ${l}`),
    ' *',
    ` * Moved out of ${COMPONENT} (${SOURCE}) by`,
    ' * scripts/split/split-switcher-ui.ts',
    ` * (docs/refactor-split-plan.md, ${pass.name}). The moved code is`,
    ' * unchanged; what it used to close over arrives as one typed parameter.',
    ' */',
  ].join('\n');

const wrapWords = (s: string, width: number): string[] => {
  const out = [''];
  for (const w of s.split(' ')) {
    const last = out[out.length - 1];
    if (last && last.length + 1 + w.length > width) out.push(w);
    else out[out.length - 1] = last ? `${last} ${w}` : w;
  }
  return out;
};

/** Text of each new module. */
const moduleTexts = async (
  c: Ctx,
  pass: Pass,
  planned: Planned[],
): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  const src = sourceImports(c.sf);
  for (const file of new Set(planned.map((p) => p.unit.file))) {
    const mine = planned.filter((p) => p.unit.file === file);
    if (!pass.modules[file]) fail(`${file} has no purpose line in the pass`);
    const wanted = new Map<string, Imp>();
    const local = new Set<string>();
    const declared = pass.declare?.[file] ?? '';
    for (const m of declared.matchAll(/^export (?:type|interface) (\w+)/gm))
      local.add(m[1]);
    for (const p of mine) {
      const u = p.unit;
      local.add(u.name).add(paramType(u)).add(contextType(u));
      for (const m of p.hoisted.matchAll(/^export type (\w+)/gm))
        local.add(m[1]);
    }
    for (const p of mine) {
      for (const n of p.imports) {
        const i = src.get(n)!;
        wanted.set(n, { ...i, spec: rebase(i.spec, SOURCE, file) });
      }
      const texts = Object.values(p.typeTexts);
      // The types a hand-written declaration names are imported with them.
      if (p === mine[0]) texts.push(...declaredTypeTexts(declared));
      for (const t of texts)
        for (const n of typeNames(t)) {
          if (wanted.has(n) || local.has(n)) continue;
          const i = src.get(n);
          if (REACT_TYPES.has(n))
            wanted.set(n, {
              name: n,
              as: n,
              type: true,
              spec: 'react',
              isDefault: false,
            });
          else if (i)
            wanted.set(n, {
              ...i,
              type: true,
              spec: rebase(i.spec, SOURCE, file),
            });
          else {
            const mod = declaringModule(c, n);
            if (mod === file) continue;
            if (mod)
              wanted.set(n, {
                name: n,
                as: n,
                type: true,
                isDefault: false,
                spec: rebase(
                  `./${path.posix.relative('src', mod).replace(/\.tsx?$/, '')}`,
                  SOURCE,
                  file,
                ),
              });
            else if (!isGlobalType(c, n))
              fail(`${p.unit.name}: where is the type ${n}?`);
          }
        }
    }
    const lines: string[] = [];
    const specs = [...new Set([...wanted.values()].map((i) => i.spec))];
    const rank = (s: string) =>
      s === 'react' ? 0 : !s.startsWith('.') ? 1 : s.startsWith('..') ? 2 : 3;
    specs.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
    for (const spec of specs)
      for (const type of [false, true]) {
        const is = [...wanted.values()].filter(
          (i) => i.spec === spec && i.type === type,
        );
        if (!is.length) continue;
        const def = is.find((i) => i.isDefault);
        const named = is
          .filter((i) => !i.isDefault)
          .map((i) => (i.name === i.as ? i.name : `${i.name} as ${i.as}`))
          .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        const clause = [def?.as, named.length ? `{ ${named.join(', ')} }` : '']
          .filter(Boolean)
          .join(', ');
        lines.push(`import ${type ? 'type ' : ''}${clause} from '${spec}';`);
      }
    // Only the generated lines go through Prettier; moved code does not.
    const head = await prettier(
      c.root,
      `${header(pass.modules[file], pass)}\n${lines.join('\n')}\n\n${declared ? `${declared.trim()}\n\n` : ''}${mine.map(typesText).join('\n')}`,
      file,
    );
    out.set(file, `${head}\n${mine.map(functionText).join('\n')}`);
  }
  return out;
};

const newSource = (c: Ctx, planned: Planned[]): string => {
  const cuts = planned.flatMap((p) => p.cuts);
  const before = planned
    .map((p) => p.beforeReturn)
    .filter(Boolean)
    .join('');
  if (before) {
    const ret = c.body.statements[c.body.statements.length - 1];
    if (!ts.isReturnStatement(ret))
      fail(`${COMPONENT} does not end in a return`);
    const at = statementLines(c.text, ret)[0];
    cuts.push({ range: [at, at], text: `${before}\n` });
  }
  let out = c.text;
  for (const x of cuts.sort((a, b) => b.range[0] - a.range[0]))
    out = out.slice(0, x.range[0]) + x.text + out.slice(x.range[1]);
  return out;
};

const callImports = (planned: Planned[]): string => {
  const files = [...new Set(planned.map((p) => p.unit.file))];
  return files
    .map((f) => {
      const mine = planned.filter((p) => p.unit.file === f);
      const spec = `./${path.posix.relative('src', f).replace(/\.tsx?$/, '')}`;
      const names = mine.map((p) => p.unit.name);
      for (const p of mine)
        if (p.unit.kind === 'jsx' && p.unit.contextVar)
          names.push(`type ${contextType(p.unit)}`);
      const one = `import { ${names.join(', ')} } from '${spec}';\n`;
      return one.length <= 81
        ? one
        : `import {\n${names.map((n) => `  ${n},\n`).join('')}} from '${spec}';\n`;
    })
    .join('');
};

/** Everything a pass writes, computed from `text` and nothing else. */
const derive = async (root: string, pass: Pass, text: string) => {
  const c = load(root, text);
  const planned = await plan(c, pass);
  const modules = await moduleTexts(c, pass, planned);
  const replaced = newSource(c, planned);
  const was = usedIdentifiers(text);
  const now = usedIdentifiers(replaced);
  const imported = new Set(sourceImports(c.sf).keys());
  const dropped = new Set(
    [...was].filter((n) => !now.has(n) && imported.has(n)),
  );
  let out = pruneImports(replaced, dropped);
  const sf = ts.createSourceFile(
    SOURCE,
    out,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const last = sf.statements.filter(ts.isImportDeclaration).pop()!;
  const at = out.indexOf('\n', last.getEnd()) + 1;
  out = out.slice(0, at) + callImports(planned) + out.slice(at);
  checkTokens(c, planned, modules);
  return { planned, modules, out, dropped };
};

/** The new modules parse, and dedenting changed no token of what moved. */
const checkTokens = (
  c: Ctx,
  planned: Planned[],
  modules: Map<string, string>,
) => {
  for (const [file, text] of modules) {
    const sf = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const bad = (sf as unknown as { parseDiagnostics: ts.Diagnostic[] })
      .parseDiagnostics;
    if (bad.length)
      fail(
        `${file} does not parse: ${ts.flattenDiagnosticMessageText(bad[0].messageText, ' ')}`,
      );
    const all = tokensOf(sf, sf).join('\u0001');
    for (const p of planned) {
      if (p.unit.file !== file) continue;
      for (const n of movedNodes(c, p.unit))
        if (!all.includes(tokensOf(n, c.sf).join('\u0001')))
          fail(`${p.unit.name}: tokens changed (line ${lineOf(n)})`);
    }
  }
};

const movedNodes = (c: Ctx, u: Unit): ts.Node[] => {
  if (u.kind === 'jsx') {
    const n = findJsx(c, u);
    const f = calledArrow(n);
    return f ? [...(f.body as ts.Block).statements] : [n];
  }
  const stmts = c.body.statements;
  if (u.kind === 'effect-body') {
    const e = stmts[
      findStatement(stmts, `text:${u.effect}`)
    ] as ts.ExpressionStatement;
    const f = (e.expression as ts.CallExpression)
      .arguments[0] as ts.ArrowFunction;
    return [...(f.body as ts.Block).statements.slice(u.keepFirst)];
  }
  const skip = [...(u.stays ?? []), ...(u.hoist ?? [])].map(
    (s) => stmts[findStatement(stmts, s)],
  );
  return u.ranges
    .flatMap(([a, b]) =>
      stmts.slice(findStatement(stmts, a), findStatement(stmts, b) + 1),
    )
    .filter((s) => !skip.includes(s));
};

// --- commands --------------------------------------------------------------

const report = (planned: Planned[]) => {
  for (const p of planned)
    console.log(
      `  ${p.unit.name} → ${p.unit.file}: ${p.moved.split('\n').length - 1} lines, reads ${p.captured.length} names${p.returns.length ? `, returns ${p.returns.length}` : ''}${p.effects.length ? `, ${p.effects.length} effects` : ''}`,
    );
};

export const write = async (root: string, pass: Pass, check: boolean) => {
  const srcPath = path.join(root, SOURCE);
  const text = fs.readFileSync(srcPath, 'utf8');
  for (const f of Object.keys(pass.modules))
    if (fs.existsSync(path.join(root, f)))
      fail(`${f} exists: already split, or a half-split tree`);
  const { planned, modules, out, dropped } = await derive(root, pass, text);
  console.log(`${pass.name}:`);
  report(planned);
  if (check) return;
  for (const [f, t] of modules) fs.writeFileSync(path.join(root, f), t);
  fs.writeFileSync(srcPath, out);
  console.log(
    `written; ${SOURCE} ${text.split('\n').length - 1} → ${out.split('\n').length - 1} lines; imports dropped: ${[...dropped].sort().join(', ') || 'none'}`,
  );
};

/**
 * Re-derive the pass from <ref> and compare with the tree: the source outside
 * its import lines, and each module apart from its import lines (later work
 * may need another import there).
 */
export const verify = async (
  root: string,
  pass: Pass,
  ref: string,
  at?: string,
) => {
  const show = (r: string, f: string) =>
    execFileSync('git', ['-C', root, 'show', `${r}:${f}`], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  const now = (f: string) =>
    at ? show(at, f) : fs.readFileSync(path.join(root, f), 'utf8');
  const { planned, modules, out } = await derive(root, pass, show(ref, SOURCE));
  const problems: string[] = [];
  const same = (a: string, b: string, f: string) =>
    withoutImports(a, f) === withoutImports(b, f);
  for (const [f, t] of modules)
    if (!same(t, now(f), f))
      problems.push(`${f} is not the generated head and the original code`);
  if (!same(out, now(SOURCE), SOURCE))
    problems.push(
      `${SOURCE} differs from ${ref} outside its imports and the replaced ranges`,
    );
  console.log(`${pass.name} against ${ref}: ${problems.length ? 'NO' : 'yes'}`);
  report(planned);
  if (problems.length) fail(`verify failed:\n  - ${problems.join('\n  - ')}`);
};
