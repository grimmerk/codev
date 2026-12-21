/**
 * Inline style objects of the AI assistant window.
 *
 * Split out of src/ai-assistant-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, box 2). The code below is unchanged.
 */
import { ACCENT, FONT, LINE, RADIUS, SURFACE, TEXT } from '../ui-tokens';

const SYSTEM_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

// Styles for the AI Assistant UI
export const styles = {
  // Tokens from ui-tokens.ts (was its own palette: #2d2d2d / #f8f8f2 /
  // #a8a8a8 and two near-identical bubble greys).
  container: {
    display: 'flex',
    flexDirection: 'column' as 'column',
    height: '100vh',
    width: '100vw',
    backgroundColor: SURFACE.base,
    color: TEXT.primary,
    fontFamily: SYSTEM_FONT,
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '10px 15px',
    backgroundColor: SURFACE.panel,
    borderBottom: `1px solid ${LINE.subtle}`,
  },
  title: {
    margin: 0,
    fontSize: FONT.display,
    fontWeight: 'bold' as 'bold',
  },
  closeButton: {
    background: 'none',
    border: 'none',
    color: TEXT.primary,
    fontSize: FONT.display,
    cursor: 'pointer',
    padding: '0 5px',
  },
  codeSection: {
    padding: '15px',
    borderBottom: `1px solid ${LINE.subtle}`,
    maxHeight: '55%', // Dramatically increased from 35% to 55% for better code visibility
    overflow: 'auto',
  },
  divider: {
    height: '1px',
    backgroundColor: LINE.subtle,
    margin: '0 15px',
  },
  insightSection: {
    padding: '15px',
    flex: 1, // Takes all available space
    height: 'calc(100% - 120px)', // Specifically add height calculation to use all remaining space
    overflow: 'auto',
    position: 'relative' as 'relative',
  },
  insight: {
    margin: 0,
    lineHeight: '1.5',
    color: TEXT.primary,
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    fontSize: FONT.lg,
  },
  loading: {
    display: 'flex',
    alignItems: 'center',
    color: TEXT.secondary,
  },
  loadingIndicator: {
    display: 'inline-block',
    width: '8px',
    height: '16px',
    backgroundColor: TEXT.secondary,
    marginLeft: '5px',
    animation: 'blink 1s step-end infinite',
  },
  // Chat interface styles
  chatContainer: {
    display: 'flex',
    flexDirection: 'column' as 'column',
    height: 'calc(100% - 60px)', // Adjust for header
    backgroundColor: SURFACE.panel,
    flex: 1,
  },
  chatInputContainer: {
    borderTop: `1px solid ${LINE.subtle}`,
    padding: '15px',
    position: 'sticky' as 'sticky',
    bottom: 0,
    backgroundColor: SURFACE.panel,
    zIndex: 10,
    width: '100%',
    boxSizing: 'border-box' as 'border-box',
    marginTop: '10px',
  },
  chatInput: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
  },
  textInput: {
    flex: 1,
    backgroundColor: SURFACE.field,
    border: `1px solid ${LINE.default}`,
    borderRadius: RADIUS.control,
    color: TEXT.primary,
    padding: '10px',
    fontSize: FONT.lg,
    outline: 'none',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    resize: 'none' as 'none',
    minHeight: '24px',
    maxHeight: '150px',
    overflow: 'auto',
  },
  sendButton: {
    backgroundColor: ACCENT.base,
    border: 'none',
    borderRadius: RADIUS.control,
    color: TEXT.onAccent,
    fontWeight: 600,
    marginLeft: '10px',
    padding: '10px 15px',
    cursor: 'pointer',
    fontSize: FONT.lg,
    whiteSpace: 'nowrap' as 'nowrap',
  },
  // Spread over sendButton while there is nothing to send or a reply runs.
  sendButtonDisabled: {
    backgroundColor: SURFACE.control,
    color: TEXT.disabled,
    cursor: 'default',
  },
  chatMessages: {
    padding: '15px 15px 20px 15px', // Added more padding at bottom
    flex: 1,
    overflow: 'auto',
    display: 'flex',
    flexDirection: 'column' as 'column',
    marginBottom: '10px', // Add margin to ensure content isn't cut off
  },
  messageContainer: {
    marginBottom: '15px',
    display: 'flex',
    flexDirection: 'column' as 'column',
    maxWidth: '100%',
  },
  userMessage: {
    alignSelf: 'flex-end' as 'flex-end',
    backgroundColor: SURFACE.hover,
    color: TEXT.primary,
    padding: '8px 12px',
    borderRadius: '12px 12px 0 12px',
    maxWidth: '90%',
    width: 'fit-content' as 'fit-content',
    marginBottom: '5px',
    wordBreak: 'break-word' as 'break-word',
  },
  assistantMessage: {
    alignSelf: 'flex-start' as 'flex-start',
    backgroundColor: SURFACE.raised,
    border: `1px solid ${LINE.subtle}`,
    color: TEXT.primary,
    padding: '8px 12px',
    borderRadius: '12px 12px 12px 0',
    maxWidth: '98%', // Slightly smaller to ensure no content is cut off at the edge
    width: 'fit-content' as 'fit-content',
    marginBottom: '5px',
    wordBreak: 'break-word' as 'break-word',
    overflow: 'hidden' as 'hidden',
  },
  messageSender: {
    fontSize: FONT.md,
    color: TEXT.secondary,
    marginBottom: '5px',
  },
  // Conversation selection dropdown and menu styles
  conversationSelector: {
    display: 'flex',
    alignItems: 'center',
    marginRight: '10px',
    position: 'relative' as 'relative',
  },
  conversationButton: {
    backgroundColor: SURFACE.control,
    border: `1px solid ${LINE.default}`,
    borderRadius: RADIUS.control,
    color: TEXT.body,
    padding: '5px 10px',
    cursor: 'pointer',
    fontSize: FONT.heading,
    display: 'flex',
    alignItems: 'center',
  },
  conversationMenu: {
    position: 'absolute' as 'absolute',
    top: '30px',
    right: '0',
    backgroundColor: SURFACE.panel,
    border: `1px solid ${LINE.default}`,
    borderRadius: RADIUS.control,
    zIndex: 100,
    width: '280px',
    maxHeight: '400px',
    overflow: 'auto',
    boxShadow: '0 4px 8px rgba(0, 0, 0, 0.3)',
  },
  conversationMenuItem: {
    padding: '8px 12px',
    borderBottom: `1px solid ${LINE.subtle}`,
    cursor: 'pointer',
    fontSize: FONT.heading,
    transition: 'background-color 0.2s',
    display: 'flex',
    flexDirection: 'column' as 'column',
  },
  conversationMenuItemHover: {
    backgroundColor: SURFACE.hover,
  },
  conversationMenuTitle: {
    fontSize: FONT.heading,
    fontWeight: 'bold' as 'bold',
    marginBottom: '3px',
    overflow: 'hidden' as 'hidden',
    textOverflow: 'ellipsis' as 'ellipsis',
    whiteSpace: 'nowrap' as 'nowrap',
  },
  conversationMenuDate: {
    fontSize: FONT.sm,
    color: TEXT.muted, // TEXT.secondary is 4.35:1 on the hovered item,
  },
  conversationMenuCreate: {
    padding: '10px 12px',
    fontWeight: 'bold' as 'bold',
    backgroundColor: SURFACE.control,
    textAlign: 'center' as 'center',
  },
  conversationLoading: {
    padding: '10px 12px',
    textAlign: 'center' as 'center',
    color: TEXT.secondary,
    fontSize: FONT.heading,
  },
};
