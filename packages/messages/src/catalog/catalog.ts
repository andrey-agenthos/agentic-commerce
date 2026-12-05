// F26 §8.5–8.6: the pure part of a catalog build. Given the messages, translations and locale
// rows, it decides what a locale serves, measures completeness and produces the payload of one
// namespace and the manifest of one (version, locale). Reading rows and uploading files is the
// caller's job (apps/api/src/i18n).
import { createHash } from 'node:crypto';
import { pseudoLocalize } from './pseudo.js';
import { validateText, type Issue } from '../validate.js';
import type { PlaceholderSpec } from '../types.js';

export const LOCALE_STATUSES = ['planned', 'alpha', 'beta', 'ga', 'deprecated'] as const;
export type LocaleStatus = (typeof LOCALE_STATUSES)[number];
export const TRANSLATION_STATUSES = [
  'machine',
  'draft',
  'translated',
  'reviewed',
  'approved',
] as const;
export type TranslationStatus = (typeof TRANSLATION_STATUSES)[number];
export const MESSAGE_STATUSES = ['active', 'deprecated', 'removed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** The source language: its catalog is the English source texts. */
export const SOURCE_LOCALE = 'en';
/** Format marker in `meta.format`: values are ICU MessageFormat strings, validated at build time. */
export const CATALOG_FORMAT = 'icu';

export interface CatalogLocale {
  readonly code: string;
  readonly status: LocaleStatus;
  readonly is_pseudo: boolean;
  readonly direction: 'ltr' | 'rtl';
  readonly fallback_chain: readonly string[];
  readonly plural_categories: readonly string[];
  readonly ordinal_categories: readonly string[];
  readonly surfaces: readonly string[];
}

export interface CatalogNamespace {
  readonly key: string;
  readonly surface: string;
}

export interface CatalogMessage {
  readonly key: string;
  readonly namespace: string;
  readonly source_text: string;
  readonly source_hash: string;
  readonly placeholders: readonly PlaceholderSpec[];
  readonly allowed_tags: readonly string[];
  readonly max_length: number | null;
  readonly status: MessageStatus;
  readonly introduced_in_version: string;
  readonly invalidate_on_change: boolean;
}

export interface CatalogTranslation {
  readonly message_key: string;
  readonly locale: string;
  readonly text: string;
  readonly status: TranslationStatus;
  readonly source_hash: string;
}

// ---------------------------------------------------------------------------------------------
// Versions and locale rules

/** Compares `major.minor.patch` versions (the `platform_release.version` format). */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** Locales that exist for storefront texts only serve machine translations too (BR-F26-20). */
export const isStorefrontOnly = (locale: Pick<CatalogLocale, 'surfaces'>): boolean =>
  locale.surfaces.length > 0 && locale.surfaces.every((s) => s === 'storefront_messages');

/** BR-F26-20: the translation statuses a locale serves. `planned` locales are not built. */
export function servableStatuses(
  locale: Pick<CatalogLocale, 'status' | 'surfaces'>,
): readonly TranslationStatus[] {
  if (locale.status === 'planned') return [];
  if (locale.status === 'alpha' || isStorefrontOnly(locale)) return TRANSLATION_STATUSES;
  return ['translated', 'reviewed', 'approved'];
}

/** Whether a namespace of `surface` is part of the catalog of `locale` (§8.5 "surface covers l"). */
export const namespaceCoveredBy = (
  namespace: Pick<CatalogNamespace, 'surface'>,
  locale: Pick<CatalogLocale, 'surfaces'>,
): boolean => namespace.surface === 'shared' || locale.surfaces.includes(namespace.surface);

/** F26 §5.1 constraints on `fallback_chain` that SQL cannot state: members, order, cycles. */
export function fallbackChainProblem(
  code: string,
  chain: readonly string[],
  known: ReadonlyMap<string, readonly string[]>,
): string | undefined {
  if (chain.length === 0 || chain.length > 4) return 'the chain has one to four locales';
  if (chain[chain.length - 1] !== SOURCE_LOCALE) return 'the last locale of the chain is "en"';
  if (code === SOURCE_LOCALE && chain.length !== 1) return '"en" falls back to itself only';
  for (const member of chain) {
    if (member !== code && !known.has(member)) return `"${member}" is not a locale`;
  }
  const seen = new Set<string>([code]);
  for (const member of chain) {
    if (member === code && code !== SOURCE_LOCALE) return 'the chain contains the locale itself';
    if (seen.has(member) && member !== SOURCE_LOCALE) return `"${member}" is repeated`;
    seen.add(member);
    // A member must not lead back to this locale.
    if (member !== SOURCE_LOCALE && (known.get(member) ?? []).includes(code))
      return `"${member}" falls back to "${code}"`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Resolution (BR-F26-20 without overrides)

export interface TranslationIndex {
  get(locale: string, key: string): CatalogTranslation | undefined;
}

export function indexTranslations(translations: readonly CatalogTranslation[]): TranslationIndex {
  const map = new Map<string, CatalogTranslation>();
  for (const t of translations) map.set(`${t.locale}\u0000${t.message_key}`, t);
  return { get: (locale, key) => map.get(`${locale}\u0000${key}`) };
}

export interface Resolved {
  readonly text: string;
  /** The locale the text comes from; `en` is the source text. */
  readonly from: string;
}

/** A translation is outdated when its source hash is not the message's (BR-F26-04). */
export const isOutdated = (t: CatalogTranslation, m: CatalogMessage): boolean =>
  t.source_hash !== m.source_hash;

/**
 * §8.2 without overrides: the locale, then its fallback chain, then the English source. An
 * outdated translation is still served unless the message has `invalidate_on_change`.
 */
export function resolveMessage(
  message: CatalogMessage,
  locale: CatalogLocale,
  locales: ReadonlyMap<string, CatalogLocale>,
  translations: TranslationIndex,
  rejected: ReadonlySet<string> = new Set(),
): Resolved {
  for (const code of [locale.code, ...locale.fallback_chain]) {
    if (code === SOURCE_LOCALE) break;
    const holder = code === locale.code ? locale : locales.get(code);
    if (holder === undefined) continue;
    const t = translations.get(code, message.key);
    if (t === undefined || !servableStatuses(holder).includes(t.status)) continue;
    if (rejected.has(`${code}\u0000${message.key}`)) continue;
    if (message.invalidate_on_change && isOutdated(t, message)) continue;
    return { text: t.text, from: code };
  }
  return { text: message.source_text, from: SOURCE_LOCALE };
}

// ---------------------------------------------------------------------------------------------
// Namespace build

export interface InvalidTranslation {
  readonly key: string;
  readonly locale: string;
  readonly errors: readonly Pick<Issue, 'code' | 'message'>[];
}

export interface NamespaceCatalog {
  readonly payload: CatalogPayload;
  /** Active keys of the namespace (`ui_catalog_build.message_count`). */
  readonly message_count: number;
  /** Keys served from the locale itself, not from a fallback. */
  readonly translated_count: number;
  /** §8.6, as a fraction of active keys. */
  readonly completeness: number;
  /** Same, counting translations with status `reviewed` or `approved`. */
  readonly reviewed_completeness: number;
  /** Active keys with a servable translation of this locale whose source has changed since. */
  readonly outdated_count: number;
  /** Active keys with no servable translation of this locale (English or a fallback is shown). */
  readonly missing_count: number;
  readonly invalid: readonly InvalidTranslation[];
}

export interface CatalogPayload {
  readonly meta: {
    readonly version: string;
    readonly locale: string;
    readonly namespace: string;
    readonly format: typeof CATALOG_FORMAT;
    readonly direction: 'ltr' | 'rtl';
    readonly plural_rules: {
      readonly cardinal: readonly string[];
      readonly ordinal: readonly string[];
    };
  };
  readonly messages: Readonly<Record<string, string>>;
}

export interface BuildInput {
  readonly version: string;
  readonly locale: CatalogLocale;
  readonly locales: ReadonlyMap<string, CatalogLocale>;
  readonly namespace: CatalogNamespace;
  /** Every message of the namespace, any status. */
  readonly messages: readonly CatalogMessage[];
  readonly translations: TranslationIndex;
}

const ratio = (part: number, whole: number): number =>
  whole === 0 ? 1 : Math.round((part / whole) * 10_000) / 10_000;

/** The messages a build for `version` ships: not removed, introduced by then (§8.5). */
export const buildKeys = (messages: readonly CatalogMessage[], version: string) =>
  messages
    .filter((m) => m.status !== 'removed' && compareVersions(m.introduced_in_version, version) <= 0)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

export function buildNamespaceCatalog(input: BuildInput): NamespaceCatalog {
  const { version, locale, locales, namespace, translations } = input;
  const keys = buildKeys(input.messages, version);
  const active = keys.filter((m) => m.status === 'active');
  const invalid: InvalidTranslation[] = [];
  const rejected = new Set<string>();

  // Pseudo-locales and the source locale have no translations to validate.
  if (!locale.is_pseudo && locale.code !== SOURCE_LOCALE) {
    for (const code of [locale.code, ...locale.fallback_chain]) {
      const holder = code === locale.code ? locale : locales.get(code);
      if (code === SOURCE_LOCALE || holder === undefined) continue;
      for (const m of keys) {
        const t = translations.get(code, m.key);
        if (t === undefined || !servableStatuses(holder).includes(t.status)) continue;
        const result = validateText({ ...m, max_length: m.max_length ?? undefined }, t.text, code);
        if (!result.ok) {
          rejected.add(`${code}\u0000${m.key}`);
          invalid.push({
            key: m.key,
            locale: code,
            errors: result.errors.map(({ code: c, message }) => ({ code: c, message })),
          });
        }
      }
    }
  }

  const messages: Record<string, string> = {};
  let translated = 0;
  let complete = 0;
  let reviewed = 0;
  let outdated = 0;
  let missing = 0;
  for (const m of keys) {
    if (locale.is_pseudo) {
      messages[m.key] = pseudoLocalize(locale.code, m.source_text);
      continue;
    }
    const resolved = resolveMessage(m, locale, locales, translations, rejected);
    messages[m.key] = resolved.text;
    if (m.status === 'active' && locale.code !== SOURCE_LOCALE && resolved.from !== locale.code) {
      missing += 1;
    }
    if (resolved.from !== locale.code && locale.code !== SOURCE_LOCALE) continue;
    if (m.status !== 'active') continue;
    translated += 1;
    if (locale.code === SOURCE_LOCALE) {
      complete += 1;
      reviewed += 1;
      continue;
    }
    const t = translations.get(locale.code, m.key);
    if (t !== undefined && !isOutdated(t, m)) {
      complete += 1;
      if (t.status === 'reviewed' || t.status === 'approved') reviewed += 1;
    } else outdated += 1;
  }

  const count = active.length;
  const pseudo = locale.is_pseudo;
  return {
    payload: {
      meta: {
        version,
        locale: locale.code,
        namespace: namespace.key,
        format: CATALOG_FORMAT,
        direction: locale.direction,
        plural_rules: { cardinal: locale.plural_categories, ordinal: locale.ordinal_categories },
      },
      messages,
    },
    message_count: count,
    translated_count: pseudo ? count : translated,
    completeness: pseudo ? 1 : ratio(complete, count),
    reviewed_completeness: pseudo ? 1 : ratio(reviewed, count),
    outdated_count: pseudo ? 0 : outdated,
    missing_count: pseudo ? 0 : missing,
    invalid,
  };
}

// ---------------------------------------------------------------------------------------------
// Files

/** Canonical JSON: the same content always gives the same bytes and hash. */
export function serializePayload(payload: CatalogPayload): string {
  return JSON.stringify(payload);
}

export const contentHash = (body: string): string =>
  createHash('sha256').update(body).digest('hex');

/** Immutable object path of a namespace catalog (§5.6). */
export const catalogPath = (version: string, locale: string, namespace: string, hash: string) =>
  `i18n/${version}/${locale}/${namespace}.${hash.slice(0, 16)}.json`;

export const manifestPath = (version: string, locale: string) =>
  `i18n/${version}/${locale}/manifest.json`;

export interface ManifestEntry {
  readonly namespace: string;
  readonly url: string;
  readonly hash: string;
  readonly revision: number;
  readonly message_count: number;
  readonly translated_count: number;
}

export interface Manifest {
  readonly version: string;
  readonly locale: string;
  /** The highest namespace revision: changes whenever any namespace is republished. */
  readonly revision: number;
  readonly direction: 'ltr' | 'rtl';
  readonly fallback_chain: readonly string[];
  readonly namespaces: Readonly<Record<string, Omit<ManifestEntry, 'namespace'>>>;
}

export function buildManifest(
  version: string,
  locale: Pick<CatalogLocale, 'code' | 'direction' | 'fallback_chain'>,
  entries: readonly ManifestEntry[],
): Manifest {
  const sorted = [...entries].sort((a, b) => (a.namespace < b.namespace ? -1 : 1));
  return {
    version,
    locale: locale.code,
    revision: Math.max(0, ...sorted.map((e) => e.revision)),
    direction: locale.direction,
    fallback_chain: locale.fallback_chain,
    namespaces: Object.fromEntries(sorted.map(({ namespace, ...rest }) => [namespace, rest])),
  };
}

// ---------------------------------------------------------------------------------------------
// Completeness of a locale (§8.6)

export interface NamespaceCompleteness {
  readonly namespace: string;
  readonly surface: string;
  readonly message_count: number;
  readonly completeness: number;
}

/**
 * `{namespace: fraction}` plus `_dashboard` (weighted by key count over the namespaces with
 * surface `dashboard`) and `_overall` (all namespaces the locale covers).
 */
export function aggregateCompleteness(
  rows: readonly NamespaceCompleteness[],
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const row of rows) result[row.namespace] = row.completeness;
  const weighted = (subset: readonly NamespaceCompleteness[]) => {
    const total = subset.reduce((sum, r) => sum + r.message_count, 0);
    const done = subset.reduce((sum, r) => sum + r.completeness * r.message_count, 0);
    return ratio(done, total);
  };
  result._dashboard = weighted(rows.filter((r) => r.surface === 'dashboard'));
  result._overall = weighted(rows);
  return result;
}
