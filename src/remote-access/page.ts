/**
 * The remote page: one HTML shell, one stylesheet, one script, served by
 * server.ts behind the auth gate. Plain DOM, no framework, no inline script
 * or style (the CSP allows only 'self'). Mobile first: it is read on a phone
 * at least as often as on another computer.
 *
 * Every piece of session text is put on the page with `textContent`, never
 * `innerHTML` — transcripts are arbitrary text, some of it HTML.
 *
 * The script is kept free of backticks and `${` so it can live in a
 * template literal here.
 */

import { formatDuration } from '../cli/turn-lines';
import { ACCENT, LINE, SCROLLBAR_CSS, STATE, SURFACE, TEXT } from '../ui-tokens';

export const PAGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="${SURFACE.base}">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>CodeV</title>
<link rel="stylesheet" href="/app.css">
<script src="/app.js" defer></script>
</head>
<body>
<header id="bar">
  <button id="back" class="icon" hidden aria-label="Back to sessions">&#8592;</button>
  <div id="heading">
    <div id="title">CodeV sessions</div>
    <div id="sub"></div>
  </div>
  <span id="conn" title="Last refresh"></span>
</header>
<div id="missed" class="note" role="alert" hidden></div>
<main id="listView">
  <div id="searchWrap"><input id="q" type="search" placeholder="Search title, prompt, project" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
  <section id="attention" hidden>
    <h2>Needs attention</h2>
    <ul class="rows" id="attentionRows"></ul>
  </section>
  <ul class="rows" id="rows"></ul>
  <p id="empty" class="note" hidden></p>
</main>
<main id="detailView" hidden>
  <button id="older" class="older" hidden>Load older messages</button>
  <div id="msgs"></div>
  <div id="now" class="now" hidden></div>
  <p id="detailNote" class="note" hidden></p>
</main>
<footer id="replyBar" hidden>
  <form id="replyForm">
    <textarea id="replyText" rows="1" placeholder="Reply to this session"></textarea>
    <button id="replySend" type="submit">Send</button>
  </form>
  <div id="replyConfirm" hidden>
    <p id="replyRisk"></p>
    <div class="confirmRow">
      <button id="replyConfirmBtn" type="button"></button>
      <button id="replyCancel" type="button">Cancel</button>
    </div>
  </div>
  <div id="replyNote" class="note"></div>
</footer>
</body>
</html>
`;

export const UNPAIRED_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>CodeV — not paired</title></head>
<body>
<h1>CodeV remote access</h1>
<p>This device is not paired. On the Mac, open CodeV → Settings → Remote, and open the pairing link shown there on this device.</p>
<p>The link works only from your own tailnet account.</p>
</body></html>
`;

export const PAGE_CSS = `
:root { color-scheme: dark; --bg:${SURFACE.base}; --panel:${SURFACE.panel}; --line:${LINE.subtle}; --text:${TEXT.primary};
  --dim:${TEXT.secondary}; --border:${LINE.strong}; --field:${SURFACE.field}; --danger:${STATE.danger.text};
  --primary:${ACCENT.base}; --on-primary:${TEXT.onAccent}; --working:${STATE.working.text}; --idle:${STATE.live.text};
  --attn:${STATE.attention.text};
  /* The user's bubble: darker than SURFACE.selected so its dim timestamp keeps 4.5:1. */
  --user:#0e3a40; }
${SCROLLBAR_CSS}
* { box-sizing: border-box; }
[hidden] { display:none !important; }
html, body { margin:0; height:100%; background:var(--bg); color:var(--text);
  font: 15px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
body { display:flex; flex-direction:column; height:100dvh; }
#bar { display:flex; align-items:center; gap:8px; padding:10px 12px; padding-top:max(10px, env(safe-area-inset-top));
  border-bottom:1px solid var(--line); background:var(--panel); flex:0 0 auto; }
#heading { flex:1; min-width:0; }
#title { font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
#sub { font-size:12px; color:var(--dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
#conn { font-size:11px; color:var(--dim); flex:0 0 auto; }
#conn.err { color:var(--danger); }
button { font:inherit; color:var(--text); background:${SURFACE.control}; border:1px solid var(--border); border-radius:8px; padding:8px 12px; }
button:disabled { opacity:.5; }
.icon { font-size:20px; padding:4px 12px; }
main { flex:1 1 auto; overflow-y:auto; -webkit-overflow-scrolling:touch; }
#searchWrap { padding:10px 12px 4px; position:sticky; top:0; background:var(--bg); z-index:1; }
#q { width:100%; font-size:16px; padding:10px 12px; border-radius:10px; border:1px solid var(--border); background:var(--field); color:var(--text); }
h2 { font-size:12px; text-transform:uppercase; letter-spacing:.05em; color:var(--attn); margin:10px 12px 4px; }
.rows { list-style:none; margin:0; padding:0; }
.row { display:flex; gap:10px; padding:12px; border-bottom:1px solid var(--line); cursor:pointer; }
.row:active { background:${SURFACE.field}; }
.row.attn { background:rgba(255,159,10,.10); }
.dot { flex:0 0 10px; width:10px; height:10px; border-radius:50%; margin-top:6px; border:1px solid var(--border); }
.dot.live { background:var(--primary); border-color:var(--primary); }
.dot.working { background:var(--working); border-color:var(--working); animation:pulse 1.4s infinite; }
.dot.idle { background:var(--idle); border-color:var(--idle); }
.dot.needs-attention { background:var(--attn); border-color:var(--attn); animation:blink 1s infinite; }
@keyframes pulse { 50% { opacity:.4; } }
@keyframes blink { 50% { opacity:0; } }
.body { flex:1; min-width:0; }
.rtitle { font-weight:500; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; word-break:break-word; }
.rprompt { font-size:13px; color:var(--dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:2px; }
.meta { font-size:12px; color:var(--dim); margin-top:3px; display:flex; flex-wrap:wrap; gap:4px 8px; }
.chip { border:1px solid var(--border); border-radius:6px; padding:0 5px; }
.st-working { color:var(--working); } .st-idle { color:var(--idle); } .st-needs-attention { color:var(--attn); font-weight:600; }
.note { color:var(--dim); font-size:13px; padding:8px 12px; margin:0; }
.missed { display:block; color:var(--danger); text-decoration:none; overflow-wrap:anywhere; }
.older { display:block; margin:10px auto; }
#msgs { padding:8px 10px 16px; display:flex; flex-direction:column; gap:8px; }
.msg { max-width:92%; padding:8px 11px; border-radius:12px; white-space:pre-wrap; word-break:break-word; font-size:14px; }
.msg.user { align-self:flex-end; background:var(--user); }
.msg.assistant { align-self:flex-start; background:var(--panel); border:1px solid var(--line); }
.msg .when { display:block; font-size:11px; color:var(--dim); margin-top:4px; }
.msg .cut { color:var(--dim); font-style:italic; }
.line { font-size:13px; color:var(--dim); word-break:break-word; padding:0 4px; }
.line.progress { font-size:14px; color:var(--text); white-space:pre-wrap; }
.line.command, .line.output { font-family:ui-monospace, Menlo, monospace; font-size:12px; white-space:pre-wrap; }
.line.command { color:var(--text); }
.line .who { color:var(--working); }
.tools summary { cursor:pointer; padding:4px 0; }
.tools .call { font-family:ui-monospace, Menlo, monospace; font-size:12px; margin:2px 0 2px 12px; }
.ask { border:1px solid var(--line); border-radius:12px; padding:8px 11px; font-size:14px; background:var(--panel); word-break:break-word; }
.ask.open { border-color:var(--attn); }
.ask .state { font-size:12px; color:var(--dim); }
.ask.open .state { color:var(--attn); font-weight:600; }
.ask .q { margin-top:8px; white-space:pre-wrap; }
.ask .opt { margin:6px 0 0 6px; }
.ask .opt .desc { display:block; font-size:12px; color:var(--dim); }
.ask .opt.chosen .label { color:var(--idle); font-weight:600; }
.line.turn { font-size:12px; color:var(--dim); }
.now { padding:0 14px 12px; font-size:13px; }
.now.working { color:var(--working); animation:pulse 1.4s infinite; }
.now.needs-attention { color:var(--attn); font-weight:600; }
#replyBar { flex:0 0 auto; border-top:1px solid var(--line); background:var(--panel);
  padding:8px 10px; padding-bottom:max(8px, env(safe-area-inset-bottom)); }
#replyForm { display:flex; gap:8px; align-items:flex-end; }
#replyText { flex:1; font:inherit; font-size:16px; resize:none; max-height:40vh; padding:8px 10px; border-radius:10px;
  border:1px solid var(--border); background:var(--field); color:var(--text); }
#replySend { background:var(--primary); border-color:var(--primary); color:var(--on-primary); font-weight:600; }
#replyConfirm { margin-top:8px; padding:8px 10px; border:1px solid var(--attn); border-radius:10px; background:rgba(255,159,10,.10); }
#replyRisk { margin:0 0 8px; font-size:14px; }
.confirmRow { display:flex; gap:8px; }
#replyConfirmBtn { background:var(--attn); border-color:var(--attn); color:${SURFACE.list}; font-weight:600; }
#replyNote { padding:4px 2px 0; }
#replyNote:empty { display:none; }
@media (min-width: 760px) { body { max-width:900px; margin:0 auto; border-left:1px solid var(--line); border-right:1px solid var(--line); } }
`;

export const PAGE_JS = `
(function () {
  'use strict';
  var POLL_MS = 4000;
  var PAGE = 60;
  var $ = function (id) { return document.getElementById(id); };
  var state = { rows: [], q: '', replyAvailable: false, id: null, limit: PAGE,
    detailKey: '', busy: false, lastOk: 0, error: '', pending: null, loaded: false, drafts: {}, pasted: {}, lost: {}, missed: [], drawn: {}, open: {}, visit: 0 };
  // visit: goes up each time a session is opened, so an answer to an earlier visit is dropped.
  // drawn: the elements on the page, by item id; open: tool runs opened by hand.
  // loaded: the opened session's detail has arrived; nothing is sent before.
  // drafts: text typed and not sent, by session id. The box is one element for
  // every session, so leaving a session takes its text out of the box.
  // pasted: sessions into whose draft something long came at once (noteEdit).
  // Claude Code marks such text, and a reply that may hold it stays marked.
  // missed: replies whose bad answer came after the person had left: { id, title, said }. They stay until their session is opened.
  // lost: by session id, the last reply whose answer has not come, or that had arrived and is asked about: { text, attempt: its name }.
  // pending: a reply CodeV refused until confirmed: { id, text, confirm: 'busy' | 'resume', state }.
  // state is the confirmKey CodeV named; a 'busy' confirmation covers that state only.
  // Only the confirm button sends it again, unchanged, to the same session.
  var CONFIRM_OF = { 'confirm-busy': 'busy', 'confirm-resume': 'resume', 'confirm-again': 'again' };
  var CONFIRM_LABEL = { busy: 'Send anyway', resume: 'Resume with this message', again: 'Send it once more' };

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'x-codev-remote': '1' };
    if (opts.body) headers['content-type'] = 'application/json';
    return fetch(path, { method: opts.method || 'GET', headers: headers, body: opts.body,
      credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.status === 401) { location.reload(); }
        return { status: r.status, data: data };
      });
    });
  }

  function ago(ms) {
    if (!ms) return '';
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return s + 's ago';
    var m = Math.round(s / 60); if (m < 60) return m + 'm ago';
    var h = Math.round(m / 60); if (h < 48) return h + 'h ago';
    return Math.round(h / 24) + 'd ago';
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  var STATUS_TEXT = { 'working': 'working', 'idle': 'idle', 'needs-attention': 'needs attention' };

  function dotFor(row) {
    var d = el('span', 'dot');
    if (row.status) d.className += ' ' + row.status;
    else if (row.live) d.className += ' live';
    d.title = row.status ? STATUS_TEXT[row.status] : (row.live ? 'running' : 'not running');
    return d;
  }

  function rowEl(row) {
    var li = el('li', 'row' + (row.status === 'needs-attention' ? ' attn' : ''));
    li.appendChild(dotFor(row));
    var body = el('div', 'body');
    body.appendChild(el('div', 'rtitle', row.title));
    if (row.lastPrompt && row.lastPrompt !== row.title) body.appendChild(el('div', 'rprompt', row.lastPrompt));
    var meta = el('div', 'meta');
    if (row.status) meta.appendChild(el('span', 'st-' + row.status, STATUS_TEXT[row.status]));
    else if (row.live) meta.appendChild(el('span', '', 'running'));
    meta.appendChild(el('span', '', row.project));
    if (row.account) meta.appendChild(el('span', 'chip', row.account));
    meta.appendChild(el('span', '', ago(row.lastActivity)));
    body.appendChild(meta);
    li.appendChild(body);
    li.addEventListener('click', function () { location.hash = 's=' + row.id; });
    return li;
  }

  function renderList() {
    var attn = state.rows.filter(function (r) { return r.status === 'needs-attention'; });
    var rest = state.rows.filter(function (r) { return r.status !== 'needs-attention'; });
    var a = $('attentionRows'); a.textContent = '';
    attn.forEach(function (r) { a.appendChild(rowEl(r)); });
    $('attention').hidden = attn.length === 0;
    var list = $('rows'); list.textContent = '';
    rest.forEach(function (r) { list.appendChild(rowEl(r)); });
    var empty = $('empty');
    empty.hidden = state.rows.length > 0;
    empty.textContent = state.q ? 'No session matches.' : 'No sessions.';
    var live = state.rows.filter(function (r) { return r.live; }).length;
    $('sub').textContent = live + ' running' + (attn.length ? ' \\u00b7 ' + attn.length + ' need attention' : '');
  }

  function setConn() {
    var c = $('conn');
    if (state.error) { c.textContent = 'offline'; c.className = 'err'; c.title = state.error; }
    else { c.textContent = state.lastOk ? new Date(state.lastOk).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''; c.className = ''; }
  }

  function loadList() {
    var q = state.q;
    return api('/api/sessions?q=' + encodeURIComponent(q)).then(function (r) {
      if (q !== state.q || state.id) return;
      if (r.status !== 200) throw new Error(r.data.error || ('HTTP ' + r.status));
      state.rows = r.data.rows || [];
      state.replyAvailable = !!r.data.replyAvailable;
      state.error = ''; state.lastOk = Date.now();
      renderList();
    }).catch(function (e) { state.error = String(e && e.message || e); }).then(setConn);
  }

  function nearBottom(m) { return m.scrollHeight - m.scrollTop - m.clientHeight < 80; }

  function questionEl(i) {
    var b = el('div', 'ask ' + i.state);
    b.appendChild(el('div', 'state', i.state === 'open' ? 'Claude asks \\u2014 answer it in the session'
      : i.state === 'answered' ? 'Claude asked \\u00b7 you answered' : 'Claude asked \\u00b7 not answered'));
    i.questions.forEach(function (q) {
      b.appendChild(el('div', 'q', (q.header ? q.header + ' \\u00b7 ' : '') + q.question + (q.multiSelect ? ' (choose any)' : '')));
      q.options.forEach(function (o, n) {
        var row = el('div', 'opt' + (o.chosen ? ' chosen' : ''));
        row.appendChild(el('span', 'label', (o.chosen ? '\\u2713 ' : (n + 1) + '. ') + o.label));
        if (o.description) row.appendChild(el('span', 'desc', o.description));
        b.appendChild(row);
      });
      if (q.other) {
        var own = el('div', 'opt chosen');
        own.appendChild(el('span', 'label', '\\u2713 ' + q.other));
        b.appendChild(own);
      }
      if (q.note) b.appendChild(el('div', 'opt', 'Your note: ' + q.note));
    });
    return b;
  }

  function toolsEl(i) {
    if (i.count === 1) return el('div', 'line', i.calls[0]);
    var b = el('details', 'line tools');
    b.open = !!state.open[i.id];
    b.addEventListener('toggle', function () { state.open[i.id] = b.open; });
    b.appendChild(el('summary', '', i.count + ' tool calls \\u00b7 ' + i.summary));
    if (i.count > i.calls.length) b.appendChild(el('div', 'call', '\\u2026 ' + (i.count - i.calls.length) + ' earlier'));
    i.calls.forEach(function (c) { b.appendChild(el('div', 'call', c)); });
    return b;
  }

  function itemEl(i) {
    if (i.kind === 'question') return questionEl(i);
    if (i.kind === 'tools') return toolsEl(i);
    if (i.kind === 'user' || i.kind === 'assistant') {
      var m = el('div', 'msg ' + i.kind, i.text);
      if (i.truncated) m.appendChild(el('span', 'cut', '\\n[\\u2026 truncated]'));
      var when = i.timestamp ? new Date(i.timestamp).toLocaleString() : '';
      if (i.midTurn) when += (when ? ' \\u00b7 ' : '') + 'sent while Claude was working';
      if (when) m.appendChild(el('span', 'when', when));
      return m;
    }
    if (i.kind === 'note') {
      var n = el('div', 'line note-line');
      if (i.label) n.appendChild(el('span', 'who', i.label + ' '));
      n.appendChild(el('span', '', i.text));
      return n;
    }
    if (i.kind === 'turn') {
      var at = new Date(i.timestamp), today = at.toDateString() === new Date().toDateString();
      var done = !i.timestamp ? '' : ' \\u00b7 done ' + (today ? '' : at.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ') +
        at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return el('div', 'line turn', 'Worked for ' + i.duration + done);
    }
    var mark = i.kind === 'progress' ? '\\u2022 ' : i.kind === 'command' ? '\\u276f ' : '';
    return el('div', 'line ' + i.kind, mark + i.text);
  }

  // Only what changed is drawn again: a running turn answers every poll, and
  // redrawing it all would drop a text selection and close an opened run.
  var formatDuration = ${formatDuration.toString()};
  // "Working · 1m 20s · Bash yarn test"; drawn again each second by the timer below.
  function drawWorking() {
    var w = state.working;
    if (!w) return;
    var text = 'Working';
    if (w.since) text += ' \\u00b7 ' + formatDuration(Math.max(0, Date.now() - w.since));
    $('now').textContent = text + (w.step ? ' \\u00b7 ' + w.step : '\\u2026');
  }
  function newestStep(items) {
    var n = items.length - 1;
    while (n >= 0 && (items[n].kind === 'note' || (items[n].kind === 'user' && items[n].midTurn))) n -= 1;
    var last = items[n];
    if (last && last.kind === 'tools') return last.calls[last.calls.length - 1];
    return last && last.kind === 'progress' ? last.text : '';
  }

  function drawItems(items) {
    var box = $('msgs'), drawn = state.drawn, next = {};
    var els = items.map(function (i) {
      // The line of a turn says the date once its day is over.
      var sig = JSON.stringify(i) + (i.kind === 'turn' ? new Date().toDateString() : '');
      var had = drawn[i.id];
      next[i.id] = had && had.sig === sig ? had : { sig: sig, el: itemEl(i) };
      return next[i.id].el;
    });
    Object.keys(drawn).forEach(function (id) {
      if (!next[id] || next[id].el !== drawn[id].el) box.removeChild(drawn[id].el);
    });
    els.forEach(function (e, n) {
      if (box.children[n] !== e) box.insertBefore(e, box.children[n] || null);
    });
    state.drawn = next;
  }

  function renderDetail(d, mode) {
    var main = $('detailView');
    var stick = mode === 'first' || nearBottom(main);
    var prevHeight = main.scrollHeight, prevTop = main.scrollTop;
    $('title').textContent = d.title || '(untitled)';
    var bits = [];
    if (d.status) bits.push(STATUS_TEXT[d.status]); else if (d.live) bits.push('running'); else if (d.live === false) bits.push('not running');
    if (d.project) bits.push(d.project);
    if (d.account) bits.push(d.account);
    $('sub').textContent = bits.join(' \\u00b7 ');
    drawItems(d.items || []);
    var asks = (d.items || []).some(function (i) { return i.kind === 'question' && i.state === 'open'; });
    var now = $('now');
    now.hidden = d.status !== 'working' && d.status !== 'needs-attention';
    now.className = 'now ' + (d.status || '');
    // A question is only in the transcript while open when a hook makes
    // Claude Code write it early; without the text, say what is known.
    state.working = d.status === 'working' ? { since: d.workingSince, step: newestStep(d.items || []) } : null;
    if (state.working) drawWorking();
    else now.textContent = asks ? 'Waiting for your answer in the session.' : 'Waiting for you in the session: a permission prompt or a question.';
    $('older').hidden = !d.hasMore;
    var note = $('detailNote');
    note.hidden = (d.items || []).length > 0;
    note.textContent = 'No conversation text yet.';
    if (mode === 'older') main.scrollTop = prevTop + (main.scrollHeight - prevHeight);
    else if (stick) main.scrollTop = main.scrollHeight;
    setReplyState();
  }

  function loadDetail(mode) {
    var id = state.id, visit = state.visit, limit = state.limit;
    if (!id) return Promise.resolve();
    return api('/api/session?id=' + encodeURIComponent(id) + '&limit=' + state.limit +
      (mode === 'poll' && state.detailKey ? '&have=' + state.detailKey : '')).then(function (r) {
      // Also an answer asked for before 'Load older': it would take the older items away.
      if (visit !== state.visit || limit !== state.limit) return;
      if (r.status === 404) { state.detailKey = ''; $('detailNote').hidden = false; $('detailNote').textContent = 'Session not found.'; return; }
      if (r.status !== 200) throw new Error(r.data.error || ('HTTP ' + r.status));
      state.error = ''; state.lastOk = Date.now();
      if (r.data.unchanged) return;
      state.replyAvailable = !!r.data.replyAvailable;
      state.expired = r.data.expired === true;
      state.loaded = true;
      state.detailKey = r.data.key || '';
      renderDetail(r.data, mode);
    }).catch(function (e) { state.error = String(e && e.message || e); }).then(setConn);
  }

  function setReplyState() {
    // An expired session (not running, transcript cleaned up by Claude Code
    // and not archived) could only be resumed, and that would fail.
    var on = state.replyAvailable && !state.expired;
    $('replyText').disabled = !on;
    $('replySend').disabled = !on || !state.loaded || state.busy;
    $('replyConfirmBtn').disabled = !on || !state.loaded || state.busy;
    if (!state.loaded) return;
    if (!state.replyAvailable) $('replyNote').textContent = 'Replying is not available in this build.';
    else if (state.expired) $('replyNote').textContent = 'Claude Code cleaned up this session\u2019s transcript, so it cannot be resumed \u2014 no reply.';
    else if ($('replyNote').dataset.kind !== 'result') $('replyNote').textContent = '';
  }

  function route() {
    var m = /^#s=([0-9a-fA-F-]+)$/.exec(location.hash);
    var id = m ? m[1] : null;
    if (id === state.id) return;
    var box = $('replyText');
    if (state.id) { state.drafts[state.id] = box.value; box.value = ''; }
    if (id && state.drafts[id]) box.value = state.drafts[id];
    seen = box.value;
    state.id = id; state.visit += 1; state.limit = PAGE; state.detailKey = ''; state.expired = false; state.loaded = false;
    $('listView').hidden = !!id;
    $('detailView').hidden = !id;
    $('replyBar').hidden = !id;
    $('back').hidden = !id;
    $('replyNote').textContent = ''; delete $('replyNote').dataset.kind;
    clearPending();
    setReplyState();
    var was = state.missed.filter(function (m) { return m.id === id; })[0];
    if (was) { $('replyNote').dataset.kind = 'result'; $('replyNote').textContent = was.said; }
    state.missed = state.missed.filter(function (m) { return m !== was; }); drawMissed();
    if (id) {
      autoGrow();
      state.working = null; $('msgs').textContent = ''; state.drawn = {}; state.open = {}; $('now').hidden = true; $('title').textContent = 'Loading\\u2026'; $('sub').textContent = '';
      loadDetail('first');
    } else {
      $('title').textContent = 'CodeV sessions';
      renderList(); loadList();
    }
  }

  function clearPending() {
    state.pending = null;
    $('replyConfirm').hidden = true;
  }

  function showPending(p, risk) {
    state.pending = p;
    $('replyRisk').textContent = risk;
    $('replyConfirmBtn').textContent = CONFIRM_LABEL[p.confirm];
    $('replyConfirm').hidden = false;
  }

  // One POST. confirm is undefined on the first tap, 'busy' (with the state it
  // confirms) or 'resume' on the second; 'again' is a first tap, of words that had arrived before.
  function sendReply(text, confirm, confirmState) {
    var id = state.id;
    if (!text.trim() || !id || state.busy || state.expired || !state.loaded) return Promise.resolve();
    state.busy = true; setReplyState();
    // The same words after a request that failed: the same reply, or a second "ok"? Only the person knows. So the tap
    // brings the name of the first try, and CodeV sends the words if it never got that one, and asks if it did (once.ts).
    // Nothing confirmed goes with it. Each session has its own, a reply elsewhere does not end it. Once CodeV has asked,
    // only 'again' makes a new reply of the words: Cancel, or another tap on Send, does not.
    var tried = state.lost[id], again = confirm !== 'again' && !!tried && tried.text === text;
    if (!again) tried = state.lost[id] = { text: text, attempt: newAttempt() };
    var note = $('replyNote'); note.dataset.kind = 'result'; note.textContent = 'Sending\\u2026';
    var title = $('title').textContent;
    var body = { id: id, text: text };
    // Typed throughout: Claude gets it as the person's own words.
    if (!state.pasted[id]) body.typed = true;
    if (confirm && confirm !== 'again') body.confirm = confirm;
    if (confirm === 'busy') body.state = confirmState || '';
    body.attempt = tried.attempt;
    if (again) body.retry = true;
    return api('/api/reply', { method: 'POST', body: JSON.stringify(body) }).then(function (r) {
      var d = r.data || {};
      // Without 'ok' it is not what became of the reply. CodeV's own refusal (4xx) is certain, but 'wait a minute' says
      // nothing about an earlier try; words it cannot take at all (400, 413) never arrived. Anything else is an error on the way.
      var refused = r.status === 400 || r.status === 413 || (!again && r.status > 400 && r.status < 500);
      if (typeof d.ok !== 'boolean' && !refused) throw { answered: d.error || 'HTTP ' + r.status };
      if (d.via !== 'confirm-again') delete state.lost[id];
      if (id !== state.id) {
        // Sent after the person moved on: its kept draft is no longer one.
        if (d.ok && state.drafts[id] === text) { delete state.drafts[id]; delete state.pasted[id]; }
        if (!d.ok) missed(id, title, (d.maybeDelivered ? 'Not certain: ' : 'Not sent: ') + (d.message || d.error || ''));
        return;
      }
      var ask = !d.ok && CONFIRM_OF[d.via];
      if (ask) {
        // Not sent: CodeV wants a second, explicit tap. Say why, plainly.
        note.textContent = 'Not sent yet.';
        showPending({ id: id, text: text, confirm: ask, state: d.confirmKey || '' }, d.message || '');
        return;
      }
      clearPending();
      note.textContent = (d.ok ? 'Sent' : d.maybeDelivered ? 'Not certain' : 'Not sent') + (d.via ? ' via ' + d.via : '') + (d.message || d.error ? ': ' + (d.message || d.error) : '');
      if (d.ok) {
        // Only the text that was sent: what was typed since then is the next reply.
        if ($('replyText').value === text) { $('replyText').value = ''; delete state.pasted[id]; seen = ''; }
        autoGrow(); setTimeout(function () { loadDetail('poll'); }, 1500);
      }
    }).catch(function (err) {
      var said = 'Not certain: ' + (err && err.answered || 'the connection broke (' + (err && err.message || err) + ')') + '. It may have arrived. Send asks CodeV again, and does not send it twice without asking you.';
      if (id !== state.id) return missed(id, title, said);
      clearPending(); note.textContent = said;
    })
      .then(function () { state.busy = false; setReplyState(); });
  }

  // The words are still in that session's box; the reason is said here, and there when it is opened.
  function missed(id, title, said) {
    state.missed = state.missed.filter(function (m) { return m.id !== id; }).concat({ id: id, title: title, said: said });
    drawMissed();
  }
  function drawMissed() {
    var box = $('missed'); box.textContent = ''; box.hidden = !state.missed.length;
    state.missed.forEach(function (m) {
      var line = el('a', 'missed', 'Your reply to \\u201c' + m.title + '\\u201d \\u2014 ' + m.said); line.href = '#s=' + m.id;
      box.appendChild(line);
    });
  }

  function newAttempt() {
    var bytes = crypto.getRandomValues(new Uint8Array(16)), name = '';
    for (var i = 0; i < bytes.length; i++) name += (bytes[i] + 256).toString(16).slice(1);
    return name;
  }

  // What the box held at the last edit. Something long that came in with one
  // edit was not typed: a paste, a drop, an undo that brings one back
  // (the rule of src/written-text.ts).
  var seen = '';
  function noteEdit(now) {
    var from = 0, same = 0, most = Math.min(seen.length, now.length);
    while (from < most && seen[from] === now[from]) from++;
    while (same < most - from && seen[seen.length - 1 - same] === now[now.length - 1 - same]) same++;
    var added = now.slice(from, now.length - same);
    if (isLong(added)) state.pasted[state.id] = true;
    seen = now;
  }
  function isLong(text) { return text.length > 400 || text.split('\\n').length > 3; }
  // The paste itself: over a text that begins like it, only the rest would count.
  function notePaste(data) {
    var text = data ? data.getData('text/plain').replace(/\\r\\n?/g, '\\n') : '';
    if (isLong(text)) state.pasted[state.id] = true;
  }

  function autoGrow() {
    var t = $('replyText'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + 'px';
  }

  document.addEventListener('DOMContentLoaded', function () {
    var timer = null;
    $('q').addEventListener('input', function (e) {
      clearTimeout(timer);
      timer = setTimeout(function () { state.q = e.target.value.trim(); loadList(); }, 250);
    });
    $('back').addEventListener('click', function () {
      if (history.length > 1) history.back(); else location.hash = '';
    });
    $('older').addEventListener('click', function () {
      state.limit = Math.min(400, state.limit + PAGE);
      loadDetail('older');
    });
    $('replyText').addEventListener('paste', function (e) { notePaste(e.clipboardData); });
    $('replyText').addEventListener('drop', function (e) { notePaste(e.dataTransfer); });
    $('replyText').addEventListener('input', function () {
      autoGrow();
      noteEdit($('replyText').value);
      // An edited text is a new reply: it needs its own first tap.
      if (state.pending && $('replyText').value !== state.pending.text) {
        clearPending(); $('replyNote').textContent = '';
      }
    });
    $('replyForm').addEventListener('submit', function (e) {
      e.preventDefault();
      // Enter or Send is always a FIRST tap, even with a confirmation showing.
      clearPending();
      sendReply($('replyText').value);
    });
    $('replyConfirmBtn').addEventListener('click', function () {
      var p = state.pending;
      if (!p || p.id !== state.id || p.text !== $('replyText').value) { clearPending(); return; }
      sendReply(p.text, p.confirm, p.state);
    });
    $('replyCancel').addEventListener('click', function () {
      var again = state.pending && state.pending.confirm === 'again';
      clearPending(); $('replyNote').textContent = again ? 'Not sent a second time.' : 'Not sent.';
    });
    window.addEventListener('hashchange', route);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { if (state.id) loadDetail('poll'); else loadList(); }
    });
    setInterval(function () { if (!document.hidden && !$('now').hidden) drawWorking(); }, 1000);
    var inFlight = false;
    setInterval(function () {
      // One request at a time: a slow answer must not pile up behind the timer.
      if (document.hidden || inFlight) return;
      inFlight = true;
      (state.id ? loadDetail('poll') : loadList()).then(function () { inFlight = false; });
    }, POLL_MS);
    setReplyState();
    route();
    if (!state.id) loadList();
  });
})();
`;
