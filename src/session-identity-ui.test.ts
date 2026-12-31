import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionIdentity } from './cli/session-identity-fields';
import {
  detailRows,
  IdentityTarget,
  useSessionIdentityUi,
} from './session-identity-ui';
import { renderHook } from './test-utils/render-hook';

const identity = (over: Partial<SessionIdentity> = {}): SessionIdentity => ({
  title: 'cart badge',
  titleKind: 'custom',
  sessionId: '6b2d4f1a-4444-4444-8444-ddddddddddd4',
  account: 'main',
  projectPath: '/w/shop',
  transcriptPath: null,
  transcriptOutsideProjectSlug: false,
  resumeCommand: 'cd /w/shop && claude --resume 6b2d4f1a',
  reference: 'cart badge (6b2d4f1a)',
  ...over,
});
const notes = (i: SessionIdentity) =>
  detailRows(i).flatMap((r) => (r.note ? [`${r.key}: ${r.note}`] : []));

describe('detailRows', () => {
  it('says beside the resume command, and only there, that its Codex account is a guess', () => {
    expect(notes(identity())).toEqual([]);
    expect(notes(identity({ codexUnsure: true }))).toEqual([
      expect.stringMatching(/^resumeCommand: git did not say whose repository/),
    ]);
  });
});

describe('answers that come in another order than they were asked for', () => {
  afterEach(() => vi.unstubAllGlobals());
  const target = (sessionId: string): IdentityTarget => ({
    sessionId,
    project: '/w/shop',
    rowKey: sessionId,
  });
  const setup = async (
    more: Partial<Parameters<typeof useSessionIdentityUi>[0]> = {},
  ) => {
    const answers: Record<string, () => void> = {};
    const asked: Record<string, unknown> = {};
    const copyText = vi.fn(async () => true);
    const events = new EventTarget();
    vi.stubGlobal('window', {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      electronAPI: {
        getSessionIdentity: (sessionId: string, ...rest: unknown[]) =>
          new Promise((done) => {
            // The fifth: without the resume command.
            asked[sessionId] = rest[3];
            answers[sessionId] = () =>
              done(
                identity({ sessionId, reference: `the one of ${sessionId}` }),
              );
          }),
        copyText,
      },
    });
    const h = await renderHook(() => {
      const ui = useSessionIdentityUi({
        notify: vi.fn(),
        restoreFocus: vi.fn(),
        ...more,
      });
      // The rows of the list: each has its details under it, when they are open there.
      const under = ['a', 'pin:a'].filter((rowKey) =>
        ui.inlineFor({ ...target('a'), rowKey }),
      );
      return { ...ui, under };
    }, undefined);
    /** Whose menu is on screen, and where. */
    const menu = () => {
      const shown = (h.current.layer as any).props.children[0];
      return shown && [shown.props.x, shown.props.items[1].preview];
    };
    /** Something the person does, anywhere in the window. */
    const does = (type: string, target: unknown = window, more = {}) => {
      const e = Object.assign(new Event(type), more);
      Object.defineProperty(e, 'target', { value: target });
      events.dispatchEvent(e);
    };
    return { h, answers, asked, copyText, menu, does };
  };

  it('the menu is that of the last right-click', async () => {
    const { h, answers, menu } = await setup();
    const click = (x: number) => ({
      preventDefault: vi.fn(),
      clientX: x,
      clientY: 1,
    });
    await h.run(() => {
      h.current.openMenu(click(10), target('a'));
      h.current.openMenu(click(20), target('b'));
    });
    await h.run(() => answers.b());
    expect(menu()).toEqual([20, 'b']);
    await h.run(() => answers.a()); // its git was slow
    expect(menu()).toEqual([20, 'b']);
  });

  it('the clipboard has the last one copied, also when a menu was opened meanwhile', async () => {
    const { h, answers, asked, copyText } = await setup();
    await h.run(() => {
      h.current.runAction('copyReference', target('a'));
      h.current.runAction('copyReference', target('b'));
      h.current.openMenu(
        { preventDefault: vi.fn(), clientX: 1, clientY: 1 },
        target('c'),
      );
    });
    for (const id of ['c', 'b', 'a']) await h.run(() => answers[id]());
    expect(copyText.mock.calls).toEqual([['the one of b']]);
    expect(asked).toEqual({ a: true, b: true, c: false });
  });

  it('a slow copy does not take the clipboard back from a later one', async () => {
    const { h, answers, copyText, menu } = await setup();
    await h.run(() => h.current.runAction('copyReference', target('slow')));
    await h.run(() => {
      h.current.openMenu(
        { preventDefault: vi.fn(), clientX: 1, clientY: 1 },
        target('b'),
      );
    });
    await h.run(() => answers.b());
    expect(menu()).toEqual([1, 'b']);
    await h.run(() =>
      (h.current.layer as any).props.children[0].props.items[1].run(),
    );
    await h.run(() => answers.slow());
    expect(copyText.mock.calls).toEqual([['b']]);
  });

  it('no menu comes late: not after a key, a press, or when the window was left', async () => {
    const { h, answers, menu, does } = await setup();
    const click = { preventDefault: vi.fn(), clientX: 1, clientY: 1 };
    for (const [type, on, more, shown] of [
      ['keydown', {}, { key: 'o' }, false],
      ['pointerdown', {}, {}, false],
      ['blur', window, {}, false],
      ['blur', {}, {}, true], // the focus went from one field to another
      ['keydown', {}, { key: 'Meta' }, true],
      ['keydown', {}, { key: 'ArrowRight', repeat: true }, true], // still held
    ] as const) {
      await h.run(() => {
        h.current.openMenu(click, target('a'));
      });
      does(type, on, more);
      await h.run(() => answers.a());
      expect(!!menu(), `${type} ${JSON.stringify(more)}`).toBe(shown);
      // Close it for the next one.
      const item = shown && (h.current.layer as any).props.children[0];
      if (item) await h.run(() => item.props.onClose());
    }
  });

  it('"Show details under the row" of a menu goes to the row that session has now', async () => {
    const shown = { ...target('a'), rowKey: 'pin:a' };
    const { h, answers } = await setup({ onShownRow: () => shown });
    await h.run(() => {
      h.current.openMenu(
        { preventDefault: vi.fn(), clientX: 1, clientY: 1 },
        target('a'),
      );
    });
    await h.run(() => answers.a());
    const item = (h.current.layer as any).props.children[0].props.items.find(
      (i: any) => i.label === 'Show details under the row',
    );
    await h.run(() => item.run());
    expect(h.current.under).toEqual(['pin:a']);
  });
});
