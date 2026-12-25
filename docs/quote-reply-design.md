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
| The draft holds a list already | The next number, with the mark the list uses (`4)`) |
| The draft holds one line of your own | It becomes item 1 |
| The draft holds a longer text | It stays as it is, the list starts under it |
| Nested points under an answer | They do not count |
| The quote is itself a numbered list | Its numbers do not count: quotes of several lines are remembered and looked at as one line (`withoutQuotedLines`) |
| Several paragraphs | One line each, without blank lines |
| Code | Line breaks and indentation stay |
| Table cells | ` \| ` between them |
| A selection over two messages | What was said, without the names and times |

Nothing is renumbered but the first quote, and nothing you typed is changed.

## Selecting

- `q` works while text in the conversation is selected and no field has the focus. Selecting with the mouse takes the focus out of the reply box, so no letter you type can be taken for it. With a keyboard layout without Latin letters the physical key counts.
- The **Quote** button stands at the end of the selection, never while the mouse button is down, and goes when the selection is gone or scrolled out of sight.
- While text is selected the view does not follow new messages: it would move away under the pointer.

## Undo

A quote is one step of the box's own undo, also when it gives the first quote its number: `⌘Z` takes back the quote, a second one the answer before it. For that the text has to enter the box the way typing does (`document.execCommand('insertText')`); setting the value from React empties the undo history. The command is deprecated, and nothing has replaced it for a text field.

## Open questions

A session asks something, then a background task ends or a wake-up fires, and its next turn only reports: the question is now somewhere above. The line over the reply box counts what was asked since your last message; a click lists it, each entry with **Quote** (`⌘1` to `⌘9` from the reply box while the list is open), and **Quote all** adds everything at once. `Tab` and `⇧Tab` go from one answer to the next. An entry that is in the reply has a ✓. The line is folded until you open it, stays as you left it, is not there without a question, and Settings → Sessions → **Open questions** turns it off.

**Which words ask** is decided by `findAsk` (`src/cli/asks-user.ts`), the rule of `codev session waiting`; there is no second one. `src/cli/open-questions.ts` only finds the pieces to ask it about:

| The message has | Entries |
| --- | --- |
| A heading that asks for a decision, and a list or table right under it | Each item or row, whatever its words: the heading says that it waits |
| A list in which an item asks | Each item that asks by itself |
| A question at the end of a line, and a list right under it | The question, with the items as choices |
| Anything else | One entry, as in `codev session waiting` |

**Which turns count.** All since the last message of the *user*. `codev session waiting` stops at a message from another session too, because that may be the answer. Here such a message only marks what was asked before it: those entries are dimmed, are counted apart ("maybe answered"), and **Quote all** leaves them out. In a session that others report to, most questions would be gone otherwise.

**A loop asks the same thing turn after turn.** Two rules keep the list short: a question asked again in slightly other words is listed once, where it was asked last (letter pairs, 60% shared); and a session's own list under such a heading replaces everything before it, since that is its statement of what is open.

**What it gets wrong.** An item under a decision heading can be a plain statement. A question that became pointless in a later turn stays until you write. A question far above the end of a long message is not found (the last 1,500 characters count, as in `waiting`).

**Cost.** Read when a view opens and when something was said, not with each poll, and only when the file has grown. At most 8 MB back, half a megabyte at a time with other work between, because this runs in the app's main process (`src/open-questions-service.ts`).

## What it never does

It never sends. The reply goes out with `↩` as before, through the one reply path (`useReplySender`), and an unsent draft is kept per session as before.

## Files

| File | What |
| --- | --- |
| `src/quote-reply/quote-draft.ts` | The form of a quote and of the list; pure |
| `src/quote-reply/selection.ts` | Selected text as a quote |
| `src/quote-reply/reply-box.ts` | One undoable edit of the box |
| `src/quote-reply/QuoteLayer.tsx` | The button and the key |
| `src/cli/open-questions.ts` | What was asked, one entry per question; pure |
| `src/open-questions-service.ts` | Reads the transcript for it, in slices |
| `src/open-questions/` | The block, its state, its setting |
