// `claude plugin test integrations/claude-code-mod`: the mod against the
// engine's test kit. The hooks below stand for the engine and the host: a
// synthetic `codev session list --live`, CodeV hook status files, a HOME.
import { expect, test } from 'claude-code/testing'

const HOME = '/Users/tester'
const APP = `${HOME}/Apps/CodeV.app`
const SELF = '00000000-0000-4000-8000-000000000000'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'

const LIST = JSON.stringify({
  total: 4,
  sessions: [
    { sessionId: SELF, title: 'this session', account: 'main', status: 'busy', lastActivity: null },
    { sessionId: A, title: 'needs a yes', account: 'main', status: 'idle', lastActivity: null },
    { sessionId: B, title: 'building', account: 'ff', status: 'busy', lastActivity: null },
    { sessionId: C, title: 'done', account: 'main', status: 'idle', lastActivity: null },
  ],
})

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

type Host = { argv: string[][]; statuses: (string | undefined)[]; copied: string[] }

// Answers every host call the mod makes; `cli` says whether the app exists.
function host(on: any, cli: boolean): Host {
  const seen: Host = { argv: [], statuses: [], copied: [] }
  on('env.get', () => ({ value: HOME }))
  on('session.info', () => ({ value: { transcriptPath: `${HOME}/.claude/projects/x/${SELF}.jsonl` } }))
  on('command.register', () => ({ value: { command: 'codev' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  // No clock.after answer: with nothing beneath, the poll timer never fires
  // here, so each test drives polls through /codev alone.
  on('clock.now', () => ({ value: Date.parse('2026-01-01T00:00:00Z') }))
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
    if (path.endsWith(`/codev-status/${A}.json`)) return { value: '{"status":"needs-attention","timestamp":1}' }
    if (path.endsWith(`/codev-status/${B}.json`)) return { value: '{"status":"working","timestamp":1}' }
    throw new Error('ENOENT')
  })
  on('fs.list', () => ({
    value: [
      { name: `${A}.json`, kind: 'file', size: 1, mtimeMs: 5, isLink: false },
      { name: `${B}.json`, kind: 'file', size: 1, mtimeMs: 5, isLink: false },
    ],
  }))
  on('process.run', (_: unknown, e: any) => {
    const argv = [...e.argv] as string[]
    seen.argv.push(argv)
    if (!cli) throw new Error('ENOENT')
    const sub = argv[argv.indexOf('session') + 1]
    if (sub === 'list') return { value: { exitCode: 0, stdout: LIST, stderr: '' } }
    if (sub === 'self')
      return { value: { exitCode: 0, stdout: JSON.stringify({ sessionId: SELF, title: 'this session' }), stderr: '' } }
    if (sub === 'show') {
      const target = argv[argv.indexOf('show') + 1]
      const rows = JSON.parse(LIST).sessions.filter((r: any) => r.title === target)
      const live = rows.map((r: any) => ({ ...r, live: true, sendTo: 'uds:/tmp/t.sock', oneTurnCommand: null }))
      return { value: { exitCode: live.length ? 0 : 1, stdout: live.length ? JSON.stringify({ sessions: live }) : '', stderr: '' } }
    }
    if (sub === 'search')
      return { value: { exitCode: 0, stdout: JSON.stringify({ total: 1, sessions: [{ sessionId: C, title: 'done', account: 'main' }] }), stderr: '' } }
    return { value: { exitCode: 2, stdout: '', stderr: '{"error":"bad"}' } }
  })
  return seen
}

test('the band names the waiting session and counts the rest, leaving this one out', async ($, on) => {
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
    expect(line?.text).toBe('CodeV · 1 waiting: needs a yes → /codev waiting · 1 working · 1 idle')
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
