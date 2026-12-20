import { afterEach, describe, expect, it, vi } from 'vitest';

// home-dir.ts asks main for the home directory when it is imported, so each
// test stubs `window.electronAPI` first and imports a fresh copy.
const load = async (getHomeDir?: () => Promise<string>) => {
  vi.resetModules();
  vi.stubGlobal('window', { electronAPI: getHomeDir ? { getHomeDir } : {} });
  return import('./home-dir');
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('home-dir', () => {
  it('leaves paths alone until main has answered', async () => {
    let answer: (dir: string) => void = () => undefined;
    const m = await load(() => new Promise((r) => (answer = r)));
    expect(m.getHomeDir()).toBe('');
    expect(m.shortenPath('/Users/u/git/codev')).toBe('/Users/u/git/codev');
    answer('/Users/u');
    await Promise.resolve();
    expect(m.getHomeDir()).toBe('/Users/u');
  });

  it('shortens the home directory and paths under it to ~', async () => {
    const m = await load(() => Promise.resolve('/Users/u'));
    await Promise.resolve();
    expect(m.shortenPath('/Users/u')).toBe('~');
    expect(m.shortenPath('/Users/u/git/codev')).toBe('~/git/codev');
  });

  it('does not shorten a sibling that only shares the prefix', async () => {
    const m = await load(() => Promise.resolve('/Users/u'));
    await Promise.resolve();
    expect(m.shortenPath('/Users/u2/git')).toBe('/Users/u2/git');
    expect(m.shortenPath('/opt/x')).toBe('/opt/x');
  });

  it('stays a no-op when the preload has no getHomeDir', async () => {
    const m = await load();
    expect(m.shortenPath('/Users/u/git')).toBe('/Users/u/git');
  });
});
