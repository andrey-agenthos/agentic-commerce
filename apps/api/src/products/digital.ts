import { createHash, randomBytes } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  productError,
  resolveList,
  type DigitalContent,
  type DownloadLink,
  type digitalContentGet,
  type digitalContentRemove,
  type digitalContentSet,
  type digitalDownloadLinkList,
  type digitalDownloadLinkReissue,
  type digitalDownloadLinkRevoke,
  type digitalDownloadResolve,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import {
  emit,
  environmentOf,
  notFound,
  writeAudit,
  type EventContext,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { ProductDependencies, PublishChecks } from './ports.js';
import { findVariant } from './support.js';

// F07 §5.11–5.12, §8.14 (slice F07.11): digital content of a variant and the download links F18
// fulfillment issues for it. A link's raw token exists only in the URL handed out; the table keeps
// its SHA-256. The file itself is served by F09: a private asset through a short-lived signed URL.

type ContentRow = schema.DigitalContentRow;
type LinkRow = schema.DigitalDownloadLinkRow;

const SORT: SortColumns = { id: sql`l.id`, created_at: sql`l.created_at` };
/** F09 signs the file for this long once a download is counted. */
const FILE_URL_TTL_S = 300;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const iso = (value: Date | null) => (value ? value.toISOString() : null);

type Defaults = { maxDownloads: number | null; urlValidDays: number | null; automatic: boolean };

/** F05 `store_settings.catalog_settings.digital_*` (defaults 5 downloads, 30 days, automatic). */
async function storeDefaults(): Promise<Defaults> {
  const [row] = await db
    .select({ catalog: schema.storeSettings.catalog_settings })
    .from(schema.storeSettings)
    .limit(1);
  const catalog = (row?.catalog ?? {}) as Record<string, unknown>;
  const number = (key: string, fallback: number) =>
    key in catalog ? (typeof catalog[key] === 'number' ? catalog[key] : null) : fallback;
  return {
    maxDownloads: number('digital_max_downloads', 5),
    urlValidDays: number('digital_url_valid_days', 30),
    automatic: catalog['digital_automatic_fulfillment'] !== false,
  };
}

function effective(row: ContentRow, defaults: Defaults) {
  return row.use_default_settings
    ? {
        max_downloads: defaults.maxDownloads,
        url_valid_days: defaults.urlValidDays,
        automatic_fulfillment: defaults.automatic,
      }
    : {
        max_downloads: row.max_downloads,
        url_valid_days: row.url_valid_days,
        automatic_fulfillment: row.automatic_fulfillment,
      };
}

function presentContent(row: ContentRow, defaults: Defaults): DigitalContent {
  return {
    id: encodePublicId('dgc', row.id),
    variant_id: encodePublicId('var', row.variant_id),
    asset_id: row.asset_id ? encodePublicId('ast', row.asset_id) : null,
    external_url: row.external_url,
    use_default_settings: row.use_default_settings,
    max_downloads: row.max_downloads,
    url_valid_days: row.url_valid_days,
    automatic_fulfillment: row.automatic_fulfillment,
    license_text: row.license_text,
    effective: effective(row, defaults),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function presentLinks(rows: readonly LinkRow[]): Promise<DownloadLink[]> {
  if (rows.length === 0) return [];
  const facts = await db.execute<{ id: string; order_id: string; variant_id: string }>(sql`
    select l.id, ol.order_id, c.variant_id
    from digital_download_link l
    join order_line ol on ol.id = l.order_line_id
    join digital_content c on c.id = l.digital_content_id
    where l.id in (${sql.join(
      rows.map((row) => sql`${row.id}`),
      sql`, `,
    )})`);
  const byId = new Map(facts.rows.map((row) => [row.id, row]));
  return rows.map((row) => ({
    id: encodePublicId('dlk', row.id),
    digital_content_id: encodePublicId('dgc', row.digital_content_id),
    variant_id: encodePublicId('var', byId.get(row.id)?.variant_id ?? ''),
    order_id: encodePublicId('ord', byId.get(row.id)?.order_id ?? ''),
    order_line_id: encodePublicId('orl', row.order_line_id),
    customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
    token_last4: row.token_last4,
    status: row.status,
    max_downloads: row.max_downloads,
    download_count: row.download_count,
    expires_at: iso(row.expires_at),
    first_downloaded_at: iso(row.first_downloaded_at),
    last_downloaded_at: iso(row.last_downloaded_at),
    revoked_at: iso(row.revoked_at),
    revoked_reason: row.revoked_reason,
    replaced_by_link_id: row.replaced_by_link_id
      ? encodePublicId('dlk', row.replaced_by_link_id)
      : null,
    created_at: row.created_at.toISOString(),
  }));
}

/** BR-F07-54: the publish gate asks which digital variants have no content. */
export class DigitalPublishChecks implements PublishChecks {
  async digitalContentMissing(variantIds: readonly string[]): Promise<string[]> {
    if (variantIds.length === 0) return [];
    const found = await db.execute<{ id: string }>(sql`
      select v.id from product_variant v
      join product p on p.id = v.product_id
      join product_type t on t.id = p.product_type_id
      where t.kind = 'digital'
        and v.id in (${sql.join(
          variantIds.map((id) => sql`${id}`),
          sql`, `,
        )})
        and not exists (select 1 from digital_content c where c.variant_id = v.id)`);
    return found.rows.map((row) => row.id);
  }
  bundlesWithoutComponents(): Promise<string[]> {
    // F11 bundles are not built.
    return Promise.resolve([]);
  }
}

export type IssueLine = {
  orderId: string;
  orderLineId: string;
  variantId: string;
  customerId: string | null;
  channelId: string;
};
export type IssuedLink = { linkId: string; orderLineId: string; url: string };

async function revoke(context: EventContext, row: LinkRow, reason: string, replacedBy?: string) {
  const [updated] = await db
    .update(schema.digitalDownloadLink)
    .set({
      status: 'revoked',
      revoked_at: new Date(),
      revoked_reason: reason.slice(0, 500),
      replaced_by_link_id: replacedBy ?? null,
      updated_at: new Date(),
    })
    .where(sql`${schema.digitalDownloadLink.id} = ${row.id}`)
    .returning();
  await emit(context, 'digital_download.link_revoked', row.id, {
    link_id: encodePublicId('dlk', row.id),
    reason,
  });
  return updated ?? row;
}

/**
 * §8.14: one link per fulfilled digital order line (F18 BR-F18-44 calls this). Lines whose variant
 * has no content, or that already hold an active link, are skipped.
 */
export async function issueDownloadLinks(
  context: EventContext,
  lines: readonly IssueLine[],
  overrides: { maxDownloads?: number; validDays?: number } = {},
): Promise<IssuedLink[]> {
  if (lines.length === 0) return [];
  const defaults = await storeDefaults();
  const issued: IssuedLink[] = [];
  for (const line of lines) {
    const [content] = await db
      .select()
      .from(schema.digitalContent)
      .where(sql`${schema.digitalContent.variant_id} = ${line.variantId}`)
      .limit(1);
    if (!content) continue;
    const [active] = await db
      .select({ id: schema.digitalDownloadLink.id })
      .from(schema.digitalDownloadLink)
      .where(
        sql`${schema.digitalDownloadLink.order_line_id} = ${line.orderLineId} and ${schema.digitalDownloadLink.status} = 'active'`,
      )
      .limit(1);
    if (active) continue;
    const settings = effective(content, defaults);
    const maxDownloads = overrides.maxDownloads ?? settings.max_downloads;
    const validDays = overrides.validDays ?? settings.url_valid_days;
    const token = randomBytes(32).toString('base64url');
    const actor = context.principal.actor;
    const [row] = await db
      .insert(schema.digitalDownloadLink)
      .values({
        digital_content_id: content.id,
        order_line_id: line.orderLineId,
        customer_id: line.customerId,
        token_hash: sha256(token),
        token_last4: token.slice(-4),
        max_downloads: maxDownloads,
        expires_at: validDays === null ? null : new Date(Date.now() + validDays * 86_400_000),
        created_by_type: actor.type as schema.DigitalDownloadLinkRow['created_by_type'],
        created_by_id: actor.id,
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    const [channel] = await db
      .select({ base: schema.channel.storefront_base_url })
      .from(schema.channel)
      .where(sql`${schema.channel.id} = ${line.channelId}`)
      .limit(1);
    const url = `${channel?.base ?? ''}/downloads/${token}`;
    await emit(context, 'digital_download.link_created', row.id, {
      link_id: encodePublicId('dlk', row.id),
      order_id: encodePublicId('ord', line.orderId),
      order_line_id: encodePublicId('orl', line.orderLineId),
      customer_id: line.customerId ? encodePublicId('cus', line.customerId) : null,
      expires_at: iso(row.expires_at),
      max_downloads: row.max_downloads,
    });
    issued.push({ linkId: row.id, orderLineId: line.orderLineId, url });
  }
  return issued;
}

/** The F09 handler that signs a private asset URL (`asset.signed_url`). */
export type SignAsset = (
  input: { id: string; type: 'original'; ttl_s: number; download: boolean },
  context: OperationContext,
) => Promise<{ url: string; expires_at: string | null }>;

export function digitalHandlers(deps: ProductDependencies, signAsset: () => SignAsset | undefined) {
  async function contentOf(variantId: string, lock = false): Promise<ContentRow | undefined> {
    const query = db
      .select()
      .from(schema.digitalContent)
      .where(sql`${schema.digitalContent.variant_id} = ${variantId}`)
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    return row;
  }

  async function kindOf(variantId: string): Promise<string | null> {
    const found = await db.execute<{ kind: string }>(sql`
      select t.kind from product_variant v join product p on p.id = v.product_id
      join product_type t on t.id = p.product_type_id where v.id = ${variantId}`);
    return found.rows[0]?.kind ?? null;
  }

  async function variantUpdated(context: OperationContext, variantId: string) {
    await emit(context, 'variant.updated', variantId, {
      id: encodePublicId('var', variantId),
      changed_fields: ['digital_content'],
    }).catch(() => undefined);
  }

  async function loadLink(ref: string, lock = false): Promise<LinkRow> {
    const id = decodePublicId('dlk', ref);
    if (!id) throw notFound('id');
    const query = db
      .select()
      .from(schema.digitalDownloadLink)
      .where(sql`${schema.digitalDownloadLink.id} = ${id}`)
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('id');
    return row;
  }

  const get = (async (input, context) => {
    const variant = await findVariant(environmentOf(context).id, input.variant, {
      field: 'variant',
    });
    const row = await contentOf(variant.id);
    if (!row) throw notFound('variant');
    return presentContent(row, await storeDefaults());
  }) satisfies OperationHandler<typeof digitalContentGet>;

  const set = (async (input, context) => {
    const variant = await findVariant(environmentOf(context).id, input.variant, {
      field: 'variant',
    });
    if ((await kindOf(variant.id)) !== 'digital') {
      throw productError('DIGITAL_CONTENT_NOT_ALLOWED', 'variant');
    }
    const before = await contentOf(variant.id, true);
    let assetId: string | null | undefined;
    if (input.asset !== undefined) {
      const id = decodePublicId('ast', input.asset);
      const [asset] = id
        ? await db
            .select({ id: schema.asset.id, deleted_at: schema.asset.deleted_at })
            .from(schema.asset)
            .where(sql`${schema.asset.id} = ${id}`)
            .limit(1)
        : [];
      if (!asset || asset.deleted_at !== null) throw notFound('asset');
      assetId = asset.id;
    }
    const source =
      assetId !== undefined
        ? { asset_id: assetId, external_url: null }
        : input.external_url !== undefined
          ? { asset_id: null, external_url: input.external_url }
          : undefined;
    if (!before && !source) throw new ApiError({ code: 'REQUIRED', field: 'asset' });
    const actor = context.principal.actor;
    const values = {
      ...(source ?? {}),
      ...(input.use_default_settings === undefined
        ? {}
        : { use_default_settings: input.use_default_settings }),
      ...(input.max_downloads === undefined ? {} : { max_downloads: input.max_downloads }),
      ...(input.url_valid_days === undefined ? {} : { url_valid_days: input.url_valid_days }),
      ...(input.automatic_fulfillment === undefined
        ? {}
        : { automatic_fulfillment: input.automatic_fulfillment }),
      ...(input.license_text === undefined ? {} : { license_text: input.license_text }),
      updated_by_type: actor.type,
      updated_by_id: actor.id,
      updated_at: new Date(),
    };
    const [row] = before
      ? await db
          .update(schema.digitalContent)
          .set({ ...values, version: sql`${schema.digitalContent.version} + 1` })
          .where(sql`${schema.digitalContent.id} = ${before.id}`)
          .returning()
      : await db
          .insert(schema.digitalContent)
          .values({
            ...values,
            variant_id: variant.id,
            created_by_type: actor.type,
            created_by_id: actor.id,
          })
          .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await variantUpdated(context, variant.id);
    await writeAudit(deps.audit, context, {
      operation: 'digital_content.set',
      action: before ? 'update' : 'create',
      resource: { type: 'digital_content', id: row.id },
      before: before ? presentContent(before, await storeDefaults()) : null,
      after: presentContent(row, await storeDefaults()),
    });
    return presentContent(row, await storeDefaults());
  }) satisfies OperationHandler<typeof digitalContentSet>;

  const remove = (async (input, context) => {
    const variant = await findVariant(environmentOf(context).id, input.variant, {
      field: 'variant',
    });
    const row = await contentOf(variant.id, true);
    if (!row) throw notFound('variant');
    const links = await db
      .select()
      .from(schema.digitalDownloadLink)
      .where(sql`${schema.digitalDownloadLink.digital_content_id} = ${row.id}`)
      .for('update');
    if (links.length > 0 && !input.force) {
      throw new ApiError({
        code: 'DEPENDENCY',
        field: 'variant',
        details: { download_links: links.length },
      });
    }
    let revoked = 0;
    for (const link of links) {
      if (link.status === 'active') {
        await revoke(context, link, 'content_removed');
        revoked += 1;
      }
    }
    // Links point at the content (RESTRICT), so they go with it.
    await db
      .delete(schema.digitalDownloadLink)
      .where(sql`${schema.digitalDownloadLink.digital_content_id} = ${row.id}`);
    await db.delete(schema.digitalContent).where(sql`${schema.digitalContent.id} = ${row.id}`);
    await variantUpdated(context, variant.id);
    await writeAudit(deps.audit, context, {
      operation: 'digital_content.remove',
      action: 'delete',
      resource: { type: 'digital_content', id: row.id },
      before: presentContent(row, await storeDefaults()),
      after: null,
    });
    return { revoked_links: revoked };
  }) satisfies OperationHandler<typeof digitalContentRemove>;

  const list = (async (input, context) => {
    const resolved = resolveList(input, {
      sortable: ['created_at'],
      defaultSort: [{ field: 'created_at', direction: 'desc' }],
    });
    const idOf = (prefix: string, field: 'order_id' | 'order_line_id' | 'customer_id') => {
      const value = input[field];
      if (!value) return null;
      const id = decodePublicId(prefix, value);
      if (id === undefined) throw new ApiError({ code: 'INVALID_REFERENCE', field });
      return id;
    };
    const order = idOf('ord', 'order_id');
    const line = idOf('orl', 'order_line_id');
    const customer = idOf('cus', 'customer_id');
    const cursorQuery = {
      op: 'digital_download_link.list',
      filter: { order, line, customer, status: input.status ?? null },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const found = await db.execute<{ id: string; created_at: Date }>(sql`
      select l.id, l.created_at from digital_download_link l
      join order_line ol on ol.id = l.order_line_id
      where true
        ${order !== null ? sql`and ol.order_id = ${order}` : sql``}
        ${line !== null ? sql`and l.order_line_id = ${line}` : sql``}
        ${customer !== null ? sql`and l.customer_id = ${customer}` : sql``}
        ${input.status ? sql`and l.status = ${input.status}` : sql``}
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
            .from(schema.digitalDownloadLink)
            .where(
              sql`${schema.digitalDownloadLink.id} in (${sql.join(
                ids.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      items: await presentLinks(ids.flatMap((id) => byId.get(id) ?? [])),
      page_info: page.page_info,
    };
  }) satisfies OperationHandler<typeof digitalDownloadLinkList>;

  const reissue = (async (input, context) => {
    const old = await loadLink(input.id, true);
    const facts = (
      await db.execute<{
        order_id: string;
        variant_id: string;
        channel_id: string;
      }>(sql`
        select ol.order_id, c.variant_id, o.channel_id from order_line ol
        join sales_order o on o.id = ol.order_id
        join digital_content c on c.id = ${old.digital_content_id}
        where ol.id = ${old.order_line_id}`)
    ).rows[0];
    if (!facts) throw notFound('id');
    if (old.status === 'active') {
      await db
        .update(schema.digitalDownloadLink)
        .set({ status: 'revoked', revoked_at: new Date(), revoked_reason: 'reissued' })
        .where(sql`${schema.digitalDownloadLink.id} = ${old.id}`);
    }
    const [issued] = await issueDownloadLinks(
      context,
      [
        {
          orderId: facts.order_id,
          orderLineId: old.order_line_id,
          variantId: facts.variant_id,
          customerId: old.customer_id,
          channelId: facts.channel_id,
        },
      ],
      {
        ...(input.max_downloads === undefined ? {} : { maxDownloads: input.max_downloads }),
        ...(input.valid_days === undefined ? {} : { validDays: input.valid_days }),
      },
    );
    if (!issued) throw new ApiError({ code: 'STATE_TRANSITION', field: 'id' });
    await revoke(context, old, 'reissued', issued.linkId);
    const [fresh] = await db
      .select()
      .from(schema.digitalDownloadLink)
      .where(sql`${schema.digitalDownloadLink.id} = ${issued.linkId}`);
    await writeAudit(deps.audit, context, {
      operation: 'digital_download_link.reissue',
      action: 'execute',
      resource: { type: 'digital_download_link', id: old.id },
      context: { replaced_by: issued.linkId, notify_customer: input.notify_customer },
    });
    const [link] = await presentLinks(fresh ? [fresh] : []);
    if (!link) throw new ApiError({ code: 'INTERNAL' });
    return { link, url: issued.url };
  }) satisfies OperationHandler<typeof digitalDownloadLinkReissue>;

  const revokeOne = (async (input, context) => {
    const row = await loadLink(input.id, true);
    if (row.status === 'revoked') throw new ApiError({ code: 'STATE_TRANSITION', field: 'id' });
    const updated = await revoke(context, row, input.reason);
    await writeAudit(deps.audit, context, {
      operation: 'digital_download_link.revoke',
      action: 'execute',
      resource: { type: 'digital_download_link', id: row.id },
      context: { reason: input.reason },
    });
    const [link] = await presentLinks([updated]);
    if (!link) throw new ApiError({ code: 'INTERNAL' });
    return link;
  }) satisfies OperationHandler<typeof digitalDownloadLinkRevoke>;

  /** §8.14 `GET /downloads/{token}`: count the download, then hand out the file URL. */
  const resolve = (async (input, context) => {
    const [link] = await db
      .select()
      .from(schema.digitalDownloadLink)
      .where(sql`${schema.digitalDownloadLink.token_hash} = ${sha256(input.token)}`)
      .limit(1)
      .for('update');
    if (!link) throw notFound('token');
    const now = new Date();
    let status = link.status;
    if (status === 'active' && link.expires_at && now > link.expires_at) {
      status = 'expired';
      await db
        .update(schema.digitalDownloadLink)
        .set({ status, updated_at: now })
        .where(sql`${schema.digitalDownloadLink.id} = ${link.id}`);
    }
    if (status !== 'active') {
      throw new ApiError({ code: 'GONE', field: 'token', details: { status } });
    }
    const [content] = await db
      .select()
      .from(schema.digitalContent)
      .where(sql`${schema.digitalContent.id} = ${link.digital_content_id}`)
      .limit(1);
    if (!content)
      throw new ApiError({ code: 'GONE', field: 'token', details: { status: 'revoked' } });

    let url: string;
    let expiresAt: string | null = null;
    if (content.asset_id) {
      const sign = signAsset();
      if (!sign) throw new ApiError({ code: 'INTERNAL' });
      // The link token authorizes this one file: F09 signs it as for a reader of private assets.
      const signed = await sign(
        {
          id: encodePublicId('ast', content.asset_id),
          type: 'original',
          ttl_s: FILE_URL_TTL_S,
          download: true,
        },
        {
          ...context,
          principal: {
            ...context.principal,
            permissions: new Set(['assets:read', 'assets:read_private']),
          },
        },
      );
      url = signed.url;
      expiresAt = signed.expires_at;
    } else {
      url = content.external_url ?? '';
    }

    const count = link.download_count + 1;
    const exhausted = link.max_downloads !== null && count >= link.max_downloads;
    await db
      .update(schema.digitalDownloadLink)
      .set({
        download_count: count,
        first_downloaded_at: link.first_downloaded_at ?? now,
        last_downloaded_at: now,
        last_download_ip: context.request.ip,
        status: exhausted ? 'exhausted' : 'active',
        updated_at: now,
      })
      .where(sql`${schema.digitalDownloadLink.id} = ${link.id}`);
    const remaining = link.max_downloads === null ? null : Math.max(0, link.max_downloads - count);
    await emit(context, 'digital_download.downloaded', link.id, {
      link_id: encodePublicId('dlk', link.id),
      download_count: count,
      remaining,
    });
    return { url, expires_at: expiresAt, license_text: content.license_text, remaining };
  }) satisfies OperationHandler<typeof digitalDownloadResolve>;

  return { get, set, remove, list, reissue, revoke: revokeOne, resolve };
}

/** BR-F18-44: the variants among `variantIds` whose effective `automatic_fulfillment` is on. */
export async function automaticDigitalVariants(
  variantIds: readonly string[],
): Promise<Set<string>> {
  if (variantIds.length === 0) return new Set();
  const defaults = await storeDefaults();
  const rows = await db
    .select()
    .from(schema.digitalContent)
    .where(
      sql`${schema.digitalContent.variant_id} in (${sql.join(
        variantIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
  return new Set(
    rows
      .filter((row) => effective(row, defaults).automatic_fulfillment)
      .map((row) => row.variant_id),
  );
}
