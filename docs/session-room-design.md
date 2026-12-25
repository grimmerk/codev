# The room: running sessions as small animals

A view of the running sessions in the Sessions tab, in place of the rows. Every session is an animal in a workshop; what it does is what the session does. Experimental.

## Contents

1. What it is for, and what it must not become
2. What a pose means
3. Who asks something
4. Places, looks and names
5. The picture, and what it costs
6. Files
7. Not done

## 1. What it is for, and what it must not become

One look answers "who needs me?", without reading a row. The list answers more questions and stays the default.

| Rule | How |
| --- | --- |
| It never comes by itself | `>` *The room*, or a chip beside the search box that Settings → Sessions → **The room** turns on (off by default). It is not remembered across a restart |
| It never takes the keys | The search box keeps the focus; the room has nothing that can be focused |
| It is true | A pose claims no more than is known (§ 2) |
| It costs nothing unseen | No timer while it is closed or its window is hidden; a still picture while another window is in front (§ 5) |
| No points, levels or sounds | Points for tokens would reward waste |

It is the **live scope drawn differently**: the same rows (`buildSessionListView` with `liveOnly`), the same selection, `↑` `↓`, `↩`, `r`, `⌘O`, right-click, search and side panel. A search leaves everybody in their place and darkens those it does not match. `Esc`, `✕`, the chip, or another scope leaves it.

## 2. What a pose means

`room-facts.ts` decides the pose from two facts the app has already: the **dot's status** and what **`codev session waiting`** found. It has no rule of its own about sessions, only about which fact is newer.

| Pose | The session | From |
| --- | --- | --- |
| Typing, lamp on | runs a turn | the dot |
| At your desk, paw up, the question in a bubble | is at a permission prompt or a question, asks something in plain text, or was stopped by an error | the dot, or `waiting` |
| A mug and a finished sheet | ended a turn less than 30 minutes ago | the dot and its time |
| Asleep | is idle for longer, or nobody knows since when | the dot |
| In front of the closed hatch, the sign says until when | is stopped by a usage limit that still holds | `waiting` |
| Reads a book | not known, or "maybe waits". No claim | |
| Half transparent | its terminal is closed, the process still runs | the live report |

**Only a lamp that is on means work.** So the busy part of the room is also the bright one.

**An old look does not count.** A question belongs to a session as it was when the look *began*. If the session's status changed after that, the item is ignored until the next look: a session that was answered must not keep its paw up.

**A newer end of the transcript beats `working`.** A turn that ends at a usage limit can leave the status at `working` for ten minutes. When `waiting` found something younger than the status, that counts.

**A second process of the same session reads a book.** The status belongs to the session, not to the process, so nothing is known about which of the two works.

## 3. Who asks something

The room uses the hook of "Waiting for you" (`use-waiting-view.ts`) in an instance of its own: `codev session waiting` in a separate process, at least 20 seconds apart, only while the room is open in a window on screen. One look took 1.0 to 1.5 seconds of processor time on the author's sessions, more than the animals need in half a minute; so the pause is twice that of the list.

It looks less often than that view does. Its trigger leaves out sessions that are at work (`lookKey`): a turn that begins asks nothing yet. A session that ends its turn, or stops at a prompt, starts one look.

Which sessions run at all is asked again after each look and once a minute, because nothing tells CodeV that a session ended.

## 4. Places, looks and names

**Chairs do not move.** Each session has a chair at the table of its project and keeps it while it stands at the desk or at the hatch. So a raised paw changes one animal, not the whole picture. A new session sits down after the others. A project gets one table while there is room; otherwise it goes on in the next row (`room-layout.ts`).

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

MEASURED_TABLE

`prefers-reduced-motion` stops the clock of the film as a window behind others does.

## 6. Files

| File | Holds |
| --- | --- |
| `pixels.ts`, `animals.ts`, `people.ts`, `scene.ts`, `film.ts` | the picture; pure, no DOM |
| `room-facts.ts`, `room-people.ts` | from rows and facts to poses; pure |
| `room-layout.ts`, `looks.ts` | who is where, who is which animal; pure |
| `use-session-room.ts` | open or not, when to look |
| `use-room-film.ts` | canvas, clock, focus |
| `SessionRoom.tsx`, `RoomSetting.tsx` | the view and its setting |

All in `src/session-room/`.

## 7. Not done

- Nobody walks: an animal is at its new place at once. A walk would need a faster clock.
- The thin row of the same animals above the list.
- Folding: a room has no "older than two days" as "Waiting for you" has.
