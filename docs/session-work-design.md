# The work inside a session

**In short.** One session can have many agents and commands running in the background, and CodeV shows it as one row. Under the conversation of a session (`⌘O`, the side panel, the phone page) a quiet line now says what it has running and what it handed over: `▸ Work: 2 running, 9 finished` and `▸ Handed over: 4 · map.png`. Each part opens a list: what each agent and command is, since when it runs and what it did last, or when and how it ended; and the files, folders and links that the session's replies named as results, one click each. Everything is read from what Claude Code writes anyway. Nothing is asked of an agent, no model is called, nothing is stored.

## 1. Why

Somebody who lets one session start many others asks it the same three things again and again: *how far is it? where did you put it? does something wait?* For whole sessions CodeV answers that ("Waiting for you", "Since you were away"). For the work **inside** one it did not.

What was left out on purpose: no window of its own, no list that needs care, nothing that moves or blinks. The line is not there when there is nothing to say, both lists are closed until they are opened, and they stay as they were left.

## 2. What is shown

| Part | Words | From |
| --- | --- | --- |
| Runs | `since 02:38`, under it the last thing it did and when | its start; for an agent the last call in its own transcript, for a command the last line of its output file |
| Waits | `waits for work of its own · since 02:38` | an agent that stopped until something it started itself is done |
| Over | `finished 02:20`, `failed 02:20 · exit code 1`, `stopped 02:20 · by Claude` | the notice, or the call that stopped it |
| Not known | `its session closed before it ended · began 02:38` | nobody wrote an end, and the process that started it is gone |
| Handed over | name, the words beside it in the reply, the time of the reply | the replies of the session |

What runs stands first, the longest on top; then what ended, the newest first. Only the last day, but what still runs is never dropped by its age while CodeV has the session in view.

`⌥⌘1` to `⌥⌘9` open the first nine results while their list is open. (`⌘1` to `⌘9` quote the open questions.)

## 3. How a task is read (`src/cli/session-work.ts`)

```
① start   result of a call      status "async_launched" + agentId   → an agent
                                backgroundTaskId                    → a command
② again   result of SendMessage resumedAgentId                      → a new run of an agent
③ end     <task-notification>   task-id, status, summary            → finished, failed, stopped, or: it waits
④ stop    result of TaskStop    task_id                             → stopped; for a command no notice follows
```

- **A notice is written two or three times**: when it comes, as a `queue-operation`, and when the session reads it, as an `attachment` or a `user` record. In between the session can have sent the agent on again. So an end counts for the run whose call it names, and never for one that began after it.
- **"Is waiting on its own background work" has the status `completed`.** It is told from a real end by these words alone. If Claude Code changes them, such an agent is shown as finished until it goes on.
- An agent that waited and went on writes no notice about that. Its own transcript is newer than its last notice then, and that is what says it.
- **A forked session begins with a copy of another one's records.** What was started there has an output file under the other session's id. Its end is written there too, so what is still open is left out here.
- **Whether it still runs** is known only as long as the process lives that started it. After a restart of the session nobody writes the end any more: *its session closed before it ended*.

### What was measured

Over 14 days of real transcripts (Claude Code 2.1.35x, 2027-01-02, totals only):

| | |
| --- | --- |
| Agents a session started, no longer running | 1,314, of them 1,298 with an end that could be read |
| Commands a session started | 2,670, of them 2,669 with an end |
| The 17 without | open when their session's process ended; 15 of them waited for their own work |
| Agents that wrote anything after the notice of their end | 0 of 583 |
| A first look at one day | median 5 ms, 90 % under 35 ms, 1.2 s for the busiest day (a transcript of 193 MB), in slices |

A notice names the call of its run in two of three cases. For the others the time decides.

## 4. What counts as handed over (`src/cli/handed-over.ts`)

This part is a **guess**: a reply does not say "this is a result". The rules come from reading real replies.

- **Only replies that end a turn.** What a session says between two tool calls names temporary files.
- **A path counts when it is written in full** (`/…` or `~/…`) and something is there. A short one, `src/main.ts` or `README.md`, is mostly part of an explanation, and can mean another file of that name.
- **Not a result**: the home folder and the folders right in it, a program's own folders (`~/.tool/logs`), an installed program, a whole repository that is older than a day.
- **Links: only pages made for the person.** Most links in a reply are references. What counts is an artifact on claude.ai, a page of this Mac (`http://localhost:…`) while something answers there, and a pull request that this session or one of its agents **made**, as Claude Code recorded it (`gitOperation`, `created`).

Judged by hand on 64 things from replies that the rules had not been made with: 55 were results, or documents that the reply pointed to. Files were right in 47 of 49 cases. Folders are the weak part, about half: a reply also names a folder to say where something lies.

Left out: other links (a deployed site, a release), and files that only an agent's report names.

## 5. Opening it

Opening a file is an action on somebody's Mac, and the name of the file came out of a transcript. So:

- Only on a click or the key, and only what is in the list that the main process made itself: the window sends a name back, not a path to open.
- **Documents, pictures, films, sound and plain folders are opened. Everything else is shown in the Finder**, with the file selected: programs, scripts, a file that may be executed whatever its name, a folder that is a program (`.app`, or one with `Contents` in it), and any kind that is not on the list of documents. A link is judged by the file behind it as well.
- It is looked at again at the moment of the click. What went away in between says so.

## 6. Reading it again and again (`src/session-work-service.ts`)

The view asks every 3 seconds while it is on screen. The first look goes back one day from the end, 2 MB at a time, and lets other work of the main process go between two slices; at most 96 MB, and the list says when that was not enough. After that only what was added is read, by the rule of `src/transcript-mark.ts`: an offset is valid only for the text that was read. A file that did not change is not opened a second time. What a task did last is read only while the list is open.

## 7. On the phone

The same list, folded, under the messages. What must not leave the Mac stays out, as everywhere on that page: what a command printed, the paths of files, pages of this Mac. Links open in the phone's browser.

## 8. Not done

- **All sessions at once** (a command of the palette, "what runs anywhere"). The reader would do it; what is missing is a place that is no new list.
- **The work of an agent's agents.** The agent says "waits for work of its own", its last step says for what.
- Watchers (`Monitor`), loops and scheduled prompts: they are no work that ends.
- Codex threads.

## Files

| File | What it has |
| --- | --- |
| `src/cli/session-work.ts` | what a record says about the work, and the state of each task (pure) |
| `src/cli/handed-over.ts` | what a reply names, what is a result, open or show (pure) |
| `src/session-work-service.ts` | reading the files, the last steps, opening |
| `src/transcript-mark.ts` | where a later read may go on (the same file as in the pull request that makes opening the window quick) |
| `src/session-work/` | the block, its words, and asking for it |
| `src/remote-access/phone-work.ts` | what of it a phone gets |
