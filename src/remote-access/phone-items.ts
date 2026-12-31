/**
 * A session's conversation as the phone page shows it. What the records mean
 * is decided where every view's is (cli/transcript-record.ts, through
 * transcript-pages.ts); this file only makes them small: tool calls become
 * one line per run, and what must not leave the Mac is dropped here — tool
 * RESULTS, tool inputs, diffs, whole messages from others, folder paths of
 * the files a tool touched.
 */
import * as fs from 'fs';
import * as path from 'path';

import { isSameAsk } from '../answer-question/ask-choices';
import type { RunningCall } from '../cli/session-turn';
import { chosenOptions } from '../cli/transcript-record';
import { formatDuration, withoutRepeatedEnds } from '../cli/turn-lines';
import { readTranscriptPage, ToolResultInfo, TranscriptItem } from '../cli/transcript-pages';
import type { OpenAsk } from '../session-asks';

export interface PhoneQuestion {
  header: string;
  question: string;
  multiSelect: boolean;
  options: { label: string; description: string; chosen: boolean }[];
  /** What the person wrote instead of, or beside, the options. */
  other: string;
  /** What they added to the answer. */
  note: string;
}

export type PhoneItem = { id: string } & (
  | {
      kind: 'user' | 'assistant';
      timestamp: string;
      text: string;
      midTurn?: true;
      truncated?: true;
    }
  | { kind: 'progress' | 'command' | 'output'; text: string }
  /** `calls`: the newest of a run, oldest first; `count` is all of them. */
  | { kind: 'tools'; count: number; summary: string; calls: string[] }
  | { kind: 'question'; state: 'open' | 'answered' | 'unanswered'; questions: PhoneQuestion[] }
  | { kind: 'note'; label: string; text: string }
  /** The end of a turn; the page adds the time in the phone's own clock. */
  | { kind: 'turn'; duration: string; timestamp: string }
);

export const MAX_TEXT = 8000;
const MAX_LINE = 160;
const MAX_CALLS = 30;

const line = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > MAX_LINE ? `${t.slice(0, MAX_LINE - 1)}…` : t;
};
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** What a call does, without the folder a file or search tool worked in. */
const whatOf = (name: string, summary: string): string => {
  if (FILE_TOOLS.has(name)) return path.basename(summary);
  // toolSummary writes a search as "<pattern>  in <folder>".
  if (name === 'Grep' && summary.includes('  in ')) return summary.slice(0, summary.lastIndexOf('  in '));
  return summary;
};
const toolLine = (t: Extract<TranscriptItem, { kind: 'tool' }>): string => line(`${t.name} ${whatOf(t.name, t.summary)}`);

/** The call that runs now, for the page's last line. Pure. */
export const phoneCall = (call: RunningCall): RunningCall => ({ ...call, what: line(whatOf(call.name, call.what)) });

/** An open question the page can answer: by the numbers of its options, so that a cut text changes nothing. */
export interface PhoneAsk {
  id: string;
  nonce: string;
  questions: { header: string; question: string; multiSelect: boolean; options: { label: string; description: string }[]; hasPreviews: boolean }[];
}

/** Pure. */
export const phoneAsk = (ask: OpenAsk): PhoneAsk => ({
  id: ask.id,
  nonce: ask.nonce,
  questions: ask.questions.map((q) => ({
    header: line(q.header),
    question: clip(q.question, 2000),
    multiSelect: q.multiSelect,
    options: q.options.map((o) => ({ label: line(o.label), description: clip(o.description, 500) })),
    hasPreviews: q.hasPreviews,
  })),
});

/** The items without the question that stands below them with its choices. Pure. */
export const withoutAsked = (items: PhoneItem[], ask: OpenAsk | null): PhoneItem[] =>
  ask ? items.filter((i) => !(i.kind === 'question' && i.state === 'open' && isSameAsk(i.questions, ask))) : items;

/** "Bash ×4, Read": the tools of a run, most used first. */
const runSummary = (names: string[]): string => {
  const n = new Map<string, number>();
  for (const name of names) n.set(name, (n.get(name) ?? 0) + 1);
  return [...n]
    .sort((a, b) => b[1] - a[1])
    .map(([name, c]) => (c > 1 ? `${name} ×${c}` : name))
    .join(', ');
};

const questionItem = (
  item: Extract<TranscriptItem, { kind: 'question' }>,
  result: ToolResultInfo | undefined,
): PhoneItem => ({
  id: item.id,
  kind: 'question',
  state: !result ? 'open' : result.answers ? 'answered' : 'unanswered',
  questions: item.questions.map((q) => {
    const answer = result?.answers?.[q.question];
    const picked = answer === undefined ? { labels: [], other: '' } : chosenOptions(q, answer);
    return {
      header: line(q.header),
      question: clip(q.question, 2000),
      multiSelect: q.multiSelect,
      options: q.options.map((o) => ({
        label: line(o.label),
        description: clip(o.description, 500),
        chosen: picked.labels.includes(o.label),
      })),
      other: clip(picked.other, 2000),
      note: clip(result?.notes?.[q.question] ?? '', 2000),
    };
  }),
});

/** Pure. */
export const phoneItems = (
  items: readonly TranscriptItem[],
  results: Record<string, ToolResultInfo>,
): PhoneItem[] => {
  const out: PhoneItem[] = [];
  let run: Extract<TranscriptItem, { kind: 'tool' }>[] = [];
  const flush = () => {
    if (!run.length) return;
    out.push({
      // By what comes before it, not by its first call: once the byte limit
      // cuts into a long run, its first call moves with every append, and the
      // page would close a run the person opened.
      id: `after:${out.length ? out[out.length - 1].id : 'start'}`,
      kind: 'tools',
      count: run.length,
      summary: runSummary(run.map((t) => t.name)),
      calls: run.slice(-MAX_CALLS).map(toolLine),
    });
    run = [];
  };
  for (const i of withoutRepeatedEnds(items)) {
    if (i.kind === 'tool') {
      run.push(i);
      continue;
    }
    flush();
    switch (i.kind) {
      case 'user':
      case 'assistant':
        if (i.interim) {
          out.push({ id: i.id, kind: 'progress', text: clip(i.text, 1000) });
          break;
        }
        out.push({
          id: i.id,
          kind: i.kind,
          timestamp: i.timestamp,
          text: i.text.slice(0, MAX_TEXT),
          ...(i.midTurn ? { midTurn: true } : {}),
          ...(i.text.length > MAX_TEXT ? { truncated: true } : {}),
        });
        break;
      case 'question':
        out.push(questionItem(i, results[i.toolUseId]));
        break;
      case 'command':
        out.push({ id: i.id, kind: 'command', text: clip(i.text, 1000) });
        break;
      case 'command-output':
        // The confirmation ("Set effort to high"), not a report's body.
        out.push({ id: i.id, kind: 'output', text: line(i.text.split('\n')[0]) });
        break;
      case 'turn':
        out.push({ id: i.id, kind: 'turn', duration: formatDuration(i.durationMs), timestamp: i.timestamp });
        break;
      case 'note':
        out.push({ id: i.id, kind: 'note', label: line(i.label ?? ''), text: i.label === 'Recap' ? clip(i.text, 1000) : line(i.text) });
        break;
    }
  }
  flush();
  return out;
};

export interface PhoneTranscript {
  items: PhoneItem[];
  hasMore: boolean;
}

/**
 * Reads the last `limit` items. A phone asks every few seconds, so a file
 * that has not changed since the last answer is not read again (one entry
 * per file, the newest few files), and no more than `maxBytes` of the end is
 * ever read.
 */
export const createPhoneReader = (maxBytes: number, keep = 4) => {
  const cache = new Map<string, { stamp: string; value: PhoneTranscript }>();
  return (file: string, limit: number): PhoneTranscript => {
    const st = fs.statSync(file);
    const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${limit}`;
    const hit = cache.get(file);
    if (hit?.stamp === stamp) return hit.value;

    let raw: TranscriptItem[] = [];
    const results: Record<string, ToolResultInfo> = {};
    let shown: PhoneItem[] = [];
    let before: number | undefined;
    let left = maxBytes;
    let atStart = false;
    // One phone line can be dozens of tool calls: read on until there are
    // enough lines, not enough records.
    while (shown.length <= limit && !atStart && left > 0) {
      const page = readTranscriptPage(file, { before, maxItems: 2 * limit, maxBytes: left });
      left -= page.end - page.start;
      before = page.start;
      atStart = page.atStart;
      for (const [id, r] of Object.entries(page.results)) results[id] ??= r;
      raw = [...page.items, ...raw];
      shown = phoneItems(raw, results);
    }
    const value = { items: shown.slice(-limit), hasMore: shown.length > limit };
    cache.delete(file);
    cache.set(file, { stamp, value });
    if (cache.size > keep) cache.delete(cache.keys().next().value as string);
    return value;
  };
};
