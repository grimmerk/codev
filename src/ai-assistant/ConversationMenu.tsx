/**
 * The conversation button in the header, and the menu of recent
 * conversations it opens.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { styles } from './styles';
import type { Conversation } from './types';

type Props = {
  currentConversationId: string | null;
  conversations: Conversation[];
  isConversationMenuOpen: boolean;
  setIsConversationMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isLoadingConversations: boolean;
  conversationMenuRef: React.RefObject<HTMLDivElement>;
  loadRecentConversations: () => Promise<void>;
  startNewConversation: () => void;
  switchToConversation: (conversationId: string) => Promise<void>;
};

export const ConversationMenu = ({
  currentConversationId,
  conversations,
  isConversationMenuOpen,
  setIsConversationMenuOpen,
  isLoadingConversations,
  conversationMenuRef,
  switchToConversation,
  startNewConversation,
  loadRecentConversations,
}: Props) => {
  return (
    <div style={styles.conversationSelector}>
      <button
        style={styles.conversationButton}
        onClick={() => {
          if (!isConversationMenuOpen) {
            loadRecentConversations();
          }
          setIsConversationMenuOpen(!isConversationMenuOpen);
        }}
      >
        {(() => {
          // First check if we're creating a new conversation
          if (!currentConversationId) {
            return 'New Chat ▾';
          }

          // Find current conversation in our list
          const currentConversation = conversations.find(
            (c) => c.id === currentConversationId,
          );

          // Debug: check if conversation is in the list
          console.log(
            `Looking for conversation: ${currentConversationId}`,
          );
          console.log(
            `Found in conversations list: ${!!currentConversation}`,
          );
          console.log(
            `Has title: ${currentConversation?.title || 'No title'}`,
          );
          console.log(`Conversations in list: ${conversations.length}`);

          // Log all conversations to verify the problem
          console.log('All conversations:');
          conversations.forEach((c, i) => {
            console.log(
              `  [${i}] id: ${c.id}, title: ${c.title || 'Untitled'}`,
            );
          });

          if (currentConversation && currentConversation.title) {
            // If we have the conversation in our list AND it has a title, use it
            const shortTitle =
              currentConversation.title.length > 20
                ? currentConversation.title.substring(0, 18) + '...'
                : currentConversation.title;
            return `${shortTitle} ▾`;
          } else {
            // Either conversation not in list or no title
            return 'Current Chat ▾';
          }
        })()}
      </button>

      {/* Conversation dropdown menu */}
      {isConversationMenuOpen && (
        <div style={styles.conversationMenu} ref={conversationMenuRef}>
          {/* New conversation option */}
          <div
            style={styles.conversationMenuCreate}
            onClick={startNewConversation}
          >
            + New Conversation
          </div>

          {/* Loading indicator */}
          {isLoadingConversations && (
            <div style={styles.conversationLoading}>
              Loading conversations...
            </div>
          )}

          {/* Conversation list */}
          {!isLoadingConversations &&
            conversations.map((conversation) => (
              <div
                key={conversation.id}
                style={{
                  ...styles.conversationMenuItem,
                  ...(conversation.id === currentConversationId
                    ? styles.conversationMenuItemHover
                    : {}),
                }}
                onClick={() => switchToConversation(conversation.id)}
              >
                <div style={styles.conversationMenuTitle}>
                  {conversation.title || 'Untitled Conversation'}
                  {conversation.id === currentConversationId &&
                    ' (Current)'}
                </div>
                <div style={styles.conversationMenuDate}>
                  {new Date(conversation.updatedAt).toLocaleString()}
                </div>
              </div>
            ))}

          {/* Empty state */}
          {!isLoadingConversations && conversations.length === 0 && (
            <div style={styles.conversationLoading}>
              No previous conversations
            </div>
          )}
        </div>
      )}
    </div>
  );
};
