# Remote access over Tailscale — design

Status: shipped behind a Settings toggle, **off by default**. Code: `src/remote-access/`.

## Contents

1. [What it is](#1-what-it-is)
2. [Architecture](#2-architecture) — diagram D1
3. [What is exposed](#3-what-is-exposed) — and [replying](#replying), diagram D3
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
| `src/remote-access/session-rows.ts` | Shapes the list rows (pure) |
| `src/remote-access/main-wiring.ts` | Fills the server with the Sessions tab's own producers; registers the Settings IPC |
| `src/remote-access/controller.ts` | Turns it on/off: server, Serve entry, config |
| `src/remote-access/tailscale.ts` | `tailscale` CLI calls and the pure decisions around them ([§6](#6-tailscale-serve-handling)) |
| `src/remote-access/config.ts` | `~/.config/codev/remote-access.json`, mode 0600 |
| `src/remote-access/reply-adapter.ts` | The one place the reply box calls: maps the request to `deliverReply` ([Replying](#replying)) |
| `src/RemoteAccessSettings.tsx` | Settings → Remote |

Data comes from the same functions the Sessions tab's IPC handlers call — `readClaudeSessions`, `searchClaudeSessions`, `loadSessionEnrichment` (titles), `collectLiveSessions` (the `ps` join), `readAllStatuses` (the status hooks), `getSessionIdentity` and `readLastMessages` (the transcript reader of `codev session view`) — so the remote list and the app agree. Two costs are throttled because a phone polls: the `ps` join is reused for 8 s and never waited for once a report exists (measured 1.3–2.3 s per join with 50 running sessions), and the enrichment scan (which greps changed transcripts) runs at most every 30 s; the first request waits for it at most 1.5 s (a cold scan measured 18 s), so the first list may show first prompts instead of titles for one refresh.

## 3. What is exposed

To an authenticated request only:

| Route | Returns |
|---|---|
| `GET /`, `/app.js`, `/app.css` | The page |
| `GET /api/sessions?q=` | Up to 60 rows (plus every running session): title, last prompt (300 chars), project folder name, account label, running or not, hook status, last activity time |
| `GET /api/session?id=&limit=` | The last `limit` (≤ 400) spoken messages of one session — user and assistant text only, no tool calls, tool results or thinking (the rules of `src/cli/session-transcript.ts`); each message clipped to 8,000 characters |
| `POST /api/reply` | Hands `{id, text, confirm?}` to the reply adapter; `confirm` is absent, `"busy"` or `"resume"` (anything else is a 400); JSON only, 16 KB body, 8,000 characters, 10 per minute, a confirming request included |

Not exposed: project paths, transcript paths, resume commands, process ids, settings, anything outside Claude Code sessions. There is no way to switch terminals or change files. The one action is a reply (below): it types into the terminal a running session is in, or — after a second, explicit tap — resumes a stopped session in the terminal set in Settings → Sessions.

### Replying

A reply from the page goes through `deliverReply(target, text)` in `src/session-reply.ts`, the same function and the same dependencies (installed by `main.ts`) as the reply box of the Sessions tab's conversation view. So the rules are the same: the terminal is found by the process's tty and nothing else, control characters are refused, the text goes in as a bracketed paste followed by Enter, and two cases need a second, explicit confirmation. The design and the per-terminal details are in [docs/session-detail-view-design.md](session-detail-view-design.md) § Replying.

Diagram D3 — a reply that needs a confirmation. Each arrow is one request or one answer.

```
 page                                server / adapter                deliverReply (main process)
  │ ① POST {id, text}                       │                                │
  │────────────────────────────────────────▶│ ② confirm = {}                 │
  │                                         │───────────────────────────────▶│ ③ status working / needs-attention /
  │                                         │                                │   unknown → refuse confirm-busy;
  │                                         │◀───────────────────────────────│   not running → refuse confirm-resume
  │◀──── ④ 409 {via: confirm-…, message} ───│                                │   (nothing typed, nothing started)
  │ ⑤ shows the message + one button
  │   ("Send anyway" / "Resume with this message") and Cancel
  │ ⑥ that button: POST {id, same text, confirm: busy | resume}
  │────────────────────────────────────────▶│ ⑦ {busy: true} | {resume: true}│
  │                                         │───────────────────────────────▶│ ⑧ status read AGAIN, then type it,
  │◀──────────── ⑨ 200 / 409 ───────────────│◀───────────────────────────────│   or resume with the text
```

| Step | Rule |
|---|---|
| ① | The first tap never carries `confirm`: Enter or **Send** always starts here, even while a confirmation is showing |
| ② | `confirm` must be exactly `"busy"` or `"resume"`; the adapter passes on only `true` (`toReplyTarget`). The project path is dropped when it carries a quote, backslash, `$`, backtick or line break (`isSafeLaunchPath`, as the Sessions tab's handler does), so such a session cannot be resumed from the page. The pid and tty of the list's `ps` join are not passed: `deliverReply` looks the process up itself, at the moment of sending |
| ③ | `deliverReply`'s own rules — a confirmation of `busy` does not confirm a resume, and the reverse |
| ⑤ | The message is `deliverReply`'s sentence that names the risk ("is waiting on you, maybe at a permission prompt — typed text could ANSWER that prompt"). Editing the text withdraws the button; Cancel withdraws it and says "Not sent."; leaving the session withdraws it |
| ⑥ | The page sends the text it showed the warning for, and only if the box still holds exactly that text |
| ⑧ | The state is read again, so a session that finished meanwhile is sent to as idle, and one that stopped meanwhile asks for the resume confirmation instead |

## 4. Threat model

| Who | Can they get in? | Why |
|---|---|---|
| Anyone on the internet | No | The server binds `127.0.0.1`; Serve (not Funnel) publishes only to the tailnet |
| Another device on your tailnet owned by someone else (a shared node, a tagged server) | No | Its `Tailscale-User-Login` is not on the allowed list, and it has no token |
| Your own other device, not paired | No | Needs the token once |
| A web page you visit (CSRF, DNS rebinding) | No | `Host` must be the expected name; cookie is `SameSite=Strict`; POSTs need a custom header and a same-origin `Origin` |
| Another macOS user on the same Mac | No | Can reach the loopback port and forge headers, but cannot read the 0600 config holding the token |
| A process running as **you** on the Mac | Yes — out of scope | It can read the token file, and it can read the transcripts directly anyway |
| Someone holding your unlocked phone | Yes, until you rotate the token | The cookie is the credential; Settings → Remote → Rotate token revokes every device |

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
| D2-6 | Pairing link `https://<host>:<port>/?t=<token>`; the token is 32 random bytes (base64url) |
| D2-7 | Cookie `codev_remote` = HMAC-SHA256 keyed by the token; `HttpOnly; Secure; SameSite=Strict; Path=/`, 180 days. Rotating the token changes the HMAC, so every cookie stops working at once |

All comparisons of secrets are constant-time. The unit tests in `auth.test.ts` and `server.test.ts` cover each refusal, and were mutation-checked: each check disabled in turn (13 mutations of `auth.ts` and `server.ts`, including binding `0.0.0.0`, skipping the auth call and dropping the reply rate limit) turned the suite red; so did loosening the Serve-entry ownership rule, showing a dead session's status, and writing the config without mode 0600.

## 6. Tailscale Serve handling

CodeV owns at most **one** Serve entry: the HTTPS port chosen in Settings (default 8443), proxying `/` to `http://127.0.0.1:<local port>` (default 55790).

- Enable: `tailscale serve --bg --yes --https=<port> http://127.0.0.1:<local>`, only when nothing holds that port; then it re-reads `tailscale serve status --json` to confirm.
- Disable: `tailscale serve --https=<port> off`, **only if** that port's entry still proxies to exactly CodeV's target. Anything else on the port is left alone and reported.
- Never used: `tailscale serve reset`, `funnel`, any other port. HTTPS port 443 and 17800–17849 (another tool on the same Mac) are refused.
- At app start only the loopback server comes back. `--bg` entries survive restarts in tailscaled; if the entry is gone (someone ran `serve reset`), Settings says so and turning the toggle off and on re-creates it. CodeV does not change tailnet configuration without a click.
- When CodeV quits, the entry stays and answers 502 until CodeV runs again.
- The CLI is looked up at `/usr/local/bin/tailscale`, `/opt/homebrew/bin/tailscale`, then `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (a Finder-launched app has no shell `PATH`).

## 7. How to enable and pair a device

1. Tailscale must be running and logged in on the Mac, with MagicDNS and HTTPS certificates enabled for the tailnet (Tailscale admin console → DNS).
2. CodeV → Settings → **Remote** → turn on **Remote access**. The status line should read "Serving on the tailnet at https://&lt;host&gt;:8443/".
3. **Copy pairing link** and open it once on the other device (send it to yourself only — it carries the secret). The device must be logged in to Tailscale as an allowed login. The page sets its cookie and drops the token from the address bar.
4. To unpair every device: **Rotate token**. To stop: turn the toggle off (the token is kept, so turning it on again keeps paired devices working).

For a development run against a separate config file: `CODEV_REMOTE_ACCESS_CONFIG=/path/to/file.json yarn start`.

## 8. Limits and follow-ups

- **Reply** has the limits of `deliverReply`: a session in VS Code, Claude Desktop, tmux or a terminal CodeV does not know cannot be typed into, and the page says why. What is already typed in the session's prompt box is sent with the reply. Not verified end to end from a phone against a real session; the delivery paths themselves were verified in the real terminal apps for the conversation view, and the page's two-tap flow by running the page script against a fake DOM (`page.test.ts`).
- No QR code: no QR library is in the dependencies; Settings shows the link with a copy button.
- Polling, not push: every 4 s while the page is visible, one request at a time. A backgrounded phone tab stops polling and refreshes when it comes back.
- Running sessions that `history.jsonl` does not know yet (a fresh `/branch` copy) are not listed — the same rule as the Sessions tab.
- Markdown is shown as plain text.
