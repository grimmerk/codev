import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useAppUpdate } from './use-app-update';

type Listener = (event: unknown, data: unknown) => void;

const setup = (status: unknown = null) => {
  const listeners: Listener[] = [];
  const api = {
    getAppVersion: vi.fn(async () => '9.9.9'),
    getUpdateStatus: vi.fn(async () => status),
    onUpdateStatus: vi.fn((l: Listener) => {
      listeners.push(l);
    }),
    checkForUpdate: vi.fn(),
  };
  vi.stubGlobal('window', { electronAPI: api });
  return { api, listeners };
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useAppUpdate', () => {
  it('reads the version and an update that was already downloaded', async () => {
    setup({ status: 'ready', releaseName: 'v10' });
    const h = await renderHook(useAppUpdate, undefined);
    expect(h.current).toMatchObject({
      appVersion: '9.9.9',
      updateStatus: 'ready',
      updateReleaseName: 'v10',
    });
  });

  it('registers one update listener however often it renders', async () => {
    const { api, listeners } = setup();
    const h = await renderHook(useAppUpdate, undefined);
    await h.run(() => listeners[0](null, { status: 'downloading' }));
    await h.rerender(undefined);
    expect(h.current.updateStatus).toBe('downloading');
    expect(api.onUpdateStatus).toHaveBeenCalledTimes(1);
  });

  it('reports an error when a check gets no answer in 30 s', async () => {
    const { api } = setup();
    const h = await renderHook(useAppUpdate, undefined);
    await h.run(() => h.current.triggerUpdateCheck());
    expect(api.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(h.current.updateStatus).toBe('checking');
    await h.run(() => vi.advanceTimersByTime(29_999));
    expect(h.current.updateStatus).toBe('checking');
    await h.run(() => vi.advanceTimersByTime(1));
    expect(h.current.updateStatus).toBe('error');
  });

  it('an answer stops the 30 s timer, though the listener is of the first render', async () => {
    const { listeners } = setup();
    const h = await renderHook(useAppUpdate, undefined);
    await h.run(() => h.current.triggerUpdateCheck());
    await h.run(() => listeners[0](null, { status: 'up-to-date' }));
    await h.run(() => vi.advanceTimersByTime(60_000));
    expect(h.current.updateStatus).toBe('up-to-date');
  });

  it('a second check restarts the 30 s', async () => {
    setup();
    const h = await renderHook(useAppUpdate, undefined);
    await h.run(() => h.current.triggerUpdateCheck());
    await h.run(() => vi.advanceTimersByTime(20_000));
    await h.run(() => h.current.triggerUpdateCheck());
    await h.run(() => vi.advanceTimersByTime(20_000));
    expect(h.current.updateStatus).toBe('checking');
  });
});
