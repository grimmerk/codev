/**
 * The values Settings → Sessions shows, and the state of the hooks behind
 * them. Read once when the popup mounts; the permission error is read again
 * each time the tab is shown or the window regains focus.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { useEffect, useState } from 'react';
import {
  DEFAULT_SESSION_PREVIEW,
  SessionPreviewSettings,
} from '../session-preview';
import { readRowDensity, RowDensity } from '../row-density';
import {
  readSessionsOpenScope,
  SessionsOpenScope,
} from '../sessions-open-scope';

/** What the hook reads from PopupDefaultExample, as values of the current render. */
interface SessionSettingsContext {
  settingsTab: 'general' | 'sessions' | 'accounts' | 'shortcuts' | 'remote';
}

export const useSessionSettings = ({ settingsTab }: SessionSettingsContext) => {
  const [sessionPreview, setSessionPreview] = useState<SessionPreviewSettings>(DEFAULT_SESSION_PREVIEW);
  const [rowDensity, setRowDensitySetting] = useState<RowDensity>(() => readRowDensity(window.localStorage));
  const [openScope, setOpenScopeSetting] = useState<SessionsOpenScope>(() => readSessionsOpenScope(window.localStorage));
  const [sessionStatusHooks, setSessionStatusHooks] = useState(true);
  // Is the status hook in place (#93)? null until the first check answers.
  const [hookHealth, setHookHealth] = useState<Awaited<
    ReturnType<Window['electronAPI']['getStatusHookHealth']>
  > | null>(null);
  const [hookHealthBusy, setHookHealthBusy] = useState(false);
  const [hookHealthNote, setHookHealthNote] = useState<string | null>(null);
  const refreshHookHealth = () =>
    window.electronAPI.getStatusHookHealth().then(setHookHealth).catch(() => undefined);
  const reinstallHook = async () => {
    setHookHealthBusy(true);
    setHookHealthNote(null);
    try {
      const r = await window.electronAPI.reinstallStatusHooks();
      setHookHealth(r);
      setHookHealthNote(
        r.ok
          ? r.health.healthy
            ? 'Reinstalled.'
            : 'Reinstalled what could be written; see above.'
          : r.reason === 'failed'
            ? `Not reinstalled: ${r.error || 'a write failed'}`
            : null,
      );
    } catch {
      setHookHealthNote('Not reinstalled: the request failed');
    } finally {
      setHookHealthBusy(false);
    }
  };
  const [notchPill, setNotchPill] = useState(false);
  // Answer permission prompts from the pill (T2): the setting, and why it
  // could not be applied (a settings.json CodeV cannot write)
  const [pillPermission, setPillPermission] = useState(false);
  const [pillPermissionError, setPillPermissionError] = useState('');
  const [autoBackup, setAutoBackup] = useState(true);
  const [memoryWarning, setMemoryWarning] = useState(true);
  const [transcriptArchive, setTranscriptArchive] = useState<
    import('../transcript-archive-service').TranscriptArchiveStatus | null
  >(null);
  // The pill-permission error is read again each time the Sessions tab is
  // shown or the window regains focus: the start-up apply may finish after
  // Settings first asked.
  useEffect(() => {
    if (settingsTab !== 'sessions') return undefined;
    const refresh = () => {
      window.electronAPI.getPillPermissionError().then(setPillPermissionError).catch(() => undefined);
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [settingsTab]);

  useEffect(() => {
    window.electronAPI.getSessionPreview().then((preview) => {
      if (preview) setSessionPreview(preview);
    });
    window.electronAPI.getSessionStatusHooksEnabled().then((enabled: boolean) => {
      setSessionStatusHooks(enabled);
    });
    refreshHookHealth();
    window.electronAPI.getNotchPillEnabled().then((enabled: boolean) => {
      setNotchPill(enabled);
    });
    window.electronAPI.getPillPermissionEnabled().then(setPillPermission).catch(() => undefined);
    window.electronAPI.getPillPermissionError().then(setPillPermissionError).catch(() => undefined);
    window.electronAPI.getTranscriptArchiveStatus().then(setTranscriptArchive).catch(() => undefined);
    window.electronAPI.getSessionAutoBackupEnabled().then(setAutoBackup).catch(() => undefined);
    window.electronAPI.getMemoryWarningEnabled().then(setMemoryWarning).catch(() => undefined);
  }, []);

  return {
    sessionPreview,
    setSessionPreview,
    rowDensity,
    setRowDensitySetting,
    openScope,
    setOpenScopeSetting,
    sessionStatusHooks,
    setSessionStatusHooks,
    hookHealth,
    hookHealthBusy,
    hookHealthNote,
    setHookHealthNote,
    refreshHookHealth,
    reinstallHook,
    notchPill,
    setNotchPill,
    pillPermission,
    setPillPermission,
    pillPermissionError,
    setPillPermissionError,
    autoBackup,
    setAutoBackup,
    memoryWarning,
    setMemoryWarning,
    transcriptArchive,
    setTranscriptArchive,
  };
};
