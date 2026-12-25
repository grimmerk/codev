/**
 * The rows of a conversation that are neither a message nor a tool call: a
 * question with options, a slash command and its output, a message from
 * someone who is not the user, a recap. Drawn by the conversation view
 * (session-conversation-ui.tsx); what they are is decided in main
 * (cli/transcript-record.ts).
 */
import { FC, useState } from 'react';

import { AskedQuestion, chosenOptions } from './cli/transcript-record';
import { clockTime, turnEndLine } from './cli/turn-lines';
import type { ToolResultInfo, TranscriptItem } from './cli/transcript-pages';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from './ui-tokens';

const MONO = 'Menlo, Monaco, "Courier New", monospace';

/** Every kind but messages and tool calls. */
export type AsideItem = Exclude<TranscriptItem, { kind: 'user' | 'assistant' | 'tool' }>;

export const isAside = (item: TranscriptItem): item is AsideItem =>
  item.kind !== 'user' && item.kind !== 'assistant' && item.kind !== 'tool';

/** What Find looks through. Pure. */
export const itemText = (item: TranscriptItem): string => {
  if (item.kind === 'tool') return `${item.name} ${item.summary}`;
  if (item.kind === 'turn') return '';
  if (item.kind === 'question') {
    return item.questions
      .map((q) => [q.header, q.question, ...q.options.flatMap((o) => [o.label, o.description])].join('\n'))
      .join('\n');
  }
  return item.kind === 'note' ? `${item.label ?? ''} ${item.detail ?? item.text}` : item.text;
};

const Question: FC<{ q: AskedQuestion; answer?: string; note?: string }> = ({ q, answer, note }) => {
  const picked = answer === undefined ? null : chosenOptions(q, answer);
  return (
    <div style={{ marginTop: '6px' }}>
      <div style={{ whiteSpace: 'pre-wrap' }}>
        {q.header && (
          <span style={{ fontSize: FONT.xs, color: STATE.info.text, border: `1px solid ${LINE.default}`, borderRadius: RADIUS.chip, padding: '0 4px', marginRight: '6px' }}>
            {q.header}
          </span>
        )}
        <span data-quote-text="session">{q.question}</span>
        {q.multiSelect && <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}> (choose any)</span>}
      </div>
      {q.options.map((o, i) => {
        const on = !!picked?.labels.includes(o.label);
        return (
          <div key={i} style={{ display: 'flex', gap: '6px', margin: '3px 0 0 4px', color: picked && !on ? HINT_TEXT_COLOR : TEXT.body }}>
            <span style={{ width: '16px', flexShrink: 0, color: on ? STATE.live.text : HINT_TEXT_COLOR }}>{on ? '✓' : `${i + 1}.`}</span>
            <span data-quote-text="session">
              <span style={{ fontWeight: on ? 600 : 400, color: on ? STATE.live.text : undefined }}>{o.label}</span>
              {o.description && <span style={{ display: 'block', fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>{o.description}</span>}
            </span>
          </div>
        );
      })}
      {picked?.other && (
        <div style={{ margin: '3px 0 0 4px', color: STATE.live.text, whiteSpace: 'pre-wrap' }}>✓ {picked.other}</div>
      )}
      {note && <div style={{ margin: '3px 0 0 4px', color: TEXT.body, whiteSpace: 'pre-wrap' }}>Your note: {note}</div>}
    </div>
  );
};

/** One row. `current` is the Find / jump mark, as on messages. */
export const AsideRow: FC<{ item: AsideItem; result?: ToolResultInfo; current: boolean }> = ({ item, result, current }) => {
  const [open, setOpen] = useState(false);
  const outline = { border: `1px solid ${current ? STATE.warn.text : 'transparent'}`, borderRadius: RADIUS.control };

  if (item.kind === 'question') {
    const waiting = !result;
    return (
      <div
        data-conv-item={item.id}
        style={{
          margin: '6px 0',
          padding: '6px 10px',
          fontSize: FONT.md,
          lineHeight: 1.45,
          wordBreak: 'break-word',
          background: SURFACE.list,
          border: `1px solid ${current || waiting ? STATE.warn.text : LINE.subtle}`,
          borderRadius: RADIUS.panel,
        }}
      >
        <div style={{ fontSize: FONT.xs, color: waiting ? STATE.warn.text : HINT_TEXT_COLOR }}>
          {waiting ? 'Claude asks — answer it in the session' : result.answers ? 'Claude asked · you answered' : 'Claude asked · not answered'}
        </div>
        {item.questions.map((q, i) => (
          <Question key={i} q={q} answer={result?.answers?.[q.question]} note={result?.notes?.[q.question]} />
        ))}
      </div>
    );
  }

  if (item.kind === 'turn') {
    return (
      <div data-conv-item={item.id} title={clockTime(item.timestamp)} style={{ ...outline, margin: '0 0 8px', padding: '0 10px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        {turnEndLine(item.durationMs, item.timestamp)}
      </div>
    );
  }

  if (item.kind === 'command') {
    return (
      <div data-conv-item={item.id} style={{ ...outline, margin: '6px 0 0', padding: '1px 10px', fontFamily: MONO, fontSize: FONT.sm, color: TEXT.body, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
        <span style={{ color: HINT_TEXT_COLOR }}>❯ </span>
        {item.text}
      </div>
    );
  }

  const isOutput = item.kind === 'command-output';
  const label = item.kind === 'note' ? item.label : undefined;
  const whole = item.kind === 'note' ? item.detail : item.text;
  const first = isOutput ? item.text.split('\n')[0] : item.text;
  const folds = !!whole && whole !== first;
  if (!isOutput && !label) {
    return (
      <div data-conv-item={item.id} style={{ ...outline, fontSize: FONT.sm, color: HINT_TEXT_COLOR, textAlign: 'center', margin: '8px 0', fontStyle: 'italic' }}>
        {item.text}
      </div>
    );
  }
  return (
    <div data-conv-item={item.id} style={{ ...outline, margin: isOutput ? '0 0 6px' : '4px 0', padding: '1px 10px', fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
      <div
        role={folds ? 'button' : undefined}
        tabIndex={folds ? -1 : undefined}
        onClick={folds ? () => setOpen((o) => !o) : undefined}
        title={folds ? (open ? 'Hide the whole text' : 'Show the whole text') : undefined}
        style={{
          display: 'flex',
          gap: '6px',
          cursor: folds ? 'pointer' : 'default',
          // A recap is read whole; everything else is one line until opened.
          whiteSpace: folds ? 'nowrap' : 'pre-wrap',
          overflow: 'hidden',
        }}
      >
        <span style={{ width: '10px', flexShrink: 0 }}>{folds ? (open ? '▾' : '▸') : isOutput ? '⎿' : '·'}</span>
        {label && (
          <span style={{ color: STATE.info.text, flexShrink: 0, maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        )}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{first}</span>
      </div>
      {open && folds && (
        <pre style={{ fontFamily: 'inherit', color: TEXT.body, background: SURFACE.list, padding: '4px 6px', margin: '2px 0 4px 16px', whiteSpace: 'pre-wrap', wordBreak: 'break-word', borderRadius: RADIUS.chip, maxHeight: '300px', overflowY: 'auto' }}>
          {whole}
        </pre>
      )}
    </div>
  );
};
