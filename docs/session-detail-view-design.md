# Session conversation view and reply

The Sessions tab can show one session's whole conversation and send a reply to it,
without switching to the terminal the session runs in. Press `⌘O` on the selected
row, or right-click the row and choose **Show conversation**. `Esc` (or `⌘O` again)
closes the view.

## Contents

- [What the view shows](#what-the-view-shows)
- [Reading a transcript of any size](#reading-a-transcript-of-any-size) — diagram 1
- [Replying](#replying) — diagram 2
  - [Quick reply from the list (`r`)](#quick-reply-from-the-list-r)
- [Memory changes (memsaga)](#memory-changes-memsaga)
- [Safety rules](#safety-rules)
- [What was verified, and how](#what-was-verified-and-how)
- [Files](#files)

## What the view shows

- **User and assistant messages, in order, with their time.** Assistant text is
  rendered as Markdown (`react-markdown` + `remark-gfm`, already dependencies of the
  AI Assistant window); code blocks and inline code are monospace. User prompts are
  shown as typed.
- **Tool calls, one line each**: the tool name and the field a person looks for
  first — the Bash command, the file path, the search pattern, the URL. Click a line
  to see the tool's input (pretty JSON) and its result; a failed call's line is red.
  Inputs and results are cut at 4,000 characters before they leave the main process.
- **Edits as a diff**: an Edit or Write row ends in `+5 −1`, and opens to the change
  as a coloured diff (from the patch Claude Code records with the result) instead of
  the raw input.
- **What was typed while a turn ran**: the user's own message, marked "sent while Claude
  was working". It is not a `user` record but an `attachment` (`queued_command`).
- **Progress messages** ("reading the config"): one quiet line each, between the tool
  calls. They are `thinking` blocks of a record with `thinkingDisplay: "updates"`.
- **A question with options** (AskUserQuestion): header, options, descriptions; after the
  answer a ✓ on each chosen option, and typed text when the user wrote their own. See
  "When a question is in the transcript" below. While it is open and CodeV was asked about
  it, it stands at the end as a card and is answered there: "Answering an open question"
  below.
- **Slash commands** as one line (`❯ /effort max`), their output under it.
- **Messages from someone else** — a plugin, another session or a sub-agent, a finished
  background task, a scheduled prompt — as one folded grey line with the sender named.
  Never "You": only a record whose origin is `human`, or that has no origin (older
  versions), is the user.
- **Recap** lines, and where a turn was interrupted.
- **Hidden**: thinking (also the readable thinking of older Claude Code versions, which
  has no `thinkingDisplay`), sub-agent (sidechain) traffic, meta records such as a skill's
  own text, and `<system-reminder>` blocks.

What a record means is decided in one place, `piecesOfRecord` in
`src/cli/transcript-record.ts` (its header has the counts over 222 real transcripts);
this view and `codev session view` both use it and choose what to draw.

- **Notes** in grey: where the conversation was compacted (the summary itself is not
  shown), and where a record was too large to read (see below).
- **Find** (`⌘F`): matches the loaded messages and tool lines; `Enter` / `⇧Enter`
  move to the next / previous match. It searches only what is loaded — scroll up or
  press **Load earlier** to search further back.

### While a turn runs, and after it

Two quiet lines, the same words in this view, the side panel, the phone page and
`codev session view` (`src/cli/turn-lines.ts`):

- **`Working · 1m 20s · 14 tools · Bash 0:42 · yarn test`** above the reply box: how long
  the turn has run, how many tools it has used, and the call that runs now with its own
  time. Of several at once it names the newest. Between two calls it says the newest
  progress message, or `after Bash yarn test`. (The terminal's own word, "Infusing…", is
  made up on screen and is in no file.)
- **`Worked for 6 s · done 18:40`** at the end of each turn, with the date when it was not
  today. From the transcript's `turn_duration` record. One prompt can have several,
  because a background task or another session that reports back starts a turn of its own;
  each line then stands under its own reply. Two with nothing shown between them are one
  line, the later (seen once in 10,042 turns). Older Claude Code versions, and an
  interrupted turn, write no such record: no line.

**Is a turn running?** (`src/cli/session-turn.ts`) First Claude Code's own `status` in the
registration of the session's running process: `busy`, `waiting` (at a prompt), or
neither. Only when there is none, the status hook's file, by the dot's rule. So with
CodeV's hook off, or its file missing, a terminal or background session still has the
line, although its dot is empty. A VS Code or Claude Desktop session needs the hook, because
nobody has checked that they keep that field right; `codev session view` does not read the
hook's file and says nothing for them. When nothing says, there is no line and nothing
is guessed. The dot follows the registration as well since 2026-12-31, and the phone page
shows what the dot shows (`docs/session-status-hooks-design.md`, "One rule for the state").

**The tools** (`createTurnReader` in `src/cli/session-turn.ts`) are counted in the same pass
over the file that finds the start of the turn, so the number is right also for a turn that
is longer than what the view has loaded. A call runs until its result is in the file. Text
that only quotes a tool call, and the calls of a sub-agent, do not count.

**How late is it?** Measured on 2026-12-31 with a throwaway session (Claude Code 2.1.358)
whose commands wrote down when they began:

| | In the file | On screen, at most |
|---|---|---|
| The call itself (`tool_use`), which is a row in the list | 2.9 and 3.0 s after the command began; when the command was faster (2 s), as it ended | + 1.5 s (the poll) |
| The `call-started` line, which the last line reads | 0.1 to 0.2 s before the command began | 1.5 s |

So new tool calls do appear by themselves, but Claude Code writes the call itself up to three
seconds late. For about 60% of the calls (535 of 869 in twelve recent transcripts), Bash among them,
it first writes a short `call-started` line at once, with the tool, its input and the time.
The last line uses it, and needs no faster poll. Where there is none, the call itself counts,
with its own time.

**What it costs.** Nothing is asked more often than before, and nothing is read when the file
has not grown: 0.03 ms per look (median). The first look at a file: 0.64 ms (it was 0.47), at
most 46 ms (31), over 53 of the largest and of other real transcripts, each cut so that a turn
runs at its end. In all 53 the number of tools was the same as that from parsing the whole
turn.

**The newest step** is the last tool call or progress message; what others write into the
turn meanwhile is skipped.

**Since when?** The transcript's last input that started a turn (`turnClock`), not the
registration's `statusUpdatedAt`, which starts again after every permission prompt; that
time is used when no input is found in the last 32 MB, or when the input is older than the
process. Checked against the `durationMs` of 1,749 finished turns in 102 real transcripts
on 2026-12-24: within 3 s for 1,623 (93%), no start found for 19, off by more for 107.
Only what was added to the file is read each time; the first read took 13 ms at most.

### When a question is in the transcript

Measured on 2026-12-23 with throwaway sessions (Claude Code 2.1.356): Claude Code writes
the question's `tool_use` record while the question is still open **only when a
`PreToolUse` hook runs for it** (then within about a second). Without one, the record is
written after the answer. A `PermissionRequest` hook alone does not change that.

| Hooks in the session | In the transcript while the question is open |
|---|---|
| `PreToolUse` matching the tool (any command) | yes, about 1 s after it appears |
| `PermissionRequest` only (what CodeV installs) | no, not in 20 s |
| none | no, not in 90 s; it is written with the answer |

So on a Mac with no such hook, and with CodeV's own answering turned off, the view shows the
question only after it was answered. With it on (next section) the question comes from the
hook, whether it is in the transcript or not.

### Answering an open question

With Settings → Sessions → **Answer permission prompts from the pill** on, Claude Code hands
its question to CodeV and waits. The view then shows it as a card at the end of the
conversation, with its options, a field for an own answer to each question, how long CodeV
can still answer, and one **Send**. The record of the same question in the transcript is not
drawn a second time. Keys, late answers and what is sent:
[pill-permission-approval-design.md](pill-permission-approval-design.md) § 4b.

Whoever is at the end of the conversation sees the card come; whoever reads further up, or
has text selected, gets a button "↓ Claude asks a question" instead of a jump. When the
session waits for something that cannot be answered here, a line above the reply box says why
and offers **To its terminal**.

## Reading a transcript of any size

Transcripts reach 100 MB, and a single line can be tens of MB (a large tool result,
an image). The renderer never sees the file: the main process reads it
(`src/cli/transcript-pages.ts`) and sends pages over IPC.

Diagram 1 — the three reads and the byte offsets that connect them. Each box is one
IPC call; the offsets are the only state the view keeps.

```
 file:  [0 ................................ start ......... end | partial line ]
                                              ^              ^
 ① transcript-open      reads backwards from the last complete line,
                         until 60 items or 16 MB  →  items, start, end
 ② transcript-earlier   (scrolled to the top) reads backwards from `start`
                         →  older items, a new `start`; repeat until atStart
 ③ transcript-tail      (every 1.5 s while open) reads forward from `end`
                         →  appended items, a new `end`
```

1. **Read from the end, a page at a time.** The first page is the last 60 items (or
   16 MB of file, whichever comes first). Scrolling to the top asks for the page that
   ends where the previous one started. Measured on a 68 MB transcript: the first page
   in 9 ms, every page under 20 ms, all 55 pages in 275 ms; on the largest transcript
   on the machine, 181 pages, none over 22 ms.
2. **Only complete lines.** A running session's last line can be half written. Every
   read stops at the last newline; the tail picks the line up once it is finished.
3. **A huge line is never parsed.** A line over 4 MB is not held in memory whole: the
   scanner keeps its first 64 KB and its length. A tool result that large shows as
   "(a 34.0 MB result, not shown)"; a message that large becomes a note.
4. **Results arrive separately.** A tool's result is written after its call, so the
   two can land in different pages. Pages carry results in a map keyed by the call's
   id, and the view joins them when it draws a tool line.
5. **The path is checked on every read.** The view passes back the path that
   `transcript-open` returned; main accepts only an absolute `.jsonl` path inside some
   account's `projects/` directory, so the IPC is not a read-any-file call.

Live sessions: while the view is open it polls the file every 1.5 s. When the size
has not changed, the cost is one `fstat`. New messages appear at the bottom; the view
follows them only if it was already scrolled to the bottom. If the file got shorter
(replaced), the view reloads from the end.

## Replying

The box at the bottom sends with `Enter` (`⇧Enter` for a new line). Everything is
decided in the main process by `deliverReply(target, text)` in
`src/session-reply.ts`. It returns `{ ok, via, message }`, and the view prints
`message` under the box. Other main-process code can import the same function; the remote page does (`src/remote-access/reply-adapter.ts`, with the same two confirmations as a second tap on the page — [docs/remote-access-design.md](remote-access-design.md) § Replying).

Replies to one session run one at a time, whoever sends them (the Sessions tab, paired
devices): the next one starts at ① after the one before it has finished, so the second
sees the state the first left. A text that was typed and not seen to arrive (⑤b) may still
be in the input box, so the next reply to that session first looks in the transcript once
more. When the text has arrived meanwhile, late or by an Enter pressed by hand, the same
words are not sent a second time, and other words go out as ever. When it has not, the
reply asks for confirmation (`leftover`) before adding to it. This record is kept in memory
only, so it is gone after CodeV restarts. Text deleted by hand in the terminal does not
clear it: the next reply then asks once without need.

Diagram 2 — how a reply finds its way. Each step can stop the send with a reason.

```
 ① text check ── control characters, empty, > 20,000 characters → refuse
       │
 ② running?  (ps ⨝ sessions/<pid>.json, live-sessions.ts)
       ├─ no  → ask "Resume with this message?" → ⑥
       ├─ 2+ processes with a tty → refuse (open the one you mean)
       └─ 1 process, tty ttysNNN
             │
 ③ status (hook file) ── working / needs-attention / unknown, or an idle the
       │                     transcript does not back → ask "Send anyway?" (confirmKey)
       │
 ④ which terminal owns ttysNNN?
       ├─ CodeV's Term tab (its pty has exactly that tty) → write to the pty
       ├─ iTerm2 / Ghostty / Terminal.app → AppleScript, tab matched by tty only
       ├─ cmux → `cmux tree --all` surface with tty=…, `cmux send`, `send-key enter`
       └─ anything else → refuse
             │
 ④b who has the keyboard of ttysNNN NOW? (`ps -t`, right before the write)
       └─ the session's process gone, stopped (Ctrl-Z) or not in the
          foreground group → refuse, nothing typed
 ④c the status of ③ NOW? (read again, right before the write)
       └─ a state the person did not confirm → ask again, nothing typed
             │
 ⑤ paste the text, then press Enter (④b and ④c again before Enter where it is a separate write)
```

③ **Waiting for input, and confirming exactly what was seen.** Only `idle` is sent
without asking, and only when the transcript agrees: its last assistant record ended
the turn (`stop_reason: end_turn`) and no user or assistant record is newer than the
status file's timestamp, with 2 s of slack (`isIdleBacked`). A turn Claude Code starts
by itself — a background task's notification, a scheduled wake-up — does not run the
prompt hook, so the status can stay `idle` while that turn, and maybe a permission
dialog, is open. The comparison is with the last *spoken* record, not the file's
modification time: Claude Code appends bookkeeping records (summaries, metadata) long
after a turn ends. Measured on 48 idle sessions: 47 had `end_turn` with the last spoken
record at most 0.9 s after the status timestamp; one ended on `stop_sequence` and is
asked about. Every other case is refused with `via: confirm-busy` and a `confirmKey`
naming the state — `working`, `needs-attention`, `unknown` or `idle-unverified`, plus
`+command` when the caller asks to confirm command text (below). The view's "Send
anyway" sends the same text again with `confirmBusy: <that key>`, and that covers only
that state: if the session moved from `working` to `needs-attention` in between, the
answer is a new `confirm-busy` ("The session changed since you confirmed"), never a
typed Enter that picks a permission prompt's default. A session that became a backed
`idle` meanwhile needs no confirmation at all.

④b **Who has the keyboard.** Typing goes to the terminal's foreground process group,
not to the process CodeV looked up. When claude is suspended (Ctrl-Z, state `T`) or
has just exited, the shell is in the foreground, and the status file still says
whatever it said last — so without this check a reply would be pasted into the shell
and the Enter would run it, every line. Right before writing, `ps -t <tty> -o
pid=,stat=,tpgid=,pgid=,comm=` must show the session's pid on the tty, not stopped, with
its process group equal to the terminal's foreground group (`tty-foreground.ts`;
measured in a real pty: after Ctrl-Z the job reads `T` and `tpgid` is the shell's).
Where the paste and the Enter are two writes (the Term tab, cmux, iTerm2 and Ghostty,
whose paste and Enter are two AppleScripts, each finding the tab by the exact tty), it is
read again before the Enter; if the terminal changed hands in between, the Enter is not
pressed and the message says the text was pasted. Terminal.app's `do script` writes the
text and the Return together, so there the check runs just before `osascript` (the
script takes about 0.1–0.3 s; a claude that exits inside that window is not caught). A `ps` that
fails counts as "no".

③b **What the session says itself.** The hooks do not know every dialog. At a sandbox
request, or when a tool draws its own question (computer use), the status file still
says `working`; at `/model` or `/config` it says `idle`. Claude Code's registration of
the process (`sessions/<pid>.json`) says `waiting` at each of them, so it is read beside
the status file, and `waiting` counts as `needs-attention`. Its other words are not
used: about a turn the hooks know more. The same file names the session that the process
runs. After `/clear`, `/resume` or `/branch` that is another one, and nothing is sent
(`other-session`). Without such a file the hooks decide alone, as before. A file
that could be read a moment ago and cannot now counts as an unknown state. Measured with
2.1.358: `/config` and `/model` say `waiting` while they are open, with a new
`statusUpdatedAt` each, and `idle` when they are closed; `/clear` changes the id.

**After `←`.** One `←` at an empty prompt moves the session to the background, and its tab
shows the list of agents, with a field that starts a **new** session. The file still names
the old id and says `idle`; only `parkedJobId` is new. It stays there after `Esc` or `↩` in
the list too, and rightly: the tab shows the talk again, but as the background session,
which has another id (measured with 2.1.358). So with that field nothing is typed for the
old id, whatever the tab shows, and the message names the job. The field is not documented;
without it (another version), only the look after the Enter would notice.

**One yes, one prompt.** The `confirmKey` of `needs-attention` holds the time since when
the session waits (`needs-attention+at-<ms>`; `statusUpdatedAt`, else the hook's time).
A yes given for the prompt on screen does not answer the one that took its place.

**One id, two accounts.** A row can be older than the account its session runs in now, so
the text follows the process. But when the account of the row has a transcript of its own
under the id, the running one is another session: CodeV asks (`to-<account>` in the key).
In the background without a viewer it refuses: the hidden `claude --resume` goes by the id.

④c **The state, once more.** Finding the terminal and the pause between the paste and the
Enter take long enough for a permission prompt to open. So with each ④b check the state of
③ is read again. A state the person did not confirm stops the send: before the paste as a
new `confirm-busy`, after it as `pasted-not-sent` — the text stays in the prompt, the Enter
is not pressed, and the message says why. Terminal.app has only the check before its one
write. A prompt that opens in the last moment, after the check, is still not caught.

**No answer is not a no.** An AppleScript or `cmux` that takes too long is stopped, and it
may have typed the text all the same. So the text counts as unsent in the box from just
before the write until the transcript shows it (or until the script says that it found no tab): the
message says that the text may have arrived, and the next reply asks first.

**The Term tab can be respawned.** A reply to CodeV's own Term tab is bound to the pty that
was looked up in ④, not to its tty name (the system reuses those). If the tab was closed or
restarted since, the write is refused; a refused Enter is reported as `pasted-not-sent`.

**Command text.** A caller can set `confirmCommands`: then text starting with `!` or `/`
(after leading blanks) — a shell command or a slash command to Claude Code, not a
message — also needs a confirmation (`command`). The remote page sets it; the Sessions
tab does not, since the person is at the Mac.

**cmux surfaces.** A surface's title is set by whatever runs in it (an OSC escape) and
is printed before its `tty=` field, so `cmux tree` lines are read by one parser
(`src/cmux-tree.ts`, also used to switch to a session): the node kind and id come from
the start of the line only, and `tty=` only from the text after the title's closing
(last) quote. A title that says `tty=/dev/ttys005` cannot route a reply there.

⑤ **Paste, then Enter.** The text goes in as a bracketed paste (`ESC[200~ … ESC[201~`),
so a newline inside it is a newline in Claude Code's prompt, not a submit; Enter (`\r`)
follows as a separate write 150–200 ms later. A single write of `text\r` risks being
taken as one paste, with the Enter inside it.

Claude Code marks a paste of three or more line ends, or of more than about 800
characters, as `<pasted_content>`, and tells Claude that such text comes from somewhere
else, so instructions in it count only where the person's own message asks for them. What
the person typed in a CodeV box is their own message, so it goes in as several small pastes
in a row, which are recorded as typed (`pasteParts`). A log or a web page they pasted into
the box is not, and has to keep the mark it would get in the terminal.

The boxes therefore follow every edit (`src/written-text.ts`): what adds three line ends or
more than 400 characters in one edit was not typed, whether it is a paste, a drop or an
undo that brings one back. Such a part follows the later edits: words typed inside it
belong to it, words beside it do not. The reply names the parts (`ReplyTarget.foreign`),
and each goes in as one paste. (A first version remembered the pasted strings and looked
for them in the text. It lost blocks that were edited line by line, and marked typed words
that repeated 16 characters of a paste, such as a path.)

When in doubt the whole text is one paste: a caller that says nothing, a box whose text is
not the recorded one, parts that do not fit the text, more than 60 pieces. The phone page
follows the same rule but says only "typed throughout" or nothing. A resume with the text
as its first prompt, and a background session, get it as an argument, and never had a mark.
Per terminal:

| Where | How the text goes in | How Enter goes in | Multi-line |
|---|---|---|---|
| CodeV Term tab | pty write of the bracketed paste | pty write `\r` | yes |
| iTerm2 | `write text … newline no` (bytes pass through, ESC included) | `write text "" newline yes` → `\r` | yes |
| Ghostty | `input text … to term` (a paste; Ghostty brackets it itself) | `send key "enter"` → `\r` | yes |
| Terminal.app | `do script` of the bracketed paste | `do script` always appends `\r` in the same write | yes |
| cmux | `cmux send -- <text>` | `cmux send-key enter` | no: `send` turns `\n`, `\r`, `\t` into keys, so text with a newline or a backslash is refused |

⑤b **Sent is what the transcript shows** (`src/reply-arrival.ts`). An Enter that was pressed
proves nothing. In the transcript view (`⌃O`) the text and the Enter are thrown away, in a
search or a menu the text stays in the input box, and behind a lone `!` it runs as a shell
command; neither the registration nor the hooks know any of these. A message that did arrive
is in the transcript 0.1 to 0.5 s after the Enter, in a running turn as a queued one
(measured with 2.1.358). So every reply waits for it, 15 s at most, longer on a busy Mac and
never over a minute, and only then the answer is `ok`:

| The transcript | The answer | The draft |
|---|---|---|
| shows the message | sent; with what stood in the input box and went out in front of it (`wentAlong`) | goes |
| shows it as a shell command | `ran-in-shell` | stays |
| was read to its end, and has it not | `not-seen`: look at the tab | stays |
| cannot be read, is nowhere, or has another message since | `cannot-tell`, and why | stays |

None of the last three is called "not sent", and none invites a second sending: the next
`↩` looks first (above). A slash command often leaves no trace. For one, four seconds are
enough, and what it did counts as well: another session in the tab (`/clear`) or a dialog
(`/config`). A reply that ends with a backslash gets a space behind it, since Claude Code
takes `\` and Enter for a line break.

The same rule holds for a resume (⑥; 45 s, since Claude Code starts first), for a background
session (`src/background-reply.ts`, which always worked this way, and also makes sure that a
background process still holds the session: one that ended meanwhile has the message in its
transcript too, and nobody to answer it, `background-ended`) and for messages that the
app sends at a set time ([session-send-design.md](session-send-design.md) § 11). All reply
boxes, **Reply to several**, the cards of decide mode and the phone page get it from the one
`deliverReply`. `codev session send` in a terminal still says only that the message was
written to the session's inbox.

⑥ **Resume with this message.** A session that is not running is resumed in the
terminal set in Settings → Sessions, with the reply as its first prompt:
`claude --resume <id> '<text>'`. The command comes from the same resume-command
builder every other resume uses (account, `CLAUDE_CONFIG_DIR`, memory redirect). The
text never goes into an AppleScript or shell string of the launcher: the whole line is
written to a script in a new private temp directory, and the terminal is given only
`bash '<that script>'`. The script deletes its directory, then resumes. With VS Code as
the session terminal this is refused. With CodeV's Term tab, it is refused while a
`claude` already runs there (the reply must not interrupt it), and unless the tab's own
shell holds the foreground (④b's check, on the shell's pid) — an editor, a REPL or ssh
in the foreground would otherwise receive the `sh '…'` line.

### Quick reply from the list (`r`)

The same reply, without opening the view: `r` on a Sessions row (or **Reply here** in
its right-click menu) opens a one-line box under that row (`QuickReply`,
`src/reply-sender-ui.tsx`). It is not a second send path. Both boxes use one hook,
`useReplySender`, which calls `deliverReply` and turns the three refusals a person can
answer — `confirm-busy`, `confirm-resume`, `background` — into the same second button
(`replyStep` in `src/reply-sender.ts`). So the rules above hold unchanged: the state
checks before the paste and the Enter, one reply at a time per session, the foreground
check, the confirmation that covers one state only. Where the text goes is decided only
in main (`planLiveReply`): a background session goes to its attach viewer's tty when one
is open, and is refused with "attach it" when none is. A future route for a background
session with no viewer belongs there, and both boxes get it without a change. The box
takes only a target (session id, project, account, title), so it can move into a side
panel as it is. Drafts are shared with the view (`reply-drafts.ts`).

When `r` opens the box rather than typing an `r` (`quickReplyKeyOpens`): the search box
is empty, a row is selected **by the keyboard** — a row under a resting mouse pointer or
one a click selected does not count, or the first letter of a search would open a box —
the row is a session
that can be replied to (not a process without a session id, not an expired session), and
no modifier or input-method composition is active. In the box, every key stays in the
box (Tab does not switch tabs, ⌘D does not pin); `Enter` sends, `⇧Enter` / `⌥Enter` is a
new line, `Esc` first dismisses a pending question, then closes the box and returns focus
to the search box; an input method's Esc and Enter stay with the input method (`isImeKey`: `isComposing`,
or `keyCode` 229 — the command palette's rule). After a
send, both boxes clear only the text that was sent (`textAfterSent`): what was typed
while it was on its way stays, in the box and in the draft. A row counts as picked by
the keyboard while the index ↑↓ / PageUp / PageDown chose is still the selection; any
other change of selection (a hover, a click on a header, a search, a fold) clears that. The box closes when its row leaves the list (a search, a fold, a
refresh).

## Memory changes (memsaga)

[memsaga](https://github.com/grimmerk/memsaga) is a separate tool. On every turn it
copies Claude Code's memory files, `CLAUDE.md` and skills into a git repository it
calls the *data repository*, one commit per turn. Each commit message carries the
session that made it, as a line of its own: `Session: <session id>` (memsaga's
README, "Commit messages"). This is the first place CodeV reads memsaga's data.

When the data repository exists and has commits for the session, the view shows two
tabs under its header: **Conversation** and **Memory changes (N)**. The second lists
those commits, newest first: the time, how many files, and each file as `A` / `M` /
`D` and its path in the data repository (for example
`claude/memory/<project>/notes.md`). Click a commit to see its diff, as plain text
with `+` / `-` lines colored. **↻** reads the list again; it is also read again when
the tab is clicked, and at most every 20 seconds while new messages arrive (a turn
that ended may have changed memory). The tab is hidden when there is no data
repository, and for a session memsaga recorded nothing for. `codev session show`
reports the same number as `memoryChanges` (the third row of the table below).

**Finding the data repository** (`findDataRepo`, `src/cli/memsaga-changes.ts`) —
memsaga's own order, without running memsaga (an app opened from Finder has no
`~/.cargo/bin` on its `PATH`, and reading a file costs a few `stat` calls):

1. `MEMSAGA_REPO`, if set;
2. else `repo = "…"` in memsaga's config file — `MEMSAGA_CONFIG`, else
   `~/.config/memsaga/config.toml`;
3. else a `memories` folder in `~/git`, `~/code`, `~/src`, `~/Projects`, `~/dev` or
   the home directory.

The result must be a data repository by memsaga's own test (`.git/memsaga/` exists,
or a fresh clone's `paths.json` and `.gitattributes` line). A folder that is merely
called `memories` is not one, and then the feature stays hidden.

**One git command per question**, each with no shell, a timeout and an output cap:

| Question | Command (after `git -C <repo>`) | Limits |
|---|---|---|
| The session's commits | `log --grep '^Session: <id>$' --name-status --no-renames` | 300 commits, 200 files each, 4 MB, 5 s |
| One commit's diff | `log --no-walk --grep '^Session: <id>$' --patch <sha>` | 256 KB (then "diff cut"), 5 s |
| Counts for `session show` | `log -E --grep '^Session: (<id>\|<id>…)$' --format=%b`, one call for every match | 3 s |

- The session id is checked against the UUID pattern before it goes into a pattern,
  and a commit id against 40 or 64 hex characters.
- The diff call repeats the session's grep and names one commit (`--no-walk`), so a
  commit of another session returns nothing: the IPC cannot show an arbitrary commit.
- Every `GIT_*` variable is removed from git's environment (a `GIT_DIR` exported by
  the shell that launched CodeV would point `-C` at another repository), optional
  locks are off, and external diff drivers and textconv are off.
- Nothing is logged. These are private files: the output, paths from it and git's
  stderr never reach a log; a failure becomes "git log failed" or "timed out", shown
  in the tab.

Measured on a data repository of 8,037 commits (438 MB `.git`): the list for a session
with 12 commits takes 0.23 s; for the session with the most commits (956), the list
stops at 300 and takes 0.70 s through the IPC, and its count 0.33 s. Verified in a
test instance (`CODEV_INSTANCE`) against that repository, read-only: the tab showed the
same count as `git log`, a commit's diff opened, and the IPC returned null for a
non-UUID id, for `HEAD` and for a commit of another session.

## Safety rules

- **Exact tty or nothing.** The terminal tab is found by the process's tty and by
  nothing else. Title and directory matching are fine for bringing a tab forward
  (`terminal-switch.ts`), not for typing into one: a wrong guess types into another
  session or into a shell. A session in a terminal that cannot be matched this way
  (a Ghostty build without `tty`, tmux inside a terminal, VS Code) is refused with the
  reason.
- **Ask twice when the session is not waiting for input.** Status `working`,
  `needs-attention` — a permission prompt may be open, and typed text could answer
  it — no status at all, or an `idle` the transcript does not back: the first send
  stops with a message that names the risk, and a **Send anyway** button sends it.
  The status is read again in main at that moment, not taken from the list, and the
  confirmation covers only the state it was shown for (§ Replying ③).
- **Type only into the session's own foreground.** Right before typing, `ps -t` must
  show the session's process on its tty, running, in the foreground group; a
  suspended or exited claude leaves a shell there (§ Replying ④b).
- **Ask twice before resuming.** A stopped session is never resumed by a plain send.
- **No keys disguised as text.** Control characters other than newline and tab are
  refused: an ESC could end the bracketed paste early, a Ctrl-C would interrupt the
  session.
- **AppleScript strings are built, not pasted.** The text becomes double-quoted pieces
  (backslash and quote escaped) joined by `(character id N)` for newline, tab and ESC.
  Not `linefeed` / `tab`: inside `tell application "Ghostty"`, `tab` is Ghostty's tab
  class and becomes the word "tab" (seen in the byte capture). A test evaluates the
  built expression in `osascript` for hostile inputs (`" & (do shell script "…") & "`,
  trailing backslashes) and checks that it equals the input and that nothing ran.
- **What is already typed goes with it.** The reply is pasted into whatever is in the
  session's prompt box. If something was half typed there, it is sent too. The view
  says so under the box.

## What was verified, and how

- **Unit tests** (`src/cli/transcript-pages.test.ts`, `src/session-reply.test.ts`): paging
  across chunk boundaries equals one forward read; a half-written last line; a line
  over the 4 MB limit; the text check; AppleScript escaping, evaluated by `osascript`;
  the reply scripts compile with hostile text in them; routing decisions; the
  send order of every path with fake dependencies.
- **The pty path through a real pseudo-terminal**: a test writes the bytes
  `deliverReply` produces into a pty whose reader is in raw mode with bracketed paste
  on, and checks it got one paste, then a separate `\r`.
- **The AppleScript paths in the real apps (2026-12-10)**: for iTerm2 3.7.9, Ghostty
  (tip build 18371) and Terminal.app, a throwaway window ran a raw byte recorder
  instead of `claude`, the generated reply script was run against its tty, and the
  recorded bytes were the bracketed paste followed by `\r` (in Terminal.app, in the
  same write). The injection text stayed text.
- **Not verified live**: typing into a real Claude Code session (no real session was
  used), and the cmux path (cmux was not running; unit tests only). The byte capture
  above predates splitting the iTerm2 and Ghostty scripts into a paste script and an
  Enter script with a foreground check between them: the two scripts and the gap
  between them have unit tests and compile, but were not run in the real apps.
- **Real transcripts**: paging backwards over two of the largest transcripts on the
  machine gave exactly the items of one forward read (3,297 and 10,804 items).

## Files

- `src/cli/transcript-pages.ts` — pages, tail, oversized lines, the path check.
- `src/session-reply.ts` — `deliverReply`, the text check, the scripts, routing.
- `src/session-reply-deps.ts` — the real dependencies (`ps` join, hook statuses,
  terminal detection, osascript, cmux), installed by `main.ts`.
- `src/claude-session-utility.ts` — `resumeSessionWithPrompt`.
- `src/session-conversation-ui.tsx` — the view.
- `src/reply-sender-ui.tsx` — `useReplySender` (shared by the view and the quick reply), `QuickReply`.
- `src/reply-sender.ts` — `replyStep`, the quick reply's keys (`quickReplyKeyOpens`, `quickReplyKey`).
- `src/session-identity-ui.tsx` — opens it (`⌘O`, the right-click menu).
- `src/cli/memsaga-changes.ts` — the data repository, the session's commits, a
  commit's diff, the counts. In `src/cli/` because the CLI uses it too, and the app
  compiles the CLI with `tsc` into one flat folder.
