/**
 * Phase-1 codemod for `src/switcher-ui.tsx` (see docs/refactor-split-plan.md).
 *
 * Moves the file's pure top-level declarations — types, style constants,
 * formatters, IPC wrappers, the home-dir cache, and two self-contained
 * components — into modules under `src/switcher/`, then fixes the imports of
 * `switcher-ui.tsx` and of every other file under `src/` that imported one of
 * the moved names from it. Moved code is copied byte for byte (with the
 * comments attached to it); only `export` is added where another module now
 * needs the name.
 *
 * It is meant to be re-run on whatever the base is the day the split lands:
 *
 *   yarn split:switcher [--target <name>] [--root <checkout>] [--check] [--dry-run]
 *   yarn split:switcher [--target <name>] [--root <checkout>] --verify <ref-of-unsplit-base>
 *
 * `--target` picks the file to split (default `switcher`; see TARGETS). The
 * same engine and checks run for every target; only SOURCE, ANCHORS and the
 * manifest change (the other manifests live in ./manifests.ts).
 *
 * `--verify` writes nothing: it proves a split result moved every statement
 * byte for byte and changed nothing else but import lines (see verify()).
 *
 * Safety, in order:
 *  1. Every name in MANIFEST must be found, either still in switcher-ui.tsx
 *     (to move) or already in its target module (moved by an earlier run).
 *     A name found in neither, or in both, or a module that is half moved,
 *     stops the run before anything is written. A module whose names are all
 *     moved already is skipped, so a second run is a no-op.
 *  2. A moved declaration may depend only on imports, globals, and other
 *     moved declarations. If it reads anything that stays in switcher-ui.tsx
 *     (component state cannot be reached from top level, but a top-level
 *     `let` or a helper added later can), the run stops and names it.
 *  3. A moved `let` may only be written to from its own new module (an
 *     imported binding is read-only).
 *  4. The new modules must not import each other in a cycle, and never
 *     import switcher-ui.tsx.
 *  5. All edits happen in memory first. The TypeScript diagnostics of every
 *     touched file are compared before and after; any new diagnostic stops
 *     the run and nothing is written.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  ImportDeclaration,
  Node,
  Project,
  QuoteKind,
  SourceFile,
  Statement,
  ts,
} from 'ts-morph';
import { RENDERER_TARGETS } from './manifests';

// ---------------------------------------------------------------------------
// What moves where. Order matters only for readability of the output; each
// module keeps its statements in their original source order.

type Item = string | { expression: string };

export interface ModuleSpec {
  /** Path relative to the checkout root. */
  file: string;
  /** One-line purpose, written into the module's header comment. */
  purpose: string;
  items: Item[];
}

// SOURCE, ANCHORS, ACTIVE and STEP are set once from --target (useTarget).
let SOURCE = 'src/switcher-ui.tsx';
/** Must still be in SOURCE: a sanity check that this is the file we know. */
let ANCHORS = ['SwitcherApp'];

export const MANIFEST: ModuleSpec[] = [
  {
    file: 'src/switcher/types.ts',
    purpose:
      'Shared type aliases of the switcher window (IPC response shapes, the mode union, the project option).',
    items: [
      'LiveReport',
      'SearchHit',
      'FullTextState',
      'ListsResponse',
      'ListsWriteResult',
      'SwitcherMode',
      'SelectInputOptionInterface',
    ],
  },
  {
    file: 'src/switcher/styles.ts',
    purpose:
      'Inline style objects, the brand THEME, and the global CSS string of the switcher window.',
    items: [
      'SNIPPET_LINE_STYLE',
      'SEARCH_HIGHLIGHT_STYLE',
      'SNIPPET_MARKER_STYLE',
      'MINOR_FOLD_HEADER_STYLE',
      'MINOR_FOLD_BAR_STYLE',
      'THEME_TEXT_PRIMARY',
      'PINNED_HEADER_STYLE',
      'PINNED_ONLY_CHIP_STYLE',
      'UNPIN_ALL_CONFIRM_STYLE',
      'PIN_GROUP_HEADER_STYLE',
      'PROJECT_GROUP_HEADER_STYLE',
      'PINNED_ONLY_CHIP_ACTIVE_STYLE',
      'SCOPE_CHIP_STYLE',
      'SCOPE_CHIP_ACTIVE_STYLE',
      'LISTS_CHIP_STYLE',
      'RESERVED_CHIP_HIDDEN',
      'LISTS_CHIP_ACTIVE_STYLE',
      'LISTS_HEADER_STYLE',
      'LIST_ROW_STYLE',
      'LIST_WRAPPER_STYLE',
      'LIST_OPENER_STYLE',
      'LIST_CONTROL_STYLE',
      'LIVE_INFO_STYLE',
      'LIVE_WARN_STYLE',
      'RECAP_MARKER_STYLE',
      'globalStyles',
      'THEME',
    ],
  },
  {
    file: 'src/switcher/constants.ts',
    purpose:
      'Plain constants of the switcher window (storage keys, timings, key codes, tooltip text).',
    items: [
      'PIN_GROUPS_COLLAPSED_KEY',
      'BY_PROJECT_KEY',
      'UNPIN_ALL_UNDO_MS',
      'TERMINAL_GONE_HINT',
      'OPTION_KEY',
    ],
  },
  {
    file: 'src/switcher/format.ts',
    purpose:
      'Pure helpers: formatting, naming, and small predicates with no React or IPC state.',
    items: [
      'isTranscriptOnlySession',
      'switchStamp',
      'sleep',
      'acceleratorToSymbols',
      'formatRelativeTime',
      'formatUptime',
      'formatMb',
      'nextListName',
    ],
  },
  {
    file: 'src/switcher/electron-actions.ts',
    purpose:
      'Thin wrappers over window.electronAPI and the local server used by the switcher (and by popup.tsx).',
    items: [
      'SERVER_URL',
      'invokeVSCode',
      'hideApp',
      'searchWorkingFolder',
      'openFolderSelector',
      'closeAppClick',
      'fetchVSCodeBasedIDESqlite',
      'deleteVSCodeBasedIDESqliteRecord',
      'fetchWorkingFolder',
      'saveWorkingFolder',
    ],
  },
  {
    file: 'src/switcher/home-dir.ts',
    purpose:
      'The home directory, fetched once from main at load and cached for synchronous path shortening.',
    items: [
      '_homeDir',
      '_homePrefix',
      { expression: 'window.electronAPI?.getHomeDir?.()' },
      'getHomeDir',
      'shortenPath',
    ],
  },
  {
    file: 'src/switcher/OptionUI.tsx',
    purpose: 'The project-list row renderer passed to react-select.',
    items: ['OptionUI'],
  },
  {
    file: 'src/switcher/TooltipLayer.tsx',
    purpose:
      'The window-wide tooltip layer that replaces native title tooltips.',
    items: ['TooltipLayer'],
  },
];

export interface Target {
  source: string;
  anchors: string[];
  manifest: ModuleSpec[];
  /** Written into each new module's header: which step of the plan. */
  step: string;
}

const TARGETS: Record<string, Target> = {
  switcher: {
    source: 'src/switcher-ui.tsx',
    anchors: ['SwitcherApp'],
    manifest: MANIFEST,
    step: 'phase 1',
  },
  ...RENDERER_TARGETS,
};

let ACTIVE: ModuleSpec[] = MANIFEST;
let STEP = 'phase 1';

const useTarget = (name: string) => {
  // An own key only: `--target toString` must be refused, not inherited.
  const t = Object.prototype.hasOwnProperty.call(TARGETS, name)
    ? TARGETS[name]
    : fail(
        `unknown --target ${name} (known: ${Object.keys(TARGETS).join(', ')})`,
      );
  SOURCE = t.source;
  ANCHORS = t.anchors;
  ACTIVE = t.manifest;
  STEP = t.step;
};

// ---------------------------------------------------------------------------

class Refusal extends Error {}

const fail = (msg: string): never => {
  throw new Refusal(msg);
};

const itemLabel = (it: Item) =>
  typeof it === 'string' ? it : `<expression ${it.expression}>`;

interface Args {
  root: string;
  target: string;
  check: boolean;
  dryRun: boolean;
  /** A git ref of the unsplit base: compare the split result against it. */
  verify?: string;
}

const parseArgs = (argv: string[]): Args => {
  const args: Args = {
    root: path.resolve(__dirname, '..', '..'),
    target: 'switcher',
    check: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root')
      args.root = path.resolve(argv[++i] ?? fail('--root needs a path'));
    else if (a === '--target')
      args.target = argv[++i] ?? fail('--target needs a name');
    else if (a === '--check') args.check = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--verify')
      args.verify = argv[++i] ?? fail('--verify needs a git ref');
    else fail(`unknown argument: ${a}`);
  }
  return args;
};

/** Names a top-level statement binds, or [] for anything else. */
const boundNames = (s: Statement): string[] => {
  if (Node.isVariableStatement(s))
    return s.getDeclarations().map((d) => d.getName());
  if (
    Node.isFunctionDeclaration(s) ||
    Node.isClassDeclaration(s) ||
    Node.isInterfaceDeclaration(s) ||
    Node.isTypeAliasDeclaration(s) ||
    Node.isEnumDeclaration(s)
  ) {
    const n = s.getName();
    return n ? [n] : [];
  }
  return [];
};

const findItem = (sf: SourceFile, it: Item): Statement[] => {
  if (typeof it === 'string')
    return sf.getStatements().filter((s) => boundNames(s).includes(it));
  return sf
    .getStatements()
    .filter(
      (s) =>
        Node.isExpressionStatement(s) && s.getText().includes(it.expression),
    );
};

/** The top-level statement of `sf` that contains compiler node `n`, if any. */
const topLevelOf = (
  n: ts.Node,
  sf: ts.SourceFile,
): ts.Statement | undefined => {
  let cur: ts.Node | undefined = n;
  while (cur && cur.parent && cur.parent !== sf) cur = cur.parent;
  return cur && cur.parent === sf ? (cur as ts.Statement) : undefined;
};

/** Is `decl` the binding a top-level statement or an import introduces (not a nested one)? */
const isTopLevelBinding = (decl: ts.Node, sf: ts.SourceFile): boolean => {
  if (decl.getSourceFile() !== sf) return false;
  if (ts.isVariableDeclaration(decl)) {
    return (
      ts.isVariableDeclarationList(decl.parent) &&
      decl.parent.parent?.parent === sf
    );
  }
  if (
    ts.isFunctionDeclaration(decl) ||
    ts.isClassDeclaration(decl) ||
    ts.isInterfaceDeclaration(decl) ||
    ts.isTypeAliasDeclaration(decl) ||
    ts.isEnumDeclaration(decl)
  ) {
    return decl.parent === sf;
  }
  return (
    ts.isImportSpecifier(decl) ||
    ts.isImportClause(decl) ||
    ts.isNamespaceImport(decl)
  );
};

const isWriteTarget = (id: ts.Identifier): boolean => {
  const p = id.parent;
  if (ts.isBinaryExpression(p) && p.left === id) {
    const k = p.operatorToken.kind;
    return (
      k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment
    );
  }
  if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) {
    return (
      p.operator === ts.SyntaxKind.PlusPlusToken ||
      p.operator === ts.SyntaxKind.MinusMinusToken
    );
  }
  return false;
};

/** Resolve an identifier to the declarations of the value/type it names. */
const declsOf = (
  checker: ts.TypeChecker,
  id: ts.Identifier,
): readonly ts.Declaration[] => {
  const p = id.parent;
  const sym =
    ts.isShorthandPropertyAssignment(p) && p.name === id
      ? checker.getShorthandAssignmentValueSymbol(p)
      : checker.getSymbolAtLocation(id);
  return sym?.declarations ?? [];
};

const identifiersIn = (n: ts.Node): ts.Identifier[] => {
  const out: ts.Identifier[] = [];
  const walk = (x: ts.Node) => {
    if (ts.isIdentifier(x)) out.push(x);
    ts.forEachChild(x, walk);
  };
  walk(n);
  return out;
};

/** One binding a moved statement needs from one of the source's own imports. */
interface ImportNeed {
  spec: string; // module specifier as written in the source
  kind: 'default' | 'named' | 'namespace';
  imported: string; // name exported by the module ('default' for default)
  local: string;
  typeOnly: boolean;
}

const relSpec = (fromFile: string, toFile: string): string => {
  let r = path.relative(path.dirname(fromFile), toFile).replace(/\\/g, '/');
  r = r.replace(/\.(tsx?|jsx?)$/, '');
  return r.startsWith('.') ? r : `./${r}`;
};

const rebaseSpec = (spec: string, fromFile: string, toFile: string): string => {
  if (!spec.startsWith('.')) return spec;
  return relSpec(toFile, path.resolve(path.dirname(fromFile), spec));
};

/** Render import statements, one per module specifier (namespace imports apart). */
const renderImports = (needs: ImportNeed[]): string => {
  const bySpec = new Map<string, ImportNeed[]>();
  for (const n of needs) {
    const key = n.kind === 'namespace' ? `${n.spec}\0ns\0${n.local}` : n.spec;
    const list = bySpec.get(key) ?? [];
    if (!list.some((x) => x.local === n.local)) list.push(n);
    bySpec.set(key, list);
  }
  const lines: string[] = [];
  const byName = (a: string, b: string) =>
    a.toLowerCase().localeCompare(b.toLowerCase());
  // Packages first, then relative paths; names alphabetical (CLAUDE.md).
  const order = [...bySpec.values()].sort((a, b) => {
    const ra = a[0].spec.startsWith('.') ? 1 : 0;
    const rb = b[0].spec.startsWith('.') ? 1 : 0;
    return ra - rb || byName(a[0].spec, b[0].spec);
  });
  for (const list of order) {
    list.sort((a, b) => byName(a.local, b.local));
    const spec = list[0].spec;
    const ns = list.find((n) => n.kind === 'namespace');
    if (ns) {
      lines.push(
        `import ${ns.typeOnly ? 'type ' : ''}* as ${ns.local} from '${spec}';`,
      );
      continue;
    }
    const def = list.find((n) => n.kind === 'default');
    const named = list.filter((n) => n.kind === 'named');
    const allType = list.every((n) => n.typeOnly);
    const namedText = named
      .map((n) => {
        const base =
          n.imported === n.local ? n.local : `${n.imported} as ${n.local}`;
        return !allType && n.typeOnly ? `type ${base}` : base;
      })
      .join(', ');
    const parts = [
      def?.local,
      named.length ? `{ ${namedText} }` : undefined,
    ].filter(Boolean);
    lines.push(
      `import ${allType ? 'type ' : ''}${parts.join(', ')} from '${spec}';`,
    );
  }
  return lines.join('\n');
};

const wrap = (s: string, width: number): string[] => {
  const out: string[] = [];
  let line = '';
  for (const w of s.split(/\s+/)) {
    if (line && line.length + 1 + w.length > width) {
      out.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  return out;
};

/** Lines as `wc -l` counts them. */
const lineCount = (s: string) => (s.match(/\n/g) ?? []).length;

const formatTs = async (code: string, filePath: string): Promise<string> => {
  // prettier 3 is a CommonJS-compatible async API; format only text we generate.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const prettier = require('prettier');
  const cfg = (await prettier.resolveConfig(filePath)) ?? {};
  return prettier.format(code, {
    ...cfg,
    parser: 'typescript',
    filepath: filePath,
  });
};

/** Character range of a statement plus the comments attached to it (no blank line between). */
const cutRange = (text: string, s: ts.Statement): [number, number] => {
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
  return [lineStart, nl === -1 ? text.length : nl + 1];
};

/** Remove ranges (sorted, non-overlapping) and leave at most one blank line at each seam. */
const cutText = (text: string, ranges: [number, number][]): string => {
  let out = text;
  for (const [a, b] of [...ranges].sort((x, y) => y[0] - x[0])) {
    const left = out.slice(0, a);
    const right = out.slice(b);
    const blank = /\n\n$/.test(left) || /^\n/.test(right) || a === 0;
    out =
      left.replace(/\n+$/, '\n') +
      (blank && left.length ? '\n' : '') +
      right.replace(/^\n+/, '');
  }
  return out;
};

const diagKey = (d: ts.Diagnostic) =>
  `${d.file ? path.basename(d.file.fileName) : ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;

// ---------------------------------------------------------------------------
// --verify <ref>: proof that a split changed nothing but where code lives.
//
//  1. Every MANIFEST item is found exactly once in its module, and its text
//     (with the comments the cut took along) equals the original statement at
//     <ref>, or equals it with `export ` added in front of the declaration.
//  2. SOURCE, with those statements cut out of the <ref> version the same way
//     the codemod cuts them, equals today's SOURCE once import declarations are
//     removed from both. Each module keeps its items in source order and
//     holds nothing else but its imports and the header comment.
//  3. Every other file under src/ that existed at <ref> and differs from it
//     differs only in its import declarations.

const git = (root: string, ...argv: string[]): string =>
  execFileSync('git', ['-C', root, ...argv], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // A file new since <ref> makes `git show` fail on purpose; callers catch it.
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** The text with every top-level import declaration (and its line) removed. */
const withoutImports = (text: string, fileName: string): string => {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const ranges = sf.statements
    .filter(ts.isImportDeclaration)
    .map((s): [number, number] => {
      const end = s.getEnd();
      const nl = text.indexOf('\n', end);
      const lineEnd = nl === -1 ? text.length : nl;
      // Take the rest of the line only when it holds nothing but blanks or a
      // line comment: a statement after the import's `;` must stay visible.
      return /^[ \t]*(\/\/.*)?$/.test(text.slice(end, lineEnd))
        ? [s.getStart(), nl === -1 ? text.length : nl + 1]
        : [s.getStart(), end];
    });
  let out = text;
  for (const [a, b] of ranges.sort((x, y) => y[0] - x[0])) {
    // Collapse blank lines only at the seam this removal makes, never inside
    // the rest of the file (a literal's newlines are part of its value).
    const left = out.slice(0, a);
    const right = out.slice(b);
    const l = left.length - left.replace(/\n+$/, '').length;
    const r = right.length - right.replace(/^\n+/, '').length;
    const head = left.slice(0, left.length - l);
    out = head + '\n'.repeat(head ? Math.min(l + r, 2) : 0) + right.slice(r);
  }
  return out;
};

const verify = (root: string, ref: string): void => {
  const mem = new Project({ useInMemoryFileSystem: true });
  const origText = git(root, 'show', `${ref}:${SOURCE}`);
  const orig = mem.createSourceFile('/orig.tsx', origText);
  const problems: string[] = [];
  const ranges: [number, number][] = [];
  let same = 0;
  let plusExport = 0;
  for (const spec of ACTIVE) {
    const abs = path.join(root, spec.file);
    if (!fs.existsSync(abs)) {
      problems.push(`${spec.file} does not exist`);
      continue;
    }
    const tgtText = fs.readFileSync(abs, 'utf8');
    const tgt = mem.createSourceFile(`/${spec.file}`, tgtText);
    const placed: { from: number; at: number; range: [number, number] }[] = [];
    for (const it of spec.items) {
      const o = findItem(orig, it);
      const t = findItem(tgt, it);
      if (o.length !== 1 || t.length !== 1) {
        problems.push(
          `${itemLabel(it)}: ${o.length} statement(s) at ${ref}, ${t.length} in ${spec.file}`,
        );
        continue;
      }
      const os = o[0].compilerNode as ts.Statement;
      const tsn = t[0].compilerNode as ts.Statement;
      const [oa, ob] = cutRange(origText, os);
      ranges.push([oa, ob]);
      const oChunk = origText.slice(oa, ob).replace(/\n+$/, '');
      const [ta, tb] = cutRange(tgtText, tsn);
      placed.push({ from: oa, at: ta, range: [ta, tb] });
      const tChunk = tgtText.slice(ta, tb).replace(/\n+$/, '');
      const at = os.getStart() - oa;
      const exported = `${oChunk.slice(0, at)}export ${oChunk.slice(at)}`;
      if (tChunk === oChunk) same++;
      else if (tChunk === exported) plusExport++;
      else
        problems.push(`${itemLabel(it)} in ${spec.file} differs from ${ref}`);
    }
    // The whole module, not only its items: they keep their source order, and
    // nothing is left once they and the imports are cut out but the header
    // comment the codemod writes.
    const byOrigin = [...placed].sort((x, y) => x.from - y.from);
    if (byOrigin.some((p, i) => i > 0 && p.at < byOrigin[i - 1].at))
      problems.push(`${spec.file} has its statements in a different order`);
    const rest = withoutImports(
      cutText(
        tgtText,
        placed.map((p) => p.range),
      ),
      spec.file,
    );
    if (!/^\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*$/.test(rest))
      problems.push(
        `${spec.file} holds more than its manifest items, imports and header`,
      );
  }

  const expected = withoutImports(cutText(origText, ranges), SOURCE);
  const actual = withoutImports(
    fs.readFileSync(path.join(root, SOURCE), 'utf8'),
    SOURCE,
  );
  if (expected !== actual)
    problems.push(
      `${SOURCE} differs from ${ref} outside its imports and the moved statements`,
    );

  const manifestFiles = new Set(ACTIVE.map((m) => m.file));
  // Another target's source and modules are that target's to verify: one
  // PR may split several files against one base (run --verify per target).
  // Such a file is still checked like any other; only a change outside its
  // imports is left to its own target instead of failing this one.
  const otherTargets = new Set(
    Object.values(TARGETS)
      .filter((t) => t.source !== SOURCE)
      .flatMap((t) => [t.source, ...t.manifest.map((m) => m.file)]),
  );
  const skipped: string[] = [];
  const changed = git(root, 'diff', '--name-only', ref, '--', 'src')
    .split('\n')
    .filter((f) => f && f !== SOURCE && !manifestFiles.has(f));
  const importOnly: string[] = [];
  for (const f of changed) {
    const abs = path.join(root, f);
    if (!fs.existsSync(abs)) {
      problems.push(`${f} was deleted`);
      continue;
    }
    let before: string;
    try {
      before = git(root, 'show', `${ref}:${f}`);
    } catch {
      if (otherTargets.has(f)) skipped.push(f);
      else console.log(`note  ${f} is new since ${ref} (not part of the split)`);
      continue;
    }
    if (!/\.(tsx?|jsx?)$/.test(f)) {
      problems.push(`${f} changed`);
      continue;
    }
    if (
      withoutImports(before, f) ===
      withoutImports(fs.readFileSync(abs, 'utf8'), f)
    )
      importOnly.push(f);
    else if (otherTargets.has(f)) skipped.push(f);
    else problems.push(`${f} changed outside its imports`);
  }

  const total = ACTIVE.reduce((n, m) => n + m.items.length, 0);
  console.log(
    `verify against ${ref}: ${same + plusExport} of ${total} moved statements byte-identical (${same} as is, ${plusExport} with \`export \` added)`,
  );
  console.log(
    `  ${SOURCE}: identical to ${ref} outside imports and the moved statements: ${expected === actual ? 'yes' : 'NO'}`,
  );
  for (const f of importOnly) console.log(`  ${f}: only import lines changed`);
  for (const f of skipped)
    console.log(`  ${f}: another target's file (verify that target)`);
  if (problems.length) fail(`verify failed:\n  - ${problems.join('\n  - ')}`);
};

// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = args.root;
  useTarget(args.target);
  if (args.verify) return verify(root, args.verify);
  const tsconfig = path.join(root, 'tsconfig.json');
  const sourcePath = path.join(root, SOURCE);
  if (!fs.existsSync(tsconfig)) fail(`no tsconfig.json under ${root}`);
  if (!fs.existsSync(sourcePath)) fail(`no ${SOURCE} under ${root}`);

  const project = new Project({
    tsConfigFilePath: tsconfig,
    manipulationSettings: { quoteKind: QuoteKind.Single },
  });
  const program = project.getProgram().compilerObject;
  const checker = program.getTypeChecker();
  const source = project.getSourceFileOrThrow(sourcePath);
  const srcTs = source.compilerNode;
  const text = source.getFullText();

  for (const a of ANCHORS) {
    if (findItem(source, a).length !== 1)
      fail(
        `anchor ${a} not found in ${SOURCE}: this is not the file this codemod knows`,
      );
  }

  // ---- 1. state of each module ---------------------------------------------
  type Planned = { spec: ModuleSpec; abs: string; stmts: Statement[] };
  const todo: Planned[] = [];
  const problems: string[] = [];
  for (const spec of ACTIVE) {
    const abs = path.join(root, spec.file);
    const target =
      project.getSourceFile(abs) ??
      (fs.existsSync(abs) ? project.addSourceFileAtPath(abs) : undefined);
    const inSrc = spec.items.map((it) => findItem(source, it));
    const inTgt = spec.items.map((it) => (target ? findItem(target, it) : []));
    const allMoved =
      inSrc.every((x) => x.length === 0) && inTgt.every((x) => x.length === 1);
    if (allMoved) {
      console.log(
        `skip  ${spec.file}: already split (${spec.items.length} items)`,
      );
      continue;
    }
    spec.items.forEach((it, i) => {
      if (inSrc[i].length === 0 && inTgt[i].length === 0)
        problems.push(
          `${spec.file}: ${itemLabel(it)} is missing from ${SOURCE} and from the target`,
        );
      else if (inSrc[i].length > 1)
        problems.push(
          `${spec.file}: ${itemLabel(it)} matches ${inSrc[i].length} statements in ${SOURCE}`,
        );
      else if (inSrc[i].length === 1 && inTgt[i].length > 0)
        problems.push(
          `${spec.file}: ${itemLabel(it)} exists in both ${SOURCE} and the target`,
        );
      else if (inSrc[i].length === 0)
        problems.push(
          `${spec.file}: ${itemLabel(it)} already moved while others are not (half-split module)`,
        );
      else if (
        Node.isVariableStatement(inSrc[i][0]) &&
        inSrc[i][0].getDeclarations().length !== 1
      )
        problems.push(
          `${spec.file}: ${itemLabel(it)} shares its statement with other declarations`,
        );
    });
    if (target && inSrc.some((x) => x.length > 0))
      problems.push(
        `${spec.file} exists but ${SOURCE} still has its items: refusing to overwrite a file this run did not create`,
      );
    if (!problems.length)
      todo.push({ spec, abs, stmts: inSrc.map((x) => x[0]) });
  }
  if (problems.length)
    fail(`base does not match the manifest:\n  - ${problems.join('\n  - ')}`);
  if (!todo.length) {
    console.log('nothing to do: every module is already split');
    return;
  }

  // ---- 2. dependency analysis ------------------------------------------------
  const moduleOfStmt = new Map<ts.Statement, Planned>();
  for (const p of todo)
    for (const s of p.stmts)
      moduleOfStmt.set(s.compilerNode as ts.Statement, p);

  const needsOf = new Map<Planned, ImportNeed[]>(todo.map((p) => [p, []]));
  const exported = new Set<ts.Statement>(); // moved statements another module needs
  const deps = new Map<Planned, Set<Planned>>(todo.map((p) => [p, new Set()]));
  const sourceNeeds: ImportNeed[] = [];
  const importUse = new Map<ts.Node, { kept: number; moved: number }>();
  const violations: string[] = [];

  const importNeedFor = (decl: ts.Node, local: string): ImportNeed => {
    const importDecl = topLevelOf(decl, srcTs) as ts.ImportDeclaration;
    const spec = (importDecl.moduleSpecifier as ts.StringLiteral).text;
    const clauseTypeOnly = !!importDecl.importClause?.isTypeOnly;
    if (ts.isNamespaceImport(decl))
      return {
        spec,
        kind: 'namespace',
        imported: '*',
        local,
        typeOnly: clauseTypeOnly,
      };
    if (ts.isImportClause(decl))
      return {
        spec,
        kind: 'default',
        imported: 'default',
        local,
        typeOnly: clauseTypeOnly,
      };
    const s = decl as ts.ImportSpecifier;
    return {
      spec,
      kind: 'named',
      imported: (s.propertyName ?? s.name).text,
      local,
      typeOnly: clauseTypeOnly || s.isTypeOnly,
    };
  };

  const nameOfStmt = (s: ts.Statement) =>
    boundNames(source.getStatements().find((x) => x.compilerNode === s)!)[0] ??
    '<expression>';

  const visit = (owner: ts.Statement, ownerMod: Planned | undefined) => {
    for (const id of identifiersIn(owner)) {
      for (const decl of declsOf(checker, id)) {
        if (!isTopLevelBinding(decl, srcTs)) continue;
        const top = topLevelOf(decl, srcTs)!;
        if (ts.isImportDeclaration(top)) {
          if (top === owner) continue;
          const use = importUse.get(decl) ?? { kept: 0, moved: 0 };
          if (ownerMod) {
            use.moved++;
            const need = importNeedFor(decl, id.text);
            need.spec = rebaseSpec(need.spec, sourcePath, ownerMod.abs);
            needsOf.get(ownerMod)!.push(need);
          } else use.kept++;
          importUse.set(decl, use);
          continue;
        }
        if (top === owner) continue;
        const declMod = moduleOfStmt.get(top);
        if (!declMod) {
          if (ownerMod)
            violations.push(
              `${nameOfStmt(owner)} (-> ${ownerMod.spec.file}) uses ${id.text}, which stays in ${SOURCE}`,
            );
          continue;
        }
        if (isWriteTarget(id) && declMod !== ownerMod) {
          violations.push(
            `${id.text} is assigned outside its new module ${declMod.spec.file}`,
          );
        }
        if (declMod === ownerMod) continue;
        exported.add(top);
        const typeOnly =
          ts.isInterfaceDeclaration(top) || ts.isTypeAliasDeclaration(top);
        const need: ImportNeed = {
          spec: '',
          kind: 'named',
          imported: id.text,
          local: id.text,
          typeOnly,
        };
        if (ownerMod) {
          deps.get(ownerMod)!.add(declMod);
          needsOf
            .get(ownerMod)!
            .push({ ...need, spec: relSpec(ownerMod.abs, declMod.abs) });
        } else {
          sourceNeeds.push({ ...need, spec: relSpec(sourcePath, declMod.abs) });
        }
      }
    }
  };

  for (const s of source.getStatements()) {
    const st = s.compilerNode as ts.Statement;
    visit(st, moduleOfStmt.get(st));
  }

  // Other files that import a moved name from switcher-ui.
  const importerEdits: {
    file: SourceFile;
    decl: ImportDeclaration;
    moves: Map<Planned, string[]>;
  }[] = [];
  const movedByName = new Map<string, { mod: Planned; stmt: ts.Statement }>();
  for (const p of todo)
    for (const s of p.stmts)
      for (const n of boundNames(s))
        movedByName.set(n, { mod: p, stmt: s.compilerNode as ts.Statement });
  for (const sf of project.getSourceFiles()) {
    if (sf === source) continue;
    for (const decl of [
      ...sf.getImportDeclarations(),
      ...sf.getExportDeclarations(),
    ]) {
      if (decl.getModuleSpecifierSourceFile() !== source) continue;
      if (Node.isExportDeclaration(decl)) {
        const hit = decl
          .getNamedExports()
          .filter((e) => movedByName.has(e.getName()));
        if (hit.length || !decl.hasNamedExports())
          violations.push(
            `${sf.getFilePath()} re-exports from ${SOURCE}; update it by hand`,
          );
        continue;
      }
      if (decl.getNamespaceImport()) {
        violations.push(
          `${sf.getFilePath()} imports ${SOURCE} as a namespace; update it by hand`,
        );
        continue;
      }
      const moves = new Map<Planned, string[]>();
      for (const ni of decl.getNamedImports()) {
        const hit = movedByName.get(ni.getName());
        if (!hit) continue;
        exported.add(hit.stmt);
        moves.set(hit.mod, [...(moves.get(hit.mod) ?? []), ni.getText()]);
      }
      if (moves.size)
        importerEdits.push({
          file: sf,
          decl: decl as ImportDeclaration,
          moves,
        });
    }
  }

  // Cycles among the new modules.
  const state = new Map<Planned, 'visiting' | 'done'>();
  const dfs = (m: Planned, trail: string[]) => {
    if (state.get(m) === 'done') return;
    if (state.get(m) === 'visiting')
      violations.push(`import cycle: ${[...trail, m.spec.file].join(' -> ')}`);
    else {
      state.set(m, 'visiting');
      for (const d of deps.get(m)!) dfs(d, [...trail, m.spec.file]);
      state.set(m, 'done');
    }
  };
  todo.forEach((m) => dfs(m, []));

  if (violations.length)
    fail(`unsafe to move:\n  - ${[...new Set(violations)].join('\n  - ')}`);

  console.log(
    `plan: ${todo.length} module(s), ${todo.reduce((n, p) => n + p.stmts.length, 0)} statement(s)`,
  );
  for (const p of todo) {
    const d = [...deps.get(p)!].map((x) => path.basename(x.spec.file));
    console.log(
      `  ${p.spec.file}: ${p.spec.items.length} item(s)${d.length ? `, imports ${d.join(', ')}` : ''}`,
    );
  }
  for (const e of importerEdits)
    console.log(
      `  repoint import in ${path.relative(root, e.file.getFilePath())}`,
    );
  if (args.check) return;

  // ---- 3. diagnostics before ---------------------------------------------------
  const touched = new Set<SourceFile>([
    source,
    ...importerEdits.map((e) => e.file),
  ]);
  const before = new Map<string, number>();
  for (const sf of touched)
    for (const d of program.getSemanticDiagnostics(sf.compilerNode))
      before.set(diagKey(d), (before.get(diagKey(d)) ?? 0) + 1);

  // ---- 4. build new modules -------------------------------------------------------
  const linesBefore = lineCount(text);
  const ranges: [number, number][] = [];
  const created: SourceFile[] = [];
  for (const p of todo) {
    let body = '';
    let prevEnd = -1;
    for (const s of p.stmts) {
      const st = s.compilerNode as ts.Statement;
      const [a, b] = cutRange(text, st);
      ranges.push([a, b]);
      let chunk = text.slice(a, b).replace(/\n+$/, '');
      const hasExport = !!ts
        .getModifiers(st as ts.HasModifiers)
        ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!hasExport && exported.has(st) && !Node.isExpressionStatement(s)) {
        const at = st.getStart() - a;
        chunk = `${chunk.slice(0, at)}export ${chunk.slice(at)}`;
      }
      // Statements that were adjacent in the source stay adjacent; any other
      // seam gets one blank line.
      body += body ? (a === prevEnd ? '\n' : '\n\n') : '';
      body += chunk;
      prevEnd = b;
    }
    const header = [
      '/**',
      ...wrap(p.spec.purpose, 74).map((l) => ` * ${l}`),
      ' *',
      ` * Split out of ${SOURCE} by scripts/split/split-switcher.ts`,
      ` * (docs/refactor-split-plan.md, ${STEP}). The code below is unchanged.`,
      ' */',
      '',
    ].join('\n');
    const imports = needsOf.get(p)!.length
      ? await formatTs(renderImports(needsOf.get(p)!), p.abs)
      : '';
    const full = `${header}${imports}\n${body}\n`;
    created.push(project.createSourceFile(p.abs, full, { overwrite: false }));
  }

  // ---- 5. edit switcher-ui.tsx ----------------------------------------------------
  const toDrop = [...importUse.entries()]
    .filter(([, u]) => u.kept === 0 && u.moved > 0)
    .map(([d]) => d);
  const dropLocals = new Set(
    toDrop.map((d) =>
      ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d)
        ? d.name!.text
        : '',
    ),
  );
  source.replaceWithText(cutText(text, ranges));
  for (const imp of source.getImportDeclarations()) {
    for (const ni of imp.getNamedImports()) {
      if (dropLocals.has((ni.getAliasNode() ?? ni.getNameNode()).getText()))
        ni.remove();
    }
    const def = imp.getDefaultImport();
    if (def && dropLocals.has(def.getText())) imp.removeDefaultImport();
    const ns = imp.getNamespaceImport();
    if (ns && dropLocals.has(ns.getText())) imp.remove();
    else if (
      !imp.getDefaultImport() &&
      !imp.getNamespaceImport() &&
      imp.getNamedImports().length === 0 &&
      imp.getImportClause()
    )
      imp.remove();
  }
  if (sourceNeeds.length) {
    const lastImport = source.getImportDeclarations().slice(-1)[0];
    const idx = lastImport ? lastImport.getChildIndex() + 1 : 0;
    source.insertStatements(
      idx,
      (await formatTs(renderImports(sourceNeeds), sourcePath)).trimEnd(),
    );
  }

  // ---- 6. repoint importers ---------------------------------------------------------
  for (const e of importerEdits) {
    const fileAbs = e.file.getFilePath();
    let idx = e.decl.getChildIndex() + 1;
    const moved = new Set([...e.moves.values()].flat());
    for (const ni of e.decl.getNamedImports())
      if (moved.has(ni.getText())) ni.remove();
    const emptied =
      !e.decl.getDefaultImport() && e.decl.getNamedImports().length === 0;
    // `import type { … }` stays type-only: a value import of the new module
    // would run its load-time code (SERVER_URL, the home-dir fetch).
    const typeOnly = e.decl.isTypeOnly() ? 'type ' : '';
    for (const [mod, names] of e.moves) {
      e.file.insertStatements(
        idx++,
        `import ${typeOnly}{ ${names.join(', ')} } from '${relSpec(fileAbs, mod.abs)}';`,
      );
    }
    if (emptied) e.decl.remove();
  }

  // ---- 7. diagnostics after; write only if nothing new ---------------------------------
  const afterProgram = project.getProgram().compilerObject;
  const after = new Map<string, number>();
  for (const sf of [...touched, ...created]) {
    const csf = afterProgram.getSourceFile(sf.getFilePath());
    for (const d of afterProgram.getSemanticDiagnostics(csf))
      after.set(diagKey(d), (after.get(diagKey(d)) ?? 0) + 1);
    for (const d of afterProgram.getSyntacticDiagnostics(csf))
      after.set(diagKey(d), (after.get(diagKey(d)) ?? 0) + 1);
  }
  const fresh = [...after.entries()]
    .filter(([k, n]) => n > (before.get(k) ?? 0))
    .map(([k]) => k);
  if (fresh.length)
    fail(
      `the split would add TypeScript errors; nothing written:\n  - ${fresh.join('\n  - ')}`,
    );

  const linesAfter = lineCount(source.getFullText());
  console.log(`\n${SOURCE}: ${linesBefore} -> ${linesAfter} lines`);
  for (const sf of created)
    console.log(
      `  + ${path.relative(root, sf.getFilePath())}: ${lineCount(sf.getFullText())} lines`,
    );

  if (args.dryRun) {
    console.log('\n--dry-run: nothing written');
    return;
  }
  await project.save();
  console.log(
    '\nwritten. Verify with: yarn test && npx tsc --noEmit -p . && yarn lint',
  );
}

main().catch((e) => {
  if (e instanceof Refusal) {
    console.error(`split-switcher: REFUSED — ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});
