import { escapeAttribute, escapeText } from './inline.js';

// F21.15 `content_draft_page`: a markdown outline as a block document. Headings, paragraphs,
// bulleted and numbered lists (nested by two or more spaces), quotes, `---` delimiters, images by
// asset id (`![alt](ast_…)`) and inline bold, italic, code and links (`entity:product/prd_…` stays
// an entity link). The result still goes through `normalizeDocument`, which is the gate.

type Block = { type: string; data: Record<string, unknown> };
type Item = { content: string; items: Item[] };

const ASSET = /^ast_[0-9A-Za-z]{22}$/;

/** Inline markdown as the inline HTML the block model stores. */
export function markdownInline(text: string): string {
  const codes: string[] = [];
  let out = text.replace(/`([^`]+)`/g, (_whole, code: string) => {
    codes.push(`<code>${escapeText(code)}</code>`);
    return `\uE000${String(codes.length - 1)}\uE000`;
  });
  out = escapeText(out)
    .replace(
      /\[([^\]]+)\]\(([^)\s]+)\)/g,
      (_whole, label: string, href: string) => `<a href="${escapeAttribute(href)}">${label}</a>`,
    )
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/__([^_]+)__/g, '<b>$1</b>')
    .replace(/\*([^*]+)\*/g, '<i>$1</i>')
    .replace(/(^|[^\w])_([^_]+)_(?!\w)/g, '$1<i>$2</i>');
  return out.replace(/\uE000(\d+)\uE000/g, (_whole, index: string) => codes[Number(index)] ?? '');
}

const listLine = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export function markdownToBlocks(markdown: string): { blocks: Block[] } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: 'paragraph', data: { text: markdownInline(paragraph.join(' ')) } });
      paragraph = [];
    }
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (trimmed === '') {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({
        type: 'header',
        data: {
          text: markdownInline(heading[2] ?? ''),
          level: Math.max(2, heading[1]?.length ?? 2),
        },
      });
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flush();
      blocks.push({ type: 'delimiter', data: {} });
      continue;
    }
    const image = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(trimmed);
    if (image && ASSET.test(image[2] ?? '')) {
      flush();
      blocks.push({
        type: 'image',
        data: {
          asset_id: image[2],
          ...((image[1] ?? '') === '' ? {} : { alt_override: image[1] }),
        },
      });
      continue;
    }
    if (trimmed.startsWith('>')) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quote.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      i -= 1;
      blocks.push({ type: 'quote', data: { text: markdownInline(quote.join(' ')) } });
      continue;
    }
    const first = listLine.exec(line);
    if (first) {
      flush();
      const ordered = /\d/.test(first[2] ?? '');
      const root: Item[] = [];
      // Each level holds the indent of its items; a deeper line opens a level under the last item.
      const levels: { indent: number; items: Item[] }[] = [
        { indent: (first[1] ?? '').length, items: root },
      ];
      while (i < lines.length) {
        const match = listLine.exec(lines[i] ?? '');
        if (!match) break;
        const indent = (match[1] ?? '').length;
        while (levels.length > 1 && indent < (levels.at(-1)?.indent ?? 0)) levels.pop();
        let level = levels.at(-1) ?? levels[0];
        const last = level?.items.at(-1);
        if (level && last && indent >= level.indent + 2) {
          level = { indent, items: last.items };
          levels.push(level);
        }
        level?.items.push({ content: markdownInline(match[3] ?? ''), items: [] });
        i += 1;
      }
      i -= 1;
      blocks.push({
        type: 'list',
        data: { style: ordered ? 'ordered' : 'unordered', items: root },
      });
      continue;
    }
    paragraph.push(trimmed);
  }
  flush();
  return { blocks };
}
