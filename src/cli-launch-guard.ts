/**
 * Stops a CLI launch that arrived as the app (see src/cli-launch.ts).
 * Imported by main.ts before instance-setup and before the instance lock:
 * it must not seed a store, wake the running CodeV or show anything.
 *
 * In a launch of the app this module does nothing.
 */
import { app } from 'electron';
import * as fs from 'fs';

import { CLI_LAUNCH_EXIT, cliLaunchMessage, cliScriptInArgv } from './cli-launch';

const script = cliScriptInArgv(process.argv);
if (script) {
  try {
    // Synchronous: the process ends on the next line.
    fs.writeSync(2, `${cliLaunchMessage(script, process.argv)}\n`);
  } catch {
    // Nobody reads stderr.
  }
  // Before 'ready' this ends the process at once (as in instance-setup.ts).
  app.exit(CLI_LAUNCH_EXIT);
}

export {};
