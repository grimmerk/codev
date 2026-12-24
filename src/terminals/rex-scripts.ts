/**
 * The Lua scripts CodeV hands to `rex do -e`. Each does in one process what
 * took three to ten calls of the CLI, and a process costs 0.1 s on a quiet
 * Mac and over half a second on a busy one.
 *
 * `rex.call` gives the server's answer, or nil and a sentence. Every script
 * answers with a table; `error` in it says what stopped it. Method names and
 * shapes: `rex api describe <method>`, server 1.0.1.
 */

/** Where a block is, what runs in it, and which apps are connected. Changes nothing. */
export const PEEK = `
local block = rex.args.block
local found, e = rex.call("target.resolve", { queries = { block }, kinds = { "session" } })
local hit = found and found.results and found.results[1]
if not hit then return { error = tostring(e or "no answer") } end
if hit.status ~= "resolved" then return { error = tostring(hit.reason or "the pane is gone") } end
local session = hit.target.session_id
local at, e1 = rex.call("session.attach", { session_id = session })
if not at then return { error = tostring(e1 or "no answer") } end
local view, e2 = rex.call("session.view", { session_id = session })
if not view then return { error = tostring(e2 or "no answer") } end
local about, e3 = rex.call("session.describe_block", { session_id = session, block_id = block })
if not about then return { error = tostring(e3 or "no answer") } end
local runs, e4 = rex.call("block.method", { session_id = session, block_id = block, method = "process" })
if not runs then return { error = tostring(e4 or "no answer") } end
local apps = rex.call("client.list", { kinds = { "app" } })
return {
  session = session, window = about.block.window_id, tabs = #(view.windows or {}),
  root = runs.child and runs.child.pid, clients = apps and apps.clients,
}`;

/**
 * Make a block the active one of its session and, with `client`, have that
 * app go to its session and tab. The app keeps an active tab of its own for
 * each session, so the tab has to be named. `refused`: what the app said.
 */
export const SHOW = `
local a = rex.args
local at, e1 = rex.call("session.attach", { session_id = a.session })
if not at then return { error = tostring(e1 or "no answer") } end
local ok, e2 = rex.call("session.focus_block", { session_id = a.session, block_id = a.block })
if not ok then return { error = tostring(e2 or "no answer") } end
if not a.client then return {} end
local done, e3 = rex.call("client.perform", {
  client_id = a.client, action = "session.select", timeout_ms = 5000, origin = "cli",
  args = { session_id = a.session, window_id = a.window },
})
if not done then return { refused = tostring(e3 or "no answer") } end
return {}`;

/**
 * Open a tab in `cwd`, in the session an app of this Mac shows (`local`: the
 * pids of its Rex processes; else the first; a new one
 * when there is none), type `command` into its shell and press Enter.
 * `block` in the answer: the tab is there, whatever `error` says.
 */
export const LAUNCH = `
local a = rex.args
local list, e = rex.call("session.list")
if not list then return { error = tostring(e or "no answer") } end
local sessions = list.sessions or {}
local apps = rex.call("client.list", { kinds = { "app" } })
local clients = apps and apps.clients or {}
local here, shown = {}, {}
for _, pid in ipairs(a["local"] or {}) do here[pid] = true end
for _, c in ipairs(clients) do
  if c.principal and here[c.principal.pid] then
    for _, s in ipairs(c.session_ids or {}) do shown[s] = true end
  end
end
local session = sessions[1] and sessions[1].session_id
for _, s in ipairs(sessions) do
  if shown[s.session_id] then session = s.session_id break end
end
local tab = { block = { flavor = "com.superlogical.terminal.shell", options = { cwd = a.cwd } } }
local made, e1
if session then
  local at, e0 = rex.call("session.attach", { session_id = session })
  if not at then return { error = tostring(e0 or "no answer") } end
  made, e1 = rex.call("session.new_window", { session_id = session, layout = tab })
else
  local new
  new, e1 = rex.call("session.create", { initial_windows = { { layout = tab } } })
  if new then
    session = new.session_id
    made = new.initial_windows and new.initial_windows[1]
    rex.call("session.attach", { session_id = session })
  end
end
if not made then return { error = tostring(e1 or "Rex opened no tab") } end
local block = made.block_ids and made.block_ids[1]
if not block then return { error = "the new tab has no terminal" } end
local out = { session = session, window = made.window_id, block = block, clients = clients }
local typed, e2 = rex.call("block.method", { session_id = session, block_id = block, method = "write", args = { data = a.command } })
if not typed then out.error = tostring(e2 or "no answer") return out end
local entered, e3 = rex.call("block.event", { session_id = session, block_id = block, event = { type = "key", payload = { key = "enter" } } })
if not entered then out.error = tostring(e3 or "no answer") end
return out`;
