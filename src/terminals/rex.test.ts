import { describe, expect, it } from 'vitest';

import { takesAttachCommand } from '../background-session';
import { APP_WAIT_MS, cleanEnv, createRexTerminal, RexDeps } from './rex';
import { appsOfClients, isRexProcess, parseAnswer, parseRexPlace, runsBelow, UNREADABLE } from './rex-cli';
import { LAUNCH, PEEK, SHOW } from './rex-scripts';

// The shapes are those of Rex 1.0.1's CLI (`--json`), read on 2026-12-24.
// Ids, paths and names are invented.
const BLOCK = 'block:01a29cf8-0000-7000-8000-000000000001';
const OTHER = 'block:01a29cf8-0000-7000-8000-000000000002';
const SESSION = 'session:01a29cf8-0000-7000-8000-00000000000a';
const SESSION_2 = 'session:01a29cf8-0000-7000-8000-00000000000b';
const WINDOW = 'window:01a29cf8-0000-7000-8000-0000000000c1';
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
    const clients = [
      client('client:cli', { kind: 'cli' }),
      client('client:phone', { platform: 'ios' }),
      { ...client(APP), session_ids: [SESSION, 7] },
      { client_id: 'client:no-pid', info: { kind: 'app', platform: 'macos' } },
      null,
    ];
    expect(appsOfClients(clients)).toEqual([{ clientId: APP, pid: 700, sessions: [SESSION] }]);
    // An empty list is an empty object in Lua's JSON.
    for (const none of [{}, undefined, 'x']) expect(appsOfClients(none)).toEqual([]);
  });

  it("a program is in a pane when it runs below the pane's own program", () => {
    const ps = '  10     1\n  11    10\n  20    11\n  30    20\n  77     1\n  80    81\n  81    80\n';
    expect(runsBelow(ps, 20, 10)).toBe(true);
    expect(runsBelow(ps, 10, 10)).toBe(true);
    expect(runsBelow(ps, 77, 10)).toBe(false);
    expect(runsBelow(ps, 80, 10)).toBe(false); // two pids naming each other
    expect(runsBelow('', 20, 10)).toBe(false);
  });

  it('an answer of another shape is no answer, never a crash', () => {
    for (const bad of ['', 'nope', 'null', '1']) expect(parseAnswer(bad)).toMatchObject({ session: null, block: null, root: null, error: UNREADABLE });
    expect(parseAnswer(JSON.stringify({ session: 5, block: 'x', root: 1, tabs: 'many', error: '' }))).toMatchObject({ session: null, block: null, root: null, tabs: 0, error: null });
  });

  it('knows its processes by the end of the path', () => {
    expect(isRexProcess('/Users/a b/Library/x/Versions/2522/Rex Server.app/Contents/MacOS/rex')).toBe(true);
    expect(isRexProcess(APP_COMM)).toBe(true);
    expect(isRexProcess('/opt/rex')).toBe(false);
  });
});

interface World {
  /** `rex` calls as one line each (a script by its name and arguments), `open` as `OPEN`. */
  calls: string[];
  clock: number;
}

/** A Rex that answers like the real one. `over` replaces the answer to a call whose line starts with the key. */
const fake = (
  over: Record<string, object | Error> = {},
  opts: { place?: string; appAfterMs?: number; comm?: string; pairs?: string; shows?: string[] } = {},
): { deps: RexDeps; w: World } => {
  const w: World = { calls: [], clock: 0 };
  let openedAt: number | null = opts.appAfterMs === undefined ? 0 : null;
  const clients = () => {
    const up = openedAt !== null && w.clock - openedAt >= (opts.appAfterMs ?? 0);
    return [client('client:cli', { kind: 'cli' }, 1234), ...(up ? [{ ...client(APP), session_ids: opts.shows ?? [SESSION, SESSION_2] }] : [])];
  };
  const deps: RexDeps = {
    rex: async (args) => {
      const rest = args.filter((a) => a !== '--autostart=false' && a !== '-S' && a !== SERVER);
      const name = { [PEEK]: 'PEEK', [SHOW]: 'SHOW', [LAUNCH]: 'LAUNCH' }[rest[2]];
      const line = name ? `${name} ${rest[4]}` : rest.join(' ');
      w.calls.push(line);
      for (const [k, v] of Object.entries(over)) {
        if (line.startsWith(k)) {
          if (v instanceof Error) throw v;
          return JSON.stringify(v);
        }
      }
      if (name === 'PEEK') return JSON.stringify({ session: SESSION, window: WINDOW, tabs: 2, root: 9, clients: clients() });
      if (name === 'LAUNCH') return JSON.stringify({ session: SESSION, window: WINDOW, block: BLOCK, clients: clients() });
      if (line.startsWith('client ls')) return JSON.stringify({ clients: clients() });
      return '{}';
    },
    ps: async (args) =>
      args.includes('pid=,comm=')
        ? `  1 /sbin/launchd\n700 ${APP_COMM}\n`
        : args.includes('pid=,ppid=')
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

const ASK = `PEEK ${JSON.stringify({ block: BLOCK })}`;
const FOCUS = `SHOW ${JSON.stringify({ session: SESSION, window: WINDOW, block: BLOCK })}`;
const SELECT = `SHOW ${JSON.stringify({ session: SESSION, window: WINDOW, block: BLOCK, client: APP })}`;

describe('switchTo', () => {
  it('tells the app the session AND the tab, in two calls, then brings it forward', async () => {
    const { deps, w } = fake();
    expect(await createRexTerminal(deps).switchTo(4242)).toEqual({ kind: 'switched' });
    expect(w.calls).toEqual([ASK, SELECT, 'OPEN']);
    expect(SELECT).toContain(WINDOW);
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
    expect(raw.map((a) => a[3])).toEqual(expect.arrayContaining(['do', 'send', 'send-key']));
    for (const args of raw) expect(args.slice(0, 3)).toEqual(['--autostart=false', '-S', SERVER]);
  });

  it('opens the app when it is closed, and waits until it is connected', async () => {
    const { deps, w } = fake({}, { appAfterMs: 1000 });
    expect(await createRexTerminal(deps).switchTo(4242)).toEqual({ kind: 'switched' });
    expect(w.calls.slice(0, 3)).toEqual([ASK, FOCUS, 'OPEN']);
    expect(w.calls.slice(-2)).toEqual([SELECT, 'OPEN']);
    expect(w.clock).toBeLessThan(2000);
  });

  it("with the app's Remote Control off: enough when it has nothing else to show", async () => {
    const refused = 'stream response "control-3" failed: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General. (status=409 code=conflict)';
    const go = async (shows: string[], tabs: number) => {
      const { deps, w } = fake({ [SELECT]: { refused }, PEEK: { session: SESSION, window: WINDOW, tabs, root: 9, clients: [{ ...client(APP), session_ids: shows }] } }, { shows });
      return { r: await createRexTerminal(deps).switchTo(4242), opened: w.calls.includes('OPEN') };
    };
    expect(await go([SESSION], 1)).toEqual({ r: { kind: 'switched' }, opened: true });
    // Several tabs or sessions, another one, or not known: it could show the wrong one, so the banner.
    for (const [shows, tabs] of [[[SESSION], 2], [[SESSION, SESSION_2], 1], [[SESSION_2], 1], [[], 1], [[SESSION], 0]] as [string[], number][]) {
      expect(await go(shows, tabs)).toEqual({ r: { kind: 'missed', message: "Rex could not show this session's pane: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.", found: true, late: true }, opened: false });
    }
    // One tab when it was looked up, two when Rex refused.
    let peeks = 0;
    const { deps } = fake({ [SELECT]: { refused } }, { shows: [SESSION] });
    const inner = deps.rex;
    deps.rex = async (args) => (args.includes(PEEK) ? JSON.stringify({ session: SESSION, window: WINDOW, tabs: ++peeks, root: 9, clients: [{ ...client(APP), session_ids: [SESSION] }] }) : inner(args));
    expect((await createRexTerminal(deps).switchTo(4242)).kind).toBe('missed');
    expect(peeks).toBe(2);
  });

  it('says so when the app never connects', async () => {
    const { deps, w } = fake({}, { appAfterMs: APP_WAIT_MS * 2 });
    expect(await createRexTerminal(deps).switchTo(4242)).toMatchObject({
      kind: 'missed',
      message: expect.stringMatching(/did not connect/),
      late: true,
    });
    expect(w.calls).not.toContain(SELECT);
  });

  it("does not steer another Mac's app: its pid is some other program here", async () => {
    const { deps, w } = fake({}, { comm: '/usr/libexec/logd' });
    expect((await createRexTerminal(deps).switchTo(4242)).kind).toBe('missed');
    expect(w.calls).not.toContain(SELECT);
  });

  it('a pane that is gone, or a program that names none: missed, with nothing brought forward', async () => {
    const gone = fake({ PEEK: { error: 'block not found' } });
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
    expect(w.calls).toEqual([`LAUNCH ${JSON.stringify({ cwd: '/tmp/my project', command: "command claude --resume 'x'", local: [700] })}`, SELECT, 'OPEN']);
  });

  it('a failure says whether the tab may be there all the same', async () => {
    const go = (over: Record<string, object | Error>) =>
      createRexTerminal(fake(over).deps).launch('/tmp/p', 'claude').then((r) => r, (e) => [e.message, !!e.killed]);
    // Surely nothing opened.
    expect(await go({ LAUNCH: new Error('Rex is not installed, or was never started') })).toEqual(['Rex is not installed, or was never started', false]);
    expect(await go({ LAUNCH: { error: 'no such session' } })).toEqual(['no such session', false]);
    // There is a tab, or there may be one.
    expect(await go({ LAUNCH: {} })).toEqual([UNREADABLE, true]);
    expect(await go({ LAUNCH: { session: SESSION, block: 'a new form of id' } })).toEqual([UNREADABLE, true]);
    expect(await go({ LAUNCH: { session: SESSION, block: BLOCK, error: 'the terminal did not answer' } })).toEqual(['the terminal did not answer', true]);
    expect(await go({ LAUNCH: new Error('no answer') })).toEqual(['no answer', true]);
  });

  it('a tab that could not be shown is no failure, and Rex comes forward', async () => {
    // The command runs: a second try would start it twice. But it is said.
    const { deps, w } = fake({ SHOW: { refused: 'x' } });
    await expect(createRexTerminal(deps).launch('/tmp/p', 'claude')).resolves.toMatchObject({ notShown: expect.stringMatching(/was started.*could not show it \(x\)/) });
    expect(w.calls.slice(-1)).toEqual(['OPEN']);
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
    const dead = fake({ PEEK: new Error('no answer') });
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
