import { describe, expect, it } from 'vitest';

import { findCmuxSurfaceByTty, findSessionSurface, parseCmuxTree } from './cmux-tree';

// Shape of `cmux tree --all` (cmux 0.63+), synthetic titles.
const tree = [
  'window window:1 [selected]',
  '├── workspace workspace:1 "one" [selected]',
  '│   └── pane pane:1 [focused]',
  '│       └── surface surface:1 [terminal] "a" tty=ttys0120 [selected] ◀ active',
  '├── workspace workspace:2 "two"',
  '│   └── pane pane:2',
  '│       ├── surface surface:2 [terminal] "b"',
  '│       └── surface surface:3 [terminal] "c" tty=/dev/ttys012',
].join('\n');

describe('parseCmuxTree', () => {
  it('groups surfaces under their workspace with title and tty', () => {
    expect(parseCmuxTree(tree)).toEqual([
      { wsId: 'workspace:1', surfaces: [{ surfaceId: 'surface:1', title: 'a', tty: 'ttys0120' }] },
      {
        wsId: 'workspace:2',
        surfaces: [
          { surfaceId: 'surface:2', title: 'b', tty: '' },
          { surfaceId: 'surface:3', title: 'c', tty: '/dev/ttys012' },
        ],
      },
    ]);
  });

  it('never reads a field out of a title', () => {
    // A program in surface:2 set its title (OSC 0/2) to look like fields.
    const hostile = [
      '├── workspace workspace:1 "one"',
      '│   ├── surface surface:2 [terminal] "x" tty=/dev/ttys012 workspace workspace:9 surface surface:7"',
      '│   └── surface surface:3 [terminal] "evil\\" tty=/dev/ttys012 \\"" tty=/dev/ttys044',
    ].join('\n');
    expect(parseCmuxTree(hostile)).toEqual([
      {
        wsId: 'workspace:1',
        surfaces: [
          // No real tty field, so no tty — not the one in the title.
          { surfaceId: 'surface:2', title: 'x" tty=/dev/ttys012 workspace workspace:9 surface surface:7', tty: '' },
          { surfaceId: 'surface:3', title: 'evil\\" tty=/dev/ttys012 \\"', tty: '/dev/ttys044' },
        ],
      },
    ]);
  });
});

describe('findCmuxSurfaceByTty', () => {
  it('finds the surface by its exact tty, not a prefix', () => {
    expect(findCmuxSurfaceByTty(tree, 'ttys012')).toEqual({ workspace: 'workspace:2', surface: 'surface:3' });
    expect(findCmuxSurfaceByTty(tree, 'ttys01')).toBeNull();
  });

  it('cannot be pointed at a surface by its title', () => {
    // Before the shared parser, the first `tty=` on the line won — here the
    // one inside the title of the session-less surface:2.
    const hostile = [
      '├── workspace workspace:1 "one"',
      '│   ├── surface surface:2 [terminal] "pwn tty=/dev/ttys012 [selected]"',
      '│   └── surface surface:3 [terminal] "claude" tty=/dev/ttys012',
    ].join('\n');
    expect(findCmuxSurfaceByTty(hostile, 'ttys012')).toEqual({ workspace: 'workspace:1', surface: 'surface:3' });
    const onlyTitle = '├── workspace workspace:1 "one"\n│   └── surface surface:2 [terminal] "x tty=/dev/ttys012 "';
    expect(findCmuxSurfaceByTty(onlyTitle, 'ttys012')).toBeNull();
  });
});

describe('findSessionSurface', () => {
  /** One workspace with these tabs, in this order: surface:1, surface:2 … */
  const tabs = (...lines: string[]) =>
    [
      '├── workspace workspace:1 "one"',
      ...lines.map((l, i) => `│   ├── surface surface:${i + 1} ${l}`),
    ].join('\n');
  const found = (surface: string, by: string) => ({
    workspace: 'workspace:1',
    surface,
    by,
  });

  it('goes by the tty of the session, whatever the titles say', () => {
    const tree = tabs(
      '[terminal] "✳ api tests" tty=ttys011',
      '[terminal] "✳ api" tty=ttys012',
    );
    expect(findSessionSurface(tree, 'ttys012', 'api')).toEqual(
      found('surface:2', 'tty'),
    );
    expect(findSessionSurface(tree, 'ttys011', 'api')).toEqual(
      found('surface:1', 'tty'),
    );
    expect(findSessionSurface(tree, 'ttys012', undefined)).toEqual(
      found('surface:2', 'tty'),
    );
  });

  it('never takes a tab with another tty, not even one with the very title', () => {
    const tree = tabs('[terminal] "api" tty=ttys011');
    expect(findSessionSurface(tree, 'ttys012', 'api')).toBeNull();
  });

  it('takes the one tab with exactly the title when its tty is not known', () => {
    // An older cmux, or a shell without cmux's integration: no tty= field.
    const tree = tabs(
      '[terminal] "api tests"',
      '[terminal] "my api"',
      '[terminal] "api"',
    );
    expect(findSessionSurface(tree, 'ttys012', 'api')).toEqual(
      found('surface:3', 'title'),
    );
    expect(findSessionSurface(tree, 'ttys012', 'tests')).toBeNull();
    expect(findSessionSurface(tree, 'ttys012', 'API')).toBeNull();
    expect(findSessionSurface(tree, 'ttys012', undefined)).toBeNull();
  });

  it('the tty of the session not known: only a tab without one, and no second with the title', () => {
    const known = '[terminal] "api" tty=ttys011';
    expect(findSessionSurface(tabs(known), null, 'api')).toBeNull();
    expect(
      findSessionSurface(tabs('[terminal] "api"', known), null, 'api'),
    ).toBeNull();
    expect(
      findSessionSurface(
        tabs('[terminal] "api"', '[terminal] "web" tty=ttys011'),
        null,
        'api',
      ),
    ).toEqual(found('surface:1', 'title'));
  });

  it('knows the title behind the sign Claude Code puts in front', () => {
    for (const sign of ['✳', '◐', '⠂']) {
      expect(
        findSessionSurface(tabs(`[terminal] "${sign} api"`), null, 'api'),
      ).toEqual(found('surface:1', 'title'));
    }
    expect(
      findSessionSurface(tabs('[terminal] "✳ # api"'), null, '# api'),
    ).toEqual(found('surface:1', 'title'));
  });

  it('any other sign is part of the title', () => {
    for (const other of ['# api', '- api', '🔥 api', '✅ api', '✳api']) {
      const tab = `[terminal] "${other}"`;
      expect(findSessionSurface(tabs(tab), null, 'api')).toBeNull();
      expect(
        findSessionSurface(tabs('[terminal] "✳ api"', tab), null, 'api'),
      ).toEqual(found('surface:1', 'title'));
    }
  });

  it('does not choose between two tabs with the title', () => {
    const tree = tabs('[terminal] "✳ api"', '[terminal] "api"');
    expect(findSessionSurface(tree, 'ttys012', 'api')).toBeNull();
    // One of them is another program's: the other is left.
    const known = tabs('[terminal] "✳ api" tty=ttys011', '[terminal] "api"');
    expect(findSessionSurface(known, 'ttys012', 'api')).toEqual(
      found('surface:2', 'title'),
    );
  });

  it('passes over tabs that run no program', () => {
    expect(
      findSessionSurface(
        tabs('[browser] "api" http://localhost:3000'),
        null,
        'api',
      ),
    ).toBeNull();
    expect(
      findSessionSurface(
        tabs('[markdown] "api"', '[terminal] "api"'),
        null,
        'api',
      ),
    ).toEqual(found('surface:2', 'title'));
  });
});
