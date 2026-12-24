import { describe, expect, it } from 'vitest';

import { changedNames, registeredNames } from './live-names';

const reg = (sessionId: string, name: string, startedAt = 1, nameDerived?: true) => ({ sessionId, name, startedAt, nameDerived });

describe('registeredNames', () => {
  it('takes the newest process of a session, in either order, and no made-up name', () => {
    const old = reg('a', 'before', 1);
    const now = reg('a', 'after', 2);
    expect(registeredNames([old, now])).toEqual({ a: 'after' });
    expect(registeredNames([now, old])).toEqual({ a: 'after' });
    expect(registeredNames([reg('b', 'folder-3f', 1, true)])).toEqual({ b: '' });
  });
});

describe('changedNames', () => {
  it('reports a rename and a first name, and nothing that merely exists', () => {
    expect(changedNames({ a: 'one', b: '', c: 'same' }, { a: 'two', b: 'named', c: 'same', d: 'new session' })).toEqual({ a: 'two', b: 'named' });
    expect(changedNames(null, { a: 'one' })).toBeNull();
    expect(changedNames({ a: 'one' }, { a: 'one' })).toBeNull();
  });

  it('never takes a title away', () => {
    expect(changedNames({ a: 'one', b: 'two' }, { a: '' })).toBeNull();
  });
});
