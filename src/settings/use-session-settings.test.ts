import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useSessionSettings } from './use-session-settings';

type Tab = Parameters<typeof useSessionSettings>[0]['settingsTab'];

const setup = (over: Record<string, unknown> = {}) => {
  const focus = new Set<() => void>();
  const api = {
    getSessionPreview: vi.fn(async () => ({
      userPrompt: 'both',
      assistantReply: false,
    })),
    getSessionStatusHooksEnabled: vi.fn(async () => false),
    getStatusHookHealth: vi.fn(async () => ({ enabled: true })),
    reinstallStatusHooks: vi.fn(async (): Promise<unknown> => null),
    getNotchPillEnabled: vi.fn(async () => true),
    getPillPermissionEnabled: vi.fn(async () => true),
    getPillPermissionError: vi.fn(async () => ''),
    getTranscriptArchiveStatus: vi.fn(async () => ({ enabled: true })),
    getSessionAutoBackupEnabled: vi.fn(async () => false),
    getMemoryWarningEnabled: vi.fn(async () => false),
    ...over,
  };
  vi.stubGlobal('window', {
    electronAPI: api,
    localStorage: { getItem: () => null },
    addEventListener: (type: string, f: () => void) =>
      type === 'focus' && focus.add(f),
    removeEventListener: (type: string, f: () => void) =>
      type === 'focus' && focus.delete(f),
  });
  return { api, focus };
};

const render = (settingsTab: Tab) =>
  renderHook(useSessionSettings, { settingsTab });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useSessionSettings', () => {
  it('reads every value once when the popup mounts, on any tab', async () => {
    const { api } = setup();
    const h = await render('general');
    expect(h.current).toMatchObject({
      sessionPreview: { userPrompt: 'both', assistantReply: false },
      sessionStatusHooks: false,
      hookHealth: { enabled: true },
      notchPill: true,
      pillPermission: true,
      transcriptArchive: { enabled: true },
      autoBackup: false,
      memoryWarning: false,
    });
    const counts = () =>
      Object.entries(api)
        .filter(([, f]) => f.mock.calls.length)
        .map(([name, f]) => [name, f.mock.calls.length]);
    const reads = Object.keys(api).filter((k) => k !== 'reinstallStatusHooks');
    expect(counts()).toEqual(reads.map((k) => [k, 1]));
    await h.rerender({ settingsTab: 'sessions' });
    // The permission error is read again here (below); nothing else is.
    expect(counts()).toEqual(
      reads.map((k) => [k, k === 'getPillPermissionError' ? 2 : 1]),
    );
  });

  it('one failing read does not stop the others', async () => {
    setup({
      getStatusHookHealth: async () => {
        throw new Error('no');
      },
    });
    const h = await render('general');
    expect(h.current.hookHealth).toBeNull();
    expect(h.current.autoBackup).toBe(false);
  });

  it('reads the permission error again on the Sessions tab and on focus, only there', async () => {
    const { api, focus } = setup();
    const h = await render('general');
    expect(focus.size).toBe(0);
    api.getPillPermissionError.mockResolvedValue('settings.json is read-only');
    await h.rerender({ settingsTab: 'sessions' });
    expect(h.current.pillPermissionError).toBe('settings.json is read-only');
    api.getPillPermissionError.mockResolvedValue('');
    await h.run(() => focus.forEach((f) => f()));
    expect(h.current.pillPermissionError).toBe('');
    await h.rerender({ settingsTab: 'shortcuts' });
    expect(focus.size).toBe(0);
    await h.rerender({ settingsTab: 'sessions' });
    await h.unmount();
    expect(focus.size).toBe(0);
  });

  it('Reinstall says what happened and is busy meanwhile', async () => {
    const { api } = setup();
    const h = await render('sessions');
    const answers: [unknown, string | null][] = [
      [{ ok: true, health: { healthy: true } }, 'Reinstalled.'],
      [
        { ok: true, health: { healthy: false } },
        'Reinstalled what could be written; see above.',
      ],
      [
        { ok: false, reason: 'failed', error: 'EACCES' },
        'Not reinstalled: EACCES',
      ],
      [{ ok: false, reason: 'test-instance' }, null],
    ];
    for (const [answer, note] of answers) {
      let finish: (v: unknown) => void = () => undefined;
      api.reinstallStatusHooks.mockReturnValueOnce(
        new Promise((r) => {
          finish = r;
        }),
      );
      await h.run(() => {
        void h.current.reinstallHook();
      });
      expect(h.current.hookHealthBusy).toBe(true);
      await h.run(() => finish(answer));
      expect(h.current.hookHealthBusy).toBe(false);
      expect(h.current.hookHealthNote).toBe(note);
    }
    api.reinstallStatusHooks.mockRejectedValueOnce(new Error('gone'));
    await h.run(() => h.current.reinstallHook());
    expect(h.current.hookHealthNote).toBe(
      'Not reinstalled: the request failed',
    );
    expect(h.current.hookHealthBusy).toBe(false);
  });
});
