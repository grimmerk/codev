// In src/cli, because the CLI is made of that folder alone: `codev queue run
// --room` reads it, and so does the app (live-sessions.ts).

/**
 * What the machine as a whole is doing about memory, so the live view can
 * warn before the cursor starts to stutter. Measured the night this was
 * added: 42 `claude` processes at 5.1GB pushed a 32GB machine to 18GB of
 * swap and the compositor to 40–80% CPU; the number that said so first was
 * swap, not any process's RSS.
 */
export interface MemoryPressure {
  swapUsedMb: number;
  swapTotalMb: number;
  /**
   * `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical.
   * Never a placeholder: when either figure is unreadable the whole object
   * is absent (`parseMemoryPressure` returns null).
   */
  level: number;
}

/**
 * Parse the two lines `sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level`
 * prints, e.g. `total = 14336.00M  used = 13066.94M  free = 1221.06M  (encrypted)`
 * and `1`. Null when either is missing — a missing figure is not zero.
 */
export const parseMemoryPressure = (out: string): MemoryPressure | null => {
  const lines = out.split('\n').map((l) => l.trim());
  const swap = lines.find((l) => l.includes('used ='));
  const levelLine = lines.find((l) => /^\d+$/.test(l));
  if (!swap || !levelLine) return null;
  const num = (label: string): number | null => {
    const m = new RegExp(`${label} = ([0-9.]+)([KMG])`).exec(swap);
    if (!m) return null;
    const v = Number(m[1]);
    return m[2] === 'G' ? v * 1024 : m[2] === 'K' ? v / 1024 : v;
  };
  const used = num('used');
  const total = num('total');
  if (used === null || total === null) return null;
  return { swapUsedMb: used, swapTotalMb: total, level: Number(levelLine) };
};
