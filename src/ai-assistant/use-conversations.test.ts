import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { AIAssistantUIMode } from '../utility';
import { firstAssistantMsg } from './constants';
import type { Message } from './types';
import { useConversations } from './use-conversations';

// utility.ts needs build.json, which only a build writes.
vi.mock('../utility', () => ({
  AIAssistantUIMode: {
    INSIGHT_SPLIT: 'insight_split',
    INSIGHT_CHAT: 'insight_chat',
    SELECTION_CHAT: 'selection_chat',
    SMART_CHAT: 'smart_chat',
  },
}));

const CHAT = {
  id: 'chat',
  title: 'A chat',
  messages: [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: 'a' },
  ],
};
const CODE = {
  id: 'code',
  title: 'Some code',
  isFromCode: true,
  sourceCode: 'let a',
  initialMode: 'insight_chat',
  messages: [
    { role: 'user', content: 'let a' },
    { role: 'assistant', content: 'It declares a.' },
  ],
};
const ALL: Record<string, unknown> = { chat: CHAT, code: CODE };
const GREETING = [{ role: 'assistant', content: firstAssistantMsg }];

const api = {
  getLatestConversation: vi.fn(),
  getConversation: vi.fn(),
  getConversations: vi.fn(),
};

/** State and refs as AIAssistantApp holds them, around the hook. */
const useHarness = () => {
  const [code, setCode] = useState('');
  const [insight, setInsight] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [uiMode, setUIMode] = useState(AIAssistantUIMode.INSIGHT_CHAT);
  const [isLoading, setIsLoading] = useState(true);
  const [isComplete, setIsComplete] = useState(false);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const conv = useConversations({
    uiMode,
    setUIMode,
    code,
    setCode,
    setInsight,
    setIsComplete,
    setIsLoading,
    setMessages,
    messagesRef,
    inputRef: useRef(null),
  });
  return {
    conv,
    state: { code, insight, messages, uiMode, isLoading, isComplete },
    setUIMode,
    setMessages,
  };
};

const setup = async () => {
  const h = await renderHook(useHarness, undefined);
  api.getLatestConversation.mockClear();
  return {
    h,
    /** What the mount-once listeners hold for the life of the window. */
    first: h.renders[0].conv,
    conv: () => h.current.conv,
    state: () => h.current.state,
    wait: (ms: number) => h.run(() => vi.advanceTimersByTimeAsync(ms)),
  };
};

const down = new Set<(e: unknown) => void>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  down.clear();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  api.getLatestConversation.mockResolvedValue(null);
  api.getConversation.mockImplementation(async (id: string) => ALL[id]);
  api.getConversations.mockResolvedValue([CODE, CHAT]);
  vi.stubGlobal('window', {
    electronAPI: api,
    ipcRenderer: { send: vi.fn() },
  });
  vi.stubGlobal('document', {
    addEventListener: (type: string, f: (e: unknown) => void) =>
      type === 'mousedown' && down.add(f),
    removeEventListener: (type: string, f: (e: unknown) => void) =>
      type === 'mousedown' && down.delete(f),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useConversations', () => {
  it('with nothing saved, the window greets in smart chat', async () => {
    const { conv, state } = await setup();
    expect(state()).toMatchObject({
      uiMode: AIAssistantUIMode.SMART_CHAT,
      messages: GREETING,
    });
    expect(conv().currentConversationId).toBeNull();
  });

  it('a window without code opens on the latest code conversation', async () => {
    api.getLatestConversation.mockResolvedValue(CODE);
    const { conv, state } = await setup();
    expect(state()).toMatchObject({
      code: 'let a',
      insight: 'It declares a.',
      isComplete: true,
      uiMode: AIAssistantUIMode.INSIGHT_CHAT,
    });
    expect(conv().currentConversationId).toBe('code');
  });

  it('smart chat after another view opens the latest chat, and lists it', async () => {
    const { h, conv, state } = await setup();
    await h.run(() => conv().switchToConversation('code'));
    api.getLatestConversation.mockResolvedValue(CHAT);
    await h.run(() => h.current.setUIMode(AIAssistantUIMode.SMART_CHAT));
    expect(api.getLatestConversation.mock.calls).toEqual([[false]]);
    expect(state().messages).toEqual(CHAT.messages);
    expect(conv().currentConversationId).toBe('chat');
    expect(conv().conversations).toContain(CHAT);
    expect(conv().isLoadingConversations).toBe(false);
  });

  it('a new conversation is not replaced by the latest one', async () => {
    const { h, conv, state, wait } = await setup();
    await h.run(() => conv().switchToConversation('code'));
    api.getLatestConversation.mockResolvedValue(CHAT);
    await h.run(() => conv().startNewConversation());
    expect(state()).toMatchObject({
      uiMode: AIAssistantUIMode.SMART_CHAT,
      messages: GREETING,
    });
    await wait(300); // refreshes the list, keeps the greeting
    expect(conv().conversations).toEqual([CODE, CHAT]);
    await wait(5000);
    expect(state().messages).toEqual(GREETING);
    expect(conv().currentConversationId).toBeNull();
    expect(api.getLatestConversation).not.toHaveBeenCalled();
  });

  it('switching to a code conversation brings its code, insight and view', async () => {
    const { h, conv, state } = await setup();
    await h.run(() => conv().setIsConversationMenuOpen(true));
    await h.run(() => conv().switchToConversation('code'));
    expect(state()).toMatchObject({
      code: 'let a',
      insight: 'It declares a.',
      isComplete: true,
      uiMode: AIAssistantUIMode.INSIGHT_CHAT,
      messages: CODE.messages,
    });
    expect(conv().currentConversationId).toBe('code');
    expect(conv().isConversationMenuOpen).toBe(false);
  });

  it('a conversation that cannot be read leaves the open one', async () => {
    const { h, conv, state } = await setup();
    await h.run(() => conv().switchToConversation('code'));
    api.getConversation.mockRejectedValueOnce(new Error('gone'));
    await h.run(() => conv().switchToConversation('chat'));
    expect(conv().currentConversationId).toBe('code');
    expect(state().messages).toEqual(CODE.messages);
    expect(conv().isLoadingConversations).toBe(false);
  });

  it('a press outside the open menu closes it, one inside does not', async () => {
    const { h, conv } = await setup();
    const menu = { contains: (t: unknown) => t === 'inside' };
    (conv().conversationMenuRef as { current: unknown }).current = menu;
    await h.run(() => conv().setIsConversationMenuOpen(true));
    const press = (target: string) =>
      h.run(() => [...down].forEach((f) => f({ target })));
    await press('inside');
    expect(conv().isConversationMenuOpen).toBe(true);
    await press('outside');
    expect(conv().isConversationMenuOpen).toBe(false);
    expect(down.size).toBe(1);
    await h.unmount();
    expect(down.size).toBe(0);
  });
});

describe('useConversations, handlers of the first render', () => {
  it('an answer is added to the chat of now', async () => {
    const { h, first, state } = await setup();
    await h.run(() => h.current.setMessages(CHAT.messages as Message[]));
    await h.run(() => first.handleChatResponse(null, 'more'));
    expect(state().messages).toEqual([
      ...CHAT.messages,
      { role: 'assistant', content: 'more' },
    ]);
    expect(state().isLoading).toBe(false);
  });

  it('an answer refreshes the list, not the open title: they see no open conversation', async () => {
    // As before the split. The first render has no conversation id, and the
    // listener keeps it; the save notification brings the new title.
    const { h, conv, first, wait } = await setup();
    await h.run(() => conv().switchToConversation('chat'));
    api.getConversation.mockClear();
    api.getConversations.mockClear();
    await h.run(() => first.handleChatResponse(null, 'more'));
    await wait(500);
    expect(api.getConversations).toHaveBeenCalledTimes(1);
    expect(api.getConversation).not.toHaveBeenCalled();
  });

  it('a saved conversation becomes the open one, with its title in the list', async () => {
    const { h, conv, first, wait } = await setup();
    await h.run(() =>
      first.handleConversationSaved(null, { conversationId: 'chat' }),
    );
    expect(conv().currentConversationId).toBeNull();
    await wait(250);
    expect(conv().currentConversationId).toBe('chat');
    expect(conv().conversations).toEqual([CHAT]);
  });

  it('finds the conversation of a code again and answers the main process', async () => {
    const { h, conv, first, state, wait } = await setup();
    const { send } = (window as never as { ipcRenderer: { send: unknown } })
      .ipcRenderer;
    await h.run(() => first.handleFindConversationByCode(null, 'let a'));
    expect(send).toHaveBeenLastCalledWith('find-conversation-result', true);
    await wait(50);
    expect(conv().currentConversationId).toBe('code');
    expect(state().messages).toEqual(CODE.messages);
    await h.run(() => first.handleFindConversationByCode(null, 'other'));
    expect(send).toHaveBeenLastCalledWith('find-conversation-result', false);
  });
});
