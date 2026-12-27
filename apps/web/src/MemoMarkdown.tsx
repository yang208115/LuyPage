import { Fragment, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { parseMarkdown, type InlineToken, type MarkdownBlock } from './memo-markdown';
import { cn } from '@/lib/utils';

function renderInline(tokens: InlineToken[], prefix: string): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${prefix}-${index}`;
    switch (token.type) {
      case 'text':
        return <Fragment key={key}>{token.text}</Fragment>;
      case 'code':
        return <code key={key}>{token.text}</code>;
      case 'strong':
        return <strong key={key}>{renderInline(token.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(token.children, key)}</em>;
      case 'del':
        return <del key={key}>{renderInline(token.children, key)}</del>;
      case 'link':
        return (
          <a key={key} href={token.href} target="_blank" rel="noopener noreferrer">
            {token.text}
          </a>
        );
    }
  });
}

function renderBlock(block: MarkdownBlock, index: number): ReactNode {
  const key = `b-${index}`;
  switch (block.type) {
    case 'heading': {
      const content = renderInline(block.tokens, key);
      if (block.level === 1) return <h1 key={key}>{content}</h1>;
      if (block.level === 2) return <h2 key={key}>{content}</h2>;
      if (block.level === 3) return <h3 key={key}>{content}</h3>;
      if (block.level === 4) return <h4 key={key}>{content}</h4>;
      if (block.level === 5) return <h5 key={key}>{content}</h5>;
      return <h6 key={key}>{content}</h6>;
    }
    case 'paragraph':
      return (
        <p key={key}>
          {block.lines.map((line, lineIndex) => (
            <Fragment key={`${key}-l-${lineIndex}`}>
              {lineIndex > 0 && <br />}
              {renderInline(line, `${key}-l-${lineIndex}`)}
            </Fragment>
          ))}
        </p>
      );
    case 'code':
      return (
        <pre key={key} data-language={block.language || undefined}>
          <code>{block.text}</code>
        </pre>
      );
    case 'blockquote':
      return <blockquote key={key}>{block.blocks.map((nested, i) => renderBlock(nested, i))}</blockquote>;
    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      const hasTask = block.items.some(item => item.checked !== undefined);
      return (
        <ListTag key={key} className={hasTask ? 'memo-task-list' : undefined}>
          {block.items.map((item, itemIndex) => (
            <li key={`${key}-i-${itemIndex}`} className={item.checked !== undefined ? 'memo-task-item' : undefined}>
              {item.checked !== undefined && (
                <span
                  aria-hidden="true"
                  className={cn('memo-task-box', item.checked && 'is-checked')}
                >
                  {item.checked && <Check className="size-3" strokeWidth={2.6} />}
                </span>
              )}
              <span className={cn(item.checked && 'line-through opacity-70')}>
                {renderInline(item.tokens, `${key}-i-${itemIndex}`)}
              </span>
            </li>
          ))}
        </ListTag>
      );
    }
    case 'hr':
      return <hr key={key} />;
  }
}

export function MemoMarkdown({ content, className }: { content: string; className?: string }) {
  const blocks = parseMarkdown(content);
  if (!blocks.length) {
    return <p className={cn('text-sm text-muted-foreground', className)}>暂无正文内容</p>;
  }
  return <div className={cn('memo-markdown', className)}>{blocks.map(renderBlock)}</div>;
}
