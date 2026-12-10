/**
 * Applies test-instance mode (src/instance.ts) to the running app. Imported
 * by main.ts right after epipe-fix, before any module that reads Electron's
 * userData path at load time (DBPathMigrationManager computes its SQLite path
 * on import, so a later `setPath` would be too late).
 *
 * In the normal app this module does nothing.
 */
import { app, dialog } from 'electron';
import * as os from 'os';

import {
  ARCHIVE_DIR_ENV,
  configDir,
  instanceArchiveDir,
  instanceName,
  realConfigDir,
  SEEDED_STORE_FILES,
  seedStores,
  serverPort,
  userDataDir,
} from './instance';

// An invalid CODEV_INSTANCE / CODEV_SERVER_PORT stops the launch — on purpose,
// before anything has been written: a typo must not fall back to the real app.
// Throwing alone would not stop it: Electron keeps a process whose main script
// failed to load running, with no window and no tray (epipe-fix's handler
// only shows the error; measured with Electron 41). So say why, and exit.
let name: string | null;
let port: number;
try {
  name = instanceName(process.env);
  port = serverPort(process.env);
} catch (err) {
  const message = (err as Error).message;
  console.error(`[instance] ${message}`);
  dialog.showErrorBox('CodeV did not start', message);
  // Before 'ready' this ends the process at once; the throw is never reached.
  app.exit(1);
  throw err;
}

if (name !== null) {
  const userData = userDataDir(app.getPath('appData'), app.getName(), name);
  app.setPath('userData', userData);
  const stores = configDir(os.homedir(), name);
  const seeded = seedStores(realConfigDir(os.homedir()), stores, SEEDED_STORE_FILES);
  const archive = instanceArchiveDir(process.env, os.homedir());
  if (archive) process.env[ARCHIVE_DIR_ENV] = archive;
  console.log(
    `[instance] test instance "${name}": userData=${userData}, stores=${stores}` +
      `, transcript archive=${process.env[ARCHIVE_DIR_ENV]}` +
      `${seeded.length ? ` (seeded ${seeded.join(', ')})` : ''}, server port=${port}, ` +
      'global shortcuts get ⌥ added; accounts.sh, the status hook and account changes are skipped',
  );
}

export {};
