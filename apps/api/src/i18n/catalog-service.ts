import { db, runInScope, schema, sql } from '@commerce/db';
import {
  aggregateCompleteness,
  buildManifest,
  buildNamespaceCatalog,
  catalogPath,
  compareVersions,
  contentHash,
  indexTranslations,
  manifestPath,
  namespaceCoveredBy,
  serializePayload,
  SOURCE_LOCALE,
  type CatalogLocale,
  type CatalogMessage,
  type CatalogNamespace,
  type CatalogTranslation,
  type InvalidTranslation,
  type NamespaceCatalog,
  type TranslationIndex,
} from '@commerce/messages/catalog';
import { analyzeIcu } from '@commerce/messages/tooling';
import { IMMUTABLE_CACHE, MANIFEST_CACHE, type CatalogStorage } from './catalog-storage.js';

const PLATFORM = { kind: 'platform' } as const;
/** Locales whose approved translations must all validate for the catalog to ship (BR-F26-50/51, §8.8 item 7). */
const STRICT_STATUSES: readonly string[] = ['ga', 'deprecated'];
const REPORTED_PROBLEMS = 50;

export type CatalogErrorCode =
  | 'RELEASE_UNKNOWN'
  | 'LOCALE_UNKNOWN'
  | 'LOCALE_NOT_BUILDABLE'
  | 'BUILD_UNKNOWN'
  | 'BUILD_NOT_PUBLISHABLE';

export class CatalogError extends Error {
  constructor(
    readonly code: CatalogErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CatalogError';
  }
}

type LocaleRow = typeof schema.uiLocale.$inferSelect;
type BuildRow = typeof schema.uiCatalogBuild.$inferSelect;
type MessageRow = typeof schema.uiMessage.$inferSelect;

const toLocale = (row: LocaleRow): CatalogLocale => ({
  code: row.code,
  status: row.status,
  is_pseudo: row.is_pseudo,
  direction: row.direction,
  fallback_chain: row.fallback_chain,
  plural_categories: row.plural_categories,
  ordinal_categories: row.ordinal_categories,
  surfaces: row.surfaces,
});

const toMessage = (row: MessageRow): CatalogMessage => ({
  key: row.key,
  namespace: row.namespace,
  source_text: row.source_text,
  source_hash: row.source_hash,
  placeholders: row.placeholders,
  allowed_tags: row.allowed_tags,
  max_length: row.max_length,
  status: row.status,
  introduced_in_version: row.introduced_in_version,
  invalidate_on_change: row.invalidate_on_change,
});

/** Everything a build or a report needs, read in one transaction. */
type CatalogData = {
  locales: ReadonlyMap<string, CatalogLocale>;
  localeRows: ReadonlyMap<string, LocaleRow>;
  namespaces: readonly (CatalogNamespace & { owner_module: string })[];
  messagesByNamespace: ReadonlyMap<string, CatalogMessage[]>;
  translations: TranslationIndex;
};

export type BuildStatus = 'building' | 'published' | 'failed';
export type BuildReportEntry = {
  id: string | null;
  locale: string;
  namespace: string;
  revision: number | null;
  /** `unchanged`: the content equals the latest build, no new revision was written. */
  result: 'built' | 'unchanged' | 'failed';
  status: BuildStatus | null;
  url: string | null;
  message_count: number;
  translated_count: number;
  completeness: number;
  error: Record<string, unknown> | null;
};
export type BuildReport = {
  version: string;
  entries: BuildReportEntry[];
  published: string[];
};

export type CoverageReport = {
  version: string;
  locales: {
    code: string;
    status: string;
    completeness: Record<string, number>;
    reviewed_completeness: Record<string, number>;
    namespaces: {
      namespace: string;
      surface: string;
      message_count: number;
      completeness: number;
      reviewed_completeness: number;
      outdated_count: number;
      missing_count: number;
    }[];
  }[];
};

const clip = <T>(items: readonly T[]): T[] => items.slice(0, REPORTED_PROBLEMS);

/**
 * F26 §8.5 catalog builds (F26.2). Reads the registry and the translations, writes one immutable
 * file per (version, locale, namespace) and a manifest per (version, locale), and records each in
 * `ui_catalog_build`. Runs in platform scope: the tables are global, only the platform writes them.
 */
export class CatalogService {
  constructor(
    private readonly storage: CatalogStorage,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ---------------------------------------------------------------------------------------
  // Reads

  /** `ui_i18n.locales`: the locales a caller may choose for `surface` (§8.1 `usable`, without staff and pseudo opt-in yet). */
  async usableLocales(surface: string): Promise<LocaleRow[]> {
    const rows = await db.select().from(schema.uiLocale).orderBy(schema.uiLocale.sort);
    return rows.filter(
      (row) => row.surfaces.includes(surface) && (row.status === 'beta' || row.status === 'ga'),
    );
  }

  async #load(version: string, localeCodes: readonly string[] | undefined): Promise<CatalogData> {
    return runInScope(PLATFORM, async () => {
      const release = await db
        .select({ version: schema.platformRelease.version })
        .from(schema.platformRelease)
        .where(sql`${schema.platformRelease.version} = ${version}`);
      if (release.length === 0) {
        throw new CatalogError('RELEASE_UNKNOWN', `Platform release "${version}" does not exist.`);
      }
      const localeRows = await db.select().from(schema.uiLocale);
      const byCode = new Map(localeRows.map((row) => [row.code, row]));
      const wanted = new Set<string>();
      for (const code of localeCodes ?? localeRows.map((row) => row.code)) {
        const row = byCode.get(code);
        if (row === undefined)
          throw new CatalogError('LOCALE_UNKNOWN', `Unknown locale "${code}".`);
        wanted.add(code);
        for (const member of row.fallback_chain) wanted.add(member);
      }
      const translationLocales = [...wanted].filter((code) => code !== SOURCE_LOCALE);
      const translations =
        translationLocales.length === 0
          ? []
          : await db
              .select()
              .from(schema.uiTranslation)
              .where(
                sql`${schema.uiTranslation.locale} IN (${sql.join(
                  translationLocales.map((code) => sql`${code}`),
                  sql`, `,
                )})`,
              );
      const namespaces = await db.select().from(schema.uiNamespace).orderBy(schema.uiNamespace.key);
      const messages = await db.select().from(schema.uiMessage);
      const messagesByNamespace = new Map<string, CatalogMessage[]>();
      for (const row of messages) {
        const list = messagesByNamespace.get(row.namespace) ?? [];
        list.push(toMessage(row));
        messagesByNamespace.set(row.namespace, list);
      }
      return {
        locales: new Map(localeRows.map((row) => [row.code, toLocale(row)])),
        localeRows: byCode,
        namespaces: namespaces.map((n) => ({
          key: n.key,
          surface: n.surface,
          owner_module: n.owner_module,
        })),
        messagesByNamespace,
        translations: indexTranslations(
          translations.map((t): CatalogTranslation => ({
            message_key: t.message_key,
            locale: t.locale,
            text: t.text,
            status: t.status,
            source_hash: t.source_hash,
          })),
        ),
      };
    });
  }

  /** Locales to build: the requested ones, or every locale that is not `planned` (§10.2). */
  #targets(data: CatalogData, requested: readonly string[] | undefined): CatalogLocale[] {
    if (requested === undefined) {
      return [...data.locales.values()].filter((locale) => locale.status !== 'planned');
    }
    return requested.map((code) => {
      const locale = data.locales.get(code);
      if (locale === undefined)
        throw new CatalogError('LOCALE_UNKNOWN', `Unknown locale "${code}".`);
      if (locale.status === 'planned') {
        throw new CatalogError(
          'LOCALE_NOT_BUILDABLE',
          `Locale "${code}" is planned: it is not built yet.`,
        );
      }
      return locale;
    });
  }

  #catalog(
    data: CatalogData,
    version: string,
    locale: CatalogLocale,
    namespace: CatalogNamespace,
  ): NamespaceCatalog {
    return buildNamespaceCatalog({
      version,
      locale,
      locales: data.locales,
      namespace,
      messages: data.messagesByNamespace.get(namespace.key) ?? [],
      translations: data.translations,
    });
  }

  /** §8.8 item 4: every source of the release must be valid ICU. Returns the problems. */
  #sourceProblems(data: CatalogData, version: string): { key: string; message: string }[] {
    const problems: { key: string; message: string }[] = [];
    for (const messages of data.messagesByNamespace.values()) {
      for (const m of messages) {
        if (m.status === 'removed' || compareVersions(m.introduced_in_version, version) > 0)
          continue;
        try {
          analyzeIcu(m.source_text);
        } catch (error) {
          problems.push({
            key: m.key,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    return problems;
  }

  // ---------------------------------------------------------------------------------------
  // Build

  /**
   * `ui_catalog.build(version, locales[])`. Writes a new revision for every (locale, namespace)
   * whose content changed, as `building`; with `publish` also publishes them (the release
   * pipeline path of §8.5). Republishing identical content writes nothing new (BR-F26-53).
   */
  async build(input: {
    version: string;
    locales?: readonly string[];
    publish?: boolean;
  }): Promise<BuildReport> {
    const { version } = input;
    const data = await this.#load(version, input.locales);
    const targets = this.#targets(data, input.locales);
    const sourceProblems = this.#sourceProblems(data, version);

    type Planned = {
      locale: string;
      namespace: string;
      failure?: Record<string, unknown>;
      body?: string;
      hash?: string;
      catalog?: NamespaceCatalog;
      warnings?: readonly InvalidTranslation[] | undefined;
    };
    const planned: Planned[] = [];
    for (const locale of targets) {
      const namespaces = data.namespaces.filter((ns) => namespaceCoveredBy(ns, locale));
      const catalogs = namespaces.map((ns) => ({
        ns,
        catalog: this.#catalog(data, version, locale, ns),
      }));
      const invalid = catalogs.flatMap(({ catalog }) => catalog.invalid);
      let failure: Record<string, unknown> | undefined;
      if (sourceProblems.length > 0) {
        failure = { code: 'SOURCE_INVALID', problems: clip(sourceProblems) };
      } else if (STRICT_STATUSES.includes(locale.status) && invalid.length > 0) {
        failure = { code: 'TRANSLATION_INVALID', invalid: clip(invalid) };
      }
      for (const { ns, catalog } of catalogs) {
        if (failure !== undefined) {
          planned.push({ locale: locale.code, namespace: ns.key, failure, catalog });
          continue;
        }
        const body = serializePayload(catalog.payload);
        planned.push({
          locale: locale.code,
          namespace: ns.key,
          body,
          hash: contentHash(body),
          catalog,
          ...(catalog.invalid.length > 0 ? { warnings: catalog.invalid } : {}),
        });
      }
    }

    // Files first, outside any transaction: an object that no row points to is harmless.
    const urls = new Map<string, string>();
    for (const item of planned) {
      if (item.body === undefined || item.hash === undefined) continue;
      const path = catalogPath(version, item.locale, item.namespace, item.hash);
      urls.set(
        `${item.locale}\u0000${item.namespace}`,
        await this.storage.put(path, item.body, IMMUTABLE_CACHE),
      );
    }

    const entries = await runInScope(PLATFORM, async () => {
      // One writer at a time: revisions are assigned from the current maximum.
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('ui_catalog_build'))`);
      const existing = await db
        .select()
        .from(schema.uiCatalogBuild)
        .where(sql`${schema.uiCatalogBuild.platform_version} = ${version}`);
      const group = new Map<string, BuildRow[]>();
      for (const row of existing) {
        const key = `${row.locale}\u0000${row.namespace}`;
        group.set(key, [...(group.get(key) ?? []), row]);
      }
      const now = this.clock();
      const report: BuildReportEntry[] = [];
      for (const item of planned) {
        const key = `${item.locale}\u0000${item.namespace}`;
        const rows = group.get(key) ?? [];
        const latest = rows
          .filter((row) => row.status !== 'failed')
          .sort((a, b) => b.revision - a.revision)[0];
        const count = item.catalog?.message_count ?? 0;
        const translated = item.catalog?.translated_count ?? 0;
        const completeness = item.catalog?.completeness ?? 0;
        if (
          item.failure === undefined &&
          latest !== undefined &&
          latest.content_hash === item.hash
        ) {
          report.push({
            id: latest.id,
            locale: item.locale,
            namespace: item.namespace,
            revision: latest.revision,
            result: 'unchanged',
            status: latest.status === 'published' ? 'published' : 'building',
            url: latest.url,
            message_count: count,
            translated_count: translated,
            completeness,
            error: null,
          });
          continue;
        }
        const revision = Math.max(0, ...rows.map((row) => row.revision)) + 1;
        const failed = item.failure !== undefined;
        const [row] = await db
          .insert(schema.uiCatalogBuild)
          .values({
            platform_version: version,
            locale: item.locale,
            namespace: item.namespace,
            revision,
            content_hash: failed ? '' : (item.hash ?? ''),
            url: failed ? '' : (urls.get(key) ?? ''),
            message_count: count,
            translated_count: translated,
            completeness: completeness.toFixed(4),
            status: failed ? 'failed' : 'building',
            error:
              item.failure ??
              (item.warnings ? { rejected_translations: clip(item.warnings) } : null),
            built_at: now,
          })
          .returning();
        if (row === undefined) throw new Error('ui_catalog_build insert returned no row.');
        group.set(key, [...rows, row]);
        report.push({
          id: row.id,
          locale: item.locale,
          namespace: item.namespace,
          revision,
          result: failed ? 'failed' : 'built',
          status: failed ? 'failed' : 'building',
          url: failed ? null : row.url,
          message_count: count,
          translated_count: translated,
          completeness,
          error: row.error,
        });
      }
      return report;
    });

    const result: BuildReport = { version, entries, published: [] };
    if (input.publish === true) {
      const ids = entries
        .filter((e) => e.id !== null && e.status !== 'failed')
        .map((e) => e.id as string);
      if (ids.length > 0) result.published = (await this.publish(ids)).locales;
      for (const entry of entries) {
        if (entry.id !== null && entry.status === 'building') entry.status = 'published';
      }
    }
    return result;
  }

  // ---------------------------------------------------------------------------------------
  // Publish

  /**
   * `ui_catalog.publish(build_ids)`: makes the builds current (the previous revision of each
   * namespace becomes `superseded`), rewrites the manifest of every affected (version, locale)
   * and refreshes `ui_locale.completeness`. Idempotent: a build that is already published stays.
   */
  async publish(buildIds: readonly string[]): Promise<{ locales: string[]; manifests: string[] }> {
    const now = this.clock();
    const affected = await runInScope(PLATFORM, async () => {
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('ui_catalog_build'))`);
      const builds = buildIds.length
        ? await db
            .select()
            .from(schema.uiCatalogBuild)
            .where(
              sql`${schema.uiCatalogBuild.id} IN (${sql.join(
                buildIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`,
            )
        : [];
      const found = new Set(builds.map((b) => b.id));
      const missing = buildIds.filter((id) => !found.has(id));
      if (missing.length > 0) {
        throw new CatalogError('BUILD_UNKNOWN', 'Some builds do not exist.', {
          build_ids: missing,
        });
      }
      const unpublishable = builds.filter(
        (b) => b.status === 'failed' || b.status === 'superseded',
      );
      if (unpublishable.length > 0) {
        throw new CatalogError(
          'BUILD_NOT_PUBLISHABLE',
          'Failed and superseded builds cannot be published.',
          {
            build_ids: unpublishable.map((b) => b.id),
          },
        );
      }
      for (const build of builds) {
        if (build.status === 'published') continue;
        await db
          .update(schema.uiCatalogBuild)
          .set({ status: 'superseded' })
          .where(
            sql`${schema.uiCatalogBuild.platform_version} = ${build.platform_version}
              AND ${schema.uiCatalogBuild.locale} = ${build.locale}
              AND ${schema.uiCatalogBuild.namespace} = ${build.namespace}
              AND ${schema.uiCatalogBuild.status} = 'published'
              AND ${schema.uiCatalogBuild.id} <> ${build.id}::uuid`,
          );
        await db
          .update(schema.uiCatalogBuild)
          .set({ status: 'published', published_at: now })
          .where(sql`${schema.uiCatalogBuild.id} = ${build.id}::uuid`);
      }
      return [...new Set(builds.map((b) => `${b.platform_version}\u0000${b.locale}`))].map(
        (pair) => {
          const [version, locale] = pair.split('\u0000') as [string, string];
          return { version, locale };
        },
      );
    });

    const manifests: string[] = [];
    for (const { version, locale } of affected) {
      manifests.push(await this.#writeManifest(version, locale));
    }
    for (const version of new Set(affected.map((a) => a.version))) {
      await this.#refreshCompleteness(
        version,
        affected.filter((a) => a.version === version).map((a) => a.locale),
      );
    }
    return { locales: [...new Set(affected.map((a) => a.locale))], manifests };
  }

  /** Writes `/i18n/{version}/{locale}/manifest.json` from the latest published build per namespace. */
  async #writeManifest(version: string, locale: string): Promise<string> {
    const { rows, localeRow } = await runInScope(PLATFORM, async () => ({
      rows: await db
        .select()
        .from(schema.uiCatalogBuild)
        .where(
          sql`${schema.uiCatalogBuild.platform_version} = ${version}
            AND ${schema.uiCatalogBuild.locale} = ${locale}
            AND ${schema.uiCatalogBuild.status} = 'published'`,
        ),
      localeRow: (
        await db
          .select()
          .from(schema.uiLocale)
          .where(sql`${schema.uiLocale.code} = ${locale}`)
      )[0],
    }));
    if (localeRow === undefined)
      throw new CatalogError('LOCALE_UNKNOWN', `Unknown locale "${locale}".`);
    const manifest = buildManifest(
      version,
      toLocale(localeRow),
      rows.map((row) => ({
        namespace: row.namespace,
        url: row.url,
        hash: row.content_hash,
        revision: row.revision,
        message_count: row.message_count,
        translated_count: row.translated_count,
      })),
    );
    return this.storage.put(
      manifestPath(version, locale),
      JSON.stringify(manifest),
      MANIFEST_CACHE,
    );
  }

  /** Recomputes the completeness cache of `ui_locale` (§5.1, §8.6). */
  async #refreshCompleteness(version: string, localeCodes: readonly string[]): Promise<void> {
    const data = await this.#load(version, localeCodes);
    const updates = localeCodes.map((code) => {
      const locale = data.locales.get(code);
      if (locale === undefined)
        throw new CatalogError('LOCALE_UNKNOWN', `Unknown locale "${code}".`);
      return { code, ...this.#localeStats(data, version, locale) };
    });
    await runInScope(PLATFORM, async () => {
      for (const u of updates) {
        await db
          .update(schema.uiLocale)
          .set({ completeness: u.completeness, reviewed_completeness: u.reviewed })
          .where(sql`${schema.uiLocale.code} = ${u.code}`);
      }
    });
  }

  #localeStats(data: CatalogData, version: string, locale: CatalogLocale) {
    const namespaces = data.namespaces
      .filter((ns) => namespaceCoveredBy(ns, locale))
      .map((ns) => ({ ns, catalog: this.#catalog(data, version, locale, ns) }));
    const rows = (pick: 'completeness' | 'reviewed_completeness') =>
      namespaces.map(({ ns, catalog }) => ({
        namespace: ns.key,
        surface: ns.surface,
        message_count: catalog.message_count,
        completeness: catalog[pick],
      }));
    return {
      completeness: aggregateCompleteness(rows('completeness')),
      reviewed: aggregateCompleteness(rows('reviewed_completeness')),
      namespaces,
    };
  }

  // ---------------------------------------------------------------------------------------
  // Report

  /** `ui_i18n.coverage_report(version)`: the completeness matrix with outdated and missing counts. */
  async coverageReport(version: string): Promise<CoverageReport> {
    const data = await this.#load(version, undefined);
    return {
      version,
      locales: [...data.locales.values()]
        .filter((locale) => !locale.is_pseudo && locale.code !== SOURCE_LOCALE)
        .map((locale) => {
          const stats = this.#localeStats(data, version, locale);
          return {
            code: locale.code,
            status: locale.status,
            completeness: stats.completeness,
            reviewed_completeness: stats.reviewed,
            namespaces: stats.namespaces.map(({ ns, catalog }) => ({
              namespace: ns.key,
              surface: ns.surface,
              message_count: catalog.message_count,
              completeness: catalog.completeness,
              reviewed_completeness: catalog.reviewed_completeness,
              outdated_count: catalog.outdated_count,
              missing_count: catalog.missing_count,
            })),
          };
        }),
    };
  }
}
