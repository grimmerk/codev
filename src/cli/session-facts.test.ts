import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { createFactsVisitor, gist, readSessionFacts, testResultOf, testRunner } from './session-facts';

const T0 = Date.parse('2026-12-25T00:00:00Z');
const at = (minute: number): string => new Date(T0 + minute * 60_000).toISOString();

/** Records as Claude Code writes them; the text is invented. */
const said = (m: number, text: string) => ({ type: 'user', timestamp: at(m), origin: { kind: 'human' }, message: { role: 'user', content: text } });
const reply = (m: number, text: string) => ({
  type: 'assistant', timestamp: at(m), message: { id: `m${m}`, stop_reason: 'end_turn', content: [{ type: 'text', text }] },
});
const turnEnd = (m: number) => ({ type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: at(m) });
const recap = (m: number, content: string) => ({ type: 'system', subtype: 'away_summary', timestamp: at(m), content });
let calls = 0;
const tool = (m: number, name: string, input: object, output = '', more: { error?: boolean; result?: object } = {}) => {
  const id = `toolu_${++calls}`;
  return [
    { type: 'assistant', timestamp: at(m), message: { id: `c${id}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } },
    {
      type: 'user', timestamp: at(m + 0.5), toolUseResult: more.result ?? { stdout: output },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, ...(more.error ? { is_error: true } : {}) }] },
    },
  ];
};
const git = (m: number, gitOperation: object) => tool(m, 'Bash', { command: 'git …' }, '', { result: { stdout: '', gitOperation } });
const facts = (records: object[], since = 0) => {
  const v = createFactsVisitor(T0 + since * 60_000);
  const lines = records.map((r) => JSON.stringify(r));
  for (let i = lines.length - 1; i >= 0; i--) if (v.visit(lines[i])) break;
  return v.result();
};
const PASSED = '\u001b[2m      Tests \u001b[22m 12 passed (12)\n';

describe('what a session did', () => {
  it('collects commits, pushes, pull requests and turns, newest first, and stops at the time', () => {
    const f = facts(
      [
        ...git(1, { commit: { sha: 'old0000', branch: 'main', kind: 'committed' } }),
        said(9, 'please fix the invoice total'),
        ...git(11, { commit: { sha: 'aaa1111', branch: 'fix-total', kind: 'committed' } }),
        ...git(12, { commit: { sha: 'bbb2222', branch: 'fix-total', kind: 'committed' }, push: { branch: 'fix-total' } }),
        ...git(13, { pr: { action: 'created', number: 7, url: 'https://github.com/acme/shop/pull/7' } }),
        { type: 'pr-link', timestamp: at(14), prNumber: 7, prUrl: 'https://github.com/acme/shop/pull/7' },
        { type: 'pr-link', timestamp: at(14), prNumber: 3, prUrl: 'https://github.com/acme/shop/pull/3' },
        reply(15, 'The total is right now.'),
        turnEnd(15),
      ],
      10,
    );
    expect(f.commits.map((c) => c.sha)).toEqual(['bbb2222', 'aaa1111']);
    expect(f).toMatchObject({ turns: 1, pushes: 1, wroteAt: 0, lastTurnEnd: T0 + 15 * 60_000 });
    expect(f.prs).toMatchObject([
      { number: 3, actions: [] },
      { number: 7, actions: ['created'] },
    ]);
    expect(f.says).toEqual({ text: 'The total is right now.', recap: false, at: T0 + 15 * 60_000 });
  });

  it('knows when the user wrote there, also in the middle of a turn, and does not take others for the user', () => {
    const mid = { type: 'attachment', timestamp: at(6), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'also the tax', origin: { kind: 'human' } } };
    const peer = { type: 'user', isMeta: true, timestamp: at(8), origin: { kind: 'peer', name: 'other' }, message: { content: 'done?' } };
    expect(facts([said(1, 'start'), mid, peer]).wroteAt).toBe(T0 + 6 * 60_000);
  });

  it('keeps an action that was recorded with a number only', () => {
    const [created, ready] = [git(1, { pr: { action: 'created', number: 7, url: 'https://github.com/acme/shop/pull/7' } }), git(2, { pr: { action: 'ready', number: 7 } })];
    expect(facts([...created, ...ready]).prs).toMatchObject([{ number: 7, url: 'https://github.com/acme/shop/pull/7', actions: ['created', 'ready'] }]);
    expect(facts(git(3, { pr: { action: 'merged', number: 9 } })).prs).toMatchObject([{ number: 9, url: null, actions: ['merged'] }]);
  });

  it('does not stop at what was typed in the middle of a turn, whose time is older than records above it', () => {
    const typed = { type: 'attachment', timestamp: at(12), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'and the tax', origin: { kind: 'human' }, timestamp: at(9) } };
    const f = facts([...git(11, { commit: { sha: 'aaa1111', branch: 'x', kind: 'committed' } }), typed, turnEnd(13)], 10);
    expect(f).toMatchObject({ turns: 1, commits: [{ sha: 'aaa1111' }], wroteAt: 0 });
  });

  it('knows when the session last did something itself', () => {
    expect(facts([said(1, 'go'), reply(2, 'Yes.'), said(3, 'thanks'), recap(9, 'All done.')]).didAt).toBe(T0 + 2 * 60_000);
    expect(facts([said(1, 'go'), ...tool(4, 'Read', { file_path: '/a' })]).didAt).toBe(T0 + 4.5 * 60_000);
  });

  it('prefers a recap written after the last reply', () => {
    expect(facts([reply(1, 'Done.'), recap(5, 'The export works; the tax rule is open. (disable recaps in /config)')]).says).toMatchObject({
      recap: true, text: 'The export works; the tax rule is open.',
    });
    expect(facts([recap(1, 'Old news.'), reply(5, 'All three files are converted now.')]).says).toMatchObject({ recap: false, text: 'All three files are converted now.' });
  });

  it('counts files, and says when one was edited after the tests ran', () => {
    const edit = (m: number, file: string, error = false) => tool(m, 'Edit', { file_path: file }, '', { error });
    const run = tool(5, 'Bash', { command: 'npx vitest run src/a.test.ts | tail -5' }, PASSED);
    expect(facts([...edit(1, '/a.ts'), ...edit(2, '/a.ts'), ...run])).toMatchObject({
      files: 1, tests: { runner: 'vitest', result: 'passed', summary: '12 passed (12)', editedAfter: false },
    });
    expect(facts([...run, ...edit(7, '/a.ts')]).tests?.editedAfter).toBe(true);
    // An edit that was refused changed nothing.
    expect(facts([...run, ...edit(7, '/a.ts', true)])).toMatchObject({ files: 0, tests: { editedAfter: false } });
  });

  it('takes the last test run, and never a background start for a result', () => {
    const runs = [...tool(1, 'Bash', { command: 'yarn test' }, PASSED), ...tool(3, 'Bash', { command: 'cargo test' }, 'Exit code 101\ntest result: FAILED. 3 passed; 1 failed; 0 ignored; finished in 0.1s', { error: true })];
    expect(facts(runs).tests).toMatchObject({ runner: 'cargo test', result: 'failed' });
    expect(facts(tool(1, 'Bash', { command: 'yarn test', run_in_background: true }, 'started')).tests).toBeNull();
  });
});

describe('testResultOf', () => {
  const ok = { isError: false };
  const result = (output: string, opts: Parameters<typeof testResultOf>[1] = ok) => testResultOf(output, opts)?.result ?? null;
  it('believes only the summary line of the runner', () => {
    expect(result(PASSED)).toBe('passed');
    expect(result('      Tests  2 failed | 98 passed (100)')).toBe('failed');
    expect(result('test result: ok. 9 passed; 0 failed; 0 ignored; finished in 1.2s')).toBe('passed');
    expect(result('===== 1 failed, 4 passed in 0.12s =====')).toBe('failed');
    expect(result('Tests for each rule passed')).toBe('unknown');
  });
  it('a file that did not load is a failure, though every test that ran passed', () => {
    expect(testResultOf(` Test Files  1 failed | 3 passed (4)\n${PASSED}`, ok)).toEqual({ result: 'failed', summary: 'Test Files 1 failed | 3 passed (4)' });
    expect(result('Test Suites: 1 failed, 2 passed, 3 total\nTests:       9 passed, 9 total')).toBe('failed');
    expect(result(`${PASSED}     Errors  1 error\n`)).toBe('failed');
    expect(result('test result: ok. 9 passed; 0 failed; finished in 1s\nerror: could not compile `parser` (lib test)')).toBe('failed');
    expect(result(` Test Files  4 passed (4)\n${PASSED}`)).toBe('passed');
  });
  it('never calls a run without a result passed', () => {
    expect(testResultOf('', ok)).toEqual({ result: 'unknown', summary: '' });
  });
  it('believes Claude Code when it says that a pipe hid a failure, and shows no passing line beside it', () => {
    expect(testResultOf(PASSED, { isError: false, hidden: 'tests' })).toEqual({ result: 'failed', summary: '' });
    expect(testResultOf(PASSED, { isError: false, hidden: 'other' })).toEqual({ result: 'unknown', summary: '' });
  });
  it('does not blame the tests for a line that failed elsewhere', () => {
    // `vitest run && tsc`: the tests passed, tsc did not. `npm ci && yarn test`: they never ran.
    expect(result(`Exit code 2\n${PASSED}`, { isError: true })).toBe('unknown');
    expect(result('Exit code 1\nnpm error', { isError: true })).toBe('unknown');
    expect(result('Exit code 1\nSyntaxError', { isError: true, alone: true })).toBe('failed');
  });
  it('a command that was refused never ran: that is no result at all', () => {
    expect(testResultOf("The user doesn't want to proceed with this tool use.", { isError: true, alone: true })).toBeNull();
  });
});

describe('testRunner', () => {
  it.each([
    ['npx vitest run src/a.test.ts', 'vitest'],
    ['cd app && yarn --cwd x test:unit', 'yarn test:unit'],
    ['with-lock.sh me node_modules/.bin/jest', 'jest'],
    ['cargo test --manifest-path a/Cargo.toml', 'cargo test'],
    ['npm run test', 'npm test'],
    ['git commit -m "vitest passes"', ''],
    ['grep -rn vitest package.json', ''],
    ['cat vitest.config.ts', ''],
    ['yarn build', ''],
    ['npm install -D vitest', ''],
    ['npm view vitest version', ''],
    ['install -m 755 ./tools/pytest /usr/local/bin/pytest', ''],
    ['yarn --cwd app add jest', ''],
    // A word like that in what is run, or behind the runner, is the name of a test.
    ['npx vitest run src/away-view/away-view.test.ts', 'vitest'],
    ['npx vitest run view --reporter=dot', 'vitest'],
    ['./add-env.sh pytest -k info', 'pytest'],
    ["cat > note.md <<'EOF'\nrun npm test first\nEOF", ''],
    ["python3 - <<EOF | npx vitest run\nx\nEOF", 'vitest'],
  ])('%s → %s', (command, runner) => expect(testRunner(command)).toBe(runner));
});

describe('gist', () => {
  it('is the first line that says something', () => {
    expect(gist('## Done\n\n**The export works.** Two files changed.')).toBe('Done The export works. Two files changed.');
    expect(gist('| a | b |\n|---|---|\n\n- `parser.ts` reads both date formats now')).toBe('parser.ts reads both date formats now');
    expect(gist('匯出已經修好，兩個檔案都改成同一套規則，測試也補上了。')).toBe('匯出已經修好，兩個檔案都改成同一套規則，測試也補上了。');
  });
});

describe('readSessionFacts', () => {
  it('says when it did not see everything since the time', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-facts-')), 's.jsonl');
    fs.writeFileSync(file, [said(1, 'x'.repeat(5000)), turnEnd(2), turnEnd(3)].map((r) => JSON.stringify(r)).join('\n') + '\n');
    expect(readSessionFacts(file, T0)).toMatchObject({ turns: 2, partial: false });
    expect(readSessionFacts(file, T0, 200)?.partial).toBe(true);
    expect(readSessionFacts(`${file}.none`, T0)).toBeNull();
    fs.rmSync(path.dirname(file), { recursive: true });
  });
});
