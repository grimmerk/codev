// `claude plugin test integrations/claude-code-mod`: the mod against the
// engine's test kit. The hooks below stand for the engine and the host: a
// synthetic `codev session list --live`, CodeV hook status files, a HOME.
import { expect, mock, test } from 'claude-code/testing'

const HOME = '/Users/tester'
const APP = `${HOME}/Apps/CodeV.app`
const SELF = '00000000-0000-4000-8000-000000000000'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'

const NEW = '44444444-4444-4444-8444-444444444444'

type Row = { sessionId: string; title: string; account: string; status: string; lastActivity: null }
// What `codev session list --live` prints; a test may change a row.
const defaultRows = (): Row[] => [
  { sessionId: SELF, title: 'this session', account: 'main', status: 'busy', lastActivity: null },
  { sessionId: A, title: 'needs a yes', account: 'main', status: 'idle', lastActivity: null },
  { sessionId: B, title: 'building', account: 'ff', status: 'busy', lastActivity: null },
  { sessionId: C, title: 'done', account: 'main', status: 'idle', lastActivity: null },
]

// $.command.run as the person typing `/codev <args>`.
const run = ($: any, args: string) =>
  $.command.run({ command: 'codev', args, origin: { kind: 'composer' }, presentation: 'text' }) as Promise<{ text?: string }>

const BAND = {
  plugin: 'codev-sessions',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

// `current`: the session id the engine has bound now (a /clear changes it).
type Host = {
  argv: string[][]
  statuses: (string | undefined)[]
  copied: string[]
  current: string
  // Every $.fs.write (nothing touches a disk) and every toast.
  writes: { path: string; text: string }[]
  toasts: string[]
}

// CodeV's status files, by session id: what the hooks last wrote. A test
// changes an entry (and its mtime) the way a hook firing would.
type Files = Record<string, { text: string; mtimeMs: number }>
// The tests' clock, in Unix seconds: a `working` file older than 10 minutes
// reads as idle (the window's stale rule), so fixtures are written "now".
const T = Date.parse('2026-01-01T00:00:00Z')
const at = (status: string, ago = 0) => `{"status":"${status}","timestamp":${T / 1000 - ago}}`
const defaultFiles = (): Files => ({
  [A]: { text: at('needs-attention'), mtimeMs: 5 },
  [B]: { text: at('working'), mtimeMs: 5 },
})

// Answers every host call the mod makes; `cli` says whether the app exists.
// `clock: false` leaves $.clock to a test's mock.clock.
function host(on: any, cli: boolean, files: Files = defaultFiles(), clock = true, rows: Row[] = defaultRows()): Host {
  const seen: Host = { argv: [], statuses: [], copied: [], current: SELF, writes: [], toasts: [] }
  on('fs.write', (_: unknown, e: any) => {
    seen.writes.push({ path: String(e.path), text: String(e.text) })
    return { value: undefined }
  })
  on('ui.toast', (_: unknown, e: any) => {
    seen.toasts.push(String(e.text))
    return { value: undefined }
  })
  on('env.get', () => ({ value: HOME }))
  on('session.info', () => ({ value: { transcriptPath: `${HOME}/.claude/projects/x/${seen.current}.jsonl` } }))
  on('session.id', () => ({ value: seen.current }))
  on('session.attach', (_: unknown, e: any) => ({ clientId: e.clientId }))
  on('command.register', () => ({ value: { command: 'codev' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.state', (_: unknown, e: any) => ({ status: e.status }))
  // /clear: the engine binds a new session id in the same process. The kit
  // keeps a load's `{ id }` for the real core, so this stands for core by
  // moving the session's record and answering the one result a test may.
  on('session.load', () => {
    seen.current = NEW
    return { skip: 'the kit binds no conversation' }
  })
  // No clock.after answer: with nothing beneath, the poll timer never fires
  // here, so each test drives polls through /codev alone.
  if (clock) on('clock.now', () => ({ value: Date.parse('2026-01-01T00:00:00Z') }))
  on('ui.status', (_: unknown, e: any) => {
    seen.statuses.push(e.text)
    return { value: undefined }
  })
  on('ui.copy', (_: unknown, e: any) => {
    seen.copied.push(e.text)
    return { value: { isCopied: true } }
  })
  on('fs.stat', (_: unknown, e: any) => {
    if (cli && String(e.path).startsWith(APP)) return { value: { kind: 'file', size: 1, mtimeMs: 1 } }
    throw new Error('ENOENT')
  })
  on('fs.read', (_: unknown, e: any) => {
    const path = String(e.path)
    if (path.endsWith('/.config/codev/accounts.sh'))
      return { value: `ELECTRON_RUN_AS_NODE=1 "$HOME/Apps/CodeV.app/Contents/MacOS/CodeV" "$HOME/Apps/CodeV.app/Contents/Resources/cli/codev-session.js" "$@"` }
    const m = path.match(/\/\.claude\/codev-status\/([0-9a-f-]{36})\.json$/)
    const f = m?.[1] ? files[m[1]] : undefined
    if (f) return { value: f.text }
    throw new Error('ENOENT')
  })
  on('fs.list', () => ({
    value: Object.entries(files).map(([sid, f]) => ({ name: `${sid}.json`, kind: 'file', size: 1, mtimeMs: f.mtimeMs, isLink: false })),
  }))
  on('process.run', (_: unknown, e: any) => {
    const argv = [...e.argv] as string[]
    seen.argv.push(argv)
    if (!cli) throw new Error('ENOENT')
    const sub = argv[argv.indexOf('session') + 1]
    if (sub === 'list') return { value: { exitCode: 0, stdout: JSON.stringify({ total: rows.length, sessions: rows }), stderr: '' } }
    if (sub === 'self')
      return { value: { exitCode: 0, stdout: JSON.stringify({ sessionId: SELF, title: 'this session' }), stderr: '' } }
    if (sub === 'show') {
      const target = argv[argv.indexOf('show') + 1]
      const live = rows.filter((r: any) => r.title === target).map((r: any) => ({ ...r, live: true, sendTo: 'uds:/tmp/t.sock', oneTurnCommand: null }))
      return { value: { exitCode: live.length ? 0 : 1, stdout: live.length ? JSON.stringify({ sessions: live }) : '', stderr: '' } }
    }
    if (sub === 'search')
      return { value: { exitCode: 0, stdout: JSON.stringify({ total: 1, sessions: [{ sessionId: C, title: 'done', account: 'main' }] }), stderr: '' } }
    return { value: { exitCode: 2, stdout: '', stderr: '{"error":"bad"}' } }
  })
  return seen
}

test('the band names the waiting session and counts the rest, this one included', async ($, on) => {
  const seen = host(on, true)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const listed = await run($, '')

  // The app accounts.sh names is run as plain Node.
  const first = seen.argv.find(a => a.includes('list'))
  expect(first?.[0]).toBe(`${APP}/Contents/MacOS/CodeV`)
  expect(listed.text).toContain('waiting (1)')
  expect(listed.text).toContain('(this session)')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const line = await ui.find({ type: 'Text', text: /CodeV/ })
    // This session has no status file and no engine state yet: its registration (busy) counts it.
    expect(line?.text).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 2 working · 1 idle')
    const me = await ui.find({ type: 'Text', text: /this:/ })
    expect(me?.text).toBe('  ·  this: this session · 00000000')
    await ui.unmount()
  }
})

test('/codev find and /codev copy', async ($, on) => {
  const seen = host(on, true)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const found = await run($, 'find some words')
  expect(found.text).toBe('done  33333333 main')
  const search = seen.argv.find(a => a.includes('search'))
  expect(search?.slice(-4)).toEqual(['search', 'some words', '--limit', '8'])

  const copied = await run($, 'copy')
  expect(seen.copied).toEqual([`this session (${SELF})`])
  expect(copied.text).toBe(`Copied: this session (${SELF})`)
})

test('with no CLI anywhere, the band is a one-line hint', async ($, on) => {
  host(on, false)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = await run($, '')
  expect(r.text).toMatch(/CodeV CLI not found/)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /not found/ }))?.text).toMatch(/README/)
  await ui.unmount()
})

test('/codev ask refuses a session waiting on the person, and goes ahead for an idle one', async ($, on) => {
  host(on, true)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const refused = await run($, 'ask "needs a yes" what is 2+2?')
  expect(refused.text).toMatch(/waiting for you/)
  expect(refused.text).toMatch(/never answers/)
  const ok = await run($, 'ask done what is 2+2?')
  expect(ok.text).toBe('Asking "done" via SendMessage (uds:/tmp/t.sock)…')
  const missing = await run($, 'ask nobody hi')
  expect(missing.text).toBe('No session matches that title or id.')
})

const bandLine = async ($: any) => {
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const text = (await ui.find({ type: 'Text', text: /CodeV/ }))?.text
  await ui.unmount()
  return text
}
const lists = (seen: Host) => seen.argv.filter(a => a.includes('list')).length

test('a status file change shows within one 2 s tick, without running the CLI again', async ($, on) => {
  const files = defaultFiles()
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, files, false)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000) // the first poll: the CLI, then the files
  expect(lists(seen)).toBe(1)
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 2 working · 1 idle')

  // The person answers A's dialog: PostToolBatch writes working, then Stop idle.
  files[A] = { text: at('working'), mtimeMs: 6 }
  await clock.advance(2_000)
  expect(await bandLine($)).toBe('CodeV · 0 waiting · 3 working · 1 idle')
  files[A] = { text: at('idle'), mtimeMs: 7 }
  files[B] = { text: at('idle'), mtimeMs: 7 }
  await clock.advance(2_000)
  expect(await bandLine($)).toBe('CodeV · 0 waiting · 1 working · 3 idle')
  expect(lists(seen)).toBe(1) // ticks read files only

  // The CLI comes back on its own cadence (15 s after the first poll).
  await clock.advance(12_000)
  expect(lists(seen)).toBe(2)
})

test("this session's state change shows at once, from the engine, not a file", async ($, on) => {
  const files = defaultFiles()
  files[SELF] = { text: at('idle'), mtimeMs: 5 }
  const clock = mock.clock(on, { now: T })
  host(on, true, files, false)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000)
  // Its file still says idle (the hook has not written yet).
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 1 working · 2 idle')
  await $.session.state({ status: 'busy' })
  await clock.settle()
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 2 working · 1 idle')
  await $.session.state({ status: 'idle' })
  await clock.settle()
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 1 working · 2 idle')
})

test('after /clear (session.load) this session is the new id: counted once, shown, and never asked', async ($, on) => {
  const rows = defaultRows()
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, defaultFiles(), false, rows)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000)
  expect(lists(seen)).toBe(1)
  await $.session.load({ messages: [] }).catch(() => undefined)
  await $.session.state({ status: 'busy' })
  await clock.settle()
  // Before any poll: the old id's row is this session under its new id, counted once.
  expect(lists(seen)).toBe(1)
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 2 working · 1 idle')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /this:/ }))?.text).toBe('  ·  this: 44444444')
  await ui.unmount()
  // The next tick polls at once (not up to a minute later); the CLI lists the new id.
  rows[0] = { ...rows[0]!, sessionId: NEW, title: 'cleared' }
  await clock.advance(2_000)
  expect(lists(seen)).toBe(2)
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 2 working · 1 idle')
  expect((await run($, 'ask cleared hi')).text).toBe('That is this session.')
})

test('a `claude -p` run (not interactive) starts no polling: no CLI, no ticks', async ($, on) => {
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, defaultFiles(), false)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(60_000)
  expect(lists(seen)).toBe(0)
  expect((await run($, 'orchestrate "x"')).text).toMatch(/needs a session someone is looking at/)
  // /codev still answers when called.
  expect((await run($, '')).text).toContain('waiting (1)')
  expect(lists(seen)).toBe(1)
})

test('a background session starts polling when a viewer attaches, or when the band is first drawn', async ($, on) => {
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, defaultFiles(), false)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(10_000)
  expect(lists(seen)).toBe(0)
  await $.session.attach({ surface: 'terminal', clientId: 'terminal:default' })
  await clock.advance(1_000)
  expect(lists(seen)).toBe(1)
})

test('the band drawn for the first time starts polling (no attach event seen)', async ($, on) => {
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, defaultFiles(), false)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(10_000)
  expect(lists(seen)).toBe(0)
  await bandLine($)
  await clock.advance(1_000)
  expect(lists(seen)).toBe(1)
})

test('a registration wait the hook never writes (input needed, a dialog) shows while the file is older than the poll', async ($, on) => {
  const files = defaultFiles()
  files[A] = { text: at('idle'), mtimeMs: T - 60_000 }
  const rows = defaultRows()
  rows[1] = { ...rows[1]!, status: 'waiting' }
  const clock = mock.clock(on, { now: T })
  host(on, true, files, false, rows)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000)
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 2 working · 1 idle')
})

test('a status file from a session the last poll did not list makes the next tick poll', async ($, on) => {
  const files = defaultFiles()
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, files, false)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000)
  expect(lists(seen)).toBe(1)
  // An old file of a session that ended long ago changes nothing.
  // (Two ticks: the one that reads it, and the one that would poll.)
  files['55555555-5555-4555-8555-555555555555'] = { text: at('idle'), mtimeMs: T - 600_000 }
  await clock.advance(4_000)
  expect(lists(seen)).toBe(1)
  // A new session's first hook write: polled at the next tick, not 15 s later.
  files['66666666-6666-4666-8666-666666666666'] = { text: at('working'), mtimeMs: T + 5_500 }
  await clock.advance(4_000)
  expect(lists(seen)).toBe(2)
})

test("a poll's registration `waiting` does not outlive the hook file: approved -> not waiting at the next tick", async ($, on) => {
  const files = defaultFiles()
  const rows = defaultRows()
  rows[1] = { ...rows[1]!, status: 'waiting' }
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, files, false, rows)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000)
  expect(await bandLine($)).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 2 working · 1 idle')
  // The person approves; PostToolBatch writes working, after that poll. The CLI's row still says waiting.
  files[A] = { text: at('working'), mtimeMs: T + 2_000 }
  await clock.advance(2_000)
  expect(lists(seen)).toBe(1)
  expect(await bandLine($)).toBe('CodeV · 0 waiting · 3 working · 1 idle')
})

test('the watch-only ledger lives under ~/.config/codev/orchestrator/ and escalates a wait answered between CLI polls', async ($, on) => {
  const files = defaultFiles()
  files[A] = { text: at('idle'), mtimeMs: 5 }
  const clock = mock.clock(on, { now: T })
  const seen = host(on, true, files, false)
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000)
  const started = await run($, 'orchestrate "watch it"')
  expect(started.text).toContain(`${HOME}/.config/codev/orchestrator/`)
  const path = seen.writes[0]?.path ?? ''
  expect(path.startsWith(`${HOME}/.config/codev/orchestrator/`)).toBe(true)
  expect(path).toMatch(/watch-it\.json$/)
  const lists0 = lists(seen)
  const writes0 = seen.writes.length

  // A quiet tick rewrites nothing.
  await clock.advance(2_000)
  expect(seen.writes.length).toBe(writes0)

  // A asks and is answered within 4 s, long before the next CLI poll.
  files[A] = { text: at('needs-attention'), mtimeMs: 6 }
  await clock.advance(2_000)
  files[A] = { text: at('working'), mtimeMs: 7 }
  await clock.advance(2_000)
  expect(lists(seen)).toBe(lists0)
  expect(seen.toasts.some(t => t.includes('Needs you: needs a yes'))).toBe(true)
  const last = JSON.parse(seen.writes[seen.writes.length - 1]!.text)
  expect(last.escalations.map((x: any) => x.sessionId)).toEqual([A])
  await run($, 'orchestrate stop')
})
