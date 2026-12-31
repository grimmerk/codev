# Command palette

The Projects and Sessions search box doubles as a command input, in the style of the
command palette in VS Code or Raycast: type `>` as the first character, and the box
lists CodeV's actions instead of searching. `⌘K` in the window, and the global `⌃⌘K`
from any app, open the same list with one key.

This answers proposal P13 of the December 2026 UI/UX review
(`docs/ui-ux-review-2026-12.md`): the selected row had nine keyed actions, learned only
from tooltips and the Settings table. It also takes up item 6 of issue #66 ("Quick launch
via search bar"), which was replaced by the Term tab in pull request #84 with the note
that "a search bar command mode (`>` prefix) may be added later".

## Contents

- [Words used here](#words-used-here)
- [How to open and leave it](#how-to-open-and-leave-it)
- [The commands](#the-commands)
- [Keys inside the palette](#keys-inside-the-palette)
- [Commands with arguments and confirmations](#commands-with-arguments-and-confirmations) — diagram 1
- [Run in Term tab](#run-in-term-tab) — diagram 2
- [Ranking](#ranking)
- [Edge cases](#edge-cases)
- [Adding a command](#adding-a-command)
- [What was verified, and how](#what-was-verified-and-how)
- [Files](#files)

Two diagrams: diagram 1 shows the steps of one command with arguments; diagram 2 shows the
checks between "Run in Term tab" and the shell. They are independent of each other.

## Words used here

| Term | Meaning |
|---|---|
| Palette | The search box in command mode, with the list of commands under it. |
| Command | One CodeV action the palette offers, defined once in `src/commands.ts`. |
| `when` | A command's rule for whether it can run now; when it cannot, the reason is shown in the row. |
| Argument step | A second (or third) step of the same box, for a command that needs a value, such as a project. |
| MRU | "Most recently used": the commands run last, kept in `localStorage` (`codev-command-mru`, eight at most). |
| Term tab | CodeV's embedded terminal (xterm.js and node-pty). |

## How to open and leave it

| Way in | Where it works | Notes |
|---|---|---|
| `>` as the first character of the search box | Projects and Sessions | The `>` stays in the box, as in VS Code. Typed in front of existing text (`>foo`), the rest becomes the command query. |
| `⌘K` | Projects and Sessions, when the focus is in the search box | Not on the Term tab, where `⌘K` clears the terminal. Not while the reply box, a dialog, Settings or the conversation view has the focus: those keep their own keys. `⌘K` in the palette closes it. |
| `⌃⌘K` (global, configurable) | Any app | Shows the switcher with the palette open. From the Term tab, it moves to the Default Tab first (Projects or Sessions). Pressed again while the palette is open and CodeV is in front, it hides the window, as `⌃⌘R` does. A test instance uses `⌃⌥⌘K`. |

**Leaving.** `Esc` goes back one step, and from the first step back to the search box.
Deleting the `>` also leaves; if text remains after it, that text becomes the search.
Running a command leaves too. In every case the search box gets back the text it held
before: the palette never writes the search text on the way in, so there is nothing to
restore. The palette also closes when the window loses focus or is hidden, so the next
`⌃⌘R` shows the search box.

**A literal `>`.** To search for text that starts with `>`, type `\>`: the box turns it
into `>` and stays a search. Command mode starts only when the box goes from "not starting
with `>`" to "starting with `>`", so editing that search afterwards does not reopen the
palette.

## The commands

| Command | Key elsewhere | Needs |
|---|---|---|
| Open the selected session | `↩` | a selected row; not an expired one |
| Resume in *terminal* instead of Claude Desktop (the title names the Launch Terminal) | `⌘↩` / `⌘`-click | a selected Claude Desktop row that Desktop is not running, and not expired (#167) |
| Show the conversation | `⌘O` | a selected row |
| Show its terminal here (only there with Settings → Sessions → *Rex terminals in the Term tab* on) | `⇧⌘O` | a selected row that runs in Rex |
| Show session details | `⌘I` | a selected row |
| Copy session reference | `⇧⌘C` | a selected row |
| Pin session / Unpin session | `⌘D` | a selected row |
| Pin to group… / Move to group… (as the row menu names it) | `⌘G` | a selected row |
| New session in a project… | `⌘↩` (in Projects) | — (asks for a project, then optionally a terminal) |
| Unpin all | — | at least one pin; asks to confirm |
| Save the list… | — | Sessions tab, with live, only or a search on |
| Show only running sessions / Show every session | — | — |
| Show only pinned sessions / Show unpinned sessions too | — | a pin (to turn it on) |
| Full-text search | — | — (adds `text:` to the search) |
| Show the search syntax | — | — (opens the `?` cheat sheet) |
| Reload sessions | — | — |
| Go to Sessions / Projects / Term | `⌘2` / `⌘1` / `⌘3` | not the tab you are on |
| Open Settings, and Open Settings: Sessions / Accounts / Shortcuts / Remote | — | — |
| Remote access: turn on / turn off | — | its state readable (the title shows it) |
| Archive transcripts now | — | the transcript archive turned on |
| Run in Term tab: *text* | — | see [Run in Term tab](#run-in-term-tab) |

Every session command acts on the row selected in the Sessions list, through the same
function as its key: `⌘O`, `⌘I` and `⇧⌘C` through `runAction` in
`src/session-identity-ui.tsx`, `↩` through `openSessionRow` in `src/switcher-ui.tsx`. A
command that cannot run stays in the list, greyed, with its reason in place of its
description ("Select a session first (↑↓ or hover in the Sessions tab)", "Nothing is
pinned", "The archive is off — turn it on in Settings → Sessions"); `↩` on it shows the
reason again and does nothing. A line under the box names the selected session, or says
that there is none.

## Keys inside the palette

| Key | First step (commands) | Argument step | Confirmation |
|---|---|---|---|
| `↑` `↓` | move | move | — |
| `Tab` | complete the command's name; for a command with arguments, go to its first argument | choose and go to the next argument (or complete the name in the last) | — |
| `↩` | run (or go to the arguments, or ask to confirm) | choose; run, unless the next argument is required | run |
| `Esc` | back to the search box | back to the commands | back to the commands |
| `⌫` on an empty query | deletes the `>`: back to the search box | back one argument | — |

`Tab` never switches between Projects and Sessions while the palette is open.

## Commands with arguments and confirmations

```
 Diagram 1 — "New session in a project", one command in three steps

 ① >new            ② New session in › cod        ③ New session in codev with › gh
    ↩ or Tab  ───►     ↩ launches in the  ───►       ↩ launches in Ghostty
                       default terminal              ("Default (iTerm2)" is the first row)
                       Tab goes to ③
```

① The command step: `new` matches "New session in a project…". ② The project step lists
the Projects tab's projects (the same list as the Projects tab), filtered as you type; `↩`
launches Claude Code there in the terminal set in Settings → General → Launch Terminal,
through the same path as `⌘↩` on the Projects tab. ③ `Tab` instead goes to the terminal
step: iTerm2, Terminal.app, Ghostty, cmux, VS Code ("Cursor" when that is the IDE in
Settings, since it is what opens) or CodeV's own Term tab. The choice
applies to this one launch; the setting is not changed. Main accepts only a terminal on
the list in `src/launch-terminals.ts` and falls back to the setting for anything else.

This is how issue #66's planned `!ghost ~/git/project` launch is covered, without a second
`!` syntax.

"Unpin all" asks once more in the box ("Unpin all 5 pinned sessions? ↩ unpins (undo for a
few seconds) · Esc keeps them"); it then runs the same function as the pinned header's
`unpin all` chip, with the same Undo.

## Run in Term tab

When the query is not empty, the last row is **"$ Run in Term tab: *text*"**, in amber
and monospace, apart from the commands. It runs the text as a shell command in CodeV's
Term tab: the palette switches to the tab and types the line, then Return.

It is **never** what `↩` runs for ordinary words, so a misspelt command name does not
become a shell command. With commands matching, `↩` runs the first command; with none,
nothing is selected and `↩` only says how to choose the row (`↓`). Starting the query with
`$` (`>$ git status`) is the explicit form: then it is the only row, and `↩` runs it.

```
 Diagram 2 — from ↩ to the shell (main process, src/term-run.ts)

 ↩ on the row ─► one line?  ─no─► refused: "must be one line"
                   │yes
                   ▼
                 pty spawned and shell settled? ─no─► wait 150 ms and ask again (up to ~6 s)
                   │yes
                   ▼
                 foreground process a shell?  ─no─► refused: "the Term tab is running claude"
                   │yes
                   ▼
                 write ⌃U + line + Return
```

① The text must be one line with no control characters. ② The Term tab spawns its shell
on first show; bytes written while a login shell is still starting are lost (seen in
testing: the first run after a fresh start typed nothing). So main waits until the shell
has printed something and then been quiet for 400 ms. ③ The foreground process of the pty
(node-pty's `process`) must be a shell (`zsh`, `bash`, `fish`, …). With Claude Code, `vim`
or a running build in front, the same bytes would be that program's input and Return
would send it — a stray prompt to a Claude session — so the palette refuses and says what
is running. ④ `⌃U` first clears whatever was half-typed at the prompt, so the command is
not appended to it (zsh keeps the cleared text for `⌃Y`).

## Ranking

- A command matches on its title or on one of its keywords (for example `tailscale` finds
  "Remote access"). Every word of the query must match.
- Bands, best first: the title starts with the word; a word in the title starts with it;
  the title contains it; its letters are the initials of words; its letters appear in order.
  A keyword match counts a band lower than the same match in the title.
- With an empty query, the recently used commands come first, then the order of the
  registry (the selected-session commands first).
- With a query, a recently used command is lifted a little: it beats a command with an
  equally good match, never a better one.
- A command with `ownWords` (one that came later, such as "Since you were away") stands
  behind every older command that matches, until one of those words is typed, three letters
  or more: `now` and `↩` still archive transcripts, `away` or `sin` open the new list.
- Disabled commands are ranked like the others, so a search for "conv" with no selection
  still shows "Show the conversation" first, with the reason it cannot run.

## Edge cases

| Case | Behaviour |
|---|---|
| A session command with no selected row | Shown greyed with "Select a session first …"; `↩` repeats the reason. From the Projects tab: "Only in the Sessions tab". |
| Leaving and entering | The search text is kept (never written on the way in). Deleting the `>` of a non-empty query turns that query into the search. |
| IME composition (Chinese, Japanese input) | Keys pressed while the input method is composing (`isComposing`, or key code 229) are ignored, so `↩` that confirms a candidate does not run a command. In the Sessions box, a `>` arriving inside a composition does not open the palette The Projects box (a react-select) does not pass on the composition state, so there a `>` committed as the first character opens the palette like a typed one. |
| The search box's own keys | Unchanged in search mode: the palette is a separate input, shown only in command mode. `⌘O`, `⌘G`, `⌘→`, `⌘D` and the others work as before. |
| `⌘1` / `⌘2` with the palette open | The palette stays open over the new tab, and its context follows. `⌘3` (Term) closes it. |
| Projects search box | The palette's opening blurs it; that blur must not clear the Projects search text, so changes are ignored while the palette opens. |

## Adding a command

Add one entry to `COMMANDS` in `src/commands.ts`: `id`, `title`, `description`,
`keywords`, `ownWords` (the words that are its name, so that it takes no short input from
an older command), `shortcut` (the action's key elsewhere, if any), `when` (return a reason, or
null), optional `args` or `confirm`, and `run({ state, actions }, args)`. If the command
needs something the palette cannot do yet, add it to `CommandActions` (and the fact it
needs to `CommandState`), and implement it once in `src/switcher-ui.tsx` where
`commandActions` is built. The palette UI needs no change.

## What was verified, and how

- **Unit tests** (`src/commands.test.ts`, `src/term-run.test.ts`,
  `src/shortcut-defaults.test.ts`): entering command mode and the `\>` escape, the query
  language left alone, fuzzy bands, ranking for common queries, MRU order and lift, every
  `when` rule, the argument choices, the default selection that never picks the Term row
  for ordinary words, the Term tab's checks, and the global shortcut defaults (no
  accelerator shared between the app and a test instance). Seven guards were
  mutation-checked: each mutation turned a test red.
- **Live, in a test instance over the Chrome DevTools Protocol**: `>` in both tabs, `>` in
  front of existing text, `\>`, `⌘K` open and close, `⌘K` ignored on the Term tab and in
  the reply box, `Tab` completion without a tab switch, `Esc` restoring the search text in
  both tabs, a disabled command and its reason, the "Unpin all" confirmation (cancelled),
  the argument step and its empty state, "Show the conversation", "Show session details",
  "Full-text search", "Show the search syntax", "Open Settings: Remote", MRU order after a
  run, composition keys ignored, "Run in Term tab" on a fresh start and refused while
  `sleep` ran, and the global shortcut's message (sent from the main process) opening the
  palette from the Term tab and, with the palette open, hiding the window.
- **Not verified live**: a real `⌃⌘K` key press (the message it sends was), the project
  and terminal steps with real projects (the test instance had none), remote access on or
  off, and "Archive transcripts now" with the archive on.

## Files

| File | Role |
|---|---|
| `src/commands.ts` | The registry and its pure parts: command mode, fuzzy ranking, `when`, MRU. |
| `src/command-palette-ui.tsx` | The palette: input, list, steps and keys. |
| `src/switcher-ui.tsx` | Opens and closes it; builds `CommandState` and `CommandActions`; `⌘K`; the global shortcut's message. |
| `src/session-identity-ui.tsx` | `runAction`: one path for `⌘O`, `⌘I`, `⇧⌘C` and their commands. |
| `src/term-run.ts` | The Term tab's checks for "Run in Term tab". |
| `src/launch-terminals.ts` | The terminals a launch may name. |
| `src/shortcut-defaults.ts` | Every global shortcut and its default, including `⌃⌘K`. |
| `src/main.ts`, `src/preload.ts` | The global shortcut; IPC for "run in Term tab", "archive now" and a one-launch terminal. |
