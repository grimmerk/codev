/**
 * Rex as a terminal of CodeV: switch to the exact tab and pane, open a tab,
 * type a reply. Driven by Rex's own CLI; no AppleScript and so no Automation
 * prompt. What the answers mean is in rex-cli.ts.
 *
 * ```
 *  session's process ──ps──► REX_BLOCK, REX_SERVER
 *        │
 *        ├─ does that process run below the pane's own program? no ► stop
 *        ├─ switch ► focus <block> ► app client on this Mac ► session.select (Remote Control)
 *        │                             └ none: open the app, wait for it
 *        │                           ► bring the app to the front
 *        └─ reply ─► send, send-key
 *
 *  launch ► window new (or a new session) ► send the command ► as a switch
 * ```
 */
import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';

import type { DrivenTerminal } from './driven-terminal';
import {
  appsOfClients,
  isAttached,
  isRexProcess,
  newBlockOf,
  paneRootOf,
  parseRexPlace,
  REX_BUNDLE_ID,
  REX_CLI_IN_HOME,
  RexApp,
  RexPlace,
  runsBelow,
  sessionOfInspect,
  sessionsOfList,
} from './rex-cli';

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
  ((err as Error)?.message ?? String(err)).split('\n')[0].replace(/^Error: /, '');

/** The command runs; only the window did not come forward. */
const notShown = (why: string) => {
  console.error('[rex] the new tab was not shown:', why);
  return { notShown: `The session was started in a new Rex tab, but Rex could not show it (${why}). Open Rex to see it.` };
};

export const createRexTerminal = (deps: RexDeps): DrivenTerminal => {
  /**
   * One CLI call to `server`: a second Rex server is another set of sessions.
   * A session that runs has its server running, so none is ever started here;
   * only a launch may do that (`callOrStart`).
   */
  const call = (server: string | undefined, args: string[]): Promise<string> =>
    deps.rex(['--autostart=false', ...(server ? ['-S', server] : []), ...args]);
  const callOrStart = (args: string[]): Promise<string> => deps.rex(args);

  /**
   * The pane `pid` runs in, confirmed by Rex, or null. `REX_BLOCK` alone is
   * only what the program inherited: a tmux server started in one pane keeps
   * that pane's id, whatever it is attached to later. Rejects when Rex could
   * not be asked, as for a pane that is closed.
   */
  const placeOf = async (pid: number): Promise<RexPlace | null> => {
    const place = parseRexPlace(await deps.ps(['eww', '-o', 'command=', '-p', String(pid)]));
    if (!place) return null;
    const [report, pairs] = await Promise.all([
      call(place.server, ['block', 'call', '-b', place.block, 'process']),
      deps.ps(['-axo', 'pid=,ppid=']),
    ]);
    const root = paneRootOf(report);
    return root && runsBelow(pairs, pid, root) ? place : null;
  };

  /** The Rex app of this Mac that is connected to `server`, if any. */
  const localApp = async (server: string | undefined): Promise<RexApp | null> => {
    for (const app of appsOfClients(await call(server, ['client', 'ls', '--json']))) {
      // The same pid on another Mac's client is some other program here.
      if (isRexProcess((await deps.ps(['-o', 'comm=', '-p', String(app.pid)])).trim())) return app;
    }
    return null;
  };

  /** Bring `place` to the front. Rejects, or answers false, when it was not shown. */
  const show = async (place: RexPlace): Promise<boolean> => {
    const { block, server } = place;
    // The pane, and with it its tab, becomes the active one of its session.
    await call(server, ['focus', block]);
    const session = sessionOfInspect(await call(server, ['block', 'inspect', block, '--json']));
    if (!session) return false;
    let app = await localApp(server);
    if (!app) {
      // Rex keeps its sessions without the app; opened, it connects.
      await deps.openApp();
      const until = deps.now() + APP_WAIT_MS;
      while (!app && deps.now() < until) {
        await deps.sleep(APP_POLL_MS);
        app = await localApp(server);
      }
      if (!app) return false;
    }
    try {
      await call(server, ['-C', app.clientId, 'do', 'session.select', `session_id=${session}`]);
    } catch (err) {
      // Refused while the app's "Remote Control" setting is off. An app that is
      // attached to this one session has nothing else to show, and `focus` has
      // already chosen the pane; with more sessions it could show another one.
      // One that was just opened may not have said yet which it shows.
      let now: RexApp | null = app;
      for (let i = 0; i < 5 && now && !now.sessions.length; i++) {
        await deps.sleep(APP_POLL_MS);
        now = await localApp(server);
      }
      if (now?.sessions.length !== 1 || now.sessions[0] !== session) throw err;
    }
    await deps.openApp();
    return true;
  };

  /** The session a new tab goes to: the one the app shows, else Rex's first; null when there is none. */
  const sessionForNewTab = async (): Promise<string | null> => {
    const sessions = sessionsOfList(await callOrStart(['session', 'ls', '--json']));
    if (sessions.length < 2) return sessions[0] ?? null;
    const app = await localApp(undefined);
    if (app) {
      for (const s of sessions) {
        if (isAttached(await call(undefined, ['session', 'inspect', s, '--json']), app.clientId)) return s;
      }
    }
    return sessions[0];
  };

  return {
    id: 'rex',
    label: 'Rex',

    switchTo: async (pid) => {
      let place: RexPlace | null;
      try {
        place = await placeOf(pid);
      } catch (err) {
        return { kind: 'missed', message: `${NOT_FOUND} Rex said: ${reasonOf(err)}` };
      }
      if (!place) return { kind: 'missed', message: NOT_FOUND };
      try {
        if (await show(place)) return { kind: 'switched' };
        return {
          kind: 'missed',
          message: 'The Rex app did not connect to its server, so the tab was not shown. Open Rex and try again.',
          late: true,
        };
      } catch (err) {
        return { kind: 'missed', message: `Rex could not show this session's pane: ${reasonOf(err)}` };
      }
    },

    launch: async (cwd, command) => {
      const session = await sessionForNewTab();
      let block: string | null;
      try {
        block = newBlockOf(
          await callOrStart(
            session ? ['window', 'new', '-s', session, '-c', cwd, '--json'] : ['new', '-c', cwd, '--json'],
          ),
        );
        if (!block) throw new Error('Rex opened no tab');
        // Typed into the shell, as in the other terminals: the user's own
        // startup files apply, and the shell stays when the command ends.
        await call(undefined, ['send', '-b', block, '--', command]);
        await call(undefined, ['send-key', '-b', block, 'enter']);
      } catch (err) {
        // From the first of these on, an answer that came too late looks
        // like a failure although the tab is there.
        throw Object.assign(new Error(reasonOf(err)), { killed: true });
      }
      try {
        return (await show({ block })) ? {} : notShown('the app did not connect to its server');
      } catch (err) {
        return notShown(reasonOf(err));
      }
    },

    inputFor: async (pid) => {
      let place: RexPlace | null;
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

export const rexTerminal: DrivenTerminal = createRexTerminal({
  rex: (args) => run(path.join(os.homedir(), REX_CLI_IN_HOME), ['--timeout', `${CALL_TIMEOUT_S}s`, ...args]),
  ps: (args) => run('ps', args).catch(() => ''),
  openApp: async () => void (await run('open', ['-b', REX_BUNDLE_ID])),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
});
