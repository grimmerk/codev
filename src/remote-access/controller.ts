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
 * still leaves the entry until the next start or quit. A removal the CLI
 * fails (turning off, a failed enable) is recorded in the config
 * (`pendingCleanup`) and retried at start, at quit and on every status read.
 */
import type * as http from 'http';

import {
  authConfigFor,
  getRemoteAccessConfigPath,
  newToken,
  pairingUrlFor,
  readRemoteAccessConfig,
  RemoteAccessConfig,
  sameServeTarget,
  ServeTarget,
  withServeTarget,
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
  /**
   * The URL with the pairing token; only while CodeV itself answers there
   * (its server listens and the Serve entry is CodeV's). Anything else on
   * that address would receive the token. Empty otherwise.
   */
  pairingUrl: string;
  /** HTTPS ports of Serve entries CodeV still has to remove (a failed removal). */
  pendingCleanup: number[];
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
  // Enable, disable, start and the cleanup retry each read the Serve status,
  // act on it and save: they run one at a time, in call order, so one never
  // acts on what another is changing.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const r = queue.then(fn, fn);
    queue = r.catch(() => undefined);
    return r;
  };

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

  /** The entry remote access is serving through right now: not leftover. */
  const isLive = (t: ServeTarget) =>
    cfg.enabled && !!server && serverPort === t.localPort && sameServeTarget(t, cfg);

  /** A machine rename changes the name requests arrive with (`allowedHosts`). */
  const refreshDnsName = (dnsName: string | undefined) => {
    if (cfg.enabled && dnsName && dnsName !== cfg.dnsName) {
      log(`MagicDNS name changed: ${cfg.dnsName || '(none)'} → ${dnsName}`);
      save({ ...cfg, dnsName });
    }
  };

  const getState = async (): Promise<RemoteAccessState> => {
    const { bin, self } = await tailscaleInfo();
    const running = !!self && self.backendState === 'Running';
    if (bin && running) {
      await serial(async () => {
        await retryPendingCleanup(bin);
        refreshDnsName(self?.dnsName);
      });
    }
    const target: ServeTarget = { httpsPort: cfg.httpsPort, localPort: cfg.localPort };
    const entry = bin && running ? await serveEntry(bin, target.httpsPort, target.localPort) : null;
    // Asked after the read: the ports may have changed while it ran.
    const live = isLive(target);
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
    else if (!live) message = 'On, but the local server is not running.';
    else if (entry?.kind === 'ours') message = `Serving on the tailnet at https://${dns}:${cfg.httpsPort}/`;
    else if (entry?.kind === 'absent') message = 'On, but the Tailscale Serve entry is missing — turn off and on again.';
    else if (entry?.kind === 'other') message = `Port ${cfg.httpsPort} is held by another Serve entry.`;
    else message = 'On; Serve status unknown.';
    const serving = live && entry?.kind === 'ours';
    if (cfg.enabled && !serving) message += ' No pairing link until CodeV is serving there.';
    const pending = cfg.pendingCleanup.map((p) => p.httpsPort);
    if (pending.length) {
      message += ` CodeV could not remove its old Tailscale Serve entry on https port ${pending.join(', ')} yet; it retries on every refresh and at quit.`;
    }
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
      pairingUrl: serving ? pairingUrlFor({ ...cfg, dnsName: dns }) : '',
      pendingCleanup: pending,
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

  /**
   * Retry the removals that failed earlier. An entry that is gone, or no
   * longer ours, leaves the list; so does the one remote access serves now.
   * Only the entries handled here leave it: one added meanwhile stays.
   * Run inside `serial`. Never throws.
   */
  async function retryPendingCleanup(bin: string): Promise<void> {
    const before = cfg.pendingCleanup;
    if (before.length === 0) return;
    const left: ServeTarget[] = [];
    for (const t of before) {
      if (isLive(t)) continue;
      try {
        await removeOurEntry(bin, t.httpsPort, t.localPort);
      } catch (err: any) {
        log(`retry: ${err?.message || String(err)}`);
        left.push(t);
      }
    }
    const done = before.filter((t) => !left.includes(t));
    if (done.length) {
      save({ ...cfg, pendingCleanup: cfg.pendingCleanup.filter((t) => !done.some((d) => sameServeTarget(d, t))) });
    }
  }

  const enable = async (opts: EnableOptions = {}): Promise<RemoteAccessState> => {
    await serial(() => enableInner(opts));
    return getState();
  };

  const enableInner = async (opts: EnableOptions): Promise<void> => {
    lastError = '';
    const localPort = opts.localPort ?? cfg.localPort;
    const httpsPort = opts.httpsPort ?? cfg.httpsPort;
    // Set once something outside this process may have changed; a failure
    // after that point leaves remote access cleanly OFF rather than half on.
    let touched = false;
    let binUsed: string | null = null;
    // Removals the CLI failed during this call, to retry later.
    let failed: ServeTarget[] = [];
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

      touched = true;
      binUsed = bin;
      // The entry for a previous port goes first — only if it is still ours
      // (removeOurEntry checks). Also when remote access is off: a disable
      // whose removal failed leaves the entry behind.
      if (cfg.httpsPort !== httpsPort || cfg.localPort !== localPort) {
        const prev = { httpsPort: cfg.httpsPort, localPort: cfg.localPort };
        await removeOurEntry(bin, prev.httpsPort, prev.localPort).catch((err) => {
          failed = withServeTarget(failed, prev);
          throw err;
        });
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
      if (touched) {
        if (binUsed) {
          await removeOurEntry(binUsed, httpsPort, localPort).catch(() => {
            failed = withServeTarget(failed, { httpsPort, localPort });
          });
        }
        const pendingCleanup = failed.reduce(withServeTarget, cfg.pendingCleanup);
        if (cfg.enabled || pendingCleanup !== cfg.pendingCleanup) {
          save({ ...cfg, enabled: false, pendingCleanup });
        }
        await stopServer();
      }
    }
  };

  const disable = async (): Promise<RemoteAccessState> => {
    await serial(disableInner);
    return getState();
  };

  const disableInner = async (): Promise<void> => {
    lastError = '';
    let pendingCleanup = cfg.pendingCleanup;
    const current = { httpsPort: cfg.httpsPort, localPort: cfg.localPort };
    try {
      const bin = findBin();
      if (bin) await removeOurEntry(bin, cfg.httpsPort, cfg.localPort);
      // No CLI to remove it with now; retried once one is found again.
      else if (cfg.enabled) pendingCleanup = withServeTarget(pendingCleanup, current);
    } catch (err: any) {
      lastError = err?.message || String(err);
      // Off in the config, but the entry may still be there: keep trying,
      // or it proxies the tailnet to a port anyone on this Mac can take.
      pendingCleanup = withServeTarget(pendingCleanup, current);
    }
    // The token is kept, so turning it back on keeps paired devices working;
    // "Rotate token" is what revokes them.
    save({ ...cfg, enabled: false, pendingCleanup });
    await stopServer();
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
  const start = (): Promise<void> => serial(startInner);

  const startInner = async (): Promise<void> => {
    cfg = readRemoteAccessConfig(configPath);
    if (!cfg.enabled) {
      if (cfg.pendingCleanup.length === 0) return;
      const { bin, self } = await tailscaleInfo();
      if (bin && self?.backendState === 'Running') await retryPendingCleanup(bin);
      return;
    }
    try {
      await ensureServer(cfg.localPort);
    } catch (err: any) {
      lastError = err?.message || String(err);
      log(`start failed: ${lastError}`);
      // An entry a crash left behind would now proxy the tailnet to whatever
      // holds the port: remove it if it is still ours, or keep trying.
      const bin = findBin();
      if (bin) {
        await retryPendingCleanup(bin);
        await removeOurEntry(bin, cfg.httpsPort, cfg.localPort).catch((e: any) => {
          log(`start: ${e?.message || String(e)}`);
          save({
            ...cfg,
            pendingCleanup: withServeTarget(cfg.pendingCleanup, { httpsPort: cfg.httpsPort, localPort: cfg.localPort }),
          });
        });
      }
      return;
    }
    try {
      const { bin, self } = await tailscaleInfo();
      if (!bin || !self || self.backendState !== 'Running') {
        throw new Error('Tailscale is not running; the Serve entry was not added');
      }
      refreshDnsName(self.dnsName);
      await retryPendingCleanup(bin);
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
    if (!cfg.enabled && cfg.pendingCleanup.length === 0) return;
    const bin = findBin();
    if (!bin) return;
    /** `removeOurEntry`, blocking. True when it removed the entry. Throws on a CLI failure. */
    const removeSync = (t: ServeTarget): boolean => {
      const status = runSync(bin, ['serve', 'status', '--json']);
      if (!status.ok) throw new Error('could not read tailscale serve status');
      const plan = planDisable(classifyServeEntry(JSON.parse(status.stdout || '{}'), t.httpsPort, t.localPort));
      if (plan.action !== 'apply') return false;
      const r = runSync(bin, disableArgs(t.httpsPort));
      if (!r.ok) throw new Error(`tailscale serve off failed: ${r.stderr.trim()}`);
      log(`quit: removed serve entry on https port ${t.httpsPort}`);
      return true;
    };
    if (cfg.enabled) {
      try {
        removeSync(cfg);
      } catch (err: any) {
        log(`quit: ${err?.message || String(err)}`);
      }
    }
    const before = cfg.pendingCleanup;
    if (before.length === 0) return;
    const left = before.filter((t) => {
      // The current entry was just handled above.
      if (cfg.enabled && sameServeTarget(t, cfg)) return false;
      try {
        removeSync(t);
        return false;
      } catch (err: any) {
        log(`quit: ${err?.message || String(err)}`);
        return true;
      }
    });
    if (left.length !== before.length) {
      try {
        save({ ...cfg, pendingCleanup: left });
      } catch (err: any) {
        log(`quit: could not save the config: ${err?.message || String(err)}`);
      }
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
