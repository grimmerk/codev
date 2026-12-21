/**
 * Box ④ codemod (docs/refactor-split-plan.md §8): moves runs of top-level
 * `ipcMain.handle/on` registrations out of `src/main.ts` into
 * `register…Ipc()` functions under `src/main/ipc/`, called from main.ts at
 * the exact place the statements were (registration order is unchanged).
 *
 *   ts-node --transpile-only scripts/split/split-main-ipc.ts [--check]
 *   ts-node --transpile-only scripts/split/split-main-ipc.ts --verify <ref>
 *
 * A group may read top-level bindings of main.ts other than imports only
 * when each is a `const` (or a function declaration) declared before the
 * group: those never change, so main.ts passes them once, in a `deps` object
 * (`registerXIpc({ a, b })`), and the function's first line unpacks it under
 * the same names (`const { a, b } = deps;`). The handlers then move unchanged
 * except for a two-space indent. A `let` (module state such as
 * `switcherWindow` or `appMode`, which main.ts reassigns) is refused: passing
 * its value would freeze it, and a getter would change the handler's code.
 * Groups whose module exists and whose channels are gone from main.ts are
 * already split and skipped. Refuses when:
 *  - a group's first/last channel is not found exactly once, or the run
 *    between them holds anything but ipcMain registrations (and comments);
 *  - a moved statement reads a main.ts `let`, or a `const` declared after
 *    the group (it would be in its temporal dead zone when main.ts builds
 *    the deps object);
 *  - an import the group needs is declared after the group in main.ts (the
 *    new module would load that module earlier than main.ts does today);
 *  - a moved statement holds a multi-line string or template literal (the
 *    indent would change its value);
 *  - the result has a TypeScript diagnostic main.ts did not have.
 *
 * `--verify <ref>` writes nothing: the set of IPC channel names registered
 * anywhere under src/ (static scan) is equal at <ref> and now; every moved
 * statement equals the original once the two-space indent is removed; and
 * main.ts equals the <ref> version with each run replaced by its import and
 * call.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

interface Group {
  file: string; // relative to the checkout root
  fn: string;
  purpose: string;
  first: string; // first channel of the run
  last: string; // last channel of the run
}

export const GROUPS: Group[] = [
  {
    file: 'src/main/ipc/session-settings.ts',
    fn: 'registerSessionSettingsIpc',
    purpose:
      'Settings of the Sessions tab: the terminal app and mode a session opens in, and the two Session Preview settings.',
    first: 'get-session-terminal-app',
    last: 'set-session-preview-assistant-reply',
  },
  {
    file: 'src/main/ipc/session-listing.ts',
    fn: 'registerSessionListingIpc',
    purpose:
      'Reading Claude Code sessions for the Sessions tab: the list, search, full-text search and lookup by id.',
    first: 'get-claude-sessions',
    last: 'get-sessions-by-ids',
  },
  // Step 2: groups that read main.ts constants, passed in `deps`.
  {
    file: 'src/main/ipc/projects.ts',
    fn: 'registerProjectsIpc',
    purpose:
      'The Projects tab: open a project in the IDE, the working-folder search, alerts, and the home directory.',
    first: 'invoke-vscode',
    last: 'get-home-dir',
  },
  {
    file: 'src/main/ipc/accounts.ts',
    fn: 'registerAccountsIpc',
    purpose:
      'Settings → Accounts: Codex accounts, and removing, renaming, sharing and syncing Claude Code accounts.',
    first: 'codex-accounts-add',
    last: 'accounts-shell-hook',
  },
  {
    file: 'src/main/ipc/settings-windows.ts',
    fn: 'registerSettingsWindowsIpc',
    purpose: 'Opening the separate settings window on one of its pages.',
    first: 'open-settings',
    last: 'open-ide-settings',
  },
  {
    file: 'src/main/ipc/session-marks.ts',
    fn: 'registerSessionMarksIpc',
    purpose: 'Session pins: read the marks, pin, unpin, and restore pins.',
    first: 'get-session-marks',
    last: 'restore-pins',
  },
  {
    file: 'src/main/ipc/live-sessions.ts',
    fn: 'registerLiveSessionsIpc',
    purpose:
      'Running sessions: keep a list, the live list, background sessions, terminal-gone sessions, and detecting sessions and terminal apps.',
    first: 'keep-session-list',
    last: 'scan-closed-vscode-sessions',
  },
  {
    file: 'src/main/ipc/session-actions.ts',
    fn: 'registerSessionActionsIpc',
    purpose:
      'Acting on a session row: open or resume it, open a list, launch a new session, copy its command or identity.',
    first: 'open-claude-session',
    // Not `copy-text`: it reads `clipboard`, whose inferred type prints as
    // `Clipboard` and names the DOM type here, not Electron's.
    last: 'get-session-identity',
  },
  {
    file: 'src/main/ipc/transcripts.ts',
    fn: 'registerTranscriptsIpc',
    purpose:
      'Reading a transcript for the conversation view, and the memory changes a session made (memsaga).',
    first: 'transcript-open',
    last: 'memsaga-diff',
  },
  {
    file: 'src/main/ipc/session-extras.ts',
    fn: 'registerSessionExtrasIpc',
    purpose:
      'Replies, row enrichment and previews, project branches, and the active IDE projects.',
    first: 'deliver-reply',
    last: 'detect-active-ide-projects',
  },
];

const SOURCE = 'src/main.ts';
const root = path.resolve(__dirname, '..', '..');

class Refusal extends Error {}
const fail = (m: string): never => {
  throw new Refusal(m);
};

const channelOf = (s: ts.Statement): string | undefined => {
  if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression))
    return undefined;
  const c = s.expression;
  if (
    !ts.isPropertyAccessExpression(c.expression) ||
    c.expression.expression.getText() !== 'ipcMain' ||
    !['handle', 'on', 'once'].includes(c.expression.name.text)
  )
    return undefined;
  const a = c.arguments[0];
  return a && ts.isStringLiteralLike(a) ? a.text : undefined;
};

/** Every channel registered with ipcMain anywhere in `text` (static scan). */
const channelsIn = (text: string): string[] =>
  [
    ...text.matchAll(
      /ipcMain\s*\.\s*(?:handle|on|once)\(\s*['"`]([^'"`]+)['"`]/g,
    ),
  ].map((m) => m[1]);

/** Start of the statement's line, including the comments attached to it. */
const startWithComments = (text: string, s: ts.Statement): number => {
  let from = s.getStart();
  const comments = ts.getLeadingCommentRanges(text, s.getFullStart()) ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    if (/\n[ \t]*\n/.test(text.slice(comments[i].end, from))) break;
    from = comments[i].pos;
  }
  return text.lastIndexOf('\n', from - 1) + 1;
};

const lineEnd = (text: string, pos: number) => {
  const nl = text.indexOf('\n', pos);
  return nl === -1 ? text.length : nl + 1;
};

const indent = (block: string) =>
  block
    .split('\n')
    .map((l) => (l ? `  ${l}` : l))
    .join('\n');
const dedent = (block: string) =>
  block
    .split('\n')
    .map((l) => (l.startsWith('  ') ? l.slice(2) : l))
    .join('\n');

const replacement = (g: Group, deps: string[]) =>
  `import { ${g.fn} } from './${path
    .relative('src', g.file)
    .replace(/\.ts$/, '')}';\n${g.fn}(${deps.length ? `{ ${deps.join(', ')} }` : ''});\n`;

/** The deps a split module unpacks on its first line, or [] for none. */
const depsOf = (mod: string, fn: string): string[] => {
  const m = mod.match(
    new RegExp(`export const ${fn} = \\(deps: \\w+\\): void => \\{\\n  const \\{ ([\\w, ]+) \\} = deps;\\n\\n`),
  );
  return m ? m[1].split(', ') : [];
};

/** Opening of the register function, up to and including the deps line. */
const openingOf = (fn: string, deps: string[], iface: string) =>
  deps.length
    ? `export const ${fn} = (deps: ${iface}): void => {\n  const { ${deps.join(', ')} } = deps;\n\n`
    : `export const ${fn} = (): void => {\n`;

const ifaceName = (fn: string) => `${fn.replace(/^register/, '')}Deps`;

/**
 * Split already: its module exists, and neither end of the group nor any of
 * the module's channels is still registered in main.ts. A group that is
 * partly back in main.ts (a partial undo or a hand edit) is refused, not
 * skipped.
 */
const alreadySplit = (
  sf: ts.SourceFile,
  g: Group,
  moduleText: string | undefined,
): boolean => {
  if (moduleText === undefined) return false;
  const inMain = new Set(
    sf.statements.map(channelOf).filter((c): c is string => !!c),
  );
  // The group's two ends (known from GROUPS even when the module lacks
  // them) and every channel the module holds must all be gone from main.ts.
  // A handler between the ends that stayed only in main.ts is caught by
  // --verify (main.ts would differ from the base with the run cut out).
  const left = [g.first, g.last, ...channelsIn(moduleText)].filter((c) =>
    inMain.has(c),
  );
  if (!left.length) return true;
  return fail(
    `${g.file} exists but ${SOURCE} still registers ${[...new Set(left)].join(', ')}: half split`,
  );
};

/** Identifier texts used anywhere outside import declarations. */
const namesOutsideImports = (sf: ts.SourceFile): Set<string> => {
  const out = new Set<string>();
  const visit = (n: ts.Node) => {
    // A property name (`fs.existsSync`, `{ key: … }`) is not a use of a
    // binding with that name; a shorthand `{ name }` is.
    const p = n.parent;
    const isPropertyName =
      (ts.isPropertyAccessExpression(p) && p.name === n) ||
      (ts.isQualifiedName(p) && p.right === n) ||
      ((ts.isPropertyAssignment(p) ||
        ts.isPropertySignature(p) ||
        ts.isPropertyDeclaration(p) ||
        ts.isMethodDeclaration(p)) &&
        p.name === n);
    if (ts.isIdentifier(n) && !isPropertyName) out.add(n.text);
    ts.forEachChild(n, visit);
  };
  for (const s of sf.statements) if (!ts.isImportDeclaration(s)) visit(s);
  return out;
};

/**
 * Remove the named import specifiers that only the moved code used (names in
 * `candidates` that nothing else in the file mentions). Imports that were
 * unused before the move are not candidates and stay.
 */
const dropUnusedImports = (text: string, candidates: Set<string>): string => {
  const sf = ts.createSourceFile(SOURCE, text, ts.ScriptTarget.Latest, true);
  const used = namesOutsideImports(sf);
  const edits: [number, number, string][] = [];
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s)) continue;
    const nb = s.importClause?.namedBindings;
    if (
      nb &&
      ts.isNamespaceImport(nb) &&
      candidates.has(nb.name.text) &&
      !used.has(nb.name.text) &&
      !s.importClause!.name
    ) {
      edits.push([s.getStart(), lineEnd(text, s.getEnd()), '']);
      continue;
    }
    if (!nb || !ts.isNamedImports(nb)) continue;
    const drop = nb.elements.filter(
      (e) => candidates.has(e.name.text) && !used.has(e.name.text),
    );
    if (!drop.length) continue;
    const keep = nb.elements.filter((e) => !drop.includes(e));
    if (!keep.length && !s.importClause!.name) {
      edits.push([s.getStart(), lineEnd(text, s.getEnd()), '']);
      continue;
    }
    if (s.getText().includes('\n')) {
      // One specifier per line: remove each dropped specifier's line.
      for (const e of drop) {
        const a = text.lastIndexOf('\n', e.getStart()) + 1;
        const b = lineEnd(text, e.getEnd());
        if (!/^\s*[\w$]+(\s+as\s+[\w$]+)?,?\s*$/.test(text.slice(a, b)))
          fail(`import of ${e.name.text} shares its line; edit it by hand`);
        edits.push([a, b, '']);
      }
    } else {
      if (s.importClause!.name)
        fail(`import of ${drop[0].name.text} has a default too; edit by hand`);
      edits.push([
        nb.getStart(),
        nb.getEnd(),
        `{ ${keep.map((e) => e.getText()).join(', ')} }`,
      ]);
    }
  }
  let out = text;
  for (const [a, b, t] of edits.sort((x, y) => y[0] - x[0]))
    out = out.slice(0, a) + t + out.slice(b);
  return out;
};

/** The text with every top-level import declaration (and its line) removed. */
const withoutImports = (text: string): string => {
  const sf = ts.createSourceFile(SOURCE, text, ts.ScriptTarget.Latest, true);
  let out = text;
  for (const s of [...sf.statements].reverse())
    if (ts.isImportDeclaration(s))
      out = out.slice(0, s.getStart()) + out.slice(lineEnd(text, s.getEnd()));
  return out;
};

interface Run {
  g: Group;
  from: number; // char offsets in main.ts, whole lines
  to: number;
  stmts: ts.Statement[];
}

const findRuns = (sf: ts.SourceFile, text: string, groups: Group[]): Run[] =>
  groups.map((g) => {
    const idx = (ch: string) => {
      const hits = sf.statements
        .map((s, i) => (channelOf(s) === ch ? i : -1))
        .filter((i) => i >= 0);
      if (hits.length !== 1)
        fail(`${g.fn}: channel ${ch} found ${hits.length} times in ${SOURCE}`);
      return hits[0];
    };
    const a = idx(g.first);
    const b = idx(g.last);
    if (b < a) fail(`${g.fn}: ${g.last} comes before ${g.first}`);
    const stmts = sf.statements.slice(a, b + 1);
    for (const s of stmts)
      if (!channelOf(s))
        fail(
          `${g.fn}: the run holds a statement that is not an ipcMain registration: ${s.getText().slice(0, 60)}`,
        );
    return {
      g,
      from: startWithComments(text, stmts[0]),
      to: lineEnd(text, stmts[stmts.length - 1].getEnd()),
      stmts,
    };
  });

const git = (...argv: string[]) =>
  execFileSync('git', ['-C', root, ...argv], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const srcFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return srcFiles(p);
    return /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name) ? [p] : [];
  });

const sorted = (xs: string[]) => [...xs].sort();

const verify = (ref: string) => {
  const problems: string[] = [];
  // 1. channel sets
  const before = git('ls-tree', '-r', '--name-only', ref, 'src')
    .split('\n')
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .flatMap((f) => channelsIn(git('show', `${ref}:${f}`)));
  const after = srcFiles(path.join(root, 'src')).flatMap((f) =>
    channelsIn(fs.readFileSync(f, 'utf8')),
  );
  const b = sorted(before);
  const a = sorted(after);
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    // Compared by count: a channel registered twice is a difference too.
    const count = (xs: string[]) => {
      const m = new Map<string, number>();
      for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
      return m;
    };
    const cb = count(b);
    const ca = count(a);
    const diff = [...new Set([...b, ...a])]
      .filter((c) => (cb.get(c) ?? 0) !== (ca.get(c) ?? 0))
      .map((c) => `${c} (${cb.get(c) ?? 0} before, ${ca.get(c) ?? 0} after)`);
    problems.push(`channel registrations differ: ${diff.join(', ')}`);
  }
  // 2 + 3. moved text and main.ts
  const origText = git('show', `${ref}:${SOURCE}`);
  const orig = ts.createSourceFile(SOURCE, origText, ts.ScriptTarget.Latest, true);
  // Groups already split at <ref> are not part of this comparison.
  const atRef = (f: string): string | undefined => {
    try {
      return git('show', `${ref}:${f}`);
    } catch {
      return undefined;
    }
  };
  const groups = GROUPS.filter((g) => !alreadySplit(orig, g, atRef(g.file)));
  const runs = findRuns(orig, origText, groups);
  const modText = new Map(
    runs.map((r) => [r.g.file, fs.readFileSync(path.join(root, r.g.file), 'utf8')]),
  );
  let expected = origText;
  for (const r of [...runs].sort((x, y) => y.from - x.from))
    expected =
      expected.slice(0, r.from) +
      replacement(r.g, depsOf(modText.get(r.g.file)!, r.g.fn)) +
      expected.slice(r.to);
  // Import lines are compared apart: the move drops the imports only the
  // moved code used (tsc and lint check that the rest are right).
  const actual = fs.readFileSync(path.join(root, SOURCE), 'utf8');
  const mainSame = withoutImports(expected) === withoutImports(actual);
  if (!mainSame)
    problems.push(
      `${SOURCE} is not the ${ref} version with each run replaced by its import and call (import lines aside)`,
    );
  let moved = 0;
  for (const r of runs) {
    const want = origText.slice(r.from, r.to);
    const mod = modText.get(r.g.file)!;
    const open = openingOf(r.g.fn, depsOf(mod, r.g.fn), ifaceName(r.g.fn));
    const at = mod.indexOf(open);
    const end = mod.lastIndexOf('};\n');
    if (at < 0 || end < at) {
      problems.push(`${r.g.file}: no ${r.g.fn} body`);
      continue;
    }
    const body = mod.slice(at + open.length, end);
    if (dedent(body) !== want)
      problems.push(`${r.g.file}: moved code differs from ${ref}`);
    else moved += r.stmts.length;
    if (mod.slice(end) !== '};\n')
      problems.push(`${r.g.file}: something after ${r.g.fn}`);
    if (mod.indexOf('export const', at + 1) !== -1)
      problems.push(`${r.g.file}: more than one export`);
  }
  console.log(
    `verify against ${ref}: ${a.length} ipcMain registrations (${new Set(a).size} channels) before and after: ${JSON.stringify(a) === JSON.stringify(b) ? 'equal' : 'DIFFERENT'}`,
  );
  console.log(
    `  ${runs.length} group(s) checked (${GROUPS.length - runs.length} already split at ${ref}); ${moved} moved statements identical to ${ref} apart from the two-space indent and the deps line`,
  );
  console.log(
    `  ${SOURCE}: equal to ${ref} with each run replaced by import + call, import lines aside: ${mainSame ? 'yes' : 'NO'}`,
  );
  if (problems.length) fail(`verify failed:\n  - ${problems.join('\n  - ')}`);
};

const main = async () => {
  const argv = process.argv.slice(2);
  if (argv[0] === '--verify')
    return verify(argv[1] ?? fail('--verify needs a git ref'));
  const check = argv.includes('--check');
  const sourcePath = path.join(root, SOURCE);
  const cfg = ts.getParsedCommandLineOfConfigFile(
    path.join(root, 'tsconfig.json'),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  ) ?? fail('cannot read tsconfig.json');
  const program = ts.createProgram({
    rootNames: [sourcePath],
    options: cfg.options,
  });
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(sourcePath) ?? fail(`no ${SOURCE}`);
  const text = sf.getFullText();
  const todo: Group[] = [];
  for (const g of GROUPS) {
    const abs = path.join(root, g.file);
    if (alreadySplit(sf, g, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined)) {
      console.log(`skip  ${g.fn}: already split`);
      continue;
    }
    todo.push(g);
  }
  if (!todo.length) {
    console.log('nothing to do: every group is already split');
    return;
  }
  const runs = findRuns(sf, text, todo);

  const topOf = (n: ts.Node) => {
    while (n.parent && n.parent !== sf) n = n.parent;
    return n.parent === sf ? (n as ts.Statement) : undefined;
  };
  const outputs: { r: Run; code: string; deps: string[] }[] = [];
  const usedByMoved = new Set<string>(); // local names of imports the moved code reads
  for (const r of runs) {
    const imports = new Map<string, Set<string>>(); // spec -> clause parts
    const deps = new Map<string, string>(); // name -> type text
    const visit = (n: ts.Node, owner: ts.Statement) => {
      if (
        (ts.isNoSubstitutionTemplateLiteral(n) ||
          ts.isStringLiteral(n) ||
          ts.isTemplateExpression(n)) &&
        n.getText().includes('\n')
      )
        fail(`${r.g.fn}: a multi-line literal in ${channelOf(owner)}`);
      if (ts.isIdentifier(n)) {
        const sym = checker.getSymbolAtLocation(n);
        for (const d of sym?.declarations ?? []) {
          if (d.getSourceFile() !== sf) continue;
          const top = topOf(d);
          if (!top || r.stmts.includes(top)) continue;
          if (!ts.isImportDeclaration(top)) {
            const isConst =
              (ts.isVariableStatement(top) &&
                !!(top.declarationList.flags & ts.NodeFlags.Const)) ||
              ts.isFunctionDeclaration(top);
            if (!isConst)
              fail(
                `${r.g.fn}: ${channelOf(owner)} reads ${n.text}, a \`let\` of ${SOURCE} (module state: needs a getter, not a value)`,
              );
            if (!ts.isFunctionDeclaration(top) && top.getStart() > r.from)
              fail(
                `${r.g.fn}: ${channelOf(owner)} reads ${n.text}, declared after the group (temporal dead zone at the call)`,
              );
            if (!deps.has(n.text))
              deps.set(
                n.text,
                checker.typeToString(
                  checker.getTypeAtLocation(
                    (d as ts.NamedDeclaration).name ?? d,
                  ),
                  undefined,
                  ts.TypeFormatFlags.NoTruncation,
                ),
              );
            continue;
          }
          if (top.getStart() > r.from)
            fail(
              `${r.g.fn}: ${n.text} is imported after the run in ${SOURCE}`,
            );
          const spec = (top.moduleSpecifier as ts.StringLiteral).text;
          const rebased = spec.startsWith('.')
            ? path
                .relative(
                  path.dirname(r.g.file),
                  path.join('src', spec),
                )
                .replace(/^(?!\.)/, './')
            : spec;
          let part: string;
          if (ts.isImportClause(d)) part = `default ${n.text}`;
          else if (ts.isNamespaceImport(d)) part = `* as ${n.text}`;
          else if (ts.isImportSpecifier(d))
            part = d.propertyName
              ? `${d.propertyName.text} as ${n.text}`
              : n.text;
          else fail(`${r.g.fn}: unexpected import form for ${n.text}`);
          usedByMoved.add(n.text);
          const set = imports.get(rebased) ?? new Set<string>();
          set.add(part);
          imports.set(rebased, set);
        }
      }
      ts.forEachChild(n, (c) => visit(c, owner));
    };
    for (const s of r.stmts) visit(s, s);
    // Type names the deps interface mentions: import them the way main.ts
    // does (type-only). A name main.ts does not import is left for the
    // TypeScript check below to refuse.
    const typeImports = new Map<string, Set<string>>();
    for (const t of deps.values())
      for (const [name] of t.matchAll(/\b[A-Z][A-Za-z0-9_]*\b/g)) {
        for (const st of sf.statements) {
          if (!ts.isImportDeclaration(st)) continue;
          const nb = st.importClause?.namedBindings;
          if (!nb || !ts.isNamedImports(nb)) continue;
          const el = nb.elements.find((e) => e.name.text === name);
          if (!el) continue;
          const spec = (st.moduleSpecifier as ts.StringLiteral).text;
          const rebased = spec.startsWith('.')
            ? path
                .relative(path.dirname(r.g.file), path.join('src', spec))
                .replace(/^(?!\.)/, './')
            : spec;
          if ([...(imports.get(rebased) ?? [])].includes(name)) continue;
          const set = typeImports.get(rebased) ?? new Set<string>();
          set.add(name);
          typeImports.set(rebased, set);
        }
      }
    const byName = (x: string, y: string) =>
      x.toLowerCase().localeCompare(y.toLowerCase());
    const specs = [...imports.keys()].sort(
      (x, y) =>
        Number(x.startsWith('.')) - Number(y.startsWith('.')) || byName(x, y),
    );
    const importLines = specs.map((spec) => {
      const parts = [...imports.get(spec)!];
      const def = parts.find((p) => p.startsWith('default '));
      const ns = parts.find((p) => p.startsWith('* as '));
      const named = parts
        .filter((p) => p !== def && p !== ns)
        .sort(byName);
      const clause = [
        def?.slice(8),
        ns,
        named.length ? `{ ${named.join(', ')} }` : undefined,
      ]
        .filter(Boolean)
        .join(', ');
      return `import ${clause} from '${spec}';`;
    });
    for (const [spec, names] of typeImports)
      importLines.push(
        `import type { ${[...names].sort(byName).join(', ')} } from '${spec}';`,
      );
    const depNames = [...deps.keys()];
    const iface = depNames.length
      ? `\n\n/** What main.ts passes in: constants it never reassigns. */\nexport interface ${ifaceName(r.g.fn)} {\n${depNames.map((k) => `  ${k}: ${deps.get(k)};`).join('\n')}\n}`
      : '';
    const header = [
      '/**',
      ...r.g.purpose
        .split(' ')
        .reduce<string[]>((lines, w) => {
          const last = lines[lines.length - 1];
          if (last !== undefined && last.length + w.length < 74)
            lines[lines.length - 1] = `${last} ${w}`;
          else lines.push(w);
          return lines;
        }, [])
        .map((l) => ` * ${l}`),
      ' *',
      ` * Moved out of ${SOURCE} by scripts/split/split-main-ipc.ts`,
      ' * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;',
      ' * main.ts calls this once, where they were registered before.',
      ' */',
    ].join('\n');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const prettier = require('prettier');
    const importText = (
      await prettier.format(importLines.join('\n') + iface, {
        ...((await prettier.resolveConfig(path.join(root, r.g.file))) ?? {}),
        parser: 'typescript',
      })
    ).trimEnd();
    const code = `${header}\n${importText}\n\n${openingOf(r.g.fn, depNames, ifaceName(r.g.fn))}${indent(text.slice(r.from, r.to))}};\n`;
    outputs.push({ r, code, deps: depNames });
    console.log(
      `${r.g.fn}: ${r.stmts.length} handlers [${r.stmts.map(channelOf).join(', ')}]${depNames.length ? ` deps {${depNames.join(', ')}}` : ''} -> ${r.g.file}`,
    );
  }
  if (check) return;

  let newMain = text;
  for (const { r, deps } of [...outputs].sort((x, y) => y.r.from - x.r.from))
    newMain =
      newMain.slice(0, r.from) + replacement(r.g, deps) + newMain.slice(r.to);
  newMain = dropUnusedImports(newMain, usedByMoved);

  // Diagnostics before and after, in memory.
  const files = new Map<string, string>([[sourcePath, newMain]]);
  for (const { r, code } of outputs) files.set(path.join(root, r.g.file), code);
  const host = ts.createCompilerHost(cfg.options);
  const read = host.readFile;
  host.readFile = (f) => files.get(path.resolve(f)) ?? read.call(host, f);
  const exists = host.fileExists;
  host.fileExists = (f) => files.has(path.resolve(f)) || exists.call(host, f);
  // The new modules' directory does not exist on disk yet.
  host.directoryExists = (d) =>
    fs.existsSync(d) ||
    [...files.keys()].some((f) => f.startsWith(path.resolve(d) + path.sep));
  const getSf = host.getSourceFile;
  host.getSourceFile = (f, lang, ...rest) => {
    const t = files.get(path.resolve(f));
    return t !== undefined
      ? ts.createSourceFile(f, t, lang)
      : getSf.call(host, f, lang, ...rest);
  };
  const after = ts.createProgram({
    rootNames: [...files.keys()],
    options: cfg.options,
    host,
  });
  // Counted, not a set: a second copy of an existing error in the same file
  // is a new error. No position in the key: the edit shifts every offset.
  const key = (d: ts.Diagnostic) =>
    `${d.file ? path.resolve(d.file.fileName) : ''}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
  const count = (ds: readonly ts.Diagnostic[]) => {
    const m = new Map<string, number>();
    for (const d of ds) m.set(key(d), (m.get(key(d)) ?? 0) + 1);
    return m;
  };
  const beforeDiags = count(ts.getPreEmitDiagnostics(program));
  const fresh = [...count(ts.getPreEmitDiagnostics(after)).entries()]
    .filter(([k, n]) => n > (beforeDiags.get(k) ?? 0))
    .map(([k]) => k);
  if (fresh.length)
    fail(`the split would add TypeScript errors:\n  - ${fresh.join('\n  - ')}`);

  fs.writeFileSync(sourcePath, newMain);
  for (const { r, code } of outputs) {
    fs.mkdirSync(path.dirname(path.join(root, r.g.file)), { recursive: true });
    fs.writeFileSync(path.join(root, r.g.file), code);
  }
  console.log('written');
};

main().catch((e) => {
  if (e instanceof Refusal) {
    console.error(`split-main-ipc: REFUSED — ${e.message}`);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});
