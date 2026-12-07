import type { JSONContent } from '@tiptap/react';

/**
 * `rich_text` attribute values are EditorJS-style blocks (F06 §5.13.6); the dashboard editor is
 * TipTap (F25 12.11). These two functions translate between them for the block types F06 allows
 * (paragraph, header, list, quote, delimiter) and the inline marks bold, italic, underline, link
 * and code, which EditorJS keeps as HTML inside `data.text`.
 */
export type Block = { type: string; data: Record<string, unknown> };
export type BlockDocument = { blocks: Block[] };

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ESCAPES[char] ?? char);

const MARK_TAGS: Record<string, string> = {
  bold: 'b',
  italic: 'i',
  underline: 'u',
  code: 'code',
};

function inlineHtml(nodes: readonly JSONContent[] | undefined): string {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === 'hardBreak') return '<br>';
      let html = escapeHtml(node.text ?? '');
      for (const mark of node.marks ?? []) {
        const tag = MARK_TAGS[mark.type];
        if (tag) html = `<${tag}>${html}</${tag}>`;
        else if (mark.type === 'link') {
          const href = typeof mark.attrs?.['href'] === 'string' ? mark.attrs['href'] : '';
          html = `<a href="${escapeHtml(href)}">${html}</a>`;
        }
      }
      return html;
    })
    .join('');
}

function listItems(node: JSONContent): string[] {
  return (node.content ?? []).map((item) =>
    (item.content ?? []).map((paragraph) => inlineHtml(paragraph.content)).join('<br>'),
  );
}

/** TipTap document → `{blocks}`; an empty document is null (clears the value). */
export function blocksFromDoc(doc: JSONContent | null): BlockDocument | null {
  if (!doc) return null;
  const blocks: Block[] = [];
  for (const node of doc.content ?? []) {
    switch (node.type ?? '') {
      case 'paragraph': {
        const text = inlineHtml(node.content);
        if (text !== '') blocks.push({ type: 'paragraph', data: { text } });
        break;
      }
      case 'heading':
        blocks.push({
          type: 'header',
          data: { text: inlineHtml(node.content), level: Number(node.attrs?.['level'] ?? 2) },
        });
        break;
      case 'bulletList':
      case 'orderedList':
        blocks.push({
          type: 'list',
          data: {
            style: node.type === 'orderedList' ? 'ordered' : 'unordered',
            items: listItems(node),
          },
        });
        break;
      case 'blockquote':
        blocks.push({
          type: 'quote',
          data: {
            text: (node.content ?? []).map((child) => inlineHtml(child.content)).join('<br>'),
          },
        });
        break;
      case 'horizontalRule':
        blocks.push({ type: 'delimiter', data: {} });
        break;
      default:
        break;
    }
  }
  return blocks.length === 0 ? null : { blocks };
}

const TAG_MARKS: Record<string, string> = {
  B: 'bold',
  STRONG: 'bold',
  I: 'italic',
  EM: 'italic',
  U: 'underline',
  CODE: 'code',
};

function inlineNodes(html: string): JSONContent[] {
  const root = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;
  const out: JSONContent[] = [];
  const walk = (node: Node, marks: NonNullable<JSONContent['marks']>) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      if (text !== '')
        out.push(marks.length > 0 ? { type: 'text', text, marks } : { type: 'text', text });
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.tagName === 'BR') {
      out.push({ type: 'hardBreak' });
      return;
    }
    const mark = TAG_MARKS[node.tagName];
    const next =
      mark !== undefined
        ? [...marks, { type: mark }]
        : node.tagName === 'A'
          ? [...marks, { type: 'link', attrs: { href: node.getAttribute('href') ?? '' } }]
          : marks;
    node.childNodes.forEach((child) => {
      walk(child, next);
    });
  };
  root.childNodes.forEach((child) => {
    walk(child, []);
  });
  return out;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** `{blocks}` → TipTap document; unknown block types are dropped (the server sanitizer allows none). */
export function docFromBlocks(value: unknown): JSONContent | null {
  const blocks =
    typeof value === 'object' && value !== null && Array.isArray((value as BlockDocument).blocks)
      ? (value as BlockDocument).blocks
      : null;
  if (!blocks || blocks.length === 0) return null;
  const content: JSONContent[] = blocks.flatMap((block): JSONContent[] => {
    switch (block.type) {
      case 'paragraph':
        return [{ type: 'paragraph', content: inlineNodes(text(block.data['text'])) }];
      case 'header':
        return [
          {
            type: 'heading',
            attrs: { level: Number(block.data['level'] ?? 2) },
            content: inlineNodes(text(block.data['text'])),
          },
        ];
      case 'list': {
        const items = Array.isArray(block.data['items']) ? (block.data['items'] as unknown[]) : [];
        return [
          {
            type: block.data['style'] === 'ordered' ? 'orderedList' : 'bulletList',
            content: items.map((item) => ({
              type: 'listItem',
              content: [{ type: 'paragraph', content: inlineNodes(text(item)) }],
            })),
          },
        ];
      }
      case 'quote':
        return [
          {
            type: 'blockquote',
            content: [{ type: 'paragraph', content: inlineNodes(text(block.data['text'])) }],
          },
        ];
      case 'delimiter':
        return [{ type: 'horizontalRule' }];
      default:
        return [];
    }
  });
  return { type: 'doc', content };
}

/** The plaintext length F06 counts against `max_length` (§5.13.6). */
export function plaintextLength(doc: JSONContent | null): number {
  if (!doc) return 0;
  let length = 0;
  const walk = (node: JSONContent) => {
    length += node.text?.length ?? 0;
    node.content?.forEach(walk);
  };
  walk(doc);
  return length;
}
