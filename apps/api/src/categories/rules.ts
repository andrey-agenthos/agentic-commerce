import { ApiError, decodePublicId } from '@commerce/contracts';
import type { FacetConfigValue } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { invalid, notFound } from '../attributes/support.js';
import { lookupAssetFacts } from '../media/index.js';
import { normalizeRichText } from '../rich-text/rich-text.js';

// F08 §5.1 field rules shared by `category.create` and `category.update`.

export const SLUG_FORMAT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SLUG_LENGTH = 255;
export const LAYOUT_KEY_FORMAT = /^[a-z0-9_]{1,64}$/;

export const normalizeText = (text: string): string =>
  text.normalize('NFC').trim().replaceAll(/\s+/g, ' ');

export function checkName(name: string, field = 'name'): string {
  const clean = normalizeText(name);
  if (clean.length < 1 || clean.length > 250) throw invalid(field, 'invalid_length');
  return clean;
}

export function checkSlug(slug: string, field = 'slug'): string {
  if (!SLUG_FORMAT.test(slug) || slug.length > MAX_SLUG_LENGTH)
    throw invalid(field, 'invalid_slug');
  return slug;
}

/** `text` trimmed; empty means null. */
export function optionalText(text: string | null | undefined): string | null | undefined {
  if (text === undefined || text === null) return text;
  const clean = text.normalize('NFC').trim();
  return clean === '' ? null : clean;
}

export function checkCanonicalUrl(url: string | null | undefined): void {
  if (url === undefined || url === null) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw invalid('canonical_url', 'invalid_url');
  }
  if (parsed.protocol !== 'https:') throw invalid('canonical_url', 'https_required');
}

export function checkLayoutKey(key: string | null | undefined): void {
  if (key === undefined || key === null) return;
  if (!LAYOUT_KEY_FORMAT.test(key)) throw invalid('layout_key', 'invalid_format');
}

export function checkStructuredData(value: Record<string, unknown> | null | undefined): void {
  if (value === undefined || value === null) return;
  if (Buffer.byteLength(JSON.stringify(value)) > 16 * 1024) {
    throw new ApiError({ code: 'TOO_LONG', field: 'structured_data_overrides' });
  }
}

/**
 * An asset id of an image field: absent → undefined, null → null, else the raw uuid of a ready,
 * not-trashed image of the environment (NOT_FOUND / INVALID otherwise).
 */
export async function imageAsset(
  value: string | null | undefined,
  field: string,
): Promise<string | null | undefined> {
  if (value === undefined || value === null) return value;
  const uuid = decodePublicId('ast', value);
  if (uuid === undefined) throw notFound(field);
  const facts = (await lookupAssetFacts([value])).get(value);
  if (!facts) throw notFound(field);
  if (facts.trashed) throw invalid(field, 'asset_trashed');
  if (facts.kind !== 'image') throw invalid(field, 'kind_mismatch');
  return uuid;
}

/** A rich text description under the `catalog.description` policy (F21 §8.1.2). */
export async function richDescription(
  description: Record<string, unknown> | null | undefined,
  prefix: string,
): Promise<{ document: Record<string, unknown> | null; plaintext: string | null } | undefined> {
  if (description === undefined) return undefined;
  if (description === null) return { document: null, plaintext: null };
  const normalized = await normalizeRichText({
    document: description,
    policy: 'catalog.description',
    prefix,
    canWriteHtml: false,
  });
  return {
    document: normalized.document as unknown as Record<string, unknown>,
    plaintext: normalized.plaintext.slice(0, 100_000) || null,
  };
}

/**
 * The structural rules of `facet_config` (F08 §5.1.1); `checkFacetAttributes` covers the attribute
 * catalog.
 */
export function checkFacetConfig(config: FacetConfigValue, field = 'facet_config'): void {
  if (config.mode === 'inherit' && config.facets.length > 0) {
    throw invalid(`${field}.facets`, 'remove_facets_or_switch_mode');
  }
  if (config.mode !== 'extend' && config.hidden.length > 0) {
    throw invalid(`${field}.hidden`, 'hidden_needs_extend');
  }
  const seen = new Set<string>();
  for (const [index, facet] of config.facets.entries()) {
    const type = facet['type'];
    if (typeof type !== 'string')
      throw invalid(`${field}.facets[${String(index)}].type`, 'required');
    const key = `${type}|${typeof facet['attribute'] === 'string' ? facet['attribute'] : ''}`;
    if (seen.has(key)) throw invalid(`${field}.facets[${String(index)}]`, 'duplicate_facet');
    seen.add(key);
  }
}

/**
 * §5.1.1 `type = attribute`: the attribute (by slug or public id) exists and is filterable in the
 * storefront (AC-F08-18).
 */
export async function checkFacetAttributes(
  environmentId: string,
  config: FacetConfigValue,
  field = 'facet_config',
): Promise<void> {
  for (const [index, facet] of config.facets.entries()) {
    if (facet['type'] !== 'attribute') continue;
    const ref = facet['attribute'];
    const at = `${field}.facets[${String(index)}].attribute`;
    if (typeof ref !== 'string' || ref === '') throw invalid(at, 'required');
    const raw = decodePublicId('atr', ref);
    const rows = await db.execute<{ filterable: boolean }>(sql`
      select filterable_in_storefront as filterable from attribute
      where environment_id = ${environmentId}
        and ${raw === undefined ? sql`slug = ${ref}` : sql`id = ${raw}`} limit 1`);
    const found = rows.rows[0];
    if (!found) throw invalid(at, 'attribute_not_found');
    if (!found.filterable) throw invalid(at, 'attribute_not_filterable');
  }
}
