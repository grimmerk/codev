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
 *
 * With `panel` set the same component is the body of the Sessions side panel
 * (src/session-panel): no window layer, no Find or Memory tab, tool runs on
 * one line, a bounded number of turns, and the keyboard stays in the list
 * until the person asks to reply. Everything `panel` changes is behind that
 * prop, so ⌘O is as it was.
 */
import { FC, Fragment, memo, MutableRefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { AskCard, AskCardHandle } from './answer-question/AskCard';
import { answersLine, askDrafts, digitOf, isAnswerKey, isSameAsk, wasOvertaken } from './answer-question/ask-choices';
import { beginsNothing, focusMessages, type Happened, holderOf, keyboardGoal, type View } from './answer-question/keyboard';
import { LeftText } from './answer-question/LeftText';
import { useSessionAsk } from './answer-question/use-session-ask';
import { WaitingLine } from './answer-question/WaitingLine';
import type { EngineNews } from './cli/reply-engine';
import type { TurnState } from './cli/session-turn';
import type { CommitDiff, MemoryChange, MemoryChangesResult } from './cli/memsaga-changes';
import { AsideRow, isAside, itemText } from './conversation-items-ui';
import type { ToolResultInfo, TranscriptItem, TranscriptPage } from './cli/transcript-pages';
import type { OpenQuestion } from './cli/open-questions';
import { countUse } from './count-use';
import { AT_PROMPT, wentOn } from './decide/decide-queue';
import { OpenQuestions, quotesByKey } from './open-questions/OpenQuestions';
import { QUESTIONS_UNFOLDED_KEY, readUnfolded, store, useOpenQuestions } from './open-questions/use-open-questions';
import { isQuoting } from './quote-reply/quote-draft';
import { isCovered, QuoteLayer } from './quote-reply/QuoteLayer';
import { addQuotesToBox, afterUndo, focusAtEnd, goToAnswer, QUOTING_BOX } from './quote-reply/reply-box';
import { textSelectedIn } from './quote-reply/selection';
import { draftNotes, noteAfterEdit, onDraftAdded, replyDrafts, sendsInFlight } from './reply-drafts';
import { useReplyFiles } from './reply-images/use-reply-files';
import type { SendToSource } from './send-to/send-to';
import type { Choice } from './pill-question';
import type { AnswerResult } from './session-asks';
import type { ReplyResult } from './session-reply';
import {
  cutPrompt,
  foldToolRuns,
  isReply,
  landingScroll,
  lastTurn,
  offsetOf,
  PANEL_MAX_GAP,
  PANEL_MAX_ITEMS,
  readingPlace,
  ReadingPlace,
  rowIdOf,
  toolRunSummary,
  trimOldest,
} from './session-panel/panel-view';
import { readPanelSetting } from './session-panel/panel-layout';
import { BACKGROUND_REPLY_HINT, isAttachVia, isImeKey, isOtherField, refusedAwayNote, sendingLabel, textAfterSent } from './reply-sender';
import { ReplyOutcomeLine, ReplyPendingBar, useReplySender } from './reply-sender-ui';
import { EXPIRED_HINT } from './session-expired';
import { findStartAfterJump, jumpLanding, jumpNeedsEarlier, JumpTo, stepFindFrom } from './search-result-snippets';
import { clockTime, newestStep, withoutRepeatedEnds, workingLine } from './cli/turn-lines';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, RAISED_HINT_TEXT_COLOR, STATE, SURFACE, TEXT } from './ui-tokens';
import { writtenText } from './written-text';

export interface ConversationTarget {
  sessionId: string;
  project: string;
  accountLabel?: string;
  /** The account is meant: a session with the same id in another one is not this session. */
  exactAccount?: boolean;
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
  /** A background session with no viewer (IdentityTarget.background): wording only. */
  background?: boolean;
}

/** What decide mode gives the conversation on its card (src/decide). */
export interface DecidingHost {
  /** What the session waits for, for when the transcript shows nothing more exact; null: nothing that can be quoted. */
  question: OpenQuestion | null;
  /** When it asked, epoch ms; 0: unknown. */
  since: number;
  /** The session does not wait for this any more: a sentence, or null. */
  over: string | null;
  /** No reply from here: why. */
  closed?: string;
  /** A key or a click since the card came. A ↩ without one was meant for the card before. */
  isTouched: () => boolean;
  /** The reply is on its way. */
  onSending: () => void;
  /** ↩ was pressed, and it is being looked at whether the session went on. */
  onChecking: (on: boolean) => void;
  /** The card went away meanwhile, and the reply was not sent: why. */
  onHeld: (why: string) => void;
}

/** What the side panel gives the conversation it shows (src/session-panel). */
export interface ConversationPanelHost {
  /** The session is mid-turn: open at the end and follow it. */
  working: boolean;
  /** The row's last prompt, shown when the page read does not reach it. */
  lastPrompt?: string;
  /** Changes each time the person asks to reply; the box takes focus then. */
  replyRequest: number;
  onReplyFocused: () => void;
  /** The box is being used: the panel must not move to another session. */
  onEngaged: () => void;
  /** Esc, or a reply that was sent: focus goes back to the list. */
  onLeave: () => void;
  /** What was read says of the model and the context; `fresh`: a new page, nothing before it counts. */
  onEngine: (news: EngineNews, fresh: boolean) => void;
  /** By Claude Code's own word: truer than the dot, which goes by a hook and an age. */
  onTurn: (state: TurnState['state']) => void;
  /** A send answered after the panel had moved on (null: it failed). */
  onAnsweredAway: (target: ConversationTarget, result: ReplyResult | null) => void;
  /** Something to say about a reply that was sent, after the panel had moved on. */
  onNoteAway: (target: ConversationTarget, note: string) => void;
  /** The reply was edited or sent again: what was said about the last one is over. */
  onReplyEdited: () => void;
  /** The scrolling element, for the keys that scroll it from the list. */
  scrollerRef: MutableRefObject<HTMLDivElement | null>;
  /** Where ⌘O was read when it handed over to the panel; taken once. */
  placeRef: MutableRefObject<ReadingPlace | null>;
  /** The host is a card of decide mode, not the side panel. */
  deciding?: DecidingHost;
}

/** The open ⌘O view, for the key that moves it to the side panel. */
export interface ConversationHandle {
  target: ConversationTarget;
  place: () => ReadingPlace | null;
  hasDraft: () => boolean;
  /** Another dialog is open over it, and has the keys. */
  isCovered: () => boolean;
  /** Say something in the view itself: it covers the switcher's own notices. */
  notify: (message: string) => void;
  close: () => void;
}

/** A jump stops reading earlier pages after this many (a runaway guard). */
const MAX_JUMP_PAGES = 400;

const MONO = 'Menlo, Monaco, "Courier New", monospace';
const DIM = HINT_TEXT_COLOR;
const POLL_MS = 1500;
/** A question that just came on screen is not answered by a key that was on its way. A double ↩ is over by then. */
const READ_FIRST_MS = 600;
/** While new messages arrive, the memory list is asked for again at most this often. */
const MEMORY_REFRESH_MS = 20_000;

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

// Memoised: typing a reply re-renders the view, not every message's Markdown.
const Message: FC<{ item: Extract<TranscriptItem, { kind: 'user' | 'assistant' }>; current: boolean; cutLong?: boolean }> = memo(({ item, current, cutLong }) => {
  const isUser = item.kind === 'user';
  if (item.interim) {
    // Said between tool calls: read in passing, so no name and no time line.
    return (
      <div
        data-conv-item={item.id}
        title={clockTime(item.timestamp)}
        style={{
          display: 'flex',
          gap: '6px',
          margin: '2px 0',
          padding: '0 10px',
          border: `1px solid ${current ? STATE.warn.text : 'transparent'}`,
          borderRadius: RADIUS.control,
          fontSize: FONT.md,
          color: TEXT.body,
          lineHeight: 1.45,
          wordBreak: 'break-word',
        }}
      >
        <span style={{ width: '10px', flexShrink: 0, margin: '4px 0' }}>•</span>
        <div data-quote-text="session" style={{ minWidth: 0 }}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {item.text}
          </ReactMarkdown>
        </div>
      </div>
    );
  }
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
        {item.timestamp && <span style={{ marginLeft: '8px' }}>{clockTime(item.timestamp)}</span>}
        {item.midTurn && <span style={{ marginLeft: '8px' }}>sent while Claude was working</span>}
      </div>
      {isUser ? (
        // A user's prompt is shown as typed: markdown in it is usually not meant as formatting.
        <div data-quote-text="user" style={{ whiteSpace: 'pre-wrap' }}>{cutLong ? cutPrompt(item.text) : item.text}</div>
      ) : (
        <div data-quote-text="session">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {item.text}
          </ReactMarkdown>
        </div>
      )}
    </div>
  );
});
Message.displayName = 'Message';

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
      {result?.change && (
        <span style={{ flexShrink: 0 }}>
          <span style={{ color: STATE.live.text }}>+{result.change.added}</span>{' '}
          <span style={{ color: STATE.danger.text }}>−{result.change.removed}</span>
        </span>
      )}
    </div>
    {open && result?.change && (
      <div style={{ padding: '2px 10px 6px 26px' }}>
        <DiffText diff={{ text: result.change.patch, truncated: false }} />
      </div>
    )}
    {open && !result?.change && (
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

/** Above the reply box while a turn runs. It counts by itself: the view renders only for new items. */
const WorkingLine: FC<{ turn: Extract<TurnState, { state: 'running' }>; step: string }> = memo(({ turn, step }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div
      data-working-line
      title={`Since ${clockTime(new Date(turn.startedAt).toISOString())}`}
      style={{ padding: '2px 20px 4px', fontSize: FONT.sm, color: STATE.working.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
    >
      {workingLine(turn, step, now)}
    </div>
  );
});
WorkingLine.displayName = 'WorkingLine';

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
        <span>{clockTime(change.at)}</span>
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
  panel?: ConversationPanelHost;
  /** Filled while the ⌘O view is open. */
  handleRef?: MutableRefObject<ConversationHandle | null>;
  /** ⌘O's button for the side panel. */
  onToPanel?: () => void;
  /** Selected text for the reply of another session (send-to/). */
  onSendTo?: (text: string, source: SendToSource) => void;
  /** The switcher's banner, for something to say after ⌘O was closed. */
  notify?: (message: string, stays?: boolean) => void;
}> = ({ target, onClose, panel, handleRef, onToPanel, onSendTo, notify }) => {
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
  const [draftNote, setDraftNote] = useState(() => draftNotes.get(target.sessionId));
  useEffect(() => onDraftAdded((id) => id === target.sessionId && setReply(replyDrafts.get(id))), [target.sessionId]);
  // Sending, its confirmations and its answer: shared with the quick reply
  // under a Sessions row (reply-sender-ui.tsx).
  const sender = useReplySender(target, (sent) => setReply((cur) => textAfterSent(cur, sent)), (note) =>
    panelRef.current ? panelRef.current.onNoteAway(target, note) : notify?.(`Your reply to “${target.title || 'the session'}”: ${note}`),
  );
  const { sending, pending, outcome } = sender;
  const files = useReplyFiles(target.sessionId, sender.failed);
  const [tab, setTab] = useState<'conversation' | 'memory'>('conversation');
  // null: memsaga's data repository is not there — the tab is hidden.
  const [memory, setMemory] = useState<MemoryChangesResult | null>(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const memoryAskedAt = useRef(0);

  const listRef = useRef<HTMLDivElement | null>(null);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);
  const findRef = useRef<HTMLInputElement | null>(null);
  const cursor = useRef({ start: 0, end: 0 });
  /** The end of the transcript when the view opened. */
  const openedEnd = useRef<number | null>(null);
  const stickToBottom = useRef(true);
  /** Where it stayed, at the end then, because text was selected; the scrollTop. */
  const heldAt = useRef<number | null>(null);
  const busy = useRef(false); // one transcript request at a time
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  // The host's latest callbacks, for the timers and answers below.
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const inPanel = !!panel;
  const openedAtMs = useRef(Date.now());
  /** A key or a click in this view since it opened. */
  const touched = useRef(false);

  const scrollToBottom = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  // The panel opens where a finished reply starts (landingScroll), placed
  // before the first paint: a jump after it would show on every step.
  const landPending = useRef(false);
  const landedAt = useRef(-1);
  const land = (el: HTMLDivElement) => {
    landPending.current = false;
    const { promptId, replyId } = lastTurn(items);
    const topOf = (id: string | null): number | null => {
      const node = id && el.querySelector(`[data-conv-item="${CSS.escape(id)}"]`);
      return node ? node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : null;
    };
    el.scrollTop = landingScroll({
      viewport: el.clientHeight,
      content: el.scrollHeight,
      promptTop: topOf(promptId),
      replyTop: topOf(replyId),
      working: !!panelRef.current?.working,
    });
  };
  // Bumped after each read back for a jump or a place: a read the tail poll
  // kept out (it holds the same busy flag) changes nothing else, and would
  // stall it.
  const [jumpTick, setJumpTick] = useState(0);
  const jumpPages = useRef(0);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!landPending.current || loadState !== 'ready' || !el) return;
    const placeRef = panelRef.current?.placeRef;
    const place = placeRef?.current?.sessionId === target.sessionId ? placeRef.current : null;
    if (!place) land(el);
    else if (place.atEnd) {
      landPending.current = false;
      scrollToBottom();
    } else {
      const from = offsetOf(place.itemId);
      if (cursor.current.start > from && !atStart && jumpPages.current < MAX_JUMP_PAGES) {
        void readBackFor((start) => start <= from).then((read) => {
          setTimeout(() => alive.current && setJumpTick((t) => t + 1), read ? 0 : 50);
        });
        return;
      }
      const node = el.querySelector(`[data-conv-item="${CSS.escape(rowIdOf(items, place.itemId))}"]`);
      if (!node) land(el);
      else {
        landPending.current = false;
        stickToBottom.current = false;
        const box = node.getBoundingClientRect();
        el.scrollTop += box.top - el.getBoundingClientRect().top + place.above * box.height;
      }
    }
    if (placeRef) placeRef.current = null;
    landedAt.current = el.scrollTop;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  }, [items, loadState, jumpTick]);
  // The panel stopped following a session that went on far below: its newest
  // page is read again on request, instead of growing for hours.
  const [behind, setBehind] = useState(false);
  const loadedCount = useRef(0);
  loadedCount.current = items.length;
  // Replies that arrived below what is on screen (panel only).
  const [newBelow, setNewBelow] = useState(0);

  // As they were when the view opened. The panel's row can come back with
  // another folder or a late account label: the file is the same, and reading
  // it again would lose the place.
  const [openedAs] = useState({ project: target.project, accountLabel: target.accountLabel });
  const load = useCallback(async () => {
    setLoadState('loading');
    busy.current = true;
    try {
      const got = await window.electronAPI.transcriptOpen(
        target.sessionId,
        openedAs.project,
        openedAs.accountLabel,
        ...(inPanel ? (['panel'] as const) : []),
      );
      if (!alive.current) return;
      if (!got) return setLoadState('failed');
      if (!got.path || !got.page) return setLoadState('missing');
      setPath(got.path);
      setFromArchive(got.archived === true);
      setItems(got.page.items);
      setResults(got.page.results);
      setAtStart(got.page.atStart);
      cursor.current = { start: got.page.start, end: got.page.end };
      openedEnd.current ??= got.page.end;
      stickToBottom.current = true;
      panelRef.current?.onEngine(got.page, true);
      setNewBelow(0);
      setBehind(false);
      landPending.current = inPanel;
      setLoadState('ready');
      if (!inPanel) setTimeout(scrollToBottom, 0);
    } catch {
      if (alive.current) setLoadState('failed');
    } finally {
      busy.current = false;
    }
  }, [target.sessionId, openedAs]);

  useEffect(() => {
    load();
    // No reply box to type in for an expired session: Find takes the keys.
    setTimeout(() => keyboard({ what: 'opened', canReply: !target.expired }), 0);
  }, [load]);

  /**
   * When the box was given the keys, with a draft in it: a second ↩ pressed
   * for the list or the dialog before it must not send that. 0: something was
   * typed since.
   */
  const keysGivenAt = useRef(Date.now());
  const askRef = useRef<AskCardHandle | null>(null);
  /** The keys are on the messages because a card left them there, and nothing was clicked since. */
  const leftByCard = useRef(false);
  /**
   * Who gets the keyboard now is decided in one place for every view
   * (answer-question/keyboard.ts). This says what happened and does it.
   */
  const viewNow = (): View => (!panelRef.current ? 'window' : panelRef.current.deciding ? 'decide' : 'panel');
  const keyboard = (event: Happened): void => {
    const host = panelRef.current;
    const messages = listRef.current;
    switch (keyboardGoal(viewNow(), holderOf(document.activeElement), event)) {
      case 'card':
        return askRef.current?.focus();
      case 'find':
        return findRef.current?.focus();
      case 'reply':
        focusAtEnd(replyRef.current);
        keysGivenAt.current = Date.now();
        return;
      case 'sessions':
      case 'next':
        return host?.onLeave();
      case 'messages':
        leftByCard.current = true;
        return focusMessages(messages);
    }
  };
  // `r` in the list, or "Reply here": the panel's box takes the keys.
  const replyRequest = panel?.replyRequest ?? 0;
  useEffect(() => {
    if (!replyRequest) return;
    // "To…" may have written to the draft while this box stood open.
    const draft = replyDrafts.get(target.sessionId);
    setDraftNote(draftNotes.get(target.sessionId));
    if (draft && draft !== replyRef.current?.value) {
      setReply(draft);
      setTimeout(() => replyRef.current?.setSelectionRange(draft.length, draft.length), 0);
    }
    keyboard({ what: 'reply asked for' });
    panelRef.current?.onReplyFocused();
  }, [replyRequest]);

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
    // Not in the panel: it runs git once per session, on every step.
    if (!inPanel) loadMemory();
  }, [loadMemory]);

  const atCap = inPanel && items.length >= PANEL_MAX_ITEMS;
  const behindRef = useRef(false);
  behindRef.current = behind;
  const loadEarlier = useCallback(async () => {
    if (!path || atStart || atCap || busy.current) return;
    busy.current = true;
    setLoadingEarlier(true);
    // Reading back: the panel's trim (below) must not undo it.
    if (inPanel) stickToBottom.current = false;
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
  }, [path, atStart, atCap]);

  // The tail: a live session keeps writing. Poll only while open.
  useEffect(() => {
    if (!path) return;
    const timer = setInterval(async () => {
      if (busy.current) return;
      // The panel can stay open for hours behind a hidden window.
      if (inPanel && (document.hidden || behindRef.current)) return;
      const box = listRef.current;
      const atEnd = !!box && box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      if (inPanel && !atEnd && loadedCount.current >= 2 * PANEL_MAX_ITEMS) return setBehind(true);
      busy.current = true;
      try {
        const tail = await window.electronAPI.transcriptTail(
          path,
          cursor.current.end,
          ...(inPanel ? ([PANEL_MAX_GAP] as const) : []),
        );
        if (!alive.current || !tail) return;
        if (tail.gap && !atEnd) return setBehind(true);
        if (tail.reset) {
          busy.current = false;
          load();
          return;
        }
        if (tail.end === cursor.current.end) return;
        cursor.current.end = tail.end;
        panelRef.current?.onEngine(tail, false);
        const el = listRef.current;
        // Not while text is selected: it would move away under the pointer.
        // The next message after that is followed again, unless someone scrolled.
        const stayed = !!el && heldAt.current !== null && Math.abs(el.scrollTop - heldAt.current) < 40;
        const follows = !!el && (stayed || el.scrollHeight - el.scrollTop - el.clientHeight < 40);
        heldAt.current = follows && textSelectedIn(el) ? el.scrollTop : null;
        stickToBottom.current = follows && heldAt.current === null;
        if (Object.keys(tail.results).length) setResults((r) => ({ ...r, ...tail.results }));
        if (tail.items.length) {
          setItems((cur) => {
            const seen = new Set(cur.map((i) => i.id));
            return [...cur, ...tail.items.filter((i) => !seen.has(i.id))];
          });
          if (stickToBottom.current) setTimeout(scrollToBottom, 0);
          if (inPanel) {
            const replies = tail.items.filter(isReply).length;
            if (!stickToBottom.current && replies) setNewBelow((n) => n + replies);
            return;
          }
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

  // Is a turn running, and since when. Its own question, not part of the tail:
  // a turn starts and ends without a new line in the file.
  const [turn, setTurn] = useState<TurnState>({ state: 'unknown' });
  const running = turn.state === 'running';
  useEffect(() => {
    if (!path || fromArchive) return;
    let asking = false;
    const ask = async () => {
      if (asking || document.hidden) return;
      asking = true;
      try {
        const now = (await window.electronAPI.sessionTurn(target.sessionId, path)) ?? { state: 'unknown' as const };
        if (!alive.current) return;
        // The same answer is the same object: no render every 1.5 s.
        setTurn((was) => (JSON.stringify(was) === JSON.stringify(now) ? was : now));
      } catch {
        // the next tick asks again
      } finally {
        asking = false;
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), POLL_MS);
    return () => clearInterval(timer);
  }, [path, fromArchive, target.sessionId]);
  useEffect(() => panelRef.current?.onTurn(turn.state), [turn.state]);
  /** Decide mode: why no reply goes out from this card. Claude Code's own word on a prompt counts, also with the hooks off. */
  const noReply = panel?.deciding && (panel.deciding.closed ?? (turn.state === 'waiting' ? AT_PROMPT : undefined));
  // The question it waits with. Not on a card that is closed for another reason (two accounts with one id).
  const { ask, why, over, known } = useSessionAsk(
    target.sessionId,
    !fromArchive && !target.expired && (!panel?.deciding?.closed || panel.deciding.closed === AT_PROMPT) ? path : null,
    turn.state,
  );
  const closed = ask && noReply === AT_PROMPT ? 'It waits for your answer to the question above' : noReply;
  /** What came of the last question that stood here. */
  const [askSaid, setAskSaid] = useState<{ text: string; ok: boolean } | null>(null);
  /** The answer that was sent from here: the terminal may have been faster. */
  const answerSent = useRef<{ id: string; answers: Record<string, string> } | null>(null);
  const answerTried = useRef('');
  // Known in the very draw without the card: an effect would be one draw late.
  const askWas = useRef({ here: false, wentAt: 0 });
  if (askWas.current.here !== !!ask) askWas.current = { here: !!ask, wentAt: ask ? 0 : Date.now() };
  useEffect(() => {
    // A refusal stays above the next question: that one can be there before anybody has read it.
    if (ask) setAskSaid((was) => (was?.ok ? null : was));
  }, [ask?.id]);
  useEffect(() => {
    if (over && over.id !== answerTried.current) setAskSaid({ text: over.text, ok: false });
  }, [over]);
  useEffect(() => {
    if (!askSaid) return undefined;
    const timer = setTimeout(() => setAskSaid(null), 20_000);
    return () => clearTimeout(timer);
  }, [askSaid]);
  useEffect(() => {
    const sent = answerSent.current;
    if (!sent) return;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      const got = item.kind === 'question' ? results[item.toolUseId]?.answers : undefined;
      if (item.kind !== 'question') continue;
      const overtaken = got ? wasOvertaken(sent.answers, got) : null;
      if (overtaken === null) return;
      answerSent.current = null;
      if (overtaken) setAskSaid({ text: 'The terminal was answered at the same moment, and that answer counts: see above.', ok: false });
      return;
    }
  }, [items, results]);
  const sendAnswer = (choices: Choice[]): Promise<AnswerResult> => {
    if (!ask) return Promise.resolve({ ok: false, open: false, message: 'Nothing was sent.' });
    answerTried.current = ask.id;
    return window.electronAPI.answerSessionAsk(target.sessionId, ask.id, ask.nonce, choices).then((result) => {
      // It waits on: what comes of it later is news again.
      if (result.ok === false && result.open) answerTried.current = '';
      return result;
    });
  };
  const afterAnswer = (id: string) => (result: AnswerResult) => {
    if (result.ok) {
      countUse(isDeciding ? 'answer.decide' : inPanel ? 'answer.panel' : 'answer.conversation');
      answerSent.current = { id, answers: result.answers };
    }
    if (!alive.current) {
      // The person has gone on: a refusal must not be lost.
      if (result.ok === false) {
        if (panelRef.current) panelRef.current.onNoteAway(target, result.message);
        else notify?.(`Your answer to “${target.title || 'the session'}”: ${result.message}`, true);
      }
      return;
    }
    setAskSaid(result.ok === false ? { text: result.message, ok: false } : { text: `✓ Answered: ${answersLine(result.answers)}`, ok: true });
    if (result.ok === false) return;
    keyboard({ what: 'answered' });
  };
  const openTerminal = () => {
    void window.electronAPI.openAskingSession(target.sessionId).then((opened) => {
      if (!opened && alive.current) setNotice('CodeV did not find the terminal of this session.');
    });
  };
  // What was written for a question that ended in the middle of a sentence.
  const [, drawAgain] = useState(0);
  const leftWords = known ? askDrafts.left(target.sessionId, ask?.id) : [];
  // Whoever is at the end sees the question come; the others are told.
  const atEnd = useRef(true);
  const [askBelow, setAskBelow] = useState(false);
  const goToAsk = () => {
    const el = listRef.current;
    const card = el?.querySelector<HTMLElement>('[data-ask-card]');
    setAskBelow(false);
    if (!el || !card) return;
    // A long one from its beginning.
    if (card.offsetHeight > el.clientHeight) card.scrollIntoView({ block: 'start' });
    else scrollToBottom();
  };
  useEffect(() => {
    const el = listRef.current;
    if (!ask || !el || loadState !== 'ready') return setAskBelow(false);
    // Nobody has scrolled since the view landed: it may go on to the question.
    const untouched = atEnd.current || el.scrollTop === landedAt.current;
    // Opened at a search hit: that is what the person wants to see.
    if (!untouched || textSelectedIn(el) || target.jumpTo) return setAskBelow(true);
    // After the load's own scroll to the end (a 0 ms timeout).
    const timer = setTimeout(() => {
      goToAsk();
      // The view was opened for it, and nothing was begun: the numbers choose at once.
      keyboard({ what: 'question shown', openBefore: ask.startedMs < openedAtMs.current, touched: touched.current || !!panelRef.current?.deciding?.isTouched() });
    }, 30);
    return () => clearTimeout(timer);
  }, [ask?.id, loadState]);
  const closedRef = useRef(closed);
  closedRef.current = closed;
  // What it asked since the last message: read again when the user wrote or a
  // turn ended, and not for each step of a running turn. The next turn can
  // follow at once, so an ended one shows by its own line, not by `running`.
  const lastSaid = (is: (i: TranscriptItem) => boolean): string => {
    for (let i = items.length - 1; i >= 0; i--) if (is(items[i])) return items[i].id;
    return '';
  };
  const { questions, answered } = useOpenQuestions(
    path && !fromArchive && !target.expired ? path : null,
    `${lastSaid((i) => i.kind === 'user' || i.kind === 'turn')} ${running ? '' : lastSaid(isReply)}`,
    panel?.deciding?.question,
  );
  const [unfolded, setUnfolded] = useState(readUnfolded);
  const foldQuestions = () => {
    store(QUESTIONS_UNFOLDED_KEY, unfolded ? '0' : '1');
    setUnfolded(!unfolded);
  };
  /** `own`: the session's words, which go in as typed; what others wrote keeps Claude Code's mark. */
  const quote = (quotes: string[], own = true) =>
    !closedRef.current && replyRef.current && addQuotesToBox(replyRef.current, quotes, { box: target.sessionId, own, onWay: sendsInFlight.get(target.sessionId)?.text });
  const isDeciding = !!panel?.deciding;
  const listShown = !isDeciding && unfolded && questions.length > 0;
  useEffect(() => {
    if (listShown) countUse('questions.list');
  }, [listShown]);
  const quoteQuestions = (quotes: string[]) => {
    countUse(quotes.length > 1 ? 'quote.all' : 'quote.question');
    quote(quotes);
  };
  // What stands under the list (the Working line, the questions, a growing
  // reply) takes its height from it: whoever was at the end stays there.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      const wasAtEnd = el.scrollHeight - el.scrollTop - height < 40;
      height = el.clientHeight;
      if (wasAtEnd && !landPending.current && !textSelectedIn(el)) scrollToBottom();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The panel keeps a bounded number of turns. Only while it follows the
  // end: cutting above someone reading further up would move the text.
  useLayoutEffect(() => {
    if (!inPanel || !stickToBottom.current || landPending.current) return;
    const cut = trimOldest(items, results);
    // Not while a page is being read: it ends at the start this moves.
    if (!cut || busy.current) return;
    cursor.current.start = cut.start;
    setAtStart(false);
    setResults(cut.results);
    setItems(cut.items);
    setTimeout(scrollToBottom, 0);
  }, [items]);

  // A jump (target.jumpTo): read earlier pages until its line is loaded,
  // then outline the item and put the searched words in Find.
  const [jumpHit, setJumpHit] = useState<string | null>(null);
  // The jumped-to item is not a Find match: it stays outlined until the
  // first step (findStartAfterJump).
  const [jumpPending, setJumpPending] = useState(false);
  // The target was before everything the jump could load: nothing to jump to.
  const [jumpMissed, setJumpMissed] = useState(false);
  const jumpDone = useRef(false);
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

  // What was typed while the reply was on its way stays (textAfterSent).
  const afterSend = (sent: string, sentAt = Date.now()) => (result: ReplyResult | null) => {
    if (result?.ok) countUse(isDeciding ? 'reply.decide' : inPanel ? 'reply.panel' : 'reply.conversation');
    // The panel moved on before the answer came: a refusal must not be lost.
    if (!alive.current) {
      if (sender.answeredElsewhere()) return undefined;
      if (panelRef.current) return panelRef.current.onAnsweredAway(target, result);
      const refused = refusedAwayNote(target.title, result);
      return refused ? notify?.(refused, true) : undefined;
    }
    // Someone selecting the next words to quote keeps the selection and the
    // place, also while the mouse button is still down.
    const list = listRef.current;
    const selecting = !!list && (textSelectedIn(list) || list.matches(':active'));
    if (result?.ok) {
      answered(sentAt);
      setReply((cur) => textAfterSent(cur, sent));
      if (selecting) return;
      stickToBottom.current = true;
      if (panelRef.current) scrollToBottom();
    }
    if (selecting) return;
    // Not out of a dialog or the search box the person went on to meanwhile.
    const at = document.activeElement;
    const layer = at?.closest('[role="dialog"], [role="menu"], [data-command-palette]');
    keyboard({
      what: 'reply came back',
      // Answered: ↓ goes on to the next session, unless more was typed.
      done: !!result?.ok && !textAfterSent(replyDrafts.get(target.sessionId), sent).trim(),
      away:
        isOtherField(at, replyRef.current) || // Find, in the same dialog
        (!!layer && !layer.contains(replyRef.current)) ||
        (!!panelRef.current && !!at && at !== document.body && !at.closest('[data-session-panel], [data-decide]')),
    });
  };
  // Decide mode: why ↩ asks before it sends, what a yes does, and since when that is on screen.
  const [asksFirst, setAsksFirst] = useState<{ why: string; go: () => void; at: number } | null>(null);
  const checking = useRef(false);
  /** Counts the looks; Cancel, Esc and an edit end the one under way. */
  const attempt = useRef(0);
  const [isChecking, setIsChecking] = useState(false);
  /** Look once more whether the session went on; then `go`, or say why not. */
  const lookThen = (deciding: DecidingHost, go: () => void) => {
    if (checking.current || closedRef.current) return;
    checking.current = true;
    const mine = ++attempt.current;
    setIsChecking(true);
    deciding.onChecking(true);
    // The polls can be behind: a hidden window does not read.
    const look = path
      ? Promise.all([
          window.electronAPI.transcriptTail(path, cursor.current.end, PANEL_MAX_GAP),
          window.electronAPI.sessionTurn(target.sessionId, path),
        ]).catch((): null => null)
      : null;
    void Promise.race([look, new Promise<null>((done) => setTimeout(() => done(null), 2000))]).then((seen) => {
      checking.current = false;
      setIsChecking(false);
      deciding.onChecking(false);
      if (attempt.current !== mine) return;
      const [tail, now] = seen ?? [null, null];
      if (now?.state === 'waiting') {
        setTurn(now); // which closes the box
        if (!alive.current) deciding.onHeld(AT_PROMPT);
        return;
      }
      const why =
        wentOn([...items, ...(tail?.items ?? [])], { since: deciding.since, end: openedEnd.current }) ??
        (tail?.gap || tail?.reset ? 'It has gone on since this card opened.' : deciding.over) ??
        (tail ? null : 'CodeV could not look whether it has gone on meanwhile.');
      if (!alive.current) deciding.onHeld(why ?? 'the view was closed');
      else if (why) setAsksFirst({ why, go, at: Date.now() });
      else go();
    });
  };
  const sendNow = () => {
    setAsksFirst(null);
    if (closedRef.current) return;
    panelRef.current?.onReplyEdited();
    void sender.send(reply).then(afterSend(reply));
    panelRef.current?.deciding?.onSending();
  };
  const send = () => {
    // In the panel a blank or repeated Enter must not read as an answer.
    if (target.expired || !reply.trim() || sending || files.saving) return;
    const deciding = panelRef.current?.deciding;
    if (!deciding) return sendNow();
    if (!asksFirst) return lookThen(deciding, sendNow);
    // A second ↩ pressed before the question could be read is not its answer.
    if (Date.now() - asksFirst.at > READ_FIRST_MS) asksFirst.go();
  };
  const confirmNow = () => {
    setAsksFirst(null);
    if (closedRef.current) return;
    // Attaching sends nothing: its null is not a failed reply.
    const attaching = !!pending && isAttachVia(pending.via);
    const after = afterSend(reply);
    void sender.confirmPending(reply).then((r) => (attaching && !alive.current ? undefined : after(r)));
    if (!attaching) panelRef.current?.deciding?.onSending();
  };
  const confirmPending = () => {
    if (files.saving) return;
    const deciding = panelRef.current?.deciding;
    if (deciding && pending && !isAttachVia(pending.via)) lookThen(deciding, confirmNow);
    else confirmNow();
  };

  // Hidden without memsaga, and for a session it recorded nothing for.
  const showMemoryTab = !!memory && (memory.changes.length > 0 || !!memory.error);

  const rowOf = (item: TranscriptItem) => {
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
    if (isAside(item)) {
      const answer = item.kind === 'question' ? results[item.toolUseId] : undefined;
      return <AsideRow key={item.id} item={item} result={answer} current={current} />;
    }
    return <Message key={item.id} item={item} current={current} cutLong={inPanel} />;
  };
  // The open question stands at the end, with its choices, and not twice.
  const drawn = withoutRepeatedEnds(items).filter((i) => !(ask && i.kind === 'question' && !results[i.toolUseId] && isSameAsk(i.questions, ask)));
  const rows = inPanel
    ? foldToolRuns(drawn).map((row) => {
        if (row.kind === 'item') return rowOf(row.item);
        const failed = row.items.filter((i) => results[i.toolUseId]?.isError).length;
        return (
          <Fragment key={row.id}>
            <div
              data-conv-item={row.id}
              role="button"
              tabIndex={-1}
              onClick={() => setOpen((o) => ({ ...o, [row.id]: !o[row.id] }))}
              title={open[row.id] ? 'Fold these tool calls' : 'List these tool calls'}
              style={{ padding: '1px 10px', cursor: 'pointer', fontSize: FONT.sm, color: TEXT.secondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {open[row.id] ? '▾' : '▸'} {row.items.length} tool calls · {toolRunSummary(row.items)}
              {failed > 0 && <span style={{ color: STATE.danger.text }}> · {failed} failed</span>}
            </div>
            {open[row.id] && <div style={{ paddingLeft: '12px' }}>{row.items.map(rowOf)}</div>}
          </Fragment>
        );
      })
    : drawn.map(rowOf);

  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  // Only while the panel exists (Settings → Sessions → Side panel).
  const [hasPanel] = useState(() => !inPanel && !!onToPanel && readPanelSetting(window.localStorage));
  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      target,
      place: () => {
        const el = listRef.current;
        if (!el || loadState !== 'ready') return null;
        const boxes = Array.from(el.querySelectorAll<HTMLElement>('[data-conv-item]'), (n) => {
          const { top, height } = n.getBoundingClientRect();
          return { id: n.dataset.convItem!, top, height };
        });
        return readingPlace(target.sessionId, boxes, {
          top: el.getBoundingClientRect().top,
          belowEnd: el.scrollHeight - el.scrollTop - el.clientHeight,
        });
      },
      hasDraft: () => !!reply.trim(),
      isCovered: () => !!listRef.current && isCovered(listRef.current),
      notify: setNotice,
      close: onClose,
    };
  });
  useEffect(() => () => { if (handleRef) handleRef.current = null; }, []);

  // The panel is a region beside the list, not a layer over it: `role=dialog`
  // would make the switcher treat it as one that owns the keyboard.
  const rootProps = inPanel
    ? ({ 'data-session-panel-body': true } as Record<string, unknown>)
    : { 'data-settings-panel': true, role: 'dialog', 'aria-modal': true, 'aria-label': 'Session conversation' };
  return (
    <div
      {...rootProps}
      onKeyDownCapture={(e) => (touched.current ||= !beginsNothing(e.key))}
      onPointerDownCapture={() => {
        touched.current = true;
        leftByCard.current = false;
      }}
      onKeyDown={(e) => {
        // The app's own keys (Tab switches tabs, ⌘1–3) stay out while this is open.
        e.stopPropagation();
        // Esc belongs to the input method while it composes: it takes back the letters.
        if (e.key === 'Escape' && isImeKey({ keyCode: e.keyCode, isComposing: (e.nativeEvent as KeyboardEvent).isComposing })) return;
        // With a question open the numbers are its options, from the reply box too.
        const option = ask && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey ? digitOf(e) : null;
        if (option !== null && askRef.current) {
          e.preventDefault();
          if (!e.repeat) askRef.current.pick(option);
          return;
        }
        const nth = (unfolded || isDeciding) && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey ? quotesByKey(questions, isDeciding)[Number(e.key) - 1] : undefined;
        if (nth) {
          e.preventDefault();
          const holder = holderOf(document.activeElement);
          const afterCard = (leftByCard.current && holder === 'messages') || isAnswerKey(false, askWas.current.wentAt, Date.now());
          if (keyboardGoal(viewNow(), holder, { what: 'quote by number', afterCard }) === 'stay') setNotice('That question is not open any more: the number chose nothing.');
          else if (!reply.includes(`"${nth}"`)) quoteQuestions([nth]);
          return;
        }
        if (inPanel) {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          // Takes a question back, and with it a yes that is still being looked at.
          if (asksFirst || pending) attempt.current++;
          if (asksFirst) setAsksFirst(null);
          else if (pending) sender.cancelPending();
          else onClose();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          if (pending) sender.cancelPending();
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
        ...(inPanel ? { flex: 1, minHeight: 0 } : { position: 'fixed', inset: 0, zIndex: 1000 }),
        background: SURFACE.base,
        display: 'flex',
        flexDirection: 'column',
        color: TEXT.primary,
      }}
    >
      {/* Header: what this is, find, close. The panel has its own. */}
      {!inPanel && (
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
        {hasPanel && (
          <button onClick={onToPanel} style={navButton} title="Go on in the side panel, beside the list">◨ ⇧⌘P</button>
        )}
        <button onClick={onClose} style={navButton} title="Close (Esc)">✕</button>
      </div>
      )}
      {notice && (
        <div role="status" style={{ padding: '4px 10px', fontSize: FONT.sm, color: STATE.warn.text, borderBottom: `1px solid ${LINE.subtle}` }}>
          {notice}
        </div>
      )}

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
          ref={(el) => {
            listRef.current = el;
            if (panel) panel.scrollerRef.current = el;
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            if (atEnd.current && askBelow) setAskBelow(false);
            // Opening near the top is not someone scrolling up for more.
            if (el.scrollTop < 60 && el.scrollTop !== landedAt.current) loadEarlier();
            if (inPanel && el.scrollHeight - el.scrollTop - el.clientHeight < 40) setNewBelow(0);
          }}
          // Not in the panel: there the keys belong to the sessions, and this view would keep them to itself.
          tabIndex={inPanel && !isDeciding ? undefined : -1}
          data-messages
          style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '6px 10px', outline: 'none' }}
        >
          {loadState === 'loading' && <div style={centerNote}>Reading the transcript…</div>}
          {loadState === 'missing' && <div style={centerNote}>No transcript was found for this session.</div>}
          {loadState === 'failed' && <div style={centerNote}>Could not read the transcript.</div>}
          {loadState === 'ready' && (
            <Fragment>
              <div style={{ textAlign: 'center', margin: '4px 0 8px' }}>
                {atStart ? (
                  <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>Start of the session</span>
                ) : atCap ? (
                  <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>Older turns: ⌘O shows the whole conversation</span>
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
              {panel?.lastPrompt && !atStart && !items.some((i) => i.kind === 'user' && !i.midTurn) && (
                <div style={{ margin: '0 0 6px', padding: '6px 10px', borderRadius: RADIUS.panel, background: STATE.list.bg, fontSize: FONT.md, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  <div style={{ fontSize: FONT.xs, color: TEXT.secondary, marginBottom: '2px' }}>You · last prompt, further back than what is loaded</div>
                  {cutPrompt(panel.lastPrompt)}
                </div>
              )}
              {rows}
              {/* A refusal also above the next question, which may be there already. */}
              {askSaid && (!ask || !askSaid.ok) && (
                <div data-ask-said role="status" style={{ margin: '6px 0', padding: '0 10px', fontSize: FONT.sm, color: askSaid.ok ? STATE.live.text : STATE.warn.text }}>
                  {askSaid.text}
                </div>
              )}
              {leftWords.map((l) => (
                <LeftText
                  key={l.id}
                  text={l.text}
                  onDone={() => {
                    askDrafts.drop(l.id);
                    drawAgain((n) => n + 1);
                  }}
                />
              ))}
              {ask && (
                <AskCard key={ask.id} ask={ask} sessionId={target.sessionId} handleRef={askRef} send={sendAnswer} onDone={afterAnswer(ask.id)} onEngaged={() => panelRef.current?.onEngaged()} onGoing={() => keyboard({ what: 'question went' })} onOpenTerminal={openTerminal} />
              )}
            </Fragment>
          )}
        </div>
        {loadState === 'ready' && !target.expired && (
          <QuoteLayer
            listRef={listRef}
            onQuote={(text, own) => {
              countUse('quote.text');
              quote([text], own);
            }}
            onSendTo={onSendTo && ((text) => onSendTo(text, { sessionId: target.sessionId, title: target.title ?? '', accountLabel: target.accountLabel }))}
            onTooLong={(max) => setNotice(`Too much to quote: at most ${max.toLocaleString('en')} characters.`)}
          />
        )}
        {askBelow && !behind && (
          <button
            onClick={() => {
              goToAsk();
              keyboard({ what: 'question asked for' });
            }}
            style={{ ...navButton, position: 'absolute', bottom: '8px', left: '50%', transform: 'translateX(-50%)', borderRadius: RADIUS.round, padding: '3px 12px', color: STATE.attention.text, borderColor: STATE.attention.text }}
          >
            ↓ Claude asks a question
          </button>
        )}
        {(newBelow > 0 || behind) && !(askBelow && !behind) && (
          <button
            onClick={() => {
              if (behind) return void load();
              setNewBelow(0);
              scrollToBottom();
            }}
            style={{ ...navButton, position: 'absolute', bottom: '8px', left: '50%', transform: 'translateX(-50%)', borderRadius: RADIUS.round, padding: '3px 12px', color: TEXT.primary, borderColor: LINE.strong }}
          >
            ↓ {behind ? 'Newest messages' : newBelow === 1 ? 'New reply' : `${newBelow} new replies`}
          </button>
        )}
      </div>

      {turn.state === 'running' && !ask && loadState === 'ready' && <WorkingLine turn={turn} step={behind ? '' : newestStep(items)} />}
      {turn.state === 'waiting' && !ask && why && !isDeciding && loadState === 'ready' && <WaitingLine why={why} askWentAt={askWas.current.wentAt} onOpenTerminal={openTerminal} />}

      <OpenQuestions questions={questions} draft={reply} unfolded={unfolded} onFold={foldQuestions} onQuote={quoteQuestions} deciding={isDeciding} />

      {/* Reply */}
      <div style={{ borderTop: `1px solid ${LINE.subtle}`, padding: '8px 10px' }}>
        {pending && !asksFirst && !closed && (
          <ReplyPendingBar
            pending={pending}
            sending={sending || isChecking || files.saving}
            onConfirm={confirmPending}
            onCancel={() => {
              attempt.current++;
              sender.cancelPending();
            }}
            onAttach={() => void sender.attachPending()}
          />
        )}
        {asksFirst && !closed && (
          <ReplyPendingBar
            pending={{ ok: false, via: 'confirm-busy', message: asksFirst.why }}
            sending={sending || files.saving}
            onConfirm={asksFirst.go}
            onCancel={() => {
              setAsksFirst(null);
              keyboard({ what: 'reply asked for' });
            }}
          />
        )}
        {outcome && <ReplyOutcomeLine outcome={outcome} note={sender.note} />}
        {draftNote && reply.trim() && (
          <div role="note" style={{ fontSize: FONT.sm, marginBottom: '4px', color: STATE.warn.text }}>
            ⚠ {draftNote}
          </div>
        )}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }}>
          <textarea
            ref={replyRef}
            data-reply-box
            {...files.box}
            value={reply}
            onFocus={() => panelRef.current?.onEngaged()}
            disabled={target.expired || !!closed}
            title={target.expired ? EXPIRED_HINT : undefined}
            rows={Math.min(6, Math.max(2, reply.split('\n').length))}
            placeholder={
              closed
                ? closed
                : isDeciding && !target.expired
                ? 'Your answer… ↩ sends it · ⇧↩ new line · ⌘1–⌘9 quote what is asked above'
                : inPanel && !target.expired
                ? 'Reply (r, or ⌥R in a search)… ↩ sends · ⇧↩ new line'
                : target.expired
                ? 'Cannot reply: the transcript is gone, so this session cannot be resumed'
                : 'Reply to this session… (Enter sends, ⇧Enter new line; select text above and press q to quote it)'
            }
            onChange={(e) => {
              keysGivenAt.current = 0;
              attempt.current++;
              if (checking.current) setNotice('Not sent: the text changed while CodeV looked at the session. ↩ sends it as it is now.');
              setReply(e.target.value);
              setDraftNote(noteAfterEdit(target.sessionId, reply, (e.nativeEvent as InputEvent).inputType));
              writtenText.note(target.sessionId, e.target.value, (e.nativeEvent as InputEvent).inputType, (e.nativeEvent as InputEvent).data);
              replyDrafts.set(target.sessionId, e.target.value);
              panelRef.current?.onReplyEdited();
              afterUndo(e.target, (e.nativeEvent as InputEvent).inputType);
              // A confirmation was for the text as it was.
              if (pending) sender.cancelPending();
              setAsksFirst(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !(e.nativeEvent as any).isComposing) {
                e.preventDefault();
                // Not a ↩ still held from what brought the keys here (a list, a dialog).
                if (e.repeat) return;
                // ⌘↩ answers a question. While one is open, or has just gone, it never sends what stands here.
                if (e.metaKey && isAnswerKey(!!ask, askWas.current.wentAt, Date.now())) {
                  if (ask && reply.trim()) setNotice('⌘↩ is for the question above. ↩ alone sends this reply.');
                  return;
                }
                if (reply.trim() && panel?.deciding && !panel.deciding.isTouched()) setNotice('This text is from before. Press another key or click here, then ↩ sends it.');
                else if (panel?.deciding || Date.now() - keysGivenAt.current > READ_FIRST_MS) send();
              } else if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.nativeEvent as any).isComposing && isQuoting(reply) && goToAnswer(e.currentTarget, e.shiftKey ? -1 : 1)) {
                e.preventDefault();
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
              ...(isQuoting(reply) ? QUOTING_BOX : {}),
            }}
          />
          <button onClick={() => send()} disabled={sending || isChecking || files.saving || !reply.trim() || target.expired || !!closed} style={{ ...navButton, padding: '6px 12px' }}>
            {sending || isChecking ? sendingLabel(sender.slow && !!target.background) : 'Send'}
          </button>
        </div>
        <div style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR, marginTop: '4px' }}>
          {target.expired
            ? EXPIRED_HINT
            : closed
              ? 'What was typed here before is kept.'
            : isDeciding
              ? `${target.background ? BACKGROUND_REPLY_HINT : 'Typed into the session’s terminal, as from ⌘O.'} The next card comes at once.`
            : inPanel
              ? target.background
                ? BACKGROUND_REPLY_HINT
                : 'Typed into the session’s terminal, as from ⌘O. Esc: back to the list, the text is kept.'
              : target.background
              ? `${BACKGROUND_REPLY_HINT} Esc closes and keeps an unsent reply.`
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
