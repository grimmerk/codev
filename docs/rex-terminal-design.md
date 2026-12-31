# A Rex terminal inside CodeV

The Term tab can show a terminal of Rex, live, and type into it. Experimental, off by default: Settings → Sessions → **Rex terminals in the Term tab**.

Rex (`com.superlogical.rex`) is a terminal app for macOS whose *server* owns every terminal; the app is only a client that shows them. In its words a session holds windows (tabs), and a window holds blocks (panes). CodeV already finds Claude sessions that run in Rex, switches to them and types replies there ([`claude-session-integration-design.md`](claude-session-integration-design.md), "Terminals driven through their own CLI (Rex)"). This document is about seeing and using such a pane without leaving CodeV.

## Contents

1. What you see
2. What it must not do
3. The ways to do it, and the choice
4. How it works (diagram 1)
5. When keys are sent
6. Measurements
7. What would change the choice
8. Sessions in other terminals
9. Files
10. Not done, not proved

## 1. What you see

With the setting on, a bar stands at the top of the Term tab: a list with *CodeV's own shell* and every pane of Rex by Rex's name (`api tests`, or `api tests › tab 2`), with the title of the Claude session in it when there is one.

| Way in | |
| --- | --- |
| `⇧⌘O` on a session, its right-click menu, or `>` *Show its terminal here* | That session's pane |
| The list in the Term tab | Any pane, also a plain shell |

The pane opens **watching**: you see it move, and nothing you press is sent. A click into it, or `⌘↩`, begins **typing**; the bar and the frame turn turquoise and name the session. `⌘.` ends it, and so does leaving the window or the tab.

The pane keeps the size it has in Rex. CodeV chooses the letters so that all of it fits; `⌘+` and `⌘−` make them larger, and then the picture scrolls. `⟳` draws it anew.

## 2. What it must not do

These are pass or fail. A way that fails one is out, whatever else it offers.

| Must | How it is held |
| --- | --- |
| Rex's own window keeps its size and its place | CodeV never claims the pane (`session.own_block`), never asks for a size (`resize`) and never moves the focus. Rex gives a pane the size its *owner* wants, so a client that owns nothing changes nothing |
| Keys go to exactly the pane whose name is shown | A view has a number, the connection behind it is bound to one block id, and everything typed carries the number. Keys for an earlier view are refused. When another program takes the pane, typing stops |
| No key reaches a session by a mistake of the focus, or by a double press | § 5 |
| Closing the view closes nothing in Rex | Closing ends two connections. Nothing that closes a block, a window or a session is ever called |
| An idle view costs next to nothing | Output is pushed, nothing polls. Another tab or a hidden window: disconnected |
| Without Rex nothing changes | Off by default; with it off there is no bar, no menu item, no command, no process and no connection |

## 3. The ways to do it, and the choice

| | A: a text client of Rex in CodeV's own pty | B: `format` again and again, drawn by CodeV | **C: the server's own stream, drawn by xterm.js** |
| --- | --- | --- | --- |
| What it is | A program like `tmux attach` | The CLI's `capture` or the API's `format`: the screen as escape sequences | The WebSocket Rex's app itself uses |
| Is there one | Not from Superlogical: the CLI has no `attach`, and `rex block stream` answers "not implemented" (server 1.0.1). A community one, [rex-attach](https://github.com/nivox/rex-attach), exists | Yes, documented | Yes; the way in is documented ([`data.connect`](https://www.superlogical.com/rex/docs/reference/api#dataconnect)), the bytes are not |
| Size of Rex's window | **Fails**: "Attachment takes ownership and resizes the block to your terminal" (its README) | Untouched | Untouched |
| Idle cost | Unknown | **Fails**: there is no event for "the screen changed", so it must ask several times a second, and server 1.0.1 answers with the whole history each time: 63 ms and 7 MB for 100,000 lines | Nothing is sent, nothing runs |
| Delay | Unknown | Half the asking interval, and then a full repaint | Under 1 ms to Rex and back |
| Risk | A foreign binary to ship or install | Low | The form of the stream can change with a Rex version |

**The choice is C.** It is the only one that meets all must-haves. Its risk, an undocumented form, is contained:

- Only the *beginning* of the stream is in a form of Rex's own; after it come the plain bytes of the program. CodeV needs three facts about it: the ticket and the answer to it, where the first snapshot ends, and how Rex marks its own notes. All three are in `rex-wire.ts`, are checked before use, and Rex's notes are taken only with the mark of this very connection in them; anything else gives the sentence "this version of Rex sends its terminals in a form CodeV does not know" instead of a wrong picture.
- The snapshot itself is in Ghostty's binary form, which xterm.js cannot read. CodeV skips it and asks for the screen with the documented `format`.
- Everything typed goes through documented methods (`client.action`, `block.event`).
- The setting is off by default and says so.

Where the three facts come from: the open-source clients of [sheprd](https://github.com/sheprd-labs/sheprd/tree/main/crates/sheprd-rex) (Apache-2.0), [tuios](https://github.com/Gaurav-Gosain/tuios/tree/main/internal/rexclient) (MIT) and rex-attach describe them, and they were measured again with server 1.0.1. No code was taken over.

**Why the Term tab and not the side panel.** The pane keeps Rex's size, often 150 columns and more. The side panel is 320 to about 450 pixels wide: under 3 pixels a letter. In the Term tab the default window (800 pixels) gives 5.

## 4. How it works

Diagram 1: one pane, from Rex to the screen and back.

```
 Term tab (page)                 CodeV's main process                  Rex server (Unix socket)
 ───────────────                 ────────────────────                  ────────────────────────
 ① open(view 7, pid or pane) ──► the pane of this process, confirmed
                                 by Rex as for a reply (rex.ts)
                                 ② /api/control: hello, attach ──────► answers, events
                                 ③ data.connect ─────────────────────► a ticket for this pane
                                 ④ /api/data: ticket ────────────────► snapshot (skipped),
                                                                       then the program's bytes
                                 ⑤ format ───────────────────────────► the screen as text
 ⑥ paint, then output ◄───────── in order, 8 ms together
 ⑦ text, key, paste (view 7) ──► view 7 still open? ─────────────────► into this block, by its id
```

**⑤ and ④ must fit together.** They come on two connections, and neither says where in the other it belongs. If a program writes in between, those bytes are in the picture *and* in the stream, or in neither. So a picture counts only when nothing was written from the question until 15 ms after the answer; otherwise it is asked for again, up to six times. A program that never pauses gets a picture that may be off by a few letters, and another try after 0.25 s, 0.5 s, and so on up to 8 s, but always 0.25 s after the last output: that is where a question stands. The same happens after a change of size, because two terminals wrap old lines each in their own way, and when a full-screen program ends, because the picture had only that program and not what lies under it.

**The picture is mute.** xterm.js runs with its input switched off: a program that asks its terminal a question ("which colours?", "where is the cursor?") gets the answer from Rex, and must not get a second one from here. Requests for the mouse are not passed to xterm.js either, so that text can be selected and the wheel scrolls.

**Keys are Rex's business.** `↩`, arrows, `⌃C` go as key events with Rex's names, and Rex writes what the program asked for: `⇧↩` is `ESC [13;2u` for a program with the Kitty keyboard protocol, `ESC [27;2;13~` for another. Text goes as text, from a text field at the cursor, so that input methods (Chinese, Japanese), dead keys and the emoji picker work.

**The size of the letters.** xterm.js 6.0.0 keeps its scroll position in the row height of the size before, so that the first turn of the wheel would do nothing. When the letters got another size, the picture is drawn anew. It also rounds its cells to whole pixels, so that at some sizes two font sizes each call the other one right (6 of 45 tried); once made smaller, the letters do not grow again until the window, the pane or the zoom is another.

**Width.** Rex counts an emoji as two columns, xterm.js by itself as one, which would move the rest of the line. `@xterm/addon-unicode11` (MIT, 40 KB) corrects that.

## 5. When keys are sent

A pane of Rex is a running session, often with a question on it that one key answers. The rules are in `typing-guard.ts`; each is for one danger.

| Danger | Rule |
| --- | --- |
| The view is open, you think of something else and type | It opens watching. Keys are dropped, and the bar says so |
| You take the pane for CodeV's own shell, press `↩` for a new line and type | `↩` begins nothing, and no other key you would press in a shell does; `⌘↩` is none |
| `↩` pressed along with the click or the `⌘↩`, or a key held down meanwhile | No `↩` goes for half a second, and the repeats of a key that was already down do not go |
| You leave, come back, and type | Leaving the window or the tab ends typing |
| The session ends, or is stopped with `⌃Z`, and the shell gets what you type | **Typing belongs to the program in front.** Before each key CodeV asks Rex which one that is (0.3 ms; Rex's own event comes 0.2 to 1 s late). Another one than the bar names: nothing is sent, typing ends, the name changes |
| A session starts in a shell that you are typing into | The same, the other way round. It is known by its program (`claude`, `codex`) before it has registered |
| Rex hangs, you type it again, and then it arrives twice | The view ends and says whether nothing was sent, or that it may still arrive |
| `⌘Z` and `⇧⌘Z` bring back letters sent before | Undo and redo send nothing |
| The picture is old, or its lowest rows do not fit | A picture that could not be taken anew says so and typing ends. One that is larger than its place scrolls and begins at the cursor, where a question stands |
| A click to select text | Moving the mouse selects; only a click without moving begins typing. No click and no wheel is passed to the program |
| Something is started in CodeV's own shell (`>$ command`, a new session) | The tab goes back to that shell first |

What it cannot prevent: while you type, a question can appear in the session and take your next key, as in any terminal.

## 6. Measurements

Server 1.0.1, a server of its own for the tests, 2026-12-31, on a Mac with other work running (load 7 to 12), without the app unless it says so.

| What | Measured |
| --- | --- |
| A key from CodeV's process to Rex, to the program and back as output | median 0.5 to 0.7 ms, 95 % under 2.3 ms |
| Opening a pane: two connections, the snapshot, the first picture | 20 ms |
| A viewer on an idle pane, 20 s | 0.00 % of a core, no messages; the server's use does not change |
| A viewer on a spinner that writes ten times a second | 0.14 % of a core, without drawing |
| Another client owns the pane at 200 × 60; CodeV attaches, reads, types, pastes | Size, owner, layout, active tab and focused pane as before. The owner hears `client_connected`, nothing else |
| The owner changes the size | A note at the right place in the stream |
| The owner leaves | CodeV does not become the owner; the size stays |
| A viewer stops reading while a program writes 23 MB | The program is not slowed down |
| 100,000 lines of history | Rex works out 7 MB as escape sequences in 63 ms; the end of it is read in 10 ms more |

In the packaged app, its window hidden, with all processes of the app counted together:

| What | Measured |
| --- | --- |
| From a key press to the change on the page | median 3 ms, slowest of 60: 9 ms |
| From `⇧⌘O` to the picture | 0.45 to 0.9 s, nearly all of it the two CLI calls that confirm the session's pane |
| An idle pane, 30 s | 0.7 to 1.2 % of a core; CodeV's own shell, idle: 1.0 to 1.1 % |
| A spinner ten times a second | 9 to 11 % of a core; the same spinner in CodeV's own shell: 8.4 %. It is the drawing |
| The picture against Rex's own text of the pane, line by line | The same: at the start, after typing, in and after a full-screen program, drawn anew in the middle of output, after a change of the size, after 40,000 lines at once, after the window was hidden; and for a real Claude Code |

What happens to …

| | |
| --- | --- |
| Colours | The program's own, 16, 256 and true colour. The 16 named ones are drawn in xterm.js's shades, not in the theme of Rex |
| Chinese, emoji | Two columns, as in Rex; an emoji made of several characters (a flag, a family) can still differ |
| Mouse | Selects text and scrolls here; the program gets none of it |
| History | The end of it, about 300 KB and at most 5,000 lines, and what comes while you watch |
| `⇧↩` | As the program asked for it, which is what Rex itself sends |
| Pictures in the terminal (Kitty, Sixel) | Not drawn |

## 7. What would change the choice

- **Superlogical describes the stream, or ships a text client that does not claim the pane.** Then the three facts in `rex-wire.ts` get a source, or way A is open.
- **A new server changes the beginning of the stream.** The view then says so, and way B becomes the reserve: newer servers can answer `format` for the visible part only (`area`), which makes asking a few times a second cheaper while you look.
- **CodeV should decide the size.** `session.own_block` would do it, and Rex's window would then follow CodeV's size. It would have to be a button of its own, never a side effect.

## 8. Sessions in other terminals

A pane can be shown here because Rex's server owns it and lets a second program read it. Ghostty, iTerm2 and Terminal.app own their terminals inside the app, and CodeV has no live screen of theirs to draw. The bar in the Term tab says so in one line.

So the way to see a session everywhere is to **start it in something that has a server**. For Rex the pieces exist: Settings → General → Launch Terminal → *Rex* starts new sessions there, and they can be seen in Rex and in CodeV. A running session cannot be moved into a server; it can be closed and resumed there.

Possible next steps, none of them tried:

- A session that starts in a Rex server without any Rex window (`rex new`), so that CodeV alone is enough to begin, watch and answer it.
- The same from another Mac, through Rex's remote hosts. CodeV takes only a server on this Mac today.
- tmux in any terminal: its `attach` has a read-only flag and one to leave the size alone, so it could run in CodeV's own pty.

## 9. Files

| File | Holds |
| --- | --- |
| `src/rex-live/rex-wire.ts` | What goes over the wire; pure |
| `src/rex-live/unix-websocket.ts`, `rex-connection.ts` | The two connections |
| `src/rex-live/pane-view.ts` | One pane: picture and stream in step, input |
| `src/rex-live/panes.ts` | The list of panes and their names |
| `src/rex-live/live-service.ts`, `src/main/ipc/rex-live.ts` | The main process: one view at a time |
| `src/rex-live/typing-guard.ts`, `keys.ts`, `fit.ts` | When keys are sent, what a key becomes, the size of the letters; pure |
| `src/rex-live/RexTerminal.tsx`, `TermTab.tsx`, `use-rex-live.ts` | The view, the bar with the list, the state |
| `src/rex-live/setting.ts`, `RexLiveSetting.tsx` | The setting |

`live-service.test.ts` has a stand-in for a Rex server on a real socket.

## 10. Not done, not proved

- **Not proved with the Rex app itself.** In all tests a second client played the app's part: it owned the pane at another size. How the app's own window behaves is still to be tried by hand.
- Rex's remote hosts: only the server on this Mac.
- A session behind a wrapper (`sh -c 'claude; …'`): Rex names the wrapper as the program in front. Such a pane opens under Rex's name instead of the session's, and it goes unnoticed when the session in it ends.
- One pane at a time. A pane that is one half of a split in Rex is shown alone.
- `⌘F` in the picture; opening links in it.
- `⌃⌘I` (copy the reference of the front tab's session) still takes the session of CodeV's own shell while a Rex pane is shown.
