/**
 * The bar under the header: a chat error, or the Accessibility hint.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { ACCENT, STATE } from '../ui-tokens';
import { styles } from './styles';

type Props = {
  notice: { kind: 'error' | 'accessibility-hint'; text: string };
  setNotice: (notice: null) => void;
};

export const NoticeBar = ({
  notice,
  setNotice,
}: Props) => {
  return (
    <div
      style={{
        margin: '8px 12px 0',
        padding: '8px 10px',
        borderRadius: '4px',
        fontSize: '13px',
        lineHeight: '1.4',
        display: 'flex',
        gap: '8px',
        alignItems: 'flex-start',
        ...(notice.kind === 'error'
          ? {
              backgroundColor: 'rgba(239, 138, 115, 0.1)', // STATE.danger
              border: `1px solid ${STATE.danger.line}`,
              color: STATE.danger.text,
            }
          : {
              backgroundColor: ACCENT.wash,
              border: `1px solid ${ACCENT.washLine}`,
              color: ACCENT.soft,
            }),
      }}
    >
      <span style={{ flex: 1 }}>{notice.text}</span>
      {notice.kind === 'accessibility-hint' &&
        window.electronAPI?.requestAccessibilityAccess && (
          <button
            style={{ ...styles.sendButton, padding: '2px 8px', fontSize: '12px' }}
            onClick={() => window.electronAPI.requestAccessibilityAccess()}
          >
            Open settings
          </button>
        )}
      <button
        style={{ ...styles.closeButton, fontSize: '12px' }}
        onClick={() => setNotice(null)}
        title="Dismiss"
      >
        ✕
      </button>
    </div>
  );
};
