import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { claudeNotesFor, NotesFacts } from './codex-claude-notes';
import type { CodexRegistryFields } from './codex-accounts';
import { memorySlug } from './memory-dir';

let base: string;
let repo: string;
let plain: string;
let personal: string;
let work: string;
let index: (root: string) => string;

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cx-notes-')));
  repo = path.join(base, 'shop');
  plain = path.join(base, 'many-things');
  personal = path.join(base, 'codex');
  work = path.join(base, 'codex-work');
  // What git's own search looks for, so no git is started.
  for (const d of ['.git/objects', 'src']) fs.mkdirSync(path.join(repo, d), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  for (const d of [plain, personal, work]) fs.mkdirSync(d);
  index = (root) => path.join(base, 'claude', 'projects', memorySlug(root), 'memory', 'MEMORY.md');
  for (const root of [repo, plain]) {
    fs.mkdirSync(path.dirname(index(root)), { recursive: true });
    fs.writeFileSync(index(root), '- a note\n');
  }
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const registry = (over: Partial<CodexRegistryFields> = {}): CodexRegistryFields => ({
  codexAccounts: [{ label: 'personal', home: personal }, { label: 'work', home: work }],
  accounts: [{ label: 'main', defaultCodex: 'personal' }],
  ...over,
});
const TWO = [{ label: 'main', defaultCodex: 'personal' }, { label: 'office', defaultCodex: 'work' }];
const ask = (over: Partial<NotesFacts> = {}) =>
  claudeNotesFor({
    folder: path.join(repo, 'src'),
    home: personal,
    defaultHome: personal,
    registry: registry(),
    anchorDir: path.join(base, 'claude'),
    remotes: () => ({ urls: ['git@example.com:acme/shop.git'], answered: true }),
    ...over,
  });
const why = (over: Partial<NotesFacts>) => {
  const r = ask(over);
  return 'why' in r ? r.why : `NAMED ${r.file}`;
};

describe('claudeNotesFor: only to the Codex account that belongs to the repository', () => {
  it('one Claude account: its Codex account, and no other', () => {
    expect(ask()).toEqual({ file: index(repo) });
    expect(why({ home: work })).toContain('not every Claude account');
  });

  it('Claude accounts with different Codex accounts share one index: neither gets it without a rule', () => {
    expect(why({ registry: registry({ accounts: TWO }) })).toContain('not every Claude account');
    expect(why({ registry: registry({ accounts: TWO }), home: work })).toContain('not every Claude account');
  });

  it('a rule for the owner decides it for all of them', () => {
    const ruled = registry({ accounts: TWO, codexOrgs: { acme: 'work' } });
    expect(ask({ registry: ruled, home: work })).toEqual({ file: index(repo) });
    expect(why({ registry: ruled })).toContain('not every Claude account');
  });

  it('when git does not say whose repository it is, a rule may have been missed', () => {
    const remotes = () => ({ urls: [] as string[], answered: false });
    expect(why({ registry: registry({ codexOrgs: { acme: 'work' } }), remotes })).toContain('git did not say');
    // Without rules nobody needs git.
    expect(ask({ remotes })).toEqual({ file: index(repo) });
  });

  it('not outside a repository: such a folder has notes about many', () => {
    expect(why({ folder: plain })).toBe('not in a repository');
  });

  it('not without a readable registry, a known home, or an index', () => {
    expect(why({ registry: null })).toContain('registry');
    expect(why({ home: undefined })).toContain('home');
    expect(why({ anchorDir: path.join(base, 'none') })).toContain('no notes');
    expect(why({ anchorDir: path.join(base, 'a\nb') })).toContain('no notes');
  });

  it('with no Codex account registered only the default home counts', () => {
    const none = registry({ codexAccounts: [] });
    expect(ask({ registry: none })).toEqual({ file: index(repo) });
    expect(why({ registry: none, home: work })).toContain('not registered');
  });
});
