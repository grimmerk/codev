/**
 * Folders with special characters in their names open in the IDE, and a new
 * session starts in them, in every terminal. Nothing real is opened: `open`
 * is a script of ours, and what would go to a terminal is taken apart again
 * and run in bash, where `claude` says in which folder it is.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { launchNewClaudeSession } from './claude-session-utility';
import { IDEMode } from './ide-enum';
import {
  openVSCodeBasedIDE,
  updateCurrentIDEMode,
} from './vscode-based-ide-utility';

// The module object that `execLine` reaches with `require`.
const childProcess = createRequire(__filename)('child_process');

const NAMES = [
  'web',
  'my notes',
  'R&D',
  'notes (old)',
  "Bob's files",
  'the "new" site',
  'price $5',
  'a\\b',
  '50% #1?',
  '筆記 🚀',
];

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-names-')));
  fs.mkdirSync(path.join(dir, 'bin'));
  for (const name of NAMES) fs.mkdirSync(path.join(dir, name));
  vi.stubEnv('PATH', `${dir}/bin:${process.env.PATH}`);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  updateCurrentIDEMode(IDEMode.VSCode);
  fs.rmSync(dir, { recursive: true, force: true });
});
const program = (name: string, body: string) =>
  fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/bash\n${body}\n`, {
    mode: 0o755,
  });

describe('a folder with special characters in its name', () => {
  it('opens in the IDE, in a window of its own or in the present one', async () => {
    program(
      'open',
      `printf '%s\\n' "$#" "$@" > "$OUT.new" && mv "$OUT.new" "$OUT"`,
    );
    const opened = async (name: string, reuse: boolean) => {
      const out = path.join(dir, `said-${NAMES.indexOf(name)}-${reuse}`);
      vi.stubEnv('OUT', out);
      openVSCodeBasedIDE(path.join(dir, name), reuse);
      await vi.waitFor(() => expect(fs.existsSync(out), name).toBe(true), {
        timeout: 20_000,
      });
      return fs.readFileSync(out, 'utf-8').split('\n').slice(0, -1);
    };
    updateCurrentIDEMode(IDEMode.Cursor);
    for (const name of NAMES) {
      const folder = path.join(dir, name);
      expect(await opened(name, false)).toEqual([
        '3',
        '-b',
        'com.todesktop.230313mzl4w4u92',
        folder,
      ]);
      const [count, link] = await opened(name, true);
      expect([count, decodeURIComponent(link)]).toEqual([
        '1',
        `cursor://file/${folder}`,
      ]);
      expect([new URL(link).search, new URL(link).hash]).toEqual(['', '']);
    }
  }, 60_000);

  /** What a new session in `folder` types into this terminal, and the folder it is given beside that. */
  const launched = async (terminal: string, mode: string, folder: string) => {
    let script = '';
    vi.spyOn(childProcess, 'exec').mockImplementation(((
      line: string,
      options: unknown,
      done?: (e: unknown, out: string, err: string) => void,
    ) => {
      const file = /^osascript (\S+\.scpt)$/.exec(line)?.[1];
      if (file) script = fs.readFileSync(file, 'utf-8');
      else if (line.includes(' new-workspace ')) script = line;
      (typeof options === 'function' ? (options as typeof done) : done)?.(
        null,
        '',
        '',
      );
    }) as never);
    launchNewClaudeSession(folder, terminal, mode);
    await vi.waitFor(() => expect(script).not.toBe(''));
    return script;
  };
  /** The text of an AppleScript literal that stands behind `before`. */
  const literal = (script: string, before: string): string => {
    const text = new RegExp(`${before}"((?:[^"\\\\]|\\\\.)*)"`).exec(
      script,
    )?.[1];
    if (text === undefined)
      throw new Error(`no text behind ${before}: ${script}`);
    return text.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c));
  };
  /** Where `claude` finds itself. */
  const run = (line: string, cwd = '/') =>
    execFileSync('/bin/bash', ['-c', line], { cwd, encoding: 'utf-8' }).trim();

  it.each([
    ['iterm2', 'tab'],
    ['iterm2', 'window'],
    ['terminal', 'tab'],
    ['ghostty', 'tab'],
    ['ghostty', 'window'],
    ['cmux', 'tab'],
  ])(
    'a new session starts in it: %s, new %s',
    async (terminal, mode) => {
      program('claude', 'pwd');
      for (const name of NAMES) {
        const folder = path.join(dir, name);
        const script = await launched(terminal, mode, folder);
        if (terminal === 'ghostty') {
          expect(
            run(
              literal(script, 'initial input:'),
              literal(script, 'initial working directory:'),
            ),
          ).toBe(folder);
        } else if (terminal === 'cmux') {
          program('cmux', 'cd "$3" && eval "$5"');
          expect(run(script.replace(/^\S+/, 'cmux'))).toBe(folder);
        } else {
          expect(
            run(
              literal(
                script,
                terminal === 'terminal' ? 'do script ' : 'write text ',
              ),
            ),
          ).toBe(folder);
        }
      }
    },
    60_000,
  );

  it('one with a line break in it is not typed into a terminal', () => {
    const exec = vi.spyOn(childProcess, 'exec');
    launchNewClaudeSession(path.join(dir, 'two\nlines'), 'iterm2');
    expect(exec).not.toHaveBeenCalled();
  });
});
