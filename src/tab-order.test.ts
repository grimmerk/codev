import { describe, expect, it } from 'vitest';
import { cycleTab, readShowProjectsTab, startTab, toggleTab, visibleTabs } from './tab-order';

describe('tab order with Projects shown', () => {
  it('cycles all three tabs both ways, as before', () => {
    expect(cycleTab('projects', 1, true)).toBe('sessions');
    expect(cycleTab('sessions', 1, true)).toBe('terminal');
    expect(cycleTab('terminal', 1, true)).toBe('projects');
    expect(cycleTab('projects', -1, true)).toBe('terminal');
  });

  it('toggles Projects and Sessions with Tab, and not from Term', () => {
    expect(toggleTab('projects', true)).toBe('sessions');
    expect(toggleTab('sessions', true)).toBe('projects');
    expect(toggleTab('terminal', true)).toBeNull();
  });

  it('opens on the requested tab', () => {
    expect(startTab('projects', true)).toBe('projects');
  });
});

describe('tab order with Projects hidden', () => {
  it('leaves Projects out of the header', () => {
    expect(visibleTabs(false)).toEqual(['sessions', 'terminal']);
  });

  it('cycles between Sessions and Term, never into Projects', () => {
    for (const dir of [1, -1] as const) {
      expect(cycleTab('sessions', dir, false)).toBe('terminal');
      expect(cycleTab('terminal', dir, false)).toBe('sessions');
    }
  });

  it('cycles out of Projects when ⌘1 opened it', () => {
    expect(cycleTab('projects', 1, false)).toBe('sessions');
    expect(cycleTab('projects', -1, false)).toBe('terminal');
  });

  it('makes Tab a no-op on Sessions and a way back from Projects', () => {
    expect(toggleTab('sessions', false)).toBeNull();
    expect(toggleTab('projects', false)).toBe('sessions');
  });

  it('opens on Sessions when the default tab is Projects, or when it is hidden while open', () => {
    expect(startTab('projects', false)).toBe('sessions');
    expect(startTab('terminal', false)).toBe('terminal');
  });
});

describe('readShowProjectsTab', () => {
  it('is shown unless the setting says 0', () => {
    expect(readShowProjectsTab({ getItem: () => null })).toBe(true);
    expect(readShowProjectsTab({ getItem: () => '1' })).toBe(true);
    expect(readShowProjectsTab({ getItem: () => '0' })).toBe(false);
    expect(readShowProjectsTab(undefined)).toBe(true);
  });

  it('falls back to shown when storage throws', () => {
    expect(readShowProjectsTab({ getItem: () => { throw new Error('denied'); } })).toBe(true);
  });
});
