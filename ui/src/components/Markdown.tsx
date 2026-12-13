import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';

interface MarkdownProps {
  content: string;
  className?: string;
}

function slugifyHeading(children: React.ReactNode): string {
  const text = React.Children.toArray(children)
    .map(c => (typeof c === 'string' || typeof c === 'number' ? String(c) : ''))
    .join('');
  return text.toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-');
}

export const Markdown: React.FC<MarkdownProps> = React.memo(({ content, className = '' }) => {
  return (
    <div className={`markdown-body ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { plainText: ['text', 'txt', 'plaintext'], aliases: { javascript: ['jsx'], typescript: ['tsx'] } }]]}
        components={{
          h1: ({ children }) => <h1 id={slugifyHeading(children)}>{children}</h1>,
          h2: ({ children }) => <h2 id={slugifyHeading(children)}>{children}</h2>,
          h3: ({ children }) => <h3 id={slugifyHeading(children)}>{children}</h3>,
          h4: ({ children }) => <h4 id={slugifyHeading(children)}>{children}</h4>,
          table: ({ children }) => (
            <div className="max-w-full overflow-x-auto" role="region" aria-label="Table" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
          a: ({ href, children }) =>
            href?.startsWith('#') ? (
              <a href={href}>{children}</a>
            ) : (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
Markdown.displayName = 'Markdown';

export function isMarkdownFile(name: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(name || '');
}
