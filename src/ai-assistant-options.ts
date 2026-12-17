/**
 * AI Assistant options stored in electron-settings (not the Prisma settings
 * table, so adding them needs no schema migration). Pure helpers only; the
 * main process does the reading and writing.
 */
import { DEFAULT_AI_MODEL, resolveModelId } from './ai-assistant-models';

export const AI_OPTION_KEYS = {
  model: 'ai-assistant-model',
  captureSelection: 'ai-assistant-capture-selection',
  openNearCursor: 'ai-assistant-open-near-cursor',
  captureHintShown: 'ai-assistant-capture-hint-shown',
} as const;

export interface AIAssistantOptions {
  /** Model id actually used (the default when nothing is stored). */
  model: string;
  /** Capture the current selection on ⌃⌘E (needs Accessibility permission). */
  captureSelection: boolean;
  /** Open the Insight window next to the mouse pointer. */
  openNearCursor: boolean;
}

export const DEFAULT_AI_OPTIONS: AIAssistantOptions = {
  model: DEFAULT_AI_MODEL,
  captureSelection: true,
  openNearCursor: false,
};

/** Normalise raw stored values; anything missing or malformed gets the default. */
export function normalizeAIOptions(raw: {
  model?: unknown;
  captureSelection?: unknown;
  openNearCursor?: unknown;
}): AIAssistantOptions {
  return {
    model: resolveModelId(raw.model),
    captureSelection:
      typeof raw.captureSelection === 'boolean'
        ? raw.captureSelection
        : DEFAULT_AI_OPTIONS.captureSelection,
    openNearCursor:
      typeof raw.openNearCursor === 'boolean'
        ? raw.openNearCursor
        : DEFAULT_AI_OPTIONS.openNearCursor,
  };
}

/**
 * Place a window of `size` next to `cursor`, kept inside `workArea`. The window
 * opens below-right of the pointer, flipping to the other side of the pointer
 * when it would leave the display.
 */
export function positionNearCursor(
  cursor: { x: number; y: number },
  size: { width: number; height: number },
  workArea: { x: number; y: number; width: number; height: number },
  offset = 12,
): { x: number; y: number } {
  let x = cursor.x + offset;
  let y = cursor.y + offset;
  const right = workArea.x + workArea.width;
  const bottom = workArea.y + workArea.height;
  if (x + size.width > right) x = cursor.x - offset - size.width;
  if (y + size.height > bottom) y = cursor.y - offset - size.height;
  // Clamp: a window larger than the space on either side still stays on screen.
  x = Math.max(workArea.x, Math.min(x, right - size.width));
  y = Math.max(workArea.y, Math.min(y, bottom - size.height));
  return { x: Math.round(x), y: Math.round(y) };
}
