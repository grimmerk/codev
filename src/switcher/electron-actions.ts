/**
 * Thin wrappers over window.electronAPI and the local server used by the
 * switcher (and by popup.tsx).
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */

// import { fetchVSCodeBasedOpenedWindows, SERVER_URL, deleteRecentProjectRecord } from "./vscode-based-ide-utility"
// The local server's URL, from main via the preload (src/instance.ts).
export const SERVER_URL = window.electronAPI.serverUrl;

export function invokeVSCode(path: string, optionPress = false) {
  // press option for VSCode -r --reuse-window
  // Force to open a file or folder in an already opened window.
  const option = `${optionPress ? '-r ' : ''}`;
  window.electronAPI.invokeVSCode(`${path}`, option);
}

export function hideApp() {
  window.electronAPI.hideApp();
}

export function searchWorkingFolder(path: string) {
  window.electronAPI.searchWorkingFolder(path);
}

export function openFolderSelector() {
  window.electronAPI.openFolderSelector();
}

export function closeAppClick() {
  window.electronAPI.closeAppClick();
}

export function fetchVSCodeBasedIDESqlite() {
  window.electronAPI.fetchVSCodeBasedIDESqlite();
}
export function deleteVSCodeBasedIDESqliteRecord(path: string) {
  console.log('ui deleteVSCodeBasedIDESqliteRecord:');

  window.electronAPI.deleteVSCodeBasedIDESqliteRecord(path);
}

export const fetchWorkingFolder = async (): Promise<{
  id: number;
  workingFolder?: string;
}> => {
  const url = `${SERVER_URL}/user`;
  const resp = await fetch(url);
  const json = await resp.json();
  return json;
};

export const saveWorkingFolder = async (workingFolder: string) => {
  const url = `${SERVER_URL}/user`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  const resp = await fetch(url, {
    body: JSON.stringify({ workingFolder }),
    method: 'POST',
    headers,
  });
  const json = await resp.json();
  return json;
};
