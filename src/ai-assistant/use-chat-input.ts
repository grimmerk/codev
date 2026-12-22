/**
 * The chat input of the AI assistant: its text, its height, and sending a
 * message with the history and context the main process needs.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import * as React from 'react';
import { useState } from 'react';
import { systemMsgForConversationContentStart } from '../ai-assistant-prompt';
import { AIAssistantUIMode } from '../utility';
import type { Message } from './types';

/** What the hook reads from AIAssistantApp, as values of the current render. */
interface ChatInputContext {
  isLoading: boolean;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  notice: { kind: 'error' | 'accessibility-hint'; text: string };
  setNotice: React.Dispatch<
    React.SetStateAction<{ kind: 'error' | 'accessibility-hint'; text: string }>
  >;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  currentConversationId: string;
  uiModeRef: React.MutableRefObject<AIAssistantUIMode>;
  codeRef: React.MutableRefObject<string>;
  inputRef: React.MutableRefObject<HTMLTextAreaElement>;
}

export const useChatInput = ({
  isLoading,
  setIsLoading,
  notice,
  setNotice,
  messages,
  setMessages,
  currentConversationId,
  uiModeRef,
  codeRef,
  inputRef,
}: ChatInputContext) => {
  const [inputValue, setInputValue] = useState<string>('');

  const handleInputChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    setInputValue(e.target.value);

    // Auto-adjust height for textarea
    if (e.target instanceof HTMLTextAreaElement) {
      // Reset height to auto to properly calculate for new content
      e.target.style.height = 'auto';
      // Set height to minimum of scrollHeight (content height) and 150px (max)
      e.target.style.height = `${Math.min(e.target.scrollHeight, 150)}px`;
    }
  };

  const sendDisabled = isLoading || !inputValue.trim();
  const handleSendMessage = () => {
    if (!inputValue.trim()) return;
    if (notice?.kind === 'error') setNotice(null);

    // Add user message to chat, including conversation ID if we have one
    const userMessage: Message = {
      role: 'user',
      content: inputValue,
      conversationId: currentConversationId || undefined,
      timestamp: new Date(),
    };
    setMessages((prev) => [...prev, userMessage]);

    // Send message to main process
    if (
      window.electronAPI &&
      window.electronAPI.sendChatMessage
    ) {
      // Prepare full message history with proper metadata
      let messageHistory = [...messages];

      // If we have a conversation ID, add it to a system message for context
      if (currentConversationId) {
        messageHistory = [
          {
            role: 'system',
            content: systemMsgForConversationContentStart,
            conversationId: currentConversationId,
          },
          ...messageHistory,
        ];
      }

      // Add current UI mode for proper conversation saving
      const additionalContext = {
        uiMode: uiModeRef.current,
        conversationId: currentConversationId,
        sourceCode:
          uiModeRef.current === AIAssistantUIMode.INSIGHT_CHAT ||
          uiModeRef.current === AIAssistantUIMode.SELECTION_CHAT ||
          uiModeRef.current === AIAssistantUIMode.INSIGHT_SPLIT
            ? codeRef.current
            : undefined,
      };

      window.electronAPI.sendChatMessage(
        inputValue,
        messageHistory,
        additionalContext,
      );
      setIsLoading(true);
    } else {
      console.error('sendChatMessage not available');
    }

    // Clear input field
    setInputValue('');

    // Focus input after sending
    if (inputRef.current) {
      inputRef.current.focus();

      // Reset textarea height if applicable
      if (inputRef.current instanceof HTMLTextAreaElement) {
        inputRef.current.style.height = 'auto';
      }
    }
  };

  const handleKeyPress = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    // If Enter is pressed without Shift, send the message
    // Otherwise allow Enter to create a new line (for textarea)
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  return {
    inputValue,
    handleInputChange,
    sendDisabled,
    handleSendMessage,
    handleKeyPress,
  };
};
