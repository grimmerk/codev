import { describe, expect, it } from 'vitest';

import { findCmuxSurfaceByTty, parseCmuxTree } from './cmux-tree';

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
