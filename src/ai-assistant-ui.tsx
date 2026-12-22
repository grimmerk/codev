/**
 * ai-assistant-ui.tsx
 *
 * This component provides an enhanced version of the AI Assistant interface with:
 * 1. Advanced markdown rendering for AIAssistant's responses (including code blocks)
 * 2. Better styling and layout for the insight part
 * 3. Chat interface for continued conversation with AIAssistant
 */

import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import * as ReactDOM from 'react-dom/client';
import { detectLanguage } from './language-detector';
import { SCROLLBAR_CSS } from './ui-tokens';

import { AIAssistantUIMode } from './utility';
import { firstAssistantMsg } from './ai-assistant/constants';
import { styles } from './ai-assistant/styles';
import type { Message } from './ai-assistant/types';
import { useMarkdownRenderer } from './ai-assistant/use-markdown-renderer';
import { useChatInput } from './ai-assistant/use-chat-input';
import { ConversationMenu } from './ai-assistant/ConversationMenu';
import { NoticeBar } from './ai-assistant/NoticeBar';
import { InsightSplitView } from './ai-assistant/InsightSplitView';
import { ChatView } from './ai-assistant/ChatView';
import { useConversations } from './ai-assistant/use-conversations';
import { useInsightStream } from './ai-assistant/use-insight-stream';
import { useAIAssistantIpc } from './ai-assistant/use-ai-assistant-ipc';

// Use @speed-highlight/core to detect programming language
// This will provide more accurate language detection for the input code display
const getDefaultLanguage = (code: string): string => {
  if (!code || code.trim().length === 0) {
    return 'javascript'; // Default for empty code
  }

  try {
    // detectLanguage returns language ID or null if not detected
    const detectedLang = detectLanguage(code);
    console.debug('Detected language:', detectedLang);

    // Map detected language to react-syntax-highlighter supported language
    const langMap: Record<string, string> = {
      js: 'javascript',
      jsx: 'jsx',
      ts: 'typescript',
      tsx: 'tsx',
      py: 'python',
      rb: 'ruby',
      go: 'go',
      java: 'java',
      cpp: 'cpp',
      c: 'c',
      cs: 'csharp',
      php: 'php',
      rs: 'rust',
      swift: 'swift',
      kt: 'kotlin',
      sh: 'bash',
      html: 'html',
      css: 'css',
      sass: 'sass',
      scss: 'scss',
      md: 'markdown',
      json: 'json',
      yaml: 'yaml',
      xml: 'xml',
      sql: 'sql',
    };

    return detectedLang && langMap[detectedLang]
      ? langMap[detectedLang]
      : 'javascript';
  } catch (error) {
    console.error('Error detecting language:', error);
    return 'javascript'; // Fallback
  }
};

const AIAssistantApp: React.FC = () => {
  const [code, setCode] = useState<string>('');
  const codeRef = useRef(code);
  useEffect(() => {
    codeRef.current = code;
  }, [code]);

  const [insight, setInsight] = useState<string>('');
  const insightContentRef = useRef(insight);
  useEffect(() => {
    insightContentRef.current = insight;
  }, [insight]);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  // A chat error, or the one-time Accessibility hint, shown under the header
  const [notice, setNotice] = useState<{
    kind: 'error' | 'accessibility-hint';
    text: string;
  } | null>(null);
  const [isComplete, setIsComplete] = useState<boolean>(false);
  const insightRef = useRef<HTMLDivElement>(null);
  const chatMessagesRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Chat state
  const [messages, setMessages] = useState<Message[]>([]);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Auto-focus the input field when the component loads or window is shown/focused
  useEffect(() => {
    // Focus on component mount
    if (inputRef.current) {
      inputRef.current.focus();
    }

    // Add focus event listener to window to handle when app regains focus
    const handleWindowFocus = () => {
      if (inputRef.current) {
        inputRef.current.focus();
      }
    };

    window.addEventListener('focus', handleWindowFocus);

    // Clean up event listener on component unmount
    return () => {
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, []);
  
  // Add keyboard shortcut listener for Command+N to start new conversation
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Check for Command+N (metaKey is Command on Mac)
      if (event.metaKey && event.key === 'n') {
        event.preventDefault(); // Prevent default browser behavior
        startNewConversation();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    // Clean up event listener on component unmount
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // UI mode state - controls what view is shown
  const [uiMode, setUIMode] = useState<AIAssistantUIMode>(
    AIAssistantUIMode.INSIGHT_CHAT,
  );
  const uiModeRef = useRef(uiMode);
  useEffect(() => {
    uiModeRef.current = uiMode;

    // Focus input whenever UI mode changes
    if (inputRef.current) {
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
        }
      }, 100); // Small delay to ensure UI has updated
    }
  }, [uiMode]);

  // For backward compatibility - will be removed once migrated completely
  const [showChat, setShowChat] = useState<boolean>(false);

  // Initial language detection for the input code using our detector
  const [inputLanguage, setInputLanguage] = useState<string>(
    detectLanguage(code),
  );
  // State to track language detected by LLM in its response
  const [detectedLanguage, setDetectedLanguage] = useState<string>('');

  // Update inputLanguage when code changes
  useEffect(() => {
    if (code && code.trim()) {
      const detected = detectLanguage(code);
      setInputLanguage(detected);
      console.log(`Local detection for input code: ${detected}`);
    }
  }, [code]);

  // Auto-scroll chat when messages change or loading state changes
  useEffect(() => {
    if (chatMessagesRef.current && messages.length > 0) {
      // Use setTimeout to ensure DOM is fully updated before scrolling
      setTimeout(() => {
        if (chatMessagesRef.current) {
          chatMessagesRef.current.scrollTop =
            chatMessagesRef.current.scrollHeight;
        }
      }, 50);
    }
  }, [messages, isLoading]);

  const {
    currentConversationId,
    setCurrentConversationId,
    conversations,
    isConversationMenuOpen,
    setIsConversationMenuOpen,
    isLoadingConversations,
    conversationMenuRef,
    loadLatestConversation,
    syncConversationWithTitle,
    handleFindConversationByCode,
    handleChatResponse,
    handleConversationSaved,
    switchToConversation,
    startNewConversation,
    loadRecentConversations,
  } = useConversations({
    uiMode,
    setUIMode,
    code,
    setCode,
    setInsight,
    setIsComplete,
    setIsLoading,
    setMessages,
    messagesRef,
    inputRef,
  });

  // Define all event handlers outside of useEffect to avoid closure issues

  const {
    handleCodeToGenerateInsight,
    handleInsightStart,
    handleInsightChunk,
    handleInsightComplete,
    handleInsightError,
    handleSkipInsight,
    handleSetUIMode,
    handleDetectedLanguage,
  } = useInsightStream({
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
  });

  // Handler for chat errors: before this, an API error left the input
  // disabled with no message.
  const handleChatError = (_event: any, error: string) => {
    console.error('Chat error:', error);
    setIsLoading(false);
    setNotice({ kind: 'error', text: error || 'Error generating response' });
  };

  // Handler for notices from the main process (the Accessibility hint)
  const handleNotice = (
    _event: any,
    data: { kind: 'accessibility-hint'; text: string },
  ) => {
    if (data?.text) setNotice({ kind: data.kind, text: data.text });
  };

  // Handler for directly opening chat interface (without code)
  const handleOpenChatInterface = () => {
    // Clear any existing code/insight
    setCode('');
    setInsight('');
    // Show chat interface
    setShowChat(true);

    // Initialize with welcome message if no messages exist
    if (messages.length === 0) {
      setMessages([
        {
          role: 'assistant',
          content: firstAssistantMsg,
        },
      ]);
    }
  };

  useAIAssistantIpc({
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
  });

  const closeWindow = () => {
    window.close();
  };

  const chatInput = useChatInput({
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
  });
  // Toggle between UI modes
  const toggleUIMode = () => {
    // If in split mode, switch to chat with insight
    if (uiMode === AIAssistantUIMode.INSIGHT_SPLIT) {
      // If we have an insight, switch to INSIGHT_CHAT
      if (insight && insight.trim()) {
        handleSetUIMode(null, AIAssistantUIMode.INSIGHT_CHAT);
      }
      // If we have code but no insight, switch to SELECTION_CHAT
      else if (code && code.trim()) {
        handleSetUIMode(null, AIAssistantUIMode.SELECTION_CHAT, { code });
      }
      // Otherwise switch to SMART_CHAT
      else {
        handleSetUIMode(null, AIAssistantUIMode.SMART_CHAT);
      }
    }
    // Otherwise switch back to split mode
    else {
      handleSetUIMode(null, AIAssistantUIMode.INSIGHT_SPLIT);
    }

    // For backward compatibility
    setShowChat((prev) => !prev);
  };

  const markdown = useMarkdownRenderer();
  // Calculate content height based on whether chat is visible
  const getCodeSectionStyle = () => {
    return {}; // Remove fixed height to use the one defined in styles.codeSection
  };

  const getContentHeight = () => {
    return showChat ? { maxHeight: '30%' } : { flex: 1 }; // Use flex: 1 to take remaining space when in split mode
  };

  let title = '';
  if (uiMode === AIAssistantUIMode.INSIGHT_SPLIT) {
    title = 'Insight Split view';
  } else if (uiMode === AIAssistantUIMode.INSIGHT_CHAT) {
    title = 'Insight Chat';
  } else if (uiMode === AIAssistantUIMode.SELECTION_CHAT) {
    title = 'Selection Chat';
  } else if (uiMode === AIAssistantUIMode.SMART_CHAT) {
    title = 'Smart Chat';
  }

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <h2 style={styles.title}>{title}</h2>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {/* Conversation selector dropdown */}
          {(uiMode === AIAssistantUIMode.SMART_CHAT ||
            uiMode === AIAssistantUIMode.INSIGHT_CHAT ||
            uiMode === AIAssistantUIMode.SELECTION_CHAT) && (
              <ConversationMenu
                currentConversationId={currentConversationId}
                conversations={conversations}
                isConversationMenuOpen={isConversationMenuOpen}
                setIsConversationMenuOpen={setIsConversationMenuOpen}
                isLoadingConversations={isLoadingConversations}
                conversationMenuRef={conversationMenuRef}
                loadRecentConversations={loadRecentConversations}
                startNewConversation={startNewConversation}
                switchToConversation={switchToConversation}
              />
            )}

          {/* Hide Split View toggle button in SMART_CHAT mode */}
          {uiMode !== AIAssistantUIMode.SMART_CHAT && (
            <button
              style={{ ...styles.closeButton, marginRight: '5px' }}
              onClick={toggleUIMode}
              title={
                uiMode !== AIAssistantUIMode.INSIGHT_SPLIT
                  ? 'Show Split View'
                  : 'Show Chat'
              }
            >
              {uiMode !== AIAssistantUIMode.INSIGHT_SPLIT ? '↑' : '↓'}
            </button>
          )}
          <button style={styles.closeButton} onClick={closeWindow}>
            ✕
          </button>
        </div>
      </div>

      {notice && <NoticeBar notice={notice} setNotice={setNotice} />}

      {uiMode === AIAssistantUIMode.INSIGHT_SPLIT && (
        <InsightSplitView
          {...markdown}
          code={code}
          inputLanguage={inputLanguage}
          insight={insight}
          insightRef={insightRef}
          isLoading={isLoading}
        />
      )}

      {/* Chat section - completely replaces insight section when in any chat mode */}
      {uiMode !== AIAssistantUIMode.INSIGHT_SPLIT && (
        <ChatView
          {...markdown}
          {...chatInput}
          messages={messages}
          code={code}
          inputLanguage={inputLanguage}
          insight={insight}
          isLoading={isLoading}
          isComplete={isComplete}
          chatMessagesRef={chatMessagesRef}
          inputRef={inputRef}
        />
      )}
    </div>
  );
};

// Initialize the app
document.addEventListener('DOMContentLoaded', () => {
  const scrollbarStyle = document.createElement('style');
  scrollbarStyle.textContent = SCROLLBAR_CSS;
  document.head.appendChild(scrollbarStyle);
  const root = ReactDOM.createRoot(
    document.getElementById('ai-assistant-root'),
  );
  root.render(<AIAssistantApp />);

  console.log('AIAssistantApp rendered');
});
