/**
 * Registers the listeners for everything the main process sends to the AI
 * assistant window, once. They stay the ones of the first render: a handler
 * that needs a later value reads it from a ref.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { useEffect } from 'react';
import type { AIAssistantUIMode } from '../utility';

/** What the hook reads from AIAssistantApp, as values of the current render. */
interface AIAssistantIpcContext {
  handleCodeToGenerateInsight: (_event: any, receivedCode: string) => void;
  handleInsightStart: () => void;
  handleInsightChunk: (_event: any, chunk: string) => void;
  handleInsightComplete: (
    _event: any,
    data?: { language?: string; conversationId?: string; isRestored?: boolean },
  ) => void;
  handleInsightError: (_event: any, error: string) => void;
  handleSkipInsight: (
    _event: any,
    data: { reason: string; code: string },
  ) => void;
  handleDetectedLanguage: (_event: any, language: string) => void;
  handleChatResponse: (_event: any, responseText: string) => Promise<void>;
  handleSetUIMode: (_event: any, mode: AIAssistantUIMode, data?: any) => void;
  handleChatError: (_event: any, error: string) => void;
  handleNotice: (
    _event: any,
    data: { kind: 'accessibility-hint'; text: string },
  ) => void;
  handleConversationSaved: (
    _event: any,
    data: { conversationId: string },
  ) => Promise<void>;
  handleFindConversationByCode: (
    _event: any,
    codeContent: string,
  ) => Promise<boolean>;
  loadLatestConversation: (isFromCode?: boolean) => Promise<any>;
}

export const useAIAssistantIpc = ({
  handleCodeToGenerateInsight,
  handleInsightStart,
  handleInsightChunk,
  handleInsightComplete,
  handleInsightError,
  handleSkipInsight,
  handleDetectedLanguage,
  handleChatResponse,
  handleSetUIMode,
  handleChatError,
  handleNotice,
  handleConversationSaved,
  handleFindConversationByCode,
  loadLatestConversation,
}: AIAssistantIpcContext) => {
  // Set up listeners for all the events (once only)
  useEffect(() => {
    // Store all event handlers to remove them on cleanup
    const handlers = {
      'code-to-generate-insight': handleCodeToGenerateInsight,
      'insight-start': handleInsightStart,
      'insight-chunk': handleInsightChunk,
      'insight-complete': handleInsightComplete,
      'insight-error': handleInsightError,
      'skip-insight': handleSkipInsight,
      'detected-language': handleDetectedLanguage,
      'chat-response': handleChatResponse,
      'set-ui-mode': handleSetUIMode,
      // Legacy handlers - keeping for backward compatibility
      'ai-assistant-insight-start': handleInsightStart,
      'ai-assistant-insight-chunk': handleInsightChunk,
      'ai-assistant-insight-complete': handleInsightComplete,
      'ai-assistant-insight-error': handleInsightError,
      'skip-ai-assistant-insight': handleSkipInsight,
      'chat-response-error': handleChatError,
      'ai-assistant-notice': handleNotice,
    };

    // Register all listeners if API is available
    if (window.electronAPI) {
      // New event names
      if (window.electronAPI.onCodeToGenerateInsight) {
        window.electronAPI.onCodeToGenerateInsight(
          handleCodeToGenerateInsight,
        );
      }
      if (window.electronAPI.onInsightStart) {
        window.electronAPI.onInsightStart(handleInsightStart);
      }
      if (window.electronAPI.onInsightChunk) {
        window.electronAPI.onInsightChunk(handleInsightChunk);
      }
      if (window.electronAPI.onInsightComplete) {
        window.electronAPI.onInsightComplete(handleInsightComplete);
      }
      if (window.electronAPI.onInsightError) {
        window.electronAPI.onInsightError(handleInsightError);
      }
      if (window.electronAPI.onSkipInsight) {
        window.electronAPI.onSkipInsight(handleSkipInsight);
      }

      // Legacy event names - for backward compatibility
      window.electronAPI.onCodeToGenerateInsight(
        handleCodeToGenerateInsight,
      );
      window.electronAPI.onAIAssistantInsightStart(handleInsightStart);
      window.electronAPI.onAIAssistantInsightChunk(handleInsightChunk);
      window.electronAPI.onAIAssistantInsightComplete(
        handleInsightComplete,
      );
      window.electronAPI.onAIAssistantInsightError(handleInsightError);
      window.electronAPI.onSkipInsight(handleSkipInsight);
      window.electronAPI.onDetectedLanguage(handleDetectedLanguage);

      // Chat-related event listeners
      if (window.electronAPI.onChatResponse) {
        window.electronAPI.onChatResponse(handleChatResponse);
      }
      if (window.electronAPI.onChatResponseError) {
        window.electronAPI.onChatResponseError(handleChatError);
      }
      if (window.electronAPI.onAIAssistantNotice) {
        window.electronAPI.onAIAssistantNotice(handleNotice);
      }

      // Handle conversation saved notifications
      if (window.electronAPI.onChatConversationSaved) {
        window.electronAPI.onChatConversationSaved(
          handleConversationSaved,
        );
      }

      // UI mode control
      if (window.electronAPI.onSetUIMode) {
        window.electronAPI.onSetUIMode(handleSetUIMode);
      }

      // Add listener for loading latest conversation
      if (window.electronAPI.onLoadLatestConversation) {
        window.electronAPI.onLoadLatestConversation(() => {
          // When this event is received, load the most recent conversation
          // This ensures we continue where we left off when reopening chat
          loadLatestConversation(false);
        });
      }

      // Register handler for finding conversation by code
      if (window.electronAPI.onFindConversationByCode) {
        window.electronAPI.onFindConversationByCode(
          handleFindConversationByCode,
        );
      }
    } else {
      console.error('electronAPI not available');
    }

    // Cleanup function to remove all event listeners
    return () => {
      if (window.electronAPI) {
        const ipcRenderer = require('electron').ipcRenderer;

        // Remove all listeners
        Object.entries(handlers).forEach(([channel, handler]) => {
          ipcRenderer.removeListener(channel, handler);
        });
      }
    };

    // Empty dependency array ensures this effect runs only once when component mounts
  }, []);
};
