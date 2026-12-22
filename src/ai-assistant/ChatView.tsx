/**
 * The chat view: the messages and the input under them.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { aiAssistantName } from './constants';
import { styles } from './styles';
import type { useMarkdownRenderer } from './use-markdown-renderer';
import type { useChatInput } from './use-chat-input';
import type { Message } from './types';

type Props = ReturnType<typeof useMarkdownRenderer> &
  ReturnType<typeof useChatInput> & {
    messages: Message[];
    code: string;
    inputLanguage: string;
    insight: string;
    isLoading: boolean;
    isComplete: boolean;
    chatMessagesRef: React.RefObject<HTMLDivElement>;
    inputRef: React.RefObject<HTMLTextAreaElement>;
  };

export const ChatView = ({
  code,
  insight,
  isLoading,
  isComplete,
  chatMessagesRef,
  inputRef,
  messages,
  inputValue,
  inputLanguage,
  handleInputChange,
  sendDisabled,
  handleSendMessage,
  handleKeyPress,
  renderMarkdown,
}: Props) => {
  return (
    <div style={styles.chatContainer}>
      {/* Messages display */}
      <div style={styles.chatMessages} ref={chatMessagesRef}>
        {/* Show all messages including initial code and insight as chat */}
        {messages
          .filter((msg) => msg.role !== 'system')
          .map((msg, index) => (
            <div key={index} style={styles.messageContainer}>
              <div
                style={
                  {
                    ...styles.messageSender,
                    textAlign: msg.role === 'user' ? 'right' : 'left',
                  } as any
                }
              >
                {msg.role === 'user' ? 'You' : aiAssistantName}
              </div>
              <div
                style={
                  msg.role === 'user'
                    ? styles.userMessage
                    : styles.assistantMessage
                }
              >
                {msg.role === 'user' ? (
                  // For user messages that contain the original code, use syntax highlighting
                  msg.content === code ? (
                    <SyntaxHighlighter
                      language={inputLanguage}
                      style={vscDarkPlus as any}
                      customStyle={{
                        background: 'transparent',
                        padding: 0,
                        margin: 0,
                        fontSize: '14px',
                        lineHeight: '1.5',
                      }}
                      showLineNumbers={true}
                      wrapLines={true}
                    >
                      {msg.content}
                    </SyntaxHighlighter>
                  ) : (
                    <div style={{ whiteSpace: 'pre-wrap' }}>
                      {msg.content}
                    </div>
                  )
                ) : (
                  // Invoke the memoized render function with message content
                  renderMarkdown(msg.content)
                )}
              </div>
            </div>
          ))}

        {/* only smart chat or chat after 1st insight needs thinking */}
        {isLoading && !(insight && !isComplete) && (
          <div
            style={{ ...styles.messageContainer, alignItems: 'flex-start' }}
          >
            <div style={styles.messageSender}>{aiAssistantName}</div>
            <div style={{ ...styles.assistantMessage, display: 'flex' }}>
              <span>Thinking</span>
              <span style={styles.loadingIndicator}>▋</span>
            </div>
          </div>
        )}
      </div>

      {/* Input area - now in a sticky container */}
      <div style={styles.chatInputContainer}>
        <div style={styles.chatInput}>
          <textarea
            ref={inputRef}
            value={inputValue}
            onChange={handleInputChange}
            onKeyPress={handleKeyPress}
            placeholder="Ask a follow-up question... (Shift+Enter for new line)"
            style={styles.textInput}
            disabled={isLoading}
            rows={1}
            autoFocus={true}
          />
          <button
            style={sendDisabled ? { ...styles.sendButton, ...styles.sendButtonDisabled } : styles.sendButton}
            onClick={handleSendMessage}
            disabled={sendDisabled}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
};
