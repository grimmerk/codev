/**
 * Message and conversation shapes of the AI assistant window.
 *
 * Split out of src/ai-assistant-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, box 2). The code below is unchanged.
 */

// Define types for conversation structures
export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: Date;
  conversationId?: string; // Reference to parent conversation
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  sourceCode?: string;
  codeLanguage?: string;
  isFromCode: boolean;
  initialMode: string;
  messages: Message[];
}
