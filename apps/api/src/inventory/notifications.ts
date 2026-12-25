import { createHash, randomBytes } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  inventoryError,
  newRequestId,
  PURCHASABLE_STATES,
  resolveList,
  type StockNotificationRequest,
  type stockNotificationListMine,
  type stockNotificationRequestCancel,
  type stockNotificationRequestCreate,
  type stockNotificationRequestDispatchNow,
  type stockNotificationRequestList,
  type stockNotificationRequestSummary,
  type stockNotificationSubscribe,
  type stockNotificationUnsubscribe,
} from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { maskAddress } from '../automations/consent-tokens.js';
import { channelLink } from '../channels/links.js';
import {
  emit,
  environmentOf,
  notFound,
  writeAudit,
  type EventContext,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { findVariant } from '../products/support.js';
import { INF } from './availability-rules.js';
import { availabilityEngine } from './availability.js';
import type { LedgerContext } from './ledger.js';
import type { InventoryDependencies } from './ports.js';

// F10 §5.14, §8.14, BR-F10-68/69 notify-me (slice F10.12). Requests wait as `pending`; once the
// variant is purchasable in the channel, a dispatch wave hands the oldest ones to F19 (FIFO, wave
// size from the sellable quantity × `stock_notification_batch_ratio`, capped, one wave per cooldown).

export const STOCK_NOTIFICATION_JOB = 'inventory.stock_notification_dispatch';

type Row = schema.StockNotificationRequestRow;
type Settings = {
  enabled: boolean;
  ratio: number;
  maxBatch: number;
  expiryDays: number;
  cooldownMinutes: number;
};

const SORT: SortColumns = { id: sql`r.id`, created_at: sql`r.created_at` };
const IP_LIMIT_PER_HOUR = 5;
const EMAIL_LIMIT_PER_DAY = 50;
const MAX_ATTEMPTS = 5;
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const purchasable = (state: string) => (PURCHASABLE_STATES as readonly string[]).includes(state);

/** What a request shows of its product: F07's names, in the request's language when `localized`. */
type Details = {
  product_name: string;
  product_slug: string;
  variant_name: string | null;
  sku: string | null;
  thumbnail: string | null;
  customer_name: string | null;
};

/** The thumbnail of `p`, else its first gallery image (BR-F07-43), as an asset uuid. */
const THUMBNAIL = sql`(select m.asset_id from product_media m join asset a on a.id = m.asset_id
  where m.product_id = p.id and a.kind = 'image' and a.deleted_at is null
    and m.role in ('thumbnail', 'gallery')
  order by (m.role = 'thumbnail') desc, m.sort_order limit 1)`;

async function detailsOf(
  requestIds: readonly string[],
  localized: boolean,
): Promise<Map<string, Details>> {
  if (requestIds.length === 0) return new Map();
  const found = await db.execute<Details & { id: string }>(sql`
    select r.id, coalesce(pt.name, p.name) as product_name, coalesce(pt.slug, p.slug) as product_slug,
      coalesce(vt.name, v.name) as variant_name, v.sku::text as sku, ${THUMBNAIL} as thumbnail,
      coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email::text) as customer_name
    from stock_notification_request r
      join product p on p.id = r.product_id
      join product_variant v on v.id = r.variant_id
      left join customer c on c.id = r.customer_id
      left join product_translation pt on ${localized} and pt.product_id = p.id
        and pt.status = 'published' and lower(pt.locale) = lower(r.locale)
      left join product_variant_translation vt on ${localized} and vt.variant_id = v.id
        and vt.status = 'published' and lower(vt.locale) = lower(r.locale)
    where r.id in (${sql.join(
      requestIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  return new Map(found.rows.map((row) => [row.id, row]));
}

/** Without `customers:read` (`people` false) the contact details are masked. */
function present(
  row: Row,
  details: Details | undefined,
  people: boolean,
): StockNotificationRequest {
  const contact = (channel: 'email' | 'sms', value: string | null) =>
    value === null || people ? value : maskAddress(channel, value);
  return {
    id: encodePublicId('snr', row.id),
    variant_id: encodePublicId('var', row.variant_id),
    product_id: encodePublicId('prd', row.product_id),
    product_name: details?.product_name ?? '',
    variant_name: details?.variant_name ?? null,
    sku: details?.sku ?? null,
    channel_id: encodePublicId('chn', row.channel_id),
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    customer_name: people ? (details?.customer_name ?? null) : null,
    email: contact('email', row.email),
    phone: contact('sms', row.phone),
    delivery_channel: row.delivery_channel,
    locale: row.locale,
    status: row.status,
    source: row.source,
    marketing_opt_in: row.marketing_opt_in,
    expires_at: row.expires_at.toISOString(),
    queued_at: iso(row.queued_at),
    notified_at: iso(row.notified_at),
    message_id: row.message_id ? encodePublicId('msg', row.message_id) : null,
    attempts: row.attempts,
    last_error: row.last_error,
    created_at: row.created_at.toISOString(),
  };
}

async function settingsOf(channelId: string): Promise<Settings> {
  const [row] = await db
    .select()
    .from(schema.channelInventorySettings)
    .where(sql`${schema.channelInventorySettings.channel_id} = ${channelId}`)
    .limit(1);
  return {
    enabled: row?.stock_notifications_enabled ?? true,
    ratio: Number(row?.stock_notification_batch_ratio ?? 3),
    maxBatch: row?.stock_notification_max_batch ?? 500,
    expiryDays: row?.stock_notification_expiry_days ?? 90,
    cooldownMinutes: row?.stock_notification_cooldown_minutes ?? 60,
  };
}

/** `chn_…` or the channel slug; the channel's default locale with it. */
async function channelOf(ref: string, field: string) {
  const id = decodePublicId('chn', ref);
  const [row] = await db
    .select({ id: schema.channel.id, locale: schema.channel.default_locale })
    .from(schema.channel)
    .where(id ? sql`${schema.channel.id} = ${id}` : sql`${schema.channel.slug} = ${ref}`)
    .limit(1);
  if (!row) throw notFound(field);
  return row;
}

/** The shopper's own address for the delivery channel (F14 `customer`, read-only). */
async function customerContact(customerId: string) {
  const [row] = await db
    .select({ email: schema.customer.email, phone: schema.customer.phone })
    .from(schema.customer)
    .where(sql`${schema.customer.id} = ${customerId}`)
    .limit(1);
  return row ?? null;
}

const seesPeople = (context: OperationContext) =>
  context.principal.permissions.has('customers:read');

async function presentOne(row: Row, context: OperationContext) {
  return present(row, (await detailsOf([row.id], false)).get(row.id), seesPeople(context));
}

const system = (): EventContext => ({
  requestId: newRequestId(),
  principal: { actor: { type: 'system', id: null } },
});

export function notificationService(deps: InventoryDependencies) {
  const engine = availabilityEngine(deps);

  async function availabilityOf(variantId: string, channelId: string) {
    const { results } = await engine.compute([variantId], { channelId, forStaff: false });
    return results.get(variantId) ?? null;
  }

  async function load(ref: string, field: string, lock = false): Promise<Row> {
    const id = decodePublicId('snr', ref);
    if (!id) throw notFound(field);
    const query = db
      .select()
      .from(schema.stockNotificationRequest)
      .where(sql`${schema.stockNotificationRequest.id} = ${id}`)
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound(field);
    return row;
  }

  type Capture = {
    variantRef: string;
    channelRef: string;
    channelField: string;
    customerId: string | null;
    email: string | undefined;
    phone: string | undefined;
    deliveryChannel: 'email' | 'sms' | 'push';
    locale: string | undefined;
    source: 'storefront' | 'admin';
    marketing: boolean;
    consentTextVersion: string | null;
    ip: string | null;
    userAgent: string | null;
  };

  /** BR-F10-68: one active request per (variant, channel, address); answers the existing one. */
  async function capture(context: LedgerContext & { environmentId: string }, input: Capture) {
    const channel = await channelOf(input.channelRef, input.channelField);
    const settings = await settingsOf(channel.id);
    if (!settings.enabled) throw inventoryError('NOTIFICATIONS_DISABLED', input.channelField);
    const variant = await findVariant(context.environmentId, input.variantRef, {
      field: 'variant_id',
    });
    const availability = await availabilityOf(variant.id, channel.id);
    if (availability && purchasable(availability.computed.state)) {
      throw inventoryError('ALREADY_AVAILABLE', 'variant_id', {
        state: availability.computed.state,
      });
    }

    let email = input.email?.trim().toLowerCase() ?? null;
    let phone = input.phone ?? null;
    if (input.customerId && !email && !phone) {
      const contact = await customerContact(input.customerId);
      if (input.deliveryChannel === 'email') email = contact?.email ?? null;
      if (input.deliveryChannel === 'sms') phone = contact?.phone ?? null;
    }
    if (input.deliveryChannel === 'email' && !email) {
      throw new ApiError({ code: 'REQUIRED', field: 'email' });
    }
    if (input.deliveryChannel === 'sms' && !phone) {
      throw new ApiError({ code: 'REQUIRED', field: 'phone' });
    }
    if (input.deliveryChannel === 'push' && !input.customerId) {
      throw new ApiError({
        code: 'INVALID',
        field: 'delivery_channel',
        details: { reason: 'push_needs_customer' },
      });
    }

    const [existing] = await db
      .select()
      .from(schema.stockNotificationRequest)
      .where(
        sql`${schema.stockNotificationRequest.variant_id} = ${variant.id}
          and ${schema.stockNotificationRequest.channel_id} = ${channel.id}
          and ${schema.stockNotificationRequest.status} in ('pending', 'queued')
          and (${email ? sql`${schema.stockNotificationRequest.email} = ${email}` : sql`false`}
            or ${phone ? sql`${schema.stockNotificationRequest.phone} = ${phone}` : sql`false`}
            or ${input.customerId && !email && !phone ? sql`${schema.stockNotificationRequest.customer_id} = ${input.customerId}` : sql`false`})`,
      )
      .limit(1);
    if (existing) return { row: existing, created: false };

    const ipHash = input.ip ? sha256(`${input.ip}:${context.environmentId}`) : null;
    if (input.source === 'storefront') {
      const [counts] = (
        await db.execute<{ by_ip: number; by_email: number }>(sql`
          select
            count(*) filter (where request_ip_hash = ${ipHash} and created_at > now() - interval '1 hour')::int as by_ip,
            count(*) filter (where email = ${email} and created_at > now() - interval '1 day')::int as by_email
          from stock_notification_request
          where (request_ip_hash = ${ipHash} or email = ${email})
            and created_at > now() - interval '1 day'`)
      ).rows;
      if (
        (ipHash && (counts?.by_ip ?? 0) >= IP_LIMIT_PER_HOUR) ||
        (counts?.by_email ?? 0) >= EMAIL_LIMIT_PER_DAY
      ) {
        throw new ApiError({ code: 'RATE_LIMITED', details: { reason: 'stock_notification' } });
      }
    }

    const consentReference = await deps.backInStock.recordConsent(context.environmentId, context, {
      customerId: input.customerId,
      deliveryChannel: input.deliveryChannel,
      marketing: input.marketing,
      source: input.source,
      consentTextVersion: input.consentTextVersion,
      ip: input.ip,
      userAgent: input.userAgent,
    });
    const [row] = await db
      .insert(schema.stockNotificationRequest)
      .values({
        variant_id: variant.id,
        product_id: variant.product_id,
        channel_id: channel.id,
        customer_id: input.customerId,
        email,
        phone,
        delivery_channel: input.deliveryChannel,
        locale: input.locale ?? channel.locale,
        source: input.source,
        marketing_opt_in: input.marketing,
        consent_reference: consentReference,
        consent_text_version: input.consentTextVersion,
        expires_at: new Date(Date.now() + settings.expiryDays * 86_400_000),
        cancel_token_hash: sha256(randomBytes(32).toString('base64url')),
        request_ip_hash: ipHash,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await emit(context, 'inventory.stock_notification.requested', row.id, {
      id: encodePublicId('snr', row.id),
      variant_id: encodePublicId('var', row.variant_id),
      product_id: encodePublicId('prd', row.product_id),
      channel_id: encodePublicId('chn', row.channel_id),
      customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
      email: row.email,
      delivery_channel: row.delivery_channel,
      locale: row.locale,
    });
    return { row, created: true };
  }

  async function cancel(
    context: EventContext,
    row: Row,
    reason: 'unsubscribed' | 'staff' | 'expired',
  ) {
    const status = reason === 'expired' ? 'expired' : 'cancelled';
    const [updated] = await db
      .update(schema.stockNotificationRequest)
      .set({ status, updated_at: new Date() })
      .where(
        sql`${schema.stockNotificationRequest.id} = ${row.id} and ${schema.stockNotificationRequest.status} in ('pending', 'queued')`,
      )
      .returning();
    if (updated) {
      await emit(context, 'inventory.stock_notification.cancelled', row.id, {
        id: encodePublicId('snr', row.id),
        reason,
      });
    }
    return updated ?? row;
  }

  /** The `product` and `variant` render objects of each request, in its language. */
  async function renderObjects(environmentId: string, requests: readonly Row[]) {
    const [environment] = (
      await db.execute<{ type: string }>(
        sql`select type from environment where id = ${environmentId}`,
      )
    ).rows;
    const production = environment?.type === 'production';
    const details = await detailsOf(
      requests.map((request) => request.id),
      true,
    );
    const images = await deps.images.urls(
      [...details.values()].flatMap((item) => item.thumbnail ?? []),
      'email_600',
    );
    const out = new Map<string, Record<string, unknown>>();
    for (const request of requests) {
      const item = details.get(request.id);
      if (!item) continue;
      const values = {
        product_slug: item.product_slug,
        product_id: encodePublicId('prd', request.product_id),
      };
      const variantId = encodePublicId('var', request.variant_id);
      const options = { locale: request.locale, production };
      const url =
        (await channelLink(
          request.channel_id,
          'variant',
          { ...values, variant_id: variantId, variant_sku: item.sku ?? '' },
          options,
        )) ?? (await channelLink(request.channel_id, 'product', values, options));
      out.set(request.id, {
        product: {
          id: values.product_id,
          name: item.product_name,
          url,
          image_url: item.thumbnail ? (images.get(item.thumbnail) ?? null) : null,
        },
        variant: { id: variantId, name: item.variant_name, sku: item.sku },
      });
    }
    return out;
  }

  /** §8.14 one wave for (variant, channel). */
  async function wave(
    context: EventContext,
    environmentId: string,
    variantId: string,
    channelId: string,
    options: { max?: number | undefined; ignoreCooldown: boolean },
  ): Promise<{
    waveId: string | null;
    queued: number;
    failed: number;
    pending: number;
    available: boolean;
  }> {
    const pendingCount = async () =>
      (
        await db.execute<{ n: number }>(sql`
          select count(*)::int as n from stock_notification_request
          where variant_id = ${variantId} and channel_id = ${channelId}
            and status = 'pending' and expires_at > now()`)
      ).rows[0]?.n ?? 0;
    const idle = async (available: boolean) => ({
      waveId: null,
      queued: 0,
      failed: 0,
      pending: await pendingCount(),
      available,
    });
    const settings = await settingsOf(channelId);
    if (!settings.enabled) return idle(false);
    if (!options.ignoreCooldown && settings.cooldownMinutes > 0) {
      const [last] = (
        await db.execute<{ at: Date | null }>(sql`
          select max(queued_at) as at from stock_notification_request
          where variant_id = ${variantId} and channel_id = ${channelId} and dispatch_wave_id is not null`)
      ).rows;
      if (
        last?.at &&
        Date.now() - new Date(last.at).getTime() < settings.cooldownMinutes * 60_000
      ) {
        return idle(true);
      }
    }
    const availability = await availabilityOf(variantId, channelId);
    if (!availability || !purchasable(availability.computed.state)) return idle(false);
    const computed = availability.computed;
    const unlimited =
      availability.kind === 'not_tracked' ||
      availability.kind === 'preorder' ||
      (computed.backorder === INF && (computed.quantity ?? 0) === 0);
    let size = unlimited
      ? settings.maxBatch
      : Math.min(
          settings.maxBatch,
          Math.ceil(
            ((computed.quantity ?? 0) + (computed.backorder === INF ? 0 : computed.backorder)) *
              settings.ratio,
          ),
        );
    if (options.max !== undefined) size = Math.min(size, options.max);
    if (size <= 0) return idle(true);

    const requests = await db
      .select()
      .from(schema.stockNotificationRequest)
      .where(
        sql`${schema.stockNotificationRequest.variant_id} = ${variantId}
          and ${schema.stockNotificationRequest.channel_id} = ${channelId}
          and ${schema.stockNotificationRequest.status} = 'pending'
          and ${schema.stockNotificationRequest.expires_at} > now()`,
      )
      .orderBy(schema.stockNotificationRequest.created_at, schema.stockNotificationRequest.id)
      .limit(size)
      .for('update', { skipLocked: true });
    if (requests.length === 0) return idle(true);

    const waveId = crypto.randomUUID();
    const now = new Date();
    let queued = 0;
    let failed = 0;
    const objects = await renderObjects(environmentId, requests);
    for (const request of requests) {
      const outcome = await deps.backInStock.send(environmentId, context, {
        requestId: request.id,
        deliveryChannel: request.delivery_channel,
        customerId: request.customer_id,
        email: request.email,
        phone: request.phone,
        locale: request.locale,
        channelId: request.channel_id,
        data: objects.get(request.id) ?? {},
      });
      if (outcome.status === 'not_configured') break;
      const base = {
        dispatch_wave_id: waveId,
        queued_at: now,
        updated_at: now,
      };
      if (outcome.status === 'queued') {
        queued += 1;
        await db
          .update(schema.stockNotificationRequest)
          .set({ ...base, status: 'notified', notified_at: now, message_id: outcome.messageId })
          .where(sql`${schema.stockNotificationRequest.id} = ${request.id}`);
        await emit(context, 'inventory.stock_notification.triggered', request.id, {
          id: encodePublicId('snr', request.id),
          variant_id: encodePublicId('var', request.variant_id),
          channel_id: encodePublicId('chn', request.channel_id),
          customer_id: request.customer_id ? encodePublicId('cus', request.customer_id) : null,
          email: request.email,
          wave_id: waveId,
        });
      } else {
        const attempts = request.attempts + 1;
        const final = outcome.status === 'failed' || attempts >= MAX_ATTEMPTS;
        if (final) failed += 1;
        await db
          .update(schema.stockNotificationRequest)
          .set({
            ...base,
            status: final ? 'failed' : 'pending',
            attempts: Math.min(attempts, MAX_ATTEMPTS),
            last_error: outcome.error.slice(0, 1000),
          })
          .where(sql`${schema.stockNotificationRequest.id} = ${request.id}`);
      }
    }
    if (queued + failed > 0) {
      await emit(context, 'inventory.stock_notification.dispatched', variantId, {
        variant_id: encodePublicId('var', variantId),
        channel_id: encodePublicId('chn', channelId),
        wave_id: waveId,
        count: queued,
      });
    }
    return {
      waveId: queued + failed > 0 ? waveId : null,
      queued,
      failed,
      pending: await pendingCount(),
      available: true,
    };
  }

  /** Expired requests, then one wave per (variant, channel) that waits, in this environment. */
  async function runEnvironment(environmentId: string): Promise<number> {
    const context = system();
    const expired = await db
      .select()
      .from(schema.stockNotificationRequest)
      .where(
        sql`${schema.stockNotificationRequest.status} = 'pending' and ${schema.stockNotificationRequest.expires_at} <= now()`,
      )
      .limit(500);
    for (const row of expired) await cancel(context, row, 'expired');
    const pairs = await db.execute<{ variant_id: string; channel_id: string }>(sql`
      select distinct variant_id, channel_id from stock_notification_request
      where status = 'pending' and expires_at > now() limit 200`);
    let queued = 0;
    for (const pair of pairs.rows) {
      queued += (
        await wave(context, environmentId, pair.variant_id, pair.channel_id, {
          ignoreCooldown: false,
        })
      ).queued;
    }
    return queued;
  }

  async function tick(): Promise<number> {
    if (!deps.backInStock.configured) return 0;
    const environments = await runCrossEnv('stock_notification_scan', async () => {
      const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
        select distinct r.environment_id, e.organization_id
        from stock_notification_request r join environment e on e.id = r.environment_id
        where r.status = 'pending' limit 100`);
      return found.rows;
    });
    let total = 0;
    for (const environment of environments) {
      total += await runInScope(
        {
          kind: 'environment',
          organizationId: environment.organization_id,
          environmentId: environment.environment_id,
        },
        () => runEnvironment(environment.environment_id),
      );
    }
    return total;
  }

  // -------------------------------------------------------------------------------------------
  // Storefront

  const subscribe = (async (input, context) => {
    const { row } = await capture(
      { ...context, environmentId: environmentOf(context).id },
      {
        variantRef: input.variant_id,
        channelRef: input.channel,
        channelField: 'channel',
        customerId: context.customer?.customerId ?? null,
        email: input.email,
        phone: input.phone,
        deliveryChannel: input.delivery_channel,
        locale: input.locale,
        source: 'storefront',
        marketing: input.marketing_opt_in,
        consentTextVersion: input.consent_text_version,
        ip: context.request.ip,
        userAgent: context.request.userAgent,
      },
    );
    return { id: encodePublicId('snr', row.id), status: row.status };
  }) satisfies OperationHandler<typeof stockNotificationSubscribe>;

  const unsubscribe = (async (input, context) => {
    const row = await load(input.id, 'id', true);
    const owner = context.customer?.customerId;
    const byToken = input.token !== undefined && sha256(input.token) === row.cancel_token_hash;
    const byOwner = owner !== undefined && row.customer_id === owner;
    if (!byToken && !byOwner) throw notFound('id');
    const updated = await cancel(context, row, 'unsubscribed');
    return { id: encodePublicId('snr', updated.id), status: updated.status };
  }) satisfies OperationHandler<typeof stockNotificationUnsubscribe>;

  const listMine = (async (_input, context) => {
    const customerId = context.customer?.customerId;
    if (!customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
    const rows = await db
      .select()
      .from(schema.stockNotificationRequest)
      .where(sql`${schema.stockNotificationRequest.customer_id} = ${customerId}`)
      .orderBy(sql`${schema.stockNotificationRequest.created_at} desc`)
      .limit(200);
    const details = await detailsOf(
      rows.map((row) => row.id),
      true,
    );
    const images = await deps.images.urls(
      [...details.values()].flatMap((item) => item.thumbnail ?? []),
      'thumb_160',
    );
    return {
      items: rows.map((row) => {
        const item = details.get(row.id);
        const full = present(row, item, true);
        return {
          id: full.id,
          variant_id: full.variant_id,
          product_id: full.product_id,
          product_name: full.product_name,
          product_slug: item?.product_slug ?? '',
          variant_name: full.variant_name,
          image_url: item?.thumbnail ? (images.get(item.thumbnail) ?? null) : null,
          channel_id: full.channel_id,
          delivery_channel: full.delivery_channel,
          status: full.status,
          expires_at: full.expires_at,
          notified_at: full.notified_at,
          created_at: full.created_at,
        };
      }),
    };
  }) satisfies OperationHandler<typeof stockNotificationListMine>;

  // -------------------------------------------------------------------------------------------
  // Admin

  const list = (async (input, context) => {
    const people = seesPeople(context);
    // Filtering by a person would tell whether that person waits.
    if (!people && (input.customer_id !== undefined || input.email !== undefined)) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { required: ['customers:read'] },
      });
    }
    const resolved = resolveList(input, {
      sortable: ['created_at'],
      defaultSort: [{ field: 'created_at', direction: 'desc' }],
    });
    const environment = environmentOf(context);
    const variant = input.variant_id
      ? (await findVariant(environment.id, input.variant_id, { field: 'variant_id' })).id
      : null;
    const product = input.product_id ? decodePublicId('prd', input.product_id) : null;
    const channel = input.channel_id ? (await channelOf(input.channel_id, 'channel_id')).id : null;
    const customer = input.customer_id ? decodePublicId('cus', input.customer_id) : null;
    const email = input.email?.trim().toLowerCase() ?? null;
    const cursorQuery = {
      op: 'stock_notification_request.list',
      filter: {
        variant,
        product,
        channel,
        customer,
        email,
        status: input.status ?? null,
        from: input.created_from ?? null,
        to: input.created_to ?? null,
      },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const found = await db.execute<{ id: string; created_at: Date }>(sql`
      select r.id, r.created_at from stock_notification_request r
      where true
        ${variant ? sql`and r.variant_id = ${variant}` : sql``}
        ${product ? sql`and r.product_id = ${product}` : sql``}
        ${channel ? sql`and r.channel_id = ${channel}` : sql``}
        ${customer ? sql`and r.customer_id = ${customer}` : sql``}
        ${email ? sql`and r.email = ${email}` : sql``}
        ${input.status ? sql`and r.status = ${input.status}` : sql``}
        ${input.created_from ? sql`and r.created_at >= ${input.created_from}::timestamptz` : sql``}
        ${input.created_to ? sql`and r.created_at < ${input.created_to}::timestamptz` : sql``}
        ${after ? sql`and ${keysetWhere(resolved.sort, after, SORT)}` : sql``}
      order by ${orderBy(resolved.sort, SORT)}
      limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const ids = page.items.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(schema.stockNotificationRequest)
            .where(
              sql`${schema.stockNotificationRequest.id} in (${sql.join(
                ids.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const details = await detailsOf(ids, false);
    return {
      items: ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [present(row, details.get(id), people)] : [];
      }),
      page_info: page.page_info,
    };
  }) satisfies OperationHandler<typeof stockNotificationRequestList>;

  const summary = (async (input) => {
    const channel = input.channel_id ? (await channelOf(input.channel_id, 'channel_id')).id : null;
    const found = await db.execute<{
      variant_id: string;
      product_id: string;
      product_name: string;
      variant_name: string | null;
      sku: string | null;
      thumbnail: string | null;
      channel_id: string;
      pending_count: number;
      oldest_at: Date;
      state: schema.VariantChannelAvailabilityRow['published_state'] | null;
      quantity_sellable: number;
    }>(sql`
      with waiting as (
        select r.variant_id, r.channel_id, count(*)::int as pending_count,
          min(r.created_at) as oldest_at
        from stock_notification_request r
        where r.status = 'pending' and r.expires_at > now()
          ${channel ? sql`and r.channel_id = ${channel}` : sql``}
        group by r.variant_id, r.channel_id
        order by pending_count desc, oldest_at asc
        limit ${input.limit})
      select w.*, p.id as product_id, p.name as product_name, v.name as variant_name,
        v.sku::text as sku, ${THUMBNAIL} as thumbnail, vca.published_state as state,
        coalesce(vca.quantity_sellable, 0) as quantity_sellable
      from waiting w
        join product_variant v on v.id = w.variant_id
        join product p on p.id = v.product_id
        left join variant_channel_availability vca
          on vca.variant_id = w.variant_id and vca.channel_id = w.channel_id
      order by w.pending_count desc, w.oldest_at asc`);
    return {
      email_delivery: await deps.backInStock.delivery('email', channel),
      items: found.rows.map((row) => ({
        variant_id: encodePublicId('var', row.variant_id),
        product_id: encodePublicId('prd', row.product_id),
        product_name: row.product_name,
        variant_name: row.variant_name,
        sku: row.sku,
        thumbnail: row.thumbnail ? encodePublicId('ast', row.thumbnail) : null,
        channel_id: encodePublicId('chn', row.channel_id),
        pending_count: row.pending_count,
        oldest_at: new Date(row.oldest_at).toISOString(),
        state: row.state,
        quantity_sellable: row.quantity_sellable,
      })),
    };
  }) satisfies OperationHandler<typeof stockNotificationRequestSummary>;

  const create = (async (input, context) => {
    const customerId = input.customer_id
      ? (decodePublicId('cus', input.customer_id) ?? null)
      : null;
    if (input.customer_id && !customerId) throw notFound('customer_id');
    if (customerId && !(await customerContact(customerId))) throw notFound('customer_id');
    const { row, created } = await capture(
      { ...context, environmentId: environmentOf(context).id },
      {
        variantRef: input.variant_id,
        channelRef: input.channel_id,
        channelField: 'channel_id',
        customerId,
        email: input.email,
        phone: input.phone,
        deliveryChannel: input.delivery_channel,
        locale: input.locale,
        source: 'admin',
        marketing: false,
        consentTextVersion: input.consent.source,
        ip: null,
        userAgent: null,
      },
    );
    if (created) {
      await writeAudit(deps.audit, context, {
        operation: 'stock_notification_request.create',
        action: 'create',
        resource: { type: 'stock_notification_request', id: row.id },
        context: { consent_source: input.consent.source },
      });
    }
    return presentOne(row, context);
  }) satisfies OperationHandler<typeof stockNotificationRequestCreate>;

  const cancelMany = (async (input, context) => {
    const results: { id: string; status: Row['status'] | null; error: string | null }[] = [];
    for (const ref of input.ids) {
      const id = decodePublicId('snr', ref);
      const [row] = id
        ? await db
            .select()
            .from(schema.stockNotificationRequest)
            .where(sql`${schema.stockNotificationRequest.id} = ${id}`)
            .for('update')
        : [];
      if (!row) {
        results.push({ id: ref, status: null, error: 'NOT_FOUND' });
        continue;
      }
      if (row.status !== 'pending' && row.status !== 'queued') {
        results.push({ id: ref, status: row.status, error: 'STATE_TRANSITION' });
        continue;
      }
      const updated = await cancel(context, row, 'staff');
      await writeAudit(deps.audit, context, {
        operation: 'stock_notification_request.cancel',
        action: 'execute',
        resource: { type: 'stock_notification_request', id: row.id },
        context: { previous_status: row.status },
      });
      results.push({ id: ref, status: updated.status, error: null });
    }
    return { results };
  }) satisfies OperationHandler<typeof stockNotificationRequestCancel>;

  const dispatchNow = (async (input, context) => {
    const environment = environmentOf(context);
    const variant = await findVariant(environment.id, input.variant_id, { field: 'variant_id' });
    const channel = await channelOf(input.channel_id, 'channel_id');
    const result = await wave(context, environment.id, variant.id, channel.id, {
      max: input.max,
      ignoreCooldown: true,
    });
    if (!result.available) throw inventoryError('NOT_AVAILABLE', 'variant_id');
    await writeAudit(deps.audit, context, {
      operation: 'stock_notification_request.dispatch_now',
      action: 'execute',
      resource: { type: 'variant', id: variant.id },
      context: { queued: result.queued, failed: result.failed },
    });
    return {
      wave_id: result.waveId,
      queued: result.queued,
      failed: result.failed,
      pending: result.pending,
    };
  }) satisfies OperationHandler<typeof stockNotificationRequestDispatchNow>;

  return {
    tick,
    runEnvironment,
    handlers: { subscribe, unsubscribe, listMine, list, summary, create, cancelMany, dispatchNow },
  };
}

export type NotificationService = ReturnType<typeof notificationService>;
export type { OperationContext };
