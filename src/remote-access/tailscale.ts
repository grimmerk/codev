/**
 * The `tailscale` CLI calls remote access needs, and the pure decisions
 * around them. CodeV only ever touches ONE Serve entry — the HTTPS port the
 * user chose — and only removes it when it still points at CodeV's own
 * loopback target. Entries made by anything else are never modified.
 *
 * CLI forms (checked against `tailscale serve --help`, Tailscale 1.106):
 *   tailscale serve --bg --yes --https=<port> http://127.0.0.1:<local>
 *   tailscale serve --https=<port> off
 *   tailscale serve status --json
 *   tailscale status --json
 */
import { execFile, execFileSync } from 'child_process';
import * as fs from 'fs';

/** App Store / standalone GUI binary works as the CLI when given arguments. */
export const TAILSCALE_CANDIDATES = [
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
];

/**
 * HTTPS ports CodeV refuses to serve on: 443 is the node's default Serve
 * port, and 17800–17849 belong to another tool on the same Mac.
 */
export const isReservedHttpsPort = (port: number): boolean =>
  port === 443 || (port >= 17800 && port <= 17849);

export const isValidPort = (port: unknown): port is number =>
  typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;

export const findTailscale = (
  exists: (p: string) => boolean = (p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
): string | null => TAILSCALE_CANDIDATES.find(exists) ?? null;

export interface TailscaleSelf {
  /** 'Running' when logged in and connected. */
  backendState: string;
  /** MagicDNS name without the trailing dot, '' when unknown. */
  dnsName: string;
  /** The login of the user this node belongs to, '' when unknown. */
  loginName: string;
}

/** Pick what we need out of `tailscale status --json`. */
export const parseTailscaleSelf = (json: unknown): TailscaleSelf => {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, any>;
  const self = (j.Self && typeof j.Self === 'object' ? j.Self : {}) as Record<string, any>;
  const users = (j.User && typeof j.User === 'object' ? j.User : {}) as Record<string, any>;
  const user = self.UserID !== undefined ? users[String(self.UserID)] : undefined;
  return {
    backendState: typeof j.BackendState === 'string' ? j.BackendState : '',
    dnsName: typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : '',
    loginName: user && typeof user.LoginName === 'string' ? user.LoginName : '',
  };
};

export const loopbackTarget = (localPort: number): string => `http://127.0.0.1:${localPort}`;

export type ServeEntry =
  | { kind: 'absent' }
  | { kind: 'ours' }
  /** Something else holds this port — not ours to change. */
  | { kind: 'other'; detail: string };

/**
 * What `tailscale serve status --json` says about `httpsPort`. Ours means a
 * web handler on exactly that port whose only route `/` proxies to exactly
 * our loopback target. A foreground `tailscale serve` (run without `--bg`)
 * is listed apart, under `Foreground.<session>.TCP/Web` (measured on
 * Tailscale 1.106.4), and is never ours.
 */
export const classifyServeEntry = (
  json: unknown,
  httpsPort: number,
  localPort: number,
): ServeEntry => {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, any>;
  const tcp = (j.TCP && typeof j.TCP === 'object' ? j.TCP : {}) as Record<string, any>;
  const web = (j.Web && typeof j.Web === 'object' ? j.Web : {}) as Record<string, any>;
  const fg = (j.Foreground && typeof j.Foreground === 'object' ? j.Foreground : {}) as Record<string, any>;
  for (const session of Object.values(fg)) {
    const s = (session && typeof session === 'object' ? session : {}) as Record<string, any>;
    const fgTcp = s.TCP && typeof s.TCP === 'object' ? s.TCP : {};
    const fgWeb = s.Web && typeof s.Web === 'object' ? s.Web : {};
    if (
      Object.prototype.hasOwnProperty.call(fgTcp, String(httpsPort)) ||
      Object.keys(fgWeb).some((k) => k.endsWith(`:${httpsPort}`))
    ) {
      return { kind: 'other', detail: 'a foreground `tailscale serve` session' };
    }
  }
  const webKeys = Object.keys(web).filter((k) => k.endsWith(`:${httpsPort}`));
  const hasTcp = Object.prototype.hasOwnProperty.call(tcp, String(httpsPort));
  if (!hasTcp && webKeys.length === 0) return { kind: 'absent' };
  if (webKeys.length !== 1) return { kind: 'other', detail: 'a non-web serve entry' };
  const tcpEntry = tcp[String(httpsPort)] || {};
  if (!tcpEntry.HTTPS) return { kind: 'other', detail: 'a TCP forwarder' };
  const handlers = (web[webKeys[0]]?.Handlers || {}) as Record<string, any>;
  const paths = Object.keys(handlers);
  const target = loopbackTarget(localPort);
  if (paths.length === 1 && paths[0] === '/' && handlers['/']?.Proxy === target) {
    return { kind: 'ours' };
  }
  const desc = paths.map((p) => `${p} → ${handlers[p]?.Proxy || 'a non-proxy handler'}`).join(', ');
  return { kind: 'other', detail: desc || 'an unknown entry' };
};

export type ServePlan =
  /** Run the CLI: add the entry (enable) or remove it (disable). */
  | { action: 'apply' }
  | { action: 'none'; reason: string }
  | { action: 'refuse'; reason: string };

export const planEnable = (entry: ServeEntry, httpsPort: number): ServePlan => {
  if (isReservedHttpsPort(httpsPort)) {
    return { action: 'refuse', reason: `port ${httpsPort} is reserved; pick another` };
  }
  if (entry.kind === 'ours') return { action: 'none', reason: 'already serving' };
  if (entry.kind === 'other') {
    return {
      action: 'refuse',
      reason: `port ${httpsPort} is already used by another Serve entry (${entry.detail}); CodeV will not change it`,
    };
  }
  return { action: 'apply' };
};

/** Remove only an entry that is still ours. */
export const planDisable = (entry: ServeEntry): ServePlan => {
  if (entry.kind === 'ours') return { action: 'apply' };
  if (entry.kind === 'absent') return { action: 'none', reason: 'nothing to remove' };
  return { action: 'refuse', reason: 'the entry on that port is not CodeV\'s; left as it is' };
};

export const enableArgs = (httpsPort: number, localPort: number): string[] => [
  'serve',
  '--bg',
  '--yes',
  `--https=${httpsPort}`,
  loopbackTarget(localPort),
];

export const disableArgs = (httpsPort: number): string[] => [
  'serve',
  `--https=${httpsPort}`,
  'off',
];

export const runTailscale = (
  bin: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });

/** `runTailscale`, blocking: for app quit, where an async call never finishes. */
export const runTailscaleSync = (
  bin: string,
  args: string[],
  timeoutMs = 3000,
): { ok: boolean; stdout: string; stderr: string } => {
  try {
    const stdout = execFileSync(bin, args, { timeout: timeoutMs, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, stdout: String(stdout || ''), stderr: '' };
  } catch (err: any) {
    return { ok: false, stdout: String(err?.stdout || ''), stderr: String(err?.stderr || err?.message || '') };
  }
};

export const readJson = async (
  bin: string,
  args: string[],
  run: typeof runTailscale = runTailscale,
): Promise<unknown | null> => {
  const r = await run(bin, args);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.stdout || '{}');
  } catch {
    return null;
  }
};
