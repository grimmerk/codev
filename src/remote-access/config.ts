/**
 * Remote-access settings, including the pairing secret, in
 * ~/.config/codev/remote-access.json (~/.config/codev-<name>/ in a test
 * instance, `CODEV_INSTANCE`) with mode 0600 (owner read/write only).
 * Kept out of electron-settings on purpose: that file is world-readable by
 * default and the token must not be.
 */
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { currentConfigDir } from '../instance';

import type { AuthConfig } from './auth';

export const DEFAULT_LOCAL_PORT = 55790;
export const DEFAULT_HTTPS_PORT = 8443;

export interface RemoteAccessConfig {
  enabled: boolean;
  localPort: number;
  httpsPort: number;
  /** Pairing secret; '' until remote access is first enabled. */
  token: string;
  allowedLogins: string[];
  /** The Mac's MagicDNS name, captured at enable time and refreshed at start. */
  dnsName: string;
  /**
   * Serve entries CodeV turned off in its config but could not remove from
   * Tailscale (the CLI failed). Retried until removed or no longer CodeV's.
   */
  pendingCleanup: ServeTarget[];
}

/** One Serve entry: the tailnet HTTPS port and the loopback port it proxies to. */
export interface ServeTarget {
  httpsPort: number;
  localPort: number;
}

export const sameServeTarget = (a: ServeTarget, b: ServeTarget): boolean =>
  a.httpsPort === b.httpsPort && a.localPort === b.localPort;

/** `list` with `t` added once. Pure. */
export const withServeTarget = (list: ServeTarget[], t: ServeTarget): ServeTarget[] =>
  list.some((x) => sameServeTarget(x, t)) ? list : [...list, { httpsPort: t.httpsPort, localPort: t.localPort }];

export const defaultRemoteAccessConfig = (): RemoteAccessConfig => ({
  enabled: false,
  localPort: DEFAULT_LOCAL_PORT,
  httpsPort: DEFAULT_HTTPS_PORT,
  token: '',
  allowedLogins: [],
  dnsName: '',
  pendingCleanup: [],
});

/** `CODEV_REMOTE_ACCESS_CONFIG` points a dev or test run at another file. */
export const getRemoteAccessConfigPath = (): string =>
  process.env.CODEV_REMOTE_ACCESS_CONFIG ||
  path.join(currentConfigDir(), 'remote-access.json');

export const newToken = (): string => randomBytes(32).toString('base64url');

const isPort = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1024 && v <= 65535;

const portOr = (v: unknown, fallback: number): number => (isPort(v) ? v : fallback);

/** Parse leniently: a missing or bad field takes its default. */
export const normalizeRemoteAccessConfig = (raw: unknown): RemoteAccessConfig => {
  const d = defaultRemoteAccessConfig();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  return {
    enabled: r.enabled === true,
    localPort: portOr(r.localPort, d.localPort),
    httpsPort: portOr(r.httpsPort, d.httpsPort),
    token: typeof r.token === 'string' && r.token.length >= 32 ? r.token : '',
    allowedLogins: Array.isArray(r.allowedLogins)
      ? r.allowedLogins.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      : [],
    dnsName: typeof r.dnsName === 'string' ? r.dnsName : '',
    pendingCleanup: Array.isArray(r.pendingCleanup)
      ? r.pendingCleanup.reduce<ServeTarget[]>((acc, x) => {
          const t = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
          return isPort(t.httpsPort) && isPort(t.localPort)
            ? withServeTarget(acc, { httpsPort: t.httpsPort, localPort: t.localPort })
            : acc;
        }, [])
      : [],
  };
};

export const readRemoteAccessConfig = (file = getRemoteAccessConfigPath()): RemoteAccessConfig => {
  try {
    return normalizeRemoteAccessConfig(JSON.parse(fs.readFileSync(file, 'utf-8')));
  } catch {
    return defaultRemoteAccessConfig();
  }
};

/**
 * Atomic write. The temp file is created 0600 (chmodded too, in case a stale
 * one existed) and renamed over the target, so the result is 0600 whatever
 * mode an earlier file had.
 */
export const writeRemoteAccessConfig = (
  cfg: RemoteAccessConfig,
  file = getRemoteAccessConfigPath(),
): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
};

/** The names the server may be addressed by: the tailnet name and loopback. */
export const allowedHostsFor = (cfg: RemoteAccessConfig): string[] =>
  [
    cfg.dnsName ? `${cfg.dnsName}:${cfg.httpsPort}` : '',
    `127.0.0.1:${cfg.localPort}`,
    `localhost:${cfg.localPort}`,
  ]
    .filter(Boolean)
    .map((h) => h.toLowerCase());

export const authConfigFor = (cfg: RemoteAccessConfig): AuthConfig => ({
  token: cfg.enabled ? cfg.token : '',
  allowedLogins: cfg.allowedLogins,
  allowedHosts: allowedHostsFor(cfg),
});

export const pairingUrlFor = (cfg: RemoteAccessConfig): string =>
  cfg.dnsName && cfg.token ? `https://${cfg.dnsName}:${cfg.httpsPort}/?t=${cfg.token}` : '';
