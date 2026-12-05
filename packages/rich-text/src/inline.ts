import { ENTITY_TYPES, isEntityId } from './ids.js';
import type { EntityRef } from './types.js';

/** §8.1.3. Everything else is unwrapped (content kept) except the elements in `DROPPED`. */
const ALLOWED = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'code',
  'mark',
  'sup',
  'sub',
  'br',
  'a',
  'span',
]);
const VOID = new Set(['br', 'img', 'hr']);
/** The `html` block (§8.1.2) also allows these; `iframe` only for allow-listed hosts. */
const HTML_ONLY = new Set([
  'div',
  'p',
  'img',
  'iframe',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'figure',
  'figcaption',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'hr',
  'pre',
  'small',
]);
/** Hosts an embedded frame may load from (the `embed` block's services, §8.1.2). */
export const EMBED_HOSTS: Record<string, readonly string[]> = {
  instagram: ['www.instagram.com', 'instagram.com'],
  tiktok: ['www.tiktok.com'],
  x: ['platform.twitter.com', 'twitframe.com', 'x.com'],
  spotify: ['open.spotify.com'],
  soundcloud: ['w.soundcloud.com'],
  google_maps: ['www.google.com', 'maps.google.com'],
  pinterest: ['assets.pinterest.com', 'www.pinterest.com'],
  vimeo: ['player.vimeo.com'],
  youtube: ['www.youtube.com', 'www.youtube-nocookie.com'],
};
export function embedHostAllowed(service: string, url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      (EMBED_HOSTS[service] ?? []).includes(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}
const ANY_EMBED_HOST = (url: string): boolean =>
  Object.keys(EMBED_HOSTS).some((service) => embedHostAllowed(service, url));
/** Elements whose content is code or markup, not text: removed with their content. */
const DROPPED = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'template',
  'noscript',
  'svg',
  'math',
  'title',
  'textarea',
  'select',
]);

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Decodes the entities of §8.1.3's "entities normalized": named basics and numeric forms. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (
        !Number.isFinite(code) ||
        code === 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      )
        return '';
      return String.fromCodePoint(code);
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

export const escapeText = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeAttribute = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Removes control characters and whitespace that browsers ignore inside a URL scheme. */
const compact = (value: string): string =>
  // eslint-disable-next-line no-control-regex -- the point is to strip C0 controls
  value.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, '');

export type Href =
  | { ok: true; href: string; entity?: Pick<EntityRef, 'entity_type' | 'id'> }
  | { ok: false; reason: string };

/** §8.1.3 `a[href]`: https, http, mailto, tel, relative `/`, `#anchor` and `entity:` links. */
export function validateHref(raw: string): Href {
  const href = decodeEntities(raw).trim();
  if (href === '') return { ok: false, reason: 'empty' };
  const probe = compact(href).toLowerCase();
  if (probe.startsWith('entity:')) {
    const match = /^entity:([a-z]+)\/([A-Za-z0-9_]+)$/.exec(compact(href));
    const type = match?.[1] as EntityRef['entity_type'] | undefined;
    const id = match?.[2];
    if (!type || !id || !ENTITY_TYPES.includes(type) || !isEntityId(type, id)) {
      return { ok: false, reason: 'entity_link_invalid' };
    }
    return { ok: true, href: `entity:${type}/${id}`, entity: { entity_type: type, id } };
  }
  if (/^(https?:|mailto:|tel:)/.test(probe)) {
    if (probe.startsWith('http') && !/^https?:\/\/[^/\s]/.test(probe))
      return { ok: false, reason: 'url_invalid' };
    return { ok: true, href };
  }
  if (probe.startsWith('//')) return { ok: false, reason: 'protocol_relative' };
  if (probe.startsWith('/') || probe.startsWith('#')) return { ok: true, href };
  return { ok: false, reason: 'scheme_not_allowed' };
}

export type InlineResult = {
  html: string;
  /** Short notes about what was removed or rewritten; empty when the input was already clean. */
  removed: string[];
  entities: Pick<EntityRef, 'entity_type' | 'id'>[];
};

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;

function attributesOf(source: string): Map<string, string> {
  const out = new Map<string, string>();
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const name = match[1]?.toLowerCase();
    if (name && !out.has(name)) out.set(name, match[2] ?? match[3] ?? match[4] ?? '');
  }
  return out;
}

/**
 * §8.1.3: keeps the allow-listed inline tags, rebuilds them without unknown attributes, unwraps
 * every other tag, removes script-like elements with their content, drops comments and
 * normalizes entities. Unbalanced markup is repaired, so the result is always well formed.
 */
export function sanitizeInline(input: string, options: { html?: boolean } = {}): InlineResult {
  const html = options.html === true;
  const removed: string[] = [];
  const entities: InlineResult['entities'] = [];
  const note = (what: string) => {
    if (!removed.includes(what)) removed.push(what);
  };
  const out: string[] = [];
  const open: string[] = [];
  let skipping: { tag: string; depth: number } | null = null;
  let last = 0;
  const text = (chunk: string) => {
    if (chunk === '' || skipping) return;
    out.push(escapeText(decodeEntities(chunk)));
  };
  TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN.exec(input)) !== null) {
    text(input.slice(last, match.index));
    last = match.index + match[0].length;
    const whole = match[0];
    const name = match[1]?.toLowerCase();
    if (name === undefined) {
      if (!skipping) note(whole.startsWith('<!--') ? 'comment' : 'markup');
      continue;
    }
    const closing = whole.startsWith('</');
    if (skipping) {
      if (name === skipping.tag) {
        if (closing) {
          skipping.depth -= 1;
          if (skipping.depth === 0) skipping = null;
        } else if (!whole.endsWith('/>')) skipping.depth += 1;
      }
      continue;
    }
    if (DROPPED.has(name) && !(html && name === 'iframe')) {
      note(name);
      if (!closing && !whole.endsWith('/>')) skipping = { tag: name, depth: 1 };
      continue;
    }
    if (!ALLOWED.has(name) && !(html && HTML_ONLY.has(name))) {
      note(name);
      continue;
    }
    if (closing) {
      const index = open.lastIndexOf(name);
      if (index === -1) {
        note(`/${name}`);
        continue;
      }
      while (open.length > index) out.push(`</${open.pop() ?? ''}>`);
      continue;
    }
    const attributes = attributesOf(match[2] ?? '');
    let tag = `<${name}`;
    if (name === 'a') {
      const raw = attributes.get('href');
      if (raw !== undefined) {
        const href = validateHref(raw);
        if (href.ok) {
          tag += ` href="${escapeAttribute(href.href)}"`;
          if (href.entity) entities.push(href.entity);
        } else note(`a[href:${href.reason}]`);
      }
      if (attributes.get('target')?.toLowerCase() === '_blank') {
        tag += ' target="_blank" rel="noopener noreferrer"';
      } else if (attributes.has('target')) note('a[target]');
      for (const attribute of attributes.keys()) {
        if (!['href', 'target', 'rel'].includes(attribute)) note(`a[${attribute}]`);
      }
    } else if (name === 'span') {
      const classes = (attributes.get('class') ?? '')
        .split(/\s+/)
        .filter((c) => /^cdx-[\w-]+$/.test(c));
      if (classes.length > 0) tag += ` class="${classes.join(' ')}"`;
      for (const attribute of attributes.keys()) {
        if (attribute !== 'class') note(`span[${attribute}]`);
      }
      if (attributes.has('class') && classes.length === 0) note('span[class]');
    } else if (html && name === 'img') {
      const src = attributes.get('src');
      const href = src === undefined ? null : validateHref(src);
      if (
        href?.ok &&
        !href.href.startsWith('mailto:') &&
        !href.href.startsWith('tel:') &&
        !href.href.startsWith('entity:') &&
        !href.href.startsWith('#')
      ) {
        tag += ` src="${escapeAttribute(href.href)}"`;
      } else {
        note('img[src]');
        continue;
      }
      if (attributes.has('alt'))
        tag += ` alt="${escapeAttribute(decodeEntities(attributes.get('alt') ?? ''))}"`;
      for (const key of ['width', 'height']) {
        const value = attributes.get(key);
        if (value !== undefined && /^\d{1,5}$/.test(value)) tag += ` ${key}="${value}"`;
      }
    } else if (html && name === 'iframe') {
      const src = decodeEntities(attributes.get('src') ?? '');
      if (!ANY_EMBED_HOST(src)) {
        note('iframe');
        if (!whole.endsWith('/>')) skipping = { tag: 'iframe', depth: 1 };
        continue;
      }
      tag += ` src="${escapeAttribute(src)}" loading="lazy"`;
    } else if (html && ['th', 'td'].includes(name)) {
      for (const key of ['colspan', 'rowspan']) {
        const value = attributes.get(key);
        if (value !== undefined && /^\d{1,2}$/.test(value)) tag += ` ${key}="${value}"`;
      }
    } else {
      for (const attribute of attributes.keys()) note(`${name}[${attribute}]`);
    }
    if (VOID.has(name)) {
      out.push(`${tag}>`);
    } else {
      out.push(`${tag}>`);
      open.push(name);
    }
  }
  text(input.slice(last));
  while (open.length > 0) out.push(`</${open.pop() ?? ''}>`);
  return { html: out.join(''), removed, entities };
}

/** Text with every tag removed and entities decoded: for fields that hold plain text. */
export function toPlain(input: string): string {
  const { html } = sanitizeInline(input);
  return decodeEntities(html.replace(/<br\s*\/?>/g, ' ').replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}
