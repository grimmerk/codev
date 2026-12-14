import { describe, expect, it } from 'vitest';
import {
  backgroundViewerBadge,
  showTerminalBadge,
  terminalBadgeOf,
  terminalsDiffer,
} from './terminal-badge';

describe('terminalBadgeOf', () => {
  it('names the terminal of a running session only', () => {
    expect(terminalBadgeOf({ isActive: true }, 'ghostty')).toBe('ghostty');
    expect(terminalBadgeOf({ isActive: false }, 'ghostty')).toBeNull();
    expect(terminalBadgeOf({ isActive: true }, 'unknown')).toBeNull();
    expect(terminalBadgeOf({ isActive: true }, undefined)).toBeNull();
  });

  it('leaves a Claude Desktop row to its own badge', () => {
    expect(terminalBadgeOf({ isActive: true, entrypoint: 'claude-desktop' }, 'ghostty')).toBeNull();
  });
});

describe('terminalsDiffer', () => {
  it('is false when every running row is in one terminal', () => {
    expect(terminalsDiffer(['ghostty', 'ghostty', null, 'Ghostty'])).toBe(false);
    expect(terminalsDiffer([null, null])).toBe(false);
    expect(terminalsDiffer([])).toBe(false);
  });

  it('is true as soon as two terminals are on screen', () => {
    expect(terminalsDiffer(['ghostty', null, 'vscode'])).toBe(true);
  });
});

describe('showTerminalBadge', () => {
  it('shows every badge when the terminals differ', () => {
    expect(showTerminalBadge('ghostty', true, [])).toBe(true);
  });

  it('hides a badge that is the same on every row', () => {
    expect(showTerminalBadge('ghostty', false, [])).toBe(false);
    expect(showTerminalBadge('ghostty', false, ['codev'])).toBe(false);
  });

  it('keeps a badge the search matched, so the row shows why it is there', () => {
    expect(showTerminalBadge('ghostty', false, ['ghost'])).toBe(true);
  });

  it('never shows a row without a badge', () => {
    expect(showTerminalBadge(null, true, ['ghost'])).toBe(false);
  });
});

describe('backgroundViewerBadge', () => {
  it("names the terminal of a background session's open attach viewer", () => {
    expect(backgroundViewerBadge({ background: true, viewerTerminal: 'ghostty' })).toBe('ghostty');
  });

  it('is null with no viewer open, an unknown terminal, or an ordinary session', () => {
    expect(backgroundViewerBadge({ background: true })).toBeNull();
    expect(backgroundViewerBadge({ background: true, viewerTerminal: 'unknown' })).toBeNull();
    expect(backgroundViewerBadge({ viewerTerminal: 'ghostty' })).toBeNull();
    expect(backgroundViewerBadge(undefined)).toBeNull();
  });
});
