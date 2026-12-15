# Orchestrator mode — design (draft)

Status: **design for review, nothing built beyond the primitives in §9.** Written 2026-12-10. Every decision marked **OPEN** in §12 is the owner's to make.

## Contents

1. [Summary](#1-summary)
2. [Sessions, not sub-agents](#2-sessions-not-sub-agents)
3. [Glossary](#3-glossary)
4. [Levels: who owns what](#4-levels-who-owns-what) — **Diagram A**: the levels and who owns each
   - [4b. Principles the orchestrator follows](#4b-principles-the-orchestrator-follows)
5. [Architecture](#5-architecture) — **Diagram B**: the parts and how they talk
6. [The tick loop](#6-the-tick-loop) — **Diagram C**: one tick, step by step
7. [The ledger](#7-the-ledger)
8. [Safety rules and limits](#8-safety-rules-and-limits)
9. [What exists today, and how it maps](#9-what-exists-today-and-how-it-maps)
10. [Failure modes](#10-failure-modes)
11. [What CodeV's UI would show](#11-what-codevs-ui-would-show)
12. [Open decisions](#12-open-decisions)

How the diagrams relate: **A** says *who decides what* (the levels). **B** shows *which processes exist* and the channels between them. **C** is *one turn of the orchestrator's loop* inside B, and the place where A's consistency check runs.

## 1. Summary

You give one Claude Code session a goal. That session, the **orchestrator**, turns the goal into a plan, hands each step to a **worker session**, and watches all of them. It handles routine events itself: it collects results, starts the next step, and retries. It brings to you only what needs you: a decision that changes the goal or trades one principle against another, a permission prompt (always yours), or a worker stuck past its budget. Everything it knows is in a **ledger** file, so you can read the state at any time, CodeV can draw it, and a restarted orchestrator can resume.

`/codev ask` and `/codev waiting` (§9) are manual remote controls: you decide, and the session carries it out. Orchestrator mode is different: the orchestrator decides at the plan level, inside limits you set.

## 2. Sessions, not sub-agents

A Claude Code session can already start **sub-agents**. The orchestrator works one level above that: it coordinates full, independent Claude Code **sessions** as peers.

| | Sub-agent | Worker session (what the orchestrator directs) |
|---|---|---|
| Where it runs | Inside one session's process | Its own `claude` process |
| Visible to you | No: you see only the parent's summary | Yes: in CodeV's Sessions tab, in `claude attach`, and you can switch to it and type |
| Context window | Shares the parent's limits; it returns a summary | Its own, full size |
| Account | The parent's | Its own: main or ff (`CLAUDE_CONFIG_DIR`) |
| Memory and history | None of its own | Its project's auto-memory, transcript, and `/resume` |
| Lifetime | Dies with the parent | Survives the orchestrator; can be resumed later |
| How to reach it | Only the parent can | Anyone can: `SendMessage` to its `sendTo` socket |
| Can use sub-agents itself | No (normally) | Yes |

So the orchestrator's own jobs are things no single session can do:

- **Cross-session awareness.** Who works on what, who is waiting, who is idle with context that fits the next step.
- **Routing.** Carry a question from one session to the one that knows, and carry the answer back.
- **Placing work.** Hand a step to an **existing** session that already holds the context, or start a new one when none does. Reusing context is the main saving.
- **Escalating.** Bring you one summary instead of N sessions to check.

## 3. Glossary

| Term | Meaning |
|---|---|
| Orchestrator | The Claude Code session you gave the goal to. It owns the plan. |
| Worker | Any other Claude Code session the orchestrator directs: an existing one, or one it started. |
| Ledger | A JSON file holding the goal, the plan and every subtask's owner and state (§7). |
| Tick | One pass of the orchestrator's loop: look at the fleet, update the ledger, act, report (§6). |
| Brief | The message that hands a subtask to a worker. It always carries the commander's intent. |
| Commander's intent | The goal and principles, written so a worker can choose its own next step without asking. |
| `sendTo` | A running session's messaging address, `uds:<socket>`, from `codev session list/show`. Works across accounts. |
| Waiting | A session that asked for you: a permission prompt or a question (CodeV's hook writes `needs-attention`). |
| Escalation | Something the orchestrator brings to you instead of deciding itself. |

## 4. Levels: who owns what

Work has levels. Intent and weights flow **down**; evidence and surprises flow **up**, and the level above is re-read in their light. Adjacent levels must agree: every item names the item one level up that it serves.

```
Diagram A — levels and owners

 L1  GOAL + PRINCIPLES          owner: you
     "what, and what matters"   trade-offs between principles: you
            │  intent ↓                 ▲ evidence, surprises
 L2  PLAN                       owner: orchestrator
     ordered steps, each        (re-plans when evidence contradicts it)
     serving L1
            │  brief ↓                  ▲ results, blockers
 L3  SUBTASKS                   owner: orchestrator assigns,
     one per worker turn        worker accepts
            │                           ▲
 L4  TASK WORK                  owner: worker session
     edits, tests, PRs          (may split further with its own
            │                    sub-agents = L5)
 L5  sub-agents                 owner: the worker, invisible to the orchestrator
```

Rules that follow from this:

- **Every brief carries the commander's intent**: the goal, the principles, which plan step it serves, and what "done" means. A worker can then choose its own L4 steps without asking.
- **Vertical consistency is checked every tick.** A subtask with no plan step is an *orphan*. A plan step with no owner is *unassigned*. A result that contradicts a principle is a *conflict*. Each is a finding, reported in the ledger.
- **Escalation rule.** Anything that would change L1, or trade one principle against another, goes to you. Evidence that contradicts the plan triggers a **re-plan**, recorded in the ledger with the reason. It never triggers a silent workaround.
- **It can nest.** A worker can itself be an orchestrator, for example a per-repository lead. Its plan then serves one step of the parent's plan.
- Directing a worker session is the same skill as directing a colleague: define the work, delegate it, decide how much to verify, and know when to look yourself.

## 4b. Principles the orchestrator follows

1. **Autonomy follows the checker.** The orchestrator acts alone only where something checks the result: continuous integration (CI), tests, or a probe anyone can re-run. Where nothing checks (a design choice, a product call), it escalates. A new checker widens what it may do alone, so adding checkers is how this mode grows.
2. **Your review time is the bottleneck, not generation.** Several workers can produce more than you can read. So the orchestrator sends **one ranked summary per round**. Each item names the part its worker is least sure about. Review depth follows risk: something reversible or behind a flag gets a glance; a shared contract gets a read; a one-way door (a data migration, a wire format) gets the full review. A **work-in-progress (WIP) limit** caps unreviewed output: past it, no new subtask starts.
3. **A fresh context reviews the work.** The author is the worst checker of its own work. Before a result is reported as done, it goes to a different session, or a fresh sub-agent, for review.
4. **Re-plan between turns, and detect spinning.** A tick that changed nothing in the plan was not progress. After two such ticks on one subtask, it is flagged. Each subtask records its estimate and its actual time, so plans can be scored afterwards.
5. **Escalation triggers are set in advance**, per subtask ("if not past X by T, flag it"), and written in the brief and the ledger. They are not judged in the moment.
6. **Briefs are written for the reader with the least context**: the goal, the principles, which plan step it serves, the done criteria, and what the worker cannot work out on its own.
7. **Rules have a half-life.** Each rule the orchestrator follows names the goal it serves and a date to review it.

## 5. Architecture

```
Diagram B — parts and channels

  ┌──────────── you ────────────┐
  │ goal, principles, approvals │◄──────────── escalations (summary + ask)
  └──────────────┬──────────────┘                      ▲
                 │ /codev orchestrate <goal>           │
                 ▼                                     │
  ┌─────────────────────────── orchestrator session ───┴──────────┐
  │ mod (codev-sessions): band, timer tick, /codev commands       │
  │ model: plans, writes briefs, reads results, decides           │
  │ ledger file  ~/.config/codev/orchestrator/<run-id>.json       │
  └──────┬─────────────────────┬───────────────────┬──────────────┘
         │ read (every tick)   │ send (approved)   │ start (approved)
         ▼                     ▼                   ▼
  codev session          SendMessage →          claude --bg --name <n> "<brief>"
  list --live / show     sendTo (uds:…)         (a new worker session)
  view --last N          + notify_when_idle
  status files
         ▲                     │                   │
         └─────────── worker sessions (main and ff accounts) ◄──┘
                      each: own context, memory, history, sub-agents
```

- **Reading the fleet** uses only the `codev session` CLI and CodeV's hook status files, which is what the mod already does (§9).
- **Talking to a worker** uses Claude Code's `SendMessage` tool with the worker's `sendTo` and `notify_when_idle: true`. The orchestrator learns the worker finished from the idle notice, then reads the reply with `codev session view --last 2`.
- **Starting a worker** uses `claude --bg --name <name> "<brief>"` under the right account, as `codev session` resume commands already build (`env -u CLAUDE_CONFIG_DIR …` or `CLAUDE_CONFIG_DIR=… claude …`).

## 6. The tick loop

```
Diagram C — one tick (default every 60 s, and on every worker idle notice)

 ① scan      codev session list --live; status files; view --last 2 for any
             worker whose lastActivity moved since the last tick
 ② update    ledger: each subtask's state from its owner's state (table below)
 ③ check     vertical consistency: orphans, unassigned steps, conflicts
 ④ act       routine only, within budget:
               done      → record the result, mark the step done, pick the next
               idle+ask  → route the question to the session that can answer
               failed    → retry once with the error in the brief, then escalate
 ⑤ escalate  waiting (permission/question), over budget, L1 change, conflict
 ⑥ report    one line in the band; a message to you only when ⑤ has something
```

| Worker state seen | Subtask state | Orchestrator does |
|---|---|---|
| `busy` | running | nothing |
| `needs-attention` | blocked-on-you | escalate at once. It never answers the prompt. |
| idle, reply says done and meets the done criteria | done | record the result, go to the next step |
| idle, reply asks a question | needs-answer | answer it if the plan or ledger answers it; else route it or escalate |
| idle, no progress for 2 ticks after a brief | stalled | resend once, then escalate |
| not running | lost | ask you before resuming it (`oneTurnCommand` or `resume`) |

**How a tick is driven.** The mods API refuses a prompt submitted from inside a command (it would wait on the turn the command holds). A prompt submitted at a turn boundary works: on `turn.complete`, or when `session.state` turns idle (this is what `/codev ask` uses, §9). So the mod's timer marks a tick as due, and the mod submits the tick prompt at the next idle moment. Claude Code's `/loop` is the alternative (**OPEN 3**).

## 7. The ledger

One JSON file per run: `~/.config/codev/orchestrator/<run-id>.json`. Only the orchestrator writes it, by atomic rename. CodeV and you only read it.

```json
{
  "schema": 1,
  "runId": "2026-12-10T14-30-goal-slug",
  "orchestrator": { "sessionId": "…", "title": "…", "account": "main" },
  "goal": "One paragraph, written by you",
  "principles": ["Ship nothing unreviewed", "Stay under 2 workers"],
  "limits": { "maxWorkers": 2, "maxTicks": 120, "deadline": "2026-12-10T18:00:00+08:00",
              "approvalNeeded": ["spawn", "send", "resume", "spend>…"] },
  "plan": [
    { "id": "P1", "serves": "goal", "step": "Reproduce the bug", "state": "done" },
    { "id": "P2", "serves": "goal", "step": "Fix and test", "state": "running" }
  ],
  "subtasks": [
    { "id": "T3", "serves": "P2", "owner": { "sessionId": "…", "title": "fix-worker", "sendTo": "uds:…" },
      "brief": "…", "done": "test X passes", "state": "running",
      "escalateIf": "no passing test by 15:30", "estimateMin": 20, "actualMin": null,
      "reviewer": { "sessionId": "…" }, "leastSure": null,
      "attempts": 1, "lastUpdate": "2026-12-10T14:41:02+08:00", "result": null }
  ],
  "findings": [ { "at": "…", "kind": "orphan|unassigned|conflict|replan", "text": "…" } ],
  "escalations": [ { "at": "…", "subtask": "T3", "why": "permission prompt", "resolved": false } ],
  "events": [ { "at": "…", "text": "sent brief T3 to fix-worker" } ]
}
```

Subtask states: `unassigned`, `briefed`, `running`, `needs-answer`, `blocked-on-you`, `stalled`, `done`, `failed`, `lost`. `events` keeps the last 200 lines; the transcript keeps the rest.

## 8. Safety rules and limits

Rules the orchestrator never breaks:

1. **Permission prompts and questions a worker asks you are always yours.** The orchestrator reports them and never answers them. This already holds in `/codev ask`, which refuses a waiting target.
2. **By default, starting a session, sending to a session, resuming a session and spending tokens all need your approval.** The defaults are below. You can loosen them per run in the ledger's `limits` (**OPEN 1**).
3. **Only sessions in the ledger are touched.** The orchestrator never messages a session it did not start, and never one you did not name for this run.
4. **No level-1 change without you.** That means no new goal, no dropped principle, no trade-off between principles.
5. **Hard limits stop the run**: `maxWorkers` (default 2), `maxTicks`, `deadline`, and a token budget per worker (**OPEN 2**). On a limit, the orchestrator stops dispatching, writes why to the ledger, and escalates.
6. **Every action is in `events`.** There are no unlogged sends.

| Action | Default |
|---|---|
| Read the fleet, write its own ledger | allowed |
| Message a worker it started, inside the plan | allowed after you approve the plan |
| Message an existing session | your approval, per session |
| Start a new session (`claude --bg`) | your approval |
| Resume a stopped session | your approval |
| Answer a permission prompt | **never** |

## 9. What exists today, and how it maps

Built and tested in this PR (the mod, `hooks/register.tsx` and `hooks/core.ts`):

- **The band and `/codev`** (README): fleet state across both accounts, refreshed every 15 s with back-off. This becomes tick step ①.
- **`/codev waiting`**: the waiting sessions, with their last reply and a copyable reference. This is the escalation view of tick step ⑤.
- **`/codev ask <session> <question>`**: one routed question. The mod resolves the target with `codev session show`. It refuses a waiting target, this session, or several matches. For a stopped session it shows `oneTurnCommand` and runs nothing. Then it hands the model a prompt at the next idle moment: check the status file, read `view --last 6`, `SendMessage` with `notify_when_idle: true`, and on the idle notice summarise `view --last 2`. This is tick step ④'s "route" action, done by hand.

Not built yet:

| Piece | Built from |
|---|---|
| The ledger file and its writer | new code in the mod (`$.fs.write`) |
| Tick prompt at idle | the same turn-boundary submit `/codev ask` uses |
| Start a worker | `claude --bg --name` via the model's Bash, after approval |
| Consistency check | pure function over the ledger, unit-tested like `core.ts` |
| CodeV panel | the app reads the ledger file (§11) |

**Watch-only prototype, built:** `/codev orchestrate <goal>`.
- It creates a ledger at `~/.config/codev/orchestrator/<run-id>.json`, a reduced form of §7 with no plan or subtasks yet, only `sessions`, `escalations` and `events`.
- On every band tick (2 s) it records each running session's state, logs every change, and adds an escalation, with a toast, the first time a session starts waiting for you. The file is rewritten only when something changed; events and escalations keep the last 200 each.
- `/codev orchestrate` shows the run and who needs you; `/codev orchestrate stop` ends it.
- It **spawns nothing and sends nothing**. Those steps wait for your decisions in §12.
- A tick costs no model tokens: the mod does it, not the model.
- A hot reload of the mod ends the run; the file stays.
- Verified in nested sessions: a worker's permission prompt appeared as a toast and an escalation in the ledger (`idle → waiting`).

## 10. Failure modes

| Failure | What happens |
|---|---|
| Worker stuck (busy far past its budget) | Marked `stalled` after the time limit. The orchestrator escalates; it never kills the worker. |
| Worker waiting on you | `blocked-on-you`, escalated at once, summary included. The orchestrator keeps working on the steps that do not depend on it. |
| Worker exits or crashes | `lost`. The orchestrator offers you `oneTurnCommand` or `resume`, and does nothing without a yes. |
| Orchestrator restarts, compacts or crashes | The ledger holds the whole state. A new session runs `/codev orchestrate --resume <run-id>`, re-scans, and continues. Workers keep running meanwhile, because they are independent sessions. |
| Idle notice never arrives | The next timed tick sees the worker idle and reads its reply anyway. |
| Two orchestrators on one ledger | The ledger records its owner session. A second one opens it read-only. |
| CLI missing or too old | The band shows the hint, and ticks record `fleet: unknown` and escalate once. |
| Worker's reply contradicts the plan | A `replan` finding, with the evidence. The orchestrator re-plans, or escalates if L1 is touched. |

## 11. What CodeV's UI would show

- **A run panel** in the Sessions tab: the goal, a progress bar over plan steps, and one row per subtask (state dot, owner session, plan step served, last update). A click on a row switches to the owner session, as a session row does today.
- **Badges on session rows** that belong to a run: `orchestrator` or `worker of <run>`.
- **The notch pill** counts the run's escalations together with waiting sessions.
- **The findings list** (orphans, unassigned steps, re-plans) under the panel, each with its evidence.

## 12. Open decisions

1. **Approval granularity.** Approve each send and each start, approve the plan once (sends inside it are free), or approve a budget? The draft default: approve the plan, then each new session start.
2. **Budget unit.** Tokens per worker (from transcripts), wall-clock time, or number of turns? Turns are the easiest to measure.
3. **Tick driver.** The mod's timer plus a turn-boundary submit (a prompt in the transcript every tick), or Claude Code's `/loop`? Ticks cost tokens either way. A tick that found nothing changed could skip the model entirely and update only the band.
4. **Where the orchestrator runs.** A normal session you also talk to, or a dedicated background session (`claude --bg --name orchestrator`) that you attach to?
5. **Cross-account workers.** Allow the orchestrator in one account to direct sessions in the other? `sendTo` works across accounts; billing and data rules may say no.
6. **Ledger home.** `~/.config/codev/orchestrator/` (CodeV's), or the orchestrator's project directory (versionable, visible in git)?
7. **Nesting.** Allow a worker to be an orchestrator (per-repository leads) in version 1, or keep one level until the flat version is proven?
