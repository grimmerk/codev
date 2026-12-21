/**
 * Manifests of the other renderers split by the same engine (box ② of
 * docs/refactor-split-plan.md, §6 and §7): the pure top-level declarations of
 * `src/ai-assistant-ui.tsx` and `src/popup.tsx`.
 *
 *   yarn split:switcher --target ai-assistant
 *   yarn split:switcher --target popup
 *
 * The functions the plan named for `src/settings/accelerator.ts`
 * (`acceleratorToDisplay`, `keyEventToAccelerator`) are not here: they are
 * declared inside the popup component, not at top level, and since the plan
 * was written `acceleratorToDisplay` became a one-line call of
 * `formatAccelerator` (`src/key-labels.ts`, already tested) while
 * `keyEventToAccelerator` has no caller left.
 *
 * `getDefaultLanguage` (§6) is not here either: nothing in
 * `src/ai-assistant-ui.tsx` calls it any more (the component calls
 * `detectLanguage` directly). Dead code is deleted in a cleanup change, not
 * moved and tested.
 */
import type { ModuleSpec, Target } from './split-switcher';

const AI_ASSISTANT: ModuleSpec[] = [
  {
    file: 'src/ai-assistant/constants.ts',
    purpose: "The AI assistant's name and its first chat message.",
    items: ['aiAssistantName', 'firstAssistantMsg'],
  },
  {
    file: 'src/ai-assistant/styles.ts',
    purpose: 'Inline style objects of the AI assistant window.',
    items: ['SYSTEM_FONT', 'styles'],
  },
  {
    file: 'src/ai-assistant/types.ts',
    purpose: 'Message and conversation shapes of the AI assistant window.',
    items: ['Message', 'Conversation'],
  },
];

const POPUP: ModuleSpec[] = [
  {
    file: 'src/settings/styles.ts',
    purpose:
      'The brand THEME and the inline style objects of the settings popup.',
    items: [
      'THEME',
      'selectStyle',
      'rowStyle',
      'labelStyle',
      'smallButtonStyle',
      'UPDATE_ACTION_STYLE',
    ],
  },
  {
    file: 'src/settings/key-sections.ts',
    purpose:
      'The in-app keys listed in Settings → Shortcuts, one section per place they work.',
    items: ['KEY_SECTIONS'],
  },
];

export const RENDERER_TARGETS: Record<string, Target> = {
  'ai-assistant': {
    source: 'src/ai-assistant-ui.tsx',
    anchors: ['AIAssistantApp'],
    manifest: AI_ASSISTANT,
    step: 'box 2',
  },
  popup: {
    source: 'src/popup.tsx',
    anchors: ['PopupDefaultExample'],
    manifest: POPUP,
    step: 'box 2',
  },
};
