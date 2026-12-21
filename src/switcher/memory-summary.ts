/**
 * The machine's swap and memory pressure, as the live chip's tooltip states it.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-phase2.ts (docs/refactor-split-plan.md,
 * phase 2). The statements inside the function are unchanged; they read
 * what they used to close over from `ctx`, which the component builds from
 * the same render.
 */
import { formatMb } from './format';
import type { LiveReport } from './types';

/** What the summary reads from SwitcherApp. */
export interface MemorySummaryContext {
  memory: NonNullable<LiveReport>['memory'] | undefined;
}

export const memorySummaryOf = (ctx: MemorySummaryContext) => {
  const { memory } = ctx;

  // Both swap figures are the whole machine's (`vm.swapusage` has no
  // per-process view), and beside `● N live` they read as Claude Code's own
  // (#156), so the scope is stated, not left to be inferred.
  const memorySummary = memory
    ? `machine swap ${formatMb(memory.swapUsedMb * 1024)} in use by every app, not only Claude Code (swap file ${formatMb(memory.swapTotalMb * 1024)}, grows on demand, not a limit) · pressure ${memory.level >= 4 ? 'critical' : memory.level >= 2 ? 'warn' : 'normal'}`
    : '';
  return memorySummary;
};
