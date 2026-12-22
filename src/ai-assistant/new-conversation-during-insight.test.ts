/**
 * An insight is still streaming when the user starts a new conversation: the
 * two hooks meet in the shared state (docs/refactor-split-plan.md §6). The
 * insight handlers are those of the first render, as the listeners hold them.
 */
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { AIAssistantUIMode } from '../utility';
import { firstAssistantMsg } from './constants';
import type { Message } from './types';
import { useConversations } from './use-conversations';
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

const GREETING = [{ role: 'assistant', content: firstAssistantMsg }];
const getLatestConversation = vi.fn();
const SAVED = { id: 'c1', title: 'Code', messages: [], isFromCode: true };

/** The two hooks wired as in AIAssistantApp, in its order. */
const useHarness = () => {
  const [code, setCode] = useState('');
  const codeRef = useRef(code);
  useEffect(() => {
    codeRef.current = code;
  }, [code]);
  const [insight, setInsight] = useState('');
  const insightContentRef = useRef(insight);
  useEffect(() => {
    insightContentRef.current = insight;
  }, [insight]);
  const [isLoading, setIsLoading] = useState(false);
  const [, setIsComplete] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const [uiMode, setUIMode] = useState(AIAssistantUIMode.INSIGHT_CHAT);
  const uiModeRef = useRef(uiMode);
  useEffect(() => {
    uiModeRef.current = uiMode;
  }, [uiMode]);
  const inputRef = useRef(null);
  const [, setShowChat] = useState(false);
  const [, setInputLanguage] = useState('');
  const [, setDetectedLanguage] = useState('');
  const shared = {
    code,
    setCode,
    setInsight,
    setIsComplete,
    setIsLoading,
    setMessages,
    setUIMode,
    messagesRef,
    inputRef,
  };
  const conv = useConversations({ ...shared, uiMode });
  const stream = useInsightStream({
    ...shared,
    codeRef,
    insightContentRef,
    insightRef: useRef(null),
    chatMessagesRef: useRef(null),
    uiModeRef,
    setShowChat,
    setInputLanguage,
    setDetectedLanguage,
    currentConversationId: conv.currentConversationId,
    setCurrentConversationId: conv.setCurrentConversationId,
    isConversationMenuOpen: conv.isConversationMenuOpen,
    loadRecentConversations: conv.loadRecentConversations,
    syncConversationWithTitle: conv.syncConversationWithTitle,
  });
  return { conv, stream, state: { insight, messages, uiMode, isLoading } };
};

/** A window that is half through an insight. */
const streaming = async () => {
  const h = await renderHook(useHarness, undefined);
  const { stream } = h.renders[0];
  await h.run(() =>
    stream.handleSetUIMode(null, AIAssistantUIMode.INSIGHT_CHAT, {
      code: 'let a',
    }),
  );
  await h.run(() => stream.handleInsightStart());
  await h.run(() => stream.handleInsightChunk(null, 'It '));
  expect(h.current.state.messages).toHaveLength(2);
  getLatestConversation.mockClear();
  return {
    h,
    stream,
    state: () => h.current.state,
    wait: (ms: number) => h.run(() => vi.advanceTimersByTimeAsync(ms)),
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.stubGlobal('document', {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  getLatestConversation.mockResolvedValue(null);
  vi.stubGlobal('window', {
    electronAPI: {
      getLatestConversation,
      getConversation: async () => SAVED,
      getConversations: async () => [SAVED],
      notifyUIMode: () => undefined,
      notifyInsightCompleted: () => undefined,
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a new conversation while an insight streams', () => {
  it('chunks after it do not touch the new chat', async () => {
    const { h, stream, state, wait } = await streaming();
    await h.run(() => h.current.conv.startNewConversation());
    for (const chunk of ['declares ', 'a.']) {
      await h.run(() => stream.handleInsightChunk(null, chunk));
      expect(state().messages).toEqual(GREETING);
    }
    await wait(2500);
    expect(state().messages).toEqual(GREETING);
    expect(state().uiMode).toBe(AIAssistantUIMode.SMART_CHAT);
    expect(h.current.conv.currentConversationId).toBeNull();
    expect(getLatestConversation).not.toHaveBeenCalled();
  });

  it('a conversation that was still loading replaces it, until 300 ms', async () => {
    // As before the split: the load checks for a new conversation before it
    // asks, not when the answer comes. startNewConversation greets again
    // after 300 ms, but the id of the loaded conversation stays.
    const { h, state, wait } = await streaming();
    let answer: (v: unknown) => void = () => undefined;
    getLatestConversation.mockReturnValueOnce(
      new Promise((r) => {
        answer = r;
      }),
    );
    const old = [{ role: 'user', content: 'old' }];
    await h.run(() => {
      void h.current.conv.loadLatestConversation(true);
    });
    await h.run(() => h.current.conv.startNewConversation());
    expect(state().messages).toEqual(GREETING);
    await h.run(() => answer({ ...SAVED, messages: old }));
    expect(state().messages).toEqual(old);
    await wait(300);
    expect(state().messages).toEqual(GREETING);
    expect(h.current.conv.currentConversationId).toBe('c1');
  });

  it('the end of the insight leaves the messages of the new chat alone', async () => {
    const { h, stream, state, wait } = await streaming();
    await h.run(() => h.current.conv.startNewConversation());
    await h.run(() => stream.handleInsightChunk(null, 'late'));
    await h.run(() =>
      stream.handleInsightComplete(null, { conversationId: 'c1' }),
    );
    expect(state().isLoading).toBe(false);
    expect(state().messages).toEqual(GREETING);
    await wait(2500);
    expect(state().messages).toEqual(GREETING);
    // As before the split, and probably not wanted: the new chat now carries
    // the id of the insight's conversation, so what is sent next joins it.
    expect(h.current.conv.currentConversationId).toBe('c1');
  });
});
