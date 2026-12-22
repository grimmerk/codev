import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { AIAssistantUIMode } from '../utility';
import { firstAssistantMsg } from './constants';
import type { Message } from './types';
import { useInsightStream } from './use-insight-stream';

// utility.ts needs build.json, which only a build writes.
vi.mock('../utility', () => ({
  AIAssistantUIMode: {
    INSIGHT_SPLIT: 'insight_split',
    INSIGHT_CHAT: 'insight_chat',
    SELECTION_CHAT: 'selection_chat',
    SMART_CHAT: 'smart_chat',
  },
}));

const loadRecentConversations = vi.fn(async () => undefined);
const syncConversationWithTitle = vi.fn(async () => undefined);
const notifyUIMode = vi.fn();
const notifyInsightCompleted = vi.fn();

/** State and refs as AIAssistantApp holds them, around the hook. */
const useHarness = ({ menuOpen = false }: { menuOpen?: boolean }) => {
  const [code, setCode] = useState('');
  const [insight, setInsight] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [uiMode, setUIMode] = useState(AIAssistantUIMode.INSIGHT_CHAT);
  const [isLoading, setIsLoading] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [inputLanguage, setInputLanguage] = useState('');
  const [, setDetectedLanguage] = useState('');
  const [conversationId, setCurrentConversationId] = useState<string | null>(
    null,
  );
  const codeRef = useRef(code);
  const insightContentRef = useRef(insight);
  const messagesRef = useRef(messages);
  const uiModeRef = useRef(uiMode);
  useEffect(() => {
    codeRef.current = code;
    insightContentRef.current = insight;
    messagesRef.current = messages;
    uiModeRef.current = uiMode;
  });
  const stream = useInsightStream({
    code,
    setCode,
    codeRef,
    setInsight,
    insightContentRef,
    insightRef: useRef(null),
    setIsLoading,
    setIsComplete,
    setMessages,
    messagesRef,
    chatMessagesRef: useRef(null),
    inputRef: useRef(null),
    setUIMode,
    uiModeRef,
    setShowChat,
    setInputLanguage,
    setDetectedLanguage,
    currentConversationId: conversationId,
    setCurrentConversationId,
    isConversationMenuOpen: menuOpen,
    loadRecentConversations,
    syncConversationWithTitle,
  });
  const state = {
    code,
    insight,
    messages,
    uiMode,
    isLoading,
    isComplete,
    showChat,
    inputLanguage,
    conversationId,
  };
  return { stream, state, setCurrentConversationId, setMessages };
};

/**
 * `first`: the handlers of the first render, the ones the mount-once
 * listeners hold for the life of the window.
 */
const setup = async () => {
  const h = await renderHook(useHarness, {});
  return { h, first: h.renders[0].stream, state: () => h.current.state };
};

const roles = (m: Message[]) => m.map((x) => x.role).join();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('window', {
    electronAPI: { notifyUIMode, notifyInsightCompleted },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useInsightStream, handlers of the first render', () => {
  it('stream an insight into the chat: code, growing answer, end', async () => {
    const { h, first, state } = await setup();
    await h.run(() => first.handleCodeToGenerateInsight(null, 'let a'));
    await h.run(() => first.handleInsightStart());
    expect(state()).toMatchObject({ isLoading: true, isComplete: false });
    expect(state().messages).toEqual([{ role: 'user', content: 'let a' }]);
    await h.run(() => first.handleInsightChunk(null, 'It '));
    await h.run(() => first.handleInsightChunk(null, 'declares.'));
    expect(state().insight).toBe('It declares.');
    expect(state().messages[1]).toMatchObject({
      role: 'assistant',
      content: 'It declares.',
    });
    await h.run(() => first.handleInsightComplete(null, {}));
    expect(state()).toMatchObject({ isLoading: false, isComplete: true });
    expect(roles(state().messages)).toBe('system,user,assistant');
    expect(notifyInsightCompleted).toHaveBeenCalledWith(true);
  });

  it('a chunk over 1000 characters is the whole insight, not one more piece', async () => {
    const { h, first, state } = await setup();
    await h.run(() => first.handleCodeToGenerateInsight(null, 'let a'));
    await h.run(() => first.handleInsightStart());
    await h.run(() => first.handleInsightChunk(null, 'part'));
    const whole = 'x'.repeat(1001);
    await h.run(() => first.handleInsightChunk(null, whole));
    expect(state().insight).toBe(whole);
    expect(state().messages[1].content).toBe(whole);
  });

  it('a new conversation id is cleared first, then synced; a restored one is kept', async () => {
    const { h, first, state } = await setup();
    await h.run(() => h.current.setCurrentConversationId('old'));
    await h.run(() =>
      first.handleInsightComplete(null, {
        conversationId: 'c1',
        isRestored: true,
      }),
    );
    expect(state().conversationId).toBe('old');
    await h.run(() =>
      first.handleInsightComplete(null, { conversationId: 'c2' }),
    );
    expect(state().conversationId).toBeNull();
    expect(syncConversationWithTitle).not.toHaveBeenCalled();
    await h.run(() => vi.advanceTimersByTime(300));
    expect(syncConversationWithTitle.mock.calls).toEqual([['c1'], ['c2']]);
  });

  it('see the menu as it was at the start: closed', async () => {
    const { h, first } = await setup();
    await h.rerender({ menuOpen: true });
    await h.run(() =>
      first.handleInsightComplete(null, { conversationId: 'c1' }),
    );
    expect(loadRecentConversations).not.toHaveBeenCalled();
    await h.run(() =>
      h.current.stream.handleInsightComplete(null, { conversationId: 'c1' }),
    );
    expect(loadRecentConversations).toHaveBeenCalledTimes(1);
  });

  it('an error ends the loading and is shown after the text so far', async () => {
    const { h, first, state } = await setup();
    await h.run(() => first.handleInsightStart());
    await h.run(() => first.handleInsightChunk(null, 'half'));
    await h.run(() => first.handleInsightError(null, 'overloaded'));
    expect(state().insight).toBe('half\n\nError: overloaded');
    expect(state().isLoading).toBe(false);
  });

  it('start with an empty chat in the split view, though it was opened later', async () => {
    const { h, first, state } = await setup();
    await h.run(() => first.handleCodeToGenerateInsight(null, 'let a'));
    await h.run(() => first.handleInsightStart());
    expect(state().messages).toHaveLength(1);
    await h.run(() =>
      first.handleSetUIMode(null, AIAssistantUIMode.INSIGHT_SPLIT),
    );
    await h.run(() => first.handleInsightStart());
    expect(state().uiMode).toBe(AIAssistantUIMode.INSIGHT_SPLIT);
    expect(state().messages).toEqual([]);
    expect(notifyUIMode).toHaveBeenCalledWith(AIAssistantUIMode.INSIGHT_SPLIT);
  });

  it('an insight that starts before React has rendered the new mode sees it', async () => {
    const { h, first, state } = await setup();
    await h.run(() => h.current.setMessages([{ role: 'user', content: 'q' }]));
    // React runs a state updater at once only when nothing is pending on the
    // component or its previous version, hence the extra render.
    await h.rerender({});
    await h.run(() => {
      first.handleSetUIMode(null, AIAssistantUIMode.INSIGHT_SPLIT);
      first.handleInsightStart();
    });
    expect(state().uiMode).toBe(AIAssistantUIMode.INSIGHT_SPLIT);
    expect(state().messages).toEqual([]);
  });

  it('skipped insight: a chat about the code, nothing asked yet', async () => {
    const { h, first, state } = await setup();
    await h.run(() =>
      first.handleSkipInsight(null, { reason: 'empty', code: 'let b' }),
    );
    expect(state()).toMatchObject({
      uiMode: AIAssistantUIMode.SELECTION_CHAT,
      code: 'let b',
      conversationId: '',
    });
    expect(roles(state().messages)).toBe('system,user');
  });
});

describe('useInsightStream, handleSetUIMode', () => {
  it('smart chat empties code and insight and greets, once', async () => {
    const { h, first, state } = await setup();
    await h.run(() => first.handleCodeToGenerateInsight(null, 'let a'));
    await h.run(() => first.handleInsightChunk(null, 'x'));
    await h.run(() =>
      first.handleSetUIMode(null, AIAssistantUIMode.SMART_CHAT),
    );
    expect(state()).toMatchObject({ code: '', insight: '' });
    expect(state().messages).toEqual([
      { role: 'assistant', content: firstAssistantMsg },
    ]);
    const greeting = state().messages;
    await h.run(() =>
      first.handleSetUIMode(null, AIAssistantUIMode.SMART_CHAT),
    );
    expect(state().messages).toBe(greeting);
  });

  it('keepExistingMessages leaves the chat as it is', async () => {
    const { h, first, state } = await setup();
    const chat: Message[] = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a' },
    ];
    await h.run(() => h.current.setMessages(chat));
    await h.run(() =>
      first.handleSetUIMode(null, AIAssistantUIMode.SMART_CHAT, {
        keepExistingMessages: true,
      }),
    );
    expect(state().uiMode).toBe(AIAssistantUIMode.SMART_CHAT);
    expect(state().messages).toBe(chat);
  });

  it('insight chat with new code forgets the conversation, with a restored one does not', async () => {
    const { h, first, state } = await setup();
    await h.run(() => h.current.setCurrentConversationId('c1'));
    await h.run(() =>
      first.handleSetUIMode(null, AIAssistantUIMode.INSIGHT_CHAT, {
        code: 'let c',
        restoreInsight: true,
      }),
    );
    expect(state().conversationId).toBe('c1');
    await h.run(() =>
      first.handleSetUIMode(null, AIAssistantUIMode.INSIGHT_CHAT, {
        code: 'let d',
      }),
    );
    expect(state()).toMatchObject({ conversationId: null, code: 'let d' });
    expect(state().messages).toEqual([{ role: 'user', content: 'let d' }]);
  });
});
