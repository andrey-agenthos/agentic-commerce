import type { Page } from '@commerce/contracts';
import { docFromBlocks } from '../../attributes';
import { draftsOf, type AttributeDrafts } from '../../products';
import {
  deepEqual,
  entriesFromObject,
  entriesToObject,
  type MetadataEntry,
} from '../../../shared/form';
import type { PickerOption, RichTextEditor } from '../../../shared/inputs';

export type PageFormValues = {
  page_type_id: string;
  title: string;
  slug: string;
  excerpt: string;
  content: Parameters<typeof RichTextEditor>[0]['value'];
  /** Drafts by attribute id. */
  attributes: AttributeDrafts;
  /** ISO instants, "" for none. */
  published_at: string;
  unpublish_at: string;
  all_channels: boolean;
  channel_ids: string[];
  /** None or one page. */
  parent: PickerOption[];
  seo_title: string;
  seo_description: string;
  og_image: string | null;
  canonical_url: string;
  noindex: boolean;
  /** Separated by commas. */
  keywords: string;
  /** JSON text, "" for none. */
  structured_data: string;
  metadata: MetadataEntry[];
  private_metadata: MetadataEntry[];
};

export const optionalText = (text: string) => (text.trim() === '' ? null : text.trim());

const keywordsOf = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((word) => word.trim())
      .filter((word) => word !== ''),
  ),
];

/** The structured data of the JSON text; null when it is no JSON object. */
export function overridesFrom(text: string): Record<string, unknown> | null {
  if (text.trim() === '') return {};
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function pageFormValues(
  page: Page | null,
  defaults: { page_type_id: string; parentTitle: string | null },
): PageFormValues {
  return {
    page_type_id: page?.page_type.id ?? defaults.page_type_id,
    title: page?.title ?? '',
    slug: page?.slug ?? '',
    excerpt: page?.excerpt ?? '',
    content: docFromBlocks(page?.content ?? null),
    attributes: draftsOf(page?.attributes ?? []),
    published_at: page?.published_at ?? '',
    unpublish_at: page?.unpublish_at ?? '',
    all_channels: (page?.channel_visibility ?? 'all') === 'all',
    channel_ids: page?.channel_ids ?? [],
    parent: page?.parent_page_id
      ? [{ id: page.parent_page_id, label: defaults.parentTitle ?? page.parent_page_id }]
      : [],
    seo_title: page?.seo.title ?? '',
    seo_description: page?.seo.description ?? '',
    og_image: page?.seo.og_image_asset_id ?? null,
    canonical_url: page?.seo.canonical_url ?? '',
    noindex: page?.seo.noindex ?? false,
    keywords: page?.seo.keywords.join(', ') ?? '',
    structured_data:
      Object.keys(page?.seo.structured_data_overrides ?? {}).length === 0
        ? ''
        : JSON.stringify(page?.seo.structured_data_overrides, null, 2),
    metadata: entriesFromObject(page?.metadata ?? {}),
    private_metadata: entriesFromObject(page?.private_metadata ?? {}),
  };
}

/**
 * The settings that changed. The dates need `pages:publish`, and a parent a hierarchical model, so
 * neither is sent untouched.
 */
export function changedSettings(next: PageFormValues, base: PageFormValues) {
  const parent = next.parent[0]?.id ?? null;
  return {
    ...(next.published_at === base.published_at
      ? {}
      : { published_at: next.published_at === '' ? null : next.published_at }),
    ...(next.unpublish_at === base.unpublish_at
      ? {}
      : { unpublish_at: next.unpublish_at === '' ? null : next.unpublish_at }),
    ...(next.all_channels === base.all_channels && deepEqual(next.channel_ids, base.channel_ids)
      ? {}
      : {
          channel_visibility: next.all_channels ? ('all' as const) : ('selected' as const),
          channel_ids: next.all_channels ? [] : next.channel_ids,
        }),
    ...(parent === (base.parent[0]?.id ?? null) ? {} : { parent_page_id: parent }),
    ...(next.og_image === base.og_image ? {} : { og_image_asset_id: next.og_image }),
    ...(next.canonical_url.trim() === base.canonical_url
      ? {}
      : { canonical_url: optionalText(next.canonical_url) }),
    ...(next.keywords === base.keywords ? {} : { seo_keywords: keywordsOf(next.keywords) }),
    ...(next.structured_data === base.structured_data
      ? {}
      : { structured_data_overrides: overridesFrom(next.structured_data) ?? {} }),
    ...(deepEqual(next.metadata, base.metadata)
      ? {}
      : { metadata: entriesToObject(next.metadata) }),
    ...(deepEqual(next.private_metadata, base.private_metadata)
      ? {}
      : { private_metadata: entriesToObject(next.private_metadata) }),
  };
}
