import { decodePublicId, encodePublicId } from '@commerce/contracts';
import type { OperationContext } from '../gateway/handlers.js';
import { invalid, notFound } from '../attributes/support.js';
import type { SearchDependencies } from './ports.js';

// Shared helpers of the F22.1 configuration handlers.

export const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();
export const isoRequired = (value: Date | string): string => new Date(value).toISOString();

export const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

export const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});
export const creatorColumns = (context: OperationContext) => ({
  created_by_type: context.principal.actor.type,
  created_by_id: context.principal.actor.id,
  ...actorColumns(context),
});

/**
 * F22 §8.3 `normalize_query`: NFKC → lowercase → trim → collapse whitespace → strip punctuation
 * at both ends. Used for synonym terms, redirect and rule queries alike.
 */
export function normalizeQuery(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .replaceAll(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '');
}

/** Normalized, de-duplicated terms in input order; an empty or too long one is INVALID. */
export function normalizeTerms(
  terms: readonly string[],
  field: string,
  limits: { maxLength?: number; maxTokens?: number } = {},
): string[] {
  const maxLength = limits.maxLength ?? 200;
  const out: string[] = [];
  terms.forEach((term, index) => {
    const at = `${field}[${String(index)}]`;
    const value = normalizeQuery(term);
    if (value.length === 0) throw invalid(at, 'empty');
    if (value.length > maxLength) throw invalid(at, 'too_long', { max: maxLength });
    if (limits.maxTokens !== undefined && value.split(' ').length > limits.maxTokens) {
      throw invalid(at, 'too_many_tokens', { max: limits.maxTokens });
    }
    if (!out.includes(value)) out.push(value);
  });
  return out;
}

/** A public id with the given prefix → raw uuid; NOT_FOUND names the field when it is not one. */
export function rawId(prefix: string, ref: string, field: string): string {
  const id = decodePublicId(prefix, ref);
  if (id === undefined) throw notFound(field);
  return id;
}

export const publicId = encodePublicId;

/** Channel refs (`chn_…` or slug) → raw ids, in order; an unknown one is NOT_FOUND. */
export async function channelIds(
  deps: SearchDependencies,
  environmentId: string,
  refs: readonly string[],
  field: string,
): Promise<string[]> {
  const found = await deps.channels.resolve(environmentId, refs);
  const out: string[] = [];
  refs.forEach((ref, index) => {
    const id = found.get(ref);
    if (id === undefined) throw notFound(`${field}[${String(index)}]`);
    if (!out.includes(id)) out.push(id);
  });
  return out;
}

/** BCP 47-ish locale tags as stored: lowercase language, region as given. */
export function locales(values: readonly string[], field: string): string[] {
  const out: string[] = [];
  values.forEach((value, index) => {
    if (!/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(value)) {
      throw invalid(`${field}[${String(index)}]`, 'locale');
    }
    if (!out.includes(value)) out.push(value);
  });
  return out;
}

export function window(
  startsAt: string | null | undefined,
  endsAt: string | null | undefined,
): void {
  if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
    throw invalid('ends_at', 'before_start');
  }
}
