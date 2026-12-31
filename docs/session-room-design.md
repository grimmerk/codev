# The room: running sessions as small animals

A view of the running sessions in the Sessions tab, in place of the rows. Every session is an animal in a workshop; what it does is what the session does. Experimental.

## Contents

1. What it is for, and what it must not become
2. What a pose means
3. Who asks something
4. Places, looks and names
5. The picture, and what it costs
6. The thin row
7. Files
8. Not done

## 1. What it is for, and what it must not become

One look answers "who needs me?", without reading a row. The list answers more questions and stays the default.

| Rule | How |
| --- | --- |
| It never comes by itself | `>` *Room*, or a chip beside the search box that Settings → Sessions → **The room** turns on (off by default). It is not remembered across a restart |
| It never takes the keys | The search box keeps the focus; the room has nothing that can be focused |
| It is true | A pose claims no more than is known (§ 2) |
| It costs nothing unseen | No timer while it is closed or its window is hidden; a still picture while another window is in front (§ 5) |
| No points, levels or sounds | Points for tokens would reward waste |

It is the **live scope drawn differently**: the same rows (`buildSessionListView` with `liveOnly`), the same selection, `↑` `↓`, `↩`, `r`, `⌘O`, right-click, search and side panel. A search leaves everybody in their place and darkens those it does not match. `Esc`, `✕`, the chip, or another scope leaves it.

## 2. What a pose means

`room-facts.ts` decides the pose. It has no rule of its own about sessions. Three things are known in the app already, and the file only decides which of them speaks:

1. **The dot**, as the list shows it: the status hook, with the answers of the pill and the terminal laid over it.
2. **Claude Code's own word**: `status` and `statusUpdatedAt` in the session's registration (`sessions/<pid>.json`), where the "Working" line of the conversation believes it too (`speaks` in `cli/session-turn.ts`: sessions of the terminal, not VS Code or Claude Desktop). The Sessions tab reads these files every 3 seconds anyway, for renames.
3. **What is asked**: the items of `codev session waiting`.

| Pose | The session | From |
| --- | --- | --- |
| Typing, lamp on | runs a turn | 2, else the dot |
| At your desk, paw up, the question in a bubble | is at a permission prompt or a question, asks something in plain text, or was stopped by an error | the dot, or 3 |
| A mug and a finished sheet | ended a turn less than 30 minutes ago | 2, or the dot when a hook wrote it |
| Asleep | is idle for longer, or it is not known since when | 2, else the dot |
| In front of the closed hatch; the sign says until when | is stopped by a usage limit that still holds | 3 |
| Reads a book | not known, or "maybe waits". No claim | |
| Half transparent | its terminal is closed, the process still runs | the live report |

**Only a lamp that is on means work.** So the busy part of the room is also the bright one.

**Why the dot is not enough.** The hook writes `working` when a turn begins, and CodeV takes a `working` older than ten minutes for idle where Claude Code's own word is missing. In the list that is one grey-green dot; here a session in a long turn would be asleep, which is a claim. Where Claude Code's word is missing and the dot is such a guess, the animal reads a book and the card says for how long nothing was heard.

**An older answer does not count.** This holds for each pair:

- A question belongs to the session as it was when the look *began*. If the session changed after that, the item is ignored until the next look. A session that was answered must not raise its paw again.
- A registration read before the dot changed is not used until the next read, so that a prompt raises the paw at once.
- Without a registration, an item younger than a dot that says `working` counts: a turn that ends at a usage limit fires no hook.

**When a turn ended.** Closing a dialog gives `idle` a new time in the registration. The hook wrote its own at the end of the turn, so the older of the two counts. A resumed session says `idle` from its first seconds; the mug needs an `idle` that began more than a minute after the process, or a turn whose end the hook has told since the process started. Right after a turn the hook has spoken, and the registration was read before that or in the same second: then the hook's word alone is enough, whatever that read said, and the mug comes at once. Two kinds of `idle` are not the end of a turn and give no mug: an entry that CodeV wrote itself after a look into the transcript (`scanned`), and what a program in the Term tab says when it starts (after a turn it says `done`).

**What nobody answered for two days** keeps no paw up ("Waiting for you" folds it as well). The animal sleeps, and its card still has the question.

**A second process of the same session reads a book.** The status belongs to the session, not to the process, so nothing is known about which of the two works.

**Who is in the room.** What the live report has now, not what the list still shows as running. In addition background sessions that wait for an answer although Claude Code has stopped their process, for two days: they need you as much as the others, and a reply starts them again.

## 3. Who asks something

The room uses the hook of "Waiting for you" (`use-waiting-view.ts`) in an instance of its own: `codev session waiting` in a separate process, at least 20 seconds apart, only while the room is open in a window on screen. One look took 1.0 to 1.5 seconds of processor time on the author's sessions, about as much as the animals need in half a minute; so the pause is twice that of the list.

What starts a look is a session that *stops*: a new entry in `stopsOf` (idle, waiting, with the time). A session that begins to work starts none. "Nobody needs you" stands above the room, and the cat lies on the desk, only when a look has ended, no session has stopped since it began, every account answered it, and no session "may need you" (Claude Code says so, and its text does not show for what).

While the conversation (`⌘O`) or the palette lies over the room, no look starts, nothing moves and nothing is painted; what stopped meanwhile starts one look afterwards.

Who runs is asked again after a look, when a registration comes or goes, and once a minute, since a process that was killed leaves its file. That is a `ps`, so it too waits while nobody can see the room (`use-who-runs.ts`); what changed meanwhile is read once afterwards.

## 4. Places, looks and names

**Chairs do not move.** Each session has a chair at the table of its project and keeps it while it stands at the desk or at the hatch; the hatch has the same width whether anybody stands there or not. So a raised paw changes one animal, not the whole picture. A new session sits down after the others, and the order outlives the view (the command palette takes it away for a moment). A project gets one table while there is room; otherwise it goes on in the next row (`room-layout.ts`).

**The same animal every day.** Twelve animals in two coats. A session gets one from its id, or the next free one when a running session has it already, and keeps it (`codev-room-looks` in localStorage: session ids and numbers, at most 400). Colours of the clothes stand for accounts and are kept the same way. A Codex thread wears dungarees. Codex threads are there when Settings → **Codex sessions** is on, as in the list.

**Everything is as large as it fits**, from 5 to 1.5 CSS pixels for one drawn pixel, and only sizes that are whole device pixels. When even the smallest does not fit, the room scrolls.

Small things that are true: the clock and the light outside, the season, the moon's phase; a plant on the table of a session that has run for a day, three days, a week; a cat on your desk while nobody needs you.

## 5. The picture, and what it costs

All of it is drawn for CodeV in code: heads as rows of letters (`animals.ts`), furniture as rectangles (`scene.ts`). There are no image files and no foreign art, so there is no licence to carry.

- **Flat colours first, then light.** `scene.ts` paints furniture in flat colours and multiplies them with a light map (daylight or night, the lamps that are on, your own lamp), in steps with an ordered dither. An animal takes the light of its place.
- **The canvas is small.** One canvas pixel per drawn pixel, about 320 × 200, enlarged by the browser with `image-rendering: pixelated`.
- **Three frames a second, and only what changed.** `film.ts` works out the frame of each animal at a tick. When it is the same as before, nothing is painted; otherwise its rectangle is painted again, with everybody who overlaps it.
- **Words are HTML**: names of projects, bubbles, the card, one invisible button per animal with a label for a screen reader.

The scene is painted again when a lamp, a place or the minute changes: 5 to 30 ms.

Measured in the packaged app with made-up sessions, half of them at work; a window of 900 × 640, on screen but fully transparent; 10 to 15 seconds each, load average about 75. All processes of the app together, in percent of one core:

| | 10 sessions | 30 sessions |
| --- | --- | --- |
| For comparison: the live list as it was then, window in front | 8.8 | 9.8 |
| The room, window in front | 3.0 | 3.5 |
| The room, another window in front | 1.7 | 1.3 |
| The room, window hidden | 0.5 | 0.5 |

The list cost more because its moving dots were CSS animations, which the browser draws at the full rate of the screen; with the dots still it cost 2.5. The room moves nothing by CSS for that reason. Memory: 30 to 45 MB more than with the list. Not in the table: a look (§ 3), which is a process of its own, and what macOS spends on showing the window.

`prefers-reduced-motion` stops the clock of the film as a window behind others does.

## 6. The thin row

Settings → Sessions → **The room** → *Chip, and a thin row above the list*: the same animals on a shelf, 48 pixels high, above the list in every scope. It shows what the list cannot: who asks something in plain text. An orange `!` stands beside a raised paw. Pointing shows the card, a click is a click on the session's row, and the highlighted row of the list is underlined.

- **Nobody moves.** An animal raises its paw where it sits; places depend only on who is there (`planRow`).
- The same poses, looks and order as in the room (`use-cast.ts`), and the same film; only the plan and the picture behind it are others (`row-scene.ts`).
- It looks for questions as the room does, at least 20 seconds apart, but only once a minute while the window is behind others. When the room is opened from it, a look starts at once.
- A question that is put away in "Waiting for you" takes the paw down in the same moment (`markAway`).
- While the room is open the row is not there.

## 7. Files

| File | Holds |
| --- | --- |
| `pixels.ts`, `animals.ts`, `people.ts`, `scene.ts`, `film.ts` | the picture; pure, no DOM |
| `room-facts.ts`, `room-people.ts` | from rows and facts to poses; pure |
| `room-layout.ts`, `looks.ts` | who is where, who is which animal; pure |
| `use-session-room.ts` | open or not, when to look |
| `use-room-film.ts` | canvas, clock, focus |
| `use-cast.ts` | who is which animal, and the order of the chairs, from render to render |
| `SessionRoom.tsx`, `RoomSetting.tsx` | the view and its setting |
| `row-scene.ts`, `RoomRow.tsx` | the thin row |

All in `src/session-room/`.

## 8. Not done

- Nobody walks: an animal is at its new place at once. A walk would need a faster clock.
- Folding: a room has no "older than two days" as "Waiting for you" has.
- While you search, a background session that waits without a process stays dark, also when it matches.
