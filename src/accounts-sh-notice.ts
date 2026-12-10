/**
 * What Settings → Accounts says about ~/.config/codev/accounts.sh (#163).
 *
 * The tab shows the registry; the shell runs the generated file. When the
 * two disagree — another CodeV build wrote the file, or it was edited —
 * the tab would otherwise show settings the shell does not have. Pure, so
 * the wording is tested without a window.
 */

/** The shape `readAccountsShCheck` returns (src/cli/account-manager.ts). */
export type ShellFileCheck =
  | { state: 'ok' }
  | { state: 'missing' }
  | { state: 'differs'; memoryNotApplied: string[] };

export interface ShellFileNotice {
  level: 'warning' | 'info';
  text: string;
  /** Offer the button that rewrites the file from this build. */
  offerRewrite: boolean;
}

const FILE = '~/.config/codev/accounts.sh';

/**
 * The line to show, or null for nothing.
 * - `now`: the file as it is now; `atLaunch`: as this app found it at
 *   launch, before rewriting it (null when it did not check).
 * - `managed`: this app rewrites the file at every launch (a packaged app,
 *   not a test instance), so "relaunch" fixes it; a dev build does not.
 */
export const shellFileNotice = (
  now: ShellFileCheck | null | undefined,
  atLaunch: ShellFileCheck | null | undefined,
  managed: boolean,
): ShellFileNotice | null => {
  if (now && now.state !== 'ok') {
    const memory =
      now.state === 'differs' && now.memoryNotApplied.length > 0
        ? ` Memory sharing is on for ${now.memoryNotApplied
            .map((l) => `"${l}"`)
            .join(', ')} here, but the file does not apply it, so new shells start ${
            now.memoryNotApplied.length === 1 ? 'that account' : 'those accounts'
          } with ${now.memoryNotApplied.length === 1 ? 'its' : 'their'} own memory.`
        : '';
    const what =
      now.state === 'missing'
        ? `${FILE} is missing, so \`claude <account>\` does not exist in new shells.`
        : `${FILE} is not what this CodeV generates for these accounts — another CodeV build wrote it, or it was edited.`;
    const fix = managed
      ? ' Rewrite it below (CodeV also rewrites it at every launch), then open a new terminal tab.'
      : ' Rewrite it below from this build, or with `codev account regenerate`, then open a new terminal tab.';
    return { level: 'warning', text: `${what}${memory}${fix}`, offerRewrite: true };
  }
  if (atLaunch && atLaunch.state === 'differs') {
    return {
      level: 'info',
      text: `At launch, ${FILE} had been written by another CodeV build (or edited); CodeV rewrote it. Terminal tabs opened before then still have the old \`claude\` functions — open a new tab, or run \`source ~/.zshrc\`.`,
      offerRewrite: false,
    };
  }
  return null;
};

/** The labels whose memory checkbox should carry a "not applied" mark. */
export const memoryNotAppliedLabels = (
  now: ShellFileCheck | null | undefined,
): Set<string> =>
  new Set(now && now.state === 'differs' ? now.memoryNotApplied : []);
