/**
 * Applies test-instance mode (src/instance.ts) to the running app. Imported
 * by main.ts right after epipe-fix, before any module that reads Electron's
 * userData path at load time (DBPathMigrationManager computes its SQLite path
 * on import, so a later `setPath` would be too late).
 *
 * In the normal app this module does nothing.
 */
import { app } from 'electron';
import * as os from 'os';

import {
  configDir,
  instanceName,
  realConfigDir,
  SEEDED_STORE_FILES,
  seedStores,
  serverPort,
  userDataDir,
} from './instance';

// Throws on an invalid CODEV_INSTANCE / CODEV_SERVER_PORT — on purpose, before
// anything has been written: a typo must not fall back to the real app.
const name = instanceName(process.env);
const port = serverPort(process.env);

if (name !== null) {
  const userData = userDataDir(app.getPath('appData'), app.getName(), name);
  app.setPath('userData', userData);
  const stores = configDir(os.homedir(), name);
  const seeded = seedStores(realConfigDir(os.homedir()), stores, SEEDED_STORE_FILES);
  console.log(
    `[instance] test instance "${name}": userData=${userData}, stores=${stores}` +
      `${seeded.length ? ` (seeded ${seeded.join(', ')})` : ''}, server port=${port}, ` +
      'global shortcuts get ⌥ added; accounts.sh, the status hook and account changes are skipped',
  );
}

export {};
