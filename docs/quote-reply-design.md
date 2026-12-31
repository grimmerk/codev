# Quote and answer

Many replies to a session quote it: a sentence is copied out of the terminal, quotation marks are typed around it, the answer goes behind, and so on down the message. The conversation view (`⌘O`) and the side panel do that part: select text, press `q`, type the answer.

## What is written

One quote stands alone. From the second on it is a numbered list without blank lines, and the first quote gets its number at that moment:

```
"the old flag stays for a week" two weeks, please
```

```
1. "the old flag stays for a week" two weeks, please
2. "Shall I open the PR now?" yes
```

This is how people type it by hand in a terminal. Markdown's `>` was not taken: it needs a line of its own for every quote, and the answer ends up a paragraph away from what it answers.

| Case | What happens |
| --- | --- |
| The draft holds a list already | The next number, with the mark the list uses (`4)`, `4、`) |
| The draft holds one line of your own | It becomes item 1 |
| The draft holds a longer text | It stays as it is, the list starts under it |
| Indented points under an answer | They do not count |
| The quote is itself a numbered list | Its numbers do not count (`withoutQuotedLines`). A quotation mark inside such a quote ends it for this rule, and the next number can then be too high |
| Several paragraphs | One line each, without blank lines |
| Code | Line breaks and indentation stay, without what all lines share |
| Table cells | ` \| ` between them |
| A selection over several messages | What was said, one line under the other: no names, times or tool calls. A question with choices counts as said |
| A selection inside one tool call or note | As it is |
| More than 4,000 characters | Nothing, and a word about it. Putting a whole conversation into the box takes seconds |

Nothing is renumbered but the first quote, and nothing you typed is changed.

## Selecting

- `q` works while text in the conversation is selected and no field has the focus. Selecting with the mouse takes the focus out of the reply box, so no letter you type can be taken for it. With a keyboard layout without Latin letters the physical key counts.
- The **Quote** button stands at the end of the selection, never while the mouse button is down, and goes when the selection is gone or scrolled out of sight.
- While text is selected the view does not follow new messages: it would move away under the pointer. It goes on with the next message after that.
- A reply that is sent meanwhile leaves the selection, the place and the focus alone. A quote added while a reply is on its way stands under it in the box and is the next reply: when the first has arrived, only the new part is left (`textAfterSent`).
- When the window is opened with its shortcut or icon, text left selected in the side panel is let go. What is typed next is a search, and one that begins with `q` would quote the old selection and end up in a session.
- When you leave the window and come back to it another way (`⌘-Tab`, a click), text selected in the side panel stays selected, so that it can still be copied. The button goes, and a letter typed then begins a search all the same (`left-behind.ts`). After a press in the conversation `q` and `t` are its keys again. In the full view (`⌘O`) nothing changes: no search is typed there.
- Not while a menu, a dialog or the palette is open over the conversation.

## Whose words they are

Claude Code marks longer pasted text, so that instructions in it are not taken for the person's ([`session-detail-view-design.md`](session-detail-view-design.md), "Paste, then Enter"). The words of the session itself need no such mark when you quote them back, and a reply with several quotes would always have it. So a quote goes in as typed text only when the session said it. A longer quote of a tool's output, of another session's message or of one of your own messages (which can hold a pasted web page) is a foreign part of the draft like a paste (`withQuotes`), and keeps the mark.

## To another session

**To…** beside **Quote**, or `t`, takes the selected text to another session. It opens a list of sessions (search by title, folder or account; the last ones chosen first, then the running ones), and `↩` puts the text into *that* session's reply draft and goes there, in the side panel or in `⌘O`, wherever you were:

```
From the "Widget importer" session: "the old flag stays for a week" 
```

The cursor stands behind it for your own words. Nothing is sent. It is an item like a quote: with something in the draft already it becomes the next number.

- **By title**, because that is the name by which one session finds another, and the way people write it by hand (`the "…" session`).
- **Between two accounts** the list says so on the row you are on, and a line over the reply box names both until the reply is sent or emptied. It warns and does not stop you.
- **The words are another session's**, so a longer text keeps Claude Code's mark, as above.
- At most 12,000 characters.

## A picture

Paste a picture into a reply box, or drop files on it: the reply names the file, `Image: /path/to/it.png `, and Claude opens it. A terminal takes text only, so there is nothing else to send. It works in `⌘O`, the side panel and the reply under a row; not in **Reply to several**.

- **A file** (dropped, or copied in the Finder) is named where it is. CodeV does not read or copy it, so macOS has no reason to ask about the Desktop folder. Any other kind of file can be dropped too: `File: /path/to/build.log `. In Menu Bar mode the window hides when you go to the Finder, so there it is copy and paste.
- **A picture without a lasting file** is saved first: one that is only on the clipboard (a screenshot with `⌃`, "Copy image" in a browser), or one that macOS keeps in a folder it clears (`/var/folders/…`, as for the thumbnail of a new screenshot). It goes to `~/.config/codev/reply-images/2026-12-25-114503.png`, readable by you alone. PNG, JPEG, GIF and WebP, at most 30 MB. Pictures older than 30 days, as long as Claude Code keeps a transcript by default, are removed when the next one is saved. Until it is saved, a few milliseconds, the reply cannot be sent.
- **Text wins.** Cells of a spreadsheet or a paragraph from an office program come with a picture of themselves; such a paste stays text.
- **The path is pasted in two pieces**, `…/shot.pn` and `g`. Claude Code looks for paths of pictures in every paste, for files dropped on the terminal. With one on a line of its own the paste is handled later, an Enter that follows is lost, and the reply stays in the terminal's box (measured with 2.1.358). Cut in two, it is text, and Enter sends it. This holds for every typed path of a picture (`typedParts` in `src/session-reply.ts`). A long text that was pasted into the reply goes in whole, to keep its mark, so there it can still happen; CodeV then says that the session has not shown the reply, and the draft stays.
- Names with spaces and Chinese, and the special space in macOS's own "Screenshot … AM.png", were read correctly. A name with a line break is refused.
- Claude opens the file with its Read tool, so a session that asks before reading outside its project asks here too.

Not built: a key for "the newest screenshot". CodeV would have to read the Desktop folder, and macOS asks the person for that.

## Undo

A quote is one step of the box's own undo, also when it gives the first quote its number: `⌘Z` takes back the quote, a second one the answer before it. For that the text has to enter the box the way typing does (`document.execCommand('insertText')`); setting the value from React empties the undo history. The command is deprecated, and nothing has replaced it for a text field.

Giving the first quote its number replaces the draft from its first letter, so undoing it leaves the whole draft selected, and the next letter would replace it. The cursor is put at the end then (`afterUndo`).

## Open questions

A session asks something, then a background task ends or a wake-up fires, and its next turn only reports: the question is now somewhere above. The line over the reply box counts what was asked since your last message; a click lists it, each entry with **Quote** (`⌘1` to `⌘9` from the reply box while the list is open), and **Quote all** adds everything at once. `Tab` and `⇧Tab` go from one answer to the next. An entry that is in the reply has a ✓. The line is folded until you open it, stays as you left it, is not there without a question, and Settings → Sessions → **Open questions** turns it off.

**Which words ask** is decided by `findAsk` (`src/cli/asks-user.ts`), the rule of `codev session waiting`; there is no second one. `src/cli/open-questions.ts` only finds the pieces to ask it about:

| The message has | Entries |
| --- | --- |
| A title that asks for a decision ("## Waiting for you", "**等你決定**", "Please decide:") | Each item, table row or sub-heading in its section, whatever its words: the title says that they wait |
| A list with the message's own question in it, or a list in which every item asks | Each item that asks by itself, nested ones too |
| A question, or "choose one", at the end of a line, and a list right under it | The question, with the items as choices |
| Anything else | One entry, as in `codev session waiting` |

**Which turns count.** All since the last message of the *user*. `codev session waiting` stops at a message from another session too, because that may be the answer. Here such a message only marks what was asked before it: those entries are dimmed, are counted apart ("maybe answered"), and **Quote all** leaves them out. In a session that others report to, most questions would be gone otherwise.

**A loop asks the same thing turn after turn.** Three rules keep the list short, all between turns and never inside one message:

- A question asked again in slightly other words is listed once, where it was asked last (letter pairs, 60% shared). Not when each names something the other does not: "folder A" and "folder B" are two questions.
- About the same pull request or issue number, much looser wording counts as the same question.
- A session's own list under a title that asks replaces everything before it, since that is its statement of what is open. A question with choices does not.

**What it gets wrong.** An item under a decision title can be a plain statement. Of two questions in ordinary paragraphs only the last is found. A question that became pointless in a later turn stays until you write. A question far above the end of a long message is not found (the last 1,500 characters count, as in `waiting`), and of a very long message only the end is read.

**Cost.** Read when a view opens and when something was said, not with each poll, and only when the file has grown. At most 8 MB back, half a megabyte at a time with other work between, because this runs in the app's main process (`src/open-questions-service.ts`).

## What it never does

It never sends. The reply goes out with `↩` as before, through the one reply path (`useReplySender`), and an unsent draft is kept per session as before.

## Files

| File | What |
| --- | --- |
| `src/quote-reply/quote-draft.ts` | The form of a quote and of the list; pure |
| `src/quote-reply/selection.ts` | Selected text as a quote |
| `src/quote-reply/left-behind.ts` | Text still selected from before the window was left |
| `src/quote-reply/reply-box.ts` | One undoable edit of the box |
| `src/quote-reply/QuoteLayer.tsx` | The button and the key |
| `src/cli/open-questions.ts` | What was asked, one entry per question; pure |
| `src/open-questions-service.ts` | Reads the transcript for it, in slices |
| `src/open-questions/` | The block, its state, its setting |
| `src/reply-images/` | Pictures and files in a reply: how they are named, where a pasted one is saved |
| `src/send-to/` | "To…": what is written, the picker, going there |
