/**
 * Sessions tab: one session's conversation, and a box to reply to it (⌘O, or
 * "Show conversation" in the row's right-click menu).
 *
 * It is a third view of the same session the detail panels show, opened from
 * the same hook (`useSessionIdentityUi` in session-identity-ui.tsx), but a
 * full-window layer rather than one of those two hosts: a transcript needs
 * the whole window, and a 640px dialog of copy rows does not fit it.
 *
 * Everything about the file lives in main (transcript-pages.ts): this side
 * asks for the last page, asks again for "earlier" when scrolled to the top,
 * and polls for appended lines while open. Sending goes through
 * `deliverReply` (session-reply.ts), which decides where the text can go
 * and refuses with a reason when it should not go anywhere yet; two of those
 * reasons — a busy session, a stopped one — become a second, explicit
 * button here.
 */
import { FC, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import type { CommitDiff, MemoryChange, MemoryChangesResult } from './cli/memsaga-changes';
import type { ReplyResult } from './session-reply';
import type { ToolResultInfo, TranscriptItem, TranscriptPage } from './transcript-pages';
import { replyDrafts } from './reply-drafts';
import { EXPIRED_HINT } from './session-expired';
import { findStartAfterJump, jumpLanding, jumpNeedsEarlier, JumpTo, stepFindFrom } from './search-result-snippets';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, RAISED_HINT_TEXT_COLOR, STATE, SURFACE, TEXT } from './ui-tokens';

export interface ConversationTarget {
  sessionId: string;
  project: string;
  accountLabel?: string;
  title?: string;
  /**
   * Not running, and its transcript is gone from every account and from the
   * archive (the row's `expired` marker, #135): a reply could only resume
   * it, and the resume would fail — so there is no reply box.
   */
  expired?: boolean;
  /**
   * Open at this message rather than at the end: a full-text search hit
   * (search-result-snippets.ts). Earlier pages are read until the line is
   * loaded; the item is outlined and its words go in the Find box.
   */
  jumpTo?: JumpTo;
}

/** A jump stops reading earlier pages after this many (a runaway guard). */
const MAX_JUMP_PAGES = 400;

const MONO = 'Menlo, Monaco, "Courier New", monospace';
const DIM = HINT_TEXT_COLOR;
const POLL_MS = 1500;
/** While new messages arrive, the memory list is asked for again at most this often. */
const MEMORY_REFRESH_MS = 20_000;

const formatTime = (iso: string): string => {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString()
    ? hm
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
};

/** The searchable text of one item. */
const itemText = (item: TranscriptItem): string =>
  item.kind === 'tool' ? `${item.name} ${item.summary}` : item.text;

const markdownComponents = {
  code({ inline, children }: any) {
    return inline ? (
      <code style={{ fontFamily: MONO, fontSize: FONT.sm, background: SURFACE.field, padding: '0 3px', borderRadius: RADIUS.chip }}>
        {children}
      </code>
    ) : (
      <code style={{ fontFamily: MONO, fontSize: FONT.sm }}>{children}</code>
    );
  },
  pre: ({ children }: any) => (
    <pre
      style={{
        background: SURFACE.list,
        border: `1px solid ${LINE.subtle}`,
        borderRadius: RADIUS.control,
        padding: '6px 8px',
        // Wrapped rather than scrolled sideways: a horizontal scrollbar per
        // code block was the noisiest thing in the view, and a reader here
        // skims rather than edits.
        overflowX: 'hidden',
        margin: '4px 0',
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
      }}
    >
      {children}
    </pre>
  ),
  p: ({ children }: any) => <p style={{ margin: '4px 0' }}>{children}</p>,
  ul: ({ children }: any) => <ul style={{ margin: '4px 0', paddingLeft: '20px' }}>{children}</ul>,
  ol: ({ children }: any) => <ol style={{ margin: '4px 0', paddingLeft: '20px' }}>{children}</ol>,
  h1: ({ children }: any) => <div style={{ fontWeight: 600, fontSize: FONT.lg, margin: '6px 0 2px' }}>{children}</div>,
  h2: ({ children }: any) => <div style={{ fontWeight: 600, fontSize: FONT.heading, margin: '6px 0 2px' }}>{children}</div>,
  h3: ({ children }: any) => <div style={{ fontWeight: 600, margin: '6px 0 2px' }}>{children}</div>,
  a: ({ children, href }: any) => <span title={href} style={{ color: STATE.info.text }}>{children}</span>,
  table: ({ children }: any) => <table style={{ borderCollapse: 'collapse', margin: '4px 0' }}>{children}</table>,
  th: ({ children }: any) => <th style={{ border: `1px solid ${LINE.default}`, padding: '2px 6px' }}>{children}</th>,
  td: ({ children }: any) => <td style={{ border: `1px solid ${LINE.default}`, padding: '2px 6px' }}>{children}</td>,
  blockquote: ({ children }: any) => (
    <blockquote style={{ borderLeft: `3px solid ${LINE.default}`, margin: '4px 0', paddingLeft: '8px', color: TEXT.muted }}>
      {children}
    </blockquote>
  ),
};

const Message: FC<{ item: Extract<TranscriptItem, { kind: 'user' | 'assistant' }>; current: boolean }> = ({ item, current }) => {
  const isUser = item.kind === 'user';
  return (
    <div
      data-conv-item={item.id}
      style={{
        margin: '6px 0',
        padding: '6px 10px',
        borderRadius: RADIUS.panel,
        background: isUser ? STATE.list.bg : 'transparent',
        border: current ? `1px solid ${STATE.warn.text}` : '1px solid transparent',
        fontSize: FONT.md,
        color: TEXT.primary,
        lineHeight: 1.45,
        wordBreak: 'break-word',
      }}
    >
      <div style={{ fontSize: FONT.xs, color: DIM, marginBottom: '2px' }}>
        {isUser ? 'You' : 'Claude'}
        {item.timestamp && <span style={{ marginLeft: '8px' }}>{formatTime(item.timestamp)}</span>}
      </div>
      {isUser ? (
        // A user's prompt is shown as typed: markdown in it is usually not meant as formatting.
        <div style={{ whiteSpace: 'pre-wrap' }}>{item.text}</div>
      ) : (
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
          {item.text}
        </ReactMarkdown>
      )}
    </div>
  );
};

const ToolRow: FC<{
  item: Extract<TranscriptItem, { kind: 'tool' }>;
  result?: ToolResultInfo;
  open: boolean;
  current: boolean;
  onToggle: () => void;
}> = ({ item, result, open, current, onToggle }) => (
  <div data-conv-item={item.id} style={{ margin: '1px 0', border: current ? `1px solid ${STATE.warn.text}` : '1px solid transparent', borderRadius: RADIUS.control }}>
    <div
      role="button"
      tabIndex={-1}
      onClick={onToggle}
      title={open ? 'Hide the input and result' : 'Show the input and result'}
      style={{
        display: 'flex',
        gap: '6px',
        padding: '1px 10px',
        cursor: 'pointer',
        fontSize: FONT.sm,
        color: result?.isError ? STATE.danger.text : '#9a9a9a',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
      }}
    >
      <span style={{ width: '10px', flexShrink: 0 }}>{open ? '▾' : '▸'}</span>
      <span style={{ color: STATE.lineage.text, flexShrink: 0 }}>{item.name}</span>
      <span style={{ fontFamily: MONO, overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.summary}</span>
      {!result && <span style={{ color: HINT_TEXT_COLOR, flexShrink: 0 }}>…</span>}
    </div>
    {open && (
      <div style={{ padding: '2px 10px 6px 26px' }}>
        <div style={{ fontSize: FONT.xs, color: DIM }}>input</div>
        <pre style={{ fontFamily: MONO, fontSize: FONT.sm, color: TEXT.body, background: SURFACE.list, padding: '4px 6px', margin: '2px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-all', borderRadius: RADIUS.chip }}>
          {item.input}
        </pre>
        <div style={{ fontSize: FONT.xs, color: DIM }}>{result ? (result.isError ? 'result (error)' : 'result') : 'no result yet'}</div>
        {result && (
          <pre style={{ fontFamily: MONO, fontSize: FONT.sm, color: result.isError ? STATE.danger.text : TEXT.body, background: SURFACE.list, padding: '4px 6px', margin: '2px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-all', borderRadius: RADIUS.chip, maxHeight: '300px', overflowY: 'auto' }}>
            {result.text || '(empty)'}
          </pre>
        )}
      </div>
    )}
  </div>
);

const STATUS_COLOR: Record<string, string> = { A: STATE.live.text, M: STATE.warn.text, D: STATE.danger.text };

const diffLineColor = (line: string): string => {
  if (line.startsWith('+++') || line.startsWith('---')) return '#9a9a9a';
  if (line.startsWith('+')) return STATE.live.text;
  if (line.startsWith('-')) return STATE.danger.text;
  if (line.startsWith('@@')) return STATE.info.text;
  if (line.startsWith('diff --git')) return STATE.lineage.text;
  return '#bbb';
};

/** One commit's patch, as text: never Markdown, never HTML. */
const DiffText: FC<{ diff: CommitDiff }> = ({ diff }) => (
  <pre
    style={{
      fontFamily: MONO,
      fontSize: FONT.sm,
      background: SURFACE.list,
      padding: '4px 6px',
      margin: '4px 0 2px',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-all',
      borderRadius: RADIUS.chip,
      maxHeight: '420px',
      overflowY: 'auto',
    }}
  >
    {diff.text
      ? diff.text.split('\n').map((line, i) => (
          <div key={i} style={{ color: diffLineColor(line), minHeight: '1em' }}>
            {line}
          </div>
        ))
      : '(no textual change)'}
    {diff.truncated && (
      <div style={{ color: STATE.warn.text, fontStyle: 'italic', marginTop: '4px' }}>
        (diff cut at 256 KB)
      </div>
    )}
  </pre>
);

const MemoryCommit: FC<{
  change: MemoryChange;
  open: boolean;
  diff: CommitDiff | 'loading' | 'failed' | undefined;
  onToggle: () => void;
}> = ({ change, open, diff, onToggle }) => {
  const count = change.files.length + change.moreFiles;
  return (
    <div style={{ margin: '4px 0', padding: '4px 8px', border: `1px solid ${LINE.subtle}`, borderRadius: RADIUS.control }}>
      <div
        role="button"
        tabIndex={-1}
        onClick={onToggle}
        title={open ? 'Hide the diff' : 'Show the diff'}
        style={{ display: 'flex', gap: '8px', cursor: 'pointer', fontSize: FONT.sm, color: TEXT.body }}
      >
        <span style={{ width: '10px', flexShrink: 0 }}>{open ? '▾' : '▸'}</span>
        <span>{formatTime(change.at)}</span>
        <span style={{ color: DIM }}>
          {count} file{count === 1 ? '' : 's'}
          {change.event && change.event !== 'Stop' ? ` · ${change.event}` : ''}
        </span>
        <span style={{ flex: 1 }} />
        <span style={{ fontFamily: MONO, color: HINT_TEXT_COLOR }}>{change.sha.slice(0, 8)}</span>
      </div>
      <div style={{ paddingLeft: '18px', marginTop: '2px' }}>
        {change.files.map((f) => (
          <div
            key={`${f.status}:${f.path}`}
            style={{ fontFamily: MONO, fontSize: FONT.sm, color: TEXT.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
            title={f.path}
          >
            <span style={{ color: STATUS_COLOR[f.status[0]] ?? TEXT.muted, display: 'inline-block', width: '16px' }}>{f.status}</span>
            {f.path}
          </div>
        ))}
        {change.moreFiles > 0 && (
          <div style={{ fontSize: FONT.xs, color: DIM }}>… and {change.moreFiles} more</div>
        )}
        {open &&
          (diff === undefined || diff === 'loading' ? (
            <div style={{ fontSize: FONT.xs, color: DIM, margin: '4px 0' }}>Reading the diff…</div>
          ) : diff === 'failed' ? (
            <div style={{ fontSize: FONT.xs, color: STATE.danger.text, margin: '4px 0' }}>Could not read the diff.</div>
          ) : (
            <DiffText diff={diff} />
          ))}
      </div>
    </div>
  );
};

/**
 * The "Memory changes" tab: what memsaga recorded for this session — one
 * commit per turn that changed a memory file, CLAUDE.md or a skill. Read-only.
 */
const MemoryChanges: FC<{
  sessionId: string;
  result: MemoryChangesResult;
  refreshing: boolean;
  onRefresh: () => void;
}> = ({ sessionId, result, refreshing, onRefresh }) => {
  const [openSha, setOpenSha] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Record<string, CommitDiff | 'loading' | 'failed'>>({});
  const toggle = async (sha: string) => {
    if (openSha === sha) return setOpenSha(null);
    setOpenSha(sha);
    if (diffs[sha] && diffs[sha] !== 'failed') return;
    setDiffs((d) => ({ ...d, [sha]: 'loading' }));
    let got: CommitDiff | null = null;
    try {
      got = await window.electronAPI.memsagaDiff(sessionId, sha);
    } catch {
      got = null;
    }
    setDiffs((d) => ({ ...d, [sha]: got ?? 'failed' }));
  };
  const n = result.changes.length;
  return (
    <Fragment>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: FONT.sm, color: DIM, margin: '2px 0 6px' }}>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={result.repo}>
          {n} commit{n === 1 ? '' : 's'}
          {result.truncated ? ' (the newest; older ones not listed)' : ''} recorded by memsaga for this session · {result.repo}
        </span>
        <button onClick={onRefresh} disabled={refreshing} style={navButton} title="Read the list again">
          {refreshing ? '…' : '↻'}
        </button>
      </div>
      {result.error && (
        <div style={{ fontSize: FONT.sm, color: STATE.danger.text, margin: '4px 0' }}>Could not read memsaga's history ({result.error}).</div>
      )}
      {!result.error && n === 0 && <div style={centerNote}>memsaga recorded no changes for this session.</div>}
      {result.changes.map((c) => (
        <MemoryCommit key={c.sha} change={c} open={openSha === c.sha} diff={diffs[c.sha]} onToggle={() => toggle(c.sha)} />
      ))}
    </Fragment>
  );
};

export const SessionConversation: FC<{
  target: ConversationTarget;
  onClose: () => void;
}> = ({ target, onClose }) => {
  const [path, setPath] = useState<string | null>(null);
  // Read from CodeV's transcript archive (Claude Code deleted the original).
  const [fromArchive, setFromArchive] = useState(false);
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [results, setResults] = useState<Record<string, ToolResultInfo>>({});
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [atStart, setAtStart] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [find, setFind] = useState('');
  const [findAt, setFindAt] = useState(0);
  // An unsent reply survives Esc: it is kept per session (reply-drafts.ts).
  const [reply, setReply] = useState(() => replyDrafts.get(target.sessionId));
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<ReplyResult | null>(null);
  const [outcome, setOutcome] = useState<ReplyResult | null>(null);
  const [tab, setTab] = useState<'conversation' | 'memory'>('conversation');
  // null: memsaga's data repository is not there — the tab is hidden.
  const [memory, setMemory] = useState<MemoryChangesResult | null>(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const memoryAskedAt = useRef(0);

  const listRef = useRef<HTMLDivElement | null>(null);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);
  const findRef = useRef<HTMLInputElement | null>(null);
  const cursor = useRef({ start: 0, end: 0 });
  const stickToBottom = useRef(true);
  const busy = useRef(false); // one transcript request at a time
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const scrollToBottom = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const load = useCallback(async () => {
    setLoadState('loading');
    busy.current = true;
    try {
      const got = await window.electronAPI.transcriptOpen(target.sessionId, target.project, target.accountLabel);
      if (!alive.current) return;
      if (!got) return setLoadState('failed');
      if (!got.path || !got.page) return setLoadState('missing');
      setPath(got.path);
      setFromArchive(got.archived === true);
      setItems(got.page.items);
      setResults(got.page.results);
      setAtStart(got.page.atStart);
      cursor.current = { start: got.page.start, end: got.page.end };
      stickToBottom.current = true;
      setLoadState('ready');
      setTimeout(scrollToBottom, 0);
    } catch {
      if (alive.current) setLoadState('failed');
    } finally {
      busy.current = false;
    }
  }, [target.sessionId, target.project, target.accountLabel]);

  useEffect(() => {
    load();
    // No reply box to type in for an expired session: Find takes the keys.
    setTimeout(() => (target.expired ? findRef : replyRef).current?.focus(), 0);
  }, [load]);

  const loadMemory = useCallback(async () => {
    memoryAskedAt.current = Date.now();
    setMemoryLoading(true);
    try {
      const got = await window.electronAPI.memsagaChanges(target.sessionId);
      if (alive.current) setMemory(got);
    } catch {
      // keep what is shown; the next refresh tries again
    } finally {
      if (alive.current) setMemoryLoading(false);
    }
  }, [target.sessionId]);
  useEffect(() => {
    loadMemory();
  }, [loadMemory]);

  const loadEarlier = useCallback(async () => {
    if (!path || atStart || busy.current) return;
    busy.current = true;
    setLoadingEarlier(true);
    try {
      const page = await window.electronAPI.transcriptEarlier(path, cursor.current.start);
      if (!alive.current || !page) return;
      const el = listRef.current;
      const before = el ? el.scrollHeight - el.scrollTop : 0;
      cursor.current.start = page.start;
      setAtStart(page.atStart);
      setResults((r) => ({ ...page.results, ...r }));
      setItems((cur) => {
        const seen = new Set(cur.map((i) => i.id));
        return [...page.items.filter((i) => !seen.has(i.id)), ...cur];
      });
      // Keep what was on screen where it was.
      setTimeout(() => {
        if (el) el.scrollTop = el.scrollHeight - before;
      }, 0);
    } finally {
      busy.current = false;
      if (alive.current) setLoadingEarlier(false);
    }
  }, [path, atStart]);

  // The tail: a live session keeps writing. Poll only while open.
  useEffect(() => {
    if (!path) return;
    const timer = setInterval(async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const tail = await window.electronAPI.transcriptTail(path, cursor.current.end);
        if (!alive.current || !tail) return;
        if (tail.reset) {
          busy.current = false;
          load();
          return;
        }
        if (tail.end === cursor.current.end) return;
        cursor.current.end = tail.end;
        const el = listRef.current;
        stickToBottom.current = !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        if (Object.keys(tail.results).length) setResults((r) => ({ ...r, ...tail.results }));
        if (tail.items.length) {
          setItems((cur) => {
            const seen = new Set(cur.map((i) => i.id));
            return [...cur, ...tail.items.filter((i) => !seen.has(i.id))];
          });
          if (stickToBottom.current) setTimeout(scrollToBottom, 0);
          // A turn that ended may have changed memory: ask again, not too often.
          if (Date.now() - memoryAskedAt.current > MEMORY_REFRESH_MS) loadMemory();
        }
      } catch {
        // the next tick tries again
      } finally {
        busy.current = false;
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [path, load, loadMemory]);

  // A jump (target.jumpTo): read earlier pages until its line is loaded,
  // then outline the item and put the searched words in Find.
  const [jumpHit, setJumpHit] = useState<string | null>(null);
  // The jumped-to item is not a Find match: it stays outlined until the
  // first step (findStartAfterJump).
  const [jumpPending, setJumpPending] = useState(false);
  // The target was before everything the jump could load: nothing to jump to.
  const [jumpMissed, setJumpMissed] = useState(false);
  const jumpDone = useRef(false);
  const jumpPages = useRef(0);
  // Bumped after each read for the jump: a read the tail poll kept out
  // (it holds the same busy flag) changes nothing else, and would stall it.
  const [jumpTick, setJumpTick] = useState(0);
  /**
   * Read earlier pages until `reached` says so, and render them ONCE: a
   * page at a time re-rendered the whole growing list per page, and reached
   * a prompt 8 MB back in a 46 MB transcript only after ~15 s (measured on
   * a test instance). False when the tail poll held the reader.
   */
  const readBackFor = useCallback(
    async (reached: (start: number, firstAt: number) => boolean): Promise<boolean> => {
      if (!path || busy.current) return false;
      busy.current = true;
      setLoadingEarlier(true);
      try {
        let start = cursor.current.start;
        let done = atStart;
        const pages: TranscriptPage[] = [];
        while (!done && jumpPages.current < MAX_JUMP_PAGES) {
          jumpPages.current += 1;
          // A read that fails ends as one that finds nothing: the jump then
          // says the message could not be loaded.
          const page = await window.electronAPI.transcriptEarlier(path, start).catch((): null => null);
          if (!alive.current) break;
          if (!page) {
            jumpPages.current = MAX_JUMP_PAGES; // no more reads for this jump
            break;
          }
          pages.unshift(page);
          start = page.start;
          done = page.atStart;
          const first = page.items.find((i) => Number.isFinite(Date.parse(i.timestamp)));
          if (reached(start, first ? Date.parse(first.timestamp) : NaN)) break;
        }
        if (!alive.current || pages.length === 0) return true;
        cursor.current.start = start;
        setAtStart(done);
        setResults((r) => Object.assign({}, ...pages.map((p) => p.results), r));
        setItems((cur) => {
          const seen = new Set(cur.map((i) => i.id));
          return [...pages.flatMap((p) => p.items).filter((i) => !seen.has(i.id)), ...cur];
        });
        return true;
      } finally {
        busy.current = false;
        if (alive.current) setLoadingEarlier(false);
      }
    },
    [path, atStart],
  );
  useEffect(() => {
    const j = target.jumpTo;
    if (!j || jumpDone.current || loadState !== 'ready' || !path || loadingEarlier) return;
    // Loaded far enough? By offset (a full-text hit) or by time (a prompt).
    const loaded = { items, start: cursor.current.start, atStart };
    if (jumpNeedsEarlier(j, loaded) && jumpPages.current < MAX_JUMP_PAGES) {
      const reached = (start: number, first: number) =>
        j.offset !== undefined ? start <= j.offset : j.at !== undefined && Number.isFinite(first) && first <= j.at;
      readBackFor(reached).then((read) => {
        setTimeout(() => alive.current && setJumpTick((t) => t + 1), read ? 0 : 50);
      });
      return;
    }
    jumpDone.current = true;
    const { id, notLoaded } = jumpLanding(j, loaded);
    if (notLoaded) {
      // Stay at the end, as without a jump, and say why.
      setJumpMissed(true);
      setTimeout(scrollToBottom, 0);
      return;
    }
    if (!id) return;
    // The tail poll must not pull the view back to the end.
    stickToBottom.current = false;
    setJumpHit(id);
    const item = items.find((i) => i.id === id);
    if (item?.kind === 'tool') setOpen((o) => ({ ...o, [id]: true }));
    if (j.find) setFind(j.find);
    // After loadEarlier's own scroll fix-up (a 0 ms timeout).
    setTimeout(() => {
      listRef.current?.querySelector(`[data-conv-item="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
    }, 30);
  }, [target.jumpTo, loadState, path, loadingEarlier, atStart, items, readBackFor, jumpTick]);

  // Find: items whose text contains the query (loaded pages only).
  const matches = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (!q) return [] as string[];
    return items.filter((i) => itemText(i).toLowerCase().includes(q)).map((i) => i.id);
  }, [items, find]);
  const currentMatch = matches.length ? matches[Math.min(findAt, matches.length - 1)] : null;
  // Find starts at the jumped-to item when it is one of the matches, else
  // at the first match after it, with the jumped-to item kept in view.
  useEffect(() => {
    if (!jumpHit) return;
    const start = findStartAfterJump(
      items.map((i) => i.id),
      matches,
      jumpHit,
    );
    if (!start) return;
    setFindAt(start.at);
    setJumpPending(start.pending);
    // Only when the jump lands (or Find changes), not on every new message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpHit, find]);
  useEffect(() => {
    if (!currentMatch || jumpPending) return;
    listRef.current
      ?.querySelector(`[data-conv-item="${CSS.escape(currentMatch)}"]`)
      ?.scrollIntoView({ block: 'center' });
  }, [currentMatch, jumpPending]);
  const stepFind = (delta: number) => {
    if (!matches.length) return;
    setFindAt((i) => stepFindFrom(i, matches.length, delta, jumpPending));
    setJumpPending(false);
  };

  const send = async (extra: { confirmBusy?: string; resumeIfNotRunning?: boolean } = {}) => {
    const text = reply;
    if (!text.trim() || sending || target.expired) return;
    setSending(true);
    setOutcome(null);
    try {
      const result = await window.electronAPI.deliverReply(
        {
          sessionId: target.sessionId,
          project: target.project,
          accountLabel: target.accountLabel,
          ...extra,
        },
        text,
      );
      // Before the alive check: a reply sent after the view closed is still sent.
      if (result.ok) replyDrafts.clear(target.sessionId);
      if (!alive.current) return;
      if (
        !result.ok &&
        (result.via === 'confirm-busy' || result.via === 'confirm-resume' || result.via === 'background')
      ) {
        setPending(result);
        return;
      }
      setPending(null);
      setOutcome(result);
      if (result.ok) {
        setReply('');
        stickToBottom.current = true;
      }
    } catch (err) {
      if (alive.current) setOutcome({ ok: false, via: 'error', message: String(err) });
    } finally {
      if (alive.current) {
        setSending(false);
        replyRef.current?.focus();
      }
    }
  };

  const confirmPending = () => {
    if (!pending) return;
    // A background session (`claude --bg`): nothing to type into, so the
    // action is to attach it in a new tab; the reply stays in the box.
    if (pending.via === 'background') {
      const pid = pending.pid;
      setPending(null);
      if (!pid) return;
      window.electronAPI
        .attachBackgroundSession(target.sessionId, pid)
        .then((r) => {
          if (alive.current) {
            setOutcome(
              r.ok === true
                ? { ok: true, via: 'attach', message: 'Attaching it in a new tab — type there, or send again once the tab is open.' }
                : { ok: false, via: 'background', message: r.message },
            );
          }
        })
        .catch(() => {
          if (alive.current) setOutcome({ ok: false, via: 'error', message: 'Not attached: the request failed.' });
        });
      return;
    }
    // The confirmation names the state it was shown for; main refuses it
    // for any other state (session-reply.ts).
    send(pending.via === 'confirm-busy' ? { confirmBusy: pending.confirmKey ?? '' } : { resumeIfNotRunning: true });
  };

  // Hidden without memsaga, and for a session it recorded nothing for.
  const showMemoryTab = !!memory && (memory.changes.length > 0 || !!memory.error);

  const rows = items.map((item) => {
    const current = item.id === (jumpPending ? jumpHit : (currentMatch ?? jumpHit));
    if (item.kind === 'tool') {
      return (
        <ToolRow
          key={item.id}
          item={item}
          result={results[item.toolUseId]}
          open={!!open[item.id]}
          current={current}
          onToggle={() => setOpen((o) => ({ ...o, [item.id]: !o[item.id] }))}
        />
      );
    }
    if (item.kind === 'note') {
      return (
        <div key={item.id} data-conv-item={item.id} style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR, textAlign: 'center', margin: '8px 0', fontStyle: 'italic' }}>
          {item.text}
        </div>
      );
    }
    return <Message key={item.id} item={item} current={current} />;
  });

  return (
    <div
      data-settings-panel
      role="dialog"
      aria-modal="true"
      aria-label="Session conversation"
      onKeyDown={(e) => {
        // The app's own keys (Tab switches tabs, ⌘1–3) stay out while this is open.
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          if (pending) setPending(null);
          else if (document.activeElement === findRef.current && find) setFind('');
          else onClose();
        } else if (e.metaKey && (e.key === 'f' || e.key === 'F')) {
          e.preventDefault();
          setTab('conversation'); // find searches the conversation
          findRef.current?.focus();
          findRef.current?.select();
        } else if (e.metaKey && (e.key === 'o' || e.key === 'O')) {
          e.preventDefault();
          onClose();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: SURFACE.base,
        display: 'flex',
        flexDirection: 'column',
        color: TEXT.primary,
      }}
    >
      {/* Header: what this is, find, close */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 10px', borderBottom: `1px solid ${LINE.subtle}` }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: FONT.heading, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {target.title || target.project.split('/').pop() || 'Session'}
          </div>
          <div style={{ fontSize: FONT.xs, color: DIM, fontFamily: MONO, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {target.sessionId}
            {target.accountLabel ? ` · ${target.accountLabel}` : ''} · {target.project}
          </div>
        </div>
        <input
          ref={findRef}
          value={find}
          placeholder="Find (⌘F)"
          onChange={(e) => {
            setFind(e.target.value);
            setFindAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              stepFind(e.shiftKey ? -1 : 1);
            }
          }}
          style={{ width: '160px', background: SURFACE.field, border: `1px solid ${LINE.default}`, borderRadius: RADIUS.control, color: TEXT.primary, padding: '3px 6px', fontSize: FONT.sm, outline: 'none' }}
        />
        <span style={{ fontSize: FONT.xs, color: DIM, minWidth: '44px' }}>
          {find.trim() ? `${matches.length ? Math.min(findAt, matches.length - 1) + 1 : 0}/${matches.length}` : ''}
        </span>
        <button onClick={() => stepFind(-1)} disabled={!matches.length} style={navButton} title="Previous (⇧Enter)">↑</button>
        <button onClick={() => stepFind(1)} disabled={!matches.length} style={navButton} title="Next (Enter)">↓</button>
        <button onClick={onClose} style={navButton} title="Close (Esc)">✕</button>
      </div>

      {/* Tabs: only when memsaga has something for this session */}
      {showMemoryTab && (
        <div style={{ display: 'flex', gap: '4px', padding: '4px 10px 0', borderBottom: `1px solid ${LINE.subtle}` }}>
          {(['conversation', 'memory'] as const).map((t) => (
            <button
              key={t}
              onClick={() => {
                setTab(t);
                if (t === 'memory') loadMemory();
              }}
              style={{
                ...navButton,
                borderBottom: 'none',
                borderRadius: '4px 4px 0 0',
                background: tab === t ? SURFACE.base : SURFACE.raised,
                color: tab === t ? TEXT.primary : RAISED_HINT_TEXT_COLOR,
                padding: '3px 10px',
                marginBottom: '-1px',
                borderColor: tab === t ? LINE.subtle : SURFACE.raised,
              }}
            >
              {t === 'conversation'
                ? 'Conversation'
                : `Memory changes${memory?.error ? ' ⚠' : ` (${memory?.changes.length ?? 0}${memory?.truncated ? '+' : ''})`}`}
            </button>
          ))}
        </div>
      )}

      {jumpMissed && (
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 10px', fontSize: FONT.sm, color: STATE.warn.text, borderBottom: `1px solid ${LINE.subtle}` }}>
          <span style={{ flex: 1 }}>
            ⚠ The matching message could not be loaded — it may be too far back in this session. Showing the end instead.
          </span>
          <button onClick={() => setJumpMissed(false)} style={navButton} title="Dismiss" aria-label="Dismiss this notice">✕</button>
        </div>
      )}

      <div style={{ flex: 1, position: 'relative', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {/* Memory changes: laid over the conversation, which keeps its place and scroll */}
        {tab === 'memory' && memory && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 1, background: SURFACE.base, overflowY: 'auto', overflowX: 'hidden', padding: '6px 10px' }}>
            <MemoryChanges sessionId={target.sessionId} result={memory} refreshing={memoryLoading} onRefresh={loadMemory} />
          </div>
        )}

        {/* The conversation */}
        <div
          ref={listRef}
          onScroll={(e) => {
            if (e.currentTarget.scrollTop < 60) loadEarlier();
          }}
          style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '6px 10px' }}
        >
          {loadState === 'loading' && <div style={centerNote}>Reading the transcript…</div>}
          {loadState === 'missing' && <div style={centerNote}>No transcript was found for this session.</div>}
          {loadState === 'failed' && <div style={centerNote}>Could not read the transcript.</div>}
          {loadState === 'ready' && (
            <Fragment>
              <div style={{ textAlign: 'center', margin: '4px 0 8px' }}>
                {atStart ? (
                  <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>Start of the session</span>
                ) : (
                  <button onClick={loadEarlier} disabled={loadingEarlier} style={{ ...navButton, padding: '2px 10px' }}>
                    {loadingEarlier ? 'Loading…' : 'Load earlier'}
                  </button>
                )}
              </div>
              {fromArchive && (
                <div style={{ textAlign: 'center', fontSize: FONT.xs, color: STATE.live.text, margin: '0 0 8px' }}>
                  Read from CodeV&apos;s transcript archive — Claude Code deleted the original. Resuming restores it.
                </div>
              )}
              {items.length === 0 && <div style={centerNote}>No messages yet.</div>}
              {rows}
            </Fragment>
          )}
        </div>
      </div>

      {/* Reply */}
      <div style={{ borderTop: `1px solid ${LINE.subtle}`, padding: '8px 10px' }}>
        {pending && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: STATE.warn.bg, border: '1px solid #a07020', borderRadius: RADIUS.control, padding: '6px 8px', marginBottom: '6px', fontSize: FONT.sm }}>
            <span style={{ flex: 1 }}>{pending.message}</span>
            <button onClick={confirmPending} disabled={sending} style={{ ...navButton, borderColor: STATE.warn.text, color: STATE.pin.text }}>
              {pending.via === 'confirm-busy'
                ? 'Send anyway'
                : pending.via === 'background'
                  ? 'Attach in a new tab'
                  : 'Resume with this message'}
            </button>
            <button onClick={() => setPending(null)} style={navButton}>Cancel</button>
          </div>
        )}
        {outcome && (
          <div style={{ fontSize: FONT.sm, marginBottom: '4px', color: outcome.ok ? STATE.live.text : STATE.danger.text }}>
            {outcome.ok ? '✓ ' : '✗ '}
            {outcome.message}
          </div>
        )}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }}>
          <textarea
            ref={replyRef}
            value={reply}
            disabled={target.expired}
            title={target.expired ? EXPIRED_HINT : undefined}
            rows={Math.min(6, Math.max(2, reply.split('\n').length))}
            placeholder={
              target.expired
                ? 'Cannot reply: the transcript is gone, so this session cannot be resumed'
                : 'Reply to this session… (Enter sends, ⇧Enter new line)'
            }
            onChange={(e) => {
              setReply(e.target.value);
              replyDrafts.set(target.sessionId, e.target.value);
              // A confirmation was for the text as it was.
              if (pending) setPending(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !(e.nativeEvent as any).isComposing) {
                e.preventDefault();
                send();
              }
            }}
            style={{
              flex: 1,
              resize: 'none',
              background: SURFACE.field,
              border: `1px solid ${LINE.default}`,
              borderRadius: RADIUS.control,
              color: TEXT.primary,
              padding: '6px 8px',
              fontSize: FONT.md,
              fontFamily: 'inherit',
              outline: 'none',
            }}
          />
          <button onClick={() => send()} disabled={sending || !reply.trim() || target.expired} style={{ ...navButton, padding: '6px 12px' }}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
        <div style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR, marginTop: '4px' }}>
          {target.expired
            ? EXPIRED_HINT
            : "Typed into the session's terminal and submitted — anything already typed there is sent with it. Esc closes and keeps an unsent reply."}
        </div>
      </div>
    </div>
  );
};

const navButton = {
  background: SURFACE.field,
  border: `1px solid ${LINE.default}`,
  borderRadius: RADIUS.control,
  color: TEXT.body,
  fontSize: FONT.sm,
  padding: '2px 6px',
  cursor: 'pointer',
} as const;

const centerNote = { textAlign: 'center' as const, color: DIM, fontSize: FONT.md, marginTop: '40px' };
