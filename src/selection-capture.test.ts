import { describe, expect, it } from 'vitest';
import {
  CaptureDeps,
  captureSelection,
  ClipboardSnapshot,
} from './selection-capture';

interface FakeOptions {
  trusted?: boolean;
  ax?: string | null | Error;
  /** What the simulated ⌘C puts on the clipboard; null = nothing changes. */
  copies?: string | null | Error;
  clipboard?: string;
  restorable?: boolean;
  readThrowsAfterCopy?: boolean;
}

/** A fake pasteboard: records every call so ordering and restores are visible. */
function fakeDeps(opts: FakeOptions) {
  const calls: string[] = [];
  let clipboardText = opts.clipboard ?? '';
  const deps: CaptureDeps = {
    isAccessibilityTrusted: () => {
      calls.push('trusted?');
      return opts.trusted ?? true;
    },
    readAXSelectedText: async () => {
      calls.push('ax');
      if (opts.ax instanceof Error) throw opts.ax;
      return opts.ax ?? null;
    },
    snapshotClipboard: () => {
      calls.push('snapshot');
      return { restorable: opts.restorable ?? true, saved: clipboardText } as ClipboardSnapshot;
    },
    restoreClipboard: (s) => {
      calls.push('restore');
      clipboardText = (s as ClipboardSnapshot & { saved: string }).saved;
    },
    sendCopyAndWait: async () => {
      calls.push('copy');
      if (opts.copies instanceof Error) {
        clipboardText = 'half-copied';
        throw opts.copies;
      }
      if (opts.copies == null) return { changed: false };
      clipboardText = opts.copies;
      return { changed: true };
    },
    readClipboardText: () => {
      calls.push('read');
      // Throws once: on the read right after the copy
      if (opts.readThrowsAfterCopy && calls[calls.length - 2] === 'copy') {
        throw new Error('pasteboard busy');
      }
      return clipboardText;
    },
  };
  return { deps, calls, clipboard: () => clipboardText };
}

describe('captureSelection — strategy order', () => {
  it('1. Accessibility wins and the clipboard is never touched', async () => {
    const f = fakeDeps({ ax: '  selected via AX \n', clipboard: 'old' });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(out).toEqual({ text: 'selected via AX', source: 'accessibility', permissionMissing: false });
    expect(f.calls).toEqual(['trusted?', 'ax']);
    expect(f.clipboard()).toBe('old');
  });

  it('2. no AX selection: ⌘C is used, then the old clipboard is put back', async () => {
    const f = fakeDeps({ ax: null, copies: 'selected via copy', clipboard: 'old' });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(out).toEqual({ text: 'selected via copy', source: 'copy', permissionMissing: false });
    expect(f.calls).toEqual(['trusted?', 'ax', 'snapshot', 'copy', 'read', 'restore']);
    expect(f.clipboard()).toBe('old');
  });

  it('an AX error is treated like "no selection" (falls through to ⌘C)', async () => {
    const f = fakeDeps({ ax: new Error('AX -25212'), copies: 'copied' });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(out.source).toBe('copy');
    expect(out.text).toBe('copied');
  });

  it('3. nothing selected anywhere: falls back to the clipboard as it is, untouched', async () => {
    const f = fakeDeps({ ax: '', copies: null, clipboard: 'pressed ⌘C earlier' });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(out).toEqual({ text: 'pressed ⌘C earlier', source: 'clipboard', permissionMissing: false });
    // ⌘C changed nothing, so nothing is restored (no extra clipboard write)
    expect(f.calls).not.toContain('restore');
  });

  it('⌘C that copied only whitespace or a non-text format: restore, then clipboard fallback', async () => {
    const f = fakeDeps({ ax: null, copies: '   ', clipboard: 'old' });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(out).toEqual({ text: 'old', source: 'clipboard', permissionMissing: false });
    expect(f.calls.indexOf('restore')).toBeLessThan(f.calls.lastIndexOf('read'));
  });
});

describe('captureSelection — permission and setting', () => {
  it('setting off: clipboard only, no permission check, no hint', async () => {
    const f = fakeDeps({ ax: 'ignored', clipboard: 'clip' });
    const out = await captureSelection(f.deps, { enabled: false });
    expect(out).toEqual({ text: 'clip', source: 'clipboard', permissionMissing: false });
    expect(f.calls).toEqual(['read']);
  });

  it('no Accessibility permission: clipboard only, flagged for the one-time hint', async () => {
    const f = fakeDeps({ trusted: false, ax: 'ignored', copies: 'ignored', clipboard: 'clip' });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(out).toEqual({ text: 'clip', source: 'clipboard', permissionMissing: true });
    expect(f.calls).not.toContain('ax');
    expect(f.calls).not.toContain('copy');
  });
});

describe('captureSelection — clipboard restore', () => {
  it('a clipboard we cannot write back faithfully is never replaced by ⌘C', async () => {
    const f = fakeDeps({ ax: null, copies: 'would clobber', clipboard: 'files', restorable: false });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(f.calls).not.toContain('copy');
    expect(out).toEqual({ text: 'files', source: 'clipboard', permissionMissing: false });
  });

  it('reading the copied text throws: the old clipboard is still restored', async () => {
    const f = fakeDeps({ ax: null, copies: 'copied', clipboard: 'old', readThrowsAfterCopy: true });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(f.calls).toContain('restore');
    expect(f.clipboard()).toBe('old');
    expect(out.source).toBe('clipboard');
  });

  it('the keystroke step throws: the old clipboard is restored, then clipboard fallback', async () => {
    const f = fakeDeps({ ax: null, copies: new Error('osascript timed out'), clipboard: 'old' });
    const out = await captureSelection(f.deps, { enabled: true });
    expect(f.clipboard()).toBe('old');
    expect(out).toEqual({ text: 'old', source: 'clipboard', permissionMissing: false });
  });
});
