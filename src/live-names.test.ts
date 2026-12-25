import { describe, expect, it } from 'vitest';

import { changedNames, registeredNames, SessionNames } from './live-names';

const reg = (sessionId: string, name: string, startedAt = 1, nameDerived?: true) => ({ sessionId, name, startedAt, nameDerived });
const names = (of: Record<string, string>, startedAt = 1): SessionNames =>
  Object.fromEntries(Object.entries(of).map(([id, name]) => [id, { name, startedAt }]));

describe('registeredNames', () => {
  it('takes the newest process of a session, in either order, and no made-up name', () => {
    const old = reg('a', 'before', 1);
    const now = reg('a', 'after', 2);
    expect(registeredNames([old, now])).toEqual(names({ a: 'after' }, 2));
    expect(registeredNames([now, old])).toEqual(names({ a: 'after' }, 2));
    expect(registeredNames([reg('b', 'folder-3f', 1, true)])).toEqual(names({ b: '' }));
  });
});

describe('the status beside the name', () => {
  it('is that of the newest process, and absent where there is none to rely on', () => {
    const at = (startedAt: number, status: string, statusUpdatedAt?: number) => ({ ...reg('a', 'x', startedAt), status, statusUpdatedAt });
    expect(registeredNames([at(1, 'busy', 5), at(2, 'idle', 9)]).a).toEqual({ name: 'x', startedAt: 2, status: 'idle', statusAt: 9 });
    expect(registeredNames([at(2, '', 9)]).a).toEqual({ name: 'x', startedAt: 2 });
    expect(registeredNames([at(2, 'idle')]).a).toEqual({ name: 'x', startedAt: 2 });
  });

  it('a status that changes is no new name', () => {
    const before = { a: { name: 'x', startedAt: 1, status: 'busy', statusAt: 1 } };
    expect(changedNames(before, { a: { name: 'x', startedAt: 1, status: 'idle', statusAt: 2 } })).toBeNull();
  });
});

describe('changedNames', () => {
  it('reports a rename and a first name, and nothing that merely exists', () => {
    expect(changedNames(names({ a: 'one', b: '', c: 'same' }), names({ a: 'two', b: 'named', c: 'same', d: 'new session' }))).toEqual({ a: 'two', b: 'named' });
    expect(changedNames(null, names({ a: 'one' }))).toBeNull();
    expect(changedNames(names({ a: 'one' }), names({ a: 'one' }))).toBeNull();
  });

  it('never takes a title away, and an older process that speaks again changes nothing', () => {
    expect(changedNames(names({ a: 'one', b: 'two' }), names({ a: '' }))).toBeNull();
    const old = reg('a', 'before', 1);
    expect(changedNames(registeredNames([old, reg('a', 'after', 2)]), registeredNames([old]))).toBeNull();
  });
});
