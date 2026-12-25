import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  MAX_BRANDS_PER_ENVIRONMENT,
  resolveList,
  categoryError,
  type Brand,
  type ListSpec,
  type brandAssignProducts,
  type brandCreate,
  type brandDelete,
  type brandGet,
  type brandList,
  type brandMerge,
  type brandReorder,
  type brandUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import { freeSlug, slugBase } from '../attributes/rules.js';
import {
  checkCanonicalUrl,
  checkName,
  checkSlug,
  checkStructuredData,
  imageAsset,
  optionalText,
  richDescription,
} from '../categories/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { rewriteRuleValues } from '../collections/rule-rewrite.js';
import type { BrandDependencies } from './ports.js';

// F08 §5.10, §9.4 brands (slice F08.6): CRUD, merge, GPSR data, assignment of products.

type BrandRow = schema.BrandRow;
type CreateInput = Parameters<OperationHandler<typeof brandCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof brandUpdate>>[0];
type Insert = typeof schema.brand.$inferInsert;

const brd = (id: string) => encodePublicId('brd', id);
const ast = (id: string | null) => (id === null ? null : encodePublicId('ast', id));

/** Member states of the EU (ISO 3166-1 alpha-2); a manufacturer elsewhere needs an EU responsible person (BR-F08-53). */
const EU_COUNTRIES = new Set([
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
]);

export const BRAND_CHANGE_FIELDS = [
  'name',
  'slug',
  'description',
  'logo_asset_id',
  'logo_dark_asset_id',
  'banner_asset_id',
  'website_url',
  'country_of_origin',
  'is_visible',
  'is_featured',
  'sort_order',
  'manufacturer_legal_name',
  'manufacturer_address',
  'manufacturer_email',
  'manufacturer_contact_url',
  'eu_responsible_person',
  'seo_title',
  'seo_description',
  'seo_keywords',
  'og_image_asset_id',
  'canonical_url',
  'noindex',
  'structured_data_overrides',
  'external_reference',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    is_visible: ['eq'],
    is_featured: ['eq'],
    country_of_origin: ['eq', 'neq', 'in', 'nin'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    product_count: ['eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  },
  sortable: ['sort_order', 'name', 'created_at', 'updated_at', 'product_count'],
  defaultSort: [{ field: 'sort_order' }, { field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort_order: sql`sort_order`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  product_count: sql`product_count`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'brd' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  is_visible: { expr: sql`is_visible`, type: 'boolean' },
  is_featured: { expr: sql`is_featured`, type: 'boolean' },
  country_of_origin: { expr: sql`country_of_origin`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
  product_count: { expr: sql`product_count`, type: 'number' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

export const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** A unique index violation as the `UNIQUE` error of the field. */
export function uniqueViolation(error: unknown, field: string): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') {
      return new ApiError({ code: 'UNIQUE', field });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

export function brandSourceHash(row: BrandRow): string {
  return JSON.stringify([row.name, row.description_plaintext, row.seo_title, row.seo_description]);
}

/** `brd_…`, `slug:` or `ext:` → the row (NOT_FOUND otherwise). */
export async function findBrand(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<BrandRow> {
  let where;
  if (ref.startsWith('slug:')) where = eq(schema.brand.slug, ref.slice(5));
  else if (ref.startsWith('ext:')) where = eq(schema.brand.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('brd', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.brand.id, id);
  }
  const query = db
    .select()
    .from(schema.brand)
    .where(and(eq(schema.brand.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

/** Recounts `product_count` of the brands (non-deleted products). */
export async function recountBrands(environmentId: string, brandIds: readonly string[]) {
  if (brandIds.length === 0) return;
  await db.execute(sql`
    update brand b set product_count = (
      select count(*) from product p
      where p.environment_id = b.environment_id and p.brand_id = b.id and p.deleted_at is null)
    where b.environment_id = ${environmentId} and b.id in (${sql.join(
      brandIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
}

export function brandWarnings(row: BrandRow): Brand['warnings'] {
  const address = row.manufacturer_address;
  const country = address && typeof address['country'] === 'string' ? address['country'] : null;
  if (
    country !== null &&
    !EU_COUNTRIES.has(country.toUpperCase()) &&
    row.eu_responsible_person === null
  ) {
    return [{ code: 'GPSR_EU_RESPONSIBLE_PERSON_MISSING', field: 'eu_responsible_person' }];
  }
  return [];
}

export async function presentBrands(rows: readonly BrandRow[]): Promise<Brand[]> {
  if (rows.length === 0) return [];
  const translations = await db
    .select()
    .from(schema.brandTranslation)
    .where(
      inArray(
        schema.brandTranslation.brand_id,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(schema.brandTranslation.locale);
  const byBrand = new Map<string, schema.BrandTranslationRow[]>();
  for (const row of translations) {
    const list = byBrand.get(row.brand_id) ?? [];
    list.push(row);
    byBrand.set(row.brand_id, list);
  }
  return rows.map((row) => ({
    id: brd(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    logo_asset_id: ast(row.logo_asset_id),
    logo_dark_asset_id: ast(row.logo_dark_asset_id),
    banner_asset_id: ast(row.banner_asset_id),
    website_url: row.website_url,
    country_of_origin: row.country_of_origin,
    is_visible: row.is_visible,
    is_featured: row.is_featured,
    sort_order: row.sort_order,
    manufacturer_legal_name: row.manufacturer_legal_name,
    manufacturer_address: row.manufacturer_address,
    manufacturer_email: row.manufacturer_email,
    manufacturer_contact_url: row.manufacturer_contact_url,
    eu_responsible_person: row.eu_responsible_person,
    seo: {
      title: row.seo_title,
      description: row.seo_description,
      keywords: row.seo_keywords ?? [],
      og_image_asset_id: ast(row.og_image_asset_id),
      canonical_url: row.canonical_url,
      noindex: row.noindex,
      structured_data_overrides: row.structured_data_overrides,
    },
    product_count: row.product_count,
    external_reference: row.external_reference,
    translations: (byBrand.get(row.id) ?? []).map((t) => ({
      locale: t.locale,
      name: t.name,
      slug: t.slug,
      description: t.description,
      seo_title: t.seo_title,
      seo_description: t.seo_description,
      status: t.status,
      translated_by: t.translated_by,
      is_outdated: t.source_hash !== brandSourceHash(row),
    })),
    warnings: brandWarnings(row),
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  }));
}

/** The event payload: the admin shape without private metadata and warnings. */
async function snapshotOf(row: BrandRow) {
  const [presented] = await presentBrands([row]);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- private metadata and warnings are dropped from events
  const { private_metadata: _private, warnings: _warnings, ...rest } = presented;
  return rest;
}

const HTTPS_URL = (value: string, field: string, max = 2048) => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw invalid(field, 'invalid_url');
  }
  if (parsed.protocol !== 'https:' || value.length > max) throw invalid(field, 'https_required');
  return value;
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function brandHandlers(deps: BrandDependencies) {
  async function taken(
    column: 'slug' | 'external_reference' | 'name',
    environmentId: string,
    value: string,
    ignoreId?: string,
  ) {
    const lhs = column === 'name' ? sql`lower(name)` : sql.raw(column);
    const rhs = column === 'name' ? sql`lower(${value})` : sql`${value}`;
    const rows = await db.execute(sql`select 1 from brand
      where environment_id = ${environmentId} and ${lhs} = ${rhs}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function fieldColumns(
    input: CreateInput | UpdateInput,
    current: BrandRow | undefined,
    environmentId: string,
  ): Promise<Partial<Insert>> {
    const out: Partial<Insert> = {};
    const description = await richDescription(input.description, 'description');
    if (description) {
      out.description = description.document;
      out.description_plaintext = description.plaintext;
    }
    for (const key of [
      'logo_asset_id',
      'logo_dark_asset_id',
      'banner_asset_id',
      'og_image_asset_id',
    ] as const) {
      if (input[key] !== undefined) out[key] = await imageAsset(input[key], key);
    }
    if (input.website_url !== undefined) {
      out.website_url =
        input.website_url === null ? null : HTTPS_URL(input.website_url, 'website_url');
    }
    if (input.country_of_origin !== undefined) {
      if (input.country_of_origin === null) out.country_of_origin = null;
      else {
        const code = input.country_of_origin.toUpperCase();
        const rows = await db.execute(sql`select 1 from country where code = ${code} limit 1`);
        if (rows.rows.length === 0) throw invalid('country_of_origin', 'unknown_country');
        out.country_of_origin = code;
      }
    }
    if (input.is_visible !== undefined) out.is_visible = input.is_visible;
    if (input.is_featured !== undefined) out.is_featured = input.is_featured;
    if (input.sort_order !== undefined) out.sort_order = input.sort_order;
    if (input.manufacturer_legal_name !== undefined) {
      out.manufacturer_legal_name = optionalText(input.manufacturer_legal_name) ?? null;
    }
    if (input.manufacturer_address !== undefined) {
      const address = input.manufacturer_address;
      if (address !== null && typeof address['country'] !== 'string') {
        throw invalid('manufacturer_address.country', 'required');
      }
      out.manufacturer_address = address;
    }
    if (input.manufacturer_email !== undefined) {
      if (input.manufacturer_email !== null && !EMAIL.test(input.manufacturer_email)) {
        throw invalid('manufacturer_email', 'invalid_email');
      }
      out.manufacturer_email = input.manufacturer_email;
    }
    if (input.manufacturer_contact_url !== undefined) {
      out.manufacturer_contact_url =
        input.manufacturer_contact_url === null
          ? null
          : HTTPS_URL(input.manufacturer_contact_url, 'manufacturer_contact_url');
    }
    if (input.eu_responsible_person !== undefined) {
      const person = input.eu_responsible_person;
      if (person !== null && typeof person['name'] !== 'string') {
        throw invalid('eu_responsible_person.name', 'required');
      }
      out.eu_responsible_person = person;
    }
    if (input.seo_title !== undefined) out.seo_title = optionalText(input.seo_title);
    if (input.seo_description !== undefined)
      out.seo_description = optionalText(input.seo_description);
    if (input.seo_keywords !== undefined) out.seo_keywords = input.seo_keywords;
    if (input.canonical_url !== undefined) {
      checkCanonicalUrl(input.canonical_url);
      out.canonical_url = input.canonical_url;
    }
    if (input.noindex !== undefined) out.noindex = input.noindex;
    if (input.structured_data_overrides !== undefined) {
      checkStructuredData(input.structured_data_overrides);
      out.structured_data_overrides = input.structured_data_overrides;
    }
    if (input.external_reference !== undefined) {
      if (
        input.external_reference !== null &&
        input.external_reference !== current?.external_reference &&
        (await taken('external_reference', environmentId, input.external_reference, current?.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
      }
      out.external_reference = input.external_reference;
    }
    if (input.metadata !== undefined) out.metadata = input.metadata;
    if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
    return out;
  }

  async function writeTranslations(
    environmentId: string,
    row: BrandRow,
    translations: NonNullable<CreateInput['translations']>,
  ): Promise<string[]> {
    const touched: string[] = [];
    const seen = new Set<string>();
    for (const [index, translation] of translations.entries()) {
      const field = `translations[${String(index)}]`;
      if (seen.has(translation.locale)) throw invalid(`${field}.locale`, 'duplicate');
      seen.add(translation.locale);
      if (!(await deps.locales.isTranslatable(translation.locale))) {
        throw invalid(`${field}.locale`, 'locale_not_enabled');
      }
      const description = await richDescription(translation.description, `${field}.description`);
      const values: Partial<typeof schema.brandTranslation.$inferInsert> = {};
      if (translation.name !== undefined) {
        values.name =
          translation.name === null ? null : checkName(translation.name, `${field}.name`);
      }
      if (translation.slug !== undefined) {
        values.slug =
          translation.slug === null ? null : checkSlug(translation.slug, `${field}.slug`);
      }
      if (description) {
        values.description = description.document;
        values.description_plaintext = description.plaintext;
      }
      if (translation.seo_title !== undefined)
        values.seo_title = optionalText(translation.seo_title);
      if (translation.seo_description !== undefined) {
        values.seo_description = optionalText(translation.seo_description);
      }
      const written = {
        ...values,
        status: translation.status ?? 'published',
        translated_by: translation.translated_by ?? 'human',
        source_hash: brandSourceHash(row),
        updated_at: new Date(),
      };
      try {
        await db
          .insert(schema.brandTranslation)
          .values({
            environment_id: environmentId,
            brand_id: row.id,
            locale: translation.locale,
            ...written,
          })
          .onConflictDoUpdate({
            target: [schema.brandTranslation.brand_id, schema.brandTranslation.locale],
            set: written,
          });
      } catch (error) {
        throw uniqueViolation(error, `${field}.slug`);
      }
      touched.push(translation.locale);
    }
    return touched;
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<BrandRow> {
    const environment = environmentOf(context);
    const name = checkName(input.name);
    const total = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from brand where environment_id = ${environment.id}`,
    );
    if (Number(total.rows[0]?.n ?? 0) >= MAX_BRANDS_PER_ENVIRONMENT) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: MAX_BRANDS_PER_ENVIRONMENT, reason: 'brands_per_environment' },
      });
    }
    if (await taken('name', environment.id, name))
      throw new ApiError({ code: 'UNIQUE', field: 'name' });
    let slug: string;
    if (input.slug !== undefined) {
      checkSlug(input.slug);
      if (await taken('slug', environment.id, input.slug)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      slug = input.slug;
    } else {
      slug = await freeSlug(slugBase(name, 'brand'), (candidate) =>
        taken('slug', environment.id, candidate),
      );
    }
    const fields = await fieldColumns(input, undefined, environment.id);
    const [row] = await db
      .insert(schema.brand)
      .values({
        ...fields,
        id: newId(),
        environment_id: environment.id,
        name,
        slug,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    if (input.translations && input.translations.length > 0) {
      await writeTranslations(environment.id, row, input.translations);
    }
    await writeAudit(deps.audit, context, {
      operation: 'brand.create',
      action: 'create',
      resource: { type: 'brand', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'brand.created', row.id, await snapshotOf(row));
    return row;
  }

  async function updateOne(input: UpdateInput, context: OperationContext): Promise<BrandRow> {
    const environment = environmentOf(context);
    const current = await findBrand(environment.id, input.id, { lock: true, field: 'id' });
    const changes: Partial<Insert> = await fieldColumns(input, current, environment.id);
    if (input.name !== undefined) {
      const name = checkName(input.name);
      if (
        name.toLowerCase() !== current.name.toLowerCase() &&
        (await taken('name', environment.id, name, current.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'name' });
      }
      changes.name = name;
    }
    if (input.slug !== undefined && input.slug !== current.slug) {
      checkSlug(input.slug);
      if (await taken('slug', environment.id, input.slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      changes.slug = input.slug;
    }
    let updated: BrandRow | undefined;
    try {
      [updated] = await db
        .update(schema.brand)
        .set({ ...changes, version: sql`${schema.brand.version} + 1`, ...actorColumns(context) })
        .where(eq(schema.brand.id, current.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'name');
    }
    if (!updated) throw notFound();
    let translationChanges: string[] = [];
    if (input.translations && input.translations.length > 0) {
      translationChanges = await writeTranslations(environment.id, updated, input.translations);
    }
    await writeAudit(deps.audit, context, {
      operation: 'brand.update',
      action: 'update',
      resource: { type: 'brand', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    const diff = diffFields(current, updated, BRAND_CHANGE_FIELDS);
    if (translationChanges.length > 0) diff['translations'] = [null, translationChanges];
    if (Object.keys(diff).length > 0) {
      await emit(context, 'brand.updated', updated.id, await snapshotOf(updated), diff);
    }
    return updated;
  }

  return {
    create: (async (input, context) => {
      const [out] = await presentBrands([await createOne(input, context)]);
      return out as Brand;
    }) satisfies OperationHandler<typeof brandCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      if (input.expected_version !== undefined) {
        const current = await findBrand(environment.id, input.id, { field: 'id' });
        assertExpectedVersion(current.version, input.expected_version);
      }
      const [out] = await presentBrands([await updateOne(input, context)]);
      return out as Brand;
    }) satisfies OperationHandler<typeof brandUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const [out] = await presentBrands([
        await findBrand(environment.id, input.id, { field: 'id' }),
      ]);
      return out as Brand;
    }) satisfies OperationHandler<typeof brandGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'brand.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const found = await db.execute<BrandRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from brand
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from brand
            where environment_id = ${environment.id}
              and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const dated = page.items.map((row) => ({
        ...row,
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
      }));
      return {
        items: await presentBrands(dated),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof brandList>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findBrand(environment.id, input.id, { lock: true, field: 'id' });
      const counted = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from product
        where environment_id = ${environment.id} and brand_id = ${row.id} and deleted_at is null`);
      const products = Number(counted.rows[0]?.n ?? 0);
      if (products > 0 && input.force !== true) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: {
            references: [
              {
                module: 'F07',
                entity_type: 'product',
                id: null,
                name: null,
                status: null,
                count: products,
              },
            ],
            product_count: products,
          },
        });
      }
      const cleared = await deps.products.repointBrand([row.id], null, context);
      const snapshot = await snapshotOf(row);
      await rewriteRuleValues(environment.id, 'brand', [row.id], null, context);
      await db.delete(schema.brand).where(eq(schema.brand.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'brand.delete',
        action: 'delete',
        resource: { type: 'brand', id: row.id, display: row.name },
        before: row,
        context: { force: input.force === true, products_cleared: cleared.length },
      });
      await emit(context, 'brand.deleted', row.id, { ...snapshot, merged_into_id: null });
      return { deleted: true as const, products_cleared: cleared.length };
    }) satisfies OperationHandler<typeof brandDelete>,

    merge: (async (input, context) => {
      const environment = environmentOf(context);
      const target = await findBrand(environment.id, input.target_id, {
        lock: true,
        field: 'target_id',
      });
      const sources: BrandRow[] = [];
      for (const [index, ref] of input.source_ids.entries()) {
        const source = await findBrand(environment.id, ref, {
          lock: true,
          field: `source_ids[${String(index)}]`,
        });
        if (source.id === target.id) throw categoryError('BRAND_MERGE_INVALID', 'target_id');
        if (!sources.some((s) => s.id === source.id)) sources.push(source);
      }
      const sourceIds = sources.map((source) => source.id);
      const repointed = await deps.products.repointBrand(sourceIds, target.id, context);
      await rewriteRuleValues(environment.id, 'brand', sourceIds, target.id, context);
      for (const source of sources) {
        const snapshot = await snapshotOf(source);
        await db.delete(schema.brand).where(eq(schema.brand.id, source.id));
        await writeAudit(deps.audit, context, {
          operation: 'brand.merge',
          action: 'delete',
          resource: { type: 'brand', id: source.id, display: source.name },
          before: source,
          context: { merged_into: target.id },
        });
        await emit(context, 'brand.deleted', source.id, {
          ...snapshot,
          merged_into_id: brd(target.id),
        });
      }
      await recountBrands(environment.id, [target.id]);
      const fresh = await findBrand(environment.id, brd(target.id));
      await emit(context, 'brand.merged', target.id, {
        target_id: brd(target.id),
        source_ids: sourceIds.map(brd),
        products_repointed: repointed.length,
      });
      const [presented] = await presentBrands([fresh]);
      return { target: presented as Brand, products_repointed: repointed.length };
    }) satisfies OperationHandler<typeof brandMerge>,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      const rows: BrandRow[] = [];
      for (const [index, ref] of input.ordered_ids.entries()) {
        rows.push(
          await findBrand(environment.id, ref, {
            lock: true,
            field: `ordered_ids[${String(index)}]`,
          }),
        );
      }
      let updated = 0;
      for (const [position, row] of rows.entries()) {
        if (row.sort_order === position) continue;
        const [after] = await db
          .update(schema.brand)
          .set({
            sort_order: position,
            version: sql`${schema.brand.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.brand.id, row.id))
          .returning();
        if (!after) continue;
        updated += 1;
        await emit(context, 'brand.updated', row.id, await snapshotOf(after), {
          sort_order: [row.sort_order, position],
        });
      }
      await writeAudit(deps.audit, context, {
        operation: 'brand.reorder',
        action: 'update',
        resource: { type: 'brand', id: rows[0]?.id ?? newId() },
        context: { count: rows.length, updated },
      });
      return { updated };
    }) satisfies OperationHandler<typeof brandReorder>,

    assignProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const brand =
        input.id === null ? null : await findBrand(environment.id, input.id, { field: 'id' });
      const raw = new Map<string, string>();
      for (const [index, ref] of input.product_ids.entries()) {
        const id = decodePublicId('prd', ref);
        if (id === undefined) throw notFound(`product_ids[${String(index)}]`);
        raw.set(id, ref);
      }
      const facts = await deps.products.find([...raw.keys()]);
      const skipped: string[] = [];
      for (const [id, ref] of raw) if (!facts.has(id)) skipped.push(ref);
      const before = new Set([...facts.values()].flatMap((f) => (f.brandId ? [f.brandId] : [])));
      const changed = await deps.products.setBrand([...facts.keys()], brand?.id ?? null, context);
      await recountBrands(environment.id, [...before, ...(brand ? [brand.id] : [])]);
      await writeAudit(deps.audit, context, {
        operation: 'brand.assign_products',
        action: 'update',
        resource: { type: 'brand', id: brand?.id ?? newId(), display: brand?.name ?? 'none' },
        context: { updated_count: changed.length },
      });
      return { updated: changed.map((id) => encodePublicId('prd', id)), skipped };
    }) satisfies OperationHandler<typeof brandAssignProducts>,
  };
}

export type BrandHandlers = ReturnType<typeof brandHandlers>;
