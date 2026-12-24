/**
 * Where a new Claude session can be launched: the values of the "Launch
 * Terminal" setting (Settings → General), plus CodeV's own Term tab. The
 * command palette's "New session in a project" offers these as its optional
 * second argument; main checks a value against this list before using it.
 */

export const LAUNCH_TERMINALS = [
  { id: 'iterm2', label: 'iTerm2' },
  { id: 'terminal', label: 'Terminal.app' },
  { id: 'ghostty', label: 'Ghostty' },
  { id: 'cmux', label: 'cmux' },
  { id: 'rex', label: 'Rex' },
  { id: 'vscode', label: 'VS Code' },
  { id: 'codev', label: 'CodeV Term tab' },
] as const;

export type LaunchTerminal = (typeof LAUNCH_TERMINALS)[number]['id'];

export const isLaunchTerminal = (value: unknown): value is LaunchTerminal =>
  typeof value === 'string' && LAUNCH_TERMINALS.some((t) => t.id === value);

export const launchTerminalLabel = (id: string): string =>
  LAUNCH_TERMINALS.find((t) => t.id === id)?.label ?? id;
