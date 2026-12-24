import { describe, expect, it } from 'vitest';

import { takesAttachCommand } from '../background-session';
import { APP_WAIT_MS, cleanEnv, createRexTerminal, RexDeps } from './rex';
import {
  appsOfClients,
  isRexProcess,
  newBlockOf,
  paneRootOf,
  parseRexPlace,
  runsBelow,
  sessionOfInspect,
} from './rex-cli';

// The shapes are those of Rex 1.0.1's CLI (`--json`), read on 2026-12-24.
// Ids, paths and names are invented.
const BLOCK = 'block:01a29cf8-0000-7000-8000-000000000001';
const OTHER = 'block:01a29cf8-0000-7000-8000-000000000002';
const SESSION = 'session:01a29cf8-0000-7000-8000-00000000000a';
const SESSION_2 = 'session:01a29cf8-0000-7000-8000-00000000000b';
const APP = 'client:01a29cf8-0000-7000-8000-0000000000aa';
const SERVER = 'unix:///Users/someone/Library/Application%20Support/rex/server.sock';
const APP_COMM = '/Applications/Rex.app/Contents/MacOS/Rex';

const client = (id: string, over: Record<string, unknown> = {}, pid = 700) => ({
  client_id: id,
  info: { kind: 'app', platform: 'macos', name: 'rex', version: '1.0.2', ...over },
  principal: { kind: 'peer', transport: 'unix', display: 'someone', uid: 501, gid: 20, pid },
});

describe('what a program says about its pane', () => {
  const env = (extra = '') =>
    `claude --resume x TERM=xterm-rex REX_BIN_DIR=/Users/someone/Library/Application Support/x REX_BLOCK=${BLOCK} REX_SERVER=${SERVER} HOME=/Users/someone${extra}\n`;

  it('reads the pane and the server, and nothing else', () => {
    expect(parseRexPlace(env())).toEqual({ block: BLOCK, server: SERVER });
    expect(parseRexPlace(`claude REX_BLOCK=${BLOCK} HOME=/x`)).toEqual({ block: BLOCK });
  });

  it('the environment wins over the same words typed on the command line', () => {
    expect(parseRexPlace(`claude explain REX_BLOCK=${OTHER} REX_SERVER=unix:///tmp/evil please ${env()}`)).toEqual({
      block: BLOCK,
      server: SERVER,
    });
  });

  it('no pane, a pane that is no id, or a server on another computer: nothing', () => {
    expect(parseRexPlace('')).toBeNull();
    expect(parseRexPlace('claude HOME=/x')).toBeNull();
    expect(parseRexPlace('claude MY_REX_BLOCK=' + BLOCK)).toBeNull();
    expect(parseRexPlace('claude REX_BLOCK=--help')).toBeNull();
    expect(parseRexPlace(`claude REX_BLOCK=${BLOCK} REX_SERVER=ssh://elsewhere`)).toBeNull();
  });
});

describe("Rex's answers", () => {
  it('only the macOS app counts as the app', () => {
    const json = JSON.stringify({
      clients: [
        client('client:cli', { kind: 'cli' }),
        client('client:phone', { platform: 'ios' }),
        client(APP),
        { client_id: 'client:no-pid', info: { kind: 'app', platform: 'macos' } },
      ],
    });
    expect(appsOfClients(json)).toEqual([{ clientId: APP, pid: 700, sessions: [] }]);
  });

  it("a program is in a pane when it runs below the pane's own program", () => {
    const report = JSON.stringify({ last_exit: null, child: { pid: 10, name: 'login' }, foreground: { pid: 30 }, ancestors: [] });
    expect(paneRootOf(report)).toBe(10);
    const ps = '  10     1\n  11    10\n  20    11\n  30    20\n  77     1\n  80    81\n  81    80\n';
    expect(runsBelow(ps, 20, 10)).toBe(true);
    expect(runsBelow(ps, 10, 10)).toBe(true);
    expect(runsBelow(ps, 77, 10)).toBe(false);
    expect(runsBelow(ps, 80, 10)).toBe(false); // two pids naming each other
    expect(runsBelow('', 20, 10)).toBe(false);
  });

  it('finds the new pane in both creation results', () => {
    expect(newBlockOf(JSON.stringify({ window_id: 'window:1', block_ids: [BLOCK] }))).toBe(BLOCK);
    expect(newBlockOf(JSON.stringify({ session_id: SESSION, initial_windows: [{ block_ids: [BLOCK] }] }))).toBe(BLOCK);
  });

  it('an answer of another shape is no answer, never a crash', () => {
    for (const bad of ['', 'nope', 'null', '[]', '{"clients":{},"block_ids":"x"}', '{"clients":[null]}']) {
      expect(appsOfClients(bad)).toEqual([]);
      expect(newBlockOf(bad)).toBeNull();
      expect(sessionOfInspect(bad)).toBeNull();
      expect(paneRootOf(bad)).toBeNull();
    }
  });

  it('knows its processes by the end of the path', () => {
    expect(isRexProcess('/Users/a b/Library/x/Versions/2522/Rex Server.app/Contents/MacOS/rex')).toBe(true);
    expect(isRexProcess(APP_COMM)).toBe(true);
    expect(isRexProcess('/opt/rex')).toBe(false);
  });
});

interface World {
  /** `rex` calls as one line each, `open` as `OPEN`. */
  calls: string[];
  clock: number;
}

/** A Rex that answers like the real one. `over` replaces the answer to a call whose line starts with the key. */
const fake = (
  over: Record<string, string | Error> = {},
  opts: { place?: string; appAfterMs?: number; comm?: string; sessions?: string[]; pairs?: string } = {},
): { deps: RexDeps; w: World } => {
  const w: World = { calls: [], clock: 0 };
  let openedAt: number | null = opts.appAfterMs === undefined ? 0 : null;
  const deps: RexDeps = {
    rex: async (args) => {
      const line = args
        .join(' ')
        .replace(`-S ${SERVER} `, '')
        .replace('--autostart=false ', '');
      w.calls.push(line);
      for (const [k, v] of Object.entries(over)) {
        if (line.startsWith(k)) {
          if (v instanceof Error) throw v;
          return v;
        }
      }
      if (line.startsWith('client ls')) {
        const up = openedAt !== null && w.clock - openedAt >= (opts.appAfterMs ?? 0);
        return JSON.stringify({ clients: [client('client:cli', { kind: 'cli' }, 1234), ...(up ? [client(APP)] : [])] });
      }
      if (line.startsWith('session ls')) {
        return JSON.stringify({ sessions: (opts.sessions ?? [SESSION]).map((session_id) => ({ session_id, label: 'x' })) });
      }
      if (line.startsWith('session inspect')) {
        return JSON.stringify({ clients: line.includes(SESSION_2) ? [client(APP)] : [] });
      }
      if (line.startsWith('block inspect')) return JSON.stringify({ session_id: SESSION, block: { block_id: BLOCK } });
      if (line.startsWith('block call')) return JSON.stringify({ child: { pid: 9 } });
      if (line.startsWith('window new')) return JSON.stringify({ window_id: 'window:1', block_ids: [BLOCK] });
      if (line.startsWith('new ')) return JSON.stringify({ session_id: SESSION, initial_windows: [{ block_ids: [BLOCK] }] });
      return '';
    },
    ps: async (args) =>
      args.includes('pid=,ppid=')
        ? opts.pairs ?? '    9     1\n  100     9\n 4242   100\n'
        : args.includes('comm=')
        ? `${opts.comm ?? APP_COMM}\n`
        : opts.place ?? `claude REX_BLOCK=${BLOCK} REX_SERVER=${SERVER} HOME=/x\n`,
    openApp: async () => {
      w.calls.push('OPEN');
      openedAt ??= w.clock;
    },
    sleep: async (ms) => {
      w.clock += ms;
    },
    now: () => w.clock,
  };
  return { deps, w };
};

const ASK = `block call -b ${BLOCK} process`;
const SELECT = `-C ${APP} do session.select session_id=${SESSION}`;

describe('switchTo', () => {
  it('focuses the pane, shows its session in the app, then brings the app forward', async () => {
    const { deps, w } = fake();
    expect(await createRexTerminal(deps).switchTo(4242)).toEqual({ kind: 'switched' });
    expect(w.calls).toEqual([ASK, `focus ${BLOCK}`, `block inspect ${BLOCK} --json`, 'client ls --json', SELECT, 'OPEN']);
  });

  it("asks the server the program names, and never starts one", async () => {
    const { deps } = fake();
    const raw: string[][] = [];
    const inner = deps.rex;
    deps.rex = (args) => {
      raw.push(args);
      return inner(args);
    };
    const rex = createRexTerminal(deps);
    await rex.switchTo(4242);
    const input = await rex.inputFor(4242);
    if ('message' in input) throw new Error(input.message);
    await input.write('x');
    await input.enter();
    expect(raw.map((a) => a[3])).toEqual(expect.arrayContaining(['block', 'focus', 'client', 'send', 'send-key']));
    for (const args of raw) expect(args.slice(0, 3)).toEqual(['--autostart=false', '-S', SERVER]);
  });

  it('opens the app when it is closed, and waits until it is connected', async () => {
    const { deps, w } = fake({}, { appAfterMs: 1000 });
    expect(await createRexTerminal(deps).switchTo(4242)).toEqual({ kind: 'switched' });
    expect(w.calls[4]).toBe('OPEN');
    expect(w.calls.slice(-2)).toEqual([SELECT, 'OPEN']);
    expect(w.clock).toBeLessThan(2000);
  });

  it("with the app's Remote Control off: enough when the app shows this session only", async () => {
    const refused = new Error('Error: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.');
    const attached = (...session_ids: string[]) => JSON.stringify({ clients: [{ ...client(APP), session_ids }] });
    const go = async (ids: string[]) => {
      const { deps, w } = fake({ [SELECT.split(' session_id')[0]]: refused, 'client ls': attached(...ids) });
      return { r: await createRexTerminal(deps).switchTo(4242), opened: w.calls.includes('OPEN'), focused: w.calls.includes(`focus ${BLOCK}`) };
    };
    expect(await go([SESSION])).toEqual({ r: { kind: 'switched' }, opened: true, focused: true });
    // Several, another one, or not known: it could show the wrong session, so the banner.
    for (const ids of [[SESSION, SESSION_2], [SESSION_2], []]) {
      expect(await go(ids)).toMatchObject({ r: { kind: 'missed', message: expect.stringMatching(/Turn on Remote Control/) }, opened: false });
    }
  });

  it('says so when the app never connects', async () => {
    const { deps, w } = fake({}, { appAfterMs: APP_WAIT_MS * 2 });
    expect(await createRexTerminal(deps).switchTo(4242)).toMatchObject({
      kind: 'missed',
      message: expect.stringMatching(/did not connect/),
      late: true,
    });
    expect(w.calls.some((c) => c.includes('session.select'))).toBe(false);
  });

  it("does not steer another Mac's app: its pid is some other program here", async () => {
    const { deps, w } = fake({}, { comm: '/usr/libexec/logd' });
    expect((await createRexTerminal(deps).switchTo(4242)).kind).toBe('missed');
    expect(w.calls.some((c) => c.includes('session.select'))).toBe(false);
  });

  it('a pane that is gone, or a program that names none: missed, with nothing brought forward', async () => {
    const gone = fake({ 'block call': new Error('Error: block not found\nmore') });
    expect(await createRexTerminal(gone.deps).switchTo(4242)).toMatchObject({
      kind: 'missed',
      message: expect.stringMatching(/Rex said: block not found$/),
    });
    expect(gone.w.calls).not.toContain('OPEN');
    const none = fake({}, { place: 'claude HOME=/x' });
    expect((await createRexTerminal(none.deps).switchTo(4242)).kind).toBe('missed');
    expect(none.w.calls).toEqual([]);
  });

  it('a pane id that was only inherited is not followed (a tmux server started there)', async () => {
    const { deps, w } = fake({}, { pairs: '    9     1\n 4242     1\n' });
    expect((await createRexTerminal(deps).switchTo(4242)).kind).toBe('missed');
    expect(w.calls).toEqual([ASK]);
  });
});

describe('launch', () => {
  it('opens a tab in the folder, types the command into its shell, shows it', async () => {
    const { deps, w } = fake();
    await createRexTerminal(deps).launch('/tmp/my project', "command claude --resume 'x'");
    expect(w.calls.slice(0, 4)).toEqual([
      'session ls --json',
      `window new -s ${SESSION} -c /tmp/my project --json`,
      `send -b ${BLOCK} -- command claude --resume 'x'`,
      `send-key -b ${BLOCK} enter`,
    ]);
    expect(w.calls.slice(-2)).toEqual([SELECT, 'OPEN']);
  });

  it('takes the session the app shows when there are several', async () => {
    const { deps, w } = fake({}, { sessions: [SESSION, SESSION_2] });
    await createRexTerminal(deps).launch('/tmp/p', 'claude');
    expect(w.calls).toContain(`window new -s ${SESSION_2} -c /tmp/p --json`);
  });

  it('makes a session when there is none', async () => {
    const { deps, w } = fake({}, { sessions: [] });
    await createRexTerminal(deps).launch('/tmp/p', 'claude');
    expect(w.calls[1]).toBe('new -c /tmp/p --json');
    expect(w.calls[2]).toBe(`send -b ${BLOCK} -- claude`);
  });

  it('fails when no tab opened, not when only the window did not come forward', async () => {
    const none = fake({ 'window new': '{}' });
    await expect(createRexTerminal(none.deps).launch('/tmp/p', 'claude')).rejects.toThrow(/no tab/);
    // A late answer looks like a failure: say that the tab may be there. Before it, nothing can be.
    const late = fake({ 'send-key': new Error('no answer') });
    await expect(createRexTerminal(late.deps).launch('/tmp/p', 'claude')).rejects.toMatchObject({ killed: true });
    const down = fake({ 'session ls': new Error('Rex is not installed') });
    const err = await createRexTerminal(down.deps).launch('/tmp/p', 'claude').catch((e) => e);
    expect([err.message, err.killed]).toEqual(['Rex is not installed', undefined]);
    expect(none.w.calls.some((c) => c.startsWith('send'))).toBe(false);
    const hidden = fake({ focus: new Error('x') });
    // The command runs, so this is no failure (a second try would start it twice), but it is said.
    await expect(createRexTerminal(hidden.deps).launch('/tmp/p', 'claude')).resolves.toMatchObject({ notShown: expect.stringMatching(/was started.*could not show it \(x\)/) });
    await expect(createRexTerminal(fake().deps).launch('/tmp/p', 'claude')).resolves.toEqual({});
  });
});

describe('inputFor', () => {
  it('writes and presses Enter in the pane that reports the program', async () => {
    const { deps, w } = fake();
    const input = await createRexTerminal(deps).inputFor(4242);
    if ('message' in input) throw new Error(input.message);
    await input.write('\x1b[200~hi\x1b[201~');
    await input.enter();
    expect(w.calls.slice(1)).toEqual([`send -b ${BLOCK} -- \x1b[200~hi\x1b[201~`, `send-key -b ${BLOCK} enter`]);
  });

  it('gives no input when the pane has another program, or cannot be asked', async () => {
    const other = fake({}, { pairs: '    9     1\n 4242     1\n' });
    expect(await createRexTerminal(other.deps).inputFor(4242)).toMatchObject({ message: expect.stringMatching(/did not confirm/) });
    const dead = fake({ 'block call': new Error('no answer') });
    expect(await createRexTerminal(dead.deps).inputFor(4242)).toMatchObject({ message: expect.stringMatching(/no answer/) });
  });
});

describe('around it', () => {
  it("the CLI never sees the pane CodeV itself was started from", () => {
    expect(cleanEnv({ REX_BLOCK: 'a', REX_SERVER: 'b', REX_SESSION: 'c', PATH: '/bin' })).toEqual({ PATH: '/bin' });
  });

  it('a background session can be attached in a new Rex tab', () => {
    expect(takesAttachCommand('rex')).toBe(true);
    for (const no of ['vscode', 'codev', 'nope']) expect(takesAttachCommand(no)).toBe(false);
  });
});
