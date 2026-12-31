/**
 * Which open layer owns the keyboard, and where the focus goes back to.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5d). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useEffect, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { focusMessages, keyboardGoal } from '../answer-question/keyboard';
import type { useSessionIdentityUi } from '../session-identity-ui';
import type { LaunchAccount } from './LaunchAccountPicker';
import type { GroupPrompt } from './PinGroupDialog';
import type { SaveListPrompt } from './SaveListDialog';
import type { SwitcherMode } from './types';

/** What useKeyboardLayers reads from one render of SwitcherApp. */
export interface UseKeyboardLayersContext {
  identityUi: ReturnType<typeof useSessionIdentityUi>;
  groupPrompt: GroupPrompt | null;
  saveListPrompt: SaveListPrompt | null;
  launchPicker: { path: string; accounts: LaunchAccount[] } | null;
  settingsOpen: boolean;
  /** The session picker of "To…" (send-to/). */
  sendToOpen: boolean;
  /** The cards of decide mode (src/decide). */
  decideOpen: boolean;
  paletteOpenRef: MutableRefObject<boolean>;
  paletteInputRef: RefObject<HTMLInputElement>;
  forceFocusOnInput: () => void;
  mode: SwitcherMode;
  closePalette: (search?: string) => void;
}

/** The three functions read refs only, so the first render’s copies stay right. */
export const useKeyboardLayers = (ctx: UseKeyboardLayersContext) => {
  const {
    identityUi,
    groupPrompt,
    saveListPrompt,
    launchPicker,
    settingsOpen,
    sendToOpen,
    decideOpen,
    paletteOpenRef,
    paletteInputRef,
    forceFocusOnInput,
    mode,
    closePalette,
  } = ctx;

  const identityUiRef = useRef(identityUi);
  identityUiRef.current = identityUi;
  // The layers this file owns (the identity hook and the palette report
  // their own): the ⌘G group picker / rename, the save-list dialog, the
  // account picker and Settings. Mirrored for the listeners registered once.
  const hostLayerOpenRef = useRef(false);
  hostLayerOpenRef.current = !!groupPrompt || !!saveListPrompt || !!launchPicker || settingsOpen || sendToOpen || decideOpen;
  /**
   * ONE answer to "does an open layer own the keyboard?" — the right-click
   * menu, ⌘I details, ⌘O conversation, the palette, the ⌘G picker, the
   * save-list dialog, the account picker, Settings. While one is open,
   * nothing aimed at the list under it may act: the window-show refocus, a
   * click's refocus, the search box's row keys (↑↓ ↩ ⌘D ⌘G …), tab
   * switching, ⌘K and the global ⌃⌘K. QA found ⌘D unpinning a row behind the
   * conversation after the window was shown again and the search box had
   * taken focus back.
   */
  const layerOwnsKeyboard = (): boolean =>
    paletteOpenRef.current ||
    hostLayerOpenRef.current ||
    identityUiRef.current.hasOpenLayer();
  /**
   * Put focus back INTO the open layer, when it is not there already: the
   * palette's input, else the topmost dialog or menu — its reply box or
   * text field first, else its first focusable row, else itself. Settings
   * keeps focus with its own trap.
   */
  const focusOpenLayer = () => {
    if (paletteOpenRef.current) {
      paletteInputRef.current?.focus();
      return;
    }
    const layers = document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"]');
    const top = layers[layers.length - 1];
    if (!top || top.contains(document.activeElement)) return;
    // With a question on screen its options and fields come first in the page, and a key would choose there.
    const messages = top.querySelector<HTMLElement>('[data-messages]');
    const event = { what: 'window came back', asked: !!top.querySelector('[data-ask-card]') } as const;
    if (messages && keyboardGoal(top.matches('[data-decide]') ? 'decide' : 'window', 'nowhere', event) === 'messages') return focusMessages(messages);
    const target =
      top.querySelector<HTMLElement>('textarea:not([disabled])') ??
      top.querySelector<HTMLElement>('input:not([disabled])') ??
      top.querySelector<HTMLElement>('[tabindex="0"]') ??
      top;
    target.focus({ preventScroll: true });
  };
  /** Window shown again, or a click outside any panel: the search box — unless a layer is open. */
  const refocusRespectingLayers = () => {
    if (layerOwnsKeyboard()) focusOpenLayer();
    else forceFocusOnInput();
  };
  // The Term tab has no palette: switching there closes it.
  useEffect(() => {
    if (mode === 'terminal' && paletteOpenRef.current) closePalette();
  }, [mode]);
  return { layerOwnsKeyboard, focusOpenLayer, refocusRespectingLayers };
};
