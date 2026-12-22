/**
 * Renders a message as Markdown, with highlighted code blocks. The function
 * is made once and stays the same between renders.
 *
 * Split out of AIAssistantApp (src/ai-assistant-ui.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import * as React from 'react';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import remarkGfm from 'remark-gfm';
import { LINE } from '../ui-tokens';
import { firstAssistantMsg } from './constants';

export const useMarkdownRenderer = () => {
  // Optimized markdown rendering with memoization for performance
  const renderMarkdown = React.useMemo(() => {
    const renderer = (content: string) => {
      // Fast path for simple welcome message in SMART_CHAT mode
      if (content === firstAssistantMsg) {
        return (
          <p style={{ marginTop: '0.5em', marginBottom: '0.5em' }}>{content}</p>
        );
      }

      // Regular markdown rendering for other content
      return (
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            code({ node, inline, className, children, ...props }) {
              const match = /language-(\w+)/.exec(className || '');
              return !inline && match ? (
                <SyntaxHighlighter
                  language={match[1]}
                  style={vscDarkPlus as any}
                  PreTag="div"
                  {...props}
                >
                  {String(children).replace(/\n$/, '')}
                </SyntaxHighlighter>
              ) : (
                <code className={className} {...props}>
                  {children}
                </code>
              );
            },
            // Style other markdown elements
            p: ({ children }) => (
              <p style={{ marginTop: '0.5em', marginBottom: '0.5em' }}>
                {children}
              </p>
            ),
            ul: ({ children }) => (
              <ul style={{ paddingLeft: '20px' }}>{children}</ul>
            ),
            ol: ({ children }) => (
              <ol style={{ paddingLeft: '20px' }}>{children}</ol>
            ),
            li: ({ children }) => (
              <li style={{ margin: '0.2em 0' }}>{children}</li>
            ),
            h1: ({ children }) => (
              <h1
                style={{
                  fontSize: '1.5em',
                  marginTop: '0.8em',
                  marginBottom: '0.5em',
                }}
              >
                {children}
              </h1>
            ),
            h2: ({ children }) => (
              <h2
                style={{
                  fontSize: '1.3em',
                  marginTop: '0.8em',
                  marginBottom: '0.5em',
                }}
              >
                {children}
              </h2>
            ),
            h3: ({ children }) => (
              <h3
                style={{
                  fontSize: '1.1em',
                  marginTop: '0.8em',
                  marginBottom: '0.5em',
                }}
              >
                {children}
              </h3>
            ),
            blockquote: ({ children }) => (
              <blockquote
                style={{
                  borderLeft: `4px solid ${LINE.default}`,
                  paddingLeft: '10px',
                  margin: '0.5em 0',
                }}
              >
                {children}
              </blockquote>
            ),
          }}
        >
          {content}
        </ReactMarkdown>
      );
    };

    return renderer;
  }, []);

  return {
    renderMarkdown,
  };
};
