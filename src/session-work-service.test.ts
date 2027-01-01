import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSessionWorkReader, SessionWorkDeps } from './session-work-service';

const SESSION = '11111111-2222-4333-8444-555555555555';
const NOW = Date.parse('2027-01-02T12:00:00.000Z');
const HOUR = 3600_000;
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

let dir: string;
let home: string;
let file: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-work-')));
  home = path.join(dir, 'home');
  file = path.join(dir, `${SESSION}.jsonl`);
  fs.mkdirSync(path.join(home, 'git', 'maps'), { recursive: true });
  fs.mkdirSync(path.join(dir, SESSION, 'subagents'), { recursive: true });
  fs.mkdirSync(path.join(dir, SESSION, 'tasks'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const lines = (...records: unknown[]) => records.map((r) => `${JSON.stringify(r)}\n`).join('');
const result = (hoursAgo: number, use: string, toolUseResult: unknown) => ({
  type: 'user', timestamp: iso(hoursAgo), toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'ok' }] },
});
const output = (id: string) => path.join(dir, SESSION, 'tasks', `${id}.output`);
const agent = (hoursAgo: number, id: string, description: string) => result(hoursAgo, `use-${id}`, { status: 'async_launched', agentId: id, description, outputFile: output(id) });
const command = (hoursAgo: number, id: string) => result(hoursAgo, `use-${id}`, { backgroundTaskId: id, backgroundOutputPath: output(id) });
const end = (hoursAgo: number, id: string, summary: string, status = 'completed') => ({
  type: 'queue-operation', operation: 'enqueue', timestamp: iso(hoursAgo),
  content: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>use-${id}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`,
});
const reply = (hoursAgo: number, text: string) => ({ type: 'assistant', timestamp: iso(hoursAgo), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
/** An agent's own records are marked as a side chain. */
const ofAgent = (id: string, ...records: object[]) =>
  fs.writeFileSync(path.join(dir, SESSION, 'subagents', `agent-${id}.jsonl`), lines(...records.map((r) => ({ isSidechain: true, agentId: id, ...r }))));
const call = (hoursAgo: number, name: string, input: object) => ({ type: 'assistant', timestamp: iso(hoursAgo), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'u', name, input }] } });

const reader = (deps: Partial<SessionWorkDeps> = {}) => createSessionWorkReader({ now: () => NOW, home, aliveSince: async () => NOW - 100 * HOUR, ...deps });
const states = async (r: ReturnType<typeof reader>, steps = false) => (await r.read(SESSION, file, steps)).work.map((w) => `${w.id} ${w.state}`);

describe('reading the day', () => {
  it('goes back one day, past a record that only holds something old', async () => {
    fs.writeFileSync(file, lines(agent(30, 'a1', 'too old'), agent(20, 'a2', 'x'), { attachment: { timestamp: iso(900) }, type: 'user', timestamp: iso(19), message: { content: 'x' } }, agent(1, 'a3', 'y')));
    expect(await states(reader())).toEqual(['a2 running', 'a3 running']);
  });

  it('then reads only what was added, and a line when it is complete', async () => {
    const r = reader();
    fs.writeFileSync(file, lines(agent(3, 'a1', 'x')));
    expect(await states(r)).toEqual(['a1 running']);
    const last = lines(end(1, 'a1', 'Agent "x" finished'));
    fs.appendFileSync(file, lines(command(2, 'b1')) + last.slice(0, 40));
    expect(await states(r)).toEqual(['a1 running', 'b1 running']);
    fs.appendFileSync(file, last.slice(40));
    expect(await states(r)).toEqual(['b1 running', 'a1 finished']);
  });

  it('does not read again what it has read: a change far above in the text goes unseen', async () => {
    const r = reader();
    const old = lines(agent(5, 'a1', 'the old words'), ...Array.from({ length: 40 }, () => reply(4, 'x'.repeat(300))));
    fs.writeFileSync(file, old);
    await r.read(SESSION, file, false);
    const at = fs.openSync(file, 'r+');
    fs.writeSync(at, old.replace('the old words', 'the new words'));
    fs.closeSync(at);
    fs.appendFileSync(file, lines(command(1, 'b1')));
    expect((await r.read(SESSION, file, false)).work.map((w) => w.what)).toEqual(['the old words', '']);
  });

  it('reads a line that is longer than a slice, and goes on behind it', async () => {
    const r = reader();
    fs.writeFileSync(file, lines(agent(5, 'a1', 'x')));
    await r.read(SESSION, file, false);
    fs.appendFileSync(file, lines(reply(4, 'x'.repeat(5 * 1024 * 1024)), command(1, 'b1')));
    expect(await states(r)).toEqual(['a1 running', 'b1 running']);
  });

  it('does not read a file that did not change', async () => {
    const r = reader();
    const at = new Date(NOW - HOUR);
    fs.writeFileSync(file, lines(agent(3, 'a1', 'x')));
    fs.utimesSync(file, at, at);
    await r.read(SESSION, file, false);
    fs.writeFileSync(file, lines(agent(3, 'a2', 'x')));
    fs.utimesSync(file, at, at);
    expect(await states(r)).toEqual(['a1 running']);
  });

  it.each([
    ['replaced by another one', () => { fs.rmSync(file); fs.writeFileSync(file, lines(agent(2, 'a9', 'new'), reply(1, 'hello, hello, hello, hello, hello'))); }],
    ['shorter', () => fs.writeFileSync(file, lines(agent(2, 'a9', 'n')))],
    ['cut and written on', () => fs.writeFileSync(file, lines(agent(2, 'a9', 'new'), command(1, 'b9'), end(1, 'b9', 'x'), reply(1, 'longer than it was before'.repeat(20))))],
  ])('forgets what it knew of a file that is %s', async (_, change) => {
    const r = reader();
    fs.writeFileSync(file, lines(agent(3, 'a1', 'the first one'), command(3, 'b1')));
    expect(await states(r)).toEqual(['a1 running', 'b1 running']);
    change();
    expect((await states(r)).filter((s) => !s.startsWith('b9'))).toEqual(['a9 running']);
  });

  it('says so when the day was longer than what it reads', async () => {
    fs.writeFileSync(file, lines(agent(3, 'a1', 'x'), ...Array.from({ length: 30 }, () => reply(2, 'x'.repeat(200_000))), agent(1, 'a2', 'y')));
    expect(await reader().read(SESSION, file, false)).toMatchObject({ partial: false });
    const short = await reader({ maxFirstBytes: 1024 * 1024 }).read(SESSION, file, false);
    expect([short.partial, short.work.map((w) => w.id)]).toEqual([true, ['a2']]);
  });

  it('answers two that ask at the same time alike', async () => {
    fs.writeFileSync(file, lines(command(3, 'b1'), reply(1, 'x')));
    const r = reader();
    const [one, two] = await Promise.all([r.read(SESSION, file, false), r.read(SESSION, file, false)]);
    expect(two).toEqual(one);
  });
});

describe('what a running task did last', () => {
  it('is the last call of an agent, by its description', async () => {
    fs.writeFileSync(file, lines(agent(3, 'a1', 'Build it'), agent(2, 'a2', 'Draw it')));
    ofAgent('a1', call(2, 'Bash', { command: 'yarn test --run', description: 'Run the tests' }), result(1, 'u', { stdout: 'ok' }));
    ofAgent('a2', call(1, 'Edit', { file_path: '/Users/me/api/src/map.ts' }));
    const { work } = await reader().read(SESSION, file, true);
    expect(work.map((w) => w.last)).toEqual([
      { text: 'Run the tests', brief: 'Run the tests', at: NOW - HOUR },
      { text: 'Edit map.ts', brief: 'Edit map.ts', at: NOW - HOUR },
    ]);
    expect((await reader().read(SESSION, file, false)).work.every((w) => !w.last)).toBe(true);
  });

  it('has a part for the phone, without what was looked for, said or printed', async () => {
    fs.writeFileSync(file, lines(agent(5, 'a1', '1'), agent(4, 'a2', '2'), agent(3, 'a3', '3'), command(2, 'b1')));
    ofAgent('a1', call(1, 'Grep', { pattern: 'salary', path: '/Users/me/letters' }));
    ofAgent('a2', call(1, 'Bash', { command: 'cat /Users/me/letters/a.txt' }));
    ofAgent('a3', { ...reply(1, 'It is in /Users/me/letters') });
    fs.writeFileSync(output('b1'), 'token=abc\n');
    const { work } = await reader().read(SESSION, file, true);
    expect(work.map((w) => [w.last?.text, w.last?.brief])).toEqual([
      ['Grep salary in /Users/me/letters', 'Grep'],
      ['Bash cat /Users/me/letters/a.txt', 'Bash'],
      ['It is in /Users/me/letters', ''],
      ['token=abc', ''],
    ]);
  });

  it('is the last line a command wrote', async () => {
    fs.writeFileSync(file, lines(command(3, 'b1'), command(2, 'b2')));
    fs.writeFileSync(output('b1'), 'first\n12%\r\u001b[32m57% done\u001b[0m\r\n\n');
    fs.writeFileSync(output('b2'), '');
    const { work } = await reader().read(SESSION, file, true);
    expect(work.map((w) => w.last?.text)).toEqual(['57% done', '']);
  });

  it('reads no other file that the name of an output leads to', async () => {
    const secret = path.join(dir, 'secret.txt');
    fs.writeFileSync(secret, 'private');
    fs.symlinkSync(secret, output('b1'));
    fs.writeFileSync(file, lines(command(3, 'b1'), result(2, 'use-b2', { backgroundTaskId: 'b2', backgroundOutputPath: secret })));
    expect((await reader().read(SESSION, file, true)).work.map((w) => w.last)).toEqual([undefined, undefined]);
  });

  it('shows that an agent went on after it had waited, which no notice says', async () => {
    fs.writeFileSync(file, lines(agent(5, 'a1', 'Build it'), end(3, 'a1', 'Agent "Build it" is waiting on its own background work')));
    ofAgent('a1', call(3, 'Bash', { command: 'x', description: 'Start the build' }));
    const r = reader();
    expect(await states(r)).toEqual(['a1 waiting']);
    ofAgent('a1', call(3, 'Bash', { command: 'x', description: 'Start the build' }), call(1, 'Read', { file_path: '/x/log.txt' }));
    expect(await states(r)).toEqual(['a1 running']);
  });

  it('takes the name of an agent that was sent on again from its own file', async () => {
    fs.writeFileSync(file, lines(result(2, 's', { success: true, resumedAgentId: 'a1' })));
    fs.writeFileSync(path.join(dir, SESSION, 'subagents', 'agent-a1.meta.json'), JSON.stringify({ description: 'Read the docs' }));
    expect((await reader().read(SESSION, file, false)).work[0]).toMatchObject({ id: 'a1', what: 'Read the docs', state: 'running' });
  });

  it('is unknown when the session has no process, and is dropped after a day', async () => {
    fs.writeFileSync(file, lines(agent(3, 'a1', 'x')));
    const later = { at: NOW };
    const r = reader({ aliveSince: async () => null, now: () => later.at });
    expect(await states(r)).toEqual(['a1 unknown']);
    later.at += 22 * HOUR;
    expect(await states(r)).toEqual([]);
  });
});

describe('what was handed over', () => {
  const put = (name: string, mode = 0o644) => {
    const at = path.join(home, 'git', 'maps', name);
    fs.writeFileSync(at, 'x', { mode });
    return at;
  };

  it('is there, once, and says what a click does', async () => {
    const map = put('map.png');
    const run = put('play.command', 0o755);
    fs.writeFileSync(file, lines(reply(3, `The map: \`~/git/maps/map.png\`, gone: \`${home}/git/maps/old.png\``), reply(2, `Again: \`${map}\`. To play: \`${run}\`. All in \`~/git/maps/\`, a folder of \`~/git\``)));
    const { handed } = await reader().read(SESSION, file, false);
    expect(handed.map((h) => [h.target, h.click])).toEqual([
      [map, 'open'],
      [run, 'show'],
      [path.join(home, 'git', 'maps'), 'open'],
    ]);
    // Written in two ways it is one thing, as the newer reply has it.
    expect(handed[0]).toMatchObject({ about: 'Again', at: NOW - 2 * HOUR });
  });

  it('says what a click does by the file itself: behind a link, with an execute bit, a program without the name of one', async () => {
    fs.symlinkSync(put('run.command'), path.join(home, 'git', 'maps', 'notes.md'));
    put('tool.md', 0o755);
    fs.mkdirSync(path.join(home, 'git', 'maps', 'Game', 'Contents'), { recursive: true });
    fs.writeFileSync(file, lines(reply(1, ['notes.md', 'tool.md', 'Game'].map((n) => `\`~/git/maps/${n}\``).join(' '))));
    expect((await reader().read(SESSION, file, false)).handed.map((h) => h.click)).toEqual(['show', 'show', 'show']);
  });

  it('lists forty, says that there are more, and is not filled up by what is no file', async () => {
    const files = Array.from({ length: 45 }, (_, i) => put(`${i}.md`));
    fs.writeFileSync(file, lines(reply(2, files.join('\n')), reply(1, Array.from({ length: 90 }, (_, i) => `/api/v1/thing-${i}`).join('\n'))));
    const got = await reader().read(SESSION, file, false);
    expect([got.handed.length, got.more, got.handed[0].target]).toEqual([40, true, files[0]]);
    fs.writeFileSync(file, lines(reply(2, files.slice(0, 40).join('\n'))));
    expect(await reader().read(SESSION, file, false)).toMatchObject({ more: false });
  });

  it('has a repository only when it was made in that day', async () => {
    fs.mkdirSync(path.join(home, 'git', 'maps', '.git'));
    const named = async (hoursFromNow: number) => {
      const now = Date.now() + hoursFromNow * HOUR;
      fs.writeFileSync(file, lines({ ...reply(0, 'In `~/git/maps`'), timestamp: new Date(now - HOUR).toISOString() }));
      return (await reader({ now: () => now }).read(SESSION, file, false)).handed.length;
    };
    expect(await named(2)).toBe(1);
    expect(await named(30)).toBe(0);
  });

  it('has a page of this Mac only while something answers there', async () => {
    const server = net.createServer().listen(0, '127.0.0.1');
    await new Promise((done) => server.once('listening', done));
    const { port } = server.address() as net.AddressInfo;
    fs.writeFileSync(file, lines(reply(1, `Try http://127.0.0.1:${port}/game/`)));
    let rings = 0;
    server.on('connection', () => rings++);
    const r = reader();
    for (let i = 0; i < 3; i++) expect((await r.read(SESSION, file, false)).handed).toMatchObject([{ kind: 'link', click: 'open' }]);
    await new Promise((done) => server.close(done));
    expect(rings).toBe(1);
    expect((await reader().read(SESSION, file, false)).handed).toEqual([]);
  });

  it('has the pull request that one of its agents made', async () => {
    const url = 'https://github.com/acme/api/pull/12';
    fs.writeFileSync(file, lines(agent(3, 'a1', 'Fix it'), reply(1, `Done: ${url}, like https://github.com/acme/api/pull/7`)));
    expect((await reader().read(SESSION, file, false)).handed).toEqual([]);
    ofAgent('a1', result(2, 'g', { stdout: url, gitOperation: { pr: { number: 12, url, action: 'created' } } }));
    const r = reader();
    expect((await r.read(SESSION, file, false)).handed.map((h) => h.target)).toEqual([url]);
    // It goes on and makes another one.
    const next = 'https://github.com/acme/api/pull/13';
    fs.appendFileSync(path.join(dir, SESSION, 'subagents', 'agent-a1.jsonl'), lines(result(1, 'h', { stdout: next, gitOperation: { pr: { number: 13, url: next, action: 'created' } } })));
    fs.appendFileSync(file, lines(reply(0.5, `And ${next}`)));
    expect((await r.read(SESSION, file, false)).handed.map((h) => h.target)).toEqual([next, url]);
  });

  it('opens a document, and shows a script or what has no program', async () => {
    const did: string[] = [];
    const does = (error = '') => ({
      open: async (f: string) => (did.push(`open ${path.basename(f)}`), error),
      show: (f: string) => void did.push(`show ${path.basename(f)}`),
      browse: async (u: string) => void did.push(`browse ${u}`),
    });
    const map = put('map.png');
    const run = put('play.command', 0o755);
    const hidden = put('other.png');
    fs.writeFileSync(file, lines(reply(1, `${map} ${run} https://claude.ai/artifact/Ab12`)));
    const r = reader();
    expect(await r.open(file, map, does())).toBe('opened');
    expect(await r.open(file, run, does())).toBe('shown');
    expect(await r.open(file, map, does('No application knows how to open it'))).toBe('shown');
    expect(await r.open(file, 'https://claude.ai/artifact/Ab12', does())).toBe('opened');
    expect(did.splice(0)).toEqual(['open map.png', 'show play.command', 'open map.png', 'show map.png', 'browse https://claude.ai/artifact/Ab12']);
    // A Finder alias has any name, and opens what it points to. Old ones look empty.
    fs.writeFileSync(map, 'book\0\0\0\0mark\0\0and then where it leads', 'latin1');
    expect(await r.open(file, map, does())).toBe('shown');
    fs.writeFileSync(map, '');
    expect(await r.open(file, map, does())).toBe('shown');
    // A link that leads somewhere else by now, and the file itself is what is opened.
    fs.rmSync(map);
    fs.symlinkSync(hidden, map);
    expect((await r.read(SESSION, file, false)).handed[0]).toMatchObject({ target: map, click: 'open' });
    expect(await r.open(file, map, does())).toBe('opened');
    fs.rmSync(map);
    fs.symlinkSync(run, map);
    expect(await r.open(file, map, does())).toBe('shown');
    expect(did.splice(0)).toEqual(['show map.png', 'show map.png', 'open other.png', 'show map.png']);
    // Nobody named it, or it went away since.
    expect(await r.open(file, hidden, does())).toBe('gone');
    fs.rmSync(map);
    expect(await r.open(file, map, does())).toBe('gone');
    expect(did).toEqual([]);
  });
});
