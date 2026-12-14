import { describe, expect, it } from 'vitest';

import { normalizeDefaultTab } from './default-tab';

describe('normalizeDefaultTab', () => {
  it('opens on Sessions when nothing is stored', () => {
    expect(normalizeDefaultTab(undefined)).toBe('sessions');
    expect(normalizeDefaultTab(null)).toBe('sessions');
    expect(normalizeDefaultTab('')).toBe('sessions');
  });

  it('keeps a stored choice, Projects included', () => {
    expect(normalizeDefaultTab('projects')).toBe('projects');
    expect(normalizeDefaultTab('sessions')).toBe('sessions');
    expect(normalizeDefaultTab('terminal')).toBe('terminal');
  });

  it('treats an unknown value as nothing stored', () => {
    expect(normalizeDefaultTab('Projects')).toBe('sessions');
    expect(normalizeDefaultTab(3)).toBe('sessions');
  });
});
