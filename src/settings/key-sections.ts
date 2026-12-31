/**
 * The in-app keys listed in Settings → Shortcuts, one section per place they
 * work.
 *
 * Split out of src/popup.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, box 2). The code below is unchanged.
 */

// Settings → Shortcuts: the in-app keys (not editable), one section per
// place they work. Keep in step with the handlers: switcher-ui.tsx (tabs,
// Enter, r, ⌥X, ⌘D, ⌘G, ⌘K), session-identity-ui.tsx (⌘I ⌘O ⌘→ ⇧⌘C),
// session-conversation-ui.tsx (the conversation view) and
// command-palette-ui.tsx (the palette).
export const KEY_SECTIONS: { title: string; where?: string; rows: { keys: string; label: string }[] }[] = [
  {
    title: 'Tab Switching',
    rows: [
      { keys: 'Tab', label: 'Projects ↔ Sessions' },
      { keys: '⌃Tab', label: 'Cycle All Tabs' },
      { keys: '⌘[ / ⌘]', label: 'Prev / Next Tab' },
      { keys: '⌘1 / 2 / 3', label: 'Jump to Tab' },
    ],
  },
  {
    title: 'Selected Session',
    where: 'in Sessions',
    rows: [
      { keys: '↩', label: 'Switch to it (or resume)' },
      { keys: '⌘↩ / ⌘Click', label: 'Claude Desktop Session: Resume in a Terminal' },
      { keys: '⌘O', label: 'Conversation + Reply' },
      { keys: '⇧⌘O', label: 'Its Terminal, Live in the Term Tab; There ⌘↩ or a Click Types, ⌘. Stops (sessions in Rex; off until turned on in Settings → Sessions)' },
      { keys: 'r', label: 'Reply Under the Row (empty search, row picked with ↑↓)' },
      { keys: '⌥R', label: 'Reply Under the Row, also while searching or filtering' },
      { keys: 'd', label: 'In “Waiting for You”: Put the Question Away (row picked with ↑↓)' },
      { keys: 'a', label: 'In “Waiting for You”: Answer One at a Time, from This Row (⌘] Later · ⌘[ Back · ⌘D Put Away)' },
      { keys: '⌘I', label: 'Details Overlay (Space Marks Lines, ↩ Copies Them or the Focused Line, ⌘A Copies All)' },
      { keys: '⌘→ / ⌘←', label: 'Details Under Row / Close' },
      { keys: '⌥X', label: 'Reply to Several: Tick It (in a Saved List: Tick It for ▶ Open)' },
      { keys: '⌘D', label: 'Pin / Unpin' },
      { keys: '⌘G', label: 'Pin to Group (or Move to Another)' },
      { keys: '⇧⌘D', label: 'Hide / Unhide' },
      { keys: '⇧⌘C', label: 'Copy Reference (title + id)' },
      { keys: 'Right-click', label: 'Copy Menu' },
      { keys: '← / →', label: 'Fold / Unfold Its Project (by project, empty search)' },
    ],
  },
  {
    title: 'Conversation',
    where: '⌘O',
    rows: [
      { keys: 'q', label: 'Quote the Selected Text in the Reply (also in the Side Panel)' },
      { keys: 't', label: 'Put the Selected Text into the Reply of Another Session' },
      { keys: '⌘1 … ⌘9', label: 'Quote an Open Question (while Their List Is Open)' },
      { keys: 'Tab / ⇧Tab', label: 'Next / Previous Answer in a Reply With Quotes' },
      { keys: '⌘F', label: 'Find' },
      { keys: '↩ / ⇧↩', label: 'Next / Previous Match (in Find)' },
      { keys: '↩', label: 'Send the Reply' },
      { keys: '⇧↩', label: 'New Line in the Reply' },
      { keys: 'Esc', label: 'Close' },
    ],
  },
  {
    title: 'Command Palette',
    where: 'in Projects and Sessions',
    rows: [
      { keys: '> (first)', label: 'Command Mode in the Search Box' },
      { keys: '⌘K', label: 'Open / Close the Palette' },
      { keys: 'Tab', label: 'Complete (or Next Argument)' },
      { keys: '↩', label: 'Run' },
      { keys: 'Esc', label: 'Back, Then Back to Search' },
      { keys: '>$ cmd', label: 'Run a Shell Command in the Term Tab' },
      { keys: '\\>', label: 'Search for a Literal >' },
    ],
  },
  {
    title: 'Claude Session Launch',
    where: 'in Projects',
    rows: [
      { keys: '⌘↩', label: 'New Claude Session' },
      { keys: '⌥⌘↩', label: 'New Claude Session, Pick the Account' },
      { keys: '⇧↩', label: 'New Claude (CodeV Term)' },
      { keys: '⌘Click', label: 'New Claude Session' },
    ],
  },
];
