/**
 * What the main process sends about an insight: the selected code, the text
 * as it streams in, its end or its error, and which view to show.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import {
  systemMsgForChatFromSelection,
  systemMsgForFollowUpInInsightChatInAIAssistantUI,
} from '../ai-assistant-prompt';
import { AIAssistantUIMode } from '../utility';
import { aiAssistantName, firstAssistantMsg } from './constants';
import type { Message } from './types';

/** What the hook reads from AIAssistantApp, as values of the current render. */
interface InsightStreamContext {
  code: string;
  setCode: React.Dispatch<React.SetStateAction<string>>;
  codeRef: React.MutableRefObject<string>;
  setInsight: React.Dispatch<React.SetStateAction<string>>;
  insightContentRef: React.MutableRefObject<string>;
  insightRef: React.MutableRefObject<HTMLDivElement>;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setIsComplete: React.Dispatch<React.SetStateAction<boolean>>;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  messagesRef: React.MutableRefObject<Message[]>;
  chatMessagesRef: React.MutableRefObject<HTMLDivElement>;
  inputRef: React.MutableRefObject<HTMLTextAreaElement>;
  setUIMode: React.Dispatch<React.SetStateAction<AIAssistantUIMode>>;
  uiModeRef: React.MutableRefObject<AIAssistantUIMode>;
  setShowChat: React.Dispatch<React.SetStateAction<boolean>>;
  setInputLanguage: React.Dispatch<React.SetStateAction<string>>;
  setDetectedLanguage: React.Dispatch<React.SetStateAction<string>>;
  currentConversationId: string;
  setCurrentConversationId: React.Dispatch<React.SetStateAction<string>>;
  isConversationMenuOpen: boolean;
  loadRecentConversations: () => Promise<void>;
  syncConversationWithTitle: (conversationId: string) => Promise<any>;
}

export const useInsightStream = ({
  code,
  setCode,
  codeRef,
  setInsight,
  insightContentRef,
  insightRef,
  setIsLoading,
  setIsComplete,
  setMessages,
  messagesRef,
  chatMessagesRef,
  inputRef,
  setUIMode,
  uiModeRef,
  setShowChat,
  setInputLanguage,
  setDetectedLanguage,
  currentConversationId,
  setCurrentConversationId,
  isConversationMenuOpen,
  loadRecentConversations,
  syncConversationWithTitle,
}: InsightStreamContext) => {
  // 1. * handleCodeToGenerateInsight (update code)
  // 2. handleInsightStart (code -> messages )
  // 3. handleSetUIMode (code -> messages) which would set the code into messages again
  // Handler for receiving code
  const handleCodeToGenerateInsight = (_event: any, receivedCode: string) => {
    console.log(
      'Received code to generate insight, length:',
      receivedCode?.length || 0,
      receivedCode,
    );
    setCode(receivedCode || '');

    // We don't reset messages here anymore - it will be done by the appropriate event handlers
    // depending on the UI mode we're switching to
  };

  // Handler for insight start
  const handleInsightStart = () => {
    // Clear the insight state completely
    setInsight('');
    setIsLoading(true);
    setIsComplete(false);

    // Do not reset messages here for INSIGHT_CHAT mode
    // Store code message in INSIGHT_CHAT mode instead of clearing
    if (
      uiModeRef.current === AIAssistantUIMode.INSIGHT_CHAT &&
      codeRef.current
    ) {
      setMessages([{ role: 'user', content: codeRef.current }]);
    } else if (uiModeRef.current === AIAssistantUIMode.INSIGHT_SPLIT) {
      // Only reset messages in INSIGHT_SPLIT mode
      setMessages([]);
    }
    setShowChat(false);
  };

  // Handler for insight chunks
  const handleInsightChunk = (_event: any, chunk: string) => {
    // If chunk is very large (full insight), just set it directly
    // Otherwise append to existing insight
    if (chunk.length > 1000) {
      setInsight(chunk);
    } else {
      setInsight((prev) => prev + chunk);
    }

    // Auto-scroll in split mode
    if (insightRef.current) {
      insightRef.current.scrollTop = insightRef.current.scrollHeight;
    }

    // In INSIGHT_CHAT mode, update the assistant message if we have one
    if (uiModeRef.current === AIAssistantUIMode.INSIGHT_CHAT) {
      // Find if we already have an assistant message
      const assistantMessageIndex = messagesRef.current.findIndex(
        (msg) => msg.role === 'assistant',
      );

      if (assistantMessageIndex >= 0) {
        // Update existing assistant message
        const updatedMessages = [...messagesRef.current];
        // If it's a full insight, replace
        if (chunk.length > 1000) {
          updatedMessages[assistantMessageIndex].content = chunk;
        } else {
          // Otherwise append
          updatedMessages[assistantMessageIndex].content += chunk;
        }
        setMessages(updatedMessages);
      } else if (messagesRef.current.length > 0) {
        // Add a new assistant message if there's at least a user message
        setMessages([
          ...messagesRef.current,
          { role: 'assistant', content: chunk },
        ]);
      }

      // Ensure chat messages are scrolled to bottom
      setTimeout(() => {
        if (chatMessagesRef.current) {
          chatMessagesRef.current.scrollTop =
            chatMessagesRef.current.scrollHeight;
        }
      }, 50);
    }
  };

  // Handler for insight complete
  const handleInsightComplete = (
    _event: any,
    data: {
      language?: string;
      conversationId?: string;
      isRestored?: boolean;
    } = {},
  ) => {
    setIsLoading(false);
    setIsComplete(true);

    // Focus input after insight is complete
    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus();
      }
    }, 200);

    // If we received a conversation ID from the completion, store it and sync it
    if (data && data.conversationId) {
      // Check if this is a restored conversation or a new one
      const isRestoredConversation = data.isRestored === true;

      console.log(
        `Insight completed with ID: ${data.conversationId}, isRestored: ${isRestoredConversation}`,
      );

      // IMPORTANT: For new conversations, set a temporary value first to trigger proper re-rendering
      // This ensures the React component recalculates the title
      if (!isRestoredConversation) {
        setCurrentConversationId(null);
        console.log(
          'Temporarily reset conversation ID to null to force UI update',
        );
      }

      // Then synchronize with latest data from server - this will update the title
      // Use a slight delay to ensure the server has processed any changes
      setTimeout(() => {
        // Don't use setCurrentConversationId here - use the sync function which handles everything
        syncConversationWithTitle(data.conversationId);
      }, 300); // Longer delay to ensure server has processed everything

      // Update our conversations menu if it's open
      if (isConversationMenuOpen) {
        loadRecentConversations();
      }
    }

    // Notify main process that insight is complete
    if (
      window.electronAPI &&
      window.electronAPI.notifyInsightCompleted
    ) {
      window.electronAPI.notifyInsightCompleted(true);
    } else {
      // Fallback if API not available
      try {
        const { ipcRenderer } = require('electron');
        ipcRenderer.send('insight-completed', true);
      } catch (e) {
        console.error('Failed to notify main process of insight completion', e);
      }
    }

    // After insight is complete, initialize messages for chat
    if (codeRef.current && insightContentRef.current) {
      const initialMessages: Message[] = [
        {
          role: 'system',
          content: systemMsgForFollowUpInInsightChatInAIAssistantUI,
        },
        { role: 'user', content: codeRef.current },
        { role: 'assistant', content: insightContentRef.current },
      ];
      setMessages(initialMessages);

      // If we're already in INSIGHT_CHAT mode, make sure messages are visible
      if (uiModeRef.current === AIAssistantUIMode.INSIGHT_CHAT) {
        // Ensure chat messages are scrolled to bottom
        setTimeout(() => {
          if (chatMessagesRef.current) {
            chatMessagesRef.current.scrollTop =
              chatMessagesRef.current.scrollHeight;
          }
        }, 100);
      }
    }
  };

  // Handler for insight errors
  const handleInsightError = (_event: any, error: string) => {
    console.error('Insight error:', error);
    setInsight((prev) => prev + '\n\nError: ' + error);
    setIsLoading(false);
  };

  // Handler for skipping insight (when prompt template is empty)
  const handleSkipInsight = (
    _event: any,
    data: { reason: string; code: string },
  ) => {
    setIsLoading(false);

    // Get the code from the data if provided, or use current code state
    const codeToUse = data?.code || codeRef.current;

    // Switch to SELECTION_CHAT mode (chat with code as first message, but no LLM request yet)
    setUIMode(AIAssistantUIMode.SELECTION_CHAT);
    setShowChat(true); // For backward compatibility

    // Initialize chat with code as first message
    if (codeToUse && codeToUse.trim().length > 0) {
      setCode(codeToUse);

      // Create initial message array with system message to ensure proper conversation initialization
      const systemMessage: Message = {
        role: 'system',
        content: systemMsgForChatFromSelection,
      };
      const userMessage: Message = {
        role: 'user',
        content: codeToUse,
      };
      const initialMessages: Message[] = [systemMessage, userMessage];

      setMessages(initialMessages);

      // Create a placeholder conversation ID to ensure state is ready for chat
      setCurrentConversationId('');

      // The first message will initialize the conversation properly when sent
      // with additionalContext including the sourceCode and SELECTION_CHAT mode
    }
  };

  // Handler for explicitly setting UI mode
  const handleSetUIMode = (
    _event: any,
    mode: AIAssistantUIMode,
    data: any = {},
  ) => {
    let aiAssistantMode: AIAssistantUIMode;

    console.log(`Setting UI mode to ${mode} with data:`, data);

    if (typeof mode === 'string') {
      // Handle string values (from IPC)
      switch (mode) {
        case AIAssistantUIMode.INSIGHT_SPLIT:
          aiAssistantMode = AIAssistantUIMode.INSIGHT_SPLIT;
          break;
        case AIAssistantUIMode.INSIGHT_CHAT:
          aiAssistantMode = AIAssistantUIMode.INSIGHT_CHAT;
          break;
        case AIAssistantUIMode.SELECTION_CHAT:
          aiAssistantMode = AIAssistantUIMode.SELECTION_CHAT;
          break;
        case AIAssistantUIMode.SMART_CHAT:
          aiAssistantMode = AIAssistantUIMode.SMART_CHAT;
          break;
        default:
          // If it's already a valid AIAssistantUIMode string value
          aiAssistantMode = mode as AIAssistantUIMode;
      }
    } else {
      // Handle enum values
      switch (mode) {
        case AIAssistantUIMode.INSIGHT_SPLIT:
          aiAssistantMode = AIAssistantUIMode.INSIGHT_SPLIT;
          break;
        case AIAssistantUIMode.INSIGHT_CHAT:
          aiAssistantMode = AIAssistantUIMode.INSIGHT_CHAT;
          break;
        case AIAssistantUIMode.SELECTION_CHAT:
          aiAssistantMode = AIAssistantUIMode.SELECTION_CHAT;
          break;
        case AIAssistantUIMode.SMART_CHAT:
          aiAssistantMode = AIAssistantUIMode.SMART_CHAT;
          break;
        default:
          // If it's already a valid AIAssistantUIMode enum value
          aiAssistantMode = mode as AIAssistantUIMode;
      }
    }

    // Set the UI mode state
    setUIMode((oldValue) => {
      /** NOTE: this is needed to update it soon,
       * otherwise handleInsightStart may read old value since updating take some time */
      uiModeRef.current = aiAssistantMode;

      // Notify main process of mode change
      if (
        window.electronAPI &&
        window.electronAPI.notifyUIMode
      ) {
        window.electronAPI.notifyUIMode(aiAssistantMode);
      } else {
        // Fallback if API not available
        try {
          const { ipcRenderer } = require('electron');
          ipcRenderer.send('ui-mode-changed', aiAssistantMode);
        } catch (e) {
          console.error('Failed to notify main process of UI mode change', e);
        }
      }

      return aiAssistantMode;
    });

    // Update backward compatibility state
    setShowChat(aiAssistantMode !== AIAssistantUIMode.INSIGHT_SPLIT);

    // Flag to determine if we should keep existing messages
    const keepExistingMessages = data && data.keepExistingMessages === true;
    console.log(`keepExistingMessages flag: ${keepExistingMessages}`);

    // If we should keep existing messages and we have a current conversation ID or messages,
    // don't proceed with mode-specific message initialization
    if (
      keepExistingMessages &&
      (currentConversationId || messagesRef.current.length > 0)
    ) {
      console.log(
        'Preserving existing messages due to keepExistingMessages flag',
      );

      // Still handle code and insight fields appropriately for the mode
      if (aiAssistantMode === AIAssistantUIMode.SMART_CHAT) {
        if (codeRef.current) setCode('');
        if (insightContentRef.current) setInsight('');
      }

      // Don't modify messages, but ensure proper scrolling
      // Optimize scroll behavior based on UI mode
      const scrollTimeout =
        aiAssistantMode === AIAssistantUIMode.SMART_CHAT ? 10 : 100;

      setTimeout(() => {
        if (chatMessagesRef.current) {
          chatMessagesRef.current.scrollTop =
            chatMessagesRef.current.scrollHeight;
        }
      }, scrollTimeout);

      return; // Skip the rest of the function
    }

    // Handle each mode specifically
    switch (aiAssistantMode) {
      case AIAssistantUIMode.INSIGHT_SPLIT:
        // Nothing special needed for split mode
        break;

      case AIAssistantUIMode.INSIGHT_CHAT:
        // If we have data with code, use it
        if (data.code) {
          setCode(data.code);

          // Reset conversation ID when handling new code
          // This ensures the button shows "New Chat" until we get
          // a new conversation ID
          if (!data.restoreInsight) {
            setCurrentConversationId(null);
            console.log('Reset conversation ID for new code analysis');
          }
        }

        // Handle restoreInsight flag
        const shouldRestoreInsight = data && data.restoreInsight === true;

        // Initialize with code and insight if we have them
        if (insightContentRef.current && insightContentRef.current.trim()) {
          // If this is a restore operation, mark the insight as complete immediately
          if (shouldRestoreInsight) {
            setIsLoading(false);
            setIsComplete(true);
          }

          setMessages([
            {
              role: 'system',
              content: systemMsgForFollowUpInInsightChatInAIAssistantUI,
            },
            /** current, it should only be code, but adding "data.code ||" for future edge case  */
            { role: 'user', content: data.code || codeRef.current },
            { role: 'assistant', content: insightContentRef.current },
          ]);
        }
        // Otherwise just set the code as the first message and wait for insight
        else if (data.code || codeRef.current) {
          setMessages([
            { role: 'user', content: data.code || codeRef.current },
          ]);
        }
        break;

      case AIAssistantUIMode.SELECTION_CHAT:
        // Initialize with just the code
        if (data && data.code) {
          setCode(data.code);
          setMessages([{ role: 'user', content: data.code }]);
        } else if (code) {
          setMessages([{ role: 'user', content: codeRef.current }]);
        }
        break;

      case AIAssistantUIMode.SMART_CHAT:
        // Performance optimization: Don't clear state that's already empty
        if (codeRef.current) setCode('');
        if (insightContentRef.current) setInsight('');

        // Only set welcome message if there are no messages or if messages are different
        if (
          messagesRef.current.length === 0 ||
          messagesRef.current.length > 1 ||
          messagesRef.current[0].role !== 'assistant' ||
          !messagesRef.current[0].content.includes(`Hi, I'm ${aiAssistantName}`)
        ) {
          console.log('Setting default welcome message in SMART_CHAT mode');
          // Use a simple welcome message to avoid unnecessary rendering
          setMessages([
            {
              role: 'assistant',
              content: firstAssistantMsg,
            },
          ]);
        }
        break;
    }

    // Optimize scroll behavior based on UI mode
    // Use a shorter timeout for SMART_CHAT mode for better responsiveness
    const scrollTimeout =
      aiAssistantMode === AIAssistantUIMode.SMART_CHAT ? 10 : 100;

    // For SMART_CHAT mode with just welcome message, we can skip scrolling
    if (
      !(
        aiAssistantMode === AIAssistantUIMode.SMART_CHAT &&
        messagesRef.current.length <= 1
      )
    ) {
      setTimeout(() => {
        if (chatMessagesRef.current) {
          chatMessagesRef.current.scrollTop =
            chatMessagesRef.current.scrollHeight;
        }
      }, scrollTimeout);
    }
  };

  // Handler for detected language from code blocks
  const handleDetectedLanguage = (_event: any, language: string) => {
    if (language) {
      setDetectedLanguage(language);
      setInputLanguage(language); // Update the input display language too
    }
  };

  return {
    handleCodeToGenerateInsight,
    handleInsightStart,
    handleInsightChunk,
    handleInsightComplete,
    handleInsightError,
    handleSkipInsight,
    handleSetUIMode,
    handleDetectedLanguage,
  };
};
