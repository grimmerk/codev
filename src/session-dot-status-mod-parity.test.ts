// The Claude Code mod (integrations/claude-code-mod) counts sessions by the
// same rule as the window's dots, but ships as a folder and cannot import
// from src/: its stale-working rule is a copy. This test keeps the two in
// step. It lives in src/ so the mod's own type check never pulls in src/.
import { describe, expect, it } from 'vitest';

import { STALE_WORKING_SEC, dotStatus } from './session-dot-status';
import {
  STALE_WORKING_SEC as MOD_STALE_SEC,
  effectiveHookStatus,
} from '../integrations/claude-code-mod/hooks/core';

describe('the Claude Code mod and the window read a status file alike', () => {
  it('agrees on every status and age', () => {
    expect(MOD_STALE_SEC).toBe(STALE_WORKING_SEC);
    const now = 2_000_000;
    for (const status of ['working', 'idle', 'needs-attention'])
      for (const age of [
        0,
        60,
        STALE_WORKING_SEC,
        STALE_WORKING_SEC + 1,
        86_400,
      ]) {
        const entry = { status, timestamp: now - age };
        expect(effectiveHookStatus(entry, now)).toBe(dotStatus(entry, now));
      }
  });
});
