# Remote access over Tailscale — design

Status: shipped behind a Settings toggle, **off by default**. Code: `src/remote-access/`.

## Contents

1. [What it is](#1-what-it-is)
2. [Architecture](#2-architecture) — diagram D1
3. [What is exposed](#3-what-is-exposed) — with [conversation items](#conversation-items) and [replying](#replying), diagram D3
4. [Threat model](#4-threat-model)
5. [Authentication](#5-authentication) — diagram D2
6. [Tailscale Serve handling](#6-tailscale-serve-handling)
7. [How to enable and pair a device](#7-how-to-enable-and-pair-a-device)
8. [Limits and follow-ups](#8-limits-and-follow-ups)

| Diagram | What it shows | Relation |
|---|---|---|
| D1 Request path | Which processes a request from a phone crosses, and where each check runs | The whole system; D2 zooms into its last box |
| D2 Auth order | The checks `authorize()` runs, in order, and what each refusal returns | The "authorize" step of D1 |
| D3 Reply, two taps | What the page and CodeV do when a reply needs a confirmation | What happens after D2 allows a `POST /api/reply` |

## 1. What it is

A way to look at CodeV's **Sessions** list from a phone or another computer, and to read and answer a session — without sharing the Mac's screen. CodeV serves its own small web page; Tailscale (a private network between your own devices, "the tailnet") carries it to your other devices over HTTPS. Nothing is reachable from the public internet: CodeV uses **Tailscale Serve** (tailnet only) and never **Tailscale Funnel** (public).

The page is mobile first: a list with a live dot per session (working / idle / needs attention / running), the sessions that need attention pinned at the top, a search box, and a conversation view with "Load older messages" and a reply box. It refreshes every 4 seconds while it is visible.

## 2. Architecture

D1 — Request path:

```
 [D1-1] phone / laptop             [D1-2] tailscaled on the Mac           [D1-3] CodeV main process
 ┌──────────────────┐  HTTPS      ┌───────────────────────────┐  HTTP    ┌─────────────────────────────────┐
 │ browser          │  <host>:8443│ Tailscale Serve           │ loopback │ remote-access server            │
 │ page + app.js    │ ──────────▶ │ - terminates TLS          │ ───────▶ │ listens on 127.0.0.1:55790 ONLY │
 │ cookie           │             │ - sets Tailscale-User-*   │          │ ① authorize()  (D2)             │
 └──────────────────┘             │   headers from the sender │          │ ② route: page / API             │
                                  │   (replaces forged ones)  │          │ ③ same producers as Sessions tab│
                                  └───────────────────────────┘          └─────────────────────────────────┘
```

| Node | Name | Section |
|---|---|---|
| D1-1 | Browser on another device | [§7](#7-how-to-enable-and-pair-a-device) |
| D1-2 | Tailscale Serve | [§6](#6-tailscale-serve-handling) |
| D1-3 | CodeV remote-access server | [§3](#3-what-is-exposed), [§5](#5-authentication) |

Files:

| File | Role |
|---|---|
| `src/remote-access/server.ts` | `http` server, binds `127.0.0.1` only; routes; security headers; body limit; reply rate limit |
| `src/remote-access/auth.ts` | `authorize()` — runs before every route ([§5](#5-authentication)) |
| `src/remote-access/page.ts` | The page: HTML shell, CSS, script (plain DOM, no framework) |
| `src/remote-access/phone-items.ts` | One session's conversation as small items, and the reader that polls use |
| `src/remote-access/session-rows.ts` | Shapes the list rows (pure) |
| `src/remote-access/main-wiring.ts` | Fills the server with the Sessions tab's own producers; registers the Settings IPC |
| `src/remote-access/controller.ts` | Turns it on/off: server, Serve entry, config |
| `src/remote-access/tailscale.ts` | `tailscale` CLI calls and the pure decisions around them ([§6](#6-tailscale-serve-handling)) |
| `src/remote-access/config.ts` | `~/.config/codev/remote-access.json`, mode 0600 |
| `src/remote-access/reply-adapter.ts` | The one place the reply box calls: maps the request to `deliverReply` ([Replying](#replying)) |
| `src/remote-access/answer-adapter.ts` | An open question answered: the two taps ([Answering a question](#answering-a-question)) |
| `src/RemoteAccessSettings.tsx` | Settings → Remote |

Data comes from the same functions the Sessions tab's IPC handlers call — `readClaudeSessions`, `searchClaudeSessions`, `loadSessionEnrichment` (titles), `collectLiveSessions` (the `ps` join), the statuses as the window shows them (`withTermStatus` in `main.ts`), `getSessionIdentity` and `readTranscriptPage` (the reader of the `⌘O` conversation view, made small by `src/remote-access/phone-items.ts`) — so the remote list and the app agree. Two costs are throttled because a phone polls: the `ps` join is reused for 8 s and never waited for once a report exists (measured 1.3–2.3 s per join with 50 running sessions), and the enrichment scan (which greps changed transcripts) runs at most every 30 s; the first request waits for it at most 1.5 s (a cold scan measured 18 s), so the first list may show first prompts instead of titles for one refresh.

## 3. What is exposed

To an authenticated request only:

| Route | Returns |
|---|---|
| `GET /`, `/app.js`, `/app.css` | The page |
| `GET /api/sessions?q=` | Up to 60 rows (plus every running session): title, last prompt (300 chars), project folder name, account label, running or not (null when the process list gave no answer), the state its dot has in the window, last activity time |
| `GET /api/session?id=&limit=&have=` | The last `limit` (60, ≤ 400) items of one session ([Conversation items](#conversation-items)) and a `key` for them; `{unchanged: true}` when `have` is that key |
| `POST /api/reply` | Hands `{id, text, confirm?, state?}` to the reply adapter; `confirm` is absent, `"busy"` with `state` (the `confirmKey` CodeV answered with) or `"resume"` (anything else is a 400); JSON only, 16 KB body, 8,000 characters, 10 per minute, a confirming request included |

| `POST /api/answer` | Answers the open question of a session: `{id, request, nonce, choices, confirm?}`. Without `confirm` it sends nothing and says what it would send ([Answering a question](#answering-a-question)); JSON only, 64 KB body, the same limit of 10 per minute as replies |

Not exposed: tool results, tool inputs beyond the one-line summary, file contents, diffs, thinking, project paths (a file or search tool shows only the file's name or the pattern; a shell command, another tool's summary or a message can still contain a path), transcript paths, resume commands, process ids, settings, anything outside Claude Code sessions. There is no way to switch terminals or change files. There are two actions, both below: a reply, which types into the terminal a running session is in, or — after a second, explicit tap — resumes a stopped session in the terminal set in Settings → Sessions; and the answer to a question with options that a session waits with, always after a second tap. A permission prompt (Allow / Deny) cannot be answered from the page.

### Conversation items

What a record means is decided once for every view, in `src/cli/transcript-record.ts` ([session-detail-view-design.md](session-detail-view-design.md) § What the view shows). `phone-items.ts` turns the same items into a small form:

| Item | On the phone |
|---|---|
| Message (also one typed while Claude was working, marked so) | text, clipped to 8,000 characters |
| Progress message | quiet text, up to 1,000 characters |
| Tool calls in a row | one line, "7 tool calls · Bash ×4, Edit ×3"; tap for the newest 30, one line each (tool name and the command, file name or pattern, 160 characters) |
| Question with options | header, question, options with descriptions, and the ✓ once answered. While it is open and CodeV was asked, it stands below the conversation and can be answered there ([Answering a question](#answering-a-question)) |
| Slash command and its output | the command (up to 1,000 characters), and the output's first line |
| Plugin, other session, background task, schedule | the sender and one line of 160 characters; the whole message stays on the Mac |
| Recap | up to 1,000 characters |
| End of a turn | "Worked for 6 s · done 18:40", in the phone's own time zone |

Under the items the page says "Working · 1m 20s · 14 tools · Bash 0:42 · yarn test" while a turn runs (what decides that: `docs/session-detail-view-design.md`, "While a turn runs, and after it"; the seconds count on the phone), or that the session waits for you at a prompt and why the page cannot answer it (the setting is off, it is a permission prompt, …).

**The state is the window's.** The list and the conversation view show what the dot of that session shows in the window, by one rule (`remoteStatus`; `docs/session-status-hooks-design.md`, "One rule for the state"). The list of processes is shared for 8 s, and while it is young nobody waits for the next one. Older than a minute, after a night or when `ps` keeps giving no answer, it is no answer any more: the page waits for a new one, and without one it says that it is not known what runs. A session begun since would otherwise read as "not running", its open prompt left out.

**The poll.** Every 4 s the page asks with the `key` it has. The key is a hash of the whole answer, so any new item, a status change or a grown tool run changes it, and an unchanged session answers 59 bytes. The file is not read when its size and time have not changed. Measured on 2026-12-23 on the ten largest real transcripts (152 to 276 MB), 60 items: 5 to 34 ms per read when the file grew (7 to 48 ms with a build running beside it), under 0.1 ms when it did not, 5 to 38 KB sent. At most the last 16 MB is read. The page redraws only the items that changed, so a text selection and an opened tool run survive a poll.

### Answering a question

With Settings → Sessions → **Answer permission prompts from the pill** on, Claude Code hands an open question to CodeV (`AskUserQuestion`; [pill-permission-approval-design.md](pill-permission-approval-design.md) § 4b). The page then shows it below the conversation: the options as buttons, a field for an own answer to each question, and **Send**. `GET /api/session` gives the question with its request id and nonce; the page sends back the numbers of the options, never their text, so a label that was cut for the wire changes nothing.

| Tap | Request | Answer |
|---|---|---|
| **Send** | `{id, request, nonce, choices}` | 409 `confirm-answer`: the answer in words, built on the Mac from the question's own options, and a key for exactly this answer. Nothing was sent |
| **Send this answer** | the same and `confirm: <key>` | 200 `sent`; or 409 `over` with the reason, when it was answered somewhere else, the session ended or the time was up |

Another choice, a text that was edited, Cancel, or another question takes the confirmation away. The Mac looks at the session again at both taps. A poll leaves a card alone as long as the same question is open, so choices and the confirmation survive it; the card of the next question starts empty and takes no tap for 0.6 s. All checks of § 5 come first: only a paired device gets that far.

### Replying

A reply from the page goes through `deliverReply(target, text)` in `src/session-reply.ts`, the same function and the same dependencies (installed by `main.ts`) as the reply box of the Sessions tab's conversation view. So the rules are the same: the terminal is found by the process's tty and nothing else, the session's process must hold that terminal's foreground at the moment of typing (a suspended or exited claude leaves a shell there, and nothing is typed), control characters are refused, the text goes in as a bracketed paste followed by Enter, "Sent" means that the session's transcript shows it, and two cases need a second, explicit confirmation. One rule is the page's own: text starting with `!` or `/` — which Claude Code runs as a shell command or a slash command — always needs the second tap (`confirmCommands`), because whoever holds a paired device's cookie could otherwise run shell commands in a session with one request. The design and the per-terminal details are in [docs/session-detail-view-design.md](session-detail-view-design.md) § Replying.

Diagram D3 — a reply that needs a confirmation. Each arrow is one request or one answer.

```
 page                                server / adapter                deliverReply (main process)
  │ ① POST {id, text}                       │                                │
  │────────────────────────────────────────▶│ ② confirm = {}                 │
  │                                         │───────────────────────────────▶│ ③ not a backed idle, or command
  │                                         │                                │   text → refuse confirm-busy + key;
  │                                         │◀───────────────────────────────│   not running → refuse confirm-resume
  │◀─ ④ 409 {via: confirm-…, message, key} ─│                                │   (nothing typed, nothing started)
  │ ⑤ shows the message + one button
  │   ("Send anyway" / "Resume with this message") and Cancel
  │ ⑥ that button: POST {id, same text, confirm: busy + state: key | resume}
  │────────────────────────────────────────▶│ ⑦ {busy: key} | {resume: true} │
  │                                         │───────────────────────────────▶│ ⑧ state read AGAIN; the key must
  │◀──────────── ⑨ 200 / 409 ───────────────│◀───────────────────────────────│   match it, then type, or resume
```

| Step | Rule |
|---|---|
| ① | The first tap never carries `confirm`: Enter or **Send** always starts here, even while a confirmation is showing |
| ② | `confirm` must be exactly `"busy"` (with a `state` that is a valid `confirmKey`) or `"resume"`; the adapter passes on only the key string or `true` (`toReplyTarget`). The project path is dropped when it carries a quote, backslash, `$`, backtick or line break (`isSafeLaunchPath`, as the Sessions tab's handler does), so such a session cannot be resumed from the page. The pid and tty of the list's `ps` join are not passed: `deliverReply` looks the process up itself, at the moment of sending |
| ③ | `deliverReply`'s own rules — a confirmation of `busy` does not confirm a resume, and the reverse. The key names the state: `working`, `needs-attention`, `unknown`, `idle-unverified` (the transcript does not show a finished turn), plus `+command` for `!` / `/` text |
| ⑤ | The message is `deliverReply`'s sentence that names the risk ("is waiting on you, maybe at a permission prompt — typed text could ANSWER that prompt"). Editing the text withdraws the button; Cancel withdraws it and says "Not sent."; leaving the session withdraws it. The text box is per session: an unsent text stays with the session it was typed in (until the page is reloaded), and nothing can be sent before the opened session has loaded |
| ⑥ | The page sends the text it showed the warning for, and only if the box still holds exactly that text |
| ①, ⑥ | Each try has a name (`attempt`). When the request fails, nobody knows whether CodeV got it: the page says "Not certain" and keeps the name for the same words, and the server gives a name it knows the first answer again (`src/remote-access/once.ts`, the last 50, in memory) |
| ⑧ | The state is read again, and a `busy` confirmation covers only the key it names: confirmed for `working`, a session now at a permission prompt is refused with a new `confirm-busy` ("The session changed since you confirmed"), so an Enter never picks the prompt's default. A session that finished meanwhile is sent to as idle (if no command confirmation is due), and one that stopped meanwhile asks for the resume confirmation instead |

## 4. Threat model

| Who | Can they get in? | Why |
|---|---|---|
| Anyone on the internet | No | The server binds `127.0.0.1`; Serve (not Funnel) publishes only to the tailnet |
| Another device on your tailnet owned by someone else (a shared node, a tagged server) | No | Its `Tailscale-User-Login` is not on the allowed list, and it has no token |
| Your own other device, not paired | No | Needs the token once |
| A web page you visit (CSRF, DNS rebinding) | No | `Host` must be the expected name; cookie is `SameSite=Strict`; POSTs need a custom header and a same-origin `Origin`; a repeated `Host`, login, `Origin`, `Sec-Fetch-Site` or page header is refused (the server reads `req.headersDistinct`) |
| Another macOS user on the same Mac, while CodeV runs | No | Can reach the loopback port and forge headers, but cannot read the 0600 config holding the token, and cannot listen on the port CodeV holds |
| Another macOS user (or any local process) while CodeV is **not** running | No, after a normal quit; **yes after a crash** until CodeV starts or quits again | Serve proxies the tailnet to `127.0.0.1:<local port>`, which anyone on the Mac may listen on once CodeV is gone — and would then receive paired devices' cookies and a pairing link's token. So CodeV removes its Serve entry when it quits and adds it again at start, once its own server listens (§6). A crash, `kill -9` or a signal (SIGTERM / SIGINT do not run Electron's quit handlers — measured) skips the removal |
| Another HTTPS service on the same host name (a different Serve port, e.g. `:443`) | Gets the cookie | Browsers do not isolate cookies by port, so every HTTPS request to `<host>:<any port>` carries `__Host-codev_remote`. Whoever runs a service on another port of this tailnet name can read it and replay it to CodeV (with the allowed login, which Serve sets for the same user). The `__Host-` prefix only stops such a service from planting a sub-path copy; any copy is accepted only if it equals the HMAC of the token. Do not serve untrusted software on other ports of this Mac's tailnet name, or rotate the token after it ran |
| A process running as **you** on the Mac | Yes — out of scope | It can read the token file, and it can read the transcripts directly anyway |
| Someone holding your unlocked phone, or a stolen cookie | Yes, until you rotate the token | The cookie is the credential; Settings → Remote → Rotate token revokes every device. With it, a reply to a running session can run shell commands (`!…`) in that session, after one extra confirmation tap — treat a paired device like shell access to this Mac |

Transcripts contain private work text, so the page sends `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, a CSP of `default-src 'none'; script-src 'self'; …`, `X-Frame-Options: DENY`, and no CORS headers at all. Session text is inserted with `textContent` only.

## 5. Authentication

`Tailscale-User-Login` alone is not enough: Serve sets it (measured on Tailscale 1.106: a forged value sent through Serve arrived replaced with the real login), but anything on the Mac can connect to the loopback port directly and send any header. So every request needs **both** the header and a secret.

D2 — Auth order (`authorize()` in `src/remote-access/auth.ts`):

```
 request ──▶ [D2-1] off? (no token) ─────────────── yes ─▶ 403
              │ no
              ▼
            [D2-2] method GET/HEAD/POST? ─────────── no ──▶ 405
              ▼
            [D2-3] Host in allowed hosts? ─────────── no ──▶ 403  (DNS rebinding)
              ▼
            [D2-4] Tailscale-User-Login present? ──── no ──▶ 401
              ▼     on the allowed list? ──────────── no ──▶ 403
            [D2-5] POST: x-codev-remote: 1, same-origin Origin / Sec-Fetch-Site? ── no ─▶ 403 (CSRF)
              ▼
            [D2-6] ?t= present? ── yes ─▶ GET and equals token? ── no ─▶ 401
              │                              │ yes
              │                              ▼
              │                     303 to the same URL without t, Set-Cookie
              ▼ no
            [D2-7] cookie == HMAC(token)? ──────────── no ──▶ 401
              ▼
            allow → route
```

| Node | Check |
|---|---|
| D2-1 | Remote access is off (the auth config carries an empty token) |
| D2-3 | Allowed hosts: `<tailnet name>:<https port>`, `127.0.0.1:<local port>`, `localhost:<local port>` |
| D2-4 | Allowed logins: default the Mac's own login (`tailscale status --json` → `.Self.UserID` → `.User[id].LoginName`), editable in Settings; case-insensitive exact match; a repeated header is refused |
| D2-6 | Pairing link `https://<host>:<port>/?t=<token>`; the token is 32 random bytes (base64url). Settings shows and copies it only while CodeV's server listens and the Serve entry on the port is CodeV's; otherwise whatever answers there would receive the token, so the status line says why there is no link |
| D2-6 (redirect) | The redirect after pairing collapses leading slashes, so a path that normalises to `//host/` (`/.//host/`) cannot become a protocol-relative `Location` to another site |
| D2-7 | Cookie `__Host-codev_remote` = HMAC-SHA256 keyed by the token; `HttpOnly; Secure; SameSite=Strict; Path=/`, 180 days. Rotating the token changes the HMAC, so every cookie stops working at once. Several cookies of that name (another app on the host set one) pass if any one equals the HMAC; a cookie split over HTTP/2 fields is joined |

All comparisons of secrets are constant-time. The unit tests in `auth.test.ts` and `server.test.ts` cover each refusal, and were mutation-checked: each check disabled in turn (13 mutations of `auth.ts` and `server.ts`, including binding `0.0.0.0`, skipping the auth call and dropping the reply rate limit) turned the suite red; so did loosening the Serve-entry ownership rule, showing a dead session's status, and writing the config without mode 0600.

## 6. Tailscale Serve handling

CodeV owns at most **one** Serve entry: the HTTPS port chosen in Settings (default 8443), proxying `/` to `http://127.0.0.1:<local port>` (default 55790).

- Enable: `tailscale serve --bg --yes --https=<port> http://127.0.0.1:<local>`, only when nothing holds that port; then it re-reads `tailscale serve status --json` to confirm.
- Disable: `tailscale serve --https=<port> off`, **only if** that port's entry still proxies to exactly CodeV's target. Anything else on the port is left alone and reported.
- Never used: `tailscale serve reset`, `funnel`, any other port. HTTPS port 443 and 17800–17849 (another tool on the same Mac) are refused.
- The entry exists only while CodeV runs (unless removing it fails; see the next bullet). At quit (`before-quit`, synchronous) CodeV removes it — only if it is still ours — and keeps remote access on in its config; at start, once the loopback server listens, it adds the entry again (only on a port nothing else holds; if the local port is taken, the entry is not added and Settings shows the error). This changes the tailnet configuration without a click, but only to restore what the person turned on. Verified with a test instance on a throwaway HTTPS port: start added it, a quit through the Cocoa quit event removed it, and `tailscale serve status --json` was byte-identical to before. A crash, `kill -9` or a signal skips the quit handler and leaves the entry until the next start or quit (§4).
- A removal the CLI fails is not forgotten. Turning remote access off saves it as off even when `tailscale serve … off` fails, so the config also records the entry in `pendingCleanup` (`{ httpsPort, localPort }`); so does a failed enable that could not remove its new entry or the previous port's, and a disable while no `tailscale` CLI can be found. Every status read (Settings), every start and every quit retries those removals. Enable, disable, start and the status-read retry run one at a time, in call order; the quit handler does not (it is synchronous) and can overlap one of them, still only if the entry is ours; an entry that is gone or no longer ours leaves the list, and so does the one remote access is serving through right now. Until then Settings' status line says the old entry on that port could not be removed yet. Without this, `start` and the quit handler skipped the entry because remote access was off, and it kept proxying the tailnet to a free loopback port.
- If the local server fails to start (usually `EADDRINUSE`: the local port is taken, after a crash left the entry), start removes the entry when it is still ours, instead of leaving it pointed at whatever holds the port; a failed removal is recorded as above.
- The Mac's MagicDNS name (part of the host names the server accepts) is saved at enable and refreshed at start and on each status read while remote access is on, so a renamed Mac does not get 403 for every request until remote access is turned off and on.
- Why not keep the entry and close the gap another way: serving to a unix socket in a 0700 directory (`tailscale serve unix:<path>`, documented for macOS) would leave nothing for another user to bind, but on Tailscale 1.106.4 (the macOS app, whose daemon is a sandboxed network extension) every `unix:` target answered 502 — even a socket in a world-accessible directory — while a TCP target on the same throwaway port answered 200.
- A `tailscale serve` run in the foreground (without `--bg`) is listed under `Foreground.<session>` in `serve status --json`; on CodeV's port it counts as another owner's entry.
- Known limit (not engineered around): between reading `serve status` and running `serve --https=<port> off`, another tool could replace the entry, and CodeV would then remove it. The window is one CLI call; Tailscale's CLI offers no compare-and-delete.
- The CLI is looked up at `/usr/local/bin/tailscale`, `/opt/homebrew/bin/tailscale`, then `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (a Finder-launched app has no shell `PATH`).

## 7. How to enable and pair a device

1. Tailscale must be running and logged in on the Mac, with MagicDNS and HTTPS certificates enabled for the tailnet (Tailscale admin console → DNS).
2. CodeV → Settings → **Remote** → turn on **Remote access**. The status line should read "Serving on the tailnet at https://&lt;host&gt;:8443/".
3. **Copy pairing link** and open it once on the other device (send it to yourself only — it carries the secret). The device must be logged in to Tailscale as an allowed login. The page sets its cookie and drops the token from the address bar.
4. To unpair every device: **Rotate token**. To stop: turn the toggle off (the token is kept, so turning it on again keeps paired devices working).

For a development run against a separate config file: `CODEV_REMOTE_ACCESS_CONFIG=/path/to/file.json yarn start`.

## 8. Limits and follow-ups

- **Reading a session** reads at most the last 16 MB of its transcript per request (a phone polls every 4 s); older messages are not reachable from the page — "Load older" stops there. Session metadata by id is cached for 20 s.
- **Permission prompts** cannot be allowed or denied from the page; what that needs is in [pill-permission-approval-design.md](pill-permission-approval-design.md) § 7.
- **An answer to a question** was tried with the real server, broker and hook script and a headless browser, not yet from a real phone.
- **Reply** has the limits of `deliverReply`: a session in VS Code, Claude Desktop, tmux or a terminal CodeV does not know cannot be typed into, and the page says why. What is already typed in the session's prompt box is sent with the reply. Not verified end to end from a phone against a real session; the delivery paths themselves were verified in the real terminal apps for the conversation view, and the page's two-tap flow by running the page script against a fake DOM (`page.test.ts`).
- No QR code: no QR library is in the dependencies; Settings shows the link with a copy button.
- Polling, not push: every 4 s while the page is visible, one request at a time. A backgrounded phone tab stops polling and refreshes when it comes back.
- Running sessions that `history.jsonl` does not know yet (a fresh `/branch` copy) are not listed — the same rule as the Sessions tab.
- Markdown is shown as plain text.
