import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { LiveSession } from './live-sessions';
import { hasOwnTranscript, processSays } from './reply-facts';

const SID = '0f4c1c55-2a8e-4d55-9a3c-1b2c3d4e5f60';
let root: string;
let accounts: { label: string; dir: string; isAnchor: boolean }[];
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-facts-'));
  accounts = ['main', 'side'].map((label) => ({ label, dir: path.join(root, label), isAnchor: label === 'main' }));
  for (const a of accounts) fs.mkdirSync(path.join(a.dir, 'sessions'), { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

describe('processSays', () => {
  const proc = (over: Partial<LiveSession> = {}) => ({ pid: 4242, sessionId: SID, registered: true, accountLabel: 'main', tty: 'ttys001', ...over }) as LiveSession;
  const register = (label: string, over = {}) => put(path.join(root, label, 'sessions', '4242.json'), JSON.stringify({ pid: 4242, sessionId: SID, status: 'waiting', statusUpdatedAt: 42, entrypoint: 'cli', ...over }));

  it('reads the session, its state and since when', async () => {
    register('main');
    expect(await processSays(accounts as any, proc())).toEqual({ sessionId: SID, status: 'waiting', statusUpdatedAt: 42 });
    // As Claude Code 2.1.358 leaves it after `←`.
    register('main', { status: 'idle', parkedJobId: '6ca62e92' });
    expect(await processSays(accounts as any, proc())).toEqual({ sessionId: SID, status: 'idle', statusUpdatedAt: 42, parkedJobId: '6ca62e92' });
  });

  it('does not take the file of another process for it', async () => {
    register('main');
    // Not matched to the process by its start: the pid can be a new one's.
    expect(await processSays(accounts as any, proc({ registered: false }))).toBeNull();
    expect(await processSays(accounts as any, proc({ accountLabel: undefined }))).toBeNull();
    // A left-over file of the other account with the same pid.
    register('side', { sessionId: '11111111-2222-4333-8444-555555555555' });
    expect(await processSays(accounts as any, proc())).toMatchObject({ sessionId: SID });
  });

  it('says nothing for an editor, or without a file; and looks twice', async () => {
    register('main', { entrypoint: 'claude-vscode' });
    expect(await processSays(accounts as any, proc())).toBeNull();
    put(path.join(root, 'main', 'sessions', '4242.json'), '{"pid": 4242, "sess');
    const looking = processSays(accounts as any, proc());
    register('main');
    expect(await looking).toMatchObject({ status: 'waiting' });
    fs.unlinkSync(path.join(root, 'main', 'sessions', '4242.json'));
    expect(await processSays(accounts as any, proc())).toBeNull();
  });
});

describe('hasOwnTranscript', () => {
  const file = (label: string) => path.join(root, label, 'projects', '-tmp-acme', `${SID}.jsonl`);
  const ask = () => hasOwnTranscript(accounts as any, { sessionId: SID, project: '/tmp/acme', accountLabel: 'main', other: 'side' });

  it('is about two files, not two folders', () => {
    put(file('side'), '{}\n');
    expect(ask()).toBe(false);
    put(file('main'), '{}\n');
    expect(ask()).toBe(true);
    // One projects folder for both, through a link.
    fs.rmSync(path.join(root, 'main', 'projects'), { recursive: true });
    fs.symlinkSync(path.join(root, 'side', 'projects'), path.join(root, 'main', 'projects'));
    expect(ask()).toBe(false);
  });

  it('finds one that lies under another folder of the account', () => {
    put(path.join(root, 'main', 'projects', '-tmp-elsewhere', `${SID}.jsonl`), '{}\n');
    expect(ask()).toBe(true);
    expect(hasOwnTranscript(accounts as any, { sessionId: SID, accountLabel: 'gone', other: 'side' })).toBe(false);
  });
});
