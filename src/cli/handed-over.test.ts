import { describe, expect, it } from 'vitest';

import { FileKind, howToOpen, isResult, namedIn } from './handed-over';

const targets = (text: string) => namedIn(text).map((n) => n.target);

describe('what a reply names', () => {
  it('finds a path in code, in a link, in a sentence, in quotes and in a command', () => {
    expect(targets('The report: `~/notes/week 1/report.md`.')).toEqual(['~/notes/week 1/report.md']);
    expect(targets('See [the report](/Users/me/notes/report.md#L12).')).toEqual(['/Users/me/notes/report.md']);
    expect(targets('It is in ~/notes/report.md, ready.')).toEqual(['~/notes/report.md']);
    expect(targets('放在 ~/notes/報告-第一版.md。打開看看')).toEqual(['~/notes/報告-第一版.md']);
    expect(targets('Run `open ~/game/play.html` now')).toEqual(['~/game/play.html']);
    expect(targets('```\nopen ~/art/a.png "/tmp/my art/b.png" ~/art/c\\ d.png\n```')).toEqual(['~/art/a.png', '/tmp/my art/b.png', '~/art/c d.png']);
    expect(targets('[film](file:///tmp/a%20b.mp4)')).toEqual(['/tmp/a b.mp4']);
    expect(targets('[one](</tmp/x/a b.md>) and [two]( /tmp/x/c.md "The second" )')).toEqual(['/tmp/x/a b.md', '/tmp/x/c.md']);
  });

  it('leaves the line number and the end of the sentence out', () => {
    expect(targets('`/tmp/x/a.ts:12-20` and `/tmp/x/b.ts:7`')).toEqual(['/tmp/x/a.ts', '/tmp/x/b.ts']);
    expect(targets('Is it /tmp/x/a.md? No: /tmp/x/b.md.')).toEqual(['/tmp/x/a.md', '/tmp/x/b.md']);
  });

  it('takes no short path, no pattern and no placeholder', () => {
    expect(targets('I changed `src/main.ts`, `README.md` and and/or; see `/tmp/x/*.png`, `/tmp/<name>/a.md` and `/tmp/…/b.md`')).toEqual([]);
    expect(targets('See /tmp/x/*.png and /tmp/x/…/b.md, or /tmp/<name>/a.md')).toEqual([]);
  });

  it('takes a page made for the person, and no link that is only a source', () => {
    const text = 'Your page: https://claude.ai/artifact/Ab12Cd34 . Try http://localhost:5300/game/?day=2&at=read。It follows [this talk](https://example.com/talk) and [a message](https://acme.slack.com/archives/C1/p2).';
    expect(targets(text)).toEqual(['https://claude.ai/artifact/Ab12Cd34', 'http://localhost:5300/game/?day=2&at=read']);
    expect(targets('http://localhost:8085/…')).toEqual(['http://localhost:8085/']);
  });

  it('marks a pull request, whatever page of it the link opens', () => {
    expect(namedIn('[#12](https://github.com/acme/api/pull/12#issuecomment-1)')).toEqual([{ target: 'https://github.com/acme/api/pull/12', kind: 'pull', about: '#12' }]);
  });

  it('keeps the words beside it', () => {
    const about = (text: string) => namedIn(text).map((n) => n.about);
    expect(about('All is well. **Read it on a phone:** `/tmp/x/a.pdf`. Bye')).toEqual(['Read it on a phone']);
    expect(about('| The comparison | `/tmp/x/a.png` | today |')).toEqual(['The comparison']);
    expect(about('- `/tmp/x/a.pdf` is the one for the printer')).toEqual(['is the one for the printer']);
    expect(about('**Three pictures:**\n```\nopen /tmp/x/a.png /tmp/x/b.png\n```')).toEqual(['Three pictures', 'Three pictures']);
    expect(about('To look: `python3 -I /tmp/x/show.py all`')).toEqual(['To look']);
    expect(about('[open your page](https://claude.ai/artifact/Ab12Cd34)')).toEqual(['open your page']);
    expect(Array.from(about(`${'long '.repeat(40)}: /tmp/x/a.md`)[0])).toHaveLength(60);
  });

  it('names a thing once, in the order of the reply', () => {
    expect(namedIn('/tmp/x/b.md\nthe plan: /tmp/x/a.md\nthe notes: /tmp/x/b.md')).toEqual([
      { target: '/tmp/x/b.md', kind: 'path', about: 'the notes' },
      { target: '/tmp/x/a.md', kind: 'path', about: 'the plan' },
    ]);
  });

  it('is quick on a long text without an end to its marks', () => {
    const started = performance.now();
    for (const sign of ['[', '`~/', '"/', '(/a', ' /a', '[a](']) namedIn(sign.repeat(8_000));
    namedIn('see /a/b '.repeat(2_000));
    namedIn(`${'[a](/b '.repeat(140)}${'\t'.repeat(1_000)}\n`.repeat(40));
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

const FILE: FileKind = { isDirectory: false, isFile: true, isExecutable: false, isBundle: false, isAlias: false, repositorySince: null };
const FOLDER: FileKind = { ...FILE, isDirectory: true, isFile: false };

describe('opening it', () => {
  it('opens a document and a plain folder', () => {
    for (const f of ['/tmp/x/a.md', '/tmp/x/A.PNG', '/tmp/x/game.html', '/tmp/x/film.final.mp4']) expect(howToOpen([f], FILE)).toBe('open');
    for (const f of ['/tmp/x/out', '/tmp/x/build-1.2', '/tmp/x/.hidden']) expect(howToOpen([f], FOLDER)).toBe('open');
  });

  it('shows a program, a script and the unknown in the Finder', () => {
    for (const f of ['a.command', 'a.sh', 'a.py', 'a.js', 'a.app', 'a.pkg', 'a.dmg', 'a.webloc', 'a', 'a.xyz']) expect(howToOpen([`/tmp/x/${f}`], FILE)).toBe('show');
    expect(howToOpen(['/tmp/x/a.md'], { ...FILE, isExecutable: true })).toBe('show');
    expect(howToOpen(['/tmp/x/a.md'], { ...FILE, isFile: false })).toBe('show');
    expect(howToOpen(['/tmp/x/a.md'], { ...FILE, isAlias: true })).toBe('show');
  });

  it('shows a folder that is a program', () => {
    expect(howToOpen(['/tmp/x/Game.app'], FOLDER)).toBe('show');
    expect(howToOpen(['/tmp/x/Game.app/'], FOLDER)).toBe('show');
    expect(howToOpen(['/tmp/x/Game'], { ...FOLDER, isBundle: true })).toBe('show');
  });

  it('goes by the real file behind a link', () => {
    expect(howToOpen(['/tmp/x/a.md', '/tmp/x/evil.command'], FILE)).toBe('show');
  });
});

describe('a result', () => {
  const home = '/Users/me';
  const is = (file: string, kind: FileKind) => isResult(file, kind, home, 1000);

  it('is a file, also one in a folder that is only a place', () => {
    expect(is('/Users/me/report.md', FILE)).toBe(true);
    expect(is('/Users/me/git/tool/run.sh', { ...FILE, isExecutable: true })).toBe(true);
  });

  it('is no installed program', () => {
    expect(is('/opt/homebrew/bin/tool', { ...FILE, isExecutable: true })).toBe(false);
    expect(is('/opt/homebrew/LICENSE', FILE)).toBe(true);
  });

  it('is no folder that is only where things lie', () => {
    for (const f of ['/', '/Users', '/Users/me', '/Users/me/git', '/Users/me/git/', '/Users/me/.tool/logs', '/usr/local']) expect(is(f, FOLDER)).toBe(false);
    for (const f of ['/Users/me/git/maps', '/Users/me/.tool/logs/week-1', '/Users/me/Game.app', '/tmp/a/b']) expect(is(f, FOLDER)).toBe(true);
  });

  it('is a whole repository only when it is new', () => {
    expect(is('/Users/me/git/api', { ...FOLDER, repositorySince: 999 })).toBe(false);
    expect(is('/Users/me/git/api', { ...FOLDER, repositorySince: 1000 })).toBe(true);
  });
});
