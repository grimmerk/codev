/**
 * Select-then-shortcut for AI Insight (⌃⌘E): find the text the user has
 * selected in the frontmost app, without per-app UI-tree code.
 *
 * Order, first non-empty result wins:
 *   1. Accessibility: `AXSelectedText` of the focused element. Works for
 *      native text views and leaves the clipboard alone.
 *   2. Simulated ⌘C: copy the selection, read it, then put the user's
 *      previous clipboard back. Covers apps that do not expose
 *      `AXSelectedText` (most browsers and Electron apps).
 *   3. The clipboard as it is — the behaviour before this feature (the user
 *      pressed ⌘C first).
 *
 * Steps 1 and 2 need macOS Accessibility permission; without it, or with the
 * setting off, only step 3 runs. All platform work goes through `deps` so the
 * ordering and the restore rules are unit-tested with fakes.
 */

/** Clipboard contents saved before the simulated ⌘C. */
export interface ClipboardSnapshot {
  /**
   * False when the clipboard holds a format we cannot write back (for
   * example files copied in Finder). The simulated ⌘C is skipped then, so the
   * user's clipboard is never replaced by something poorer.
   */
  restorable: boolean;
}

export interface CopyResult {
  /** Whether the pasteboard change count moved before the timeout. */
  changed: boolean;
}

export interface CaptureDeps {
  /** macOS Accessibility trust for this app (never prompts). */
  isAccessibilityTrusted(): boolean;
  /** `AXSelectedText` of the focused element of the frontmost app, or null. */
  readAXSelectedText(): Promise<string | null>;
  snapshotClipboard(): ClipboardSnapshot;
  restoreClipboard(snapshot: ClipboardSnapshot): void;
  /** Post ⌘C to the frontmost app and wait for the pasteboard to change. */
  sendCopyAndWait(timeoutMs: number): Promise<CopyResult>;
  readClipboardText(): string;
}

export type CaptureSource = 'accessibility' | 'copy' | 'clipboard';

export interface CaptureOutcome {
  text: string;
  source: CaptureSource;
  /** True when capture was wanted but Accessibility permission is missing. */
  permissionMissing: boolean;
}

export interface CaptureOptions {
  /** The "Capture selection automatically" setting. */
  enabled: boolean;
  /** How long to wait for ⌘C to change the pasteboard. */
  copyTimeoutMs?: number;
}

export const DEFAULT_COPY_TIMEOUT_MS = 400;

function clean(text: string | null | undefined): string {
  return typeof text === 'string' ? text.trim() : '';
}

/**
 * Capture via the simulated ⌘C. The previous clipboard is restored whenever
 * the copy changed it — also when reading the copied text throws — and is
 * left untouched when the copy changed nothing.
 */
async function captureByCopy(
  deps: CaptureDeps,
  timeoutMs: number,
): Promise<string> {
  const snapshot = deps.snapshotClipboard();
  if (!snapshot.restorable) return '';
  let result: CopyResult;
  try {
    result = await deps.sendCopyAndWait(timeoutMs);
  } catch (err) {
    // The ⌘C may or may not have landed; put the old clipboard back to be safe.
    deps.restoreClipboard(snapshot);
    throw err;
  }
  if (!result.changed) return '';
  try {
    return clean(deps.readClipboardText());
  } finally {
    deps.restoreClipboard(snapshot);
  }
}

export async function captureSelection(
  deps: CaptureDeps,
  options: CaptureOptions,
): Promise<CaptureOutcome> {
  const fallback = (permissionMissing: boolean): CaptureOutcome => ({
    text: clean(deps.readClipboardText()),
    source: 'clipboard',
    permissionMissing,
  });

  if (!options.enabled) return fallback(false);
  if (!deps.isAccessibilityTrusted()) return fallback(true);

  try {
    const ax = clean(await deps.readAXSelectedText());
    if (ax) return { text: ax, source: 'accessibility', permissionMissing: false };
  } catch {
    // An app that answers AX with an error is the common case; try ⌘C next.
  }

  try {
    const copied = await captureByCopy(
      deps,
      options.copyTimeoutMs ?? DEFAULT_COPY_TIMEOUT_MS,
    );
    if (copied) return { text: copied, source: 'copy', permissionMissing: false };
  } catch {
    // Fall through to the clipboard as it is.
  }

  return fallback(false);
}
