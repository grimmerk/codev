/**
 * Phase-2 codemod for `src/switcher-ui.tsx` (docs/refactor-split-plan.md §5.2,
 * box ③): moves the search filters and the live-row building out of
 * `SwitcherApp` into plain functions under `src/switcher/`.
 *
 *   ts-node --transpile-only scripts/split/split-switcher-phase2.ts [--check]
 *   ts-node --transpile-only scripts/split/split-switcher-phase2.ts --verify <ref>
 *
 * Unlike phase 1, this code lives INSIDE the component and closes over its
 * state, refs and props. Each unit is moved so that what it sees does not
 * change:
 *  - Its statements move byte for byte into the body of an exported function
 *    whose only parameter is `ctx`. The first statement of that body
 *    destructures `ctx` into exactly the names the statements read from the
 *    component, and the last returns what the component still uses.
 *  - At the place the statements were, the component calls that function
 *    with an object of shorthand properties (`{ liveReport, activeStateRef }`)
 *    built from the same bindings in the same render. State values are this
 *    render's values, as the old closures saw them; refs and setters are the
 *    same objects, read at call time, never `ref.current` copies.
 *  - Statements of the component that sat between the moved ones and are
 *    not part of the unit (a `useRef`, a helper used elsewhere) stay, in
 *    their order, right before the call.
 *  - Calls between functions of one unit (applySearchFilter calls
 *    filterSessionsByQuery, which calls filterSessionsLocally) stay inside
 *    the one function body, so they reach siblings made from the same ctx.
 *
 * Refuses (exit 2) when a unit's first or end anchor is not found exactly
 * once, when a listed stay is not in its range, when a returned name is not
 * bound by the range, when a moved statement reads a component binding that
 * is not in its ctx list (or the ctx lists a name it does not read; names
 * bound by nested destructuring count), when other code shares a line with a
 * statement it cuts, or when a target file exists. Every other statement in a range moves: a new
 * statement added between the anchors moves with the unit, and the ctx check
 * then names anything it reads.
 *
 * `--verify <ref>` writes nothing. Against the unsplit commit <ref> it checks:
 * each new function's body is the destructuring line, the original
 * statements byte for byte in their order, and the return; each call site is
 * exactly the generated call; and `switcher-ui.tsx` equals <ref> with each
 * range replaced by its stays and its call, import lines aside.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

import { withoutImports } from './strip-imports';

interface Unit {
  file: string; // relative to the checkout root
  fn: string;
  /** Text of the module above the function: header, imports, ctx type. */
  head: string;
  ctxType: string;
  /** Names the statements read from SwitcherApp, in the order destructured. */
  ctx: string[];
  first: string; // bound name of the first statement of the range
  end: string; // bound name of the first statement AFTER the range
  stays: string[]; // statements in the range that stay in the component
  /** Names returned: one name returns it, several return an object. */
  returns: string[];
  /** How the component receives the result. */
  receive: string;
}

const SOURCE = 'src/switcher-ui.tsx';

const header = (purpose: string) =>
  [
    '/**',
    ` * ${purpose}`,
    ' *',
    ' * Moved out of SwitcherApp (src/switcher-ui.tsx) by',
    ' * scripts/split/split-switcher-phase2.ts (docs/refactor-split-plan.md,',
    ' * phase 2). The statements inside the function are unchanged; they read',
    ' * what they used to close over from `ctx`, which the component builds from',
    ' * the same render.',
    ' */',
  ].join('\n');

export const UNITS: Unit[] = [
  {
    file: 'src/switcher/search-filter.ts',
    fn: 'createSearchFilters',
    head: `${header('The Sessions search: which rows a query keeps, and in which order.')}
import type { MutableRefObject } from 'react';
import { groupKeyOf } from '../pin-groups';
import {
  compileQuery,
  effectiveStatus,
  hasFullText,
  isEmptyQuery,
  matchedInTitle,
  parseQuery,
  rendererOnlyQuery,
  sessionRepos,
  titleMatchesFirst,
} from '../session-search';
import { ListViewSession, mergeSessionsById } from '../session-list-view';
import type { SessionList, SessionListMember } from '../session-lists';
import type { FullTextState, LiveReport, SearchHit } from './types';

/** What the search filters read from SwitcherApp: state values of one render, and its refs. */
export interface SearchFilterContext {
  customTitles: Record<string, string>;
  branches: Record<string, string>;
  prLinks: Record<string, { prNumber: number; prUrl: string }>;
  assistantResponses: Record<string, string>;
  terminalApps: Record<string, string>;
  recaps: Record<string, { text: string; at: string }>;
  liveReport: LiveReport | null;
  sessionMarks: { pins: Record<string, { group?: string | null }> };
  sessionStatusesRef: MutableRefObject<Record<string, string>>;
  searchSnippetsRef: MutableRefObject<Record<string, SearchHit>>;
  fullTextRef: MutableRefObject<FullTextState | null>;
  searchSnippetsQueryRef: MutableRefObject<string>;
  sortByMatchRef: MutableRefObject<boolean>;
  extraPinnedSessionsRef: MutableRefObject<ListViewSession[]>;
  extraScopeSessionsRef: MutableRefObject<ListViewSession[]>;
  viewingListRef: MutableRefObject<SessionList | null>;
  activeStateRef: MutableRefObject<Record<string, number>>;
  deepMatchesRef: MutableRefObject<ListViewSession[]>;
  terminalGoneCacheRef: MutableRefObject<{ report: unknown; ids: Set<string> }>;
}
`,
    ctxType: 'SearchFilterContext',
    ctx: [
      'customTitles',
      'branches',
      'prLinks',
      'assistantResponses',
      'terminalApps',
      'recaps',
      'liveReport',
      'sessionMarks',
      'sessionStatusesRef',
      'searchSnippetsRef',
      'fullTextRef',
      'searchSnippetsQueryRef',
      'sortByMatchRef',
      'extraPinnedSessionsRef',
      'extraScopeSessionsRef',
      'viewingListRef',
      'activeStateRef',
      'deepMatchesRef',
      'terminalGoneCacheRef',
    ],
    first: 'liveSessionIds',
    end: '',
    stays: ['terminalGoneCacheRef'],
    returns: [
      'liveSessionIds',
      'terminalGoneIds',
      'isRunning',
      'searchTitleOf',
      'filterSessionsLocally',
      'applySearchFilter',
      'filterSessionsByQuery',
    ],
    receive:
      'const { liveSessionIds, terminalGoneIds, isRunning, applySearchFilter } =',
  },
  {
    file: 'src/switcher/live-rows.ts',
    fn: 'buildLiveRows',
    head: `${header('The live view: one row per running process, and which process a session row stands for.')}
import type { MutableRefObject } from 'react';
import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { LiveReport } from './types';

/** What the live-row building reads from SwitcherApp: state values of one render, and a ref. */
export interface LiveRowsContext {
  allSessions: ListViewSession[];
  extraScopeSessions: ListViewSession[];
  liveReport: LiveReport | null;
  activeStateRef: MutableRefObject<Record<string, number>>;
}
`,
    ctxType: 'LiveRowsContext',
    ctx: ['allSessions', 'extraScopeSessions', 'liveReport', 'activeStateRef'],
    first: 'liveBySession',
    end: 'backgroundPidOf',
    stays: ['isWaitingId'],
    returns: ['liveBySession', 'liveOrphans'],
    receive: 'const { liveBySession, liveOrphans } =',
  },
  {
    file: 'src/switcher/memory-summary.ts',
    fn: 'memorySummaryOf',
    head: `${header("The machine's swap and memory pressure, as the live chip's tooltip states it.")}
import { formatMb } from './format';
import type { LiveReport } from './types';

/** What the summary reads from SwitcherApp. */
export interface MemorySummaryContext {
  memory: NonNullable<LiveReport>['memory'] | undefined;
}
`,
    ctxType: 'MemorySummaryContext',
    ctx: ['memory'],
    first: 'memorySummary',
    end: 'memoryWarning',
    stays: [],
    returns: ['memorySummary'],
    receive: 'const memorySummary =',
  },
  {
    file: 'src/switcher/title-dupes.ts',
    fn: 'liveTitleDupesOf',
    head: `${header('Titles that more than one live row on screen shares.')}
import type { ListViewSession } from '../session-list-view';

/** What the check reads from SwitcherApp: this render's rows and titles. */
export interface TitleDupesContext {
  displayedSessions: ListViewSession[];
  customTitles: Record<string, string>;
}
`,
    ctxType: 'TitleDupesContext',
    ctx: ['displayedSessions', 'customTitles'],
    first: 'liveTitleDupes',
    end: 'terminalBadgesDiffer',
    stays: [],
    returns: ['liveTitleDupes'],
    receive: 'const liveTitleDupes =',
  },
];

// ---------------------------------------------------------------------------

class Refusal extends Error {}
const fail = (msg: string): never => {
  throw new Refusal(msg);
};

/** Every name a binding introduces, nested destructuring included. */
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
  return [];
};

/** Character range of a statement plus the comments attached to it (no blank line between). */
const cutRange = (text: string, s: ts.Node): [number, number] => {
  const start = s.getStart();
  let from = start;
  const comments = ts.getLeadingCommentRanges(text, s.getFullStart()) ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    const gap = text.slice(comments[i].end, from);
    if (/\n[ \t]*\n/.test(gap)) break;
    from = comments[i].pos;
  }
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  let end = s.getEnd();
  const trailing = ts.getTrailingCommentRanges(text, end) ?? [];
  if (trailing.length) end = trailing[trailing.length - 1].end;
  const nl = text.indexOf('\n', end);
  // The cut takes whole lines, so other code on its first or last line would
  // be cut with it (into the new function, or out of the file): refuse.
  const before = text.slice(lineStart, from);
  const after = text.slice(end, nl === -1 ? text.length : nl);
  if (!/^[ \t]*$/.test(before) || !/^[ \t]*(\/\/.*)?$/.test(after))
    fail(
      `line ${ts.getLineAndCharacterOfPosition(s.getSourceFile(), start).line + 1}: other code shares a line with a statement this run cuts`,
    );
  return [lineStart, nl === -1 ? text.length : nl + 1];
};

const parse = (text: string, name = SOURCE) =>
  ts.createSourceFile(
    name,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );

const appBody = (sf: ts.SourceFile): ts.Block => {
  const fns = sf.statements.filter(
    (s): s is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(s) && s.name?.text === 'SwitcherApp',
  );
  if (fns.length !== 1 || !fns[0].body) fail('SwitcherApp not found once');
  return fns[0].body!;
};

const findOne = (stmts: readonly ts.Statement[], name: string): number => {
  const hits = stmts
    .map((s, i) => (boundNames(s).includes(name) ? i : -1))
    .filter((i) => i >= 0);
  if (hits.length !== 1)
    fail(`${name}: ${hits.length} statements of SwitcherApp bind it`);
  return hits[0];
};

/** Identifiers in `nodes` that resolve (by name) to a binding of SwitcherApp outside them. */
const componentReads = (body: ts.Block, nodes: ts.Statement[]): Set<string> => {
  const own = new Set<string>();
  for (const s of body.statements)
    if (!nodes.includes(s)) for (const n of boundNames(s)) own.add(n);
  // Parameters of SwitcherApp (none today) would be component bindings too.
  const reads = new Set<string>();
  const local = new Set<string>();
  for (const s of nodes) for (const n of boundNames(s)) local.add(n);
  const walk = (n: ts.Node) => {
    if (
      ts.isIdentifier(n) &&
      own.has(n.text) &&
      !local.has(n.text) &&
      !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
      !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
      !(ts.isPropertySignature(n.parent) && n.parent.name === n) &&
      !(ts.isBindingElement(n.parent) && n.parent.propertyName === n)
    )
      reads.add(n.text);
    ts.forEachChild(n, walk);
  };
  nodes.forEach(walk);
  return reads;
};

interface Planned {
  unit: Unit;
  range: [number, number];
  moved: ts.Statement[];
  stays: ts.Statement[];
  block: string; // the moved text, byte for byte
  replacement: string; // stays + call, for switcher-ui.tsx
}

/** The call that replaces a range, formatted with the repository's Prettier config. */
const callText = async (u: Unit, root: string): Promise<string> => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const prettier = require('prettier');
  const file = path.join(root, SOURCE);
  const cfg = (await prettier.resolveConfig(file)) ?? {};
  const wrapped = await prettier.format(
    `function SwitcherApp() {\n${u.receive} ${u.fn}({ ${u.ctx.join(', ')} });\n}\n`,
    { ...cfg, parser: 'typescript', filepath: file },
  );
  // Drop the wrapper's first and last lines; the body is indented two spaces.
  return wrapped.split('\n').slice(1, -2).join('\n') + '\n';
};

/** Named imports of `before` that `after` no longer uses (as identifiers, not text). */
const droppedImports = (before: string, after: string): Set<string> => {
  const used = (text: string) => {
    const sf = parse(text);
    const ids = new Set<string>();
    const walk = (n: ts.Node) => {
      if (ts.isImportDeclaration(n)) return;
      if (ts.isIdentifier(n)) ids.add(n.text);
      ts.forEachChild(n, walk);
    };
    walk(sf);
    return ids;
  };
  const was = used(before);
  const now = used(after);
  return new Set([...was].filter((n) => !now.has(n)));
};

/** Remove the named import specifiers in `names` (and an import left empty). */
const pruneImports = (text: string, names: Set<string>): string => {
  const sf = parse(text);
  let out = text;
  for (const s of [...sf.statements].reverse()) {
    if (!ts.isImportDeclaration(s)) continue;
    const nb = s.importClause?.namedBindings;
    if (!nb || !ts.isNamedImports(nb) || s.importClause?.name) continue;
    const keep = nb.elements.filter((e) => !names.has(e.name.text));
    if (keep.length === nb.elements.length) continue;
    const nl = out.indexOf('\n', s.getEnd());
    // Take the rest of the line only when it is blank or a line comment; a
    // statement after the import's `;` stays where it is.
    const restOfLine = out.slice(s.getEnd(), nl === -1 ? out.length : nl);
    const wholeLine = /^[ \t]*(\/\/.*)?$/.test(restOfLine);
    const end = !wholeLine ? s.getEnd() : nl === -1 ? out.length : nl + 1;
    const spec = (s.moduleSpecifier as ts.StringLiteral).text;
    const typeOnly = s.importClause?.isTypeOnly ? 'type ' : '';
    const multi = s.getText().includes('\n');
    const repl = !keep.length
      ? ''
      : multi
        ? `import ${typeOnly}{\n${keep.map((e) => `  ${e.getText()},\n`).join('')}} from '${spec}';\n`
        : `import ${typeOnly}{ ${keep.map((e) => e.getText()).join(', ')} } from '${spec}';\n`;
    out =
      out.slice(0, s.getStart()) +
      (wholeLine ? repl : repl.replace(/\n$/, '')) +
      out.slice(end);
  }
  return out;
};

const plan = async (text: string, root: string): Promise<Planned[]> => {
  const sf = parse(text);
  const body = appBody(sf);
  const stmts = body.statements;
  const out: Planned[] = [];
  for (const u of UNITS) {
    const i0 = findOne(stmts, u.first);
    // The range ends before `end`, or (when `end` is empty) after the last
    // statement that binds a returned name.
    const i1 = u.end
      ? findOne(stmts, u.end)
      : Math.max(...u.returns.map((r) => findOne(stmts, r))) + 1;
    if (i1 <= i0) fail(`${u.fn}: end anchor before first anchor`);
    const inRange = stmts.slice(i0, i1);
    const stays = inRange.filter((s) =>
      boundNames(s).some((n) => u.stays.includes(n)),
    );
    if (stays.length !== u.stays.length)
      fail(`${u.fn}: expected stays ${u.stays.join(', ')} in its range`);
    const moved = inRange.filter((s) => !stays.includes(s));
    for (const r of u.returns)
      if (!moved.some((s) => boundNames(s).includes(r)))
        fail(`${u.fn}: returns ${r}, which its range does not bind`);
    const reads = componentReads(body, moved);
    const missing = [...reads].filter((n) => !u.ctx.includes(n));
    const unused = u.ctx.filter((n) => !reads.has(n));
    if (missing.length)
      fail(
        `${u.fn}: reads ${missing.join(', ')} from SwitcherApp, not in its ctx`,
      );
    if (unused.length)
      fail(`${u.fn}: ctx lists ${unused.join(', ')}, which it does not read`);
    // Range: from the first statement's attached comments to the end of the
    // last statement's line.
    const range: [number, number] = [
      cutRange(text, inRange[0])[0],
      cutRange(text, inRange[inRange.length - 1])[1],
    ];
    let block = text.slice(range[0], range[1]);
    const stayChunks: string[] = [];
    for (const s of [...stays].reverse()) {
      const [a, b] = cutRange(text, s);
      stayChunks.unshift(text.slice(a, b));
      const ra = a - range[0];
      const rb = b - range[0];
      block = block.slice(0, ra) + block.slice(rb);
    }
    out.push({
      unit: u,
      range,
      moved,
      stays,
      block,
      replacement: stayChunks.join('') + (await callText(u, root)),
    });
  }
  return out;
};

const fnText = (p: Planned): string => {
  const u = p.unit;
  // One line when it fits Prettier's 80 columns, else one name per line.
  const oneLine = `  const { ${u.ctx.join(', ')} } = ctx;\n`;
  const destructure =
    oneLine.length <= 81
      ? oneLine
      : `  const {\n${u.ctx.map((n) => `    ${n},\n`).join('')}  } = ctx;\n`;
  const retLine =
    u.returns.length === 1
      ? `  return ${u.returns[0]};\n`
      : `  return { ${u.returns.join(', ')} };\n`;
  const ret =
    retLine.length <= 81
      ? retLine
      : `  return {\n${u.returns.map((n) => `    ${n},\n`).join('')}  };\n`;
  return `export const ${u.fn} = (ctx: ${u.ctxType}) => {\n${destructure}\n${p.block}${ret}};\n`;
};

const newSource = (text: string, planned: Planned[]): string => {
  let out = text;
  for (const p of [...planned].sort((a, b) => b.range[0] - a.range[0]))
    out = out.slice(0, p.range[0]) + p.replacement + out.slice(p.range[1]);
  return out;
};

// ---------------------------------------------------------------------------

const git = (root: string, ...argv: string[]): string =>
  execFileSync('git', ['-C', root, ...argv], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const verify = async (root: string, ref: string): Promise<void> => {
  const orig = git(root, 'show', `${ref}:${SOURCE}`);
  const planned = await plan(orig, root);
  const problems: string[] = [];
  for (const p of planned) {
    const abs = path.join(root, p.unit.file);
    if (!fs.existsSync(abs)) {
      problems.push(`${p.unit.file} does not exist`);
      continue;
    }
    const text = fs.readFileSync(abs, 'utf8');
    const expected = fnText(p);
    const count = text.split(expected).length - 1;
    if (count !== 1)
      problems.push(
        `${p.unit.file}: ${p.unit.fn} is not the destructuring line, the original statements byte for byte, and the return (${count} exact matches)`,
      );
    // Nothing else in the module but its head (imports, ctx type) and the function.
    const rest = text.replace(expected, '');
    if (
      withoutImports(rest, p.unit.file).replace(/\s+$/, '') !==
      withoutImports(p.unit.head, p.unit.file).replace(/\s+$/, '')
    )
      problems.push(`${p.unit.file} holds more than its head and ${p.unit.fn}`);
  }
  const now = fs.readFileSync(path.join(root, SOURCE), 'utf8');
  const sameOutside =
    withoutImports(newSource(orig, planned), SOURCE) ===
    withoutImports(now, SOURCE);
  if (!sameOutside)
    problems.push(
      `${SOURCE} differs from ${ref} outside its imports and the replaced ranges`,
    );
  const moved = planned.reduce((n, p) => n + p.moved.length, 0);
  console.log(
    `verify against ${ref}: ${planned.length} functions, ${moved} statements moved byte for byte: ${problems.length ? 'NO' : 'yes'}`,
  );
  for (const p of planned)
    console.log(
      `  ${p.unit.file}: ${p.unit.fn}(ctx of ${p.unit.ctx.length}) ← ${p.moved.length} statements; stays in place: ${p.unit.stays.join(', ') || '—'}`,
    );
  console.log(
    `  ${SOURCE}: identical to ${ref} outside imports and the replaced ranges: ${sameOutside ? 'yes' : 'NO'}`,
  );
  if (problems.length) fail(`verify failed:\n  - ${problems.join('\n  - ')}`);
};

const write = async (root: string, check: boolean): Promise<void> => {
  const srcPath = path.join(root, SOURCE);
  const text = fs.readFileSync(srcPath, 'utf8');
  for (const u of UNITS)
    if (fs.existsSync(path.join(root, u.file)))
      fail(`${u.file} exists: already split, or a half-split tree`);
  const planned = await plan(text, root);
  for (const p of planned)
    console.log(
      `${p.unit.fn} → ${p.unit.file}: ${p.moved.length} statements, ctx ${p.unit.ctx.length} names, stays: ${p.unit.stays.join(', ') || '—'}`,
    );
  if (check) return;
  const replaced = newSource(text, planned);
  const imported = new Set(
    parse(text)
      .statements.filter(ts.isImportDeclaration)
      .flatMap((s) => {
        const nb = s.importClause?.namedBindings;
        return nb && ts.isNamedImports(nb)
          ? nb.elements.map((e) => e.name.text)
          : [];
      }),
  );
  const dropped = new Set(
    [...droppedImports(text, replaced)].filter((n) => imported.has(n)),
  );
  let out = pruneImports(replaced, dropped);
  // Imports of the new functions, after the last import line.
  const sf = parse(out);
  const lastImport = [...sf.statements].filter(ts.isImportDeclaration).pop()!;
  const at = out.indexOf('\n', lastImport.getEnd()) + 1;
  const added = planned
    .map(
      (p) =>
        `import { ${p.unit.fn} } from './${p.unit.file.replace(/^src\//, '').replace(/\.ts$/, '')}';\n`,
    )
    .join('');
  out = out.slice(0, at) + added + out.slice(at);
  fs.writeFileSync(srcPath, out);
  for (const p of planned)
    fs.writeFileSync(
      path.join(root, p.unit.file),
      `${p.unit.head}\n${fnText(p)}`,
    );
  console.log(
    `written; imports dropped from ${SOURCE}: ${[...dropped].sort().join(', ') || 'none'}. Then: npx tsc --noEmit -p . && yarn test && --verify <ref>`,
  );
};

const main = async () => {
  const argv = process.argv.slice(2);
  const root = path.resolve(__dirname, '..', '..');
  const vi = argv.indexOf('--verify');
  if (vi >= 0)
    return verify(root, argv[vi + 1] ?? fail('--verify needs a ref'));
  return write(root, argv.includes('--check'));
};

main().catch((e) => {
  if (e instanceof Refusal) {
    console.error(`split-switcher-phase2: REFUSED — ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});
