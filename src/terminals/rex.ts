/**
 * Rex as a terminal of CodeV: switch to the exact tab and pane, open a tab,
 * type a reply. Driven by Rex's own CLI; no AppleScript and so no Automation
 * prompt. What the answers mean is in rex-cli.ts.
 *
 * ```
 *  session's process ──ps──► REX_BLOCK, REX_SERVER
 *        │
 *        ├─ PEEK: its session and tab, the pane's own program, the apps
 *        │  does the process run below that program? no ► stop
 *        ├─ switch ► SHOW: focus the pane, tell the app its session and tab
 *        │             └ no app: open it, wait for it, SHOW again
 *        │           ► bring the app to the front
 *        └─ reply ─► send, send-key
 *
 *  launch ► LAUNCH: new tab, the command, Enter ► SHOW ► as a switch
 * ```
 */
import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';

import type { DrivenTerminal } from './driven-terminal';
import {
  Answer,
  appsOfClients,
  isRexProcess,
  parseAnswer,
  parseRexPlace,
  REX_BUNDLE_ID,
  REX_CLI_IN_HOME,
  RexApp,
  runsBelow,
  UNREADABLE,
} from './rex-cli';
import { LAUNCH, PEEK, SHOW } from './rex-scripts';

/** One CLI call: Rex's own limit, and ours a little later in case it hangs. */
const CALL_TIMEOUT_S = 8;
/** How long an app that was just opened gets to connect to the server. */
export const APP_WAIT_MS = 10_000;
const APP_POLL_MS = 300;

/** Every OS effect, so that tests need neither Rex nor real processes. */
export interface RexDeps {
  /** Run the `rex` CLI (no shell); resolves with stdout, rejects with its error line. */
  rex: (args: string[]) => Promise<string>;
  /** `ps` with these arguments; '' when it fails. */
  ps: (args: string[]) => Promise<string>;
  /** `open -b <bundle id>`: start the app, or bring it to the front. */
  openApp: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const NOT_FOUND = "Could not find this session's pane in Rex, so nothing was switched.";

const reasonOf = (err: unknown): string =>
  ((err as Error)?.message ?? String(err))
    .split('\n')[0]
    .replace(/^Error: /, '')
    .replace(/^stream response "[^"]*" failed: /, '')
    .replace(/ \(status=\d+[^)]*\)$/, '');

/** Failures before anything was asked of a server; after any other, a launch may have opened a tab. */
const NEVER_ASKED = /not installed|no Rex server|failed to start/i;

/** A pane that can be shown. */
interface Shown {
  server?: string;
  session: string;
  window: string | null;
  block: string;
  app: RexApp | null;
}

/** The command runs; only the window did not come forward. */
const notShown = (why: string) => {
  console.error('[rex] the new tab was not shown:', why);
  return { notShown: `The session was started in a new Rex tab, but Rex could not show it (${why}). Open Rex to see it.` };
};

/** A pane as `src/rex-live` connects to it: the server's address, and Rex's ids. */
export interface RexPaneAddress {
  endpoint: string;
  session: string;
  block: string;
}

export interface RexTerminal extends DrivenTerminal {
  /** The pane the program `pid` runs in, confirmed by Rex as for a reply; else why there is none. */
  paneOf: (pid: number) => Promise<RexPaneAddress | { message: string }>;
  /** The address of the user's own server. Starts none; rejects when none runs or Rex is not there. */
  endpoint: () => Promise<string>;
}

export const createRexTerminal = (deps: RexDeps): RexTerminal => {
  /**
   * One CLI call to `server`: a second Rex server is another set of sessions.
   * A session that runs has its server running, so none is ever started here;
   * only a launch may do that (`callOrStart`).
   */
  const call = (server: string | undefined, args: string[]): Promise<string> =>
    deps.rex(['--autostart=false', ...(server ? ['-S', server] : []), ...args]);
  const callOrStart = (args: string[]): Promise<string> => deps.rex(args);

  const script = async (server: string | undefined, code: string, args: object, start = false): Promise<Answer> => {
    const line = ['do', '-e', code, '--args', JSON.stringify(args), '--json'];
    return parseAnswer(await (start ? callOrStart(line) : call(server, line)));
  };

  /** The Rex app of this Mac among these clients, if any. */
  const localApp = async (clients: unknown): Promise<RexApp | null> => {
    for (const app of appsOfClients(clients)) {
      // The same pid on another Mac's client is some other program here.
      if (isRexProcess((await deps.ps(['-o', 'comm=', '-p', String(app.pid)])).trim())) return app;
    }
    return null;
  };
  /** Rex's processes on this Mac: a client with another pid is an app elsewhere. */
  const localRexPids = async (): Promise<number[]> =>
    (await deps.ps(['-axo', 'pid=,comm='])).split('\n').flatMap((line) => {
      const m = /^\s*(\d+)\s+(.*?)\s*$/.exec(line);
      return m && isRexProcess(m[2]) ? [Number(m[1])] : [];
    });
  const connectedApp = async (server: string | undefined): Promise<RexApp | null> =>
    localApp(parseAnswer(await call(server, ['client', 'ls', '--json'])).clients);

  /**
   * The pane `pid` runs in, confirmed by Rex, or null. `REX_BLOCK` alone is
   * only what the program inherited: a tmux server started in one pane keeps
   * that pane's id, whatever it is attached to later. Rejects when Rex could
   * not be asked, as for a pane that is closed.
   */
  const placeOf = async (pid: number): Promise<(Omit<Shown, 'app'> & { clients: unknown }) | null> => {
    const place = parseRexPlace(await deps.ps(['eww', '-o', 'command=', '-p', String(pid)]));
    if (!place) return null;
    const [seen, pairs] = await Promise.all([
      script(place.server, PEEK, { block: place.block }),
      deps.ps(['-axo', 'pid=,ppid=']),
    ]);
    if (seen.error) throw new Error(seen.error);
    if (!seen.session || !seen.root || !runsBelow(pairs, pid, seen.root)) return null;
    return { ...place, session: seen.session, window: seen.window, clients: seen.clients };
  };

  /** Bring a pane to the front. Rejects, or answers false, when it was not shown. */
  const show = async (at: Shown): Promise<boolean> => {
    const { server, session, window, block } = at;
    const select = async (client?: string): Promise<Answer> => {
      const r = await script(server, SHOW, { session, window: window ?? undefined, block, client });
      if (r.error) throw new Error(r.error);
      return r;
    };
    let { app } = at;
    if (!app) {
      // Rex keeps its sessions without the app; opened, it connects.
      await select();
      await deps.openApp();
      const until = deps.now() + APP_WAIT_MS;
      while (!app && deps.now() < until) {
        await deps.sleep(APP_POLL_MS);
        app = await connectedApp(server);
      }
      if (!app) return false;
    }
    const { refused } = await select(app.clientId);
    if (refused) {
      // As while the app's "Remote Control" setting is off. An app that is
      // attached to this one session, with this one tab, has nothing else to
      // show; with more it stays on the session and the tab it had.
      // Asked again: a tab may have been opened meanwhile, and an app that was
      // just opened may not have said yet which session it shows.
      let now: Answer;
      let shows: string[];
      for (let i = 0; ; i++) {
        now = await script(server, PEEK, { block });
        shows = (await localApp(now.clients))?.sessions ?? [];
        if (shows.length || i >= 5) break;
        await deps.sleep(APP_POLL_MS);
      }
      if (now.error || now.tabs !== 1 || shows.length !== 1 || shows[0] !== session) throw new Error(refused);
    }
    await deps.openApp();
    return true;
  };

  const endpoint = async (): Promise<string> => {
    const address = JSON.parse(await call(undefined, ['whoami', '--json']))?.endpoint;
    if (typeof address !== 'string') throw new Error(UNREADABLE);
    return address;
  };

  return {
    endpoint,

    paneOf: async (pid) => {
      try {
        const place = await placeOf(pid);
        if (!place) return { message: 'Rex did not confirm which pane the session is in.' };
        return { endpoint: place.server ?? (await endpoint()), session: place.session, block: place.block };
      } catch (err) {
        return { message: `Rex could not look at the session's pane: ${reasonOf(err)}` };
      }
    },

    id: 'rex',
    label: 'Rex',

    // Every miss is `late`: on a busy Mac the calls before it take seconds.
    switchTo: async (pid) => {
      let place: Awaited<ReturnType<typeof placeOf>>;
      try {
        place = await placeOf(pid);
      } catch (err) {
        return { kind: 'missed', message: `${NOT_FOUND} Rex said: ${reasonOf(err)}`, late: true };
      }
      if (!place) return { kind: 'missed', message: NOT_FOUND, late: true };
      try {
        if (await show({ ...place, app: await localApp(place.clients) })) return { kind: 'switched' };
        return {
          kind: 'missed',
          message: 'The Rex app did not connect to its server, so the tab was not shown. Open Rex and try again.',
          found: true,
          late: true,
        };
      } catch (err) {
        return { kind: 'missed', message: `Rex could not show this session's pane: ${reasonOf(err)}`, found: true, late: true };
      }
    },

    launch: async (cwd, command) => {
      let made: Answer;
      try {
        // Typed into the shell, as in the other terminals: the user's own
        // startup files apply, and the shell stays when the command ends.
        made = await script(undefined, LAUNCH, { cwd, command, local: await localRexPids() }, true);
      } catch (err) {
        // An answer that came too late looks like a failure although the tab is there.
        const message = reasonOf(err);
        throw Object.assign(new Error(message), NEVER_ASKED.test(message) ? {} : { killed: true });
      }
      const { session, window, block, error } = made;
      if (error || !session || !block) {
        // Only the script's own word that it stopped before there was a pane is a
        // sure failure; no answer CodeV can read is none.
        const nothing = !!error && error !== UNREADABLE && !block;
        throw Object.assign(new Error(reasonOf(error ?? UNREADABLE)), nothing ? {} : { killed: true });
      }
      try {
        const shown = await show({ session, window, block, app: await localApp(made.clients) });
        return shown ? {} : notShown('the app did not connect to its server');
      } catch (err) {
        // Rex is where the tab is, on whatever tab it had.
        await deps.openApp().catch(() => undefined);
        return notShown(reasonOf(err));
      }
    },

    inputFor: async (pid) => {
      let place: Awaited<ReturnType<typeof placeOf>>;
      try {
        place = await placeOf(pid);
      } catch (err) {
        return { message: `Rex could not look at the session's pane (${reasonOf(err)}); nothing was sent.` };
      }
      if (!place) return { message: 'Rex did not confirm which pane the session is in; nothing was sent.' };
      const { block, server } = place;
      return {
        write: async (data) => {
          await call(server, ['send', '-b', block, '--', data]);
        },
        enter: async () => {
          await call(server, ['send-key', '-b', block, 'enter']);
        },
      };
    },
  };
};

/**
 * CodeV itself may have been started from a Rex pane; the CLI would then take
 * that pane, session and server as its defaults.
 */
export const cleanEnv = (base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const env = { ...base };
  for (const name of Object.keys(env)) if (name.startsWith('REX_')) delete env[name];
  return env;
};

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: 'utf-8', timeout: (CALL_TIMEOUT_S + 2) * 1000, maxBuffer: 8 * 1024 * 1024, env: cleanEnv() },
      (error: any, stdout, stderr) => {
        if (!error) return resolve(stdout || '');
        reject(
          error.code === 'ENOENT'
            ? new Error('Rex is not installed, or was never started')
            : new Error((stderr || '').trim() || (error.killed ? 'no answer' : error.message)),
        );
      },
    );
  });

export const rexTerminal: RexTerminal = createRexTerminal({
  rex: (args) => run(path.join(os.homedir(), REX_CLI_IN_HOME), ['--timeout', `${CALL_TIMEOUT_S}s`, ...args]),
  ps: (args) => run('ps', args).catch(() => ''),
  openApp: async () => void (await run('open', ['-b', REX_BUNDLE_ID])),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
});
