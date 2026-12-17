# Search results: how they should look and be navigated

> Status: proposal, 2026-12-10. Option A's first step is built (grimmerk/codev#231) and released in
> 1.0.103. Builds on the UI/UX review (`docs/ui-ux-review-2026-12.md`,
> F18, F21, P7, P10) and the full-text design (`docs/transcript-search-design.md`, §7 and §13).

## Contents

1. [Summary](#1-summary)
2. [Terms](#2-terms)
3. [What the user said](#3-what-the-user-said)
4. [How results looked before this branch](#4-how-results-looked-before-this-branch) — diagram D1
5. [What a good result needs to answer](#5-what-a-good-result-needs-to-answer)
6. [Options](#6-options) — diagrams D2 (A), D3 (B), D4 (C)
7. [Recommendation](#7-recommendation)
8. [Keyboard flow (option A)](#8-keyboard-flow-option-a) — diagram D5
9. [What is built on this branch](#9-what-is-built-on-this-branch)
10. [Not done, and open questions](#10-not-done-and-open-questions)

Diagrams: **D1** is one result row today. **D2**, **D3** and **D4** are the same result under each
option, so they can be compared side by side. **D5** is the key sequence for option A, from
typing a query to reading the match in the conversation.

## 1. Summary

| | |
|---|---|
| Problem | A result row says *that* a session matched, badly says *why*, and gives no way to read the match where it happened. Stepping through matches inside one session (`match #1 ‹1/20›`) is a 10-pixel control on a row. |
| Recommendation | **Option A, result cards:** one labelled match line per row, more on the selected row (how many: §7, P7); a click on a line, or `⌘O`, opens the conversation view **at that message**, with the searched words in its Find box so `Enter` / `⇧Enter` there step through the rest. |
| Built | Both search modes: labelled match lines (one per row, more on the selected row), the jump into the conversation (click and `⌘O`) — by line offset for `text:` / `link:`, by prompt time for the plain search. The `‹k/n›` stepper is gone. Checked in a running test instance (§9). |
| Not built | A preview pane (option B); one shared component for both modes (the plain search keeps its own rendering code, on the same names and rules). |

## 2. Terms

| Term | Meaning |
|---|---|
| Plain search | Typing words in the Sessions box: titles, prompts, branch, PR, recap, last reply (`src/claude-session-utility.ts`). |
| Full-text search | A query with `text:` (what was said) or `link:` (a link anywhere in the transcript), answered by the `codev-index` sidecar (`docs/transcript-search-design.md`). |
| Snippet | A short window of the matching text with the match highlighted. |
| Match line | One line under a result row: a label chip naming what matched, then the snippet. |
| Conversation view | The full-window reader opened with `⌘O` (`src/session-conversation-ui.tsx`): messages, tool calls, a Find box, a reply box. |
| Jump | Opening the conversation view scrolled to one message rather than to the end. |

## 3. What the user said

Paraphrased: before full-text search existed he searched only session titles, because nothing
else found what he wanted. The typical question is "which session handled that Slack thread?" —
and it only worked if he had pasted the full Slack link himself. The result presentation
(snippets, `match #1 ‹1/20›` to step between matches in one session) "does not look good".

The first half is answered by `link:` (§13 of the full-text design: 55% of the Slack threads a
session touched were never in its spoken text). This document is about the second half.

## 4. How results looked before this branch

D1 — one plain-search row, and one `text:` row (from `src/switcher-ui.tsx`):

```
 plain search, "retry":
 ┌────────────────────────────────────────────────────────────────┐
 │ ● billing fix                         main · 2h · GHOSTTY       │
 │   first prompt …                                               │
 │   [match #4] ‹ 1/20 › ▸ context  …fix the «retry» loop in…      │  ← stepper
 │   [match path] ~/w/«retry»-svc                                  │
 │   [match assistant] …the «retry» budget is…                     │
 │   [match recap] …                                               │
 └────────────────────────────────────────────────────────────────┘
 text:retry
 ┌────────────────────────────────────────────────────────────────┐
 │ ● billing fix                         main · 2h                 │
 │   [claude said · 7] …fix the «retry» loop in the worker…        │  ← only the best
 └────────────────────────────────────────────────────────────────┘
```

What is wrong, in the review's numbering where it has one:

- **F18** — a plain-search row can take seven lines; three rows fill the window.
- **F21** — one idea, two names: `match assistant` in the plain search, `claude said` in `text:`.
- The stepper `‹ 1/20 ›` changes which prompt the row shows, but a prompt alone is rarely the
  answer: the answer is what was said *around* it, which the row has no room for.
- The `text:` row shows one snippet out of the three the index returns, and nothing can be done
  with it: no way to read the message in place.
- Nothing says which *kind* of thing matched when it is not prose (a link in a tool result).

## 5. What a good result needs to answer

In order of how often the user needs it:

1. **Is this the session?** — title, project, when; the best match line.
2. **Why did it match?** — which field (you said / Claude said / a link in a tool result / the
   title), with the words highlighted.
3. **Show me where.** — the match in its conversation, with the turns before and after.
4. **Show me the other matches in this session.** — stepping, but where there is room to read.

Today's rows answer 1 and half of 2; 3 does not exist; 4 is the stepper.

## 6. Options

### Option A — result cards, the reading happens in the conversation view

D2:

```
 text:retry link:github.com  (selected row expanded, others one line)
 ┌────────────────────────────────────────────────────────────────┐
 │ ● billing fix                         main · 2h                 │
 │   [claude said · 7] …fix the «retry» loop in the worker…        │  (its link line: on selection)
 ├────────────────────────────────────────────────────────────────┤
 │▌● api cleanup                         work · 1d   (selected)    │
 │   [you said · 3] …why does the «retry» fire twice…              │  ← click: jump
 │   [claude said] …the «retry» budget is reset on…               │  ← click: jump
 │   [link · tool result] «github.com»/acme/app/pull/12           │  ← click: jump
 └────────────────────────────────────────────────────────────────┘
        ⌘O  → conversation view at the best line, Find = "retry", Enter = next match
```

- **Pros.** Keeps the list a list of sessions (the unit the user switches to). One line per row
  keeps three times as many rows on screen as today's plain search (F18). The reading — context,
  stepping — moves to the conversation view, which already has a Find box that steps with `Enter` / `⇧Enter` (and `↑` `↓` buttons), full
  width, tool calls and results. Small change: a component under the row, a jump target for the
  conversation view.
- **Cons.** Reading a match is one key away rather than visible at once. The conversation view
  reads the transcript from the end, so a jump to an early message reads earlier pages first
  (bounded at 400 pages; about 2 s for a prompt 8 MB back in a 46 MB transcript, §9).

### Option B — a preview pane beside the list

D3:

```
 ┌──────────────────────────────┬─────────────────────────────────┐
 │ ● billing fix          2h    │ api cleanup — 3 matches          │
 │▌● api cleanup          1d    │ ─ you, 10:02 ───────────────────  │
 │ ● deploy notes         3d    │   why does the «retry» fire twice │
 │                              │ ─ claude, 10:03 ────────────────  │
 │                              │   the «retry» budget is reset …   │
 │                              │ ─ tool result, 10:05 ───────────  │
 │                              │   github.com/acme/app/pull/«12»   │
 └──────────────────────────────┴─────────────────────────────────┘
```

- **Pros.** Every match of the selected session visible at once, with context, no key press.
  Familiar (Spotlight, VS Code's search editor, mail clients).
- **Cons.** The switcher is a menu-bar window that is often 640–800px wide: two columns leave
  ~300px each, so titles and snippets both truncate. A layout change across `switcher-ui.tsx`,
  which another branch (`ux-overhaul`) is restyling now. The pane duplicates what the
  conversation view does, a second reader to keep in step.

### Option C — a flat list of matches, grouped by session

D4:

```
 api cleanup · work · 1d                                     3 ▾
   you said      …why does the «retry» fire twice…
   claude said   …the «retry» budget is reset on…
   tool result   github.com/acme/app/pull/«12»
 billing fix · main · 2h                                     7 ▸
   claude said   …fix the «retry» loop in the worker…   (+6)
```

- **Pros.** `↓` walks matches, not sessions: closest to grep, best when the user wants to read
  many matches quickly.
- **Cons.** The list stops being a list of sessions: `Enter` (switch to the session's terminal),
  pins, `is:live` and saved lists all work on sessions, and each would need a "which row am I
  on" rule. A session with 50 matches floods the list unless collapsed, and collapsing brings
  the stepper back.

### Side by side

| | A — cards + jump | B — preview pane | C — flat matches |
|---|---|---|---|
| Rows visible at 800px | most (one line each) | most | fewest |
| See why it matched | label + best line; 3 on selection | all, in pane | all |
| Read in context | one key (`⌘O` / click) | at once | one key |
| Step through a session's matches | in the conversation's Find (`Enter` / `⇧Enter`) | scroll the pane | `↓` |
| Fits a narrow menu-bar window | yes | poorly | yes |
| Collides with `ux-overhaul` | a component + one wiring point | the whole layout | the list model |
| Size | S–M | L | L |

## 7. Recommendation

**Option A.** It answers questions 1–3 of §5 with the least layout change, moves the stepping
(question 4) to the one place in the app built for reading a transcript, and fits a narrow
window. B is worth revisiting if the switcher gets a wide mode; C only if users turn out to read
many matches per query, which the "find the session that did X" use case does not suggest.

Two rules come with A, so it does not drift back to D1:

- **One name per idea (F21).** The chip names the source: `you said`, `claude said`,
  `link · you`, `link · claude`, `link · tool call`, `link · tool result`, `link · other`, and
  for the plain search `you said #N`, `path`,
  `recap`, `branch`. Not `match …`.
- **One line per row, more on the selected row (P7).** The selected row is where the eye is;
  the others only need the best reason. "More" is up to three lines for the full-text search, which
  can have thousands of hits, and every line the plain search has (at most one per field that
  matched).

## 8. Keyboard flow (option A)

D5:

```
 ① type  text:retry  or  link:<pasted Slack link>
 ② ↓ ↑            move the selection; the selected row shows more match lines (§7, P7)
 ③ ⌘O             conversation view opens AT the best match line (outlined),
                  Find pre-filled with the matched words
 ④ Enter / ⇧Enter (in Find) next / previous match in this session
 ⑤ Esc            back to the list, selection and query kept
 ⑥ Enter          (on the row) switch to the session's terminal, as today
```

A click on any match line does ③ for that line (nothing while the line is still the previous
query's, until the new answer arrives). Step ④ needs nothing new: the conversation
view's Find already steps; ③ starts it at the right item.

## 9. What is built on this branch

| Piece | File | Notes |
|---|---|---|
| Match lines for `text:` / `link:` | `src/search-result-card.tsx` (`FullTextMatchLines`) | Styles passed in by the caller, so a restyle of the list carries over |
| Which snippets, labels, jump target | `src/search-result-snippets.ts` (+ test) | Repeats dropped; a mixed text + link result shows both kinds; `itemAtOffset` lands a tool-result link on the call it answers |
| Jump into the conversation | `src/session-conversation-ui.tsx` (`ConversationTarget.jumpTo`) | Reads earlier pages until the line is loaded (at most 400; when that is not enough the view stays at the end and says the message could not be loaded), outlines the item, opens a tool row, fills Find, stops the view following new messages |
| Plain search on the same design | `src/switcher-ui.tsx` (its match-line block), `plainMatchLabel` / `promptJump` / `itemAtTime` in `src/search-result-snippets.ts` | `match #N ‹k/n›` became `you said #N · n`; `match path / assistant / recap / reply` became `path`, `claude said`, `recap`; one line per row, every line (and `▸ context`) on the selected row; a click or `⌘O` jumps to the prompt — history.jsonl has its time, not an offset, so the view lands on the user message nearest that time (within a minute) |
| Faster jump | `src/session-conversation-ui.tsx` (`readBackFor`) | Earlier pages are read in one go and rendered once. A prompt 8 MB back in a 46 MB transcript took about 15 s page by page (the whole list re-rendered per page), about 2 s now |
| Wiring | `src/switcher-ui.tsx` (the full-text snippet block, the plain match lines, the `⌘O` target), `src/session-identity-ui.tsx` (`jumpTo` passed through) | |
| Offsets | `native/codev-index` | Every snippet carries its line's byte offset — the same offsets the conversation view's item ids start with |
| A link line shows its sentence | `native/codev-index` (`link_context`), `displaySnippet` | A `link:` line used to show the link alone; it now shows the words around it on that line (what you wrote with the pasted link, what Claude said, the tool result or `gh` command), the link highlighted. A Slack call's bare channel and ts keep the key's name. Repeats are judged by that sentence, so one link in three messages is three lines |
| Find for a link | `linkFindNeedle` in `src/search-result-snippets.ts` | Find gets the part every spelling of the searched link shares, checked against what Find matches (message text, a tool call's name and summary): a Slack link's channel id (the call that read the thread shows only the channel), a pull-request link's path (`acme/app/pull/12`), `#12` for `acme/app#12`, else the value. With several `link:` values each line uses the one it answers (the snippet's `link`) |
| Find after a jump | `findStartAfterJump` / `stepFindFrom` in `src/search-result-snippets.ts`, used by `src/session-conversation-ui.tsx` | When the jumped-to item does not hold the needle (a tool result's link lands on the call before it; a `gh pr view 12 --repo acme/app` summary holds neither `acme/app/pull/12` nor `#12`), Find starts at the first match AFTER it, and the jumped-to item stays outlined and in view until the first `Enter`, which goes to that match. It used to start at the first match in the loaded pages, often far above |
| `⌘O` on a plain-search row | `plainSearchJump` in `src/search-result-snippets.ts` | **A default for grimmer to confirm.** A row whose title matched opens at the end, as before: a title word is usually in prompt #1 too, and jumping there put a long session at its start. Otherwise the conversation opens at the most recent matching prompt (read from the end past the first 20 hits), not the first. A prompt the view does not show (one queued while Claude was busy) opens at the end instead of the first loaded item |

## 10. Not done, and open questions

- **Checked in a running test instance** (2026-12-10, real transcripts, over the DevTools
  protocol): `link:<Slack thread link>` for a thread read only through a Slack tool call found its
  session, and `⌘O` opened the conversation with the call outlined and its row open;
  `link:owner/repo#N`; `text:retry link:github.com` with three lines on the selected row; `⌘O`
  on a `text:` hit (Find pre-filled, `1/2`); a plain-search click on prompt #61 of a 46 MB
  transcript (landed on that prompt, Find `2/8`). What it found and fixed: link lines from tool
  calls were labelled `link · claude`; a canonical key was shown where the written link existed;
  one hit count covered both messages and link lines; the page-by-page jump was slow.
- The plain search and the full-text lines still render through two code paths that follow the
  same names and rules; one component for both waits for `ux-overhaul` (both touch the same block).
- A prompt queued while Claude was busy (a `queued_command` attachment) is found by `link:` and
  shown as `link · you`, but the conversation view does not render it, so a jump to it lands on
  the item before. Rendering those items is a follow-up.
- Find needles are substrings: `#12` also finds `#123`, and `acme/app/pull/12` finds
  `acme/app/pull/120`. Whole-word needles are a follow-up.
- Find in the conversation covers the loaded pages only, so its `n/m` can be lower than the
  row's count until earlier pages are loaded.
- Should `Enter` on a full-text result jump (read) rather than switch (act)? Today it switches,
  as everywhere else; changing it would make the same key mean two things by mode.
- A `/branch` child's copied lines are attributed to the session they were copied from (§4 of the
  full-text design), so the jump opens the parent — correct, but it may surprise.
