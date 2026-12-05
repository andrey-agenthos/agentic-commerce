// The rich text sanitizer of F06 §5.13.6: block types and inline marks are an allow-list, scripts
// and event handlers never survive, links are http(s)/mailto only. Pure: images are only
// collected here, the caller checks that their assets exist and are ready.

export const BLOCK_TYPES = [
  'paragraph',
  'header',
  'list',
  'quote',
  'delimiter',
  'table',
  'image',
  'embed',
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

export const INLINE_MARKS = ['bold', 'italic', 'underline', 'link', 'code'] as const;
export type InlineMark = (typeof INLINE_MARKS)[number];

export const MAX_BLOCKS = 500;

export type RichTextRules = {
  allowedBlocks: readonly BlockType[];
  allowedInline: readonly InlineMark[];
  headerLevels: readonly number[];
};

export type SanitizedBlock = { type: BlockType; data: Record<string, unknown> };
export type SanitizedDocument = { blocks: SanitizedBlock[] };

export class RichTextError extends Error {
  constructor(
    readonly reason: string,
    readonly path: string,
  ) {
    super(reason);
  }
}

const TAG_MARK: Record<string, InlineMark> = {
  b: 'bold',
  strong: 'bold',
  i: 'italic',
  em: 'italic',
  u: 'underline',
  code: 'code',
  a: 'link',
};
const TAG_OUT: Record<InlineMark, string> = {
  bold: 'b',
  italic: 'i',
  underline: 'u',
  code: 'code',
  link: 'a',
};

// Elements whose content must go with the element, not just the tags.
const DROP_WITH_CONTENT =
  /<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
const COMMENTS = /<!--[\s\S]*?(?:-->|$)/g;
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ENTITY = /&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/y;

const escapeText = (text: string): string => {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '&') {
      ENTITY.lastIndex = index;
      const entity = ENTITY.exec(text);
      if (entity) {
        out += entity[0];
        index += entity[0].length - 1;
      } else out += '&amp;';
    } else if (char === '<') out += '&lt;';
    else if (char === '>') out += '&gt;';
    else out += char;
  }
  return out;
};
const escapeAttribute = (text: string): string =>
  escapeText(text).replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
function decodeEntities(text: string): string {
  return text.replaceAll(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isInteger(code) && code > 31 && code < 0x110000
        ? String.fromCodePoint(code)
        : '';
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** `https:`, `http:` and `mailto:` only, after dropping the whitespace and control characters browsers ignore. */
function safeHref(raw: string): string | undefined {
  const href = Array.from(decodeEntities(raw))
    .filter((char) => (char.codePointAt(0) ?? 0) > 0x20 && char !== '\u007F')
    .join('');
  return /^(https?:\/\/|mailto:)/i.test(href) ? href : undefined;
}

function hrefOf(attributes: string): string | undefined {
  const match = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  return raw === undefined ? undefined : safeHref(raw);
}

/** Sanitizes the inline HTML of a text field: only the allowed marks stay, as plain tags. */
export function sanitizeInline(input: string, allowed: readonly InlineMark[]): string {
  const source = input.replaceAll(DROP_WITH_CONTENT, '').replaceAll(COMMENTS, '');
  const open: InlineMark[] = [];
  let out = '';
  let last = 0;
  for (const match of source.matchAll(TAG)) {
    out += escapeText(source.slice(last, match.index));
    last = match.index + match[0].length;
    const [, closing, name = '', attributes = ''] = match;
    const mark = TAG_MARK[name.toLowerCase()];
    if (!mark || !allowed.includes(mark)) continue;
    if (closing) {
      const at = open.lastIndexOf(mark);
      if (at === -1) continue;
      // Close what is open above it first, so the output stays well nested.
      for (let index = open.length - 1; index >= at; index -= 1) {
        out += `</${TAG_OUT[open[index] as InlineMark]}>`;
      }
      open.length = at;
    } else if (mark === 'link') {
      const href = hrefOf(attributes);
      if (href === undefined) continue;
      open.push(mark);
      out += `<a href="${escapeAttribute(href)}" rel="noopener noreferrer">`;
    } else {
      open.push(mark);
      out += `<${TAG_OUT[mark]}>`;
    }
  }
  out += escapeText(source.slice(last).replaceAll(/<[^>]*$/g, ''));
  for (let index = open.length - 1; index >= 0; index -= 1) {
    out += `</${TAG_OUT[open[index] as InlineMark]}>`;
  }
  return out;
}

/** The text of sanitized inline HTML. */
export function plaintextOfInline(html: string): string {
  return decodeEntities(html.replaceAll(/<[^>]*>/g, ''));
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new RichTextError('not_text', path);
  return value;
}

export type SanitizeResult = {
  document: SanitizedDocument;
  plaintext: string;
  /** `ast_…` ids the image blocks reference, for the asset check. */
  assetIds: string[];
  /** Whether the document has content the plaintext does not show (images, embeds). */
  hasMedia: boolean;
};

export function sanitizeDocument(raw: unknown, rules: RichTextRules): SanitizeResult {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !Array.isArray((raw as { blocks?: unknown }).blocks)
  ) {
    throw new RichTextError('not_a_document', 'blocks');
  }
  const input = (raw as { blocks: unknown[] }).blocks;
  if (input.length > MAX_BLOCKS) throw new RichTextError('too_many_blocks', 'blocks');
  const blocks: SanitizedBlock[] = [];
  const lines: string[] = [];
  const assetIds: string[] = [];
  let hasMedia = false;
  const inline = (value: unknown, path: string): string => {
    const html = sanitizeInline(text(value, path), rules.allowedInline);
    lines.push(plaintextOfInline(html));
    return html;
  };

  input.forEach((block, index) => {
    const path = `blocks[${String(index)}]`;
    if (typeof block !== 'object' || block === null) throw new RichTextError('not_a_block', path);
    const { type, data = {} } = block as { type?: unknown; data?: unknown };
    if (typeof type !== 'string' || !(BLOCK_TYPES as readonly string[]).includes(type)) {
      throw new RichTextError('unknown_block_type', `${path}.type`);
    }
    const blockType = type as BlockType;
    if (!rules.allowedBlocks.includes(blockType)) {
      throw new RichTextError('block_not_allowed', `${path}.type`);
    }
    if (typeof data !== 'object' || data === null) throw new RichTextError('not_a_block', path);
    const body = data as Record<string, unknown>;
    const at = `${path}.data`;
    switch (blockType) {
      case 'paragraph':
        blocks.push({ type: blockType, data: { text: inline(body['text'], `${at}.text`) } });
        break;
      case 'header': {
        const level = body['level'];
        if (typeof level !== 'number' || !rules.headerLevels.includes(level)) {
          throw new RichTextError('header_level_not_allowed', `${at}.level`);
        }
        blocks.push({ type: blockType, data: { text: inline(body['text'], `${at}.text`), level } });
        break;
      }
      case 'quote': {
        const quote = inline(body['text'], `${at}.text`);
        const caption =
          body['caption'] === undefined ? '' : inline(body['caption'], `${at}.caption`);
        blocks.push({ type: blockType, data: { text: quote, caption } });
        break;
      }
      case 'list': {
        const items = body['items'];
        if (!Array.isArray(items)) throw new RichTextError('not_a_list', `${at}.items`);
        const style = body['style'] === 'ordered' ? 'ordered' : 'unordered';
        blocks.push({
          type: blockType,
          data: {
            style,
            items: items.map((item, at2) => inline(item, `${at}.items[${String(at2)}]`)),
          },
        });
        break;
      }
      case 'delimiter':
        blocks.push({ type: blockType, data: {} });
        break;
      case 'table': {
        const content = body['content'];
        if (!Array.isArray(content) || content.some((row) => !Array.isArray(row))) {
          throw new RichTextError('not_a_table', `${at}.content`);
        }
        blocks.push({
          type: blockType,
          data: {
            withHeadings: body['withHeadings'] === true,
            content: (content as unknown[][]).map((row, r) =>
              row.map((cell, c) => inline(cell, `${at}.content[${String(r)}][${String(c)}]`)),
            ),
          },
        });
        break;
      }
      case 'image': {
        const asset = text(body['asset'], `${at}.asset`);
        assetIds.push(asset);
        hasMedia = true;
        const caption =
          body['caption'] === undefined ? '' : inline(body['caption'], `${at}.caption`);
        blocks.push({ type: blockType, data: { asset, caption } });
        break;
      }
      case 'embed': {
        const source = text(body['source'], `${at}.source`).trim();
        let url: URL;
        try {
          url = new URL(source);
        } catch {
          throw new RichTextError('invalid_embed_source', `${at}.source`);
        }
        if (url.protocol !== 'https:')
          throw new RichTextError('invalid_embed_source', `${at}.source`);
        hasMedia = true;
        const caption =
          body['caption'] === undefined ? '' : inline(body['caption'], `${at}.caption`);
        blocks.push({
          type: blockType,
          data: {
            service: typeof body['service'] === 'string' ? body['service'].slice(0, 50) : '',
            source: url.href,
            caption,
          },
        });
        break;
      }
    }
  });

  return {
    document: { blocks },
    plaintext: lines
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .join('\n'),
    assetIds,
    hasMedia,
  };
}
