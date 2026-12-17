# CodeV UI/UX review, December 2026

A review of the whole app after the nightly round of 2026-12-10, which added many features at once, each built by a different contributor: the conversation view (`⌘O`), pin groups (`⌘G`), full-text search (`text:`), the `expired` chip, live counts on the Projects tab, the Remote settings tab and the AI Assistant settings. This document lists what was found, what the same pull request already fixed, and the larger changes that need a decision first.

## Contents

1. [Summary](#1-summary)
2. [Words used here](#2-words-used-here)
3. [How the review was done](#3-how-the-review-was-done)
4. [Findings, ranked by value and effort](#4-findings-ranked-by-value-and-effort)
5. [Fixed in this pull request](#5-fixed-in-this-pull-request)
6. [Proposals that need a decision](#6-proposals-that-need-a-decision)
7. [Not reviewed, and why](#7-not-reviewed-and-why)

There are no diagrams; the surfaces are described in words, because the screenshots contain private session text and are not in the repository.

## 1. Summary

| | Count | Where |
|---|---|---|
| Findings | 24 | § 4 |
| Fixed in this pull request (small, easy to revert) | 11 | § 5 |
| Proposals that need a decision (layout, visual direction, navigation) | 13 | § 6 |
| Proposals done since, in a follow-up pull request (P1, P4, P5, P6, P8, P9) | 6 | § 6, each marked **Done** |

The app works and the new features are solid; the problems are mostly **consistency** (three ways to write a shortcut, 86 colour values, 11 font sizes, three chip shapes) and **discoverability** (the keys added this round were listed only in a row's tooltip, and `text:` only in the search cheat sheet). The fixes in § 5 remove the inconsistencies that cost nothing to remove. The proposals in § 6 are the ones where a choice of taste is involved; each says what it costs and what could go wrong.

## 2. Words used here

| Term | Meaning |
|---|---|
| Switcher | The main CodeV window: the Projects, Sessions and Term tabs. |
| Chip | A small outlined label in a row or in the search row (`● 50 live`, `PR #12`, `GHOSTTY`, `match #1`). Some are buttons, some only show a fact. |
| Search row | The line with the Sessions search box and the chips beside it. |
| Cheat sheet | The panel the `?` chip in the search row opens: the search syntax, and since this pull request the keys for the selected row. |
| Conversation view | The full-window view `⌘O` opens on a session: its messages and a reply box (`src/session-conversation-ui.tsx`). |
| Detail view | `⌘I` (an overlay) and `⌘→` (a panel under the row) show a session's title, id, paths and resume command (`src/session-identity-ui.tsx`). |
| Test instance | A second CodeV started with `CODEV_INSTANCE=<name>`, which copies the real stores once and never writes them (README, "Running a second CodeV beside the installed app"). |
| Contrast ratio | The WCAG 2 measure of how readable text is on its background. Small text needs at least 4.5:1 (level AA). |

## 3. How the review was done

- A test instance (`CODEV_INSTANCE=ux`) was run from a worktree of `nightly-20261210`, with the full-text index binary in place, and driven over the Chrome DevTools Protocol (CDP): clicks, key presses and screenshots, about 25 of them.
- Surfaces covered: Projects (empty), Sessions browsing, plain search, `text:` search (with the index and without it), the cheat sheet, pinned zone and a pin group, the `⌘G` picker, saved lists, the right-click menu, the conversation view, both detail views, the Term tab, and every Settings tab.
- Focus was checked after opening and closing each layer (`⌘O`, `⌘I`, `⌘G`, `⌘→`): every one returns focus to the search box on Esc.
- Computed styles were collected from the live page: the font sizes in use, every chip's radius, padding and size, and the text colours, whose contrast ratios were computed against the app's backgrounds.

## 4. Findings, ranked by value and effort

Value: how much it helps a user. Effort: S (under an hour), M (a few hours), L (a day or more). The ID links to the section that handles it.

| ID | Finding | Value | Effort | Handled |
|---|---|---|---|---|
| F1 | The same shortcut is written three ways: `⌘⌃⌥R` in the header, `⌘+⌃+⌥+R` in Settings, `⌃⌥⌘R` in the README. The header's own docblock claimed the macOS order the code did not produce. | High | S | [§ 5](#5-fixed-in-this-pull-request) |
| F2 | This round's keys (`⌘G`, `⌘D`, `⇧⌘D`) are missing from Settings → Shortcuts; the cheat sheet lists no keys at all; `⌘G` appears only in a tooltip on the pinned header and in the right-click menu. | High | S | § 5 |
| F3 | A `text:` search in a build without the full-text index shows "⚠️ No matching sessions found" under a yellow note saying the index is missing: the empty state blames the transcripts, the note blames the build. | High | S | § 5 |
| F4 | Before the first read of sessions returns, the list says "No Claude Code sessions found". | Medium | S | § 5 |
| F5 | An ordinary miss wears a warning sign (⚠️), which reads as an error. | Medium | S | § 5 |
| F6 | The count says "1 sessions". | Low | S | § 5 |
| F7 | The Projects search hint's tooltip shows a literal `⌥⌘+Enter`: a JSX attribute string does not read `\u` escapes. | Medium | S | § 5 |
| F8 | The Projects empty state, "No projects available", gives no next step. | Medium | S | § 5 |
| F9 | Settings tab buttons set `outline: none`, so a keyboard user cannot see which tab has focus. | Medium | S | § 5 |
| F10 | Settings → Shortcuts draws keys in a monospace font, where `⌘+O` reads as `⌘+0`. | Low | S | § 5 |
| F11 | Esc closes the conversation view from inside the reply box and throws away a half-written reply. | High | S | § 5 |
| F12 | Small hint text is below the contrast floor: `#666` on `#1e1e1e` is 2.9:1 and `#555` is 2.2:1, at 10–11px, in the conversation footer, the detail-view hint, the Settings version link and several labels. | Medium | S | [P1](#p1-a-contrast-floor-for-hint-text) |
| F13 | 11 font sizes are in use (9, 10, 10.5, 11, 12, 13, 14, 15, 16, 18, 20px); the Sessions list carries 71 badges at 9px uppercase (50 of them the same terminal name). | Medium | M | [P2](#p2-a-four-step-type-scale) |
| F14 | 86 distinct hex values in the three Sessions files (`switcher-ui.tsx`, `session-conversation-ui.tsx`, `session-identity-ui.tsx`); four greens and four reds across the app, two focus blues (`#007fd4` on the group picker, the brand `#00BCD4` elsewhere). The AI Assistant settings form uses a third palette (Bootstrap's `#28a745` / `#dc3545` / `#0078d7`). | Medium | M | [P3](#p3-colour-tokens) |
| F15 | The terminal badge (`GHOSTTY`) is on every row and is the same on every row when one terminal is used: it carries no information there, in the noisiest style (9px, uppercase). | Medium | S | [P4](#p4-quieter-attribute-badges) |
| F16 | Each pin-group header always shows three action chips (`rename`, `ungroup`, `unpin N`), and the pinned header puts the destructive `unpin all` beside the `only` scope toggle in the same style. | Medium | M | [P5](#p5-group-actions-on-demand) |
| F17 | The search row holds up to seven controls; the search box's width jumps as `by match` and `save list…` appear on the first typed letter (465px to 329px wide in an 800px window, measured). | Medium | M | [P6](#p6-a-steady-search-row) |
| F18 | A search hit can take seven lines per row (`match #N`, `match path`, `match recap`, `match assistant`, the last reply): three rows fill the window. | High | M | [P7](#p7-one-match-line-per-row) |
| F19 | The cheat sheet is a wall of monospace text that wraps mid-sentence. | Medium | S–M | [P8](#p8-the-cheat-sheet-as-a-table) |
| F20 | `text:`, the most powerful search, is invisible until `?` is opened; the placeholder says only "Search sessions...". | High | S | [P9](#p9-a-placeholder-that-teaches) |
| F21 | The same idea has two names: a plain search labels assistant text `match assistant`, a `text:` search labels it `claude said`. | Low | S | [P10](#p10-one-name-per-idea) |
| F22 | While searching, the pinned header still says `Pinned (5)` with no pinned row under it (the count is of all pins). | Low | S | [P10](#p10-one-name-per-idea) |
| F23 | The heaviest element in the header is the `Settings` button (bold, 16px, a filled turquoise when open), heavier than the tabs, which are the main navigation; the `⤢` glyph beside the shortcut has no visible label. | Medium | S | [P11](#p11-a-quieter-header) |
| F24 | In Settings, `Edit`, `Reset` and `Quit` are clickable text with no keyboard access, and `Quit` (red, underlined) sits at the same weight as `Check for Update`. In the right-click menu, `Copy reference` is the only action with a key (`⇧⌘C`) that does not show it. | Medium | S | [P12](#p12-settings-controls-and-menu-hints) |

A further, larger idea that is not tied to one finding is [P13](#p13-a-command-palette-for-row-actions), a command palette.

## 5. Fixed in this pull request

Each fix is local, has no new dependency, and is reverted by reverting its commit.

| Finding | Fix | Files |
|---|---|---|
| F1 | One formatter, `formatAccelerator`, writes every accelerator the macOS way (⌃⌥⇧⌘, no `+`). The header and Settings → Shortcuts both use it; the static key tables follow the same spelling. | `src/key-labels.ts` (+ test), `src/switcher-ui.tsx`, `src/popup.tsx` |
| F2 | Settings → Shortcuts gains `↩`, `⌘D`, `⌘G`, `⇧⌘D`, a "Conversation" section (`⌘F`, `↩`, `⇧↩`, Esc) and `⌥⌘↩` (pick the account). The cheat sheet gains a line of selected-row keys and points to Settings → Shortcuts for the rest. | `src/popup.tsx`, `src/switcher-ui.tsx` |
| F3, F4, F5 | The empty Sessions list says what happened and what to do: "Reading sessions…" before the first read; "Full-text search is not in this build — remove text: / link: to search titles, prompts and replies"; "Searching every transcript…" while a `text:` search runs; "No session matches — try fewer words, or the ? chip beside the search box for the search syntax" for a miss, with no warning sign. | `src/sessions-empty-state.ts` (+ test), `src/switcher-ui.tsx` |
| F6 | "1 session". | `src/switcher-ui.tsx` |
| F7 | The tooltip and the hint use plain characters: `⌘↩ new Claude · ⌥⌘↩ pick account`. | `src/switcher-ui.tsx` |
| F8 | "No projects yet — choose a Working Dir or an IDE in Settings → General"; a miss says "No project matches — try fewer letters". | `src/switcher-ui.tsx` |
| F9 | The Settings tab buttons no longer remove the focus ring; a mouse click still shows none (`:focus-visible`). | `src/popup.tsx` |
| F10 | Key labels in Settings → Shortcuts use the UI font; key text is brighter than its description (`#bbb` / `#888`), so the column a user scans stands out. Section titles moved from `#666`/`#555` to `#888`/`#777`. | `src/popup.tsx` |
| F11 | An unsent reply is kept per session in memory (50 at most), restored when the same session's conversation opens again, and cleared once it is sent. | `src/reply-drafts.ts` (+ test), `src/session-conversation-ui.tsx` |

## 6. Proposals that need a decision

Ordered by value for effort. Each has a problem, a proposal, an effort and a risk.

### P1. A contrast floor for hint text

- **Problem (F12).** Hints at 10–11px in `#666` (2.9:1 on `#1e1e1e`) and `#555` (2.2:1) are below the 4.5:1 floor for small text. Measured ratios on the switcher background: `#777` 3.7, `#888` 4.7, `#999` 5.9, `#A0A0A0` 6.4.
- **Proposal.** Hint text uses `#888` at the least; `#666` stays for decoration only (borders, rules). The conversation footer, the detail-view hint, the Settings version link and the remaining `(in …)` labels change.
- **Effort.** S: about ten style values.
- **Risk.** Taste: hints become a step brighter and compete a little more with content. Not done in this pull request for that reason.
- **Done** in the follow-up (grimmerk/codev#227), one step stricter than proposed. `#888` clears 4.5:1 on the switcher list (4.9) and the conversation view (4.7) but not on the header, Settings and detail panels (`#252525`, 4.3), so the shared value is `HINT_TEXT_COLOR` = `#8c8c8c`, the darkest grey that clears 4.5:1 on all four panel backgrounds (`src/ui-tokens.ts`, with a test that checks it against each). About 50 text colours moved to it: `#555`/`#666`/`#777` hints and `#888` text on the `#252525` panels. Inside the search field and on the conversation view's inactive tab (`#2d2d2d`, `#2a2a2a`) it would be 4.1–4.3, so those use `RAISED_HINT_TEXT_COLOR` = `#999`; the search placeholder too. Measured afterwards over CDP on Sessions, the detail panel, the conversation view and four Settings tabs (all but Remote): no hint text under 4.5:1. Still under it and left alone: the active tab label (white on the brand turquoise, 2.3:1 — a colour-token question, P3), `Quit` (`#cc6666`, 4.1, P12) and `Remove` on Settings → Accounts (`#e05252` on `#333`, 3.3).

### P2. A four-step type scale

- **Problem (F13).** 11 sizes, chosen per feature. 9px is too small for regular reading on a non-Retina screen, and 10.5px exists once.
- **Proposal.** Four sizes as named constants: 10px (badges, meta), 11px (secondary lines, hints), 12px (row body, controls), 14px (row title, search box); 13px and 16px for the few headings. Introduce them as constants in a small `ui-tokens.ts` and move call sites over during the planned `switcher-ui.tsx` refactor, not before, so this does not collide with it.
- **Effort.** M.
- **Risk.** Low to medium: every row's height moves a pixel or two; screenshots for comparison are needed before merging.

### P3. Colour tokens

- **Problem (F14).** 86 hex values in the three Sessions files alone, with near-duplicates for the same meaning: success `#7ec87e`/`#66BB6A`/`#4CAF50`/`#6A9955`, danger `#e07a5f`/`#e57373`/`#e05252`/`#CC6666`; focus `#007fd4` and `#00BCD4`. The AI Assistant settings form has its own Bootstrap palette.
- **Proposal.** A token set of about ten: `text.primary/secondary/hint`, `accent` (turquoise, for "active/selected" only), `live` (green), `pin` (gold), `list` (blue), `warn` (amber), `danger` (coral), `surface.1/2/3`. Keep the current dominant value of each family, so most of the screen does not change.
- **Effort.** M, done with P2.
- **Risk.** Low if the dominant values are kept; the AI Assistant settings form would change most.

### P4. Quieter attribute badges

- **Problem (F15).** The terminal and account badges are 9px uppercase, and the terminal badge repeats on every row.
- **Proposal.** Show the terminal badge only when the visible rows use more than one terminal (or only for the rows that differ from the most common one); write badges in sentence case at 10px like the other chips.
- **Effort.** S–M.
- **Risk.** Low. A user who reads "which terminal" at a glance would look at the tooltip instead.
- **Done** in part (grimmerk/codev#227): the terminal badge shows only when the rows on screen name more than one terminal, and on a row whose badge the search matched (`src/terminal-badge.ts`, tested). The badge never carried liveness — the status dot does — so hiding it loses no state. With one terminal in use, the `GHOSTTY` badges (50 in this review's count) are gone and long titles get the width back. Not done: sentence case and 10px for the badges, which belongs with the type scale (P2).

### P5. Group actions on demand

- **Problem (F16).** Three action chips on every group header compete with the session rows; `unpin all` sits beside `only`, a harmless toggle, in the same style (it is guarded by a second click and an Undo, so this is about calm, not safety).
- **Proposal.** Show a group's actions on hover or when its first row is selected, or move them into a `⋯` chip and the header's right-click menu. Keep `only` visible.
- **Effort.** M.
- **Risk.** Medium: the actions become less discoverable; the tooltip and the Settings → Shortcuts table must carry them.
- **Done** for the group headers (grimmerk/codev#227): `rename`, `ungroup` and `unpin N` appear when the pointer is over the header or one of them has keyboard focus, and stay up while armed (`ungroup?`). They are faded with opacity, so they keep their place and their tab stop; the header's tooltip names them. The pinned zone's own header (`unpin all` beside `only`) is unchanged.

### P6. A steady search row

- **Problem (F17).** The search box loses 29% of its width on the first typed letter, because two chips appear; the eye loses the caret.
- **Proposal.** Reserve the chips' width (render them hidden), or move `by match` and `save list…` to the status line under the box, which already appears while searching.
- **Effort.** M.
- **Risk.** Medium: it touches the busiest line of the app; check the narrow menu-bar width.
- **Done** with the first option (grimmerk/codev#227): `by match` and `save list…` sit together after `?` and keep their width while hidden (`visibility: hidden`, which also drops them from the tab order). Measured at 800px wide with every chip present: the box was 394px empty and 258px after the first letter; it is now 258px in both. The trade-off is that the empty box is narrower: by the same 136px at any window width, so at the 640px minimum it is about 100px, which is what it already shrank to on the first letter. Moving the two chips to the status line under the box would avoid that, but is a layout change and stays open.

### P7. One match line per row

- **Problem (F18).** A row can show four `match …` lines plus the last reply, so three hits fill an 800px window.
- **Proposal.** Show one match line only, with a `+3` chip; show all of them on the selected row.
- **Effort.** M.
- **Risk.** Medium: pull request #152 chose to show them all so a user can see why a row matched. The selected-row expansion keeps that answer one key away.
- **Not done** in the follow-up (grimmerk/codev#227). Moving the pointer selects rows, so a row that grows by three lines when selected pushes the rows below it under a still pointer; the row under the pointer then changes, and the list can reflow on every move. It needs a design that does not tie height to the hovered row (for example, expansion on `→` only), not a small change.

### P8. The cheat sheet as a table

- **Problem (F19).** Seven lines of monospace that wrap mid-sentence.
- **Proposal.** A two-column table, "type / finds", in groups: Fields, Filters, Pull requests and issues, Full text, Keys. Values in monospace, explanations in the UI font.
- **Effort.** S–M, local to the cheat-sheet block.
- **Risk.** Low.
- **Done** (grimmerk/codev#227): a grid, what to type in monospace on the left and what it finds in the UI font on the right, in groups separated by a rule — fields, filters, pull requests and issues, words and full text, commands — with the selected-row keys underneath. Some explanations were shortened to fit one or two lines. It is taller than the old block (336px against 227px at 800px wide), the price of not wrapping mid-sentence.

### P9. A placeholder that teaches

- **Problem (F20).** `text:` is the most powerful search and nothing on screen mentions it.
- **Proposal.** Placeholder "Search sessions — text: searches every message, ? for more".
- **Effort.** S.
- **Risk.** Taste: a longer placeholder; it disappears on the first key.
- **Done** in a shorter form (grimmerk/codev#227): "Search · text: full text · > commands", which also names the `>` command prefix and fits the box at 800px with every chip present (224px of text in 232px; the proposed wording is 275px). `?` beside the box covers the rest. The placeholder grey moved from Chromium's default (3.5:1 on the field) to `#999` (4.8:1), since it now carries instructions.

### P10. One name per idea

- **Problem (F21, F22).** `match assistant` and `claude said` mean the same; `Pinned (5)` counts pins that are not shown.
- **Proposal.** Use `claude said` / `you said` in both searches (friendlier and already in use); while searching, write the header as `Pinned · 1 of 5 match` or hide the count.
- **Effort.** S.
- **Risk.** Low; users who learned the old label read the new one at once.

### P11. A quieter header

- **Problem (F23).** `Settings` is heavier than the tabs; `⤢` has no visible label.
- **Proposal.** A gear button the height of the tabs, in the tab style; a tooltip on `⤢` already exists, so add a visible label only in the wide layout.
- **Effort.** S.
- **Risk.** Taste.

### P12. Settings controls and menu hints

- **Problem (F24).** `Edit`, `Reset`, `Quit` are spans without keyboard access; `Quit` is red at the top of the panel; `Copy reference` hides its key.
- **Proposal.** Real buttons (`<button>` or `role="button"` + `tabIndex`); move `Quit` to the bottom right in a neutral style; in the menu, show the key to the right of the preview.
- **Effort.** S.
- **Risk.** Low.

### P13. A command palette for row actions

- **Problem.** The selected row now has nine actions with keys (`↩ ⌘O ⌘I ⌘→ ⌘D ⌘G ⇧⌘D ⇧⌘C`, right-click). A list of keys, however complete, is learned slowly.
- **Proposal.** `⌘K` opens a small list of the actions for the selected row, filtered as you type, each with its key on the right — the pattern editors use. It replaces nothing; it is a second way in, and the place a new action becomes discoverable on the day it ships.
- **Effort.** L.
- **Risk.** Medium: a new surface to keep in step with the handlers. Worth it only if more row actions are coming.
- **Built** after this review, wider than proposed (every CodeV action, not only the row's): `docs/command-palette-design.md`. The commands call the same functions as the keys, so the "keep in step" risk is one registry, `src/commands.ts`.

## 7. Not reviewed, and why

- **The AI Assistant window and its settings window** were not seen on screen. A hidden Electron window paints nothing, so a CDP screenshot of it never returns, and the settings window opens only from the tray menu. They were reviewed from code: their colours are a separate palette (F14, P3).
- **Features merged after the review.** The notch pill, the conversation view's Memory changes tab and the transcript archive settings reached `nightly-20261210` while this review was being written; they were merged into this branch but not reviewed on screen.
- **Projects with data.** The test instance had no Working Dir and its IDE list was empty, so the Projects tab was seen only in its empty state; the new live counts were not seen.
- **One keyboard observation not explained.** After a page reload, with the real mouse pointer resting over the list, `↓` did not move the selection and `⌘O` did nothing; moving the (synthetic) pointer away made both work. It may be an artifact of driving the page over CDP; it is recorded here so that a later session can check it by hand.
