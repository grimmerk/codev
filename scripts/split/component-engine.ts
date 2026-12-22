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
 *  - A call stands after the declaration of every name it passes.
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
   * With `at`: the unit runs from that child to the one starting with this
   * text, siblings in between included, and is wrapped in a fragment.
   */
  through?: string;
  /**
   * Take the component's own bindings from this context object of the pass
   * instead of one prop each. Names bound in a callback around the JSX (a
   * row and its index) stay separate props.
   */
  context?: string;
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

export interface ContextSpec {
  /** The interface's name, and the module it goes to. */
  type: string;
  file: string;
  /** Type text for a field, where the inferred one reads badly. */
  types?: Record<string, string>;
}

export interface Pass {
  name: string;
  /** Doc-comment sentence per new module. */
  modules: Record<string, string>;
  /** Exported types written by hand at the top of a module, for `types`. */
  declare?: Record<string, string>;
  /**
   * Typed objects, by name, built once per render right before
   * SwitcherApp's `return`: one for all units that name it, so the parts of
   * a row cannot disagree. The name is also the prop that carries it.
   */
  contexts?: Record<string, ContextSpec>;
  /** Type text for a name in every unit of the pass. */
  types?: Record<string, string>;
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
  // The app compiles without strict null checks; the types written into the
  // new modules say where null can be.
  cfg.options.strictNullChecks = true;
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

/** The unit's node, or its first and last with everything in between. */
const findJsx = (c: Ctx, u: JsxUnit): ts.Node[] => {
  const hits: ts.Node[] = [];
  const startsWith = (n: ts.Node, text: string) =>
    squash(n.getText()).startsWith(squash(text));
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
      (isJsx(n) || calledArrow(n) || (u.through && ts.isJsxExpression(n))) &&
      startsWith(n, u.at)
    )
      hits.push(n);
    ts.forEachChild(n, walk);
  };
  walk(c.body);
  if (hits.length !== 1)
    fail(`${u.name}: ${hits.length} nodes match its selector, not 1`);
  if (u.through === undefined) return hits;
  const parent = hits[0].parent;
  if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent))
    return fail(`${u.name}: its first node is not a child of an element`);
  const kids = parent.children;
  const from = kids.findIndex((k) => k === hits[0]);
  const ends = kids.filter((k, i) => i >= from && startsWith(k, u.through!));
  if (ends.length !== 1)
    fail(`${u.name}: ${ends.length} siblings start with its last text, not 1`);
  return kids.slice(from, kids.indexOf(ends[0]) + 1);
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
  /** Parts of `nodes` that another unit of the pass takes. */
  skip: readonly ts.Node[] = [],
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
              (s as ts.Node) === d,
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
    if (skip.includes(n)) return;
    if (ts.isIdentifier(n)) visit(n);
    ts.forEachChild(n, walk);
  };
  nodes.forEach(walk);
  return { captured, imports };
};

/** The type of a captured name, as text, and the names that text uses. */
const typeTextOf = (
  c: Ctx,
  u: { name: string; types?: Record<string, string> },
  name: string,
  at: ts.Node,
): string => {
  // `x: T` given also says what `setX` is.
  const state = /^set([A-Z])(.*)/.exec(name);
  const held = state && u.types?.[state[1].toLowerCase() + state[2]];
  const given =
    u.types?.[name] ?? (held && `Dispatch<SetStateAction<${held}>>`);
  if (given) return given;
  const sym = c.checker
    .getSymbolsInScope(at, ts.SymbolFlags.Value)
    .find(
      (s) => s.name === name && s.declarations?.some((d) => inside(d, [c.app])),
    );
  if (!sym) return fail(`${u.name}: ${name} is not in scope where it is read`);
  const d = sym.declarations![0];
  const t = c.checker.getTypeOfSymbolAtLocation(sym, d);
  const text = c.checker.typeToString(
    t,
    undefined,
    ts.TypeFormatFlags.NoTruncation |
      ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
      ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType |
      ts.TypeFormatFlags.WriteArrowStyleSignature,
  );
  // An optional member may be left out; that says it already.
  return withoutOptionalUndefined(text).replace(
    /\bTimeout\b/g,
    'ReturnType<typeof setTimeout>',
  );
};

/** `a?: X | undefined` → `a?: X`, at any depth. */
const withoutOptionalUndefined = (text: string): string => {
  const head = 'type _ = ';
  const src = `${head}${text};`;
  const sf = ts.createSourceFile('t.ts', src, ts.ScriptTarget.Latest, true);
  const cuts: [number, number][] = [];
  const walk = (n: ts.Node) => {
    if (
      (ts.isPropertySignature(n) || ts.isParameter(n)) &&
      n.questionToken &&
      n.type &&
      ts.isUnionTypeNode(n.type)
    ) {
      const last = n.type.types[n.type.types.length - 1];
      if (last.kind === ts.SyntaxKind.UndefinedKeyword)
        cuts.push([n.type.types[n.type.types.length - 2].end, last.end]);
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  let out = src;
  for (const [a, b] of cuts.sort((x, y) => y[0] - x[0]))
    out = out.slice(0, a) + out.slice(b);
  return out.slice(head.length, -1);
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
const HOLE = '\u0002';
const tokensOf = (
  n: ts.Node,
  sf: ts.SourceFile,
  holes: readonly ts.Node[] = [],
): string[] => {
  const out: string[] = [];
  const walk = (m: ts.Node) => {
    // A called arrow goes with the braces around it.
    const hole = holes.some(
      (h) =>
        h !== n && (h === m || (ts.isJsxExpression(m) && m.expression === h)),
    );
    // A comment, not a token: the text comparison covers it.
    if (ts.isJSDoc(m)) return;
    if (hole) out.push(HOLE);
    else if (ts.isJsxText(m)) out.push(m.text.replace(/\s*\n\s*/g, '\n'));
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
  /** The nodes a JSX unit takes; another unit's may be inside them. */
  nodes: readonly ts.Node[];
  /** True when that node is inside another unit's: its call stands there. */
  nested: boolean;
  /** The moved text is statements with their own return, not one element. */
  isBlock: boolean;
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

const isEffect = (s: ts.Statement): boolean =>
  ts.isExpressionStatement(s) &&
  ts.isCallExpression(s.expression) &&
  ['useEffect', 'useLayoutEffect'].includes(s.expression.expression.getText());

/** The context object a unit takes, if any. */
const contextOf = (pass: Pass, u: Unit) => {
  if (u.kind !== 'jsx' || !u.context) return null;
  const spec = pass.contexts?.[u.context];
  return spec
    ? { name: u.context, ...spec }
    : fail(`${u.name}: the pass has no ${u.context}`);
};

/** Is `name`, as read in `at`, bound inside `nodes`? */
const boundInside = (
  c: Ctx,
  nodes: readonly ts.Node[],
  at: ts.Node,
  name: string,
): boolean =>
  !!c.checker
    .getSymbolsInScope(at, ts.SymbolFlags.Value)
    .find((s) => s.name === name)
    ?.declarations?.some((d) => inside(d, nodes));

/**
 * Plan a JSX unit. `inner` are the planned units whose nodes are inside this
 * one, already done: their calls replace them in the text that moves.
 */
const planJsx = (
  c: Ctx,
  u: JsxUnit,
  pass: Pass,
  inner: Planned[],
  nested: boolean,
): Planned => {
  const found = findJsx(c, u);
  const shared = contextOf(pass, u);
  let node = found[0];
  const last = found[found.length - 1];
  const arrow = found.length === 1 ? calledArrow(node) : null;
  refuseMultilineTemplates(found, u.name);
  const { captured, imports } = readsOf(
    c,
    u.name,
    found,
    new Set(),
    inner.flatMap((p) => p.nodes),
  );
  // What the inner calls pass on is read here now, unless it is bound here.
  for (const p of inner) {
    const byContext = contextOf(pass, p.unit);
    if (byContext && byContext.name !== shared?.name)
      fail(`${u.name}: passes ${byContext.name} on, so it must take it`);
    for (const [n, top] of p.captured)
      if (
        (!byContext || !top) &&
        (top || !boundInside(c, found, p.nodes[0], n))
      )
        captured.set(n, top);
  }
  const names = [...captured];
  // React keeps these two for itself: such a prop would never arrive.
  for (const [n, top] of names)
    if ((n === 'ref' || n === 'key') && !(shared && top))
      fail(`${u.name}: reads ${n}, which cannot be a prop: give it a context`);
  const types = { ...pass.types, ...shared?.types, ...u.types };
  const typeTexts: Record<string, string> = {};
  for (const [n] of names)
    typeTexts[n] = typeTextOf(c, { name: u.name, types }, n, node);

  /** The source from `from` to `to`, with the inner units' calls in place. */
  const textOf = (from: number, to: number): string => {
    let out = c.text.slice(from, to);
    const cuts = inner.flatMap((p) => p.cuts);
    for (const x of cuts.sort((a, b) => b.range[0] - a.range[0]))
      out =
        out.slice(0, x.range[0] - from) + x.text + out.slice(x.range[1] - from);
    return out;
  };

  let moved: string;
  let range: [number, number];
  if (arrow) {
    if (!ts.isBlock(arrow.body))
      return fail(`${u.name}: its arrow has no block`);
    const stmts = arrow.body.statements;
    const block = textOf(
      statementLines(c.text, stmts[0])[0],
      statementLines(c.text, stmts[stmts.length - 1])[1],
    );
    const first = block.split('\n').find((l) => l.trim()) ?? '';
    moved = shift(block, indentOf(first) - 2, u.name);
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
    const block = textOf(lineStart, last.getEnd());
    moved =
      u.through === undefined
        ? `${shift(block, indentOf(block) - 4, u.name)}\n`
        : `    <>\n${shift(block, indentOf(block) - 6, u.name)}\n    </>\n`;
    range = [from, last.getEnd()];
  }

  const attrs = names
    .filter(([, top]) => !shared || !top)
    .map(([n]) => `${n}={${n}}`);
  if (shared) attrs.push(`${shared.name}={${shared.name}}`);
  const lineStart = c.text.lastIndexOf('\n', range[0] - 1) + 1;
  const pad = indentOf(c.text.slice(lineStart));
  const wrap = /\S/.test(c.text.slice(lineStart, range[0]));
  const at = wrap ? pad + 2 : pad;
  const one = `<${u.name}${attrs.map((a) => ` ${a}`).join('')} />`;
  const call =
    at + one.length <= 80
      ? one
      : `<${u.name}\n${attrs.map((a) => `${' '.repeat(at + 2)}${a}\n`).join('')}${' '.repeat(at)}/>`;
  const text = wrap ? `(\n${' '.repeat(at)}${call}\n${' '.repeat(pad)})` : call;
  return {
    unit: u,
    cuts: [{ range, text }],
    nodes: found,
    nested,
    isBlock: !!arrow,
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

const planStatements = async (
  c: Ctx,
  u: StatementsUnit,
  pass: Pass,
): Promise<Planned> => {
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
  for (const [n] of names)
    typeTexts[n] = typeTextOf(
      c,
      { name: u.name, types: { ...pass.types, ...u.types } },
      n,
      c.body,
    );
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
    nodes: [],
    nested: false,
    isBlock: true,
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

const planEffectBody = async (
  c: Ctx,
  u: EffectBodyUnit,
  pass: Pass,
): Promise<Planned> => {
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
  for (const [n] of names)
    typeTexts[n] = typeTextOf(
      c,
      { name: u.name, types: { ...pass.types, ...u.types } },
      n,
      c.body,
    );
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
    nodes: [],
    nested: false,
    isBlock: true,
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

/**
 * A call gets its context when it runs, so every name in it must be declared
 * by then. Inline, a closure could name a `const` declared further down.
 */
const checkDeclaredBefore = (c: Ctx, planned: Planned[]) => {
  const at = new Map<string, number>();
  for (const s of c.body.statements)
    for (const n of boundNames(s)) at.set(n, s.pos);
  for (const p of planned)
    if (p.callPos >= 0) for (const n of p.returns) at.set(n, p.callPos);
  for (const p of planned)
    if (p.callPos >= 0)
      for (const [n] of p.captured)
        if ((at.get(n) ?? -1) > p.callPos)
          fail(`${p.unit.name}: is called before ${n} is declared`);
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
  const done = new Map<Unit, Planned>();
  // JSX units may stand inside one another: the inner ones go first.
  const jsx = pass.units
    .filter((u): u is JsxUnit => u.kind === 'jsx')
    .map((u) => ({ u, nodes: findJsx(c, u) }));
  const size = (n: readonly ts.Node[]) => n[n.length - 1].end - n[0].pos;
  const within = (a: readonly ts.Node[], b: readonly ts.Node[]) =>
    size(a) < size(b) && a.every((n) => inside(n, b));
  jsx.sort((a, b) => size(a.nodes) - size(b.nodes));
  for (const { u, nodes } of jsx) {
    const inner = jsx.filter(
      (x) =>
        within(x.nodes, nodes) &&
        !jsx.some((y) => within(x.nodes, y.nodes) && within(y.nodes, nodes)),
    );
    done.set(
      u,
      planJsx(
        c,
        u,
        pass,
        inner.map((x) => done.get(x.u)!),
        jsx.some((x) => within(nodes, x.nodes)),
      ),
    );
  }
  for (const u of pass.units)
    if (u.kind === 'statements') done.set(u, await planStatements(c, u, pass));
    else if (u.kind === 'effect-body')
      done.set(u, await planEffectBody(c, u, pass));
  const out = pass.units.map((u) => done.get(u)!);
  const cuts = out
    .filter((p) => !p.nested)
    .flatMap((p) => p.cuts.map((x) => ({ ...x, who: p.unit.name })));
  cuts.sort((a, b) => a.range[0] - b.range[0]);
  for (let i = 1; i < cuts.length; i++)
    if (cuts[i].range[0] < cuts[i - 1].range[1])
      fail(
        `${cuts[i].who} overlaps ${cuts[i - 1].who}: put them in two passes`,
      );
  checkEffectOrder(c, out);
  checkDeclaredBefore(c, out);
  return out;
};

/** A context's fields and types, in the order its units read them. */
const contextFields = (
  pass: Pass,
  planned: Planned[],
  name: string,
): Map<string, string> => {
  const out = new Map<string, string>();
  for (const p of planned)
    if (contextOf(pass, p.unit)?.name === name)
      for (const [n, top] of p.captured) if (top) out.set(n, p.typeTexts[n]);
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
  // `<T>(t: T) => T` names its own T.
  const own = new Set<string>();
  const walk = (n: ts.Node) => {
    if (ts.isTypeParameterDeclaration(n)) own.add(n.name.text);
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName))
      out.add(n.typeName.text);
    if (
      ts.isTypeQueryNode(n) &&
      ts.isIdentifier(n.exprName) &&
      n.exprName.text !== 'setTimeout'
    )
      out.add(n.exprName.text);
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return new Set([...out].filter((n) => !own.has(n)));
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

const functionText = (p: Planned, pass: Pass): string => {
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
    const shared = contextOf(pass, u);
    const own = p.captured.filter(([, t]) => !shared || !t).map(([n]) => n);
    const top = p.captured.filter(([, t]) => shared && t).map(([n]) => n);
    const head =
      destructure(shared ? [...own, shared.name] : own, 'props') +
      (shared ? destructure(top, shared.name) : '');
    const param = head ? `props: ${paramType(u)}` : '';
    const body = p.isBlock ? p.moved : `  return (\n${p.moved}  );\n`;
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

const typesText = (p: Planned, pass: Pass): string => {
  const u = p.unit;
  const field = ([n]: [string, boolean]) => `  ${n}: ${p.typeTexts[n]};\n`;
  const shared = contextOf(pass, u);
  if (!p.captured.length && !shared) return p.hoisted;
  const decl = (name: string, doc: string, fields: string) =>
    `/** ${doc} */\nexport interface ${name} {\n${fields}}\n`;
  const from = `What ${u.name} reads from one render of ${COMPONENT}.`;
  if (shared) {
    const own = p.captured.filter(([, t]) => !t);
    return decl(
      paramType(u),
      own.length
        ? 'What it is rendered for, and what its siblings share.'
        : `Everything ${u.name} reads, in one object.`,
      `${own.map(field).join('')}  ${shared.name}: ${shared.type};\n`,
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

/** The import a type name needs in `file`; null when it is global or local. */
const typeImport = (c: Ctx, src: Map<string, Imp>, n: string, file: string) => {
  const type = { name: n, as: n, type: true, isDefault: false };
  if (REACT_TYPES.has(n)) return { ...type, spec: 'react' };
  const known = src.get(n);
  if (known)
    return { ...known, type: true, spec: rebase(known.spec, SOURCE, file) };
  const mod = declaringModule(c, n);
  if (mod === file) return null;
  if (mod) return { ...type, spec: specOf(mod, file) };
  return isGlobalType(c, n) ? null : fail(`${file}: where is the type ${n}?`);
};

/** How `file` imports the module `mod` (both relative to the root). */
const specOf = (mod: string, file: string) =>
  rebase(
    `./${path.posix.relative('src', mod).replace(/\.tsx?$/, '')}`,
    SOURCE,
    file,
  );

const importLines = (wanted: Iterable<Imp>): string => {
  const all = [...wanted];
  const lines: string[] = [];
  const rank = (s: string) =>
    s === 'react' ? 0 : !s.startsWith('.') ? 1 : s.startsWith('..') ? 2 : 3;
  const specs = [...new Set(all.map((i) => i.spec))];
  specs.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  for (const spec of specs)
    for (const type of [false, true]) {
      const is = all.filter((i) => i.spec === spec && i.type === type);
      if (!is.length) continue;
      const def = is.find((i) => i.isDefault);
      const named = is
        .filter((i) => !i.isDefault)
        .map((i) => (i.name === i.as ? i.name : `${i.name} as ${i.as}`))
        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      const clause = [def?.as, named.length ? `{ ${named.join(', ')} }` : '']
        .filter(Boolean)
        .join(', ');
      lines.push(`import ${type ? 'type ' : ''}${clause} from '${spec}';\n`);
    }
  return lines.join('');
};

/** Text of each new module. */
const moduleTexts = async (
  c: Ctx,
  pass: Pass,
  planned: Planned[],
): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  const src = sourceImports(c.sf);
  const contexts = Object.entries(pass.contexts ?? {});
  const files = new Set(planned.map((p) => p.unit.file));
  for (const [, spec] of contexts) files.add(spec.file);
  for (const file of files) {
    const mine = planned.filter((p) => p.unit.file === file);
    if (!pass.modules[file]) fail(`${file} has no purpose line in the pass`);
    const wanted = new Map<string, Imp>();
    const declared = (pass.declare?.[file] ?? '').trim();
    const local = new Set(
      mine.flatMap((p) => [p.unit.name, paramType(p.unit)]),
    );
    for (const t of [declared, ...mine.map((p) => p.hoisted)])
      for (const m of t.matchAll(/^export (?:type|interface) (\w+)/gm))
        local.add(m[1]);
    const texts = declaredTypeTexts(declared);
    for (const p of mine) {
      for (const n of p.imports) {
        const i = src.get(n)!;
        wanted.set(n, { ...i, spec: rebase(i.spec, SOURCE, file) });
      }
      const shared = contextOf(pass, p.unit);
      for (const [n, top] of p.captured)
        if (!shared || !top) texts.push(p.typeTexts[n]);
      if (shared && shared.file !== file)
        wanted.set(shared.type, {
          name: shared.type,
          as: shared.type,
          type: true,
          isDefault: false,
          spec: specOf(shared.file, file),
        });
      // The components whose calls stand inside this one's code.
      for (const q of planned)
        if (q !== p && q.nested && q.unit.file !== file && callsIt(p, q))
          wanted.set(q.unit.name, {
            name: q.unit.name,
            as: q.unit.name,
            type: false,
            isDefault: false,
            spec: specOf(q.unit.file, file),
          });
    }
    let contextDecl = '';
    for (const [name, spec] of contexts) {
      if (spec.file !== file) continue;
      const fields = contextFields(pass, planned, name);
      local.add(spec.type);
      texts.push(...fields.values());
      contextDecl += `/** Built once per render of ${COMPONENT}. */\nexport interface ${spec.type} {\n${[...fields].map(([n, t]) => `  ${n}: ${t};\n`).join('')}}\n\n`;
    }
    for (const n of texts.flatMap((t) => [...typeNames(t)])) {
      if (wanted.has(n) || local.has(n)) continue;
      const i = typeImport(c, src, n, file);
      if (i) wanted.set(n, i);
    }
    // Only the generated lines go through Prettier; moved code does not.
    const head = await prettier(
      c.root,
      [
        `${header(pass.modules[file], pass)}\n${importLines(wanted.values())}`,
        declared,
        contextDecl,
        ...mine.map((p) => typesText(p, pass)),
      ]
        .filter(Boolean)
        .join('\n\n'),
      file,
    );
    out.set(file, [head, ...mine.map((p) => functionText(p, pass))].join('\n'));
  }
  return out;
};

/** Does the text of `p` hold the call of the nested unit `q`? */
const callsIt = (p: Planned, q: Planned) =>
  new RegExp(`<${q.unit.name}[\\s/]`).test(p.moved);

const newSource = (c: Ctx, pass: Pass, planned: Planned[]): string => {
  const cuts = planned.filter((p) => !p.nested).flatMap((p) => p.cuts);
  for (const [name, { type }] of Object.entries(pass.contexts ?? {})) {
    if (c.body.statements.some((s) => boundNames(s).includes(name)))
      fail(`${name} is already bound in ${COMPONENT}`);
    const ret = c.body.statements[c.body.statements.length - 1];
    if (!ts.isReturnStatement(ret))
      fail(`${COMPONENT} does not end in a return`);
    const at = statementLines(c.text, ret)[0];
    const fields = [...contextFields(pass, planned, name).keys()];
    cuts.push({
      range: [at, at],
      text: `  const ${name}: ${type} = {\n${fields.map((n) => `    ${n},\n`).join('')}  };\n\n`,
    });
  }
  let out = c.text;
  for (const x of cuts.sort((a, b) => b.range[0] - a.range[0]))
    out = out.slice(0, x.range[0]) + x.text + out.slice(x.range[1]);
  return out;
};

const callImports = (pass: Pass, planned: Planned[]): string => {
  const called = planned.filter((p) => !p.nested);
  const files = [...new Set(called.map((p) => p.unit.file))];
  const lines = files.map((f) => {
    const names = called
      .filter((p) => p.unit.file === f)
      .map((p) => p.unit.name);
    for (const { type, file } of Object.values(pass.contexts ?? {}))
      if (file === f) names.push(`type ${type}`);
    const one = `import { ${names.join(', ')} } from '${specOf(f, SOURCE)}';\n`;
    return one.length <= 81
      ? one
      : `import {\n${names.map((n) => `  ${n},\n`).join('')}} from '${specOf(f, SOURCE)}';\n`;
  });
  for (const { type, file } of Object.values(pass.contexts ?? {}))
    if (!files.includes(file))
      lines.push(`import type { ${type} } from '${specOf(file, SOURCE)}';\n`);
  return lines.join('');
};

/** Everything a pass writes, computed from `text` and nothing else. */
const derive = async (root: string, pass: Pass, text: string) => {
  const c = load(root, text);
  const planned = await plan(c, pass);
  const modules = await moduleTexts(c, pass, planned);
  const replaced = newSource(c, pass, planned);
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
  out = out.slice(0, at) + callImports(pass, planned) + out.slice(at);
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
      // Another unit's node inside this one was replaced by its call: the
      // tokens on either side of it must still be here, in order.
      const inner = planned.flatMap((q) => (q !== p ? q.nodes : []));
      for (const n of movedNodes(c, p.unit)) {
        let from = 0;
        for (const part of tokensOf(n, c.sf, inner)
          .join('\u0001')
          .split(HOLE)) {
          const i = all.indexOf(part, from);
          if (i < 0) fail(`${p.unit.name}: tokens changed (line ${lineOf(n)})`);
          from = i + part.length;
        }
      }
    }
  }
};

const movedNodes = (c: Ctx, u: Unit): ts.Node[] => {
  if (u.kind === 'jsx') {
    const found = findJsx(c, u);
    const f = found.length === 1 ? calledArrow(found[0]) : null;
    return f ? [...(f.body as ts.Block).statements] : [...found];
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
