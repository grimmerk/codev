/**
 * Turns remote access on and off: the loopback server, the one Tailscale
 * Serve entry CodeV owns, and the config file. No Electron imports — main.ts
 * passes in the data providers and registers the IPC handlers.
 *
 * The Serve entry lives only while CodeV does: `start` (app launch, when
 * remote access is on) adds it once the loopback server is listening, and
 * `shutdownSync` (app quit) removes it. An entry left behind while CodeV is
 * not running would proxy the tailnet to a loopback port that ANY local
 * process could then listen on — another macOS user included — and collect
 * the paired devices' cookies. (Serving to a unix socket in a 0700
 * directory would close that without the churn, but measured on Tailscale
 * 1.106.4, the macOS app's sandboxed network extension answers 502 for every
 * `unix:` target, even a world-accessible socket.) A crash or `kill -9`
 * still leaves the entry until the next start or quit.
 */
import type * as http from 'http';

import {
  authConfigFor,
  getRemoteAccessConfigPath,
  newToken,
  pairingUrlFor,
  readRemoteAccessConfig,
  RemoteAccessConfig,
  writeRemoteAccessConfig,
} from './config';
import { RemoteServerDeps, startRemoteServer } from './server';
import {
  classifyServeEntry,
  disableArgs,
  enableArgs,
  findTailscale,
  isReservedHttpsPort,
  isValidPort,
  parseTailscaleSelf,
  planDisable,
  planEnable,
  readJson,
  runTailscale,
  runTailscaleSync,
  ServeEntry,
} from './tailscale';

export interface RemoteAccessState {
  enabled: boolean;
  localPort: number;
  httpsPort: number;
  allowedLogins: string[];
  listening: boolean;
  tailscale: 'missing' | 'not-running' | 'running';
  serve: ServeEntry['kind'] | 'unknown';
  /** https URL on the tailnet, '' when unknown. */
  url: string;
  /** The URL with the pairing token; only while enabled. */
  pairingUrl: string;
  /** One line for the Settings status row. */
  message: string;
  error: string;
}

export interface EnableOptions {
  localPort?: number;
  httpsPort?: number;
  /** Empty or absent: the Mac's own tailnet login. */
  allowedLogins?: string[];
}

export interface ControllerDeps {
  server: Omit<RemoteServerDeps, 'getAuthConfig'>;
  configPath?: string;
  findBin?: () => string | null;
  run?: typeof runTailscale;
  /** The same CLI, synchronously: used at quit, when nothing async finishes. */
  runSync?: typeof runTailscaleSync;
  log?: (msg: string) => void;
}

export const createRemoteAccessController = (deps: ControllerDeps) => {
  const configPath = deps.configPath ?? getRemoteAccessConfigPath();
  const findBin = deps.findBin ?? (() => findTailscale());
  const run = deps.run ?? runTailscale;
  const runSync = deps.runSync ?? runTailscaleSync;
  const log = deps.log ?? ((m: string) => console.log(`[remote-access] ${m}`));
  let cfg: RemoteAccessConfig = readRemoteAccessConfig(configPath);
  let server: http.Server | null = null;
  let serverPort = 0;
  let lastError = '';

  const save = (next: RemoteAccessConfig) => {
    writeRemoteAccessConfig(next, configPath);
    cfg = next;
  };

  const serverDeps: RemoteServerDeps = {
    ...deps.server,
    // Read on every request, so a rotated token or a disable takes effect at once.
    getAuthConfig: () => authConfigFor(cfg),
    log: deps.server.log ?? ((m) => log(m)),
  };

  const stopServer = async () => {
    const s = server;
    server = null;
    serverPort = 0;
    if (!s) return;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections?.();
    });
  };

  const ensureServer = async (port: number) => {
    if (server && serverPort === port) return;
    await stopServer();
    server = await startRemoteServer(serverDeps, port);
    serverPort = port;
    log(`listening on 127.0.0.1:${port}`);
  };

  const tailscaleInfo = async () => {
    const bin = findBin();
    if (!bin) return { bin: null, self: null };
    const json = await readJson(bin, ['status', '--json'], run);
    return { bin, self: json ? parseTailscaleSelf(json) : null };
  };

  const serveEntry = async (bin: string, httpsPort: number, localPort: number) => {
    const json = await readJson(bin, ['serve', 'status', '--json'], run);
    return json === null ? null : classifyServeEntry(json, httpsPort, localPort);
  };

  const getState = async (): Promise<RemoteAccessState> => {
    const { bin, self } = await tailscaleInfo();
    const running = !!self && self.backendState === 'Running';
    const entry = bin && running ? await serveEntry(bin, cfg.httpsPort, cfg.localPort) : null;
    const dns = self?.dnsName || cfg.dnsName;
    const tailscale: RemoteAccessState['tailscale'] = !bin
      ? 'missing'
      : running
        ? 'running'
        : 'not-running';
    let message: string;
    if (tailscale === 'missing') message = 'Tailscale is not installed (no tailscale CLI found).';
    else if (tailscale === 'not-running') message = 'Tailscale is not running or not logged in.';
    else if (!cfg.enabled) message = 'Off.';
    else if (!server) message = 'On, but the local server is not running.';
    else if (entry?.kind === 'ours') message = `Serving on the tailnet at https://${dns}:${cfg.httpsPort}/`;
    else if (entry?.kind === 'absent') message = 'On, but the Tailscale Serve entry is missing — turn off and on again.';
    else if (entry?.kind === 'other') message = `Port ${cfg.httpsPort} is held by another Serve entry.`;
    else message = 'On; Serve status unknown.';
    return {
      enabled: cfg.enabled,
      localPort: cfg.localPort,
      httpsPort: cfg.httpsPort,
      allowedLogins: cfg.allowedLogins.length
        ? cfg.allowedLogins
        : self?.loginName
          ? [self.loginName]
          : [],
      listening: !!server,
      tailscale,
      serve: entry?.kind ?? 'unknown',
      url: dns ? `https://${dns}:${cfg.httpsPort}/` : '',
      pairingUrl: cfg.enabled ? pairingUrlFor({ ...cfg, dnsName: dns }) : '',
      message,
      error: lastError,
    };
  };

  /** Remove CodeV's entry on `httpsPort` if — and only if — it is still ours. */
  const removeOurEntry = async (bin: string, httpsPort: number, localPort: number) => {
    const entry = await serveEntry(bin, httpsPort, localPort);
    if (!entry) throw new Error('could not read tailscale serve status');
    const plan = planDisable(entry);
    if (plan.action === 'refuse') log(`not removing serve entry on ${httpsPort}: ${plan.reason}`);
    if (plan.action !== 'apply') return;
    const r = await run(bin, disableArgs(httpsPort));
    if (!r.ok) throw new Error(`tailscale serve off failed: ${r.stderr.trim()}`);
    log(`removed serve entry on https port ${httpsPort}`);
  };

  const enable = async (opts: EnableOptions = {}): Promise<RemoteAccessState> => {
    lastError = '';
    const localPort = opts.localPort ?? cfg.localPort;
    const httpsPort = opts.httpsPort ?? cfg.httpsPort;
    // Set once something outside this process may have changed; a failure
    // after that point leaves remote access cleanly OFF rather than half on.
    let changing = false;
    let binUsed: string | null = null;
    try {
      if (isReservedHttpsPort(httpsPort)) {
        throw new Error(`HTTPS port ${httpsPort} is reserved (443 and 17800–17849 are not used by CodeV)`);
      }
      if (!isValidPort(localPort) || !isValidPort(httpsPort)) {
        throw new Error('ports must be whole numbers from 1024 to 65535');
      }
      const { bin, self } = await tailscaleInfo();
      if (!bin) throw new Error('Tailscale is not installed (no tailscale CLI found)');
      if (!self || self.backendState !== 'Running') {
        throw new Error('Tailscale is not running or not logged in');
      }
      if (!self.dnsName) throw new Error('this Mac has no MagicDNS name; enable MagicDNS and HTTPS in Tailscale');
      const logins = (opts.allowedLogins ?? cfg.allowedLogins)
        .map((l) => l.trim())
        .filter(Boolean);
      const allowedLogins = logins.length ? logins : self.loginName ? [self.loginName] : [];
      if (allowedLogins.length === 0) throw new Error('could not read this Mac\'s tailnet login');

      changing = true;
      binUsed = bin;
      // The entry for a previous port goes first — only if it is still ours
      // (removeOurEntry checks). Also when remote access is off: a disable
      // whose removal failed leaves the entry behind, untracked.
      if (cfg.httpsPort !== httpsPort || cfg.localPort !== localPort) {
        await removeOurEntry(bin, cfg.httpsPort, cfg.localPort);
      }

      const entry = await serveEntry(bin, httpsPort, localPort);
      if (!entry) throw new Error('could not read tailscale serve status');
      const plan = planEnable(entry, httpsPort);
      if (plan.action === 'refuse') throw new Error(plan.reason);

      await ensureServer(localPort);
      save({
        ...cfg,
        enabled: true,
        localPort,
        httpsPort,
        token: cfg.token || newToken(),
        allowedLogins,
        dnsName: self.dnsName,
      });
      if (plan.action === 'apply') {
        const r = await run(bin, enableArgs(httpsPort, localPort));
        const after = await serveEntry(bin, httpsPort, localPort);
        if (!r.ok || after?.kind !== 'ours') {
          throw new Error(`tailscale serve did not take effect: ${r.stderr.trim() || 'entry not found afterwards'}`);
        }
        log(`serving https port ${httpsPort} → 127.0.0.1:${localPort}`);
      }
    } catch (err: any) {
      lastError = err?.message || String(err);
      log(`enable failed: ${lastError}`);
      if (changing) {
        if (binUsed) {
          await removeOurEntry(binUsed, httpsPort, localPort).catch(() => undefined);
        }
        if (cfg.enabled) save({ ...cfg, enabled: false });
        await stopServer();
      }
    }
    return getState();
  };

  const disable = async (): Promise<RemoteAccessState> => {
    lastError = '';
    try {
      const bin = findBin();
      if (bin) await removeOurEntry(bin, cfg.httpsPort, cfg.localPort);
    } catch (err: any) {
      lastError = err?.message || String(err);
    }
    // The token is kept, so turning it back on keeps paired devices working;
    // "Rotate token" is what revokes them.
    save({ ...cfg, enabled: false });
    await stopServer();
    return getState();
  };

  const rotateToken = async (): Promise<RemoteAccessState> => {
    save({ ...cfg, token: newToken() });
    return getState();
  };

  /**
   * At app start, when remote access is on: the local server first, then the
   * Serve entry `shutdownSync` removed at the last quit — only once the
   * server is listening (if the port is taken, something else would get the
   * tailnet's requests), and only on a port nothing else holds.
   */
  const start = async (): Promise<void> => {
    cfg = readRemoteAccessConfig(configPath);
    if (!cfg.enabled) return;
    try {
      await ensureServer(cfg.localPort);
    } catch (err: any) {
      lastError = err?.message || String(err);
      log(`start failed: ${lastError}`);
      return;
    }
    try {
      const { bin, self } = await tailscaleInfo();
      if (!bin || !self || self.backendState !== 'Running') {
        throw new Error('Tailscale is not running; the Serve entry was not added');
      }
      const entry = await serveEntry(bin, cfg.httpsPort, cfg.localPort);
      if (!entry) throw new Error('could not read tailscale serve status');
      const plan = planEnable(entry, cfg.httpsPort);
      if (plan.action === 'refuse') throw new Error(plan.reason);
      if (plan.action === 'apply') {
        const r = await run(bin, enableArgs(cfg.httpsPort, cfg.localPort));
        const after = await serveEntry(bin, cfg.httpsPort, cfg.localPort);
        if (!r.ok || after?.kind !== 'ours') {
          throw new Error(`tailscale serve did not take effect: ${r.stderr.trim() || 'entry not found afterwards'}`);
        }
        log(`serving https port ${cfg.httpsPort} → 127.0.0.1:${cfg.localPort}`);
      }
    } catch (err: any) {
      lastError = err?.message || String(err);
      log(`start: ${lastError}`);
    }
  };

  /**
   * At app quit: remove CodeV's Serve entry if — and only if — it is still
   * ours, so nothing on the tailnet reaches the loopback port while CodeV is
   * not the one listening there. Synchronous (a quitting app does not wait
   * for promises); two CLI calls, a few hundred ms. Remote access stays ON
   * in the config, so the next start brings it back. Never throws.
   */
  const shutdownSync = (): void => {
    if (!cfg.enabled) return;
    try {
      const bin = findBin();
      if (!bin) return;
      const status = runSync(bin, ['serve', 'status', '--json']);
      if (!status.ok) throw new Error('could not read tailscale serve status');
      const plan = planDisable(classifyServeEntry(JSON.parse(status.stdout || '{}'), cfg.httpsPort, cfg.localPort));
      if (plan.action !== 'apply') return;
      const r = runSync(bin, disableArgs(cfg.httpsPort));
      if (!r.ok) throw new Error(`tailscale serve off failed: ${r.stderr.trim()}`);
      log(`quit: removed serve entry on https port ${cfg.httpsPort}`);
    } catch (err: any) {
      log(`quit: ${err?.message || String(err)}`);
    }
  };

  return {
    getState,
    enable,
    disable,
    rotateToken,
    start,
    shutdownSync,
    stop: stopServer,
    /** For tests. */
    config: () => cfg,
  };
};

export type RemoteAccessController = ReturnType<typeof createRemoteAccessController>;
