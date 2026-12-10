/**
 * Settings → Sessions → Session Status: the lines that say whether the
 * status hook is in place (#93). Pure, no imports: the renderer runs it on
 * the report `get-status-hook-health` returns (checkHookHealth in
 * session-status-hooks.ts), and vitest runs it on fixtures.
 */

export interface HookHealthView {
  /** `ok` — nothing to do; `problem` — something is missing or stale. */
  tone: 'ok' | 'problem';
  /** One line per finding; the healthy case is a single line. */
  lines: string[];
  /** Whether the Reinstall button acts, and why not. */
  reinstall: { enabled: boolean; why?: string };
}

type ScriptState = 'ok' | 'missing' | 'outdated' | 'not-executable';

export interface HookHealthInput {
  health: {
    script: { path: string; state: ScriptState };
    /** Every script (main, batch); absent in a report from an older build. */
    scripts?: { path: string; state: ScriptState }[];
    accounts: {
      label: string;
      state: 'ok' | 'missing' | 'partial' | 'unreadable';
      missingEvents: string[];
    }[];
    healthy: boolean;
    /** Every event the hook registers for. */
    events: string[];
  };
  enabled: boolean;
  testInstance: boolean;
}

const SCRIPT_LINE: Record<string, string> = {
  missing: 'The hook script is missing',
  outdated: 'The hook script is not the one this version installs',
  'not-executable': 'The hook script is not executable',
};

export const hookHealthView = (r: HookHealthInput): HookHealthView => {
  const reinstall = r.testInstance
    ? { enabled: false, why: 'A test instance never writes the hook: it belongs to the installed app' }
    : !r.enabled
      ? { enabled: false, why: 'Turn Session Status on first' }
      : { enabled: true };
  const h = r.health;
  if (h.healthy) {
    const who = h.accounts.map((a) => a.label).join(', ');
    return { tone: 'ok', lines: [`✓ Hook installed${who ? ` for ${who}` : ''}`], reinstall };
  }
  const lines: string[] = [];
  for (const s of h.scripts ?? [h.script]) {
    if (s.state !== 'ok') lines.push(`✗ ${SCRIPT_LINE[s.state]} (${s.path})`);
  }
  for (const a of h.accounts) {
    if (a.state === 'missing') lines.push(`✗ ${a.label}: not registered in settings.json`);
    else if (a.state === 'partial') {
      lines.push(
        `✗ ${a.label}: registered for ${h.events.length - a.missingEvents.length} of ${h.events.length} events (missing ${a.missingEvents.join(', ')})`,
      );
    } else if (a.state === 'unreadable') {
      lines.push(
        `✗ ${a.label}: settings.json is not valid JSON — Reinstall leaves it alone; fix it by hand`,
      );
    }
  }
  return { tone: 'problem', lines, reinstall };
};
