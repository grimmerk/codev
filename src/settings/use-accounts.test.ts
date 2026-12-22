import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useAccounts } from './use-accounts';

const MAIN = {
  label: 'main',
  dir: '/Users/x/.claude',
  isAnchor: true,
  isCurrentDefault: true,
};
const WORK = {
  label: 'work',
  dir: '/Users/x/.claude-work',
  isAnchor: false,
  isCurrentDefault: false,
};
const OTHER = { ...WORK, label: 'other', dir: '/Users/x/.claude-old-name' };

const deferred = <T>() => {
  let resolve: (v: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const setup = (accounts: unknown[] = [MAIN, WORK, OTHER]) => {
  const focus = new Set<() => void>();
  const ok = async (): Promise<Record<string, unknown>> => ({ ok: true });
  const api = {
    getAccounts: vi.fn(
      async (): Promise<Record<string, unknown>> => ({
        ok: true,
        accounts,
        shellInstalled: true,
      }),
    ),
    getAccountShareStatus: vi.fn(
      async (label: string): Promise<Record<string, unknown>> => ({
        ok: true,
        status: { of: label },
      }),
    ),
    addAccount: vi.fn(ok),
    removeAccount: vi.fn(ok),
    renameAccount: vi.fn(ok),
    setDefaultAccount: vi.fn(ok),
    setAccountShareMemory: vi.fn(ok),
    shareAccountItem: vi.fn(ok),
    syncAccountSettings: vi.fn(ok),
  };
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', {
    electronAPI: api,
    dispatchEvent,
    addEventListener: (type: string, f: () => void) =>
      type === 'focus' && focus.add(f),
    removeEventListener: (type: string, f: () => void) =>
      type === 'focus' && focus.delete(f),
  });
  return { api, focus, dispatchEvent };
};

const OPEN = { isOpen: true, settingsTab: 'accounts' } as const;
const ELSEWHERE = { isOpen: true, settingsTab: 'general' } as const;

beforeEach(() => {
  vi.stubGlobal(
    'CustomEvent',
    class {
      constructor(readonly type: string) {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useAccounts', () => {
  it('loads each time the tab is shown, tells the switcher, drops old notices', async () => {
    const { api, dispatchEvent } = setup();
    const h = await renderHook(useAccounts, ELSEWHERE);
    expect(api.getAccounts).not.toHaveBeenCalled();
    await h.rerender(OPEN);
    expect(h.current.accounts).toHaveLength(3);
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'codev-accounts-changed' }),
    );
    await h.run(() => h.current.setAccountsNotice('old'));
    await h.rerender(ELSEWHERE);
    await h.rerender(OPEN);
    expect(api.getAccounts).toHaveBeenCalledTimes(2);
    expect(h.current.accountsNotice).toBe('');
  });

  it('shows why a load failed, and does not claim there are no accounts', async () => {
    const { api } = setup();
    api.getAccounts.mockRejectedValueOnce(new Error('bad registry'));
    const h = await renderHook(useAccounts, OPEN);
    expect(h.current.accountsError).toBe('bad registry');
    expect(h.current.accountsLoaded).toBe(false);
  });

  it('runs one operation at a time', async () => {
    const { api } = setup();
    const h = await renderHook(useAccounts, OPEN);
    const first = deferred<Record<string, unknown>>();
    api.setDefaultAccount.mockReturnValueOnce(first.promise);
    await h.run(() => h.current.handleSetDefaultAccount('work'));
    expect(h.current.accountsBusy).toBe(true);
    expect(h.current.accountsLocked).toBe(true);
    await h.run(() => h.current.handleRemoveAccount('other'));
    expect(api.removeAccount).not.toHaveBeenCalled();
    await h.run(() => first.resolve({ ok: true }));
    expect(h.current.accountsBusy).toBe(false);
    expect(h.current.accountsNotice).toMatch(/resolves to "work"/);
  });

  it('is free again after an operation that threw, with its reason', async () => {
    const { api } = setup();
    const h = await renderHook(useAccounts, OPEN);
    api.removeAccount.mockRejectedValueOnce(new Error('locked'));
    await h.run(() => h.current.handleRemoveAccount('work'));
    expect(h.current.accountsError).toBe('locked');
    expect(h.current.accountsBusy).toBe(false);
  });

  it('names the folder of a removed account, not one made from its label', async () => {
    setup();
    const h = await renderHook(useAccounts, OPEN);
    await h.run(() => h.current.handleRemoveAccount('other'));
    expect(h.current.accountsNotice).toContain('/Users/x/.claude-old-name');
  });

  it('the first account also registers the existing login, under the name typed', async () => {
    const { api } = setup([]);
    const h = await renderHook(useAccounts, OPEN);
    await h.run(() => h.current.setNewAccountLabel(' work '));
    await h.run(() => h.current.handleAddAccount());
    // Untouched: main decides, and the notice says what it will pick.
    expect(api.addAccount).toHaveBeenLastCalledWith('work', undefined);
    expect(h.current.accountsNotice).toContain('registered as "main"');
    expect(h.current.newAccountLabel).toBe('');
    await h.run(() => {
      h.current.setNewAccountLabel('main');
      h.current.setAnchorNameInput('home');
    });
    await h.run(() => h.current.handleAddAccount());
    expect(api.addAccount).toHaveBeenLastCalledWith('main', 'home');
  });

  it('a rename to the same name only closes the field', async () => {
    const { api } = setup();
    const h = await renderHook(useAccounts, OPEN);
    await h.run(() => h.current.setRenamingLabel('work'));
    await h.run(() => h.current.handleRenameAccount('work', 'work'));
    expect(h.current.renamingLabel).toBeNull();
    expect(api.renameAccount).not.toHaveBeenCalled();
  });

  it('a late answer for another account does not fill the open panel', async () => {
    const { api } = setup();
    const h = await renderHook(useAccounts, OPEN);
    const slow = deferred<Record<string, unknown>>();
    api.getAccountShareStatus.mockReturnValueOnce(slow.promise);
    await h.run(() => h.current.toggleSharing('work'));
    await h.run(() => h.current.toggleSharing('other'));
    expect(h.current.shareStatus).toEqual({ of: 'other' });
    await h.run(() => slow.resolve({ ok: true, status: { of: 'work' } }));
    expect(h.current.shareStatus).toEqual({ of: 'other' });
  });

  it('reads the sharing panel again on focus, only while it is on screen', async () => {
    const { api, focus } = setup();
    const h = await renderHook(useAccounts, OPEN);
    const fire = () => h.run(() => focus.forEach((f) => f()));
    await fire();
    expect(api.getAccountShareStatus).not.toHaveBeenCalled();
    await h.run(() => h.current.toggleSharing('work'));
    await fire();
    expect(api.getAccountShareStatus.mock.calls).toEqual([['work'], ['work']]);
    await h.rerender(ELSEWHERE);
    await fire();
    expect(api.getAccountShareStatus).toHaveBeenCalledTimes(2);
    await h.rerender({ ...OPEN, isOpen: false });
    await fire();
    expect(api.getAccountShareStatus).toHaveBeenCalledTimes(2);
    expect(focus.size).toBe(1);
    await h.unmount();
    expect(focus.size).toBe(0);
  });
});
