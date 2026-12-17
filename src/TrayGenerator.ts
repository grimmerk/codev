import { BrowserWindow, Menu, Tray, app, nativeImage } from 'electron';
import { DBPathMigrationManager, isUnPackaged } from './DBPathMigrationManager';
import { currentInstanceName, instanceTitle } from './instance';
import { BASE_SHORTCUTS, ShortcutSettings } from './shortcut-defaults';
import { buildTrayMenuTemplate } from './tray-menu';
const path = require('path');

export function isMAS() {
  return process.mas || false;
}

export const isMasStr = isMAS() ? 'mas' : 'nonMas';

// ref:
// https://blog.logrocket.com/building-a-menu-bar-application-with-electron-and-react/
export type { ShortcutSettings } from './shortcut-defaults';

export class TrayGenerator {
  tray: Tray;
  attachedWindow: BrowserWindow;
  onTrayClickCallback: any;
  onToggleAppMode: (() => void) | null = null;
  getAppMode: (() => string) | null = null;
  title: string;
  shortcuts: ShortcutSettings = { ...BASE_SHORTCUTS };

  constructor(
    attachedWindow: BrowserWindow,
    title: string,
    onTrayClickCallback: any,
  ) {
    this.tray = null;
    this.attachedWindow = attachedWindow;
    this.onTrayClickCallback = onTrayClickCallback;

    this.createTray(title);
  }

  updateShortcuts = (shortcuts: ShortcutSettings) => {
    this.shortcuts = shortcuts;
  };

  onTrayClick = () => {
    if (this.onTrayClickCallback) {
      this.onTrayClickCallback();
    }
  };

  rightClickMenu = () => {
    const menu = buildTrayMenuTemplate(
      this.getAppMode ? this.getAppMode() : 'normal',
      this.shortcuts,
      {
        toggleAppMode: () => {
          if (this.onToggleAppMode) this.onToggleAppMode();
        },
        openAIAssistantSettings: this.openAIAssistantSettings,
        openApiKeySettings: this.openApiKeySettings,
        openLeftClickSettings: this.openLeftClickSettings,
        openIDESettings: this.openIDESettings,
      },
    );
    this.tray.popUpContextMenu(Menu.buildFromTemplate(menu as Electron.MenuItemConstructorOptions[]));
  };

  openAIAssistantSettings = () => {
    // Send IPC event to open the settings window
    const { ipcMain } = require('electron');
    ipcMain.emit('open-ai-assistant-settings');
  };

  openApiKeySettings = () => {
    // Send IPC event to open the API key settings
    const { ipcMain } = require('electron');
    ipcMain.emit('open-api-key-settings');
  };

  openLeftClickSettings = () => {
    // Send IPC event to open left-click behavior settings
    const { ipcMain } = require('electron');
    ipcMain.emit('open-left-click-settings');
  };

  openIDESettings = () => {
    // Send IPC event to open IDE preference settings
    const { ipcMain } = require('electron');
    ipcMain.emit('open-ide-settings');
  };

  // ref: https://www.electronjs.org/docs/latest/tutorial/tray
  createTray = (title: string) => {
    let icon: Electron.NativeImage;
    if (isUnPackaged) {
      icon = nativeImage.createFromPath('images/MenuBar.png');
    } else {
      const resoucePath = path.resolve(`${app.getAppPath()}/../`);
      icon = nativeImage.createFromPath(`${resoucePath}/MenuBar.png`);
    }

    const appPath = app.getAppPath();

    const error = DBPathMigrationManager.migrateError;
    let info = '';
    // "CodeV [test]" in a test instance, so the two tray icons can be told apart.
    const label = instanceTitle('CodeV', currentInstanceName());
    if (!isMasStr) {
      info = `${isMasStr};db:${DBPathMigrationManager.databaseFilePath};schema:${DBPathMigrationManager.schemaPath};server:${DBPathMigrationManager.serverFolderPath};prismaPath:${DBPathMigrationManager.prismaPath};appPath:${appPath};info.${error}`;
      info = `${label} app.i:${info}`;
    } else {
      info = label;
    }

    this.tray = new Tray(icon);

    this.tray.setToolTip(`${info}`);
    this.tray.setTitle(title);

    this.tray.on('click', this.onTrayClick);
    this.tray.on('right-click', this.rightClickMenu);
  };
}
