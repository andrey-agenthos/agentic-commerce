import { decodeEntities } from './inline.js';
import type { Block, RichTextDocument } from './types.js';

const strip = (html: unknown): string =>
  typeof html === 'string'
    ? decodeEntities(html.replace(/<br\s*\/?>/g, ' ').replace(/<[^>]*>/g, ''))
        .replace(/\s+/g, ' ')
        .trim()
    : '';

type ListItem = { content?: unknown; items?: unknown };
const listText = (items: unknown): string[] =>
  Array.isArray(items)
    ? (items as ListItem[]).flatMap((item) => [strip(item.content), ...listText(item.items)])
    : [];

/** §8.1.2 "Plaintext projection" of one block, as lines. */
function lines(block: Block): string[] {
  const d = block.data;
  const nested = (blocks: unknown): string[] =>
    Array.isArray(blocks) ? (blocks as Block[]).flatMap(lines) : [];
  switch (block.type) {
    case 'paragraph':
    case 'header':
    case 'quote':
      return [strip(d['text'])];
    case 'list':
      return listText(d['items']);
    case 'image':
    case 'video':
    case 'model_3d':
    case 'embed':
      return [strip(d['caption'])];
    case 'gallery':
      return Array.isArray(d['items'])
        ? (d['items'] as { caption?: unknown }[]).map((item) => strip(item.caption))
        : [];
    case 'file':
    case 'button':
      return [strip(d['label'])];
    case 'table':
      return Array.isArray(d['content'])
        ? (d['content'] as unknown[][]).map((row) => row.map(strip).join(' '))
        : [];
    case 'callout':
      return [strip(d['title']), strip(d['text'])];
    case 'faq':
      return Array.isArray(d['items'])
        ? (d['items'] as { question?: unknown; answer?: unknown }[]).flatMap((item) => [
            strip(item.question),
            strip(item.answer),
          ])
        : [];
    case 'accordion':
      return Array.isArray(d['items'])
        ? (d['items'] as { title?: unknown; blocks?: unknown }[]).flatMap((item) => [
            strip(item.title),
            ...nested(item.blocks),
          ])
        : [];
    case 'columns':
      return Array.isArray(d['columns'])
        ? (d['columns'] as { blocks?: unknown }[]).flatMap((column) => nested(column.blocks))
        : [];
    case 'html':
      return [strip(d['html'])];
    default:
      // delimiter, code, spacer, product, product_grid, collection, category, brand, page_link:
      // nothing, or a name resolved at index time. `custom:` blocks may bring `plaintext`.
      return block.type.startsWith('custom:') && typeof d['plaintext'] === 'string'
        ? [strip(d['plaintext'])]
        : [];
  }
}

/** The text of a document for search and audits: one line per block part, blanks removed. */
export function plaintextOf(document: Pick<RichTextDocument, 'blocks'>): string {
  return document.blocks
    .flatMap(lines)
    .filter((line) => line !== '')
    .join('\n');
}
