import { describe, expect, it } from 'vitest';

import { claudeNotesFor, NotesFacts } from './codex-claude-notes';

const facts = (over: Partial<NotesFacts> = {}): NotesFacts => ({
  home: '/Users/me/.codex',
  defaultHome: '/Users/me/.codex',
  registered: 2,
  chosenHome: () => '/Users/me/.codex',
  memoryDir: () => '/Users/me/.claude/projects/-Users-me-game/memory',
  isFile: () => true,
  ...over,
});
const FILE = '/Users/me/.claude/projects/-Users-me-game/memory/MEMORY.md';

describe('claudeNotesFor: only the Codex account the folder belongs to', () => {
  it('names the index to that account', () => {
    expect(claudeNotesFor(facts())).toBe(FILE);
  });

  it('names nothing to another account, or when no rule names one', () => {
    expect(claudeNotesFor(facts({ home: '/Users/me/.codex-work' }))).toBeNull();
    expect(claudeNotesFor(facts({ chosenHome: () => undefined }))).toBeNull();
  });

  it('names nothing when the account rules cannot be read, or the server does not know its home', () => {
    expect(claudeNotesFor(facts({ registered: null }))).toBeNull();
    expect(claudeNotesFor(facts({ home: undefined, chosenHome: () => undefined }))).toBeNull();
  });

  it('without registered Codex accounts only the default home counts', () => {
    const none = { registered: 0, chosenHome: (): string | undefined => undefined };
    expect(claudeNotesFor(facts(none))).toBe(FILE);
    expect(claudeNotesFor(facts({ ...none, home: '/tmp/other' }))).toBeNull();
  });

  it('asks for the account (git) only when there is something to name', () => {
    const chosenHome = (): string => {
      throw new Error('asked');
    };
    expect(claudeNotesFor(facts({ isFile: () => false, chosenHome }))).toBeNull();
  });

  it('names nothing when there is no index, or its path would break the line', () => {
    expect(claudeNotesFor(facts({ isFile: () => false }))).toBeNull();
    expect(claudeNotesFor(facts({ memoryDir: () => '/Users/me/a\nb' }))).toBeNull();
  });
});
