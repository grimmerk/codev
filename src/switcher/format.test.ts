import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  formatMb,
  formatRelativeTime,
  formatUptime,
  isTranscriptOnlySession,
  nextListName,
} from './format';

// Local time, so the MMDD of nextListName does not depend on the machine's zone.
const NOW = new Date(2026, 11, 5, 10, 0, 0).getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('formatRelativeTime', () => {
  it('returns an empty string for a missing timestamp', () => {
    expect(formatRelativeTime(0)).toBe('');
    expect(formatRelativeTime('')).toBe('');
  });

  it('picks the largest whole unit: just now, minutes, hours, days', () => {
    expect(formatRelativeTime(NOW - 59_000)).toBe('just now');
    expect(formatRelativeTime(NOW - 60_000)).toBe('1m ago');
    expect(formatRelativeTime(NOW - 59 * 60_000)).toBe('59m ago');
    expect(formatRelativeTime(NOW - 60 * 60_000)).toBe('1h ago');
    expect(formatRelativeTime(NOW - 23 * 3_600_000)).toBe('23h ago');
    expect(formatRelativeTime(NOW - 24 * 3_600_000)).toBe('1d ago');
    expect(formatRelativeTime(NOW - 17 * 86_400_000)).toBe('17d ago');
  });

  it('accepts an ISO string as well as epoch ms', () => {
    expect(formatRelativeTime(new Date(NOW - 5 * 60_000).toISOString())).toBe(
      '5m ago',
    );
  });
});

describe('formatUptime', () => {
  it('shows minutes under an hour', () => {
    expect(formatUptime(0)).toBe('0m');
    expect(formatUptime(12 * 60 + 59)).toBe('12m');
  });

  it('shows hours with zero-padded minutes under a day', () => {
    expect(formatUptime(3 * 3600 + 5 * 60)).toBe('3h05m');
    expect(formatUptime(23 * 3600 + 59 * 60)).toBe('23h59m');
  });

  it('shows days with hours under three days, then days only', () => {
    expect(formatUptime(86400)).toBe('1d0h');
    expect(formatUptime(2 * 86400 + 13 * 3600)).toBe('2d13h');
    expect(formatUptime(3 * 86400)).toBe('3d');
    expect(formatUptime(17 * 86400 + 23 * 3600)).toBe('17d');
  });
});

describe('formatMb', () => {
  it('rounds to whole megabytes below one gigabyte', () => {
    expect(formatMb(1536)).toBe('2MB');
    expect(formatMb(1023 * 1024)).toBe('1023MB');
  });

  it('switches to one-decimal gigabytes at 1024 MB', () => {
    expect(formatMb(1024 * 1024)).toBe('1.0GB');
    expect(formatMb(2.5 * 1024 * 1024)).toBe('2.5GB');
  });
});

describe('nextListName', () => {
  it("uses today's MMDD when it is free", () => {
    expect(nextListName([])).toBe('1205');
    expect(nextListName(['1204', '1205-2'])).toBe('1205');
  });

  it('appends the first free -N once MMDD is taken', () => {
    expect(nextListName(['1205'])).toBe('1205-2');
    expect(nextListName(['1205', '1205-2', '1205-4'])).toBe('1205-3');
  });

  it('pads single-digit months and days', () => {
    vi.setSystemTime(new Date(2026, 0, 7, 10));
    expect(nextListName([])).toBe('0107');
  });
});

describe('isTranscriptOnlySession', () => {
  it('is true only for the VS Code and Claude Desktop entrypoints', () => {
    expect(isTranscriptOnlySession({ entrypoint: 'claude-vscode' })).toBe(true);
    expect(isTranscriptOnlySession({ entrypoint: 'claude-desktop' })).toBe(
      true,
    );
    expect(isTranscriptOnlySession({ entrypoint: 'cli' })).toBe(false);
    expect(isTranscriptOnlySession({})).toBe(false);
  });
});
