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

## What it never does

It never sends. The reply goes out with `↩` as before, through the one reply path (`useReplySender`), and an unsent draft is kept per session as before.

## Files

| File | What |
| --- | --- |
| `src/quote-reply/quote-draft.ts` | The form of a quote and of the list; pure |
| `src/quote-reply/selection.ts` | Selected text as a quote |
| `src/quote-reply/reply-box.ts` | One undoable edit of the box |
| `src/quote-reply/QuoteLayer.tsx` | The button and the key |
