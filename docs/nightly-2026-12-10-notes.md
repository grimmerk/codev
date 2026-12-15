# CodeV roadmap notes from the 2026-12-10 nightly run

This document records what the 2026-12-10 nightly run did with each idea on the owner's list, and what it
recommends for the ideas it did not build. Everything listed as built was
developed on the `nightly-20261210` branch and released to `main` in 1.0.103, together with the
later work on that branch (grimmerk/codev#230 to #244). The table is as of 2026-12-10.

## Contents
1. Summary table (what was built, and where)
2. Ideas not built, with recommendations
3. Open decisions for the owner

## 1. Summary table

| # | Idea | Outcome | Where |
|---|---|---|---|
| 1 | Projects tab: keep or improve | Kept; live-session count per project, focus reset fixed (#108) | PR #201 |
| 2 | AI Chat: keep or improve | Kept and repaired: retired model replaced, model picker, select-then-shortcut capture | PR #192 |
| 3 | Term tab loses shell commands (`code`) | Fixed: login shell | PR #183 |
| 4 | Rust for speed | Used where it measurably helps: the transcript index (`codev-index`) | PR #190 |
| 5 | CodeV CLI/API inside Claude Code | `sendTo` / `oneTurnCommand` fields; local skill recipe | PR #197 |
| 6 | Title matches first in plain search | Done | PR #193 |
| 7 | Branch/title wrong after `/branch` | Both causes fixed (row from registration; title from the transcript tail) | PR #188, #184 |
| 8 | Modularization, standalone CLI | Standalone CLI package built from the same sources | PR #195 |
| 9 | Remote access over Tailscale | Web view + reply, owner login + token cookie | PR #191, #202 |
| 10 | Worktree feature | Not built (owner marked low priority) | — |
| 11 | Shortcut to copy the current session's title | `⌃⌘I` | PR #186 |
| 12 | Main session that manages other sessions | Layers 1–3 usable; see §3 | PR #197 + skill |
| 13 | Ghostty author's protocols | OSC 7501 consumed in the Term tab; OSC 7577 researched | PR #199 |
| 14 | State emoji in session titles | Not built; see §3 | — |
| 15 | Keyword / semantic transcript search | Keyword built (`text:`); semantic: see §3 | PR #190 |
| 16 | Session detail view + reply | Conversation view (`⌘O`) with reply | PR #189 |
| 17 | Clear all pins at once | `unpin all` + undo | PR #187 |
| 18 | Bookmark groups | Pin groups (`⌘G`, `group:`) | PR #196 |
| 19 | UI/UX overhaul | Review + safe polish; 13 bigger proposals in `docs/ui-ux-review-2026-12.md` | PR #207 |
| 20 | Open issues | Addressed on nightly: #93 #94 #108 #118 #135 #149 #150 #153 #155 #156 #157 #175 #181. #178 and #133: recommend closing (measured: no listing failures in 472 records; last-known badge already shown) | several |
| 21 | memsaga / matchapack integration | memsaga: "Memory changes" tab in the conversation view + `memoryChanges` in the CLI; matchapack: no product fit | PR #205 |
| 22 | Voice for the orchestrator | Not built; see §3 | — |
| 23 | Split the big React files | Plan + re-runnable codemod, draft only — run on `main` after the feature selection | PR #208 (draft) |
| 24 | Transcripts deleted by Claude Code's cleanup | Opt-in compressed archive + restore before resume | PR #204 |
| 25 | Notifications at the notch | Opt-in pill for sessions that need attention (#118); approval now clears it (#211) | PR #206, #211 |
| 26 | Tile Ghostty windows | Out of scope; see §3 | — |
| 27 | Search bar as a command line | Command palette: `>` prefix, `⌘K`, global `⌃⌘K`; refs #66 §6 | PR #213 |
| — | Speed on a loaded machine | Window open to fully loaded 882 → 110 ms (median); Rust not needed beyond the index | PR #219 |
| — | Review follow-ups | cubic rounds 1–2, independent security and data reviews, local CodeRabbit CLI | #203 #209 #210 #218 #220 #221 |
| — | Integration QA of the whole branch | 11 bugs fixed (an open layer now owns the keyboard; "just now" timestamps; expired sessions cannot be replied to; …) | PR #222 |
| — | More issues | #163 accounts.sh self-check · #161 cmux warning · #105 live row preview · #159 docs · #167 resume a Desktop session in a terminal · #142 C1 "Branched from" | PR #223 #224 #225 #226 #228 #229 |
| — | Safe subset of the UI/UX proposals | contrast floor, steady search row, placeholder, cheat-sheet table, terminal badge only when terminals differ, group chips on hover | PR #227 |

## 2. Ideas not built, with recommendations

### 10 Worktree feature
Marked low priority by the owner. No new evidence tonight changes that.

### 12 / 5 Orchestrator (a main session that manages the others)
Layers from the earlier design note:
- Layer 1, identity: done earlier (`codev session` CLI).
- Layer 2, stable addressing: `sendTo` (`uds:<socket>`) is resolved at send time from the session id.
- Layer 3, state: hooks, plus OSC 7501 when the terminal-title setting allows it.
- Layer 4, content index: keyword index done (`codev-index`); a per-session table of contents is next.
- Layer 5, orchestrator: recommended as a **skill**, not an app feature. The skill recipe (find → read →
  check status → SendMessage / one-turn resume → read again) is in the local `codev-session` skill.
Recommendation: use the recipe for a week before building UI for it.

### 14 State emoji in session titles
Not recommended. The session name is the SendMessage address, so renaming breaks references. State is
shown beside the title instead (dots, OSC 7501 tooltips, the notch pill). If emoji in the terminal tab title
is still wanted, Claude Code already draws state glyphs in the tab title when
`CLAUDE_CODE_DISABLE_TERMINAL_TITLE` is unset; the owner keeps it set on purpose (tab title should be empty
or the `/rename` name).

### 15 Semantic search
Keyword search covers most "find the session where I…" cases. Semantic search needs embeddings: either a
local model (a large download and CPU at index time) or an API (sends private transcripts out). Recommendation:
first a per-session one-paragraph summary written by a small model at session end (opt-in), indexed by the
same keyword index; revisit embeddings only if that is not enough.

### 22 Voice
macOS dictation already types into any terminal and into the reply box. A voice loop only pays off once the
orchestrator is in daily use. Not now.

### 26 Tile Ghostty windows
Outside CodeV's scope. macOS 15+ has Window → Move & Resize → Arrange; Rectangle and AeroSpace do it well;
Ghostty has splits. If wanted later: a small "arrange Ghostty windows" action (System Events needs
Accessibility permission).

## 3. Open decisions for the owner
1. **Which features go to `main`.** Each feature is its own merge commit on `nightly-20261210`; drop one with `git revert -m 1 <merge>`. The bots did not review the whole branch (#217: CodeRabbit's 100-file limit; cubic needs a manual trigger that costs a large part of the monthly quota).
2. **#188 reverses the 2026-09-05 decision** that the list shows no row for a running session without a history line. Kept on nightly because it fixes the live dot sitting on the wrong row after `/branch` and `/clear`.
3. **`CLAUDE_CODE_DISABLE_TERMINAL_TITLE`** stays set; while it is set, the Term tab's OSC 7501 support (#199) is inert.
4. **Remote access cookie** was renamed to `__Host-codev_remote` (#209): any device paired before must pair again.
5. **Six cubic threads left open** on #186, #188, #199, #203 (procStart check against pid reuse; stable-Ghostty directory fallback; stale detection race).
6. **Close #178, #133 and #106?** Measured: no failed listings in 472 records; the last-known badge is already shown first; tab switching is 6–49 ms median on the current branch.
10. **#228 refuses** to resume a Claude Desktop session in a terminal while Desktop runs it (the issue allowed warn-or-refuse).
7. **Transcript archive** (#204) is off by default; turning it on archives ~4.5 GB into ~1 GB here (first run ~3.5 min of CPU).
8. **UI/UX proposals** (`docs/ui-ux-review-2026-12.md`, 13 items) and the **split refactor** (#208, run on `main` after the selection).
9. **Version number** for the release: nothing was bumped; all entries are under `## Unreleased`.
