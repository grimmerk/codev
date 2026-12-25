/**
 * What one session DID since a time, from its transcript: commits, pushes,
 * pull requests, the last test run, turns that ended. No model, no network.
 *
 * Facts and claims are kept apart. A fact is something Claude Code recorded
 * about a command that ran; the session's own words (its recap, its last
 * reply) are `says`, and nothing here is concluded from them.
 *
 * Record shapes, as real transcripts have them on 2026-12-25 (Claude Code
 * 2.1.35x):
 *
 * - `toolUseResult.gitOperation` on a command's result: `commit` {sha, branch,
 *   kind}, `push` {branch}, `pr` {number, action: created, edited, commented,
 *   ready, merged, closed; url, but not with every action}.
 * - `toolUseResult.hiddenRunFailure: "tests"`: the command ended well, but a
 *   pipe (`vitest run | tail`) hid that the tests failed. It is not rare:
 *   "no error" alone would call every one of them passed. `"other"`: some
 *   part of the line failed, for tests mostly a file that did not load.
 * - a command that ran and failed has `is_error` and begins with `Exit code
 *   N`. One that was refused or blocked has `is_error` too, and never ran.
 */
import { mayHavePieces, piecesOfRecord, timeOfRecord } from './transcript-record';
import { scanLinesBackward } from './session-transcript';

export type TestResult = 'passed' | 'failed' | 'unknown';

export interface TestRun {
  /** The runner's name: `vitest`, `cargo test`, … */
  runner: string;
  result: TestResult;
  /** The runner's own summary, when its output shows one. */
  summary: string;
  at: number;
  /** A file was edited after it: it says nothing about the files as they are now. */
  editedAfter: boolean;
}

export interface PullRef {
  /** Null when only its number was recorded: which repository is not known then. */
  url: string | null;
  number: number;
  /** What the session did: created, edited, commented, ready, merged, …; `linked` when it only named it. */
  actions: string[];
  at: number;
}

export interface SessionFacts {
  /** Turns that ended. */
  turns: number;
  /** When the last of them ended; 0 when none did. */
  lastTurnEnd: number;
  /** Newest first. */
  commits: { sha: string; branch: string; at: number }[];
  pushes: number;
  /** Newest first. */
  prs: PullRef[];
  tests: TestRun | null;
  /** Files edited through the edit tools. */
  files: number;
  /** The last thing the user wrote there; 0 when nothing. */
  wroteAt: number;
  /** The last thing the session did or said; 0 when nothing. */
  didAt: number;
  /** The session's own words: its recap when it has one newer than its last turn, else its last reply. */
  says: { text: string; recap: boolean; at: number } | null;
  /** The transcript is longer than what was read, so counts may be too low. */
  partial: boolean;
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

/** The command without what is only text in it: here-documents, then quoted parts. */
const bareCommand = (command: string): string =>
  command
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\n|$)/g, '$3')
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""');

/** Commands that can name a runner and do not start it. */
const NO_RUN = /^\s*(git|grep|rg|echo|printf|cat|sed|awk|ls|find|gh|which|pkill|pgrep|ps|head|tail|kill|code|open)\b/;
/** `npm install vitest`: a word of its own in front of the runner. Behind it, it is a test file: `vitest run src/list-view`. */
const NO_RUN_VERB = /(?:^|\s)(install|add|remove|uninstall|upgrade|why|view|info|outdated)\s/;

/** The runner a command starts, or ''. A word in a quoted text or a file name is no run. Pure. */
export const testRunner = (command: string): string => {
  for (const part of bareCommand(command).split(/&&|\|\||[;|\n]/)) {
    if (NO_RUN.test(part)) continue;
    const m =
      /(?:^|[\s/])(vitest|jest|pytest|playwright test|cargo test|go test|swift test|rspec|phpunit|mocha)(?=\s|$)/.exec(part) ??
      // Options in between, with or without a value: `yarn --cwd app test`.
      /(?:^|\s)(npm|yarn|pnpm|bun)(?:\s+(?:run|--?\S+(?:\s+(?!test\b)[^\s-]\S*)?))*\s+(test(?::\S+)?)(?=\s|$)/.exec(part);
    if (m && !NO_RUN_VERB.test(part.slice(0, m.index + 1))) return m.slice(1).join(' ');
  }
  return '';
};

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/**
 * What the runners print at the end. Only a line of the runner's own form
 * counts: a session's text about tests is no result. The first ones count
 * tests. The others say that something else went wrong: a file that does not
 * load has no failed test in it, and every test that ran passed.
 */
const COUNTS: RegExp[] = [
  /^\s*Tests:?\s+(?=.*\b\d+ (?:passed|failed))(.+?)\s*$/gm, // vitest, jest
  /^test result: (.+?);? finished in .*$/gm, // cargo
  /^=+ (.*\b\d+ (?:passed|failed|errors?)\b.*?) =+$/gm, // pytest
];
const TROUBLE: RegExp[] = [
  /^\s*(Test (?:Files|Suites):?\s+(?=.*\b[1-9]\d* failed).+?)\s*$/gm, // vitest, jest
  /^\s*(Errors\s+[1-9]\d* errors?)\s*$/gm, // vitest
  /^(error: (?:could not compile|test failed|no test target)[^\n]*)$/gm, // cargo
];
const linesOf = (text: string, forms: RegExp[]): string[] => forms.flatMap((re) => [...text.matchAll(re)].map((m) => m[1].replace(/\s+/g, ' ').trim()));

/** The harness writes this in front of the output of a command that ran and failed. */
const RAN_AND_FAILED = /^\s*Exit code \d+/;

/**
 * The result of one test command from what Claude Code recorded about it;
 * null when it never ran (refused, blocked, a wrong call). The exit code is
 * that of the whole line: `vitest run && tsc` can fail after every test
 * passed, so a failed line is a failed test run only when it had nothing else
 * in it. `hidden`: `hiddenRunFailure`. Pure.
 */
export const testResultOf = (
  output: string,
  opts: { isError: boolean; hidden?: string; alone?: boolean },
): { result: TestResult; summary: string } | null => {
  const text = output.replace(ANSI, '');
  if (opts.isError && !RAN_AND_FAILED.test(text)) return null;
  const counts = linesOf(text, COUNTS);
  const bad = counts.find((l) => /\b[1-9]\d* (failed|errors?)\b|^FAILED/.test(l)) ?? linesOf(text, TROUBLE)[0];
  if (bad) return { result: 'failed', summary: bad };
  // The line of a part that passed would contradict it.
  if (opts.hidden === 'tests') return { result: 'failed', summary: '' };
  const summary = counts[counts.length - 1] ?? '';
  if (opts.isError) return { result: opts.alone && !summary ? 'failed' : 'unknown', summary };
  // Something in the line failed behind a pipe, not said what.
  if (opts.hidden) return { result: 'unknown', summary: '' };
  // Without its own line nothing is said: `| head`, no output.
  return { result: summary ? 'passed' : 'unknown', summary };
};

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((x: Json) => (typeof x?.text === 'string' ? x.text : '')).join('\n')
      : '';

const oneLine = (s: string, max: number): string => {
  const points = Array.from(s.replace(/\s+/g, ' ').trim());
  return points.length <= max ? points.join('') : `${points.slice(0, max - 1).join('')}…`;
};

/** The part of a reply that sums it up: its first line of words, without Markdown marks. Pure. */
export const gist = (text: string, max = 240): string => {
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^[\s>#*+-]+/, '').replace(/\*\*|`/g, '').trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l) && !/^\|/.test(l));
  // A heading or "Done:" alone says little: the next line with it.
  const first = lines[0] ?? '';
  return oneLine(Array.from(first).length < 24 && lines[1] ? `${first} ${lines[1]}` : first, max);
};

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** An action recorded with a number only goes to the one pull request of that number the session named, else it stands alone. */
const withLoose = (known: PullRef[], loose: readonly { number: number; action: string; at: number }[]): PullRef[] => {
  const out = known.map((p) => ({ ...p, actions: [...p.actions] }));
  for (const l of loose) {
    const same = out.filter((p) => p.number === l.number);
    const to = same.length === 1 ? same[0] : same.find((p) => p.url === null);
    if (!to) out.push({ url: null, number: l.number, actions: [l.action], at: l.at });
    else if (!to.actions.includes(l.action)) to.actions.push(l.action);
  }
  return out.sort((a, b) => b.at - a.at);
};

/** What is known of a session nothing was written to since: nothing happened, which is not "could not be read". */
export const NO_FACTS: SessionFacts = {
  turns: 0, lastTurnEnd: 0, commits: [], pushes: 0, prs: [], tests: null, files: 0, wroteAt: 0, didAt: 0, says: null, partial: false,
};

/** The rules as a visitor for lines handed over from the LAST one back; `visit` returns true at the first record before `since`. Pure. */
export const createFactsVisitor = (since: number) => {
  const facts: SessionFacts = { ...NO_FACTS, commits: [], prs: [] };
  const files = new Set<string>();
  const prs = new Map<string, PullRef>();
  /** Results come before their calls, read backwards: what a call needs of its result. */
  const results = new Map<string, { output: string; isError: boolean; hidden?: string; at: number }>();
  let editAt = 0;
  let reply: SessionFacts['says'] = null;
  let recap: SessionFacts['says'] = null;

  /** Named by number only: joined at the end, when all links are known. */
  const loose: { number: number; action: string; at: number }[] = [];

  const pull = (url: unknown, number: unknown, action: string, at: number): void => {
    if (typeof number !== 'number') return;
    if (typeof url !== 'string' || !/^https:\/\/\S+$/.test(url)) {
      if (action !== 'linked') loose.push({ number, action, at });
      return;
    }
    const have = prs.get(url);
    if (!have) prs.set(url, { url, number, actions: action === 'linked' ? [] : [action], at });
    else if (action !== 'linked' && !have.actions.includes(action)) have.actions.push(action);
  };

  const visit = (line: string): boolean => {
    const link = line.includes('"type":"pr-link"');
    if (!link && !mayHavePieces(line)) return false;
    let r: Json;
    try {
      r = JSON.parse(line);
    } catch {
      return false;
    }
    if (!r || typeof r !== 'object') return false;
    // The record's own time decides where to stop. What the user typed in the
    // middle of a turn carries the time it was typed, before records above it.
    const at = Date.parse(r.timestamp) || 0;
    if (at && at < since) return true;
    const typedAt = Date.parse(timeOfRecord(r)) || at;
    if (r.type === 'pr-link') {
      pull(r.prUrl, r.prNumber, 'linked', at);
      return false;
    }
    const pieces = piecesOfRecord(r);
    // A recap is written while nothing happens, and what others send is not its work.
    if (pieces.some((p) => p.type === 'tool' || p.type === 'tool-result' || p.type === 'turn-end' || (p.type === 'said' && p.role === 'assistant'))) facts.didAt ||= at;
    for (const p of pieces) {
      if (p.type === 'turn-end') {
        facts.turns++;
        facts.lastTurnEnd ||= at;
      } else if (p.type === 'recap') recap ??= { text: oneLine(p.text, 400), recap: true, at };
      else if (p.type === 'said' && p.role === 'user') {
        if (typedAt >= since) facts.wroteAt = Math.max(facts.wroteAt, typedAt);
      }
      else if (p.type === 'said' && !p.interim && r.message?.stop_reason === 'end_turn' && !r.isApiErrorMessage && r.message?.model !== '<synthetic>') {
        reply ??= { text: gist(p.text), recap: false, at };
      } else if (p.type === 'tool-result') {
        results.set(p.toolUseId, {
          output: textOf(p.content),
          isError: p.isError,
          hidden: typeof r.toolUseResult?.hiddenRunFailure === 'string' ? r.toolUseResult.hiddenRunFailure : undefined,
          at,
        });
      } else if (p.type === 'tool') {
        const input = p.input as Json;
        const done = results.get(p.id);
        if (EDITS.has(p.name) && done && !done.isError) {
          editAt ||= done.at;
          const file = input?.file_path ?? input?.notebook_path;
          if (typeof file === 'string') files.add(file);
        } else if (p.name === 'Bash' && done && !facts.tests) {
          const command = String(input?.command ?? '');
          const runner = testRunner(command);
          // In the background: the result is only that it was started.
          const ran = runner && !input?.run_in_background ? testResultOf(done.output, { ...done, alone: !/&&|\|\||[;|\n]/.test(bareCommand(command).trim()) }) : null;
          if (ran) facts.tests = { runner, ...ran, at: done.at, editedAfter: editAt > done.at };
        }
        results.delete(p.id);
      }
    }
    const git = r.toolUseResult?.gitOperation;
    if (git && typeof git === 'object') {
      const { commit, push, pr } = git;
      if (typeof commit?.sha === 'string') facts.commits.push({ sha: commit.sha, branch: String(commit.branch ?? ''), at });
      if (push) facts.pushes++;
      if (pr) pull(pr.url, pr.number, String(pr.action ?? 'linked'), at);
    }
    return false;
  };
  return {
    visit,
    result: (): SessionFacts => ({
      ...facts,
      files: files.size,
      prs: withLoose([...prs.values()], loose),
      // A recap is written while nobody looks; a turn after it makes it old.
      says: recap && recap.at >= (reply?.at ?? 0) ? recap : reply,
    }),
  };
};

/** Facts from at most the last `maxBytes` of a transcript; null when it cannot be read. */
export const readSessionFacts = (file: string, since: number, maxBytes = 24 * 1024 * 1024): SessionFacts | null => {
  const v = createFactsVisitor(since);
  let end: ReturnType<typeof scanLinesBackward>;
  try {
    end = scanLinesBackward(file, v.visit, 512 * 1024, maxBytes);
  } catch {
    return null;
  }
  return { ...v.result(), partial: end === 'limit' };
};
