# One at a time: deciding from cards

*Waiting for you* lists the sessions that ask something ([`session-waiting-design.md`](session-waiting-design.md) § 10). Answering them meant for each one: open it, find the question, answer, go back, find the next. This mode takes the going back and forth out: a card, an answer, the next card.

Opened by **One at a time** in that list, `a` on a row of it (from that row on), or `>` *Answer the open questions one at a time*. Never by itself.

## The card

| Part | From |
| --- | --- |
| `3 of 7`, a dot per session (answered, on its way, later, put away) | `src/decide/decide-queue.ts` |
| Title, account, project, branch, PR, since when it waits, your last message | the session's row |
| The conversation, open where its last reply begins | `SessionConversation`, as in `⌘O` and the side panel |
| What it asks, always unfolded | [`quote-reply-design.md`](quote-reply-design.md), "Open questions"; when that finds nothing exact, the question of the list |
| The reply box, with the focus | the same one: drafts, quotes, pictures, `⌘Z` |

Nothing here decides what a question is, and nothing here sends: both are the parts that exist.

**Keys.** `⌘1` to `⌘9` take a question into the reply; a question with choices has its choices numbered instead, because one of them is the answer. `↩` sends. `⌘]` leaves the card for later, `⌘[` goes back, `⌘D` puts it away as `d` does in the list, `Esc` leaves. All of them work while you type; a plain digit is text, since a reply often begins with `1.`.

## The next card comes at once

A reply typed into a terminal takes part of a second, one to a background session many. The card does not wait: `↩` hands the reply to the one send path (`useReplySender`) and shows the next session. The header says *Sending to …*, then *✓ Sent to …*. A refusal comes back as a line with the reason and **Go back**; the text is still in that session's box. When the cards are closed by then, the line stands at the foot of the window until it is dismissed, also when the window was hidden meanwhile.

It does wait when the answer is likely to be a question: the session does not run (a reply would resume it), or its reply came back once before.

Speed must not send a word to the wrong place, so:

- **A `↩` belongs to the card on which something was done.** On a new card `↩` does nothing until another key, a click or some text came. A double `↩` can therefore not send a draft that was kept there, and in the first 0.6 s it does not press a button either. A held `↩` counts only once.
- **`↩` asks once when the session went on.** Before sending, the end of the transcript is read again (the view polls, and not while the window is hidden). If you wrote to the session after it asked, in its terminal or on the phone, or if it went on by itself while the card was open, or the list no longer has it, a line says so, with **Send anyway**. It also asks when the transcript could not be read within two seconds. **Resume with this message** goes the same way. At a prompt nothing is sent, by Claude Code's own word on its state, which does not need CodeV's hooks. A second `↩` within 0.6 s is not taken for the answer. The card cannot be left while this is looked at, normally for some milliseconds: a reply that was asked for is sent, or the card says why not. **Cancel**, and going on writing, end the look, and nothing is sent.

## Keeping up with the list

The list goes on being read while you decide (when a session's status changes, at least 10 s apart). `follow` keeps the queue in step:

- What you are looking at is never replaced. When it is over, the card says so. While an account does not answer, nothing is called over.
- A new question of the same session takes the place of the old one on its card, unless that was answered: then it is a new card.
- New sessions come last. After the last card they are offered, not shown. New is what the list did not have at the start, folded or hidden by the search: neither unfolding nor another search changes a round.

## Permission prompts

They are shown, with **Open the session**, and the reply box is off: text typed into a prompt could press its buttons. A card that turns into a prompt while you type goes the same way, and its button does not take the focus then. A **question with options** that CodeV was asked about is the exception: its options stand at the end of the card's conversation and are answered there, `⌘1` to `⌘9` and `⌘↩`, and the next card comes ([`pill-permission-approval-design.md`](pill-permission-approval-design.md) § 4b). Allow and Deny stay in the notch pill and in the terminal. Usage limits are left out; they ask for nothing but time.

## Not done

- **Two accounts with one session id.** Drafts and replies on their way are kept by session id. The second of the two is shown with its box off, until the first is answered. And a card's reply goes only to a process of its own account (`exactAccount`); elsewhere a reply follows the process, because a session can have moved to another account since its row was made. A session of such a pair that does not run is resumed in the account that the history names for the id, which can be the other one.
- **What changed since your last message** (commits, tests, pull requests) belongs under *You last wrote* in the header. *Since you were away* finds these facts; it is a separate change.
- **To…** (text to another session) is not offered on a card: it would leave the round.
