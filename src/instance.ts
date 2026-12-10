/**
 * Test-instance mode: run a second CodeV (a packaged test build, or
 * `yarn start`) beside the installed app without either one breaking or
 * touching the other.
 *
 *   CODEV_INSTANCE=<name>   turns it on. <name> is 1–32 of [a-z0-9-].
 *   CODEV_SERVER_PORT=<n>   overrides the test instance's server port.
 *
 * Unset, empty or blank (whitespace only) CODEV_INSTANCE is the normal app, and every value below is
 * exactly what the app used before this module existed (port 55688, userData
 * `~/Library/Application Support/CodeV`, stores in `~/.config/codev`).
 *
 * Everything here is pure: it takes the environment and paths as arguments,
 * so the choices can be tested without Electron. `src/instance-setup.ts`
 * applies them to the running app.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const INSTANCE_ENV = 'CODEV_INSTANCE';
export const SERVER_PORT_ENV = 'CODEV_SERVER_PORT';

/** The normal app's NestJS server port. Do not change: renderers of an
 * already-running older build, and `lsof -i:55688` habits, assume it. */
export const DEFAULT_SERVER_PORT = 55688;

/** Test instances without CODEV_SERVER_PORT get a port in this range, derived
 * from the name. Two names share a port about once in 100 pairs (the hash is
 * taken modulo 100): give one of them CODEV_SERVER_PORT. */
export const TEST_PORT_BASE = 55700;
export const TEST_PORT_SPAN = 100;

/** Remote Access's default local port (`DEFAULT_LOCAL_PORT` in
 * src/remote-access/config.ts, which imports this module), inside the range
 * above: the installed app binds it while Remote Access is on, so the name
 * that would get it is given the port just past the range instead. */
export const REMOTE_ACCESS_DEFAULT_PORT = 55790;

type Env = Record<string, string | undefined>;

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * The instance name, or null for the normal app (unset, empty or blank).
 * Throws on any other value that is unusable: the name goes into a directory
 * name and a port choice, and silently falling back to the normal app would
 * make the test instance write the real stores — the one thing this mode
 * exists to prevent.
 */
export const instanceName = (env: Env): string | null => {
  const raw = env[INSTANCE_ENV];
  if (raw === undefined || raw.trim() === '') return null;
  const name = raw.trim();
  if (!NAME_RE.test(name)) {
    throw new Error(
      `${INSTANCE_ENV}=${JSON.stringify(raw)} is not a valid instance name: ` +
        'use 1-32 characters of a-z, 0-9 and "-", starting with a letter or digit',
    );
  }
  return name;
};

/** FNV-1a, 32 bit: a stable small hash so a name always maps to one port. */
const fnv1a = (s: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
};

/**
 * The NestJS server port — the single definition. Main listens on it; the
 * renderers read it through the preload (`electronAPI.serverPort`), which
 * asks main once.
 *
 * Normal app: always 55688 (CODEV_SERVER_PORT is ignored, so a stray export
 * in a shell cannot move the real app's server). Test instance:
 * CODEV_SERVER_PORT when set, else 55700 + hash(name) % 100 (55800 for the
 * name that would get Remote Access's 55790).
 */
export const serverPort = (env: Env): number => {
  const name = instanceName(env);
  if (name === null) return DEFAULT_SERVER_PORT;
  const raw = env[SERVER_PORT_ENV];
  if (raw !== undefined && raw.trim() !== '') {
    const n = Number(raw.trim());
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
      throw new Error(
        `${SERVER_PORT_ENV}=${JSON.stringify(raw)} is not a port in 1024-65535`,
      );
    }
    if (n === DEFAULT_SERVER_PORT) {
      throw new Error(
        `${SERVER_PORT_ENV}=${n} is the installed app's port; a test instance needs another one`,
      );
    }
    return n;
  }
  const derived = TEST_PORT_BASE + (fnv1a(name) % TEST_PORT_SPAN);
  return derived === REMOTE_ACCESS_DEFAULT_PORT ? TEST_PORT_BASE + TEST_PORT_SPAN : derived;
};

export const serverUrl = (port: number): string => `http://localhost:${port}`;

export const DEV_PORT_ENV = 'CODEV_DEV_PORT';
export const DEV_LOGGER_PORT_ENV = 'CODEV_DEV_LOGGER_PORT';

/**
 * `yarn start` only: the ports Electron Forge's webpack plugin binds (renderer
 * dev server, default 3000; log viewer, default 9000). It has no fallback when
 * a port is taken, so a second `yarn start` fails. Normal runs keep Forge's
 * defaults; a test instance gets 3100/9100 + hash(name) % 100, or
 * CODEV_DEV_PORT / CODEV_DEV_LOGGER_PORT. The two, and the server port, must
 * differ: Forge would start, then fail to bind the second one.
 */
export const devServerPorts = (env: Env): { port: number; loggerPort: number } => {
  const name = instanceName(env);
  if (name === null) return { port: 3000, loggerPort: 9000 };
  const slot = fnv1a(name) % TEST_PORT_SPAN;
  const pick = (key: string, fallback: number): number => {
    const raw = env[key];
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw.trim());
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
      throw new Error(`${key}=${JSON.stringify(raw)} is not a port in 1024-65535`);
    }
    return n;
  };
  const ports = {
    port: pick(DEV_PORT_ENV, 3100 + slot),
    loggerPort: pick(DEV_LOGGER_PORT_ENV, 9100 + slot),
  };
  const server = serverPort(env);
  if (ports.port === ports.loggerPort || ports.port === server || ports.loggerPort === server) {
    throw new Error(
      `${DEV_PORT_ENV}=${ports.port}, ${DEV_LOGGER_PORT_ENV}=${ports.loggerPort} and the ` +
        `server port ${server} must all differ`,
    );
  }
  return ports;
};

/**
 * Electron's userData directory for this instance. `appData` is
 * `app.getPath('appData')` (`~/Library/Application Support`), `appName` is
 * `app.getName()` ("CodeV"). The normal app keeps Electron's own default.
 */
export const userDataDir = (
  appData: string,
  appName: string,
  name: string | null,
): string => path.join(appData, name === null ? appName : `${appName}-${name}`);

/** The real per-user store directory every instance reads accounts from. */
export const realConfigDir = (home: string): string =>
  path.join(home, '.config', 'codev');

/**
 * Where this instance keeps the stores it WRITES (session marks, saved lists,
 * enrichment cache, switch-timing log, remote-access config). The normal app:
 * `~/.config/codev`. A test instance: `~/.config/codev-<name>`, seeded from
 * the real stores once (see SEEDED_STORE_FILES).
 */
export const configDir = (home: string, name: string | null): string =>
  name === null
    ? realConfigDir(home)
    : path.join(home, '.config', `codev-${name}`);

export const ARCHIVE_DIR_ENV = 'CODEV_ARCHIVE_DIR';

/**
 * The transcript archive a test instance uses: its own, under its store
 * directory, or null to leave `CODEV_ARCHIVE_DIR` as it is (the normal app,
 * or a directory set explicitly). The archive is read by restores and the
 * conversation view and written by the archiver, so a test build sharing the
 * real one could write grimmer's archive — and the two processes would
 * contend for its lock. Set into the environment at start
 * (instance-setup.ts), so the archiver, `codev-index --archive` and a
 * `codev session` run from the instance's Term tab all agree on it.
 */
export const instanceArchiveDir = (env: Env, home: string): string | null => {
  const name = instanceName(env);
  if (name === null) return null;
  const set = env[ARCHIVE_DIR_ENV];
  if (set !== undefined && set.trim() !== '') return null;
  return path.join(configDir(home, name), 'transcript-archive');
};

/**
 * The stores a new test instance starts from: a copy of the real ones, made
 * only when the instance does not have the file yet, so the test instance
 * shows grimmer's real pins and lists but every change it makes stays in its
 * own directory. Not seeded: the switch-timing log (append-only diagnostics),
 * remote-access.json (a test instance starts with remote access off), and
 * accounts.json/accounts.sh (read from the real directory, never written —
 * account changes are refused in a test instance).
 */
export const SEEDED_STORE_FILES = [
  'session-marks.json',
  'session-lists.json',
  'enrichment-cache.json',
] as const;

/**
 * Copy each `files` entry from `fromDir` to `toDir` when `toDir` does not have
 * it yet. Never overwrites (a test instance keeps its own changes across
 * restarts; delete `~/.config/codev-<name>` to start again from the real
 * stores) and never touches `fromDir`. Returns the names it copied.
 */
export const seedStores = (
  fromDir: string,
  toDir: string,
  files: readonly string[],
): string[] => {
  if (path.resolve(fromDir) === path.resolve(toDir)) return [];
  fs.mkdirSync(toDir, { recursive: true });
  const copied: string[] = [];
  for (const f of files) {
    const src = path.join(fromDir, f);
    const dst = path.join(toDir, f);
    if (fs.existsSync(dst) || !fs.existsSync(src)) continue;
    try {
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dst, 0o600);
      copied.push(f);
    } catch (err) {
      // A failed seed is an empty store, not a failed launch.
      console.error(`[instance] could not seed ${f}:`, (err as Error).message);
    }
  }
  return copied;
};

// --- the running process's values (read process.env / os.homedir()) ---

/** This process's instance name (null for the normal app). */
export const currentInstanceName = (): string | null => instanceName(process.env);

/** True in a test instance: skip anything that writes grimmer's live setup. */
export const isTestInstance = (): boolean => currentInstanceName() !== null;

/** This process's server URL (main process only; renderers use
 * `window.electronAPI.serverUrl`, which the preload gets from main). */
export const currentServerUrl = (): string => serverUrl(serverPort(process.env));

/** This process's store directory (see `configDir`). */
export const currentConfigDir = (): string =>
  configDir(os.homedir(), currentInstanceName());

const ALT_RE =/(^|\+)(Alt|Option)(\+|$)/i;

/**
 * A default global shortcut for a test instance: the same accelerator with
 * Alt (⌥) added, so ⌃⌘R stays the installed app's and ⌃⌥⌘R is the test
 * instance's. An accelerator that already has Alt is returned unchanged
 * (there is no second free modifier to add without guessing).
 */
export const testInstanceAccelerator = (accelerator: string): string => {
  if (ALT_RE.test(accelerator)) return accelerator;
  const parts = accelerator.split('+');
  if (parts.length < 2) return accelerator; // no modifier: not a global shortcut we define
  const key = parts.pop() as string;
  return [...parts, 'Alt', key].join('+');
};

/** Apply `testInstanceAccelerator` to every default when `name` is set. */
export const instanceShortcuts = <T extends Record<string, string>>(
  defaults: T,
  name: string | null,
): T => {
  if (name === null) return defaults;
  const out = {} as Record<string, string>;
  for (const [k, v] of Object.entries(defaults)) out[k] = testInstanceAccelerator(v);
  return out as T;
};

/** Window titles and the tray label: "CodeV" → "CodeV [test]". */
export const instanceTitle = (title: string, name: string | null): string =>
  name === null ? title : `${title} [${name}]`;
