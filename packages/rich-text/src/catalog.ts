import { embedHostAllowed, EMBED_HOSTS, sanitizeInline, toPlain, validateHref } from './inline.js';
import { isEntityId, isPublicId } from './ids.js';
import type { Block, EntityRef } from './types.js';

/** §8.1.2: every block type of the platform. Owners restrict this per field (see `policy.ts`). */
export const BLOCK_TYPES = [
  'paragraph',
  'header',
  'list',
  'quote',
  'delimiter',
  'image',
  'gallery',
  'video',
  'model_3d',
  'file',
  'embed',
  'table',
  'code',
  'button',
  'callout',
  'product',
  'product_grid',
  'collection',
  'category',
  'brand',
  'page_link',
  'faq',
  'accordion',
  'columns',
  'spacer',
  'html',
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

const KB = 1024;
export const LIMITS = {
  text: 64 * KB,
  listItems: 200,
  listDepth: 3,
  galleryItems: 50,
  tableRows: 100,
  tableColumns: 12,
  faqItems: 100,
  faqQuestion: 500,
  faqAnswer: 8 * KB,
  gridProducts: 24,
  buttonLabel: 64,
  fileLabel: 128,
  altOverride: 512,
} as const;

type Data = Record<string, unknown>;

/** What a block normalizer can do; `normalize.ts` implements it per block. */
export type BlockContext = {
  /** Records a problem that rejects the document (`code` is the F21 error code). */
  issue(code: string, sub: string, details?: Record<string, unknown>): void;
  /** Records something that was changed instead of rejected (BR-F21-20). */
  warn(code: string, sub: string, details?: Record<string, unknown>): void;
  asset(id: string, sub: string, kinds: string[]): void;
  entity(ref: Pick<EntityRef, 'entity_type' | 'id'>, sub: string): void;
  /** Normalizes nested blocks (accordion, columns) one level deeper. */
  nested(blocks: unknown, sub: string, parent: 'accordion' | 'columns'): Block[];
};

const isRecord = (value: unknown): value is Data =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function field(data: Data, name: string): unknown {
  return data[name];
}

/** A required or optional string; sanitizes inline markup when `inline`. */
function str(
  c: BlockContext,
  data: Data,
  name: string,
  options: { max?: number; required?: boolean; inline?: boolean; sub?: string } = {},
): string | undefined {
  const sub = options.sub ?? `data.${name}`;
  const value = field(data, name);
  if (value === undefined || value === null) {
    if (options.required) c.issue('REQUIRED', sub);
    return undefined;
  }
  if (typeof value !== 'string') {
    c.issue('INVALID', sub);
    return undefined;
  }
  const max = options.max ?? LIMITS.text;
  if (value.length > max * 4) {
    c.issue('TOO_LONG', sub, { max });
    return undefined;
  }
  let result: string;
  if (options.inline) {
    const cleaned = sanitizeInline(value);
    if (cleaned.removed.length > 0) c.warn('CONTENT_STRIPPED', sub, { removed: cleaned.removed });
    for (const entity of cleaned.entities) c.entity(entity, sub);
    result = cleaned.html;
  } else {
    result = toPlain(value);
    if (result !== value.trim().replace(/\s+/g, ' ') && /[<>]/.test(value)) {
      c.warn('CONTENT_STRIPPED', sub, { removed: ['markup'] });
    }
  }
  if (result.length > max) {
    c.issue('TOO_LONG', sub, { max });
    return undefined;
  }
  if (options.required && result === '') {
    c.issue('REQUIRED', sub);
    return undefined;
  }
  return result;
}

function oneOf<T extends string>(
  c: BlockContext,
  data: Data,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = field(data, name);
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value))
    return value as T;
  c.issue('INVALID', `data.${name}`, { allowed });
  return fallback;
}

function bool(c: BlockContext, data: Data, name: string, fallback: boolean): boolean {
  const value = field(data, name);
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  c.issue('INVALID', `data.${name}`);
  return fallback;
}

function int(
  c: BlockContext,
  data: Data,
  name: string,
  range: { min: number; max: number },
  fallback: number,
  sub = `data.${name}`,
): number {
  const value = field(data, name);
  if (value === undefined || value === null) return fallback;
  const number = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isInteger(number)) {
    c.issue('INVALID', sub);
    return fallback;
  }
  if (number < range.min || number > range.max) {
    c.issue('OUT_OF_RANGE', sub, range);
    return fallback;
  }
  return number;
}

function assetField(
  c: BlockContext,
  data: Data,
  name: string,
  kinds: string[],
  sub = `data.${name}`,
  required = true,
): string | undefined {
  const value = field(data, name);
  if (value === undefined || value === null) {
    if (required) c.issue('REQUIRED', sub);
    return undefined;
  }
  if (!isPublicId('ast', value)) {
    c.issue('INVALID_REFERENCE', sub);
    return undefined;
  }
  c.asset(value, sub, kinds);
  return value;
}

function entityField(
  c: BlockContext,
  data: Data,
  name: string,
  type: EntityRef['entity_type'],
  required = true,
): string | undefined {
  const value = field(data, name);
  if (value === undefined || value === null) {
    if (required) c.issue('REQUIRED', `data.${name}`);
    return undefined;
  }
  if (!isEntityId(type, value)) {
    c.issue('INVALID_REFERENCE', `data.${name}`);
    return undefined;
  }
  c.entity({ entity_type: type, id: value }, `data.${name}`);
  return value;
}

/** A link target for a block field: the same schemes as inline links. */
function hrefField(
  c: BlockContext,
  data: Data,
  name: string,
  required: boolean,
): string | null | undefined {
  const value = field(data, name);
  if (value === undefined || value === null || value === '') {
    if (required) c.issue('REQUIRED', `data.${name}`);
    return null;
  }
  if (typeof value !== 'string') {
    c.issue('INVALID', `data.${name}`);
    return null;
  }
  const href = validateHref(value);
  if (!href.ok) {
    c.issue('INVALID_FORMAT', `data.${name}`, { reason: href.reason });
    return null;
  }
  if (href.entity) c.entity(href.entity, `data.${name}`);
  return href.href;
}

/** Drops the keys whose value is `undefined`, so optional fields stay out of the stored block. */
function compact<T extends Data>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

type ListItem = { content: string; checked?: boolean; items: ListItem[] };

function listItems(
  c: BlockContext,
  raw: unknown,
  sub: string,
  depth: number,
  counter: { n: number },
  checklist: boolean,
): ListItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    c.issue('INVALID', sub);
    return [];
  }
  const items: ListItem[] = [];
  raw.forEach((entry: unknown, index) => {
    const here = `${sub}[${String(index)}]`;
    counter.n += 1;
    if (counter.n > LIMITS.listItems) {
      if (counter.n === LIMITS.listItems + 1)
        c.issue('TOO_MANY_ITEMS', sub, { max: LIMITS.listItems });
      return;
    }
    const item: Data = isRecord(entry) ? entry : { content: entry };
    const content = str(c, item, 'content', { inline: true, sub: `${here}.content` }) ?? '';
    let nested: ListItem[] = [];
    if (item['items'] !== undefined) {
      if (depth >= LIMITS.listDepth)
        c.issue('BLOCK_NESTING_INVALID', `${here}.items`, { max: LIMITS.listDepth });
      else nested = listItems(c, item['items'], `${here}.items`, depth + 1, counter, checklist);
    }
    items.push({
      content,
      ...(checklist ? { checked: item['checked'] === true } : {}),
      items: nested,
    });
  });
  return items;
}

const SIZE = ['full', 'wide', 'content', 'small'] as const;
const ALIGN = ['left', 'center', 'right'] as const;
const DISPLAY3 = ['card', 'inline', 'compact'] as const;
const DISPLAY_BANNER = ['card', 'banner', 'link'] as const;
const IMAGE_KINDS = ['image', 'spin_360'];

export type BlockNormalizer = (data: Data, c: BlockContext) => Data;

export const CATALOG: Record<BlockType, BlockNormalizer> = {
  paragraph: (d, c) => ({ text: str(c, d, 'text', { inline: true, required: true }) ?? '' }),
  header: (d, c) => {
    const level = int(c, d, 'level', { min: 1, max: 6 }, 2);
    const anchor = str(c, d, 'anchor', { max: 128 });
    return compact({
      text: str(c, d, 'text', { inline: true, required: true }) ?? '',
      level,
      anchor: anchor === undefined || anchor === '' ? undefined : anchor,
    });
  },
  list: (d, c) => {
    const style = oneOf(c, d, 'style', ['ordered', 'unordered', 'checklist'], 'unordered');
    return {
      style,
      items: listItems(c, d['items'], 'data.items', 1, { n: 0 }, style === 'checklist'),
    };
  },
  quote: (d, c) =>
    compact({
      text: str(c, d, 'text', { inline: true, required: true }) ?? '',
      caption: str(c, d, 'caption', { max: 1024 }),
      alignment: oneOf(c, d, 'alignment', ['left', 'center'], 'left'),
    }),
  delimiter: () => ({}),
  image: (d, c) =>
    compact({
      asset_id: assetField(c, d, 'asset_id', IMAGE_KINDS),
      alt_override: str(c, d, 'alt_override', { max: LIMITS.altOverride }),
      caption: str(c, d, 'caption', { inline: true }),
      link: hrefField(c, d, 'link', false),
      width: oneOf(c, d, 'width', SIZE, 'content'),
      alignment: oneOf(c, d, 'alignment', ALIGN, 'center'),
      preset: str(c, d, 'preset', { max: 64 }),
    }),
  gallery: (d, c) => {
    const raw = d['items'];
    const items: Data[] = [];
    if (!Array.isArray(raw)) {
      c.issue(raw === undefined ? 'REQUIRED' : 'INVALID', 'data.items');
    } else {
      if (raw.length > LIMITS.galleryItems) {
        c.issue('TOO_MANY_ITEMS', 'data.items', { max: LIMITS.galleryItems });
      }
      raw.slice(0, LIMITS.galleryItems).forEach((entry: unknown, index) => {
        const item = isRecord(entry) ? entry : {};
        const sub = `data.items[${String(index)}]`;
        items.push(
          compact({
            asset_id: assetField(c, item, 'asset_id', IMAGE_KINDS, `${sub}.asset_id`),
            caption: str(c, item, 'caption', { inline: true, sub: `${sub}.caption` }),
            alt_override: str(c, item, 'alt_override', {
              max: LIMITS.altOverride,
              sub: `${sub}.alt_override`,
            }),
          }),
        );
      });
    }
    return {
      items,
      layout: oneOf(c, d, 'layout', ['grid', 'carousel', 'masonry'], 'grid'),
      columns: int(c, d, 'columns', { min: 2, max: 6 }, 3),
    };
  },
  video: (d, c) =>
    compact({
      asset_id: assetField(c, d, 'asset_id', ['video', 'external_video']),
      autoplay_muted: bool(c, d, 'autoplay_muted', false),
      loop: bool(c, d, 'loop', false),
      controls: bool(c, d, 'controls', true),
      caption: str(c, d, 'caption', { inline: true }),
      use_loop_clip: bool(c, d, 'use_loop_clip', false),
    }),
  model_3d: (d, c) =>
    compact({
      asset_id: assetField(c, d, 'asset_id', ['model_3d']),
      ar: bool(c, d, 'ar', false),
      caption: str(c, d, 'caption', { inline: true }),
    }),
  file: (d, c) =>
    compact({
      asset_id: assetField(c, d, 'asset_id', ['document', 'other']),
      label: str(c, d, 'label', { max: LIMITS.fileLabel }),
    }),
  embed: (d, c) => {
    const services = Object.keys(EMBED_HOSTS);
    const service = oneOf(c, d, 'service', services, 'youtube');
    if (d['service'] === undefined) c.issue('REQUIRED', 'data.service');
    const source = hrefField(c, d, 'source', true);
    const embed = str(c, d, 'embed', { max: 2048, required: true });
    if (embed !== undefined && !embedHostAllowed(service, embed)) {
      c.issue('EMBED_HOST_NOT_ALLOWED', 'data.embed', { service });
    }
    return compact({
      service,
      source: source ?? undefined,
      embed,
      width: d['width'] === undefined ? undefined : int(c, d, 'width', { min: 1, max: 4000 }, 560),
      height:
        d['height'] === undefined ? undefined : int(c, d, 'height', { min: 1, max: 4000 }, 315),
      caption: str(c, d, 'caption', { inline: true }),
    });
  },
  table: (d, c) => {
    const raw = d['content'];
    const rows: string[][] = [];
    if (!Array.isArray(raw)) {
      c.issue(raw === undefined ? 'REQUIRED' : 'INVALID', 'data.content');
    } else {
      if (raw.length > LIMITS.tableRows)
        c.issue('TOO_MANY_ITEMS', 'data.content', { max: LIMITS.tableRows });
      raw.slice(0, LIMITS.tableRows).forEach((row: unknown, y) => {
        if (!Array.isArray(row)) {
          c.issue('INVALID', `data.content[${String(y)}]`);
          return;
        }
        if (row.length > LIMITS.tableColumns) {
          c.issue('TOO_MANY_ITEMS', `data.content[${String(y)}]`, { max: LIMITS.tableColumns });
        }
        rows.push(
          row.slice(0, LIMITS.tableColumns).map((cell: unknown, x) => {
            const sub = `data.content[${String(y)}][${String(x)}]`;
            return (
              str(c, { cell: typeof cell === 'string' ? cell : '' }, 'cell', {
                inline: true,
                sub,
              }) ?? ''
            );
          }),
        );
      });
    }
    return { with_headings: bool(c, d, 'with_headings', false), content: rows };
  },
  code: (d, c) => {
    const code = d['code'];
    if (typeof code !== 'string') c.issue(code === undefined ? 'REQUIRED' : 'INVALID', 'data.code');
    else if (code.length > LIMITS.text) c.issue('TOO_LONG', 'data.code', { max: LIMITS.text });
    return compact({
      code: typeof code === 'string' ? code : '',
      language: str(c, d, 'language', { max: 32 }),
    });
  },
  button: (d, c) => ({
    label: str(c, d, 'label', { max: LIMITS.buttonLabel, required: true }) ?? '',
    href: hrefField(c, d, 'href', true) ?? '',
    style: oneOf(c, d, 'style', ['primary', 'secondary', 'link'], 'primary'),
    open_in_new_tab: bool(c, d, 'open_in_new_tab', false),
  }),
  callout: (d, c) =>
    compact({
      style: oneOf(c, d, 'style', ['info', 'warning', 'success', 'note'], 'info'),
      title: str(c, d, 'title', { max: 256 }),
      text: str(c, d, 'text', { inline: true, required: true }) ?? '',
    }),
  product: (d, c) =>
    compact({
      product_id: entityField(c, d, 'product_id', 'product'),
      variant_id: entityField(c, d, 'variant_id', 'variant', false),
      display: oneOf(c, d, 'display', DISPLAY3, 'card'),
    }),
  product_grid: (d, c) => {
    const source = oneOf(c, d, 'source', ['manual', 'collection', 'category'], 'manual');
    let productIds: string[] | undefined;
    if (source === 'manual') {
      const raw = d['product_ids'];
      if (!Array.isArray(raw) || raw.length === 0) {
        c.issue('REQUIRED', 'data.product_ids');
      } else {
        if (raw.length > LIMITS.gridProducts) {
          c.issue('TOO_MANY_ITEMS', 'data.product_ids', { max: LIMITS.gridProducts });
        }
        productIds = [];
        raw.slice(0, LIMITS.gridProducts).forEach((id: unknown, index) => {
          if (isEntityId('product', id)) {
            productIds?.push(id);
            c.entity({ entity_type: 'product', id }, `data.product_ids[${String(index)}]`);
          } else c.issue('INVALID_REFERENCE', `data.product_ids[${String(index)}]`);
        });
      }
    }
    return compact({
      source,
      product_ids: productIds,
      collection_id:
        source === 'collection' ? entityField(c, d, 'collection_id', 'collection') : undefined,
      category_id: source === 'category' ? entityField(c, d, 'category_id', 'category') : undefined,
      limit: int(c, d, 'limit', { min: 1, max: LIMITS.gridProducts }, 12),
      sort: oneOf(
        c,
        d,
        'sort',
        ['manual', 'best_selling', 'newest', 'price_asc', 'price_desc'],
        'manual',
      ),
    });
  },
  collection: (d, c) => ({
    collection_id: entityField(c, d, 'collection_id', 'collection') ?? '',
    display: oneOf(c, d, 'display', DISPLAY_BANNER, 'card'),
  }),
  category: (d, c) => ({
    category_id: entityField(c, d, 'category_id', 'category') ?? '',
    display: oneOf(c, d, 'display', DISPLAY_BANNER, 'card'),
  }),
  brand: (d, c) => ({
    brand_id: entityField(c, d, 'brand_id', 'brand') ?? '',
    display: oneOf(c, d, 'display', DISPLAY_BANNER, 'card'),
  }),
  page_link: (d, c) => ({
    page_id: entityField(c, d, 'page_id', 'page') ?? '',
    display: oneOf(c, d, 'display', ['card', 'link'], 'card'),
  }),
  faq: (d, c) => {
    const raw = d['items'];
    const items: { question: string; answer: string }[] = [];
    if (!Array.isArray(raw)) {
      c.issue(raw === undefined ? 'REQUIRED' : 'INVALID', 'data.items');
    } else {
      if (raw.length > LIMITS.faqItems)
        c.issue('TOO_MANY_ITEMS', 'data.items', { max: LIMITS.faqItems });
      raw.slice(0, LIMITS.faqItems).forEach((entry: unknown, index) => {
        const item = isRecord(entry) ? entry : {};
        const sub = `data.items[${String(index)}]`;
        items.push({
          question:
            str(c, item, 'question', {
              max: LIMITS.faqQuestion,
              required: true,
              sub: `${sub}.question`,
            }) ?? '',
          answer:
            str(c, item, 'answer', {
              max: LIMITS.faqAnswer,
              required: true,
              inline: true,
              sub: `${sub}.answer`,
            }) ?? '',
        });
      });
    }
    return { items };
  },
  accordion: (d, c) => {
    const raw = d['items'];
    const items: { title: string; blocks: Block[] }[] = [];
    if (!Array.isArray(raw)) {
      c.issue(raw === undefined ? 'REQUIRED' : 'INVALID', 'data.items');
    } else {
      raw.forEach((entry: unknown, index) => {
        const item = isRecord(entry) ? entry : {};
        const sub = `data.items[${String(index)}]`;
        items.push({
          title: str(c, item, 'title', { max: 512, required: true, sub: `${sub}.title` }) ?? '',
          blocks: c.nested(item['blocks'] ?? [], `${sub}.blocks`, 'accordion'),
        });
      });
    }
    return { items };
  },
  columns: (d, c) => {
    const raw = d['columns'];
    const columns: { width: number; blocks: Block[] }[] = [];
    if (!Array.isArray(raw)) {
      c.issue(raw === undefined ? 'REQUIRED' : 'INVALID', 'data.columns');
    } else {
      if (raw.length < 2 || raw.length > 4)
        c.issue('OUT_OF_RANGE', 'data.columns', { min: 2, max: 4 });
      let total = 0;
      raw.slice(0, 4).forEach((entry: unknown, index) => {
        const column = isRecord(entry) ? entry : {};
        const sub = `data.columns[${String(index)}]`;
        const width = int(c, column, 'width', { min: 1, max: 12 }, 1, `${sub}.width`);
        total += width;
        columns.push({
          width,
          blocks: c.nested(column['blocks'] ?? [], `${sub}.blocks`, 'columns'),
        });
      });
      if (raw.length >= 2 && total !== 12)
        c.issue('COLUMNS_WIDTH_INVALID', 'data.columns', { total });
    }
    return { columns };
  },
  spacer: (d, c) => ({ size: oneOf(c, d, 'size', ['xs', 'sm', 'md', 'lg', 'xl'], 'md') }),
  html: (d, c) => {
    const raw = d['html'];
    if (typeof raw !== 'string') {
      c.issue(raw === undefined ? 'REQUIRED' : 'INVALID', 'data.html');
      return { html: '' };
    }
    if (raw.length > LIMITS.text) {
      c.issue('TOO_LONG', 'data.html', { max: LIMITS.text });
      return { html: '' };
    }
    const cleaned = sanitizeInline(raw, { html: true });
    if (cleaned.removed.length > 0)
      c.warn('CONTENT_STRIPPED', 'data.html', { removed: cleaned.removed });
    for (const entity of cleaned.entities) c.entity(entity, 'data.html');
    return { html: cleaned.html };
  },
};

export const isCatalogType = (type: string): type is BlockType =>
  (BLOCK_TYPES as readonly string[]).includes(type);

/** `custom:<app_identifier>.<type>` blocks of apps (§8.1.2). */
export const CUSTOM_BLOCK = /^custom:[a-z0-9][a-z0-9_-]{0,63}\.[a-z0-9][a-z0-9_-]{0,63}$/;
