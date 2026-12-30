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

The pane opens **watching**: you see it move, and nothing you press is sent. A click into it, or `↩`, begins **typing**; the bar and the frame turn turquoise and name the session. `⌘.` ends it, and so does leaving the window or the tab.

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

- Only the *beginning* of the stream is in a form of Rex's own; after it come the plain bytes of the program. CodeV needs three facts about it: the ticket and the answer to it, where the first snapshot ends, and how Rex marks its own notes. All three are in `rex-wire.ts`, are checked before use, and anything else gives the sentence "this version of Rex sends its terminals in a form CodeV does not know" instead of a wrong picture.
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

**⑤ and ④ must fit together.** They come on two connections, and neither says where in the other it belongs. If a program writes in between, those bytes are in the picture *and* in the stream, or in neither. So a picture counts only when nothing was written from the question until 15 ms after the answer; otherwise it is asked for again, up to six times. A program that never pauses gets a picture that may be off by a few letters, and another try after 0.25 s, 0.5 s, and so on up to 8 s. The same happens after a change of size, because two terminals wrap old lines each in their own way.

**The picture is mute.** xterm.js runs with its input switched off: a program that asks its terminal a question ("which colours?", "where is the cursor?") gets the answer from Rex, and must not get a second one from here. Requests for the mouse are not passed to xterm.js either, so that text can be selected and the wheel scrolls.

**Keys are Rex's business.** `↩`, arrows, `⌃C` go as key events with Rex's names, and Rex writes what the program asked for: `⇧↩` is `ESC [13;2u` for a program with the Kitty keyboard protocol, `ESC [27;2;13~` for another. Text goes as text, from a text field at the cursor, so that input methods (Chinese, Japanese), dead keys and the emoji picker work.

**Width.** Rex counts an emoji as two columns, xterm.js by itself as one, which would move the rest of the line. `@xterm/addon-unicode11` (MIT, 40 KB) corrects that.

## 5. When keys are sent

A pane of Rex is a running session, often with a question on it that one key answers. The rules are in `typing-guard.ts`; each is for one danger.

| Danger | Rule |
| --- | --- |
| The view is open, you think of something else and type | It opens watching. Keys are dropped, and the bar says so |
| You type a command for CodeV's own shell and press `↩` | A `↩` within two seconds of another key does not begin typing |
| `↩` pressed twice, or held | The `↩` that begins typing is not sent; no `↩` goes until it was let go and half a second has passed |
| You leave, come back, and type | Leaving the window or the tab ends typing |
| The session ends and another program is in the pane | Typing ends, the name changes |
| A click to select text | Moving the mouse selects; only a click without moving begins typing. No click and no wheel is passed to the program |
| Something is started in CodeV's own shell (`>$ command`, a new session) | The tab goes back to that shell first |

What it cannot prevent: while you type, a question can appear in the session and take your next key, as in any terminal.

