import { createHash } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  OFFLINE_METHOD_TYPES,
  paymentError,
  type ChannelPaymentMethod,
  type channelPaymentMethodCreate,
  type channelPaymentMethodDelete,
  type channelPaymentMethodGet,
  type channelPaymentMethodList,
  type channelPaymentMethodReorder,
  type channelPaymentMethodSimulate,
  type channelPaymentMethodTranslate,
  type channelPaymentMethodUpdate,
  type paymentMethodsList,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import {
  channelCandidates,
  filterMethods,
  presentAvailable,
  type AvailabilityContext,
} from './availability.js';
import { parseAmount } from './money.js';
import type { PaymentsDependencies, PaymentTarget } from './ports.js';
import { loadChannelSettings } from './settings.js';
import {
  astId,
  cgrId,
  channelCountries,
  chnId,
  cpyId,
  createdColumns,
  actorColumns,
  decodeIds,
  emitPayment,
  findChannel,
  findGateway,
  idList,
  iso,
  pgCode,
  pgcId,
  uuidOf,
  type ChannelRow,
  type GatewayRow,
} from './support.js';

// F16 §5.2, §5.3, §8.1, §9.3 channel payment methods (slice F16.1): which method types of which
// gateways a channel offers, with availability rules (BR-F16-03), translations, ordering, the
// shopper list (`payment.methods_list`) and the admin preview (`channel_payment_method.simulate`).

type MethodRow = schema.ChannelPaymentMethodRow;
type MethodInsert = typeof schema.channelPaymentMethod.$inferInsert;
type TranslationRow = schema.ChannelPaymentMethodTranslationRow;
type CreateInput = Parameters<OperationHandler<typeof channelPaymentMethodCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof channelPaymentMethodUpdate>>[0];

const OFFLINE = new Set<string>(OFFLINE_METHOD_TYPES);
const WALLETS = new Set(['apple_pay', 'google_pay', 'paypal', 'link', 'revolut_pay']);

export const METHOD_CHANGE_FIELDS = [
  'display_name',
  'description',
  'instructions',
  'icon_asset_id',
  'is_enabled',
  'sort',
  'is_default',
  'countries',
  'excluded_countries',
  'min_amount',
  'max_amount',
  'customer_group_ids',
  'excluded_customer_group_ids',
  'allow_guest',
  'requires_shipping_country_match',
  'delivery_kinds',
  'requires_billing_address',
  'allows_unpaid_completion',
  'flow_override',
  'express_enabled',
  'save_method_mode',
  'max_attempts_per_checkout',
  'metadata',
] as const;

/** What a translation was written against; a changed source makes it outdated (01 §12). */
export function methodSourceHash(
  row: Pick<MethodRow, 'display_name' | 'description' | 'instructions'>,
): string {
  return createHash('sha1')
    .update(JSON.stringify([row.display_name, row.description ?? null, row.instructions ?? null]))
    .digest('hex');
}

const sameAmount = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : parseAmount(a) === parseAmount(b);

/** The admin shape of channel methods, with their gateways and translations. */
export async function presentMethods(rows: readonly MethodRow[]): Promise<ChannelPaymentMethod[]> {
  if (rows.length === 0) return [];
  const gatewayIds = [...new Set(rows.map((row) => row.gateway_config_id))];
  // One query at a time: the scoped transaction has a single connection.
  const gateways = await db
    .select()
    .from(schema.paymentGatewayConfig)
    .where(sql`${schema.paymentGatewayConfig.id} in (${idList(gatewayIds)})`);
  const translations =
    await db.execute<TranslationRow>(sql`select * from channel_payment_method_translation
      where channel_payment_method_id in (${idList(rows.map((row) => row.id))}) order by locale`);
  const gatewayOf = new Map(gateways.map((row) => [row.id, row]));
  const translationsOf = new Map<string, TranslationRow[]>();
  for (const row of translations.rows) {
    const list = translationsOf.get(row.channel_payment_method_id) ?? [];
    list.push(row);
    translationsOf.set(row.channel_payment_method_id, list);
  }
  return rows.map((row) => {
    const gateway = gatewayOf.get(row.gateway_config_id);
    if (!gateway) throw new ApiError({ code: 'INTERNAL' });
    const hash = methodSourceHash(row);
    return {
      id: cpyId(row.id),
      channel_id: chnId(row.channel_id),
      gateway_id: pgcId(gateway.id),
      gateway: {
        id: pgcId(gateway.id),
        name: gateway.name,
        kind: gateway.kind,
        mode: gateway.mode,
        status: gateway.status,
      },
      method_type: row.method_type,
      display_name: row.display_name,
      description: row.description,
      instructions: row.instructions,
      icon_asset_id: row.icon_asset_id ? astId(row.icon_asset_id) : null,
      is_enabled: row.is_enabled,
      sort: row.sort,
      is_default: row.is_default,
      countries: row.countries,
      excluded_countries: row.excluded_countries,
      min_amount: row.min_amount,
      max_amount: row.max_amount,
      customer_group_ids: row.customer_group_ids.map(cgrId),
      excluded_customer_group_ids: row.excluded_customer_group_ids.map(cgrId),
      allow_guest: row.allow_guest,
      requires_shipping_country_match: row.requires_shipping_country_match,
      delivery_kinds: row.delivery_kinds as ChannelPaymentMethod['delivery_kinds'],
      requires_billing_address: row.requires_billing_address,
      allows_unpaid_completion: row.allows_unpaid_completion,
      flow_override: row.flow_override,
      express_enabled: row.express_enabled,
      save_method_mode: row.save_method_mode,
      max_attempts_per_checkout: row.max_attempts_per_checkout,
      translations: (translationsOf.get(row.id) ?? []).map((translation) => ({
        locale: translation.locale,
        display_name: translation.display_name,
        description: translation.description,
        instructions: translation.instructions,
        translated_by: translation.translated_by,
        status: translation.status,
        is_outdated: translation.source_hash !== hash,
      })),
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      created_at: iso(row.created_at) as string,
      updated_at: iso(row.updated_at) as string,
    };
  });
}

async function presentMethod(row: MethodRow): Promise<ChannelPaymentMethod> {
  const [presented] = await presentMethods([row]);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  return presented;
}

async function findMethod(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<MethodRow> {
  const id = uuidOf('cpy', ref);
  if (id === undefined) throw notFound(options.field);
  const query = db
    .select()
    .from(schema.channelPaymentMethod)
    .where(
      sql`${schema.channelPaymentMethod.environment_id} = ${environmentId} and ${schema.channelPaymentMethod.id} = ${id}`,
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

async function channelMethods(channelId: string): Promise<MethodRow[]> {
  return db
    .select()
    .from(schema.channelPaymentMethod)
    .where(eq(schema.channelPaymentMethod.channel_id, channelId))
    .orderBy(
      schema.channelPaymentMethod.sort,
      schema.channelPaymentMethod.display_name,
      schema.channelPaymentMethod.id,
    );
}

const cleanCountries = (codes: readonly string[]) => [
  ...new Set(codes.map((code) => code.toUpperCase())),
];

function cleanText(value: string, field: string, max: number): string {
  const text = value.normalize('NFC').trim();
  if (text.length < 1 || text.length > max) throw invalid(field, 'invalid_length');
  return text;
}

/**
 * BR-F16-03: a method of a channel must be offerable by its gateway in that channel. Checked on
 * the whole candidate row, so create and update share it.
 */
async function checkMethod(
  candidate: MethodInsert,
  channel: ChannelRow,
  gateway: GatewayRow,
  options: { creating: boolean },
): Promise<void> {
  if (options.creating && gateway.status !== 'active') {
    throw invalid('gateway_id', 'gateway_not_active');
  }
  if (!gateway.supported_method_types.includes(candidate.method_type)) {
    throw invalid('method_type', 'method_type_not_supported', {
      supported: gateway.supported_method_types,
    });
  }
  if (
    gateway.supported_currencies.length > 0 &&
    !gateway.supported_currencies.includes(channel.currency_code)
  ) {
    throw invalid('gateway_id', 'currency_not_supported', { currency: channel.currency_code });
  }
  const countries = candidate.countries ?? [];
  if (countries.length > 0) {
    const allowed = await channelCountries(channel.id);
    const outside = countries.filter((code) => !allowed.has(code));
    if (outside.length > 0) {
      throw invalid('countries', 'not_channel_countries', { countries: outside });
    }
  }
  if (candidate.allows_unpaid_completion && !OFFLINE.has(candidate.method_type)) {
    throw invalid('allows_unpaid_completion', 'offline_methods_only');
  }
  if (candidate.express_enabled) {
    const wallets = gateway.capabilities['express_wallets'];
    if (
      !WALLETS.has(candidate.method_type) ||
      !Array.isArray(wallets) ||
      !wallets.includes(candidate.method_type)
    ) {
      throw invalid('express_enabled', 'express_not_supported');
    }
  }
  if (
    candidate.save_method_mode !== undefined &&
    candidate.save_method_mode !== 'off' &&
    gateway.capabilities['tokenization'] !== true
  ) {
    throw invalid('save_method_mode', 'tokenization_not_supported');
  }
  const min = candidate.min_amount ?? null;
  const max = candidate.max_amount ?? null;
  if (min !== null && max !== null && parseAmount(max) <= parseAmount(min)) {
    throw invalid('max_amount', 'must_exceed_min_amount');
  }
  const included = new Set(candidate.customer_group_ids ?? []);
  const both = (candidate.excluded_customer_group_ids ?? []).filter((id) => included.has(id));
  if (both.length > 0) {
    throw invalid('excluded_customer_group_ids', 'also_included', { ids: both.map(cgrId) });
  }
}

/** The rule fields of create/update input as columns (undefined: not given). */
function ruleColumns(input: {
  [K in keyof CreateInput]?: CreateInput[K] | undefined;
}): Partial<MethodInsert> {
  const out: Partial<MethodInsert> = {};
  if (input.display_name !== undefined) {
    out.display_name = cleanText(input.display_name, 'display_name', 100);
  }
  if (input.description !== undefined) {
    out.description =
      input.description === null ? null : input.description.normalize('NFC').trim() || null;
  }
  if (input.instructions !== undefined) out.instructions = input.instructions;
  if (input.icon_asset_id !== undefined) {
    if (input.icon_asset_id === null) out.icon_asset_id = null;
    else {
      const id = uuidOf('ast', input.icon_asset_id);
      if (id === undefined) throw invalid('icon_asset_id', 'invalid_id');
      out.icon_asset_id = id;
    }
  }
  if (input.is_enabled !== undefined) out.is_enabled = input.is_enabled;
  if (input.is_default !== undefined) out.is_default = input.is_default;
  if (input.sort !== undefined) out.sort = input.sort;
  if (input.countries !== undefined) out.countries = cleanCountries(input.countries);
  if (input.excluded_countries !== undefined) {
    out.excluded_countries = cleanCountries(input.excluded_countries);
  }
  if (input.min_amount !== undefined) out.min_amount = input.min_amount;
  if (input.max_amount !== undefined) out.max_amount = input.max_amount;
  if (input.customer_group_ids !== undefined) {
    out.customer_group_ids = decodeIds('cgr', input.customer_group_ids, 'customer_group_ids');
  }
  if (input.excluded_customer_group_ids !== undefined) {
    out.excluded_customer_group_ids = decodeIds(
      'cgr',
      input.excluded_customer_group_ids,
      'excluded_customer_group_ids',
    );
  }
  if (input.allow_guest !== undefined) out.allow_guest = input.allow_guest;
  if (input.requires_shipping_country_match !== undefined) {
    out.requires_shipping_country_match = input.requires_shipping_country_match;
  }
  if (input.delivery_kinds !== undefined) out.delivery_kinds = [...new Set(input.delivery_kinds)];
  if (input.requires_billing_address !== undefined) {
    out.requires_billing_address = input.requires_billing_address;
  }
  if (input.allows_unpaid_completion !== undefined) {
    out.allows_unpaid_completion = input.allows_unpaid_completion;
  }
  if (input.flow_override !== undefined) out.flow_override = input.flow_override;
  if (input.express_enabled !== undefined) out.express_enabled = input.express_enabled;
  if (input.save_method_mode !== undefined) out.save_method_mode = input.save_method_mode;
  if (input.max_attempts_per_checkout !== undefined) {
    out.max_attempts_per_checkout = input.max_attempts_per_checkout;
  }
  if (input.metadata !== undefined) out.metadata = input.metadata;
  if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
  return out;
}

/** Translates the driver errors a method write can hit into API errors. */
function writeError(error: unknown): unknown {
  const code = pgCode(error);
  if (code === '23505') return new ApiError({ code: 'UNIQUE', field: 'method_type' });
  if (code === '23503') return new ApiError({ code: 'INVALID_REFERENCE', field: 'icon_asset_id' });
  return error;
}

/** Only one default method per channel: setting one clears the others. */
async function clearOtherDefaults(channelId: string, keepId: string): Promise<void> {
  await db.execute(sql`update channel_payment_method set is_default = false, updated_at = now()
    where channel_id = ${channelId} and is_default and id <> ${keepId}`);
}

/**
 * BR-F16-15: failed attempts of a checkout or order per channel method (raw uuid → count). The
 * ledger (F16.2) supplies it; without transactions there are none.
 */
export type FailedAttempts = (target: PaymentTarget) => Promise<Map<string, number>>;

export function methodHandlers(
  deps: PaymentsDependencies,
  failedAttempts: FailedAttempts = () => Promise.resolve(new Map<string, number>()),
) {
  async function reload(id: string): Promise<MethodRow> {
    const [row] = await db
      .select()
      .from(schema.channelPaymentMethod)
      .where(eq(schema.channelPaymentMethod.id, id))
      .limit(1);
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  async function changed(
    context: OperationContext,
    row: MethodRow,
    action: 'created' | 'updated' | 'reordered' | 'deleted',
    changes: string[],
  ): Promise<void> {
    await emitPayment(
      context,
      'channel_payment_method.updated',
      row.id,
      {
        channel_id: chnId(row.channel_id),
        method_id: cpyId(row.id),
        action,
        gateway_id: pgcId(row.gateway_config_id),
        method_type: row.method_type,
        changes,
      },
      { channelId: row.channel_id },
    );
  }

  /** The §8.1 inputs that come from the environment and the channel's settings. */
  async function environmentRules(context: OperationContext, channelId: string) {
    const environment = environmentOf(context);
    const settings = await loadChannelSettings(channelId);
    return {
      isProduction: environment.kind === 'production',
      allowTestGatewaysInProduction: settings.allow_test_gateways_in_production,
    };
  }

  async function availableFor(
    context: OperationContext,
    channel: ChannelRow,
    shopper: Omit<AvailabilityContext, 'isProduction' | 'allowTestGatewaysInProduction'>,
    locale: string | undefined,
  ) {
    const rules = await environmentRules(context, channel.id);
    const candidates = await channelCandidates(channel.id);
    const kept = filterMethods(candidates, { ...shopper, ...rules });
    return { items: await presentAvailable(kept, locale) };
  }

  async function targetOf(input: {
    checkout_id?: string | undefined;
    order_id?: string | undefined;
  }): Promise<PaymentTarget> {
    if ((input.checkout_id === undefined) === (input.order_id === undefined)) {
      throw invalid('checkout_id', 'exactly_one_of', { fields: ['checkout_id', 'order_id'] });
    }
    if (input.checkout_id !== undefined) {
      const id = uuidOf('chk', input.checkout_id);
      const target = id === undefined ? null : await deps.targets.checkout(id);
      if (!target) throw notFound('checkout_id');
      return target;
    }
    const id = uuidOf('ord', input.order_id as string);
    const target = id === undefined ? null : await deps.targets.order(id);
    if (!target) throw notFound('order_id');
    return target;
  }

  return {
    list: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannel(input.channel_id);
      return { items: await presentMethods(await channelMethods(channel.id)) };
    }) satisfies OperationHandler<typeof channelPaymentMethodList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return presentMethod(await findMethod(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof channelPaymentMethodGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const channel = await findChannel(input.channel_id);
      const gateway = await findGateway(environment.id, input.gateway_id, { field: 'gateway_id' });
      const rules = ruleColumns(input);
      const offline = OFFLINE.has(input.method_type);
      const manual = gateway.manual_settings as { allows_unpaid_completion?: boolean } | null;
      let sort = rules.sort;
      if (sort === undefined) {
        const last = await db.execute<{ n: number | null }>(
          sql`select max(sort) as n from channel_payment_method where channel_id = ${channel.id}`,
        );
        sort = (last.rows[0]?.n ?? -1) + 1;
      }
      const candidate: MethodInsert = {
        id: newId(),
        environment_id: environment.id,
        channel_id: channel.id,
        gateway_config_id: gateway.id,
        method_type: input.method_type,
        ...rules,
        display_name: rules.display_name ?? cleanText(input.display_name, 'display_name', 100),
        sort,
        allows_unpaid_completion:
          rules.allows_unpaid_completion ?? (offline && manual?.allows_unpaid_completion === true),
        ...createdColumns(context),
      };
      await checkMethod(candidate, channel, gateway, { creating: true });
      const existing = await db.execute(sql`select 1 from channel_payment_method
        where channel_id = ${channel.id} and gateway_config_id = ${gateway.id}
          and method_type = ${input.method_type} limit 1`);
      if (existing.rows.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'method_type' });
      if (candidate.is_default) {
        await clearOtherDefaults(channel.id, candidate.id as string);
      }
      let row: MethodRow | undefined;
      try {
        [row] = await db.insert(schema.channelPaymentMethod).values(candidate).returning();
      } catch (error) {
        throw writeError(error);
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'channel_payment_method.create',
        action: 'create',
        resource: {
          type: 'channel_payment_method',
          id: row.id,
          display: row.display_name,
          parent: { type: 'channel', id: channel.id },
        },
        after: row,
      });
      await changed(context, row, 'created', []);
      return presentMethod(row);
    }) satisfies OperationHandler<typeof channelPaymentMethodCreate>,

    update: (async (input: UpdateInput, context) => {
      const environment = environmentOf(context);
      const current = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const channel = await findChannel(current.channel_id);
      const gateway = await findGateway(environment.id, current.gateway_config_id, {
        field: 'id',
      });
      const changes = ruleColumns(input);
      const candidate = { ...current, ...changes } as MethodInsert & MethodRow;
      // A disabled gateway's methods stay editable, but cannot be switched on (BR-F16-04).
      await checkMethod(candidate, channel, gateway, {
        creating: changes.is_enabled === true && !current.is_enabled,
      });
      const diff = METHOD_CHANGE_FIELDS.filter((field) => {
        if (field === 'min_amount' || field === 'max_amount') {
          return !sameAmount(current[field], candidate[field]);
        }
        return JSON.stringify(current[field] ?? null) !== JSON.stringify(candidate[field] ?? null);
      });
      if (diff.length === 0 && changes.private_metadata === undefined) {
        return presentMethod(current);
      }
      if (changes.is_default === true) await clearOtherDefaults(current.channel_id, current.id);
      let updated: MethodRow | undefined;
      try {
        [updated] = await db
          .update(schema.channelPaymentMethod)
          .set({
            ...changes,
            version: sql`${schema.channelPaymentMethod.version} + 1`,
            updated_at: new Date(),
            ...actorColumns(context),
          })
          .where(eq(schema.channelPaymentMethod.id, current.id))
          .returning();
      } catch (error) {
        throw writeError(error);
      }
      if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
      await writeAudit(deps.audit, context, {
        operation: 'channel_payment_method.update',
        action: 'update',
        resource: {
          type: 'channel_payment_method',
          id: updated.id,
          display: updated.display_name,
          parent: { type: 'channel', id: updated.channel_id },
        },
        before: current,
        after: updated,
      });
      if (diff.length > 0) await changed(context, updated, 'updated', [...diff]);
      return presentMethod(updated);
    }) satisfies OperationHandler<typeof channelPaymentMethodUpdate>,

    reorder: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannel(input.channel_id);
      await db.execute(sql`select 1 from channel where id = ${channel.id} for update`);
      const rows = await channelMethods(channel.id);
      const wanted = decodeIds('cpy', input.method_ids, 'method_ids');
      const have = new Set(rows.map((row) => row.id));
      if (
        wanted.length !== input.method_ids.length ||
        wanted.length !== have.size ||
        wanted.some((id) => !have.has(id))
      ) {
        throw invalid('method_ids', 'must_list_all_methods', { count: have.size });
      }
      const byId = new Map(rows.map((row) => [row.id, row]));
      const moved: MethodRow[] = [];
      for (const [index, id] of wanted.entries()) {
        const row = byId.get(id) as MethodRow;
        if (row.sort === index) continue;
        await db
          .update(schema.channelPaymentMethod)
          .set({
            sort: index,
            version: sql`${schema.channelPaymentMethod.version} + 1`,
            updated_at: new Date(),
            ...actorColumns(context),
          })
          .where(eq(schema.channelPaymentMethod.id, id));
        moved.push(row);
      }
      if (moved.length > 0) {
        await writeAudit(deps.audit, context, {
          operation: 'channel_payment_method.reorder',
          action: 'update',
          resource: { type: 'channel', id: channel.id, display: channel.name },
          context: { method_ids: wanted.map(cpyId) },
        });
        for (const row of moved) await changed(context, row, 'reordered', ['sort']);
      }
      return { items: await presentMethods(await channelMethods(channel.id)) };
    }) satisfies OperationHandler<typeof channelPaymentMethodReorder>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      await db
        .delete(schema.channelPaymentMethod)
        .where(eq(schema.channelPaymentMethod.id, current.id));
      await writeAudit(deps.audit, context, {
        operation: 'channel_payment_method.delete',
        action: 'delete',
        resource: {
          type: 'channel_payment_method',
          id: current.id,
          display: current.display_name,
          parent: { type: 'channel', id: current.channel_id },
        },
        before: current,
      });
      await changed(context, current, 'deleted', []);
      return { deleted: true };
    }) satisfies OperationHandler<typeof channelPaymentMethodDelete>,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      const values = {
        display_name:
          input.display_name === undefined || input.display_name === null
            ? null
            : cleanText(input.display_name, 'display_name', 100),
        description: input.description ?? null,
        instructions: input.instructions ?? null,
        translated_by: input.translated_by ?? 'human',
        status: input.status ?? 'published',
        source_hash: methodSourceHash(method),
      } as const;
      await db
        .insert(schema.channelPaymentMethodTranslation)
        .values({
          environment_id: method.environment_id,
          channel_payment_method_id: method.id,
          locale: input.locale,
          ...values,
        })
        .onConflictDoUpdate({
          target: [
            schema.channelPaymentMethodTranslation.channel_payment_method_id,
            schema.channelPaymentMethodTranslation.locale,
          ],
          set: { ...values, updated_at: new Date() },
        });
      await writeAudit(deps.audit, context, {
        operation: 'channel_payment_method.translate',
        action: 'update',
        resource: {
          type: 'channel_payment_method',
          id: method.id,
          display: method.display_name,
          parent: { type: 'channel', id: method.channel_id },
        },
        context: { locale: input.locale },
      });
      await changed(context, method, 'updated', ['translations']);
      return presentMethod(await reload(method.id));
    }) satisfies OperationHandler<typeof channelPaymentMethodTranslate>,

    simulate: (async (input, context) => {
      environmentOf(context);
      const channel = await findChannel(input.channel_id);
      const guest = input.is_guest ?? true;
      return availableFor(
        context,
        channel,
        {
          amount: parseAmount(input.amount),
          currency: channel.currency_code,
          billingCountry: input.billing_country?.toUpperCase() ?? null,
          shippingCountry: input.shipping_country?.toUpperCase() ?? null,
          defaultCountry: channel.default_country,
          customerId: guest ? null : 'simulated',
          customerGroupIds: decodeIds('cgr', input.customer_group_ids ?? [], 'customer_group_ids'),
          deliveryKind: input.delivery_kind ?? null,
          target: 'checkout',
          orderUnpaid: true,
          failedAttempts: new Map(),
        },
        input.locale,
      );
    }) satisfies OperationHandler<typeof channelPaymentMethodSimulate>,

    /** §8.1 for a shopper's checkout or unpaid order (F15/F18 through the targets port). */
    available: (async (input, context) => {
      environmentOf(context);
      const target = await targetOf(input);
      if (target.kind === 'order' && target.isCancelled) {
        throw paymentError('ORDER_NOT_PAYABLE', 'order_id');
      }
      const channel = await findChannel(target.channelId);
      const failed = await failedAttempts(target);
      return availableFor(
        context,
        channel,
        {
          amount: target.entitled,
          currency: target.currency,
          billingCountry: target.billingCountry,
          shippingCountry: target.shippingCountry,
          defaultCountry: channel.default_country,
          customerId: target.customerId,
          customerGroupIds: target.customerGroupIds,
          deliveryKind: target.deliveryKind,
          target: target.kind,
          orderUnpaid: target.kind === 'checkout' || target.entitled > 0n,
          failedAttempts: failed,
        },
        input.locale ?? target.locale ?? undefined,
      );
    }) satisfies OperationHandler<typeof paymentMethodsList>,

    reload,
  };
}
