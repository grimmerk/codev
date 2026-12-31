# Sessions side panel

Status: experimental, off by default (Settings → Sessions → **Side panel**).

The Sessions tab can show the selected session's conversation beside the list, with a reply box, so that several sessions waiting for you can be read and answered one after another without opening each one. `⌘O` shows the same thing over the whole window, one session at a time.

## What it looks like

```
┌ search box ───────────────────── chips ── ◨ ┐
│ list                    ┃ title     Open ⌘O ✕│
│  row                    ┃ [waiting] acct  PR │
│ ▌selected row           ┃ You: last prompt   │
│  row                    ┃ ▸ 14 tool calls    │
│  row                    ┃ Claude: last reply │
│  row                    ┃ ┌ reply ─────────┐ │
└─────────────────────────┸─┴────────────────┴─┘
```

## Keys and mouse

| Input | With the panel shown |
| --- | --- |
| `↑` / `↓`, click | Selects a row and shows it. The keys stay in the search box |
| `↩`, double-click | Opens the session, as `↩` and a click do without the panel |
| `r`, `⌥R`, "Reply here" | Focus goes to the panel's reply box (without the panel: the box under the row). In a search or `is:waiting`, `r` is a letter: use `⌥R`. Both also reply to a session that left the list |
| `↩` in the reply box | Sends. After a sent reply the focus is back in the list, so `↓` goes on |
| `↑` / `↓` in an empty reply box | Goes on in the list, as from the search box |
| `Esc` in the reply box | Back to the list; the text is kept as a draft |
| `⌥↑` / `⌥↓` | Scrolls the panel from the list |
| A click on an option of an open question, then **Send** | Answers the question. After the click the keys are on the question, and when it is answered or over they are on the messages: `↑` `↓` and `Esc` lead back to the list, letters do nothing. By keyboard: `r`, then `⌘1` to `⌘9` and `⌘↩` ([`pill-permission-approval-design.md`](pill-permission-approval-design.md) § 4b) |
| `q` with text selected in the conversation | Quotes it in the reply box ([`quote-reply-design.md`](quote-reply-design.md)) |
| `⇧⌘P`, `◨` | Hides or shows the panel (the setting stays on). In a window that is too narrow it says how much is missing |
| `⇧⌘P` in the `⌘O` view | Closes that view and goes on in the panel: same session, same place in the text, same draft. Also when the panel was hidden |

The key is written in the panel's header, in its empty state and in the header of the `⌘O` view: in a tooltip only, it was found days later by accident.

**A click selects instead of opening** because reading is what the panel is for. **Passing the mouse over a row no longer selects it** because the way from the list to the panel crosses other rows, and each would replace what you were about to read. Both apply only while the panel is shown.

## Model, effort, context

`EngineLine` shows what `engineOf` (`src/cli/reply-engine.ts`) finds in the newest reply on the page: `message.model`, the record's `effort`, and the tokens that reply had to read (`input_tokens` + `cache_read_input_tokens` + `cache_creation_input_tokens`), which is the context in use. The page and the tail poll carry it along, so it costs no extra look at the file. After a compaction it is the size that the compaction's own record names (`compactMetadata.postTokens`), until the next reply. A subagent's record and a message Claude Code wrote itself (`<synthetic>`) do not count.

It is not a percentage: neither `model` nor `requestedModel` in the transcript says how large the context window is (in the transcripts looked at, Claude Code 2.1.35x).

**Prompt cache.** `cacheUntil` counts from the reply, since each use of a cache entry begins its time anew. The lifetime is the one of what that reply wrote (`usage.cache_creation`: five minutes or an hour), else the one that was asked for (`promptCacheRequested`); of two the shorter. *Cold* is said only an hour after the reply, whatever its lifetime: what a reply with the short one read may be kept by a reply before it, so between the two nothing is claimed. No lifetime in the record, or nothing cached: nothing is shown. It is a fixed time and not a count of minutes, so nothing has to run and nobody is hurried; the line draws itself once more when the time is over. After a compaction or a `/model` nothing is claimed until the next reply.

## Which session is shown

The list's selection is a position, and lists move: a turn ends, a refresh reorders, an answered session leaves `is:waiting`. A panel you type in must not change under you, so it follows the session (`followSelection` in `src/session-panel/panel-selection.ts`):

1. The selection moved (`↑↓`, a click), or the search or a chip changed: show the row there.
2. The list moved under a chosen row: the selection moves with the session.
3. The session left the list: the panel keeps it and says so. `↓` goes to the row that took its place, so none is skipped.
4. The top result of a search, which nobody chose, is replaced by a better one, unless you are in the reply box.

The decision is made while rendering, not in an effect: an effect would give the panel the wrong session for one commit, which unmounts the reply box and drops its focus.

## Reading

- One step down reads at once. A held `↓` reads the first session and the one it stops on (`createSettler`); a session that was left never settles, and an answer that arrives for it is dropped with its view.
- `transcript-open` with `view: 'panel'` finds the file only; `⌘O` also resolves the title and the `/branch` parent, which scans the whole file when the session was never named.
- The first page (`PANEL_PAGE`) ends at the last prompt once it has 20 items, within 200 items and 4 MB. A line over 4 MB is not parsed (`transcript-pages.ts`), but its bytes are still read.
- At most 400 items are kept while the panel follows the end: the oldest are dropped, and reading further back is `⌘O`. For someone reading further up nothing is cut away under the text; at 800 items the panel stops adding, and a "Newest messages" button reads the last page again. The same after more than 4 MB was written while the window was hidden.
- New lines are polled every 1.5 s, as in `⌘O`, and not while the window is hidden. The scroll position stays; a reply that arrives below shows a "New reply" button.
- A finished reply taller than the panel opens at its first line (`landingScroll`). A working session opens at the end.

## One view, one reply path

The body is `SessionConversation` (`src/session-conversation-ui.tsx`) with its `panel` prop, and sending is `useReplySender`, with its confirmations. Nothing is sent, marked or answered by showing a session.

If you send and move on before the answer, a refusal would vanish with the view. It is shown at the top of the panel instead ("Not sent to …"), and the draft is kept. It stays until you dismiss it, edit the reply or send again, not until you come back.

A reply on its way belongs to the session, not to the box (`sendsInFlight` in `src/reply-drafts.ts`). A box opened for that session meanwhile shows "Sending…", cannot send, and gets the answer; without that it would show the text as an unsent draft, to be sent twice.

**Where the keys go when the window comes back.** Asked for with its shortcut or an icon, always to the search box: what you type next is a search. After a click or `⌘Tab`, a half-written reply or a box you just clicked keeps them. An empty box left focused never does, because the next search would be sent to a session. When you opened a session, the search is cleared on return, and the panel keeps that session.

**From `⌘O` to the panel.** The view's place is the first item on screen and the share of it that has scrolled by (`readingPlace`), not pixels, because the panel is narrower. The panel reads back until that item is loaded, and a tool call inside a folded run lands on the run. A session that is no longer in the list is held, as in rule 3 above.

While `⌘O` is open over the panel, the panel's own view is unmounted, so a draft has one box.

## The title

A `/rename` in the terminal shows in the row and in the panel within 3 seconds, without a focus of the window. The name is read from the session's registration (`src/live-names.ts`), only while the Sessions tab is on screen. Only a change between two reads of the same process counts, so an old file never overrides the transcript's title.

## What other tools do

Read on 2026-12-23, from source. Ideas only; no code was copied.

| Question | Elsewhere | Here |
| --- | --- | --- |
| What `↑`/`↓` and `↩` do | claude-control-room: the arrows move the pick and open details follow it; `↩` goes to the terminal | The same |
| Where a session opens | vibe-kanban: at the end, except a plan, which opens at its first line | Taken further: any finished reply taller than the panel opens at its first line |
| New output while you read older text | t3code and vibe-kanban follow the end only when you are there, and show a button otherwise | The same, and the button says how many replies are new |
| Window comes back to the front | t3code leaves the focus alone when a field has it or text is selected | Taken |
| Focus after a reply | claude-control-room hands the keyboard to the next session's console when you move | Not taken: back to the list, because here a reply is usually the last thing you do in a session, and a box that changes session under your hands can send to the wrong one |
| Going on to the next waiting session by itself | Not found in the code read | Not done: the answer to your reply would scroll away unread. `is:waiting` and `↓` do it on request |
| Drafts | claudecodeui keeps them in a database, per user and session | Per session, in memory, as `⌘O` does. Surviving a restart is a possible next step |
| `Space` for details, single letters to approve or reject | claude-control-room, whose list has no search box | Not possible: the search box has the focus, and letters go in it |

## Files

| File | What |
| --- | --- |
| `src/session-panel/panel-layout.ts` | The setting, the stored width, the minimum sizes |
| `src/session-panel/panel-selection.ts` | Which session, and when it is read |
| `src/session-panel/panel-view.ts` | Tool runs, the cap on turns, where it opens |
| `src/session-panel/use-session-panel.ts` | The state and the keys |
| `src/session-panel/SessionPanel.tsx` | Divider, header, button |
| `src/session-panel/SessionPanelSetting.tsx` | The Settings row |
