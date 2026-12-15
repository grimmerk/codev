// CodeV sessions mod for Claude Code (2.1.287+ function hooks).
//
// Shows, inside a Claude Code session, what CodeV's `codev session` CLI knows:
//   - a band above the prompt: how many of your live sessions, this one
//     included, are waiting for you / working / idle, and the names of the
//     waiting ones;
//   - a status-line entry: this session's title and short id;
//   - `/codev`, `/codev find <text>`, `/codev copy`.
// Pure logic lives in ./core.ts (unit-tested with Vitest from the repo).

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Band } from '../types'
import {
  HELP,
  appCli,
  buildAskPrompt,
  bucketOf,
  cliShell,
  decideAsk,
  formatWaiting,
  formatLedger,
  newLedger,
  tickLedger,
  lastAssistant,
  parseShow,
  appFromAccountsSh,
  formatBand,
  formatList,
  formatReference,
  formatSearch,
  formatSelf,
  statusFromSources,
  listKey,
  nextDelay,
  parseArgs,
  parseHookEntry,
  parseSessionList,
  sameValue,
  summarize,
} from './core.ts'
import type { CliCommand, HookEntry, Ledger, LiveSession, SelfIdentity, SelfState } from './core.ts'

// Two cadences. Every TICK_MS the band re-reads CodeV's status files (one
// directory listing, plus a read of each file whose mtime moved: no process,
// no tokens), so a session that starts working, asks for the person or is
// answered shows within a couple of seconds. The CLI (a 0.25-0.3 s process)
// runs only every BASE_MS..MAX_MS, for which sessions run at all.
const TICK_MS = 2_000
const BASE_MS = 15_000
const MAX_MS = 60_000
const CLI_TIMEOUT_MS = 10_000
const NOT_FOUND =
  'CodeV CLI not found — install CodeV 1.0.99+ or put a standalone `codev` on PATH (see integrations/claude-code-mod/README.md)'

// The band's value lives in $.state so a hot reload keeps it on screen.
const band = atom({ plugin: 'codev-sessions', key: 'band' } as const, null, { shape: 'band-2' })

// Module state: a reload starts these over, and session.start runs again.
let cli: CliCommand | null = null
let selfId: string | null = null
let selfTitle: string | null = null
// This session's own state, from the engine (`session.state`): the band
// counts it from this, not from a file a hook writes a moment later.
let selfState: SelfState | null = null
// What the last CLI poll found: the band's counts, or a one-line hint.
// 'pending' until the first poll: a `session.state` at start must not draw
// "0 working · 0 idle" from an empty list.
let cliOutcome: 'pending' | 'ok' | 'missing' | 'failed' = 'pending'
let running = false
let pendingPrompt: string | null = null
// Last /codev ask submit outcome, shown by `/codev` help (debugging aid).
let lastSubmit = ''
// The watch-only orchestrator run, if one is on. Module state: a hot reload
// ends it (the ledger file stays). See ORCHESTRATOR.md §9.
let run: { ledger: Ledger; path: string } | null = null

// One watch-only tick: record the fleet in the ledger file, toast who newly
// needs the person. No spawning, no sending.
// It runs on every band render (every tick), so a wait answered within one
// CLI interval is still escalated; the file is rewritten only when a
// session, an event or an escalation changed, not for the tick count.
async function tickRun($: EngineInterface, sessions: LiveSession[]): Promise<void> {
  const current = run
  if (!current) return
  const now = new Date(await $.clock.now()).toISOString()
  // `/codev orchestrate stop` (or a new run) may have landed during the await.
  if (run !== current) return
  const before = current.ledger
  const { ledger, newlyWaiting } = tickLedger(before, sessions, statusOf, selfId, now)
  run = { ...current, ledger }
  const moved = (l: Ledger) => JSON.stringify([l.sessions, l.events, l.escalations])
  if (before.ticks === 0 || moved(before) !== moved(ledger)) {
    try {
      await $.fs.write(run.path, `${JSON.stringify(ledger, null, 2)}\n`)
    } catch (err) {
      $.ui.toast(`codev orchestrate: could not write the ledger: ${String(err).slice(0, 120)}`)
    }
  }
  if (newlyWaiting.length) $.ui.toast(`Needs you: ${newlyWaiting.join(', ')} — /codev waiting`, { timeoutMs: 15000 })
}
let delay = BASE_MS
let nextCliAt = 0
// When the last CLI poll started (wall clock ms): a registration it read is
// as old as this. `statusFromSources` compares a status file's mtime with it.
let lastPollAt = 0
const registration = new Map<string, string | null>()
// Polling starts once something can show the band: an interactive start, a
// client attaching (a background session's viewer), or the band's first
// render. A `claude -p` run does none of these.
let started = false
let timer: { cancel: () => void } | null = null
let lastSessions: LiveSession[] = []
let home: string | null = null
const hookStatus = new Map<string, HookEntry & { mtimeMs: number }>()
// Unix seconds of the last status read, for the stale-working rule.
let nowSec = 0

async function exists($: EngineInterface, path: string): Promise<boolean> {
  try {
    await $.fs.stat(path)
    return true
  } catch {
    return false
  }
}

// Resolve the CLI the way accounts.sh does: the app CodeV launched last,
// then /Applications/CodeV.app, then a standalone `codev` on PATH.
async function resolveCli($: EngineInterface): Promise<CliCommand | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const apps: string[] = []
  try {
    const sh = await $.fs.read(`${home}/.config/codev/accounts.sh`)
    const app = appFromAccountsSh(typeof sh === 'string' ? sh : '', home)
    if (app) apps.push(app)
  } catch {
    // No accounts.sh: CodeV never set up accounts. Try the default app.
  }
  apps.push('/Applications/CodeV.app')
  for (const app of apps) {
    const c = appCli(app)
    const [bin, script] = c.argv
    if (bin && script && (await exists($, bin)) && (await exists($, script))) return c
  }
  try {
    const r = await $.process.run(['codev', 'session', 'help'], { timeoutMs: CLI_TIMEOUT_MS })
    if (r.exitCode === 0) return { argv: ['codev'] }
  } catch {
    // Not on PATH.
  }
  return null
}

async function runCli($: EngineInterface, args: string[], timeoutMs = CLI_TIMEOUT_MS) {
  if (!cli) cli = await resolveCli($)
  if (!cli) return null
  try {
    return await $.process.run([...cli.argv, 'session', ...args], { env: cli.env, timeoutMs })
  } catch {
    cli = null // The app moved or was removed: resolve again next time.
    return null
  }
}

// Refresh the cache of CodeV's hook status files: list the folder once and
// read only the files whose mtime changed since the last poll.
async function refreshHookStatus($: EngineInterface, ids: Set<string>) {
  if (home === null) home = (await $.env.get('HOME')) ?? ''
  nowSec = (await $.clock.now()) / 1000
  const dir = `${home}/.claude/codev-status`
  let entries: { name: string; mtimeMs: number }[] = []
  try {
    entries = await $.fs.list(dir)
  } catch {
    hookStatus.clear()
    return
  }
  const seen = new Set<string>()
  for (const entry of entries) {
    const id = entry.name.replace(/\.json$/, '')
    if (!ids.has(id)) {
      // A session the last poll did not list just wrote its first status:
      // poll at the next tick, so it appears within ~2 s. Files of sessions
      // that ended long ago are older than the poll and change nothing.
      if (id !== selfId && entry.name.endsWith('.json') && entry.mtimeMs > lastPollAt) nextCliAt = 0
      continue
    }
    seen.add(id)
    const cached = hookStatus.get(id)
    if (cached && cached.mtimeMs === entry.mtimeMs) continue
    try {
      const text = await $.fs.read(`${dir}/${entry.name}`)
      hookStatus.set(id, { mtimeMs: entry.mtimeMs, ...parseHookEntry(typeof text === 'string' ? text : '') })
    } catch {
      hookStatus.delete(id)
    }
  }
  for (const id of [...hookStatus.keys()]) if (!seen.has(id)) hookStatus.delete(id)
}

const statusOf = (id: string) => statusFromSources(hookStatus.get(id), registration.get(id), lastPollAt, nowSec)

// The engine's current binding: changes on /clear, /branch, /resume.
async function sessionIdOf($: EngineInterface): Promise<string | null> {
  const id = await $.session.id()
  return typeof id === 'string' && id ? id : null
}

// This session's id changed (session.load). The last CLI list still holds
// the old id: rename that row now, or it counts as another session (and
// this session again through selfState) until the next poll, which is
// asked for at once.
function rebind($: EngineInterface, id: string | null) {
  const old = selfId
  selfId = id
  selfTitle = null
  if (old && id) {
    lastSessions = lastSessions.map(s => (s.sessionId === old ? { ...s, sessionId: id, title: '' } : s))
    registration.delete(old)
  }
  nextCliAt = 0
  void render($).catch(() => undefined)
}

function start($: EngineInterface) {
  if (started) return
  started = true
  // The first poll runs from the timer, a second later, so nothing that
  // starts polling waits on the CLI.
  delay = BASE_MS
  nextCliAt = 0
  schedule($, 1_000)
}

const self = (): SelfIdentity | null =>
  selfId ? { sessionId: selfId, title: selfTitle ?? '' } : null

// The band from what is known now: the last CLI list, the status files
// (re-read here, cheaply) and this session's own state. Renders run one at a
// time, in order, so an older one never overwrites a newer band.
let renderChain: Promise<boolean> = Promise.resolve(false)
function render($: EngineInterface): Promise<boolean> {
  renderChain = renderChain.then(
    () => renderNow($),
    () => renderNow($),
  )
  return renderChain
}

async function renderNow($: EngineInterface): Promise<boolean> {
  if (cliOutcome === 'pending') return false
  let next: Band
  if (cliOutcome === 'missing') next = { text: NOT_FOUND, waiting: 0, isHint: true, self: '' }
  else if (cliOutcome === 'failed')
    next = { text: 'CodeV: `codev session list --live` failed — needs CodeV 1.0.99+', waiting: 0, isHint: true, self: '' }
  else {
    await refreshHookStatus($, new Set(lastSessions.map(s => s.sessionId)))
    if (run) await tickRun($, lastSessions)
    const summary = summarize(lastSessions, statusOf, selfId, selfState)
    if (summary.self?.title) selfTitle = summary.self.title
    next = { text: formatBand(summary), waiting: summary.waiting.length, isHint: false, self: '' }
    if (run) next = { ...next, text: `${next.text} · orchestrating (watch-only)` }
  }
  // This session's identity rides at the band's end, dim. (A `$.ui.status`
  // line is drawn as a pinned notice with a warning mark: too loud for it.)
  next = { ...next, self: formatSelf(self()) ?? '' }
  const prev = await read($, band)
  const changed = !sameValue(prev, next)
  if (changed) await update($, band, () => next)
  return changed
}

// One CLI poll: which sessions run, then the band. Returns whether the list
// changed. The timer never starts one while another runs; `/codev` runs its
// own (the person asked now), so at most two overlap, and only then.
async function poll($: EngineInterface): Promise<boolean> {
  running = true
  try {
    const pollAt = await $.clock.now()
    const r = await runCli($, ['list', '--live'])
    const sessions = r && r.exitCode === 0 ? parseSessionList(r.stdout) : null
    const hasFile = (id: string) => hookStatus.has(id)
    const before = `${cliOutcome}${listKey(lastSessions, hasFile)}`
    if (!r) cliOutcome = 'missing'
    else if (!sessions) cliOutcome = 'failed'
    else {
      cliOutcome = 'ok'
      lastSessions = sessions
      lastPollAt = pollAt
      registration.clear()
      for (const s of sessions) registration.set(s.sessionId, s.status)
    }
    await render($)
    return before !== `${cliOutcome}${listKey(lastSessions, hasFile)}`
  } finally {
    running = false
  }
}

// One tick: the CLI when it is due, else the status files alone.
async function tick($: EngineInterface): Promise<void> {
  if (running) return
  const now = await $.clock.now()
  if (now >= nextCliAt) {
    const changed = await poll($).catch(() => false)
    delay = nextDelay(delay, changed, BASE_MS, MAX_MS)
    nextCliAt = (await $.clock.now()) + delay
  } else {
    await render($)
  }
}

function schedule($: EngineInterface, ms = TICK_MS) {
  timer?.cancel()
  timer = $.clock.after(ms, () => {
    void tick($)
      .catch(() => undefined)
      .then(() => schedule($))
  })
}

// Submits a prompt `/codev ask` left for the next turn boundary, once.
async function submitPending($: EngineInterface): Promise<void> {
  const text = pendingPrompt
  if (!text) return
  pendingPrompt = null
  try {
    lastSubmit = 'submitting'
    const r = await $.prompt.submit({ text, asUser: true })
    lastSubmit = `submitted: ${JSON.stringify(r).slice(0, 120)}`
  } catch (err) {
    lastSubmit = `failed: ${String(err).slice(0, 160)}`
    $.ui.toast(`codev ask: could not submit the prompt: ${String(err).slice(0, 160)}`, { timeoutMs: 15000 })
  }
}

export const register: Register = on => {
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    void submitPending($)
    return result
  })

  on('session.state', async ($, e, next) => {
    const result = await next(e)
    // This session's own state, straight into the band: no CLI, no wait for
    // the next tick. Only the three words the engine documents.
    const st = e.status
    if ((st === 'busy' || st === 'waiting' || st === 'idle') && st !== selfState) {
      selfState = st
      void render($).catch(() => undefined)
    }
    if (e.status === 'idle') void submitPending($)
    return result
  })

  // /clear, /branch and /resume swap the conversation without a new
  // session.start: the id changes, and with it what "this session" is. A
  // stale selfId would count this session twice, show the old id, and let
  // `/codev ask <new id>` aim at its own socket.
  // The session's own record decides, re-read after the swap (a refused swap
  // leaves it as it was).
  on('session.load', async ($, e, next) => {
    try {
      return await next(e)
    } finally {
      const id = await sessionIdOf($).catch(() => selfId)
      if (id !== selfId) rebind($, id)
    }
  })

  // A client attaching: a background session's viewer (`claude attach`).
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    start($)
    return result
  })

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({
      name: 'codev',
      description: 'CodeV sessions: /codev · /codev find <text> · /codev copy',
    })
    selfId = await sessionIdOf($).catch(() => null)
    const info = await $.session.info()
    const st = (info as { state?: { status?: unknown } }).state?.status
    if (st === 'busy' || st === 'waiting' || st === 'idle') selfState = st
    // No person at the prompt (`claude -p`, the SDK, a background session no
    // one has attached to): no CLI and no ticks until a client attaches or
    // the band is first drawn. `/codev` still answers when called.
    if (e.isInteractive) start($)
    // 0.1.0 dev builds pinned the identity as a status line; clear it.
    $.ui.status(undefined)
    return result
  })

  on('command.run', { command: 'codev' }, async ($, e) => {
    const parsed = parseArgs(e.args)
    if (parsed.cmd === 'help') return { text: lastSubmit ? `${HELP}\n(last ask: ${lastSubmit})` : HELP }
    if (parsed.cmd === 'copy') {
      const r = await runCli($, ['self'])
      let id: SelfIdentity | null = self()
      if (r && r.exitCode === 0) {
        try {
          const j = JSON.parse(r.stdout) as { sessionId?: string; title?: string; reference?: string }
          // The engine's id wins; the CLI gives only the title, and only
          // when it resolved the same session.
          if (j.sessionId && (!selfId || j.sessionId === selfId)) {
            id = { sessionId: j.sessionId, title: j.title ?? '' }
            if (j.title) selfTitle = j.title
          }
        } catch {
          // Keep what the list gave.
        }
      }
      if (!id) return { text: r ? 'CodeV: could not identify this session.' : NOT_FOUND }
      const text = formatReference(id)
      const copied = await $.ui.copy({ text })
      return { text: copied.isCopied ? `Copied: ${text}` : `${text}  (copy it by hand: ${copied.reason ?? 'no clipboard'})` }
    }
    if (parsed.cmd === 'orchestrate') {
      // The run ticks with the band; with no band (a `-p` run) it never would.
      if (!started) return { text: 'codev orchestrate needs a session someone is looking at (no ticks run in a `claude -p` run).' }
      const now = new Date(await $.clock.now()).toISOString()
      const ledger = newLedger(parsed.goal, selfId, now)
      // ORCHESTRATOR.md: ~/.config/codev/orchestrator/<run-id>.json, not the
      // session's working tree (nothing there ignores it). fs.write creates
      // the folders.
      if (home === null) home = (await $.env.get('HOME')) ?? ''
      run = { ledger, path: `${home}/.config/codev/orchestrator/${ledger.runId}.json` }
      await poll($)
      return {
        text: `Watch-only orchestrator on: ${parsed.goal}\nLedger: ${run.path} (written when a session's state changes). It spawns nothing and sends nothing; it reports sessions that need you. /codev orchestrate — status · /codev orchestrate stop`,
      }
    }
    if (parsed.cmd === 'orchestrate-status') {
      if (!run) return { text: 'No orchestrator run. Start one: /codev orchestrate <goal>' }
      await poll($)
      return { text: formatLedger(run.ledger, run.path) }
    }
    if (parsed.cmd === 'orchestrate-stop') {
      if (!run) return { text: 'No orchestrator run.' }
      const path = run.path
      run = null
      await poll($)
      return { text: `Orchestrator run stopped. The ledger stays at ${path}.` }
    }
    if (parsed.cmd === 'waiting') {
      await poll($)
      if (!cli) return { text: NOT_FOUND }
      const waiting = lastSessions
        .filter(s => s.sessionId !== selfId && bucketOf(s, statusOf(s.sessionId)) === 'waiting')
        .slice(0, 6)
      const rows = []
      for (const s of waiting) {
        const v = await runCli($, ['view', s.sessionId, '--last', '4'])
        rows.push({ session: s, lastReply: v && v.exitCode === 0 ? lastAssistant(v.stdout) : null })
      }
      return { text: formatWaiting(rows, await $.clock.now()) }
    }
    if (parsed.cmd === 'ask') {
      const r = await runCli($, ['show', parsed.target])
      if (!r || !cli) return { text: NOT_FOUND }
      let matches = parseShow(r.stdout)
      if (!matches && r.exitCode === 2) {
        // Ambiguous: the candidates come as JSON on stderr, `matches`.
        try {
          const err = JSON.parse(r.stderr) as { matches?: unknown[] }
          matches = parseShow(JSON.stringify({ sessions: err.matches ?? [] }))
        } catch {
          matches = null
        }
      }
      if (!matches) matches = []
      const home = (await $.env.get('HOME')) ?? ''
      await refreshHookStatus($, new Set(matches.map(m => m.sessionId)))
      const decision = decideAsk(matches, statusOf, selfId)
      if (decision.kind !== 'ask') return { text: decision.text }
      const t = decision.target
      const from = formatReference(self() ?? { sessionId: selfId ?? 'unknown', title: '' })
      const prompt = buildAskPrompt(
        t,
        parsed.question,
        cliShell(cli),
        `${home}/.claude/codev-status/${t.sessionId}.json`,
        from,
      )
      // The person typed `/codev ask`: the steps go to the model as a prompt
      // of their own. The engine refuses a submit from inside command.run
      // (it would wait on the turn this hook holds), so it is handed to the
      // next turn.complete / session.state event (submitPending).
      pendingPrompt = prompt
      $.clock.after(300, () => {
        void submitPending($)
      })
      return { text: `Asking "${t.title || t.sessionId.slice(0, 8)}" via SendMessage (${t.sendTo})…` }
    }
    if (parsed.cmd === 'find') {
      const r = await runCli($, ['search', parsed.query, '--limit', '8'], 30_000)
      if (!r) return { text: NOT_FOUND }
      if (r.exitCode !== 0) {
        let msg = r.stderr.trim()
        try {
          msg = (JSON.parse(msg) as { error?: string }).error ?? msg
        } catch {
          // Plain text error.
        }
        return { text: `codev session search: ${msg.split('\n')[0] || `exit ${r.exitCode}`}` }
      }
      return { text: formatSearch(parsed.query, parseSessionList(r.stdout)) }
    }
    const changed = await poll($)
    if (changed) delay = BASE_MS
    nextCliAt = (await $.clock.now()) + delay
    const b = await read($, band)
    if (b?.isHint) return { text: b.text }
    return { text: formatList(lastSessions, statusOf, selfId, await $.clock.now(), 8, selfState) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    start($)
    const b = await read($, band)
    if (!b || e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box>
        <Text color={b.waiting > 0 ? 'yellow' : undefined} dimColor={b.waiting === 0}>
          {b.text}
        </Text>
        {b.self ? <Text dimColor>{`  ·  this: ${b.self}`}</Text> : null}
      </Box>
    )
  })
}
