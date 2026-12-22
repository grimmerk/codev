/**
 * The running version and the state of the auto-update: read once, then
 * followed through the main process's update events.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { useEffect, useState } from 'react';

export const useAppUpdate = () => {
  const [appVersion, setAppVersion] = useState('');
  const [updateStatus, setUpdateStatus] = useState<'idle' | 'checking' | 'downloading' | 'ready' | 'up-to-date' | 'error'>('idle');
  const [updateReleaseName, setUpdateReleaseName] = useState('');
  const [updateTimer, setUpdateTimer] = useState<ReturnType<typeof setTimeout> | null>(null);

  const triggerUpdateCheck = () => {
    setUpdateStatus('checking');
    if (updateTimer) clearTimeout(updateTimer);
    const timer = setTimeout(() => setUpdateStatus('error'), 30000);
    setUpdateTimer(timer);
    window.electronAPI.checkForUpdate();
  };

  useEffect(() => {
    window.electronAPI.getAppVersion().then((version: string) => {
      setAppVersion(version);
    });
    window.electronAPI.getUpdateStatus().then((data: any) => {
      if (data) {
        setUpdateStatus(data.status);
        if (data.releaseName) setUpdateReleaseName(data.releaseName);
      }
    });
    window.electronAPI.onUpdateStatus((_event: any, data: any) => {
      setUpdateStatus(data.status);
      if (data.releaseName) setUpdateReleaseName(data.releaseName);
      // Clear timeout when we get a real response
      setUpdateTimer((prev) => { if (prev) clearTimeout(prev); return null; });
    });
  }, []);

  return {
    appVersion,
    updateStatus,
    updateReleaseName,
    triggerUpdateCheck,
  };
};
