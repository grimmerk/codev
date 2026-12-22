/**
 * What one transcript record MEANS: the only place that decides it. Every
 * reader asks here — the conversation view (⌘O) and the phone page through
 * transcript-pages.ts, `codev session view` through session-transcript.ts —
 * and then chooses what it draws. A second set of rules is how the views
 * came to miss different things.
 *
 * Counted over 217 real transcripts (2.2 GB, Claude Code 2.1.267 to 2.1.356)
 * on 2026-12-23:
 *
 * - **Progress messages** ("· reading the config") are `thinking` blocks with
 *   text in a record whose `thinkingDisplay` is `"updates"`: 3,854, against
 *   30,162 empty ones. Older versions wrote real thinking with no such field
 *   (80 with text); that stays hidden.
 * - **What the user types while a turn runs** is an `attachment` record,
 *   `queued_command`, `commandMode: "prompt"`, `origin.kind: "human"`: 1,344.
 *   Not one was also written as a `user` record, and none of 3,853 ids was
 *   written twice.
 * - **What others send** carries `origin.kind`: `peer` (another session or a
 *   sub-agent, `isMeta: true`), `task-notification`, `plugin`,
 *   `auto-continuation`. A scheduled prompt has no origin but
 *   `turnOrigin: "scheduled"`. Only an absent or `human` origin is the user.
 * - **Slash commands** are `<command-name>` XML in a `user` record (or a
 *   `system` / `local_command` one), their result the next record,
 *   `<local-command-stdout>`. A skill's text follows as `isMeta`: hidden.
 */

export interface AskedQuestion {
  header: string;
  question: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
}

export interface FileChange {
  added: number;
  removed: number;
  patch: string;
}

export type RecordPiece =
  | {
      type: 'said';
      role: 'user' | 'assistant';
      text: string;
      /** The user typed it while a turn was running. */
      midTurn?: true;
      /** A progress message between tool calls, not the reply. */
      interim?: true;
    }
  /** A slash command, or `!` and a shell command, as one line. */
  | { type: 'command'; text: string }
  | { type: 'command-output'; text: string }
  /** Text that entered the conversation from someone who is not the user. */
  | { type: 'from'; sender: string; text: string; detail: string }
  | { type: 'recap'; text: string }
  | { type: 'interrupted' }
  | { type: 'compacted' }
  | { type: 'tool'; id: string; name: string; input: unknown; questions?: AskedQuestion[] }
  | {
      type: 'tool-result';
      toolUseId: string;
      content: unknown;
      isError: boolean;
      /** AskUserQuestion: the answer by question text. */
      answers?: Record<string, string>;
      /** Edit / Write: the change, as unified-diff hunks, and its size. */
      change?: FileChange;
    };

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

/**
 * Whether a raw line can hold anything `piecesOfRecord` reads, before paying
 * for its parse: most lines are bookkeeping, some of them megabytes long.
 */
export const mayHavePieces = (line: string): boolean =>
  line.includes('"type":"user"') ||
  line.includes('"type":"assistant"') ||
  line.includes('"queued_command"') ||
  line.includes('"away_summary"') ||
  line.includes('"local_command"');

const stripReminders = (text: string): string =>
  text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (b): b is { type: string; text: string } =>
        !!b && b.type === 'text' && typeof b.text === 'string',
    )
    .map((b) => b.text)
    .join('\n');
};

/** The text inside the first `<name>…</name>`, or null. */
const tagged = (text: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(text);
  return m ? m[1].trim() : null;
};

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b?\[[0-9;]*m/g;

const oneLine = (text: string, max = 160): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * Text the harness wrote as if the user had: a slash command, its output, a
 * `!` shell command. Null when the text is none of them. An empty list means
 * "one of them, with nothing to show".
 */
const harnessPieces = (text: string): RecordPiece[] | null => {
  const open = /^\s*<([a-z-]+)[\s>]/.exec(text)?.[1];
  switch (open) {
    case 'command-name':
    case 'command-message': {
      const name = tagged(text, 'command-name');
      if (!name) return null;
      return [{ type: 'command', text: `${name} ${tagged(text, 'command-args') ?? ''}`.trim() }];
    }
    case 'bash-input':
      return [{ type: 'command', text: `! ${tagged(text, 'bash-input') ?? ''}`.trim() }];
    case 'local-command-stdout':
    case 'local-command-stderr':
    case 'bash-stdout':
    case 'bash-stderr': {
      const out = ['local-command-stdout', 'local-command-stderr', 'bash-stdout', 'bash-stderr']
        .map((t) => tagged(text, t))
        .filter(Boolean)
        .join('\n')
        .replace(ANSI, '')
        .trim();
      return out ? [{ type: 'command-output', text: out }] : [];
    }
    case 'local-command-caveat':
      return [];
    default:
      return null;
  }
};

/** A message from anyone but the user, with its sender named. */
const fromPiece = (kind: string, origin: Json, text: string): RecordPiece[] => {
  const named = typeof origin?.name === 'string' ? origin.name : '';
  let sender: string;
  let body = typeof origin?.body === 'string' ? origin.body : text;
  let line = '';
  switch (kind) {
    case 'task-notification':
      sender = 'Background task';
      line = tagged(text, 'summary') ?? '';
      body = (tagged(text, 'task-notification') ?? text).trim();
      break;
    case 'plugin':
      sender = named ? `Plugin ${named}` : 'Plugin';
      // Claude Code's own first line says only what the sender already says.
      body = body.replace(/^The \S+ plugin sent a message:\s*/, '');
      break;
    case 'peer': {
      sender = named || (typeof origin?.from === 'string' ? origin.from : '') || 'Another session';
      body = tagged(body, 'cross-session-message') ?? tagged(body, 'agent-message') ?? body;
      break;
    }
    case 'scheduled':
      sender = 'Scheduled prompt';
      break;
    default:
      sender = kind === 'auto-continuation' || kind === 'system' ? 'Claude Code' : kind;
  }
  body = stripReminders(body);
  if (!body) return [];
  return [{ type: 'from', sender, text: oneLine(line || body), detail: body }];
};

/** What a `user` record's (or a queued message's) text is. */
const inputPieces = (
  raw: string,
  origin: Json,
  opts: { meta: boolean; turnOrigin?: unknown; midTurn?: true; mode?: unknown },
): RecordPiece[] => {
  const kind =
    typeof origin === 'string' ? origin : typeof origin?.kind === 'string' ? origin.kind : '';
  if (opts.mode === 'task-notification' || /^\s*<task-notification[\s>]/.test(raw)) {
    return fromPiece('task-notification', origin, raw);
  }
  // Never "You" unless the record says so, or says nothing (older versions).
  if (kind && kind !== 'human') return fromPiece(kind, origin, raw);
  if (opts.meta) {
    return opts.turnOrigin === 'scheduled' ? fromPiece('scheduled', origin, raw) : [];
  }
  const harness = harnessPieces(raw);
  if (harness) return harness;
  if (!kind && (opts.turnOrigin === 'system' || opts.turnOrigin === 'scheduled')) {
    return fromPiece(opts.turnOrigin, origin, raw);
  }
  const text = stripReminders(raw);
  if (!text) return [];
  if (/^\[Request interrupted by user[^\]]*\]$/.test(text)) return [{ type: 'interrupted' }];
  return [{ type: 'said', role: 'user', text, ...(opts.midTurn ? { midTurn: true } : {}) }];
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The questions of an AskUserQuestion call; undefined when it has none. */
const questionsOf = (input: Json): AskedQuestion[] | undefined => {
  const asked = Array.isArray(input?.questions) ? input.questions : [];
  const out = asked
    .filter((q: Json) => q && typeof q.question === 'string')
    .map((q: Json) => ({
      header: str(q.header),
      question: q.question,
      multiSelect: q.multiSelect === true,
      options: (Array.isArray(q.options) ? q.options : [])
        .filter((o: Json) => o && typeof o.label === 'string')
        .map((o: Json) => ({ label: o.label, description: str(o.description) })),
    }));
  return out.length ? out : undefined;
};

const answersOf = (result: Json): Record<string, string> | undefined => {
  if (!Array.isArray(result?.questions) || !result.answers || typeof result.answers !== 'object') {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [q, a] of Object.entries(result.answers)) {
    out[q] = Array.isArray(a) ? a.join(', ') : String(a ?? '');
  }
  return out;
};

/** What an Edit or Write changed; a new file is all added lines. */
const changeOf = (result: Json): FileChange | undefined => {
  const hunks: { head: string; lines: string[] }[] = (
    Array.isArray(result?.structuredPatch) ? result.structuredPatch : []
  )
    .filter((h: Json) => Array.isArray(h?.lines))
    .map((h: Json) => ({
      head: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
      lines: h.lines.map(String),
    }));
  if (!hunks.length && result?.type === 'create' && typeof result.content === 'string') {
    const lines = result.content.replace(/\n$/, '').split('\n');
    hunks.push({ head: `@@ -0,0 +1,${lines.length} @@`, lines: lines.map((l: string) => `+${l}`) });
  }
  if (!hunks.length) return undefined;
  const count = (sign: string) =>
    hunks.reduce((n, h) => n + h.lines.filter((l) => l.startsWith(sign)).length, 0);
  return {
    added: count('+'),
    removed: count('-'),
    patch: hunks.map((h) => [h.head, ...h.lines].join('\n')).join('\n'),
  };
};

/** Everything one parsed record says, in order. Pure. */
export const piecesOfRecord = (record: unknown): RecordPiece[] => {
  if (!record || typeof record !== 'object') return [];
  const r = record as Json;
  if (r.isSidechain) return [];

  if (r.type === 'attachment') {
    const a = r.attachment;
    if (a?.type !== 'queued_command') return [];
    return inputPieces(textOf(a.prompt), a.origin, {
      meta: !!a.isMeta,
      midTurn: true,
      mode: a.commandMode,
    });
  }

  if (r.type === 'system') {
    const text = str(r.content);
    if (r.subtype === 'away_summary') {
      const recap = text.replace(/\s*\(disable recaps in \/config\)\s*$/, '').trim();
      return recap ? [{ type: 'recap', text: recap }] : [];
    }
    return r.subtype === 'local_command' ? (harnessPieces(text) ?? []) : [];
  }

  if (r.type !== 'user' && r.type !== 'assistant') return [];
  if (r.isCompactSummary) return [{ type: 'compacted' }];
  const content = r.message?.content;
  const blocks: Json[] = Array.isArray(content) ? content.filter((b) => b && typeof b === 'object') : [];

  if (r.type === 'user') {
    const results: RecordPiece[] = blocks
      .filter((b) => b.type === 'tool_result' && typeof b.tool_use_id === 'string')
      .map((b) => {
        const answers = answersOf(r.toolUseResult);
        const change = changeOf(r.toolUseResult);
        return {
          type: 'tool-result',
          toolUseId: b.tool_use_id,
          content: b.content,
          isError: b.is_error === true,
          ...(answers ? { answers } : {}),
          ...(change ? { change } : {}),
        };
      });
    const raw = textOf(content);
    if (!raw.trim()) return results;
    return [
      ...inputPieces(raw, r.origin, { meta: !!r.isMeta, turnOrigin: r.turnOrigin }),
      ...results,
    ];
  }

  const out: RecordPiece[] = [];
  if (r.thinkingDisplay === 'updates') {
    for (const b of blocks) {
      if (b.type !== 'thinking') continue;
      const text = str(b.thinking).trim();
      if (text) out.push({ type: 'said', role: 'assistant', text, interim: true });
    }
  }
  const text = r.isMeta ? '' : stripReminders(textOf(content));
  if (text) out.push({ type: 'said', role: 'assistant', text });
  for (const b of blocks) {
    if (b.type !== 'tool_use' || typeof b.name !== 'string') continue;
    const questions = b.name === 'AskUserQuestion' ? questionsOf(b.input) : undefined;
    out.push({
      type: 'tool',
      id: str(b.id),
      name: b.name,
      input: b.input,
      ...(questions ? { questions } : {}),
    });
  }
  return out;
};

/**
 * Which options an answer picked, and what it says beyond them (typed text).
 * A multi-select answer is the labels joined by ", ", and a label can hold a
 * comma itself, so labels are looked for in the answer, longest first. Pure.
 */
export const chosenOptions = (
  question: AskedQuestion,
  answer: string,
): { labels: string[]; other: string } => {
  const labels = question.options.map((o) => o.label);
  if (labels.includes(answer)) return { labels: [answer], other: '' };
  if (!question.multiSelect) return { labels: [], other: answer };
  let rest = `, ${answer}, `;
  const found = new Set<string>();
  for (const label of [...labels].sort((a, b) => b.length - a.length)) {
    const at = rest.indexOf(`, ${label}, `);
    if (at < 0) continue;
    found.add(label);
    rest = `${rest.slice(0, at)}${rest.slice(at + label.length + 2)}`;
  }
  return {
    labels: labels.filter((l) => found.has(l)),
    other: rest.replace(/^, |, $/g, '').replace(/^,\s*$/, '').trim(),
  };
};
