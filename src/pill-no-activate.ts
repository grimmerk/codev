/**
 * A click on the notch pill must not make CodeV the active app. On macOS 27
 * Electron's `type: 'panel'` window does
 * (https://github.com/electron/electron/issues/53889), and nothing reachable
 * from JavaScript stops it (measured: docs/session-status-hooks-design.md,
 * "Notch pill"). A small native addon (native/pill-no-activate) calls
 * AppKit's private `-[NSWindow _setPreventsActivation:]` on the pill's
 * window. Remove both once Electron fixes the issue.
 *
 * The addon does one more thing, with public API that Electron does not
 * offer: `NSWindow.canHide = NO`. Computer use hides every other app while it
 * works. The pill went with CodeV, so a session that then asked was not seen;
 * and a pill shown while CodeV was hidden brought all of CodeV's windows
 * back on screen.
 *
 * Private API, so every way it can go wrong — a Mac App Store build, no file,
 * a file that does not load (wrong architecture, a signature macOS refuses),
 * a macOS without the method — leaves the pill as it was without the addon,
 * with one line in the log.
 *
 * Used by forge.config.ts too: no Electron import.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const PILL_ADDON_FILE = 'pill-no-activate.node';

/** Where native/pill-no-activate/build.sh leaves it, from the repo's root. */
export const PILL_ADDON_BUILT = path.join('native', 'pill-no-activate', 'build', PILL_ADDON_FILE);

/**
 * The one place that says which build may have the addon, asked when the app
 * is packaged (forge's platform) and again before it is loaded: the notarized
 * macOS build. Never `mas`: the App Store refuses private API.
 */
export const mayUsePillAddon = (platform: string): boolean => platform === 'darwin';

/**
 * Packaging (forge's `packageAfterCopy`, before signing): build the addon and
 * put it into Contents/Resources, for a build that may have it. Throws when
 * that fails, so that no release goes out without it by accident. `build`
 * runs here, not in prebuild.sh, because `yarn package`, `make-x86` and
 * `publish` do not run that script.
 */
export const placePillAddon = (
  platform: string,
  resourcesDir: string,
  build: () => void,
  built: string = PILL_ADDON_BUILT,
): boolean => {
  if (!mayUsePillAddon(platform)) return false;
  build();
  if (!fs.existsSync(built)) throw new Error(`${built} is missing after its build`);
  fs.copyFileSync(built, path.join(resourcesDir, PILL_ADDON_FILE));
  return true;
};

/** The first macOS (Darwin major version) with the click bug: older ones get no private call. */
export const FIRST_AFFECTED_DARWIN = 27;

export interface PillAddonDeps {
  /** `process.platform`, or `mas` in a Mac App Store build. */
  platform: string;
  /** `os.release()`: the Darwin version. */
  release: string;
  /** The addon's path in this build. */
  file: string;
  load: (file: string) => unknown;
  log: (message: string) => void;
}

const dlopen = (file: string): unknown => {
  // Not `require`: webpack would try to bundle it. The installed Node types
  // do not have `process.dlopen`.
  const mod = { exports: {} };
  (process as unknown as { dlopen: (mod: object, file: string) => void }).dlopen(mod, file);
  return mod.exports;
};

export const pillAddonDeps = (packaged: boolean, appPath: string): PillAddonDeps => ({
  platform: process.mas ? 'mas' : process.platform,
  release: os.release(),
  file: packaged ? path.join(process.resourcesPath, PILL_ADDON_FILE) : path.join(appPath, PILL_ADDON_BUILT),
  load: dlopen,
  log: (message) => console.warn(message),
});

/**
 * Returns the function to call with the pill window's native handle, before
 * each time it is shown. It keeps the window on screen while the app is
 * hidden, on every macOS, and returns true when clicks on it no longer activate the app.
 * It never throws, and after a failure it does not try again.
 */
export const createActivationGuard = (deps: PillAddonDeps): ((handle: Buffer) => boolean) => {
  let call: ((handle: Buffer) => unknown) | null | undefined;
  let keep: ((handle: Buffer) => unknown) | null = null;
  const giveUp = (why: string, affected = true): false => {
    call = null;
    deps.log(
      `[notch-pill] ${affected ? 'a click on the pill can make CodeV the active app' : 'the pill disappears while CodeV is hidden'}: ${why}`,
    );
    return false;
  };
  return (handle) => {
    if (call === undefined) {
      call = null;
      if (mayUsePillAddon(deps.platform)) {
        const affected = parseInt(deps.release, 10) >= FIRST_AFFECTED_DARWIN;
        try {
          const addon = deps.load(deps.file) as { preventActivation?: unknown; keepWhenHidden?: unknown } | null;
          if (typeof addon?.keepWhenHidden === 'function') keep = addon.keepWhenHidden as (handle: Buffer) => unknown;
          if (affected) {
            if (typeof addon?.preventActivation !== 'function') return giveUp(`${deps.file} has no preventActivation`);
            call = addon.preventActivation as (handle: Buffer) => unknown;
          }
        } catch (err) {
          return giveUp((err as Error)?.message || String(err), affected);
        }
      }
    }
    try {
      keep?.(handle);
    } catch (err) {
      keep = null;
      deps.log(`[notch-pill] the pill disappears while CodeV is hidden: ${(err as Error)?.message || String(err)}`);
    }
    if (!call) return false;
    try {
      return call(handle) === true || giveUp('this macOS has no _setPreventsActivation:');
    } catch (err) {
      return giveUp((err as Error)?.message || String(err));
    }
  };
};
