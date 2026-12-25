import { createHash } from 'node:crypto';
import {
  decodePublicId,
  encodePublicId,
  type SeoAuditCode,
  type SeoAuditConfig,
  type SeoAuditIssue,
} from '@commerce/contracts';
import { FIELD_POLICIES, normalizeDocument, type FieldPolicyKey } from '@commerce/rich-text';
import { plain, titleOf, type TitleSubject } from './seo-meta.js';
import type { presentSeoSettings } from './seo-settings.js';

// The checks of §8.9.2 (F21.10), without reading anything: seo-audit.ts loads what they look at.

export type Severity = SeoAuditIssue['severity'];
export type EntityType = SeoAuditIssue['entity']['type'];
export type Settings = ReturnType<typeof presentSeoSettings>;

export type Found = {
  code: SeoAuditCode;
  severity: Severity;
  entityType: EntityType;
  entityId: string;
  label: string;
  details: Record<string, unknown>;
  /** Set when the problem is in one channel or language only. */
  channelId?: string | null;
  locale?: string;
  /** Part of the fingerprint: what tells two issues of one code and entity apart. */
  detailKey?: string;
};

export type Subject = TitleSubject & {
  entityType: EntityType;
  entityId: string;
  publicId: string;
  slug: string;
  /** What the URL pattern takes: the path of a page or category, else the slug. */
  path: string;
  content: unknown;
  policy: FieldPolicyKey;
  /** The active channels it is visible in. */
  channels: ReadonlySet<string>;
  noindex: boolean;
  canonical: string | null;
  ogImage: string | null;
  /** Images of its own (not those in the content) with the alt text given there. */
  images: readonly { assetId: string; alt: string | null }[];
  videos: readonly string[];
  translations: readonly {
    locale: string;
    name: string | null;
    title: string | null;
    description: string | null;
    outdated: boolean;
  }[];
};

export type AuditChannel = {
  id: string;
  slug: string;
  baseUrl: string | null;
  defaultLocale: string;
  /** Its languages other than the one the content is written in. */
  locales: string[];
};
export type AuditAsset = {
  alt: string | null;
  width: number | null;
  height: number | null;
  external_status: string | null;
};
/** Where linked items are visible, by `<type>:<uuid>`; one that is missing does not exist. */
export type Targets = Map<string, { channels: ReadonlySet<string>; noindex: boolean }>;
export type ContentLink = {
  subject: Subject;
  key: string;
  type: string;
  publicId: string;
  blockId: string | null;
};

/** A link written as an address of the store (`/info/dostava`), not as an entity link. */
export type PathLink = { subject: Subject; path: string; blockId: string | null };

/** `audit_config.thresholds` defaults (§8.9.1). */
export const THRESHOLDS = {
  title_max: 60,
  title_min: 15,
  description_max: 160,
  description_min: 50,
  thin_content_words: { product: 50, category: 30, collection: 30, brand: 20, page: 150 },
  slug_max: 75,
  og_image_min_width: 1200,
  og_image_min_height: 630,
};
export type Thresholds = typeof THRESHOLDS;
export const UNUSED_DAYS = 365;

export const md5 = (text: string) => createHash('md5').update(text).digest('hex');
const words = (text: string | null) => (text ? text.split(/\s+/).filter(Boolean).length : 0);

/** Title, description, length and content checks of one item. */
export function entityChecks(
  subject: Subject,
  settings: Settings,
  storeName: string,
  limits: Thresholds,
): Found[] {
  const found: Found[] = [];
  const at = (code: SeoAuditCode, severity: Severity, details: Record<string, unknown> = {}) =>
    found.push({
      code,
      severity,
      entityType: subject.entityType,
      entityId: subject.entityId,
      label: subject.name.slice(0, 255),
      details,
    });
  const locale = 'default';
  const { title, description } = titleOf(subject, settings, locale, storeName, '');
  if (!subject.customTitle) at('MISSING_SEO_TITLE', 'info');
  if (!description) at('MISSING_META_DESCRIPTION', 'warning');
  if (title.length > limits.title_max)
    at('TITLE_TOO_LONG', 'warning', { length: title.length, max: limits.title_max });
  else if (title.length < limits.title_min)
    at('TITLE_TOO_SHORT', 'info', { length: title.length, min: limits.title_min });
  if (description && description.length > limits.description_max)
    at('DESCRIPTION_TOO_LONG', 'info', {
      length: description.length,
      max: limits.description_max,
    });
  else if (description && description.length < limits.description_min)
    at('DESCRIPTION_TOO_SHORT', 'info', {
      length: description.length,
      min: limits.description_min,
    });
  const thin: Partial<Record<EntityType, number>> = limits.thin_content_words;
  const minimum = thin[subject.entityType];
  const count = words(plain(subject.content));
  if (minimum !== undefined && count < minimum)
    at('THIN_CONTENT', 'info', { words: count, min: minimum });
  if (subject.slug.length > limits.slug_max)
    at('SLUG_TOO_LONG', 'info', { length: subject.slug.length, max: limits.slug_max });
  for (const block of blocksOf(subject.content)) {
    if (block.type === 'header' && (block.data as { level?: unknown }).level === 1)
      at('CONTENT_H1_PRESENT', 'info', { block_id: block.id ?? null });
  }
  return found;
}

type Block = { id?: string; type?: string; data?: Record<string, unknown> };
function blocksOf(document: unknown): Block[] {
  if (typeof document !== 'object' || document === null) return [];
  const blocks = (document as { blocks?: unknown }).blocks;
  return Array.isArray(blocks) ? (blocks as Block[]) : [];
}

/** `DUPLICATE_TITLE` / `DUPLICATE_DESCRIPTION` across all subjects (case-insensitive, trimmed). */
export function duplicates(
  subjects: readonly Subject[],
  settings: Settings,
  storeName: string,
): Found[] {
  const locale = 'default';
  const groups = { title: new Map<string, Subject[]>(), description: new Map<string, Subject[]>() };
  for (const subject of subjects) {
    const meta = titleOf(subject, settings, locale, storeName, '');
    const add = (map: Map<string, Subject[]>, value: string | null) => {
      const key = value?.trim().toLowerCase();
      if (!key) return;
      map.set(key, [...(map.get(key) ?? []), subject]);
    };
    add(groups.title, meta.title);
    add(groups.description, meta.description);
  }
  const found: Found[] = [];
  for (const [kind, map] of Object.entries(groups) as [
    'title' | 'description',
    typeof groups.title,
  ][]) {
    for (const group of map.values()) {
      if (group.length < 2) continue;
      const ids = group.map((subject) => subject.publicId).sort();
      for (const subject of group) {
        const others = ids.filter((id) => id !== subject.publicId).slice(0, 20);
        found.push({
          code: kind === 'title' ? 'DUPLICATE_TITLE' : 'DUPLICATE_DESCRIPTION',
          severity: kind === 'title' ? 'warning' : 'info',
          entityType: subject.entityType,
          entityId: subject.entityId,
          label: subject.name.slice(0, 255),
          details: { duplicates: others },
          detailKey: md5(ids.join(',')),
        });
      }
    }
  }
  return found;
}

/** The limits of the settings over the defaults. */
export function thresholdsOf(config: SeoAuditConfig): Thresholds {
  const own = config.thresholds ?? {};
  const words: Record<string, number> = { ...THRESHOLDS.thin_content_words };
  for (const [type, value] of Object.entries(own.thin_content_words ?? {})) {
    if (value !== undefined) words[type] = value;
  }
  return {
    title_max: own.title_max ?? THRESHOLDS.title_max,
    title_min: own.title_min ?? THRESHOLDS.title_min,
    description_max: own.description_max ?? THRESHOLDS.description_max,
    description_min: own.description_min ?? THRESHOLDS.description_min,
    thin_content_words: words as Thresholds['thin_content_words'],
    slug_max: own.slug_max ?? THRESHOLDS.slug_max,
    og_image_min_width: own.og_image_min_width ?? THRESHOLDS.og_image_min_width,
    og_image_min_height: own.og_image_min_height ?? THRESHOLDS.og_image_min_height,
  };
}

const issueOf = (
  subject: Subject,
  code: SeoAuditCode,
  severity: Severity,
  details: Record<string, unknown>,
): Found => ({
  code,
  severity,
  entityType: subject.entityType,
  entityId: subject.entityId,
  label: subject.name.slice(0, 255),
  details,
});

/**
 * The channels where the target is not visible although the source is; `[null]` when it is
 * visible nowhere (one problem, not one per channel).
 */
export function hiddenIn(
  source: ReadonlySet<string>,
  target: ReadonlySet<string>,
): (string | null)[] {
  if (source.size === 0) return [];
  if (target.size === 0) return [null];
  return [...source].filter((channel) => !target.has(channel));
}

/** Fields of a block that hold an address of their own. */
const ADDRESS_FIELDS = new Set(['href', 'link', 'source', 'url']);

/** The addresses in a block: links in its texts and the address fields. */
export function hrefsOf(value: unknown, field = ''): string[] {
  if (typeof value === 'string') {
    if (ADDRESS_FIELDS.has(field)) return [value];
    return [...value.matchAll(/<a\s[^>]*?href="([^"]*)"/g)].map((match) =>
      (match[1] ?? '').replaceAll('&amp;', '&'),
    );
  }
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    hrefsOf(item, Array.isArray(value) ? field : key),
  );
}

/** The path of an address on one of the store's hosts, without its query; null for others. */
export function internalPath(href: string, hosts: ReadonlySet<string>): string | null {
  const own = /^\/(?!\/)/.test(href);
  if (!own && !hosts.has(hostOf(href) ?? '')) return null;
  if (!URL.canParse(href, 'https://store.invalid')) return null;
  const { pathname } = new URL(href, 'https://store.invalid');
  // Files (`/katalog.pdf`) are the storefront's own.
  if (/\.[a-z0-9]{2,5}$/i.test(pathname)) return null;
  return pathname.replace(/(.)\/+$/, '$1');
}

/** The links of a description or page, with the block each is in, and its files. */
export function contentOf(
  subject: Subject,
  hosts: ReadonlySet<string>,
): {
  links: ContentLink[];
  paths: PathLink[];
  images: Subject['images'];
  videos: string[];
} {
  const nothing = { links: [], paths: [], images: [], videos: [] };
  if (blocksOf(subject.content).length === 0) return nothing;
  let content;
  try {
    content = normalizeDocument(subject.content, {
      policy: FIELD_POLICIES[subject.policy],
      canWriteHtml: true,
    });
  } catch {
    return nothing;
  }
  const { document, entity_refs: links, asset_refs: assets } = content;
  const files = (kind: string) => assets.filter((ref) => ref.kinds.includes(kind));
  const idOf = (ref: { asset_id: string }) => decodePublicId('ast', ref.asset_id) ?? [];
  return {
    links: links.flatMap((ref) => {
      const prefix = LINK_PREFIX[ref.entity_type];
      const id = prefix === undefined ? undefined : decodePublicId(prefix, ref.id);
      if (id === undefined) return [];
      const index = /^blocks\[(\d+)\]/.exec(ref.path)?.[1];
      return [
        {
          subject,
          key: `${ref.entity_type}:${id}`,
          type: ref.entity_type,
          publicId: ref.id,
          blockId: index === undefined ? null : (document.blocks[Number(index)]?.id ?? null),
        },
      ];
    }),
    paths: document.blocks.flatMap((block) =>
      hrefsOf(block.data).flatMap((href) => {
        const path = internalPath(href, hosts);
        return path === null ? [] : [{ subject, path, blockId: block.id ?? null }];
      }),
    ),
    images: files('image').flatMap((ref) => {
      const id = decodePublicId('ast', ref.asset_id);
      const alt = valueAt(document, ref.path.replace(/asset_id$/, 'alt_override'));
      return id === undefined ? [] : [{ assetId: id, alt: typeof alt === 'string' ? alt : null }];
    }),
    videos: files('external_video').flatMap(idOf),
  };
}

/** The value at a path the normalizer reports, e.g. `blocks[2].data.items[0].asset_id`. */
function valueAt(document: unknown, path: string): unknown {
  return path
    .split(/[.[\]]+/)
    .filter((key) => key !== '')
    .reduce<unknown>(
      (value, key) =>
        typeof value === 'object' && value !== null
          ? (value as Record<string, unknown>)[key]
          : undefined,
      document,
    );
}
const LINK_PREFIX: Record<string, string> = {
  product: 'prd',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
};

/** Alt texts, the size of the sharing image and external videos that went away. */
export function assetChecks(
  subject: Subject,
  assets: ReadonlyMap<string, AuditAsset>,
  limits: Thresholds,
): Found[] {
  const found: Found[] = [];
  const list = (ids: readonly string[]) => ({
    count: ids.length,
    assets: ids.slice(0, 20).map((id) => encodePublicId('ast', id)),
  });
  // An empty alt text marks a decorative image; none at all is the problem.
  const silent = [
    ...new Set(
      subject.images
        .filter((image) => {
          const asset = assets.get(image.assetId);
          return asset !== undefined && image.alt === null && asset.alt === null;
        })
        .map((image) => image.assetId),
    ),
  ];
  if (silent.length > 0) found.push(issueOf(subject, 'MISSING_ALT_TEXT', 'warning', list(silent)));
  const og = subject.ogImage === null ? undefined : assets.get(subject.ogImage);
  if (
    og?.width &&
    og.height &&
    (og.width < limits.og_image_min_width || og.height < limits.og_image_min_height)
  ) {
    found.push(
      issueOf(subject, 'OG_IMAGE_TOO_SMALL', 'info', {
        width: og.width,
        height: og.height,
        min_width: limits.og_image_min_width,
        min_height: limits.og_image_min_height,
      }),
    );
  }
  const gone = subject.videos.filter((id) => assets.get(id)?.external_status === 'unavailable');
  if (gone.length > 0) {
    found.push(issueOf(subject, 'EXTERNAL_VIDEO_UNAVAILABLE', 'warning', list(gone)));
  }
  return found;
}

/** Per language of the channels it is visible in: no translation, or one behind its source. */
export function translationChecks(subject: Subject, channels: readonly AuditChannel[]): Found[] {
  const locales = new Set(
    channels.filter(({ id }) => subject.channels.has(id)).flatMap((channel) => channel.locales),
  );
  return [...locales].flatMap((locale): Found[] => {
    const own = subject.translations.find((row) => row.locale === locale);
    const missing = [
      ...(own?.name ? [] : ['name']),
      // SEO texts only where the source has its own; otherwise the templates apply.
      ...(subject.customTitle && !own?.title ? ['seo_title'] : []),
      ...(subject.customDescription && !own?.description ? ['seo_description'] : []),
    ];
    return [
      ...(missing.length === 0
        ? []
        : [
            {
              ...issueOf(subject, 'MISSING_TRANSLATION', 'info', { fields: missing }),
              locale,
            },
          ]),
      ...(own?.outdated
        ? [{ ...issueOf(subject, 'OUTDATED_TRANSLATION', 'info', {}), locale }]
        : []),
    ];
  });
}

export function hostOf(url: string | null): string | null {
  if (url === null || !URL.canParse(url)) return null;
  return new URL(url).host.toLowerCase();
}

/** `CANONICAL_INVALID`: an absolute canonical URL on a host that is none of the store's. */
export function canonicalCheck(subject: Subject, hosts: ReadonlySet<string>): Found[] {
  const host = hostOf(subject.canonical);
  if (host === null || hosts.size === 0 || hosts.has(host)) return [];
  return [
    issueOf(subject, 'CANONICAL_INVALID', 'info', { url: subject.canonical, reason: 'other_host' }),
  ];
}

type RobotsRule = { allow: boolean; path: string; pattern: RegExp };

/** The Allow and Disallow rules robots.txt has for every crawler (`User-agent: *`). */
export function robotsRules(text: string): RobotsRule[] {
  const rules: RobotsRule[] = [];
  let applies = false;
  let inAgents = false;
  for (const raw of text.split('\n')) {
    const line = raw.split('#')[0]?.trim() ?? '';
    const at = line.indexOf(':');
    if (at < 0) continue;
    const name = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (name === 'user-agent') {
      // Agents on consecutive lines share the rules that follow.
      applies = value === '*' || (inAgents && applies);
      inAgents = true;
      continue;
    }
    inAgents = false;
    if (!applies || value === '' || (name !== 'allow' && name !== 'disallow')) continue;
    const anchored = value.endsWith('$');
    const body = (anchored ? value.slice(0, -1) : value)
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    rules.push({
      allow: name === 'allow',
      path: value,
      pattern: new RegExp(`^${body}${anchored ? '$' : ''}`),
    });
  }
  return rules;
}

/** The rule that closes a path: the longest match decides, Allow wins a tie (RFC 9309). */
export function blockingRule(rules: readonly RobotsRule[], path: string): string | null {
  let best: RobotsRule | undefined;
  for (const rule of rules) {
    if (!rule.pattern.test(path)) continue;
    if (
      best === undefined ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best === undefined || best.allow ? null : best.path;
}
