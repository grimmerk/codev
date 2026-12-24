import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';

import type { FullTextSnippet } from './cli/full-text-view';
import { FullTextMatchLines } from './search-result-card';
import {
  currentFullTextMatches,
  displaySnippet,
  findStartAfterJump,
  itemAtOffset,
  itemAtTime,
  jumpLanding,
  jumpNeedsEarlier,
  jumpOf,
  linkFindNeedle,
  pickResultSnippets,
  plainMatchLabel,
  plainSearchJump,
  promptJump,
  snippetKindLabel,
  stepFindFrom,
  trimLink,
} from './search-result-snippets';
import { itemText } from './conversation-items-ui';
import { itemsFromRecord, TranscriptItem } from './cli/transcript-pages';

const sn = (over: Partial<FullTextSnippet>): FullTextSnippet => ({
  role: 'assistant',
  timestamp: '2026-11-02T10:00:00.000Z',
  score: 1,
  text: 'fixed the retry loop',
  highlights: [[10, 15]],
  ...over,
});

describe('snippetKindLabel', () => {
  it('names who said a message, and where a link was', () => {
    expect(snippetKindLabel(sn({ role: 'user' }))).toBe('you said');
    expect(snippetKindLabel(sn({}))).toBe('claude said');
    expect(snippetKindLabel(sn({ field: 'link', role: 'tool_result' }))).toBe('link · tool result');
    expect(snippetKindLabel(sn({ field: 'link', role: 'tool_use' }))).toBe('link · tool call');
    expect(snippetKindLabel(sn({ field: 'link', role: 'peer' }))).toBe('link · peer');
    expect(snippetKindLabel(sn({ field: 'link', role: 'other' }))).toBe('link · other');
  });
});

describe('pickResultSnippets', () => {
  it('keeps the best ones, drops repeats of the same text from the same place', () => {
    const a = sn({ text: 'a' });
    const got = pickResultSnippets([a, sn({ text: 'a', offset: 9 }), sn({ text: 'b' }), sn({ text: 'c' })], 2);
    expect(got.map((s) => s.text)).toEqual(['a', 'b']);
    // The same link pasted by you and returned by a tool: two reasons.
    const two = pickResultSnippets([sn({ field: 'link', role: 'user', text: 'k' }), sn({ field: 'link', role: 'tool_result', text: 'k' })], 3);
    expect(two).toHaveLength(2);
  });

  it('keeps one link said in different sentences as different lines', () => {
    const hit = (said: string) =>
      sn({ field: 'link', role: 'user', text: 'example.com/x', context: { text: said, highlights: [[0, 3]] } });
    const got = pickResultSnippets([hit('one'), hit('two'), hit('one'), hit('three')], 3);
    expect(got.map((s) => s.context?.text)).toEqual(['one', 'two', 'three']);
  });

  it('shows both kinds when the result mixes text and link hits', () => {
    const text = [sn({ text: 't1' }), sn({ text: 't2' }), sn({ text: 't3' })];
    const link = sn({ field: 'link', text: 'gh:acme/app#12' });
    expect(pickResultSnippets([...text, link], 3).map((s) => s.text)).toEqual(['t1', 't2', 'gh:acme/app#12']);
    // One line only: the best, whatever its kind.
    expect(pickResultSnippets([...text, link], 1).map((s) => s.text)).toEqual(['t1']);
    expect(pickResultSnippets(text, 0)).toEqual([]);
  });
});

describe('displaySnippet', () => {
  const fmt = (ms: number) => new Date(ms).toISOString();
  it('turns canonical keys back into names and highlights them whole', () => {
    const d = displaySnippet(
      sn({ field: 'link', text: 'slack:c045abcde/1762179394.216534  gh:acme/app#12', highlights: [[0, 33], [40, 42]] }),
      fmt,
    );
    expect(d.text).toBe('Slack C045ABCDE · 2025-11-03T14:16:34.216Z  acme/app#12');
    expect(d.highlights.map(([a, b]) => d.text.slice(a, b))).toEqual([
      'Slack C045ABCDE · 2025-11-03T14:16:34.216Z',
      'acme/app#12',
    ]);
  });

  it('shows a link hit as the sentence it was written in, when there is one', () => {
    const said = 'why did https://example.com/x fail?';
    const link = sn({
      field: 'link',
      role: 'user',
      text: 'example.com/x',
      highlights: [[0, 13]],
      context: { text: said, highlights: [[8, 29]] },
    });
    const d = displaySnippet(link, fmt);
    expect(d.text).toBe(said);
    expect(d.highlights.map(([a, b]) => d.text.slice(a, b))).toEqual(['https://example.com/x']);
    // Without one (a Slack call's bare fields), the key's name as before.
    const call = sn({ field: 'link', role: 'tool_use', text: 'slack:c045abcde/1762179394.216534', highlights: [[0, 33]] });
    expect(displaySnippet(call, fmt).text).toBe('Slack C045ABCDE · 2025-11-03T14:16:34.216Z');
  });

  it('leaves written links and text snippets as they are', () => {
    const link = sn({ field: 'link', text: 'github.com/acme/app/pull/12  example.com/x', highlights: [[0, 5]] });
    const d = displaySnippet(link, fmt);
    expect(d.text).toBe(link.text);
    expect(d.highlights).toEqual([[0, 'github.com/acme/app/pull/12'.length]]);
    const text = sn({});
    expect(displaySnippet(text, fmt)).toEqual({ text: text.text, highlights: text.highlights });
  });
});

describe('jumpOf', () => {
  it('jumps to the line and finds the highlighted words of a message', () => {
    expect(jumpOf(sn({ offset: 120 }))).toEqual({ offset: 120, find: 'retry' });
  });

  it('jumps to a link line without a Find term (the key is normalised)', () => {
    expect(jumpOf(sn({ field: 'link', offset: 7, text: 'slack:c1/1.2', highlights: [[0, 12]] }))).toEqual({ offset: 7 });
  });

  it('puts the searched link\'s needle in Find for a link line', () => {
    const link = sn({ field: 'link', offset: 7, text: 'slack:c1/1.2', highlights: [[0, 12]] });
    expect(jumpOf(link, 'C0123ABCD')).toEqual({ offset: 7, find: 'C0123ABCD' });
    // With several links searched, each line has its own.
    expect(jumpOf({ ...link, link: 'acme/app#12' }, 'C0123ABCD')).toEqual({ offset: 7, find: '#12' });
    // A text line keeps its own words.
    expect(jumpOf(sn({ offset: 120 }), 'C0123ABCD')).toEqual({ offset: 120, find: 'retry' });
  });

  it('cannot jump without an offset (an older index binary)', () => {
    expect(jumpOf(sn({}))).toBeNull();
    expect(jumpOf(sn({ offset: -1 }))).toBeNull();
  });
});

describe('itemAtOffset', () => {
  const ids = ['100:t', '250:0', '250:1', '400:t'];
  it('lands on the last item at or before the line', () => {
    expect(itemAtOffset(ids, 250)).toBe('250:1');
    // A tool result's own line renders no item: the call before it is shown.
    expect(itemAtOffset(ids, 300)).toBe('250:1');
    expect(itemAtOffset(ids, 100)).toBe('100:t');
  });

  it('is null when every loaded item is after the line', () => {
    expect(itemAtOffset(ids, 99)).toBeNull();
    expect(itemAtOffset([], 5)).toBeNull();
  });
});

describe('plain-search lines', () => {
  it('use the full-text names for the same ideas', () => {
    expect(plainMatchLabel('prompt')).toBe(snippetKindLabel({ role: 'user' }));
    expect(plainMatchLabel('assistant')).toBe(snippetKindLabel({ role: 'assistant' }));
    expect(plainMatchLabel('reply')).toBe('claude said');
    expect(plainMatchLabel('path')).toBe('path');
  });

  it('jump by the prompt time, with the first word in Find', () => {
    expect(promptJump(1000, ['retry', 'loop'])).toEqual({ at: 1000, find: 'retry' });
    expect(promptJump(1000, [])).toEqual({ at: 1000 });
    expect(promptJump(0, ['retry'])).toBeNull();
  });
});

describe('itemAtTime', () => {
  const items = [
    { id: '10:t', kind: 'user', timestamp: '2026-11-01T10:00:00.000Z' },
    { id: '20:t', kind: 'assistant', timestamp: '2026-11-01T10:00:00.400Z' },
    { id: '30:t', kind: 'user', timestamp: '2026-11-01T10:05:00.000Z' },
  ];
  it('lands on the user message nearest the prompt time', () => {
    expect(itemAtTime(items, Date.parse('2026-11-01T10:00:00.350Z'))).toBe('10:t');
    expect(itemAtTime(items, Date.parse('2026-11-01T10:04:59.990Z'))).toBe('30:t');
  });

  it('is null when no user message is within a minute', () => {
    expect(itemAtTime(items, Date.parse('2026-11-01T10:02:30.000Z'))).toBeNull();
    // A slash command is a prompt too; one typed mid-turn counts from when it was typed.
    const command = { id: '40:0', kind: 'command', timestamp: '2026-11-01T10:07:00.000Z' };
    expect(itemAtTime([...items, command], Date.parse('2026-11-01T10:07:00.010Z'))).toBe('40:0');
    const queued = {
      type: 'attachment',
      attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'also this', timestamp: '2026-11-01T10:09:00.000Z' },
      timestamp: '2026-11-01T10:15:00.000Z',
    };
    expect(itemAtTime(itemsFromRecord(queued, 50).items, Date.parse('2026-11-01T10:09:00.010Z'))).toBe('50:0');
    expect(itemAtTime([], 5)).toBeNull();
  });
});

describe('linkFindNeedle', () => {
  // Query values arrive lowercased (parseQuery).
  const slack = 'https://acme.slack.com/archives/c0123abcd/p1700000000000100?thread_ts=1699999999.000200&cid=c0123abcd';
  const pr = 'https://github.com/acme/app/pull/12';

  it('picks the part every spelling of the link shares', () => {
    expect(linkFindNeedle(slack)).toBe('C0123ABCD');
    expect(linkFindNeedle('acme.slack.com/archives/c0123abcd/p1700000000000100')).toBe('C0123ABCD');
    expect(linkFindNeedle('https://app.slack.com/client/t0123/c0123abcd/thread/c0123abcd-1700000000.000100')).toBe('C0123ABCD');
    expect(linkFindNeedle('slack:c0123abcd/1700000000.000100')).toBe('C0123ABCD');
    expect(linkFindNeedle(pr)).toBe('acme/app/pull/12');
    expect(linkFindNeedle('github.com/acme/app/issues/7#issuecomment-1')).toBe('acme/app/issues/7');
    expect(linkFindNeedle('acme/app#12')).toBe('#12');
    // A leading zero names no pull request, as in the index.
    expect(linkFindNeedle('gh:acme/app#012')).toBe('gh:acme/app#012');
    expect(linkFindNeedle('https://github.com/acme/app/pull/012')).toBe('https://github.com/acme/app/pull/012');
    expect(linkFindNeedle('docs.example')).toBe('docs.example');
    expect(linkFindNeedle('  ')).toBeNull();
  });

  // What the conversation view's Find matches.
  const searchable = (items: TranscriptItem[]) => items.map((i) => itemText(i).toLowerCase());
  const found = (needle: string | null, record: unknown) =>
    !!needle && searchable(itemsFromRecord(record, 0).items).some((t) => t.includes(needle.toLowerCase()));
  const user = (text: string) => ({ type: 'user', timestamp: 't', message: { role: 'user', content: text } });
  const said = (text: string) => ({
    type: 'assistant',
    timestamp: 't',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  });
  const call = (name: string, input: Record<string, string>) => ({
    type: 'assistant',
    timestamp: 't',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name, input }] },
  });

  it('takes a path only from the real host, with a whole number', () => {
    for (const v of [
      'https://example.com/github.com/acme/app/pull/12',
      'https://example.com/?to=https://github.com/acme/app/pull/12',
      'https://mirror.github.com/acme/app/pull/12',
      'https://github.com/acme/app/pull/12abc',
      'https://example.com/slack.com/archives/C0123ABCD/x',
    ]) {
      expect(linkFindNeedle(v)).toBe(v);
    }
    expect(linkFindNeedle('https://www.github.com/acme/app/pull/12/files')).toBe('acme/app/pull/12');
    expect(linkFindNeedle('github.com/acme/app/pull/12?diff=split')).toBe('acme/app/pull/12');
  });

  it('drops the punctuation a link was pasted with', () => {
    expect(linkFindNeedle(`${pr}.`)).toBe('acme/app/pull/12');
    expect(linkFindNeedle('acme/app#12,')).toBe('#12');
    expect(linkFindNeedle('https://docs.example.com/page).')).toBe('https://docs.example.com/page');
    expect(linkFindNeedle('example.com.')).toBe('example.com');
    // A word being typed is not a link, nor is other text with a slash.
    expect(linkFindNeedle('acme_')).toBe('acme_');
    expect(linkFindNeedle('acme/app review')).toBe('acme/app review');
  });

  it('cuts a link value where the index does', () => {
    // The Rust side (`cut_link_value`) runs the same file.
    const cases: [string, string][] = JSON.parse(
      readFileSync(join(__dirname, '../native/codev-index/fixtures/link-value-cases.json'), 'utf8'),
    );
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.map(([value]) => [value, trimLink(value)])).toEqual(cases);
  });

  it('is found in the messages and tool calls a link hit lands on', () => {
    const s = linkFindNeedle(slack);
    // The link pasted with words, as written (upper case), and the Slack
    // call that read the thread with no link at all.
    expect(found(s, user('why did this fail? https://acme.slack.com/archives/C0123ABCD/p1700000000000100 thanks'))).toBe(true);
    expect(found(s, call('mcp__slack__slack_read_thread', { channel_id: 'C0123ABCD', message_ts: '1699999999.000200' }))).toBe(true);
    // A pull request: a bare link and a Markdown one.
    expect(found(linkFindNeedle(pr), said('merged https://github.com/acme/app/pull/12.'))).toBe(true);
    expect(found(linkFindNeedle(pr), said('see [#12](https://github.com/acme/app/pull/12)'))).toBe(true);
    expect(found(linkFindNeedle('acme/app#12'), said('see [#12](https://github.com/acme/app/pull/12)'))).toBe(true);
    expect(found(linkFindNeedle('acme/app#12'), said('acme/app#12 is green'))).toBe(true);
    // Another channel's link is not.
    expect(found(s, user('https://acme.slack.com/archives/C0999ZZZZ/p1700000000000100'))).toBe(false);
  });
});

describe('jumpLanding', () => {
  const items = [
    { id: '1000:0', kind: 'user', timestamp: '2026-11-01T10:00:00.000Z' },
    { id: '2000:0', kind: 'assistant', timestamp: '2026-11-01T10:05:00.000Z' },
  ];
  const at = (iso: string) => ({ at: Date.parse(iso) });

  it('says so, rather than land on the oldest loaded message, when the target was not reached', () => {
    const loaded = { items, start: 900, atStart: false };
    expect(jumpNeedsEarlier({ offset: 500 }, loaded)).toBe(true);
    expect(jumpLanding({ offset: 500 }, loaded)).toEqual({ id: null, notLoaded: true });
    expect(jumpLanding(at('2026-11-01T09:00:00.000Z'), loaded)).toEqual({ id: null, notLoaded: true });
  });

  it('lands on the item at or before the line, or on the first when the line is before every item', () => {
    const loaded = { items, start: 900, atStart: false };
    expect(jumpLanding({ offset: 2500 }, loaded)).toEqual({ id: '2000:0', notLoaded: false });
    // The line is loaded but shows no item of its own (a queued prompt).
    expect(jumpLanding({ offset: 950 }, loaded)).toEqual({ id: '1000:0', notLoaded: false });
  });

  it('is not "not loaded" when the view has everything and does not show the prompt', () => {
    const whole = { items, start: 0, atStart: true };
    expect(jumpLanding(at('2026-11-01T09:00:00.000Z'), whole)).toEqual({ id: null, notLoaded: false });
    expect(jumpLanding(at('2026-11-01T10:00:00.010Z'), whole)).toEqual({ id: '1000:0', notLoaded: false });
  });
});

describe('currentFullTextMatches', () => {
  const response = { ok: true as const, matches: { s1: 'hit' } };

  it('gives the matches only for the query in the box, once answered', () => {
    expect(currentFullTextMatches({ query: 'text:a', pending: false, response }, 'text:a')).toEqual({ s1: 'hit' });
    // Still the previous answer while the new one is on its way.
    expect(currentFullTextMatches({ query: 'text:b', pending: true, response }, 'text:b')).toBeNull();
    expect(currentFullTextMatches({ query: 'text:a', pending: false, response }, 'text:b')).toBeNull();
    expect(currentFullTextMatches({ query: 'text:a', pending: false, response: { ok: false } }, 'text:a')).toBeNull();
    expect(currentFullTextMatches(null, 'text:a')).toBeNull();
  });
});

describe('FullTextMatchLines', () => {
  const lineOf = (onJump: ((jump: unknown) => void) | null) => {
    // The component has no hooks: its output is read without a DOM.
    const out: any = FullTextMatchLines({
      match: { hits: 1, snippets: [sn({ offset: 120 })] },
      selected: false,
      onJump,
      lineStyle: {},
      markerStyle: {},
      highlightStyle: {},
    });
    return [out.props.children].flat()[0].props;
  };
  const click = (props: any) => {
    const e = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
    props.onClick(e);
    return e;
  };

  it('a click on a line jumps to it', () => {
    const onJump = vi.fn();
    click(lineOf(onJump));
    expect(onJump).toHaveBeenCalledWith({ offset: 120, find: 'retry' });
  });

  it('while the lines are the previous query\'s, a click does nothing, not even open the row', () => {
    const line = lineOf(null);
    expect(click(line).stopPropagation).toHaveBeenCalled();
    expect(line.style.cursor).toBe('default');
  });
});

describe('Find after a jump', () => {
  const ids = ['0:t', '10:0', '20:t', '30:0', '40:t'];

  it('starts at the jumped-to item when it matches', () => {
    expect(findStartAfterJump(ids, ['0:t', '20:t', '40:t'], '20:t')).toEqual({ at: 1, pending: false });
  });

  it('starts at the first match after it, keeping it outlined, when it does not', () => {
    // A tool-result link lands on the call (10:0), whose summary lacks the needle.
    expect(findStartAfterJump(ids, ['0:t', '20:t', '40:t'], '10:0')).toEqual({ at: 1, pending: true });
    // Nothing after it: wrap to the first.
    expect(findStartAfterJump(ids, ['0:t', '20:t'], '30:0')).toEqual({ at: 0, pending: true });
    expect(findStartAfterJump(ids, [], '10:0')).toBeNull();
  });

  it('lets the first Enter land on that match, and ⇧Enter on the one before', () => {
    expect(stepFindFrom(1, 3, 1, true)).toBe(1);
    expect(stepFindFrom(1, 3, -1, true)).toBe(0);
    expect(stepFindFrom(0, 3, -1, true)).toBe(2);
    // Then it steps as usual.
    expect(stepFindFrom(1, 3, 1, false)).toBe(2);
    expect(stepFindFrom(2, 3, 1, false)).toBe(0);
    expect(stepFindFrom(5, 3, 1, false)).toBe(0);
    expect(stepFindFrom(0, 0, 1, false)).toBe(0);
  });
});

describe('plainSearchJump', () => {
  const hits = [{ at: 100 }, { at: 200 }, { at: 300 }];

  it('opens at the end when the title matched', () => {
    expect(plainSearchJump({ reasons: ['title', 'prompt'], hits }, ['retry'])).toBeNull();
  });

  it('opens at the most recent matching prompt otherwise', () => {
    expect(plainSearchJump({ reasons: ['prompt'], hits }, ['retry'])).toEqual({ at: 300, find: 'retry' });
    // Past the first 20 hits, the one read from the end.
    expect(plainSearchJump({ reasons: [], hits, lastHit: { at: 900 } }, ['retry'])).toEqual({ at: 900, find: 'retry' });
    expect(plainSearchJump({ reasons: ['path'], hits: [] }, ['retry'])).toBeNull();
    expect(plainSearchJump(undefined, ['retry'])).toBeNull();
  });
});
