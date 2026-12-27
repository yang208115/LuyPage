export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: InlineToken[] }
  | { type: 'em'; children: InlineToken[] }
  | { type: 'del'; children: InlineToken[] }
  | { type: 'link'; href: string; text: string };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; tokens: InlineToken[] }
  | { type: 'paragraph'; lines: InlineToken[][] }
  | { type: 'code'; language: string; text: string }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | { type: 'list'; ordered: boolean; items: { checked?: boolean; tokens: InlineToken[] }[] }
  | { type: 'hr' };

export function safeMarkdownHref(raw: string): string | null {
  const value = raw.trim();
  if (!value || /[\u0000-\u001F\u007F\s]/u.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function pushText(tokens: InlineToken[], text: string) {
  if (!text) return;
  const last = tokens.at(-1);
  if (last?.type === 'text') last.text += text;
  else tokens.push({ type: 'text', text });
}

export function parseInline(text: string, depth = 0): InlineToken[] {
  const tokens: InlineToken[] = [];
  if (depth > 4) {
    pushText(tokens, text);
    return tokens;
  }
  let index = 0;
  while (index < text.length) {
    const ch = text[index]!;

    // Escaped punctuation
    if (ch === '\\' && index + 1 < text.length && /[\\`*_{}[\]()#+\-.!~>]/.test(text[index + 1]!)) {
      pushText(tokens, text[index + 1]!);
      index += 2;
      continue;
    }

    // Inline code
    if (ch === '`') {
      const end = text.indexOf('`', index + 1);
      if (end > index + 1) {
        tokens.push({ type: 'code', text: text.slice(index + 1, end) });
        index = end + 1;
        continue;
      }
    }

    // Link: [label](url)
    if (ch === '[') {
      const closeBracket = text.indexOf(']', index + 1);
      if (closeBracket > index + 1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(index + 1, closeBracket);
          const rawHref = text.slice(closeBracket + 2, closeParen);
          const href = safeMarkdownHref(rawHref);
          if (href) {
            tokens.push({ type: 'link', href, text: label });
          } else {
            pushText(tokens, text.slice(index, closeParen + 1));
          }
          index = closeParen + 1;
          continue;
        }
      }
    }

    // Strong: **...** or __...__
    if ((text.startsWith('**', index) || text.startsWith('__', index)) && text.length > index + 4) {
      const marker = text.slice(index, index + 2);
      const end = text.indexOf(marker, index + 2);
      if (end > index + 2) {
        const inner = text.slice(index + 2, end);
        if (inner.trim()) {
          tokens.push({ type: 'strong', children: parseInline(inner, depth + 1) });
          index = end + 2;
          continue;
        }
      }
    }

    // Strikethrough: ~~...~~
    if (text.startsWith('~~', index) && text.length > index + 4) {
      const end = text.indexOf('~~', index + 2);
      if (end > index + 2) {
        const inner = text.slice(index + 2, end);
        if (inner.trim()) {
          tokens.push({ type: 'del', children: parseInline(inner, depth + 1) });
          index = end + 2;
          continue;
        }
      }
    }

    // Emphasis: *...* or _..._ (avoid snake_case underscores inside words)
    if (ch === '*' || ch === '_') {
      const prev = index > 0 ? text[index - 1]! : '';
      const validStart = ch === '*' || !/[A-Za-z0-9]/.test(prev);
      if (validStart) {
        let end = text.indexOf(ch, index + 1);
        while (end !== -1 && ch === '_' && end + 1 < text.length && /[A-Za-z0-9]/.test(text[end + 1]!)) {
          end = text.indexOf(ch, end + 1);
        }
        if (end > index + 1) {
          const inner = text.slice(index + 1, end);
          if (inner.trim() && !inner.startsWith(' ') && !inner.endsWith(' ')) {
            tokens.push({ type: 'em', children: parseInline(inner, depth + 1) });
            index = end + 1;
            continue;
          }
        }
      }
    }

    pushText(tokens, ch);
    index += 1;
  }
  return tokens;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_RE = /^```([A-Za-z0-9_+-]*)\s*$/;
const UL_RE = /^[-*+]\s+(.*)$/;
const OL_RE = /^\d+\.\s+(.*)$/;
const TASK_RE = /^\[( |x|X)\]\s+(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;

function isBlockStart(line: string): boolean {
  const trimmed = line.trim();
  return (
    FENCE_RE.test(trimmed) ||
    HEADING_RE.test(trimmed) ||
    HR_RE.test(trimmed) ||
    QUOTE_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  );
}

export function parseMarkdown(source: string, depth = 0): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = trimmed.match(FENCE_RE);
    if (fence) {
      const language = fence[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', language, text: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading
    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, tokens: parseInline(heading[2]!) });
      i += 1;
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(line) && depth < 4) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const match = lines[i]!.match(QUOTE_RE);
        if (!match) break;
        quoteLines.push(match[1]!);
        i += 1;
      }
      blocks.push({ type: 'blockquote', blocks: parseMarkdown(quoteLines.join('\n'), depth + 1) });
      continue;
    }

    // Unordered or ordered list
    const ulMatch = line.match(UL_RE);
    const olMatch = line.match(OL_RE);
    if (ulMatch || olMatch) {
      const ordered = !!olMatch;
      const items: { checked?: boolean; tokens: InlineToken[] }[] = [];
      while (i < lines.length) {
        const current = lines[i]!;
        const match = ordered ? current.match(OL_RE) : current.match(UL_RE);
        if (!match) break;
        const body = match[1]!;
        const task = !ordered ? body.match(TASK_RE) : null;
        if (task) {
          items.push({ checked: task[1]!.toLowerCase() === 'x', tokens: parseInline(task[2]!) });
        } else {
          items.push({ tokens: parseInline(body) });
        }
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph
    const paragraphLines: InlineToken[][] = [];
    while (i < lines.length) {
      const current = lines[i]!;
      if (!current.trim() || (paragraphLines.length > 0 && isBlockStart(current))) break;
      paragraphLines.push(parseInline(current.trimEnd()));
      i += 1;
    }
    if (paragraphLines.length) {
      blocks.push({ type: 'paragraph', lines: paragraphLines });
    }
  }

  return blocks;
}

function stripLineMarkdown(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/^(?:[-*+]|\d+\.)\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .trim();
}

export function memoDisplayTitle(memo: { title: string; content: string }): string {
  const title = memo.title.trim();
  if (title) return title;
  for (const raw of memo.content.replace(/\r\n?/g, '\n').split('\n')) {
    const cleaned = stripLineMarkdown(raw.trim());
    if (cleaned && !/^```/.test(cleaned) && !HR_RE.test(cleaned)) {
      const chars = Array.from(cleaned);
      return chars.length > 60 ? `${chars.slice(0, 60).join('')}…` : cleaned;
    }
  }
  return '无标题备忘录';
}

export function memoExcerpt(content: string, maxLength = 120): string {
  const lines = content
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !/^```/.test(line) && !HR_RE.test(line))
    .map(stripLineMarkdown)
    .filter(Boolean);
  const plain = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  const chars = Array.from(plain);
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join('')}…` : plain;
}
