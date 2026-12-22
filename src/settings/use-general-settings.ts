/**
 * The values Settings → General shows. Read once when the popup mounts;
 * Launch at Login again each time Settings opens.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { useEffect, useState } from 'react';
import { readShowProjectsTab } from '../tab-order';
import { FALLBACK_DEFAULT_TAB, normalizeDefaultTab } from '../default-tab';

/** What the hook reads from PopupDefaultExample, as values of the current render. */
interface GeneralSettingsContext {
  isOpen: boolean;
}

export const useGeneralSettings = ({ isOpen }: GeneralSettingsContext) => {
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [sessionTerminalApp, setSessionTerminalApp] = useState('iterm2');
  const [sessionTerminalMode, setSessionTerminalMode] = useState('tab');
  const [defaultSwitcherMode, setDefaultSwitcherMode] = useState<string>(FALLBACK_DEFAULT_TAB);
  const [showProjectsTab, setShowProjectsTabSetting] = useState(() => readShowProjectsTab(window.localStorage));
  const [idePreference, setIdePreference] = useState('VSCode');
  const [leftClickBehavior, setLeftClickBehavior] =
    useState('switcher_window');
  const [isMASBuild, setIsMASBuild] = useState(false);
  const [appModeState, setAppModeState] = useState('normal');
  const [ideDataAccessGranted, setIdeDataAccessGranted] = useState(false);

  useEffect(() => {
    if (isOpen) {
      window.electronAPI.getLoginItemSettings().then((settings: any) => {
        setLaunchAtLogin(settings.openAtLogin);
      });
    }
  }, [isOpen]);

  const handleLaunchAtLoginChange = (checked: boolean) => {
    setLaunchAtLogin(checked);
    window.electronAPI.setLoginItemSettings(checked);
  };

  useEffect(() => {
    window.electronAPI.getAppMode().then((mode: string) => {
      setAppModeState(mode || 'normal');
    });
    window.electronAPI.getSessionTerminalApp().then((app: string) => {
      setSessionTerminalApp(app || 'iterm2');
    });
    window.electronAPI.getSessionTerminalMode().then((mode: string) => {
      setSessionTerminalMode(mode || 'tab');
    });
    window.electronAPI.getDefaultSwitcherMode().then((mode: string) => {
      setDefaultSwitcherMode(normalizeDefaultTab(mode));
    });
    window.electronAPI.getIDEPreference().then((ide: string) => {
      setIdePreference(ide || 'VSCode');
    });
    window.electronAPI
      .getLeftClickBehavior()
      .then((behavior: string) => {
        setLeftClickBehavior(behavior || 'switcher_window');
      });
    window.electronAPI.getIsMAS().then((mas: boolean) => {
      setIsMASBuild(mas);
      if (mas) {
        window.electronAPI.checkIDEDataAccess(idePreference || 'VSCode').then((granted: boolean) => {
          setIdeDataAccessGranted(granted);
        });
      }
    });
  }, []);

  return {
    launchAtLogin,
    sessionTerminalApp,
    setSessionTerminalApp,
    sessionTerminalMode,
    setSessionTerminalMode,
    defaultSwitcherMode,
    setDefaultSwitcherMode,
    showProjectsTab,
    setShowProjectsTabSetting,
    idePreference,
    setIdePreference,
    leftClickBehavior,
    setLeftClickBehavior,
    isMASBuild,
    appModeState,
    setAppModeState,
    ideDataAccessGranted,
    setIdeDataAccessGranted,
    handleLaunchAtLoginChange,
  };
};
