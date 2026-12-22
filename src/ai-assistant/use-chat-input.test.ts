import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { AIAssistantUIMode } from '../utility';
import type { Message } from './types';
import { useChatInput } from './use-chat-input';

// utility.ts needs build.json, which only a build writes.
vi.mock('../utility', () => ({
  AIAssistantUIMode: {
    INSIGHT_SPLIT: 'insight_split',
    INSIGHT_CHAT: 'insight_chat',
    SELECTION_CHAT: 'selection_chat',
    SMART_CHAT: 'smart_chat',
  },
}));

type Ctx = Parameters<typeof useChatInput>[0];

const HISTORY: Message[] = [
  { role: 'user', content: 'code' },
  { role: 'assistant', content: 'insight' },
];

const setup = async (over: Partial<Ctx> = {}) => {
  const sendChatMessage = vi.fn();
  vi.stubGlobal('window', { electronAPI: { sendChatMessage } });
  const input = { focus: vi.fn(), style: { height: '120px' } };
  const ctx = {
    isLoading: false,
    setIsLoading: vi.fn(),
    notice: null,
    setNotice: vi.fn(),
    messages: HISTORY,
    setMessages: vi.fn(),
    currentConversationId: null,
    uiModeRef: { current: AIAssistantUIMode.SMART_CHAT },
    codeRef: { current: 'const a = 1' },
    inputRef: { current: input },
    ...over,
  } as unknown as Ctx;
  const h = await renderHook(useChatInput, ctx);
  const type = (value: string) =>
    h.run(() => h.current.handleInputChange({ target: { value } } as never));
  return { h, ctx, input, sendChatMessage, type };
};

beforeEach(() => {
  vi.stubGlobal(
    'HTMLTextAreaElement',
    class {
      static [Symbol.hasInstance] = (v: { style?: unknown }) => !!v?.style;
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useChatInput', () => {
  it('sends nothing for a blank input', async () => {
    const { h, ctx, sendChatMessage, type } = await setup();
    await type('   ');
    expect(h.current.sendDisabled).toBe(true);
    await h.run(() => h.current.handleSendMessage());
    expect(sendChatMessage).not.toHaveBeenCalled();
    expect(ctx.setMessages).not.toHaveBeenCalled();
  });

  it('sends the text with the history, then empties and focuses the input', async () => {
    const { h, ctx, input, sendChatMessage, type } = await setup();
    await type('why?');
    expect(h.current.sendDisabled).toBe(false);
    await h.run(() => h.current.handleSendMessage());
    expect(sendChatMessage).toHaveBeenCalledWith('why?', HISTORY, {
      uiMode: AIAssistantUIMode.SMART_CHAT,
      conversationId: null,
      sourceCode: undefined,
    });
    const add = vi.mocked(ctx.setMessages).mock.calls[0][0] as (
      m: Message[],
    ) => Message[];
    expect(add(HISTORY)).toEqual([
      ...HISTORY,
      expect.objectContaining({ role: 'user', content: 'why?' }),
    ]);
    expect(ctx.setIsLoading).toHaveBeenCalledWith(true);
    expect(h.current.inputValue).toBe('');
    expect(input.focus).toHaveBeenCalled();
    expect(input.style.height).toBe('auto');
  });

  it('a saved conversation is named to the main process, also in the history', async () => {
    const { h, sendChatMessage, type } = await setup({
      currentConversationId: 'c1',
    });
    await type('more');
    await h.run(() => h.current.handleSendMessage());
    const [, history, context] = sendChatMessage.mock.calls[0];
    expect(history).toHaveLength(HISTORY.length + 1);
    expect(history[0]).toMatchObject({ role: 'system', conversationId: 'c1' });
    expect(context.conversationId).toBe('c1');
  });

  it('takes the mode and the code of the moment of sending, from the refs', async () => {
    const { h, ctx, sendChatMessage, type } = await setup();
    await type('explain');
    // Changed after the last render: the refs carry it, a copy would not.
    ctx.uiModeRef.current = AIAssistantUIMode.INSIGHT_CHAT;
    ctx.codeRef.current = 'const b = 2';
    await h.run(() => h.current.handleSendMessage());
    expect(sendChatMessage.mock.calls[0][2]).toMatchObject({
      uiMode: AIAssistantUIMode.INSIGHT_CHAT,
      sourceCode: 'const b = 2',
    });
  });

  it('clears an error on sending, and leaves the Accessibility hint', async () => {
    const error = await setup({ notice: { kind: 'error', text: 'x' } });
    await error.type('again');
    await error.h.run(() => error.h.current.handleSendMessage());
    expect(error.ctx.setNotice).toHaveBeenCalledWith(null);
    const hint = await setup({
      notice: { kind: 'accessibility-hint', text: 'x' },
    });
    await hint.type('again');
    await hint.h.run(() => hint.h.current.handleSendMessage());
    expect(hint.ctx.setNotice).not.toHaveBeenCalled();
  });

  it('Enter sends, Shift+Enter does not', async () => {
    const { h, sendChatMessage, type } = await setup();
    await type('hi');
    const press = (shiftKey: boolean) => {
      const e = { key: 'Enter', shiftKey, preventDefault: vi.fn() };
      return h
        .run(() => h.current.handleKeyPress(e as never))
        .then(() => e.preventDefault);
    };
    expect(await press(true)).not.toHaveBeenCalled();
    expect(sendChatMessage).not.toHaveBeenCalled();
    expect(await press(false)).toHaveBeenCalled();
    expect(sendChatMessage).toHaveBeenCalledTimes(1);
  });

  it('the textarea grows with its text, up to 150px', async () => {
    const { h } = await setup();
    const target = { value: 'a', style: { height: '' }, scrollHeight: 400 };
    await h.run(() => h.current.handleInputChange({ target } as never));
    expect(target.style.height).toBe('150px');
  });
});
