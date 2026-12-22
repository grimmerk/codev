/**
 * The saved conversations of the AI assistant: which one is open, the menu,
 * loading, switching and starting one, and keeping titles in step with the
 * main process.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { useEffect, useRef, useState } from 'react';
import { AIAssistantUIMode } from '../utility';
import { firstAssistantMsg } from './constants';
import type { Conversation, Message } from './types';

/** What the hook reads from AIAssistantApp, as values of the current render. */
interface ConversationsContext {
  uiMode: AIAssistantUIMode;
  setUIMode: React.Dispatch<React.SetStateAction<AIAssistantUIMode>>;
  code: string;
  setCode: React.Dispatch<React.SetStateAction<string>>;
  setInsight: React.Dispatch<React.SetStateAction<string>>;
  setIsComplete: React.Dispatch<React.SetStateAction<boolean>>;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  messagesRef: React.MutableRefObject<Message[]>;
  inputRef: React.MutableRefObject<HTMLTextAreaElement>;
}

export const useConversations = ({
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
}: ConversationsContext) => {
  // Conversation tracking
  const [currentConversationId, setCurrentConversationId] = useState<
    string | null
  >(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [isConversationMenuOpen, setIsConversationMenuOpen] =
    useState<boolean>(false);
  const [isLoadingConversations, setIsLoadingConversations] =
    useState<boolean>(false);
  const conversationMenuRef = useRef<HTMLDivElement>(null);

  // Function to load the most recent conversation when in SMART_CHAT mode
  const loadLatestConversation = async (isFromCode: boolean = false) => {
    try {
      setIsLoadingConversations(true);

      // Skip loading if we're currently creating a new conversation
      // Check both the state and the ref to be extra safe
      if (isCreatingNewConversation || isCreatingNewConversationRef.current) {
        console.log(
          'Skipping loadLatestConversation because we are creating a new conversation',
        );
        setIsLoadingConversations(false);
        return null; // Explicitly return null to indicate no conversation was loaded
      }

      // Only load conversation if we're in the right mode
      if (
        uiMode !== AIAssistantUIMode.SMART_CHAT &&
        (!isFromCode || uiMode !== AIAssistantUIMode.INSIGHT_CHAT)
      ) {
        setIsLoadingConversations(false);
        return;
      }

      console.log(`Loading latest conversation (isFromCode: ${isFromCode})`);
      const latestConversation = await window.electronAPI.getLatestConversation(isFromCode);

      if (
        latestConversation &&
        latestConversation.messages &&
        latestConversation.messages.length > 0
      ) {
        console.log(`Found conversation - ID: ${latestConversation.id}`);
        console.log(`Title: ${latestConversation.title || 'Untitled'}`);
        console.log(`Message count: ${latestConversation.messages.length}`);

        // Force refresh conversations list to ensure we have the latest data
        if (isConversationMenuOpen) {
          loadRecentConversations();
        } else {
          // Still update the conversations array with this conversation
          // to ensure the title is available for the dropdown button
          setConversations((prevConversations) => {
            // Check if conversation already exists in our list
            const existingIndex = prevConversations.findIndex(
              (c) => c.id === latestConversation.id,
            );

            if (existingIndex >= 0) {
              // Update existing conversation
              const updatedConversations = [...prevConversations];
              updatedConversations[existingIndex] = latestConversation;
              return updatedConversations;
            } else {
              // Add at the beginning
              return [latestConversation, ...prevConversations];
            }
          });
        }

        // Set conversation data
        setMessages(latestConversation.messages);
        setCurrentConversationId(latestConversation.id);

        // If there's a title, we can use it in the UI
        console.log(
          `Loaded conversation: ${latestConversation.id} - ${latestConversation.title || 'Untitled'}`,
        );

        if (isFromCode && latestConversation.sourceCode) {
          setCode(latestConversation.sourceCode);

          // If it has insight (assistant message), mark as complete
          const hasInsight = latestConversation.messages.some(
            (m) => m.role === 'assistant',
          );
          if (hasInsight) {
            const insightMessage = latestConversation.messages.find(
              (m) => m.role === 'assistant',
            );
            if (insightMessage) {
              setInsight(insightMessage.content);
              setIsComplete(true);
            }
          }

          // Set the appropriate UI mode based on the initialMode
          if (latestConversation.initialMode) {
            // Try to restore the original mode if possible
            try {
              const savedMode =
                latestConversation.initialMode as AIAssistantUIMode;
              setUIMode(savedMode);
            } catch (e) {
              console.error('Could not restore UI mode from conversation:', e);
            }
          }
        }

        // Ensure we update the dropdown button text immediately
        return latestConversation;
      } else {
        console.log('No conversation found or empty conversation');

        // If no conversation found, create a default welcome message
        if (uiMode === AIAssistantUIMode.SMART_CHAT) {
          setMessages([
            {
              role: 'assistant',
              content: firstAssistantMsg,
            },
          ]);
          setCurrentConversationId(null);

          // Also ensure that code and insight are cleared for a clean slate
          setCode('');
          setInsight('');
          setIsComplete(false);
        } else if (uiMode === AIAssistantUIMode.INSIGHT_CHAT && isFromCode) {
          // For INSIGHT_CHAT mode with no previous code conversation,
          // if we have code in the state, we should keep it and just ensure
          // there's a message for it
          if (code && code.trim()) {
            setMessages([{ role: 'user', content: code }]);
          } else {
            // Switch to SMART_CHAT if no code is available
            setUIMode(AIAssistantUIMode.SMART_CHAT);
            setMessages([
              {
                role: 'assistant',
                content: firstAssistantMsg,
              },
            ]);
          }
        }
        return null;
      }
    } catch (error) {
      console.error('Error loading latest conversation:', error);

      // Fall back to default welcome message
      if (uiMode === AIAssistantUIMode.SMART_CHAT) {
        setMessages([
          {
            role: 'assistant',
            content: firstAssistantMsg,
          },
        ]);
        setCurrentConversationId(null);
      }
      return null;
    } finally {
      setIsLoadingConversations(false);
    }
  };

  // Utility function to sync conversation details
  const syncConversationWithTitle = async (conversationId: string) => {
    if (
      !conversationId ||
      !window.electronAPI ||
      !window.electronAPI.getConversation
    ) {
      console.warn(
        `Cannot sync conversation: invalid ID or API not available. ID: ${conversationId}`,
      );
      return;
    }

    try {
      console.log(
        `[SYNC] Fetching details for conversation: ${conversationId}`,
      );
      const conversation = await window.electronAPI.getConversation(
        conversationId,
      );

      if (!conversation) {
        console.warn(
          `[SYNC] Failed to get conversation details: ${conversationId}`,
        );
        return;
      }

      console.log(
        `[SYNC] Got conversation: ${conversation.id}, title: ${conversation.title || 'Untitled'}`,
      );

      // CRITICAL FIX: Force a redraw by setting a temporary value and then the real one
      // This fixes React's optimization that might skip updates when setting the same value
      setCurrentConversationId(null);

      // Set timeout to ensure React processes the null value first
      setTimeout(() => {
        // Now set the real conversation ID
        setCurrentConversationId(conversation.id);
        console.log(
          `[SYNC] Force updated currentConversationId to: ${conversation.id}`,
        );

        // Update conversations list
        setConversations((prevConversations) => {
          // First, check if this conversation already exists in our list
          const exists = prevConversations.some(
            (c) => c.id === conversation.id,
          );

          // Log detailed information
          console.log(
            `[SYNC] Conversation ${conversation.id} exists in list: ${exists}`,
          );
          console.log(
            `[SYNC] Conversation title: ${conversation.title || 'Untitled'}`,
          );

          if (exists) {
            // Replace the existing conversation
            return prevConversations.map((c) =>
              c.id === conversation.id ? conversation : c,
            );
          } else {
            // Add it to the beginning
            return [conversation, ...prevConversations];
          }
        });
      }, 10);

      return conversation;
    } catch (error) {
      console.error(
        `[SYNC] Error syncing conversation ${conversationId}:`,
        error,
      );
    }
  };

  // Handler for finding conversation by code content
  // This is used when restoring a window with the same code content
  const handleFindConversationByCode = async (
    _event: any,
    codeContent: string,
  ) => {
    console.log(
      `Finding conversation for code: ${codeContent.substring(0, 50)}...`,
    );
    let found = false;

    try {
      // Instead of using searchConversations, we'll use a different approach
      // First load recent conversations and then filter them locally
      if (
        window.electronAPI &&
        window.electronAPI.getConversations
      ) {
        // Get most recent code-based conversations
        const recentConversations = await window.electronAPI.getConversations({
          isFromCode: true,
          limit: 20,
        });

        // Now find any with matching code
        const matchingConversation = recentConversations.find(
          (c) =>
            c.sourceCode &&
            c.sourceCode.includes(codeContent.substring(0, 100)),
        );

        if (matchingConversation) {
          console.log(
            `Found matching conversation: ${matchingConversation.id}, title: ${matchingConversation.title || 'Untitled'}`,
          );

          // Get full conversation with messages
          if (window.electronAPI.getConversation) {
            const fullConversation = await window.electronAPI.getConversation(matchingConversation.id);

            if (fullConversation) {
              console.log(
                `Loaded full conversation: ${fullConversation.id}, messages: ${fullConversation.messages?.length || 0}`,
              );

              // Reset UI state first to force UI update
              setCurrentConversationId(null);

              // Set conversation data after a slight delay
              setTimeout(() => {
                // Set conversation data
                setMessages(fullConversation.messages || []);
                setCurrentConversationId(fullConversation.id);

                // If it has source code, set it
                if (fullConversation.sourceCode) {
                  setCode(fullConversation.sourceCode);
                }

                // For insight-based conversations, set insight content
                const insightMessage = fullConversation.messages.find(
                  (m: any) => m.role === 'assistant' && m.content.length > 100,
                );

                if (insightMessage) {
                  setInsight(insightMessage.content);
                  setIsComplete(true);
                }

                // Make sure this conversation is in our list
                setConversations((prevConversations) => {
                  // Check if already exists
                  const exists = prevConversations.some(
                    (c) => c.id === fullConversation.id,
                  );

                  if (!exists) {
                    return [fullConversation, ...prevConversations];
                  }

                  // Replace existing conversation with updated one
                  return prevConversations.map((c) =>
                    c.id === fullConversation.id ? fullConversation : c,
                  );
                });

                // Set UI mode to INSIGHT_CHAT for consistency
                setUIMode(AIAssistantUIMode.INSIGHT_CHAT);

                console.log(
                  `Successfully restored conversation: ${fullConversation.title || 'Untitled'}`,
                );
              }, 50);

              found = true;
            }
          }
        } else {
          console.log('No matching conversation found in recent conversations');
        }
      }
    } catch (error) {
      console.error('Error finding conversation by code:', error);
    }

    // Send result back to main process
    try {
      if ((window as any).ipcRenderer) {
        (window as any).ipcRenderer.send('find-conversation-result', found);
      } else {
        const { ipcRenderer } = require('electron');
        ipcRenderer.send('find-conversation-result', found);
      }
    } catch (e) {
      console.error('Failed to send find-conversation-result', e);
    }

    console.log(`Find conversation result: ${found ? 'found' : 'not found'}`);
    return found;
  };

  // Handler for chat response
  const handleChatResponse = async (_event: any, responseText: string) => {
    // Add the assistant's response to the messages
    setMessages((prev) => [
      ...prev,
      { role: 'assistant', content: responseText },
    ]);
    setIsLoading(false);

    // If we have a conversation ID, fetch the updated conversation to get the latest title
    if (currentConversationId) {
      console.log(
        `Chat response received for conversation ${currentConversationId}`,
      );

      // Use our sync function for consistent behavior
      setTimeout(() => {
        syncConversationWithTitle(currentConversationId);
      }, 200);
    } else {
      console.log('No conversation ID yet, will load recent conversations');

      // If we don't have a conversation ID yet, wait a moment and then
      // try to load recent conversations to capture any newly created ones
      setTimeout(() => {
        loadRecentConversations();
      }, 500);
    }
  };

  // Handler for conversation saved notification
  const handleConversationSaved = async (
    _event: any,
    data: { conversationId: string },
  ) => {
    if (data && data.conversationId) {
      console.log(`Conversation saved with ID: ${data.conversationId}`);

      // Briefly set to null to force UI refresh when it's set again
      setCurrentConversationId(null);

      // Use our synchronization function to ensure consistent behavior
      setTimeout(() => {
        syncConversationWithTitle(data.conversationId);
      }, 200);

      // Also refresh the conversation list if the menu is open
      if (isConversationMenuOpen) {
        loadRecentConversations();
      }
    }
  };

  // Function to switch to a specific conversation
  const switchToConversation = async (conversationId: string) => {
    try {
      setIsLoadingConversations(true);
      const conversation = await window.electronAPI.getConversation(
        conversationId,
      );

      if (conversation) {
        // Update state with the conversation data
        setMessages(conversation.messages);
        setCurrentConversationId(conversation.id);

        // Force focus on input after a short delay to ensure UI is updated
        setTimeout(() => {
          if (inputRef.current) {
            inputRef.current.focus();
          }
        }, 150);

        // If it's a code-based conversation, also load the code and insight
        if (conversation.isFromCode && conversation.sourceCode) {
          setCode(conversation.sourceCode);

          // Find the insight message (first assistant message)
          const insightMessage = conversation.messages.find(
            (m) => m.role === 'assistant',
          );
          if (insightMessage) {
            setInsight(insightMessage.content);
            setIsComplete(true);
          }

          // Set the appropriate UI mode based on the initialMode
          if (conversation.initialMode === AIAssistantUIMode.INSIGHT_SPLIT) {
            setUIMode(AIAssistantUIMode.INSIGHT_SPLIT);
          } else {
            setUIMode(AIAssistantUIMode.INSIGHT_CHAT);
          }
        } else {
          // For non-code conversations, switch to SMART_CHAT mode
          setUIMode(AIAssistantUIMode.SMART_CHAT);
        }

        // Close the menu
        setIsConversationMenuOpen(false);
      }
    } catch (error) {
      console.error(
        `Error switching to conversation ${conversationId}:`,
        error,
      );
    } finally {
      setIsLoadingConversations(false);
    }
  };

  // Function to start a new conversation
  // Track if we're creating a new conversation to avoid loading latest conversation
  const [isCreatingNewConversation, setIsCreatingNewConversation] =
    useState(false);

  // A separate reference to track if we're actively creating a new conversation
  // This needs to persist across renders, unlike the state variable
  const isCreatingNewConversationRef = useRef(false);

  const startNewConversation = () => {
    // Set both the state and ref to indicate we're creating a new conversation
    // The ref will be checked synchronously by other functions
    setIsCreatingNewConversation(true);
    isCreatingNewConversationRef.current = true;

    // Clear current conversation state
    console.log('Starting a NEW conversation - preventing auto-load');
    setCurrentConversationId(null);

    // Always switch to SMART_CHAT mode for new conversations
    // This ensures consistent behavior regardless of the current mode
    const wasInInsightMode =
      uiMode === AIAssistantUIMode.INSIGHT_CHAT ||
      uiMode === AIAssistantUIMode.SELECTION_CHAT ||
      uiMode === AIAssistantUIMode.INSIGHT_SPLIT;

    // Force focus on input after a short delay to ensure UI is updated
    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus();
      }
    }, 100);

    // Clear any previous code and insight content
    if (wasInInsightMode) {
      setCode('');
      setInsight('');
      setIsComplete(false);
    }

    // We need to block the automatic load that happens on mode change
    // So we'll set the mode and messages together to ensure consistency

    // Set the welcome message first to ensure it's available when mode changes
    setMessages([
      {
        role: 'assistant',
        content: firstAssistantMsg,
      },
    ]);

    // Always set to SMART_CHAT mode
    setUIMode(AIAssistantUIMode.SMART_CHAT);

    // Force a refresh of the conversations list for the dropdown
    // But don't reset our creating flag until much later
    setTimeout(() => {
      if (isCreatingNewConversationRef.current) {
        loadRecentConversations();

        // Reinforce our new message to prevent race conditions
        setMessages([
          {
            role: 'assistant',
            content: firstAssistantMsg,
          },
        ]);

        console.log('Still waiting before allowing auto-load again...');
      }
    }, 300);

    // Keep the protection active for a longer period
    // This ensures any delayed effects have completed
    setTimeout(() => {
      console.log('Now allowing auto-load again');
      setIsCreatingNewConversation(false);
      isCreatingNewConversationRef.current = false;
    }, 2000); // Much longer delay to ensure we catch all effects

    // Close the menu
    setIsConversationMenuOpen(false);
  };

  // Load the latest conversation when opening the app in SMART_CHAT mode
  useEffect(() => {
    const loadConversation = async () => {
      // Skip loading if we're currently creating a new conversation (check both state and ref)
      if (isCreatingNewConversation || isCreatingNewConversationRef.current) {
        console.log(
          'Skipping uiMode-triggered conversation load because we are creating a new conversation',
        );
        return;
      }

      // Also protect against unwanted loading right after creating a new conversation
      // by checking if messagesRef contains just the welcome message
      if (
        messagesRef.current.length === 1 &&
        messagesRef.current[0].role === 'assistant' &&
        messagesRef.current[0].content === firstAssistantMsg
      ) {
        console.log(
          'Skipping load because we already have a welcome message - likely a new conversation',
        );
        return;
      }

      if (uiMode === AIAssistantUIMode.SMART_CHAT) {
        const conversation = await loadLatestConversation(false);

        // Immediately update our conversations list with this conversation
        if (conversation) {
          console.log(
            `Initial load - updating conversations with: ${conversation.title}`,
          );
          setConversations((prev) => {
            // Check if conversation already exists in the list
            const exists = prev.some((c) => c.id === conversation.id);
            if (exists) {
              // Replace existing conversation
              return prev.map((c) =>
                c.id === conversation.id ? conversation : c,
              );
            } else {
              // Add new conversation to the beginning
              return [conversation, ...prev];
            }
          });
        }
      } else if (uiMode === AIAssistantUIMode.INSIGHT_CHAT && !code) {
        // If in insight chat mode but no code is set, try to load the latest code-based conversation
        const conversation = await loadLatestConversation(true);

        // Immediately update our conversations list with this conversation
        if (conversation) {
          console.log(
            `Initial code load - updating conversations with: ${conversation.title}`,
          );
          setConversations((prev) => {
            // Check if conversation already exists in the list
            const exists = prev.some((c) => c.id === conversation.id);
            if (exists) {
              // Replace existing conversation
              return prev.map((c) =>
                c.id === conversation.id ? conversation : c,
              );
            } else {
              // Add new conversation to the beginning
              return [conversation, ...prev];
            }
          });
        }
      }
    };

    loadConversation();
  }, [uiMode, isCreatingNewConversation]);

  // Refresh conversations list when currentConversationId changes
  useEffect(() => {
    // If we have a conversation ID AND we're not actively creating a new conversation
    if (currentConversationId && !isCreatingNewConversationRef.current) {
      // Even if the menu is not open, fetch the conversation to update the title
      const fetchConversation = async () => {
        try {
          console.log(
            `Fetching conversation details for ID: ${currentConversationId}`,
          );

          // Double-check we're not creating a new conversation to prevent race conditions
          if (isCreatingNewConversationRef.current) {
            console.log(
              'Cancelled fetch because we are now creating a new conversation',
            );
            return;
          }

          const conversation = await window.electronAPI.getConversation(currentConversationId);

          if (conversation && !isCreatingNewConversationRef.current) {
            console.log(
              `Got conversation details for title: ${conversation.title || 'Untitled'}`,
            );

            // Update our local conversations list
            setConversations((prev) => {
              // Check if conversation already exists in the list
              const exists = prev.some((c) => c.id === conversation.id);
              if (exists) {
                // Replace existing conversation
                return prev.map((c) =>
                  c.id === conversation.id ? conversation : c,
                );
              } else {
                // Add new conversation to the beginning
                return [conversation, ...prev];
              }
            });
          }
        } catch (error) {
          console.error(
            `Error fetching conversation details for ${currentConversationId}:`,
            error,
          );
        }
      };

      fetchConversation();

      // Also refresh the full list if menu is open
      if (isConversationMenuOpen) {
        loadRecentConversations();
      }
    }
  }, [currentConversationId]);

  // Function to load recent conversations (for conversation menu)
  const loadRecentConversations = async () => {
    try {
      setIsLoadingConversations(true);
      const recentConversations = await window.electronAPI.getConversations({
        take: 10,
        orderBy: { updatedAt: 'desc' },
      });
      setConversations(recentConversations);
    } catch (error) {
      console.error('Error loading recent conversations:', error);
    } finally {
      setIsLoadingConversations(false);
    }
  };

  // Handle clicks outside the conversation menu to close it
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        conversationMenuRef.current &&
        !conversationMenuRef.current.contains(event.target as Node) &&
        isConversationMenuOpen
      ) {
        setIsConversationMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isConversationMenuOpen]);

  return {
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
  };
};
