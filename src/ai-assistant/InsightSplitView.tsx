/**
 * The split view: the selected code above, its insight below.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { SURFACE } from '../ui-tokens';
import { styles } from './styles';
import type { useMarkdownRenderer } from './use-markdown-renderer';

type Props = ReturnType<typeof useMarkdownRenderer> & {
  code: string;
  inputLanguage: string;
  insight: string;
  insightRef: React.RefObject<HTMLDivElement>;
  isLoading: boolean;
};

export const InsightSplitView = ({
  code,
  insight,
  isLoading,
  insightRef,
  inputLanguage,
  renderMarkdown,
}: Props) => {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: 'calc(100vh - 60px)', // Full height minus header
        overflow: 'hidden',
      }}
    >
      {/* Code section */}
      <div
        style={{
          ...styles.codeSection,
          height: 'auto',
          maxHeight: '40%',
          minHeight: '100px',
          flexShrink: 0,
        }}
      >
        {/* @ts-ignore */}
        <SyntaxHighlighter
          language={inputLanguage}
          style={vscDarkPlus as any}
          customStyle={{
            background: SURFACE.list,
            marginTop: 0,
            borderRadius: '4px',
            fontSize: '14px',
            lineHeight: '1.5',
            height: 'auto',
          }}
          showLineNumbers={true}
          wrapLines={true}
        >
          {code || '// Waiting for code...'}
        </SyntaxHighlighter>
      </div>

      <div style={styles.divider}></div>

      {/* Insight section - Takes all remaining space */}
      <div
        style={{
          ...styles.insightSection,
          flex: 1, // Take all remaining space
          overflow: 'auto',
          display: 'flex', // Use flex layout
          flexDirection: 'column',
          minHeight: '60%', // At least 60% of the space
        }}
        ref={insightRef}
      >
        <div style={styles.insight}>
          {/* Use the memoized renderer function for INSIGHT_SPLIT mode too */}
          {renderMarkdown(insight.replace(/^LANGUAGE:\s*\w+\s*\n*/i, ''))}

          {isLoading && (
            <div style={styles.loading}>
              <span>[Generating</span>
              <span style={styles.loadingIndicator}>▋</span>
              <span>]</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
