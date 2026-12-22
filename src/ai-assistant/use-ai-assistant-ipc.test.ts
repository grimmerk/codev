import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useAIAssistantIpc } from './use-ai-assistant-ipc';

type Ctx = Parameters<typeof useAIAssistantIpc>[0];

/** The handler each listener must reach, by the preload's name for the event. */
const WIRING: [string, keyof Ctx][] = [
  ['onCodeToGenerateInsight', 'handleCodeToGenerateInsight'],
  ['onInsightStart', 'handleInsightStart'],
  ['onInsightChunk', 'handleInsightChunk'],
  ['onInsightComplete', 'handleInsightComplete'],
  ['onInsightError', 'handleInsightError'],
  ['onSkipInsight', 'handleSkipInsight'],
  ['onAIAssistantInsightStart', 'handleInsightStart'],
  ['onAIAssistantInsightChunk', 'handleInsightChunk'],
  ['onAIAssistantInsightComplete', 'handleInsightComplete'],
  ['onAIAssistantInsightError', 'handleInsightError'],
  ['onDetectedLanguage', 'handleDetectedLanguage'],
  ['onChatResponse', 'handleChatResponse'],
  ['onChatResponseError', 'handleChatError'],
  ['onAIAssistantNotice', 'handleNotice'],
  ['onChatConversationSaved', 'handleConversationSaved'],
  ['onSetUIMode', 'handleSetUIMode'],
  ['onLoadLatestConversation', 'loadLatestConversation'],
  ['onFindConversationByCode', 'handleFindConversationByCode'],
];

const setup = () => {
  const listeners = new Map<string, ((...a: unknown[]) => void)[]>();
  const electronAPI = Object.fromEntries(
    WIRING.map(([on]) => [
      on,
      (f: (...a: unknown[]) => void) => {
        listeners.set(on, [...(listeners.get(on) ?? []), f]);
      },
    ]),
  );
  vi.stubGlobal('window', { electronAPI });
  const calls: string[] = [];
  const ctx = (render: number) =>
    Object.fromEntries(
      [...new Set(WIRING.map(([, h]) => h))].map((h) => [
        h,
        (...a: unknown[]) => {
          calls.push(`${h}#${render} ${JSON.stringify(a)}`);
        },
      ]),
    ) as unknown as Ctx;
  return { listeners, ctx, calls };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useAIAssistantIpc', () => {
  it('every event reaches its own handler', async () => {
    const { listeners, ctx, calls } = setup();
    await renderHook(useAIAssistantIpc, ctx(1));
    for (const [on, handler] of WIRING) {
      const args =
        handler === 'loadLatestConversation' ? '[false]' : '["event","data"]';
      // Two events are registered twice, under their old and new use.
      const twice = ['onCodeToGenerateInsight', 'onSkipInsight'].includes(on);
      calls.length = 0;
      listeners.get(on)?.forEach((f) => f('event', 'data'));
      const call = `${handler}#1 ${args}`;
      expect([on, ...calls]).toEqual([on, call, ...(twice ? [call] : [])]);
    }
  });

  it('registers once, and keeps the handlers of the first render', async () => {
    const { listeners, ctx, calls } = setup();
    const h = await renderHook(useAIAssistantIpc, ctx(1));
    const count = () => [...listeners.values()].flat().length;
    const before = count();
    await h.rerender(ctx(2));
    await h.rerender(ctx(3));
    expect(count()).toBe(before);
    listeners.get('onChatResponse')?.[0]('event', 'hi');
    expect(calls).toEqual(['handleChatResponse#1 ["event","hi"]']);
  });
});
