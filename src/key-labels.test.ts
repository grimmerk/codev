import { describe, expect, it } from 'vitest';
import { formatAccelerator } from './key-labels';

describe('formatAccelerator', () => {
  it('writes modifiers in the macOS order whatever order the accelerator stores', () => {
    // The default Quick Switcher accelerator, and a test instance's (⌥ added).
    expect(formatAccelerator('Command+Control+R')).toBe('⌃⌘R');
    expect(formatAccelerator('Command+Control+Alt+R')).toBe('⌃⌥⌘R');
    expect(formatAccelerator('Shift+Command+Alt+Control+K')).toBe('⌃⌥⇧⌘K');
  });

  it('gives one spelling for every alias of a modifier', () => {
    expect(formatAccelerator('CmdOrCtrl+Shift+C')).toBe('⇧⌘C');
    expect(formatAccelerator('Ctrl+Option+T')).toBe('⌃⌥T');
  });

  it('keeps a named key, and says nothing for no accelerator', () => {
    expect(formatAccelerator('Command+Enter')).toBe('⌘Enter');
    expect(formatAccelerator('')).toBe('');
    expect(formatAccelerator(undefined)).toBe('');
  });
});
