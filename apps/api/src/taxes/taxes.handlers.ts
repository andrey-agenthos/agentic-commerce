import {
  ApiError,
  TAX_REFERENCE,
  TAX_REFERENCE_VERSION,
  EU_REFERENCE_COUNTRIES,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  isReferenceCategory,
  referenceRate,
  referenceTable,
  slugify,
  type TaxClass,
  type TaxConfiguration,
  type TaxRate,
  type taxClassCreate,
  type taxClassDelete,
  type taxClassGet,
  type taxClassList,
  type taxClassSetDefault,
  type taxClassUpdate,
  type taxConfigurationGet,
  type taxConfigurationUpdate,
  type taxRateDelete,
  type taxRateEuReference,
  type taxRateList,
  type taxRatePrefillEu,
  type taxRateUpsert,
} from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { invalid, taxError, uniqueConstraint, uniqueError } from './errors.js';
import { provisionTaxes } from './provisioning.js';
import type {
  TaxClassReferenceCounts,
  TaxClassRow,
  TaxConfigurationRow,
  TaxRateRow,
  TaxesDependencies,
} from './ports.js';

const MAX_TAX_CLASSES = 100;
const iso = (value: Date | string) => new Date(value).toISOString();

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function actorOf(context: OperationContext) {
  const { type, id } = context.principal.actor;
  return { type: type as 'user', id };
}

const classPublicId = (id: string) => encodePublicId('txc', id);
const classPublicIdOrNull = (id: string | null) => (id === null ? null : classPublicId(id));

/** Percent strings keep four decimals; `19` and `19.5` compare equal to `19.0000`. */
export function normalizeRate(rate: string): string {
  const [whole = '0', fraction = ''] = rate.split('.');
  return `${String(Number(whole))}.${fraction.padEnd(4, '0').slice(0, 4)}`;
}

type Window = { from: string | null; until: string | null };

/** Inclusive windows overlap unless one ends before the other starts; null is unbounded. */
export function windowsOverlap(a: Window, b: Window): boolean {
  const startsBeforeEnd = a.from === null || b.until === null || a.from <= b.until;
  const endsAfterStart = b.from === null || a.until === null || b.from <= a.until;
  return startsBeforeEnd && endsAfterStart;
}

export function taxesHandlers(deps: TaxesDependencies) {
  async function configuration(): Promise<TaxConfigurationRow> {
    const read = () => db.select().from(schema.taxConfiguration).limit(1);
    let row = (await read())[0];
    if (!row) {
      // An environment created before F12.1 shipped has no seed yet.
      await provisionTaxes();
      row = (await read())[0];
    }
    if (!row) throw new ApiError({ code: 'NOT_FOUND', details: { resource: 'tax_configuration' } });
    return row;
  }

  async function usageOf(rows: readonly TaxClassRow[]) {
    return deps.references.counts(rows.map((row) => row.id));
  }

  function present(row: TaxClassRow, usage: TaxClassReferenceCounts | undefined): TaxClass {
    return {
      id: classPublicId(row.id),
      name: row.name,
      code: row.code,
      description: row.description,
      rate_category: row.rate_category,
      is_default: row.is_default,
      tax_app_codes: row.tax_app_codes,
      sort_order: row.sort_order,
      external_reference: row.external_reference,
      usage: usage ?? { product_types: 0, products: 0, shipping_methods: 0 },
      version: row.version,
      metadata: row.metadata,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
  }

  async function view(row: TaxClassRow): Promise<TaxClass> {
    return present(row, (await usageOf([row])).get(row.id));
  }

  function presentRate(row: TaxRateRow): TaxRate {
    return {
      tax_class_id: classPublicIdOrNull(row.tax_class_id),
      country_code: row.country_code,
      subdivision_code: row.subdivision_code,
      rate: row.rate,
      label: row.label,
      jurisdiction_name: row.jurisdiction_name,
      valid_from: row.valid_from,
      valid_until: row.valid_until,
      source: row.source,
      reference_version: row.reference_version,
    };
  }

  /** `txc_…` id or class code. */
  async function load(
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<TaxClassRow> {
    const id = decodePublicId('txc', ref);
    const query = db
      .select()
      .from(schema.taxClass)
      .where(
        id === undefined
          ? sql`${schema.taxClass.code} = ${ref}`
          : sql`${schema.taxClass.id} = ${id}`,
      )
      .limit(1);
    const row = (await (options.lock ? query.for('update') : query))[0];
    if (!row)
      throw new ApiError({
        code: 'NOT_FOUND',
        field: options.field ?? 'id',
        details: { resource: 'tax_class' },
      });
    return row;
  }

  /** A class reference of a rate or configuration field; `null` stays `null` (the country default). */
  async function classIdOf(ref: string | null | undefined, field: string): Promise<string | null> {
    if (ref === null || ref === undefined) return null;
    const id = decodePublicId('txc', ref);
    const rows = await db
      .select({ id: schema.taxClass.id })
      .from(schema.taxClass)
      .where(
        id === undefined
          ? sql`${schema.taxClass.code} = ${ref}`
          : sql`${schema.taxClass.id} = ${id}`,
      )
      .limit(1);
    const found = rows[0];
    if (!found)
      throw new ApiError({ code: 'INVALID_REFERENCE', field, details: { reference: ref } });
    return found.id;
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    resource: { type: string; id: string; display: string },
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    const environment = environmentOf(context);
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource,
      actor: context.principal.actor,
      before,
      after,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
  }

  const snapshot = (row: object): Record<string, unknown> => {
    const columns: Record<string, unknown> = { ...row };
    delete columns['private_metadata'];
    return columns;
  };

  async function announceClass(
    type: 'tax_class.created' | 'tax_class.updated' | 'tax_class.deleted',
    context: OperationContext,
    row: TaxClassRow,
    reassignedTo: string | null = null,
  ): Promise<void> {
    await emitEvent({
      type,
      subject: { id: row.id },
      data: {
        id: classPublicId(row.id),
        name: row.name,
        code: row.code,
        rate_category: row.rate_category,
        is_default: row.is_default,
        reassigned_to: reassignedTo,
      },
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  type RateChange = {
    tax_class_id: string | null;
    country: string;
    subdivision: string | null;
    old_rate: string | null;
    new_rate: string | null;
    valid_from: string | null;
  };

  async function announceRates(context: OperationContext, changes: RateChange[]): Promise<void> {
    if (changes.length === 0) return;
    await emitEvent({
      type: 'tax_rate.changed',
      subject: { id: environmentOf(context).id },
      data: { changes: changes.slice(0, 500), truncated: changes.length > 500 },
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  async function announceConfiguration(
    context: OperationContext,
    changes: string[],
  ): Promise<void> {
    if (changes.length === 0) return;
    await emitEvent({
      type: 'tax_configuration.updated',
      subject: { id: environmentOf(context).id },
      data: { changes },
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  function presentConfiguration(row: TaxConfigurationRow): TaxConfiguration {
    return {
      default_tax_class_id: classPublicIdOrNull(row.default_tax_class_id),
      default_shipping_tax_class_id: classPublicIdOrNull(row.default_shipping_tax_class_id),
      gift_card_tax_class_id: classPublicIdOrNull(row.gift_card_tax_class_id),
      shipping_tax_mode: row.shipping_tax_mode,
      origin_country: row.origin_country,
      origin_subdivision: row.origin_subdivision,
      eu_rate_basis: row.eu_rate_basis,
      oss_registered: row.oss_registered,
      oss_member_state: row.oss_member_state,
      ioss_registered: row.ioss_registered,
      eu_distance_sales_threshold_alert: row.eu_distance_sales_threshold_alert,
      vat_registrations: row.vat_registrations,
      reverse_charge_enabled: row.reverse_charge_enabled,
      vat_validation_mode: row.vat_validation_mode,
      vat_validation_unavailable_policy: row.vat_validation_unavailable_policy,
      vat_validation_cache_days: row.vat_validation_cache_days,
      missing_rate_policy: row.missing_rate_policy,
      tax_app_timeout_ms: row.tax_app_timeout_ms,
      tax_app_failure_policy: row.tax_app_failure_policy,
      exemption_requires_review: row.exemption_requires_review,
      // F12.12 counts EU distance sales; until then the meter reads zero.
      eu_distance_sales_ytd: '0.00',
      version: row.version,
      updated_at: iso(row.updated_at),
    };
  }

  // ---- tax classes -------------------------------------------------------------------------

  const list: OperationHandler<typeof taxClassList> = async (input) => {
    await configuration();
    const conditions = [sql`true`];
    if (input.rate_category && input.rate_category.length > 0) {
      conditions.push(
        sql`${schema.taxClass.rate_category} in (${sql.join(
          input.rate_category.map((value) => sql`${value}`),
          sql`, `,
        )})`,
      );
    }
    if (input.ids && input.ids.length > 0) {
      const ids = input.ids.flatMap((ref) => {
        const id = decodePublicId('txc', ref);
        return id === undefined ? [] : [id];
      });
      conditions.push(ids.length === 0 ? sql`false` : inArray(schema.taxClass.id, ids));
    }
    if (input.search) {
      const pattern = `%${input.search.replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(
        sql`(${schema.taxClass.name} ilike ${pattern} or ${schema.taxClass.code} ilike ${pattern})`,
      );
    }
    const rows = await db
      .select()
      .from(schema.taxClass)
      .where(sql.join(conditions, sql` and `))
      .orderBy(schema.taxClass.sort_order, sql`lower(${schema.taxClass.name})`);
    const usage = await usageOf(rows);
    return { items: rows.map((row) => present(row, usage.get(row.id))) };
  };

  const get: OperationHandler<typeof taxClassGet> = async (input) => {
    const row = await load(input.id);
    const rates = await db
      .select()
      .from(schema.taxClassCountryRate)
      .where(sql`${schema.taxClassCountryRate.tax_class_id} = ${row.id}`)
      .orderBy(
        schema.taxClassCountryRate.country_code,
        sql`${schema.taxClassCountryRate.subdivision_code} nulls first`,
        sql`${schema.taxClassCountryRate.valid_from} nulls first`,
      );
    return { ...(await view(row)), rates: rates.map(presentRate) };
  };

  const create: OperationHandler<typeof taxClassCreate> = async (input, context) => {
    const environment = environmentOf(context);
    const total = (await db.select({ id: schema.taxClass.id }).from(schema.taxClass)).length;
    if (total >= MAX_TAX_CLASSES) throw taxError('TAX_CLASS_LIMIT');
    const code = input.code ?? (slugify(input.name).slice(0, 64).replace(/-+$/, '') || 'tax-class');
    const actor = actorOf(context);
    let row: TaxClassRow;
    try {
      row = (
        await db
          .insert(schema.taxClass)
          .values({
            environment_id: environment.id,
            name: input.name,
            code,
            description: input.description ?? null,
            rate_category: input.rate_category ?? 'custom',
            tax_app_codes: input.tax_app_codes ?? {},
            sort_order: input.sort_order ?? total,
            external_reference: input.external_reference ?? null,
            metadata: input.metadata ?? {},
            created_by_type: actor.type,
            created_by_id: actor.id,
            updated_by_type: actor.type,
            updated_by_id: actor.id,
          })
          .returning()
      )[0] as TaxClassRow;
    } catch (error) {
      const constraint = uniqueConstraint(error);
      if (constraint !== null) throw uniqueError(constraint);
      throw error;
    }
    await announceClass('tax_class.created', context, row);
    await audit(
      context,
      'tax_class.create',
      'create',
      { type: 'tax_class', id: row.id, display: row.name },
      null,
      snapshot(row),
    );
    return view(row);
  };

  const update: OperationHandler<typeof taxClassUpdate> = async (input, context) => {
    const row = await load(input.id, { lock: true });
    assertExpectedVersion(row.version, input.expected_version);
    const category = input.rate_category ?? row.rate_category;
    if (category === 'not_taxable' && row.rate_category !== 'not_taxable') {
      const existing = await db
        .select({ id: schema.taxClassCountryRate.id })
        .from(schema.taxClassCountryRate)
        .where(sql`${schema.taxClassCountryRate.tax_class_id} = ${row.id}`);
      if (existing.length > 0) {
        if (!input.delete_rates) {
          throw taxError('RATE_NOT_ALLOWED', 'rate_category', { rates: existing.length });
        }
        await db
          .delete(schema.taxClassCountryRate)
          .where(sql`${schema.taxClassCountryRate.tax_class_id} = ${row.id}`);
      }
    }
    const actor = actorOf(context);
    const patch: Partial<typeof schema.taxClass.$inferInsert> = {
      version: sql`${schema.taxClass.version} + 1` as unknown as number,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    };
    if (input.name !== undefined) patch.name = input.name;
    if (input.code !== undefined) patch.code = input.code;
    if (input.description !== undefined) patch.description = input.description;
    if (input.rate_category !== undefined) patch.rate_category = input.rate_category;
    if (input.tax_app_codes !== undefined) patch.tax_app_codes = input.tax_app_codes;
    if (input.sort_order !== undefined) patch.sort_order = input.sort_order;
    if (input.external_reference !== undefined) patch.external_reference = input.external_reference;
    if (input.metadata !== undefined) patch.metadata = input.metadata;
    let next: TaxClassRow;
    try {
      next = (
        await db
          .update(schema.taxClass)
          .set(patch)
          .where(sql`${schema.taxClass.id} = ${row.id}`)
          .returning()
      )[0] as TaxClassRow;
    } catch (error) {
      const constraint = uniqueConstraint(error);
      if (constraint !== null) throw uniqueError(constraint);
      throw error;
    }
    await announceClass('tax_class.updated', context, next);
    await audit(
      context,
      'tax_class.update',
      'update',
      { type: 'tax_class', id: next.id, display: next.name },
      snapshot(row),
      snapshot(next),
    );
    return view(next);
  };

  /** Makes `id` the one default class (or none) and keeps `tax_configuration.default_tax_class_id` in step. */
  async function applyDefault(id: string | null, context: OperationContext): Promise<void> {
    const actor = actorOf(context);
    await db
      .update(schema.taxClass)
      .set({ is_default: false, version: sql`${schema.taxClass.version} + 1` })
      .where(sql`${schema.taxClass.is_default} and ${schema.taxClass.id} is distinct from ${id}`);
    if (id !== null) {
      await db
        .update(schema.taxClass)
        .set({
          is_default: true,
          version: sql`${schema.taxClass.version} + 1`,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(sql`${schema.taxClass.id} = ${id} and not ${schema.taxClass.is_default}`);
    }
    await db
      .update(schema.taxConfiguration)
      .set({
        default_tax_class_id: id,
        version: sql`${schema.taxConfiguration.version} + 1`,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .where(sql`${schema.taxConfiguration.default_tax_class_id} is distinct from ${id}`);
  }

  const setDefault: OperationHandler<typeof taxClassSetDefault> = async (input, context) => {
    await configuration();
    const row = await load(input.id, { lock: true });
    if (row.rate_category === 'not_taxable') {
      throw invalid('id', 'default_class_must_be_taxable');
    }
    if (!row.is_default) {
      await applyDefault(row.id, context);
      await announceConfiguration(context, ['default_tax_class_id']);
    }
    const next = await load(classPublicId(row.id));
    await announceClass('tax_class.updated', context, next);
    await audit(
      context,
      'tax_class.set_default',
      'update',
      { type: 'tax_class', id: next.id, display: next.name },
      snapshot(row),
      snapshot(next),
    );
    return view(next);
  };

  const remove: OperationHandler<typeof taxClassDelete> = async (input, context) => {
    const config = await configuration();
    const row = await load(input.id, { lock: true });
    if (row.is_default) throw taxError('TAX_CLASS_IS_DEFAULT', 'id');
    const counts = (await usageOf([row])).get(row.id) ?? {
      product_types: 0,
      products: 0,
      shipping_methods: 0,
    };
    const configurationRefs = [
      config.default_tax_class_id,
      config.default_shipping_tax_class_id,
      config.gift_card_tax_class_id,
    ].filter((id) => id === row.id).length;
    const total =
      counts.product_types + counts.products + counts.shipping_methods + configurationRefs;
    let reassigned: TaxClassReferenceCounts = {
      product_types: 0,
      products: 0,
      shipping_methods: 0,
    };
    let reassignedTo: string | null = null;
    if (total > 0) {
      if (input.reassign_to_tax_class_id === undefined || input.reassign_to_tax_class_id === null) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: { ...counts, tax_configuration: configurationRefs },
        });
      }
      const target = await load(input.reassign_to_tax_class_id, {
        field: 'reassign_to_tax_class_id',
      });
      if (target.id === row.id) throw invalid('reassign_to_tax_class_id', 'same_class');
      reassigned = await deps.references.reassign(row.id, target.id);
      if (configurationRefs > 0) {
        await db
          .update(schema.taxConfiguration)
          .set({
            default_shipping_tax_class_id: sql`case when ${schema.taxConfiguration.default_shipping_tax_class_id} = ${row.id} then ${target.id}::uuid else ${schema.taxConfiguration.default_shipping_tax_class_id} end`,
            gift_card_tax_class_id: sql`case when ${schema.taxConfiguration.gift_card_tax_class_id} = ${row.id} then ${target.id}::uuid else ${schema.taxConfiguration.gift_card_tax_class_id} end`,
            version: sql`${schema.taxConfiguration.version} + 1`,
          })
          .where(sql`true`);
        await announceConfiguration(context, [
          'default_shipping_tax_class_id',
          'gift_card_tax_class_id',
        ]);
      }
      reassignedTo = classPublicId(target.id);
    }
    const removed = await db
      .select()
      .from(schema.taxClassCountryRate)
      .where(sql`${schema.taxClassCountryRate.tax_class_id} = ${row.id}`);
    await db.delete(schema.taxClass).where(sql`${schema.taxClass.id} = ${row.id}`);
    await announceRates(
      context,
      removed.map((rate) => ({
        tax_class_id: classPublicId(row.id),
        country: rate.country_code,
        subdivision: rate.subdivision_code,
        old_rate: rate.rate,
        new_rate: null,
        valid_from: rate.valid_from,
      })),
    );
    await announceClass('tax_class.deleted', context, row, reassignedTo);
    await audit(
      context,
      'tax_class.delete',
      'delete',
      { type: 'tax_class', id: row.id, display: row.name },
      snapshot(row),
      null,
    );
    return { ok: true, reassigned };
  };

  // ---- rates -------------------------------------------------------------------------------

  async function activeCountry(code: string, field: string): Promise<void> {
    const found = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(sql`${schema.country.code} = ${code} and ${schema.country.is_active}`);
    if (found.length === 0) throw taxError('COUNTRY_INACTIVE', field, { countries: [code] });
  }

  async function subdivisionOf(country: string, code: string | null | undefined, field: string) {
    if (code === null || code === undefined) return;
    const found = await db
      .select({ code: schema.countrySubdivision.code })
      .from(schema.countrySubdivision)
      .where(
        sql`${schema.countrySubdivision.code} = ${code} and ${schema.countrySubdivision.country_code} = ${country}`,
      );
    if (found.length === 0)
      throw new ApiError({
        code: 'INVALID_REFERENCE',
        field,
        details: { subdivision: code, country },
      });
  }

  /** Rows of one (class, country, subdivision) key, whatever their window. */
  async function rowsOfKey(classId: string | null, country: string, subdivision: string | null) {
    return db
      .select()
      .from(schema.taxClassCountryRate)
      .where(
        sql`${schema.taxClassCountryRate.tax_class_id} is not distinct from ${classId}
            and ${schema.taxClassCountryRate.country_code} = ${country}
            and ${schema.taxClassCountryRate.subdivision_code} is not distinct from ${subdivision}`,
      );
  }

  type UpsertItem = {
    classId: string | null;
    country: string;
    subdivision: string | null;
    rate: string;
    label: string | null;
    jurisdiction: string | null;
    from: string | null;
    until: string | null;
    source: 'manual' | 'eu_reference' | 'import';
    referenceVersion: string | null;
  };

  /** Inserts or replaces one rate row; returns the change, or null when nothing differs. */
  async function writeRate(
    item: UpsertItem,
    context: OperationContext,
    field: string,
  ): Promise<{ row: TaxRateRow; change: RateChange | null }> {
    const environment = environmentOf(context);
    const actor = actorOf(context);
    const siblings = await rowsOfKey(item.classId, item.country, item.subdivision);
    const same = siblings.find((row) => row.valid_from === item.from);
    for (const other of siblings) {
      if (other === same) continue;
      if (
        windowsOverlap(
          { from: item.from, until: item.until },
          { from: other.valid_from, until: other.valid_until },
        )
      ) {
        throw taxError('RATE_PERIOD_OVERLAP', field, {
          existing: { valid_from: other.valid_from, valid_until: other.valid_until },
        });
      }
    }
    const values = {
      rate: item.rate,
      label: item.label,
      jurisdiction_name: item.jurisdiction,
      valid_until: item.until,
      source: item.source,
      reference_version: item.referenceVersion,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    };
    const change = (old: string | null): RateChange | null =>
      old === item.rate
        ? null
        : {
            tax_class_id: classPublicIdOrNull(item.classId),
            country: item.country,
            subdivision: item.subdivision,
            old_rate: old,
            new_rate: item.rate,
            valid_from: item.from,
          };
    if (same) {
      const [row] = await db
        .update(schema.taxClassCountryRate)
        .set(values)
        .where(sql`${schema.taxClassCountryRate.id} = ${same.id}`)
        .returning();
      return { row: row as TaxRateRow, change: change(same.rate) };
    }
    const [row] = await db
      .insert(schema.taxClassCountryRate)
      .values({
        environment_id: environment.id,
        tax_class_id: item.classId,
        country_code: item.country,
        subdivision_code: item.subdivision,
        valid_from: item.from,
        created_by_type: actor.type,
        created_by_id: actor.id,
        ...values,
      })
      .returning();
    return { row: row as TaxRateRow, change: change(null) };
  }

  async function assertRateAllowed(classId: string | null, field: string): Promise<void> {
    if (classId === null) return;
    const row = (
      await db
        .select()
        .from(schema.taxClass)
        .where(sql`${schema.taxClass.id} = ${classId}`)
    )[0];
    if (row?.rate_category === 'not_taxable') throw taxError('RATE_NOT_ALLOWED', field);
  }

  const rateList: OperationHandler<typeof taxRateList> = async (input) => {
    const conditions = [sql`true`];
    if (input.tax_class_id !== undefined) {
      if (input.tax_class_id === 'default') {
        conditions.push(sql`${schema.taxClassCountryRate.tax_class_id} is null`);
      } else {
        const id = await classIdOf(input.tax_class_id, 'tax_class_id');
        conditions.push(sql`${schema.taxClassCountryRate.tax_class_id} = ${id}`);
      }
    }
    if (input.country_codes && input.country_codes.length > 0) {
      conditions.push(inArray(schema.taxClassCountryRate.country_code, input.country_codes));
    }
    if (input.subdivision_code) {
      conditions.push(
        sql`${schema.taxClassCountryRate.subdivision_code} = ${input.subdivision_code}`,
      );
    }
    if (input.valid_at) {
      conditions.push(
        sql`(${schema.taxClassCountryRate.valid_from} is null or ${schema.taxClassCountryRate.valid_from} <= ${input.valid_at}::date)
            and (${schema.taxClassCountryRate.valid_until} is null or ${schema.taxClassCountryRate.valid_until} >= ${input.valid_at}::date)`,
      );
    }
    if (input.source && input.source.length > 0) {
      conditions.push(inArray(schema.taxClassCountryRate.source, input.source));
    }
    const rows = await db
      .select()
      .from(schema.taxClassCountryRate)
      .where(sql.join(conditions, sql` and `))
      .orderBy(
        schema.taxClassCountryRate.country_code,
        sql`${schema.taxClassCountryRate.tax_class_id} nulls first`,
        sql`${schema.taxClassCountryRate.subdivision_code} nulls first`,
        sql`${schema.taxClassCountryRate.valid_from} nulls first`,
      );
    return { items: rows.map(presentRate) };
  };

  const rateUpsert: OperationHandler<typeof taxRateUpsert> = async (input, context) => {
    const written: TaxRateRow[] = [];
    const changes: RateChange[] = [];
    for (const [index, raw] of input.items.entries()) {
      const field = `items[${String(index)}]`;
      const rate = normalizeRate(raw.rate);
      if (Number(rate) > 100) throw new ApiError({ code: 'OUT_OF_RANGE', field: `${field}.rate` });
      const from = raw.valid_from ?? null;
      const until = raw.valid_until ?? null;
      if (from !== null && until !== null && until <= from) {
        throw invalid(`${field}.valid_until`, 'not_after_valid_from');
      }
      const classId = await classIdOf(raw.tax_class_id, `${field}.tax_class_id`);
      await assertRateAllowed(classId, `${field}.tax_class_id`);
      await activeCountry(raw.country_code, `${field}.country_code`);
      await subdivisionOf(raw.country_code, raw.subdivision_code, `${field}.subdivision_code`);
      const result = await writeRate(
        {
          classId,
          country: raw.country_code,
          subdivision: raw.subdivision_code ?? null,
          rate,
          label: raw.label ?? null,
          jurisdiction: raw.jurisdiction_name ?? null,
          from,
          until,
          source: 'manual',
          referenceVersion: null,
        },
        context,
        field,
      );
      written.push(result.row);
      if (result.change) changes.push(result.change);
    }
    await announceRates(context, changes);
    await audit(
      context,
      'tax_rate.upsert',
      'update',
      { type: 'tax_rate', id: environmentOf(context).id, display: 'tax rates' },
      null,
      { count: written.length, changes },
    );
    return { written: written.length, items: written.map(presentRate) };
  };

  const rateDelete: OperationHandler<typeof taxRateDelete> = async (input, context) => {
    const changes: RateChange[] = [];
    let deleted = 0;
    for (const [index, key] of input.items.entries()) {
      const classId = await classIdOf(key.tax_class_id, `items[${String(index)}].tax_class_id`);
      const removed = await db
        .delete(schema.taxClassCountryRate)
        .where(
          sql`${schema.taxClassCountryRate.tax_class_id} is not distinct from ${classId}
              and ${schema.taxClassCountryRate.country_code} = ${key.country_code}
              and ${schema.taxClassCountryRate.subdivision_code} is not distinct from ${key.subdivision_code ?? null}
              and ${schema.taxClassCountryRate.valid_from} is not distinct from ${key.valid_from ?? null}::date`,
        )
        .returning();
      for (const row of removed) {
        deleted += 1;
        changes.push({
          tax_class_id: classPublicIdOrNull(row.tax_class_id),
          country: row.country_code,
          subdivision: row.subdivision_code,
          old_rate: row.rate,
          new_rate: null,
          valid_from: row.valid_from,
        });
      }
    }
    await announceRates(context, changes);
    await audit(
      context,
      'tax_rate.delete',
      'delete',
      { type: 'tax_rate', id: environmentOf(context).id, display: 'tax rates' },
      { changes },
      null,
    );
    return { deleted };
  };

  const prefillEu: OperationHandler<typeof taxRatePrefillEu> = async (input, context) => {
    const requested = input.countries;
    for (const code of requested ?? []) {
      if (!(code in TAX_REFERENCE)) {
        throw new ApiError({
          code: 'INVALID_REFERENCE',
          field: 'countries',
          details: { country: code },
        });
      }
    }
    const activeRows = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(sql`${schema.country.is_active}`);
    const active = new Set(activeRows.map((row) => row.code));
    const countries = (requested ?? EU_REFERENCE_COUNTRIES).filter((code) => active.has(code));
    if (requested) {
      const missing = requested.filter((code) => !active.has(code));
      if (missing.length > 0)
        throw taxError('COUNTRY_INACTIVE', 'countries', { countries: missing });
    }
    const classes: TaxClassRow[] = [];
    if (input.tax_class_ids && input.tax_class_ids.length > 0) {
      for (const ref of input.tax_class_ids)
        classes.push(await load(ref, { field: 'tax_class_ids' }));
    } else {
      classes.push(
        ...(await db.select().from(schema.taxClass).orderBy(schema.taxClass.sort_order)),
      );
    }
    const mapped = classes.filter((row) => isReferenceCategory(row.rate_category));
    const from = input.valid_from ?? null;
    let writtenCount = 0;
    let skipped = 0;
    const changes: RateChange[] = [];
    const fallbacks = new Map<
      string,
      { country: string; category: string; used_category: string }
    >();

    const place = async (item: UpsertItem) => {
      const siblings = await rowsOfKey(item.classId, item.country, null);
      const same = siblings.find((row) => row.valid_from === item.from);
      const blocked =
        (same && same.source !== 'eu_reference' && !input.overwrite) ||
        siblings.some(
          (other) =>
            other !== same &&
            windowsOverlap(
              { from: item.from, until: null },
              { from: other.valid_from, until: other.valid_until },
            ),
        );
      if (blocked || (same && same.rate === item.rate && same.source === item.source)) {
        skipped += 1;
        return;
      }
      const result = await writeRate(item, context, 'countries');
      writtenCount += 1;
      if (result.change) changes.push(result.change);
    };

    for (const country of countries) {
      const standard = referenceRate(country, 'standard');
      if (standard) {
        await place({
          classId: null,
          country,
          subdivision: null,
          rate: standard.rate,
          label: standard.label,
          jurisdiction: null,
          from,
          until: null,
          source: 'eu_reference',
          referenceVersion: TAX_REFERENCE_VERSION,
        });
      }
      for (const taxClass of mapped) {
        if (!isReferenceCategory(taxClass.rate_category)) continue;
        const found = referenceRate(country, taxClass.rate_category);
        if (!found) continue;
        if (found.used_category !== taxClass.rate_category) {
          fallbacks.set(`${country}:${taxClass.rate_category}`, {
            country,
            category: taxClass.rate_category,
            used_category: found.used_category,
          });
        }
        await place({
          classId: taxClass.id,
          country,
          subdivision: null,
          rate: found.rate,
          label: found.label,
          jurisdiction: null,
          from,
          until: null,
          source: 'eu_reference',
          referenceVersion: TAX_REFERENCE_VERSION,
        });
      }
    }
    await announceRates(context, changes);
    await audit(
      context,
      'tax_rate.prefill_eu',
      'execute',
      { type: 'tax_rate', id: environmentOf(context).id, display: 'tax rates' },
      null,
      { written: writtenCount, skipped, reference_version: TAX_REFERENCE_VERSION },
    );
    return {
      written: writtenCount,
      skipped,
      reference_version: TAX_REFERENCE_VERSION,
      fallbacks: [...fallbacks.values()],
    };
  };

  const euReference: OperationHandler<typeof taxRateEuReference> = (input) => {
    if (input.country !== undefined && !(input.country in TAX_REFERENCE)) {
      throw new ApiError({
        code: 'NOT_FOUND',
        field: 'country',
        details: { resource: 'tax_reference' },
      });
    }
    return Promise.resolve({
      version: TAX_REFERENCE_VERSION,
      items: referenceTable(input.country),
    });
  };

  // ---- configuration -----------------------------------------------------------------------

  const configurationGet: OperationHandler<typeof taxConfigurationGet> = async () =>
    presentConfiguration(await configuration());

  const configurationUpdate: OperationHandler<typeof taxConfigurationUpdate> = async (
    input,
    context,
  ) => {
    const current = await configuration();
    assertExpectedVersion(current.version, input.expected_version);
    const patch: Partial<typeof schema.taxConfiguration.$inferInsert> = {};
    const changed: string[] = [];
    const set = <K extends keyof typeof patch>(key: K, value: (typeof patch)[K]) => {
      if (value === undefined) return;
      if (JSON.stringify(current[key]) === JSON.stringify(value)) return;
      patch[key] = value;
      changed.push(key);
    };
    for (const key of [
      'default_tax_class_id',
      'default_shipping_tax_class_id',
      'gift_card_tax_class_id',
    ] as const) {
      const ref = input[key];
      if (ref === undefined) continue;
      set(key, await classIdOf(ref, key));
    }
    set('shipping_tax_mode', input.shipping_tax_mode);
    set('eu_rate_basis', input.eu_rate_basis);
    set('oss_registered', input.oss_registered);
    set('ioss_registered', input.ioss_registered);
    set('eu_distance_sales_threshold_alert', input.eu_distance_sales_threshold_alert);
    set('reverse_charge_enabled', input.reverse_charge_enabled);
    set('vat_validation_mode', input.vat_validation_mode);
    set('vat_validation_unavailable_policy', input.vat_validation_unavailable_policy);
    set('vat_validation_cache_days', input.vat_validation_cache_days);
    set('missing_rate_policy', input.missing_rate_policy);
    set('tax_app_timeout_ms', input.tax_app_timeout_ms);
    set('tax_app_failure_policy', input.tax_app_failure_policy);
    set('exemption_requires_review', input.exemption_requires_review);
    if (input.origin_country !== undefined) set('origin_country', input.origin_country);
    if (input.origin_subdivision !== undefined) set('origin_subdivision', input.origin_subdivision);
    if (input.oss_member_state !== undefined) set('oss_member_state', input.oss_member_state);
    if (input.vat_registrations !== undefined) {
      const countries = input.vat_registrations.map((entry) => entry.country);
      if (new Set(countries).size !== countries.length) {
        throw invalid('vat_registrations', 'duplicate', 'UNIQUE');
      }
      set('vat_registrations', input.vat_registrations);
    }
    const next = { ...current, ...patch } as TaxConfigurationRow;
    for (const code of [next.origin_country, next.oss_member_state]) {
      if (code)
        await activeCountry(
          code,
          code === next.origin_country ? 'origin_country' : 'oss_member_state',
        );
    }
    if (next.origin_subdivision) {
      await subdivisionOf(next.origin_country ?? '', next.origin_subdivision, 'origin_subdivision');
    }
    if (next.oss_registered) {
      if (!next.oss_member_state) throw taxError('OSS_MEMBER_STATE_REQUIRED', 'oss_member_state');
      const eu = await db
        .select({ code: schema.country.code })
        .from(schema.country)
        .where(
          sql`${schema.country.is_eu_member} and ${inArray(schema.country.code, [next.origin_country ?? '', next.oss_member_state])}`,
        );
      const members = new Set(eu.map((row) => row.code));
      if (!next.origin_country || !members.has(next.origin_country)) {
        throw taxError('ORIGIN_NOT_EU', 'oss_registered');
      }
      if (!members.has(next.oss_member_state)) throw taxError('ORIGIN_NOT_EU', 'oss_member_state');
    }
    if (changed.length === 0) return presentConfiguration(current);
    const actor = actorOf(context);
    const [row] = await db
      .update(schema.taxConfiguration)
      .set({
        ...patch,
        version: sql`${schema.taxConfiguration.version} + 1`,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .where(sql`${schema.taxConfiguration.environment_id} = ${current.environment_id}`)
      .returning();
    const saved = row as TaxConfigurationRow;
    if (changed.includes('default_tax_class_id')) {
      // Keeps `tax_class.is_default` in step with the configuration (§5.1).
      await db
        .update(schema.taxClass)
        .set({ is_default: false })
        .where(
          sql`${schema.taxClass.is_default} and ${schema.taxClass.id} is distinct from ${saved.default_tax_class_id}`,
        );
      if (saved.default_tax_class_id) {
        await db
          .update(schema.taxClass)
          .set({ is_default: true })
          .where(sql`${schema.taxClass.id} = ${saved.default_tax_class_id}`);
      }
    }
    await announceConfiguration(context, changed);
    await audit(
      context,
      'tax_configuration.update',
      'update',
      { type: 'tax_configuration', id: current.environment_id, display: 'tax_configuration' },
      snapshot(current),
      snapshot(saved),
    );
    return presentConfiguration(saved);
  };

  return {
    list,
    get,
    create,
    update,
    setDefault,
    remove,
    rateList,
    rateUpsert,
    rateDelete,
    prefillEu,
    euReference,
    configurationGet,
    configurationUpdate,
  };
}
