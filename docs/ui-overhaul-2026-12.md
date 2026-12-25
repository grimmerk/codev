# CodeV UI overhaul, December 2026

The large UI/UX pass that the December review (`docs/ui-ux-review-2026-12.md`) left open: one token layer for every visual value, a calmer header, status colours that can be told apart, denser rows, thin scrollbars and no sideways scrolling, text at 4.5:1 or more, and a switch for the Projects tab. Built in grimmerk/codev#230 and released in 1.0.103.

## Contents

1. [Summary](#1-summary)
2. [Words used here](#2-words-used-here)
3. [The visual direction](#3-the-visual-direction)
4. [The token table](#4-the-token-table)
5. [What changed, per surface](#5-what-changed-per-surface)
6. [The Projects tab, and how often each surface is used](#6-the-projects-tab-and-how-often-each-surface-is-used)
7. [Tray menu, tray windows, notch pill and remote page](#7-tray-menu-tray-windows-notch-pill-and-remote-page)
8. [How it was checked](#8-how-it-was-checked)
9. [What was left, and why](#9-what-was-left-and-why)

There are no diagrams: every change is to how one surface looks, and the screenshots taken while building it hold private session text, so they are not in the repository. Each surface is described in words in § 5.

## 1. Summary

| | Before | After |
|---|---|---|
| Hex colour literals in the five main renderer files (Sessions, conversation, details, Settings, palette) | 270 | 18 (one-off hues listed in § 9) |
| Font sizes in those files | 10 (9, 10, 10.5, 11, 12, 13, 14, 15, 16, 18px) | 6 named sizes |
| Text pairs under 4.5:1 found by the live contrast scan | 4 named in the review (active tab 2.3, Quit 4.1, Accounts Remove 3.3, Projects placeholder 3.5) | 0 on Sessions, conversation, Settings and Projects |
| Sessions rows fully visible at 800×600 | 6–7 (rows were 73px) | 13–14 (compact rows, the default) |
| "Working" and "waiting for you" dots | orange `#e8956a` and coral `#e57373`, 1.1:1 apart | blue `#6cb6ff` and the notch pill's orange `#ff9f0a`, 8px |
| Horizontal scrollbars | possible on every scroller (`overflow-y: auto` implies `overflow-x: auto`) | clipped on every list; code blocks in the conversation view wrap (the AI Assistant's do not, § 9) |

What to look at first, in this order:

1. **The Sessions list at rest.** One line per row, title first, project after it, the waiting chip in the search row when a session waits for you.
2. **`↓` through the list.** The selected row gets a graphite fill and opens its prompt and reply lines. Moving the mouse selects rows but never opens one.
3. **Settings → Sessions → Rows.** Choose *Comfortable* if you miss the reply under every row.
4. **Settings → General → Projects Tab.** Whether to hide it is your call (§ 6).

## 2. Words used here

| Term | Meaning |
|---|---|
| Token | A named visual value (`TEXT.hint`, `FONT.sm`, `RADIUS.chip`) defined once in `src/ui-tokens.ts`. Components use the name, not the number. |
| Surface | A background a piece of text sits on: the list, a panel, a field, a button. |
| Contrast ratio | The Web Content Accessibility Guidelines (WCAG) 2 measure of how readable text is on its background. Small text needs at least 4.5:1 (level AA). |
| Chip | A small outlined label: `● 50 live`, `PR #12`, `only`, `3 waiting`. |
| Compact / comfortable rows | The two row densities in § 5.2. Compact is one line per row; comfortable is the old row with its preview lines. |
| Keyboard-selected row | The row the arrow keys (or Enter, ⌘D, …) act on. The mouse also selects rows, but compact rows open only for a keyboard selection. |
| Waiting | A running session whose status hook says `needs-attention`: Claude asked a question or a permission. |
| IDE | Integrated development environment: here VS Code or Cursor, the editors the Projects tab opens folders in. |
| DevTools protocol | The Chrome DevTools Protocol (CDP), which drives and inspects an Electron window from a script; the live checks used it. |
| Test instance | A second CodeV started with `CODEV_INSTANCE=<name>`, which copies the real stores once and never writes them (README). |

## 3. The visual direction

**Graphite surfaces, grey text in four steps, and turquoise as a signal for "where you are".** CodeV is a tool one person keeps open all day, read in short glances between other work. So the screen should be quiet at rest, and the few things that need a decision should be found by colour and size, not by reading.

Four rules follow from that:

1. **Turquoise marks position and the primary action.** It marks the active tab, the selected row's edge, keyboard focus and the open Settings button, and it fills a panel's one primary button (Send, Save). It is never a status. A filled turquoise always carries dark ink (`TEXT.onAccent`, 7.4:1); white on it was 2.3:1.
2. **One hue per state, and each state is named once.** Live green, pin gold, saved-list blue, branch purple, warning amber, destructive coral, waiting orange, working blue. The review counted four greens, four reds and two focus blues; each family is now one token.
3. **Hierarchy by weight and order before colour.** A row reads title (bright, 14px), then project (secondary grey, 12px), then branch (hint, italic). The title used to be green, which also meant "live".
4. **Every tokenized text pair is checked, not eyeballed.** `src/ui-tokens.ts` lists the text-on-surface pairs made of tokens, and a test fails if one drops under 4.5:1. The one-off hues in § 9 are outside that list; measured by hand, their text is 5.7:1 or more on its own surface.

What was deliberately *not* done: no new typeface (the system font reads well at 10–14px on macOS and matches the menu bar), no gradients, no shadows beyond the existing panel shadow, no motion added. The one loud element is the waiting chip, because it is the one thing on screen that asks for action.

## 4. The token table

All in `src/ui-tokens.ts`. "Was" lists the values the token replaced.

### 4.1 Surfaces and lines

| Token | Value | Used for | Was |
|---|---|---|---|
| `SURFACE.list` | `#1a1a1a` | Sessions and Projects list, code blocks | `#1a1a1a`, `#1b1b1b` |
| `SURFACE.base` | `#1e1e1e` | window frame, conversation view | `#1e1e1e` |
| `SURFACE.panel` | `#252525` | header, Settings, detail panels | `#252525`, `#252526` |
| `SURFACE.raised` | `#2a2a2a` | inactive conversation tab, quiet fills | `#2a2a2a` |
| `SURFACE.field` | `#2d2d2d` | text fields | `#2d2d2d`, `#2e2e2e` |
| `SURFACE.control` | `#333333` | buttons, chips with a fill | `#333` |
| `SURFACE.hover` | `#3a3a3a` | hovered row or control | `#3a3a3a`, `#444` as a fill |
| `SURFACE.rowSelected` | `#222628` | keyboard-selected Sessions row (new) | transparent |
| `SURFACE.selected` | `#064f61` | selected Projects row | `#064f61` |
| `SURFACE.cursor` | `#1b3035` | menu and palette item under the keyboard cursor: a turquoise-tinted graphite, one selection language with the list | `#094771`, the editor blue, on which hint grey was 2.9:1 |
| `LINE.subtle` / `default` / `strong` | `#333` / `#444` / `#555` | rules, outlines, disabled fills — never text | `#333`, `#3a3a3a`, `#444`, `#454545`, `#555`–`#888` as borders |

### 4.2 Text

| Token | Value | On `#1a1a1a` | Used for | Was |
|---|---|---|---|---|
| `TEXT.bright` | `#ffffff` | 17.4 | emphasis | `#fff` |
| `TEXT.primary` | `#e9e9e9` | 14.3 | titles | `#e9e9e9`, `#e0e0e0`, `#e6e6e6`, `#ddd` |
| `TEXT.body` | `#cccccc` | 10.8 | message text | `#ccc` |
| `TEXT.muted` | `#bbbbbb` | 9.1 | key labels | `#bbb` |
| `TEXT.secondary` | `#a0a0a0` | 6.7 | paths, project name | `#a0a0a0`, `#9a9a9a`, `#aaa` |
| `TEXT.raisedHint` | `#999999` | 6.1 | hints in a field, placeholders | `#999` |
| `TEXT.hint` | `#8c8c8c` | 5.2 | hints, counts, notes | `#8c8c8c`, `#888`, `#777`, `#666`, `#555` as text |
| `TEXT.disabled` | `#666666` | 3.0 | disabled menu items and the AI Assistant's disabled Send (WCAG exempts inactive controls) | `#666`, `#555` |
| `TEXT.onAccent` | `#0b1f22` | 7.4 on turquoise | active tab, open Settings, primary button | white (2.3) |
| `TEXT.onHighlight` | `#1a1a1a` | — | text on gold / blue / orange fills | `#1a1a1a`, `#1e1e1e` |

### 4.3 Accent and states

| Token | Value | Meaning | Was |
|---|---|---|---|
| `ACCENT.base` | `#00bcd4` | where you are: active tab, selected edge, focus ring; also the fill of a primary button | `#00bcd4`, `#007fd4` |
| `ACCENT.soft` | `#8ecfda` | informational notes | `#8ecfda` |
| `STATE.attention.text` | `#ff9f0a` | waiting for you (new) | `#e57373` in the list, `#ff9800` on the remote page |
| `STATE.working.text` | `#6cb6ff` | Claude is mid-turn (new) | `#e8956a`, `#ff9800` on the remote page |
| `STATE.live` | `#7ec87e` text, `#4caf50` line | running, success | `#7ec87e`, `#66bb6a`, `#4caf50`, `#28a745`, `#8fd18f`, `#7cb87c`, `#8fbc8f`, `#8a8` |
| `STATE.pin` | `#e0b060` text, `#f5b942` fill | pinned, search highlight | `#e0b060`, `#c9a227` (as text), `#e0c060`, `#ffd080` |
| `STATE.warn` | `#e0a030` | needs attention, nothing lost | `#e0a030` |
| `STATE.danger.text` | `#ef8a73` | destructive actions and errors | `#e07a5f`, `#e57373`, `#e05252`, `#cc6666`, `#f08c8c`, `#dc3545` |
| `STATE.list` | `#9dc8e0` | saved lists, the reply line | `#9dc8e0` |
| `STATE.lineage` | `#ce93d8` | branches, account badges | `#ce93d8`, `#c8a2ff`, `#c9a0e8` |
| `STATE.info.text` | `#4fc1ff` | links in the conversation view | `#4fc1ff` |

### 4.4 Type, spacing, radii, shapes

| Token | Values | Notes |
|---|---|---|
| `FONT` | `xs` 10, `sm` 11, `md` 12, `lg` 14, `heading` 13, `display` 16px | 9px became 10, 10.5 became 11, 15 became 14, 18 became 16 |
| `SPACE` | 0, 2, 4, 6, 8, 12, 16px | for new code; existing paddings were left as they were |
| `RADIUS` | `mark` 2, `chip` 3, `control` 4, `panel` 6, `window` 8, `round` 999 | by role, not by size; the 9px pill chips became 3px |
| `chipStyle(variant)` | one chip shape, the hue from the state | used by the search-row chips |
| `buttonStyle(variant)` | `primary`, `secondary`, `quiet`, `danger` | used by Settings' Quit and update buttons and the tray forms |
| `SCROLLBAR_CSS` | 6px rounded thumb in a 10px gutter, no track | injected in the switcher, the AI Assistant, the Settings window and the remote page |

## 5. What changed, per surface

### 5.1 Header

- "Dev Hub" and "normal mode / menu bar mode" are gone; the mode is in the `CodeV` and `⤢` tooltips. The header is 4px shorter.
- The tabs are a `tablist` of `tab`s with `aria-selected` for screen readers, and lost their inline `outline: none`, so the shared focus ring shows on them.
- The tabs are a segmented control on the list colour, with the active tab filled turquoise and dark ink (7.4:1, was 2.3:1).
- Settings was the heaviest thing in the header (bold 14px, filled). It is now a quiet outlined control the height of the tabs, `⚙ Settings`, filled only while open (review P11).
- With Projects hidden (§ 6), the tab control shows Sessions and Term only.

### 5.2 Sessions list

- **Title first.** A row with a custom title reads `title  project [branch]`: the title in primary 14px, the project after it in secondary 12px. A row without a title shows the project as its title, as before. The title is no longer green, so green means only "live".
- **Status dots.** Working is blue and waiting is orange, both 8px (the two states that change by themselves, found by size as well as hue), idle is green, no status yet is grey (it was purple). The dot centres on the title line. With the system's *Reduce motion* on, the dots no longer pulse or blink. They move about three times a second, moved by one timer, and only while the window has the focus (`src/dot-motion.ts`): a CSS animation is drawn at the full rate of the screen for as long as the window can be seen, also behind others. Measured in the packaged app, percent of one core, before and after: 10 sessions in front 9.1 → 2.7, behind 11.2 → 1.2, with the side panel 10.3 → 3.9; 30 sessions 12.4 → 2.9, 13.8 → 2.0, 11.9 → 4.7; the pill alone 8.5 → 1.5. `steps()` on the CSS animation only halved it: its clock runs on.
- **The waiting chip.** When a running session waits for you, the search row shows `N waiting` in orange. A click (or Enter on it) searches `is:waiting`; again shows every session.
- **Waiting first in the live scope.** With `● live` on, sessions waiting for you come first; each half keeps its order (`isWaiting` in `src/session-list-view.ts`, tested and mutation-checked).
- **One waiting rule.** The chip's count, `is:waiting`, waiting-first and compact rows all use `effectiveStatus` (`src/session-search.ts`): needs-attention, unless the session's terminal is gone. A second review found the chip said "2 waiting" while its click listed 3; that cannot happen now (tested, mutation-checked). With its filter on and nothing waiting, the chip reads `none waiting` in plain grey, and the empty list says *Nothing is waiting for you* (likewise for `is:working` and `is:idle`) instead of "try fewer words".
- **`is:waiting`, `is:working`, `is:idle`** join the search syntax (`src/session-search.ts`, same single compiled matcher; aliases `is:attention`, `is:busy`). Only a running session matches them; the list re-filters when a status changes. The `?` cheat sheet lists them.
- **Compact rows (default).** A row is its title line only. The prompt and reply lines open on the keyboard-selected row and on a waiting session. While searching, a closed row shows its first "why it matched" line and a `+N` (a prompt or reply that matched is named on that line, since the row does not show it); the open row shows everything. Clearing the search closes the open row. Moving the mouse selects rows but does not open them, so the list does not reflow under the pointer — the problem that stopped P7 in the review. The mouse selects a row only when the pointer itself travels at least 3px from where the selection last changed (`src/hover-selection.ts`, tested): when `↑`/`↓` opens one row and closes another, the row that slides under a resting pointer is not selected, neither is a row that a scroll brings under it, and a pixel of jitter does not take the selection back from the keyboard. 13–14 rows fit at 800×600, against 6–7. Settings → Sessions → Rows → *Comfortable* brings back the old rows. Logic: `src/row-density.ts` (tested).
- **Quieter second line.** A first prompt that is a slash command (`/effort`, `/rename …`) or repeats the title is not shown; while searching it stays only when it holds a query word.
- **One match line per row** (review P7). In compact mode a closed search hit shows its first explanation line (`you said #N`, `path`, `claude said`, …) and a `+N` chip; the keyboard-selected row shows the rest (up to three lines for a `text:` or `link:` search). The review left P7 because a row that grew on hover would reflow the list under the pointer; opening only on a keyboard selection removes that problem.
- **The search box keeps one width, and a wide one** (review P6, second option). `by match` and `save list…` now sit inside the right end of the box while they apply, instead of reserving width beside it. What is fixed is that typing does not change it: measured at 800px, 397px empty and 397px after the first letter (258px both ways after #227, and 394 → 258 before that). Its width does still follow the chips beside it — a second reviewer measured 405px and 344px in other states (the `N waiting` chip, the count's text) — so it is not a fixed size; a fixed flex-basis would be the next step if that drift bothers.
- **`N msgs` left the row**; it is in the time's tooltip. The time uses tabular digits.
- **The selected row** has a graphite fill (`#222628`) as well as the turquoise edge. Every text colour on it clears 4.5:1 (hint text is 4.54).
- **`unpin all`** in the pinned zone's header now behaves like a group's actions (review P5, the half grimmerk/codev#227 left): shown on hover over the header, on keyboard focus and while armed, so the destructive chip no longer sits at rest beside `only`. Measured live: opacity 0 at rest, 1 under the pointer.
- **One name per idea** (review P10): the line that explains a match says `claude said` / `you said`, the words a `text:` search uses, instead of `match assistant` / `match reply` / `match prompt`.
- **Chips** in the search row share one shape (`chipStyle`): 3px corners, 10px text, the state's hue.
- **The count** ("100 sessions") is quieter and is the one item in the search row that may shrink; at the 640px minimum width it used to run past the window's edge.

### 5.3 Conversation view and detail views

- Code blocks wrap instead of scrolling sideways. Every scroller clips horizontally.
- Removed diff lines, the `D` file status and a failed-send message were drawn in a border colour (3.9–4.1:1); they use the state's text colour now.
- The right-click menu's *Copy reference* shows its key, `⇧⌘C`, after the preview (review P12); it was the only action with a key that did not.
- The right-click menu, the palette, the group picker and the account picker mark the item under the keyboard cursor with the same turquoise-tinted graphite (`SURFACE.cursor`) instead of the editor blue; hints on it use the secondary grey (5.3:1; the palette's disabled commands were 2.9:1). The reason a palette command is unavailable is that grey too, not the pin gold.
- Disabled items in the right-click menu read as disabled again (`TEXT.disabled`); the token pass had made them hint grey.

### 5.4 Settings (the switcher's popup)

- `Quit` was red underlined text, 4.1:1, with no keyboard access. It is a real button, `Quit CodeV`, in the readable coral (6.2:1 on the panel). `Check for update` is a button too, and so are the states it turns into: `Install & Restart`, `Latest ↻` and `Retry`.
- Accounts → Remove was 3.3:1 on its button; it is 5.1:1.
- Shortcuts → *Edit* / *Cancel* and *Reset* were clickable text with no keyboard access (review P12); they are buttons now. Checked live: *Edit* puts focus in the key-capture field, Esc cancels it.
- New: General → **Projects Tab** (Shown / Hidden), Sessions → **Rows** (Compact / Comfortable).
- **Keyboard:** opening Settings puts focus on the current tab's button (it was on the panel itself), and **Esc closes Settings first**, handing focus back to the search box; only the next Esc hides the window. While a shortcut is being edited, Esc cancels the edit and Settings stays open. Checked live over CDP: open → focus on `general`; Esc → panel closed, window visible, focus in the search box; Edit, Esc, Esc → edit cancelled, then panel closed.
- One keyboard focus ring for every button, chip and select: 2px turquoise, keyboard only (`:focus-visible`). Fifteen inline `outline: none` in these files had removed it, for the mouse and the keyboard alike; text fields keep their caret and border instead of the ring.

### 5.5 Projects tab

- The search placeholder was react-select's own grey, 3.5:1; it is the field hint grey, 4.8:1.
- Rows are 36px instead of 48px: the row had 6px of padding above and below on top of its 34px height. 14 projects fit at 800×600, against 10 (measured with `~/git` as the Working Dir in the test instance).
- The selected row is the same as in Sessions: graphite fill and turquoise edge (it was a 8% turquoise wash).
- A folder never opened in an IDE is the secondary grey in normal weight, not green: green means "running" everywhere else. Folders opened before stay bright and medium weight.
- Its list clips sideways, as before.

### 5.6 Term tab

- Its find bar and buttons read their colours from the tokens, and the find box keeps a visible outline when it loses focus. *Claude in Terminal*, the overlay button at the bottom right, was quiet by `opacity: 0.6`, which put its label near 2.5:1 over the terminal; it is quiet by its hint grey on an opaque fill now (5.0:1, whatever the terminal shows behind it) and lights up with the turquoise border on hover.

### 5.7 Every window: scrollbars

Chromium's default macOS scrollbar is a 15px light track that looks foreign on dark panels. Every window now draws a 6px rounded thumb inside a 10px gutter, with no track and no corner square: faint at rest (so a keyboard user scrolling with the arrows still sees where they are), brighter under the pointer. `color-scheme: dark` is set on the switcher, so native widgets match. **Why a horizontal bar appeared at all:** a scroller with `overflow-y: auto` and no `overflow-x` also scrolls sideways, so any row a pixel too wide (a long CJK reply cut by character count, a long branch name) grew one. The lists, the conversation view, the palette, the group picker, the detail overlay and Settings now set `overflow-x: hidden`, and the long lines already end in an ellipsis. In the test instance no scroller overflowed sideways at 640px or 800px, before or after; the fix is defensive, so if a bar still appears with real data, the culprit is a fixed width in a row, which the clip now hides rather than scrolls.

## 6. The Projects tab, and how often each surface is used

There is no telemetry, so this reasons from the feature set and the keyboard flows.

| Surface | Job | When it is used | Cost on screen |
|---|---|---|---|
| Sessions | find, resume or answer a Claude Code session | all day: every switch between sessions, and every "is anything waiting for me?" glance | the whole window; now 13–14 rows |
| Term | a shell inside CodeV | a few times a day, for a quick command | none when hidden |
| Projects | open a folder in VS Code or Cursor; `⌘↩` start Claude in it | when starting work in a project, or opening an editor window — far less often than switching sessions | one tab in the header, and `Tab` toggles to it |
| Palette (`⌘K`, `>`) | every action by name | when the key is not remembered | none until opened |
| Settings | configuration | rarely | one header control |

What Sessions now covers of Projects' job: `by project` groups sessions by folder; the palette's *New session in a project…* starts Claude in any project with a terminal choice; a session row resumes in its own folder. What only Projects does: opening a folder in the **IDE** (VS Code or Cursor), and listing folders that have no Claude session yet.

**Recommendation: keep the tab, shown by default, and make hiding it one setting.** Removing or folding it would take away the only way to open an IDE window from CodeV, and it costs one tab. For a user who lives in Sessions, the setting removes it from the header and from `Tab` / `⌃Tab` / `⌘[` / `⌘]`, while `⌘1` and the palette's *Go to Projects* still open it, and a default tab of Projects opens Sessions instead. Hiding it while Projects is on screen switches to Sessions. Rules and tests: `src/tab-order.ts`. If grimmer has not used Projects in a week, set it to Hidden.

**Proposals left for grimmer** (each changes muscle memory, so it is his call):

- Order the tabs Sessions · Term · Projects. This would make the visual order disagree with `⌘1/⌘2/⌘3` unless those change too; the keys were kept.
- Search and tabs on one line, which would give the list ~50px more.

A third proposal, Sessions as the default tab, is done (grimmerk/codev#236): with no stored choice the window opens on Sessions, and a stored choice is unchanged.

## 7. Tray menu, tray windows, notch pill and remote page

**Tray menu (right-click on the menu-bar icon).** This is a native macOS menu, so only its content changed. Shortcuts now sit in the menu's own key column on the right. Before, they were typed into the label as "Cmd+Ctrl+R: Open CodeV Quick Switcher". Their names are the same words Settings → Shortcuts uses. Items that open a settings window end in "…" (AI Assistant…, API Key…, Left-Click Behavior…, IDE Preference…). The mode item uses the header's words ("Switch to Menu Bar Mode" / "Switch to Normal Mode"). The last item is "Quit CodeV", after a separator. Labels stay in Title Case because that is the convention of native macOS menus. The menu is built from a plain template in `src/tray-menu.ts`, which has its own tests.

**Tray settings windows (AI Assistant, API Key, IDE Preference, Left-Click Behavior).** These forms used a third palette, Bootstrap's blue, green, red and grey. They now use the shared tokens. The main button is the turquoise fill with dark text (7.4:1; white on the old blue was 4.5:1). Reset and Clear are neutral buttons with coral text, because white on the old orange-red was 4.3:1. Cancel is a neutral button. Success and error messages use the live green and the danger coral. Fonts, sizes and corners come from the same scale as the rest of the app.

**AI Assistant window.** Its own greys are replaced by tokens. The window and header match the switcher's surfaces. Your message sits in a lighter bubble, and the assistant's in a quieter bubble with a thin outline, so the two voices are easy to tell apart. Send is the one filled button; while there is nothing to send, or a reply is running, it loses the fill. Every other text colour in the window measured at least 5.9:1 against its background. The window is painted in the page's colour before the page loads.

**Notch pill.** The waiting dot was already the system orange (`#ff9f0a`), which is now also `STATE.attention` and the colour of the waiting dot in the Sessions list. Two grey lines in the hover list were raised so they stay readable on a hovered row.

**Remote page.** Working and "needs attention" used the same orange; now working is blue and attention is the system orange, as in the app. The page takes its colours and scrollbar style from the same token module. The user's message bubble stays a little darker than the app's selected-row colour, so its timestamp keeps 4.5:1.

**Not seen on screen.** The four settings windows open only from the tray menu, and the test instance could not open them from the page. They were reviewed from code. The AI Assistant window is hidden in the test instance, so it was measured from computed styles rather than a screenshot. The native tray menu cannot be captured over the DevTools protocol.

## 8. How it was checked

- **Tests.** `src/ui-tokens.test.ts` computes every pair in `CONTRAST_PAIRS` from the tokens and fails under 4.5:1; it also checks the four failures the review measured, each chip variant and each button variant. `src/ui-token-usage.test.ts` reads the renderer files and fails on two mistakes a type check cannot see: a quoted interpolation (`'${LINE.strong}'` or `"${LINE.strong}"` as a string inside a template's `${…}` is the literal text, which silently removed five borders during this work) and a line token used as a text colour, also when the value is on the next line. The second rule earned its keep once more after it was written: moving the Term tab onto the tokens mapped its find-count grey to a border token, and the guard failed until it was fixed. Behaviour tests: `src/tab-order.test.ts`, `src/row-density.test.ts`, `isQuietPrompt` in `src/session-preview.test.ts`, `is:waiting` / `working` / `idle` in `src/session-search.test.ts`, the tray template in `src/tray-menu.test.ts`.
- **Mutation checks.** Setting the danger coral back to `#e05252` and the active-tab ink back to white turned three token tests red; a quoted token and a `.line` text colour put into `popup.tsx` turned both usage tests red; forcing an empty tray accelerator turned its test red. Each was restored.
- **Live, on a test instance over the DevTools protocol:** screenshots of Sessions, the conversation view, Settings and Projects at 800 and 640px; the contrast scan (`contrast-audit.js`) found no text under 4.5:1 on those surfaces (only react-select's visually hidden live region, which is not drawn); the focus probe — `⌘O`, `⌘I`, `⌘G`, `⌘→` each open with focus in the layer and return it to the search box on Esc; `Tab` toggles Projects and Sessions; with Projects hidden, `Tab` does nothing on Sessions, `⌃Tab` cycles Sessions and Term, `⌘1` opens Projects and `Tab` leaves it; 13 rows fully visible at 800×600 in compact mode, and the keyboard-selected row opens to 51px.
- **An independent review of the diff** (a separate agent reading only the code) found four real bugs, all fixed: a session starting to wait reordered the live scope while the selection stayed at the same position, so Enter / ⌘O / ⌘D would have acted on another session (the selection now follows the session, and the row that slides under a still pointer is ignored); a hidden `save list…` still took space inside the box and pushed `by match` over the typed text in a saved-list view; the `N waiting` chip vanished while its own filter was on, after the last waiting session was answered; a session whose terminal is gone counted as waiting. A hover flag was made an index so it cannot swallow a later selection change. Checked live afterwards: with row 3 open from the keyboard, hovering row 1 moved the selection there and left row 3 open; `↓` then opened row 2.
- **The waiting path, with a real waiting session.** A throwaway Claude Code session (Haiku, manual permission mode, in a scratch directory, in tmux) was asked to run `touch probe.txt` and stopped at its permission prompt; the real status hook wrote `needs-attention`. In the test instance: the row's dot was orange (`#ff9f0a`) and 8px; the search row showed `1 waiting`; a click put `is:waiting` in the box and listed exactly that one session, and a second click cleared it; the waiting row was open (its prompt line shown) while the rows around it stayed one line; with `● live` on it was first of 53; contrast scan clean. The notch pill, turned on in the test instance, read "1 needs you · uxo-waiting-probe" with the orange dot. Approving the prompt cleared it (`idle`, chip gone, dot green 6px).
- **Found: denying the prompt does not clear the waiting state.** After choosing *No*, the session was back at its input prompt but its status file still said `needs-attention`, so the dot stayed orange and the chip said `1 waiting` until the next prompt was sent (then `idle`). The status hook is registered on `PermissionRequest`, `UserPromptSubmit`, `Stop`, `SubagentStart`, `SessionEnd` and `PostToolBatch`; a denied tool runs no batch and an interrupted turn fires no `Stop`. This is the status hook's coverage, not the UI. Fixed in grimmerk/codev#233: the hook now registers `Interrupt`, which a deny or Esc fires, and maps it to `idle` (`src/session-status-hooks.ts`). Also noticed: the pill says "needs you" where the list says "waiting" (one name per idea; left for a pill change).
- Known and accepted: a first prompt starting with a short path (`/tmp is full`) reads as a slash command and is not shown at rest.
- `tsc --noEmit`: 0 errors before and after. `yarn test`: green; three tests that touch timing (`history-scanner`, `session-reply`'s AppleScript run, `session-identity`'s chunking) each failed once under the load of a running dev instance and passed alone.

## 9. What was left, and why

- **One-off hues** stay literal where they have one use and no family: the PR chip's blues (`#7ec8e3`, `#4a8a9e`, `#b0e0f0`), the project-header and `BG` chip blue-greys (`#9aa8b8`, `#c8d2dc`, `#9ab`, `#567`), the pin-group header and `only` chip golds (`#b0913a`, `#6b5a1e`, `#c9a227`), the Desktop badge (`#e8a283`), the conversation view's tool and diff greys (`#9a9a9a`, `#bbb`), and two border tints (`#a07020`, `#3a6d7a`). Turning each into a token would add names nobody reuses.
- **The search row at 640px.** The box is 237px there, so its placeholder is still cut after "text: full text"; the chips beside it (`by project`, `live`, swap, lists) take the rest. Folding them into one `⋯` chip would be the next step.
- **Spacing.** `SPACE` exists for new code; existing paddings were not moved onto it, since most are already on the 2px grid and a mass change would shift every row a pixel for no visible gain.
- **Code in the AI Assistant window** still scrolls sideways when a line is long. Its highlighter lays lines out with line numbers, so wrapping needs a look on screen, and that window was not seen on screen (§ 7).
- **The component split** (grimmerk/codev#208) is untouched; this work changed styles, small markup and three small modules, not component boundaries.
- **Not seen on screen:** the tray-only settings windows, the native tray menu, the notch pill, the remote page as § 7 says. Projects was seen with `~/git` as its Working Dir, but not with an IDE's recent list.
