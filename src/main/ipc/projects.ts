/**
 * The Projects tab: open a project in the IDE, the working-folder search,
 * alerts, and the home directory.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { dialog, ipcMain } from 'electron';
import { existsSync, readdirSync } from 'fs';
import { isDebug } from '../../utility';
import { openVSCodeBasedIDE } from '../../vscode-based-ide-utility';
import type { BrowserWindow } from 'electron';

/** What main.ts passes in: constants it never reassigns. */
export interface ProjectsIpcDeps {
  getSwitcherWindow: () => BrowserWindow;
  hideSwitcherWindow: () => void;
}

export const registerProjectsIpc = (deps: ProjectsIpcDeps): void => {
  const { getSwitcherWindow, hideSwitcherWindow } = deps;

  /** https://www.electronjs.org/docs/latest/tutorial/ipc */
  ipcMain.on('invoke-vscode', (event, path: string, option: string) => {
    // if (isDebug) {
    //   console.log('invoke', { /*event,*/ path });
    //   tray.tray.setTitle(`CodeV(${path ? path[path.length - 1] : 'n'})`);
    // }

    if (!existsSync(path)) {
      if (isDebug) {
        console.log('Path does not exist:', path);
      }
      // send message to Electron, not really use now, just in case
      const window = getSwitcherWindow();
      if (window) {
        window.webContents.send('xwin-not-found');
        
        dialog.showMessageBox(window, {
        message: `Path does not exist: ${path}`,
        buttons: ['OK'],
        defaultId: 0, // bound to buttons array
        cancelId: 1, // bound to buttons array
        });
      }

      return;
    }

    const ifForceReuseWin = option ? true : false;

    openVSCodeBasedIDE(path, ifForceReuseWin);

    hideSwitcherWindow();
  });

  ipcMain.on('pop-alert', (event, alert: string) => {
    const window = getSwitcherWindow();
    if (window) {
      dialog.showMessageBox(window, {
      message: alert,
      buttons: ['OK'],
      defaultId: 0, // bound to buttons array
      cancelId: 1, // bound to buttons array
      });
    }
  });

  ipcMain.on('search-working-folder', (event, path: string) => {
    if (!path) {
      return;
    }

    // console.time('readdir');

    // 0.2ms ~ 100 item
    // 0.27ms ~ 2item
    // 0.4ms for git folder, ~200
    /** TODO: use async way to improve performance */
    const directoriesInDIrectory = readdirSync(path, {
      withFileTypes: true,
    });

    /** readdir-all subfolder: 96.554ms */
    const returnPathlist = [];
    // const subListCount = 0; // 3785
    for (const item of directoriesInDIrectory) {
      if (item.name.startsWith('.')) {
        continue;
      }

      const itemPath = path + '/' + item.name;
      if (!item.isDirectory()) {
        if (item.name.endsWith('.code-workspace')) {
          returnPathlist.push(itemPath);
        }
        continue;
      }
      returnPathlist.push(itemPath);

      // TODO: this is macOs path style. use Node.js path.join()
      const targetSpacePath = itemPath + '/' + item.name + '.code-workspace';
      if (existsSync(targetSpacePath)) {
        returnPathlist.push(targetSpacePath);
        // if (targetSpacePath.endsWith('.code-workspace')) {
        //   console.log('targetSpacePath,', targetSpacePath);
        // }
      }
    }

    // console.timeEnd('readdir');
    // console.log({ returnPathlist: returnPathlist.length });

    const window = getSwitcherWindow();
    if (window) {
      window.webContents.send('working-folder-iterated', returnPathlist);
    }
  });

  ipcMain.handle('get-home-dir', () => {
    return require('os').homedir();
  });
};
