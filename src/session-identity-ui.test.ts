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
  const setup = async () => {
    const answers: Record<string, () => void> = {};
    const copyText = vi.fn(async () => true);
    vi.stubGlobal('window', {
      electronAPI: {
        getSessionIdentity: (sessionId: string) =>
          new Promise((done) => {
            answers[sessionId] = () =>
              done(
                identity({ sessionId, reference: `the one of ${sessionId}` }),
              );
          }),
        copyText,
      },
    });
    const h = await renderHook(
      () => useSessionIdentityUi({ notify: vi.fn(), restoreFocus: vi.fn() }),
      undefined,
    );
    /** Whose menu is on screen, and where. */
    const menu = () => {
      const shown = (h.current.layer as any).props.children[0];
      return shown && [shown.props.x, shown.props.items[1].preview];
    };
    return { h, answers, copyText, menu };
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
    const { h, answers, copyText } = await setup();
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
  });
});
