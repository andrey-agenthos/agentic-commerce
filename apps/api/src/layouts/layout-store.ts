import { randomBytes } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type StorefrontLayout,
  type StorefrontLayoutSummary,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import {
  validateDocument,
  type AffectedLayout,
  type Definitions,
  type LayoutDocument,
  type LayoutUsage,
} from '@commerce/layouts';
import { layoutError } from './errors.js';
import { ENTITY_PREFIXES, type EntityTargetType, type LayoutAttentionPort } from './ports.js';

// F27 §5.3: reading and presenting `storefront_layout` rows, shared by the layout handlers, the
// attention port of the definition push and the environment-data provider.

export type LayoutRow = typeof schema.storefrontLayout.$inferSelect;
export type ClientRow = typeof schema.storefrontClient.$inferSelect;
export type VersionRow = typeof schema.layoutDefinitionVersion.$inferSelect;

const iso = (value: Date | string) => new Date(value).toISOString();

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** 32 random bytes as base62 (43 characters): the per-layout part of the preview HMAC (§5.3). */
export function newPreviewSecret(): string {
  let value = BigInt(`0x${randomBytes(32).toString('hex')}`);
  let out = '';
  while (out.length < 43) {
    out += BASE62.charAt(Number(value % 62n));
    value /= 62n;
  }
  return out;
}

/** The public form of a stored target id (`prd_…`, `cat_…`). */
export function publicTargetId(type: string, id: string | null): string | null {
  if (id === null) return null;
  const prefix = ENTITY_PREFIXES[type as EntityTargetType];
  return prefix ? encodePublicId(prefix, id) : id;
}

/** The raw uuid of a target id given in public form for `type`; undefined when it is not one. */
export function targetUuid(type: string, value: string): string | undefined {
  const prefix = ENTITY_PREFIXES[type as EntityTargetType];
  return prefix ? decodePublicId(prefix, value) : undefined;
}

/** A target id of unknown type (list filter): tries every entity prefix. */
export function anyTargetUuid(value: string): string | undefined {
  for (const prefix of Object.values(ENTITY_PREFIXES)) {
    const id = decodePublicId(prefix, value);
    if (id !== undefined) return id;
  }
  return undefined;
}

export async function loadLayout(
  publicId: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<LayoutRow> {
  const id = decodePublicId('lay', publicId);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND', field: options.field ?? 'id' });
  const query = db
    .select()
    .from(schema.storefrontLayout)
    .where(sql`${schema.storefrontLayout.id} = ${id}`)
    .limit(1);
  const rows = await (options.lock ? query.for('update') : query);
  const row = rows[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND', field: options.field ?? 'id' });
  return row;
}

export async function loadClientRow(id: string): Promise<ClientRow> {
  const rows = await db
    .select()
    .from(schema.storefrontClient)
    .where(sql`${schema.storefrontClient.id} = ${id}`)
    .limit(1);
  const row = rows[0];
  if (!row) throw layoutError('STOREFRONT_CLIENT_UNKNOWN', 'client_key');
  return row;
}

export async function loadClientByKey(key: string, field = 'client_key'): Promise<ClientRow> {
  const id = decodePublicId('sfc', key);
  const rows = await db
    .select()
    .from(schema.storefrontClient)
    .where(
      id === undefined
        ? sql`${schema.storefrontClient.key} = ${key}`
        : sql`${schema.storefrontClient.id} = ${id}`,
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw layoutError('STOREFRONT_CLIENT_UNKNOWN', field);
  return row;
}

export async function loadVersionRow(id: string): Promise<VersionRow | null> {
  const rows = await db
    .select()
    .from(schema.layoutDefinitionVersion)
    .where(sql`${schema.layoutDefinitionVersion.id} = ${id}`)
    .limit(1);
  return rows[0] ?? null;
}

/** The client's active definition version; a client without one has no templates yet. */
export async function activeDefinitions(
  client: ClientRow,
  field = 'template_key',
): Promise<{ version: VersionRow; definitions: Definitions }> {
  const version =
    client.active_definition_version_id === null
      ? null
      : await loadVersionRow(client.active_definition_version_id);
  if (!version) throw layoutError('TEMPLATE_UNKNOWN', field, { reason: 'no_definitions' });
  return { version, definitions: version.definitions as unknown as Definitions };
}

/** What a layout response needs besides its row: the client key, version numbers, the revision. */
export type LayoutFacts = {
  clientKey: string;
  draftVersionNumber: number;
  revision: { id: string; number: number; published_at: Date } | null;
};

export async function layoutFacts(row: LayoutRow): Promise<LayoutFacts> {
  const found = await db.execute<{ key: string; number: number }>(sql`
    select c.key, v.number
      from storefront_client c, layout_definition_version v
     where c.id = ${row.storefront_client_id} and v.id = ${row.draft_definition_version_id}`);
  const first = found.rows[0];
  return {
    clientKey: first?.key ?? '',
    draftVersionNumber: first?.number ?? 0,
    revision: await publishedRevision(row),
  };
}

/** The current revision of a layout; null = never published. */
export async function publishedRevision(
  row: LayoutRow,
): Promise<{ id: string; number: number; published_at: Date } | null> {
  if (row.published_revision_id === null) return null;
  const rows = await db
    .select({
      id: schema.storefrontLayoutRevision.id,
      number: schema.storefrontLayoutRevision.number,
      published_at: schema.storefrontLayoutRevision.published_at,
    })
    .from(schema.storefrontLayoutRevision)
    .where(sql`${schema.storefrontLayoutRevision.id} = ${row.published_revision_id}`)
    .limit(1);
  return rows[0] ?? null;
}

export function layoutState(row: LayoutRow): StorefrontLayoutSummary['state'] {
  if (row.published_revision_id === null) return 'draft';
  return row.has_unpublished_changes ? 'changed' : 'published';
}

export function presentSummary(row: LayoutRow, facts: LayoutFacts): StorefrontLayoutSummary {
  return {
    id: encodePublicId('lay', row.id),
    client_key: facts.clientKey,
    target: {
      type: row.target_type,
      id: publicTargetId(row.target_type, row.target_id),
      key: row.target_key,
    },
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    template_key: row.template_key,
    state: layoutState(row),
    has_unpublished_changes: row.has_unpublished_changes,
    published_revision: facts.revision
      ? {
          id: encodePublicId('lrv', facts.revision.id),
          number: facts.revision.number,
          published_at: iso(facts.revision.published_at),
        }
      : null,
    attention_state: row.attention_state,
    attention_reasons: row.attention_reasons,
    draft_definition_version: {
      id: encodePublicId('ldv', row.draft_definition_version_id),
      number: facts.draftVersionNumber,
    },
    version: row.version,
    metadata: row.metadata,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

export function presentLayout(row: LayoutRow, facts: LayoutFacts): StorefrontLayout {
  return { ...presentSummary(row, facts), draft_document: row.draft_document };
}

export async function viewLayout(row: LayoutRow): Promise<StorefrontLayout> {
  return presentLayout(row, await layoutFacts(row));
}

/** The event payload: the layout, without its document when that is over 256 KB (§10.1). */
export function eventSnapshot(layout: StorefrontLayout): Record<string, unknown> {
  if (Buffer.byteLength(JSON.stringify(layout.draft_document)) <= 256 * 1024) return layout;
  const copy: Record<string, unknown> = { ...layout };
  delete copy['draft_document'];
  return copy;
}

/** Audit columns: everything but the documents and the preview secret. */
export function auditColumns(row: LayoutRow): Record<string, unknown> {
  const hidden = new Set([
    'draft_document',
    'preview_secret',
    'private_metadata',
    'updated_event_at',
  ]);
  return Object.fromEntries(Object.entries(row).filter(([key]) => !hidden.has(key)));
}

/** The published document of a layout (the compatibility check of a push looks at it too). */
export async function publishedDocument(row: LayoutRow): Promise<LayoutDocument | null> {
  if (row.published_revision_id === null) return null;
  const rows = await db
    .select({ document: schema.storefrontLayoutRevision.document })
    .from(schema.storefrontLayoutRevision)
    .where(sql`${schema.storefrontLayoutRevision.id} = ${row.published_revision_id}`)
    .limit(1);
  return (rows[0]?.document as unknown as LayoutDocument | undefined) ?? null;
}

// ---------------------------------------------------------------------------------------------
// The attention port of the definition push (BR-F27-05), over `storefront_layout`.

export class DbLayoutAttention implements LayoutAttentionPort {
  async usage(clientId: string): Promise<LayoutUsage[]> {
    const rows = await db
      .select()
      .from(schema.storefrontLayout)
      .where(sql`${schema.storefrontLayout.storefront_client_id} = ${clientId}`);
    const out: LayoutUsage[] = [];
    for (const row of rows) {
      const documents: LayoutUsage['documents'] = [
        { state: 'draft', document: row.draft_document as unknown as LayoutDocument },
      ];
      const published = await publishedDocument(row);
      if (published) documents.push({ state: 'published', document: published });
      out.push({
        layout_id: encodePublicId('lay', row.id),
        target: {
          type: row.target_type,
          id: publicTargetId(row.target_type, row.target_id),
          key: row.target_key,
        },
        channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
        template_key: row.template_key,
        documents,
      });
    }
    return out;
  }

  async layoutCount(clientId: string): Promise<number> {
    const found = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from storefront_layout where storefront_client_id = ${clientId}`,
    );
    return found.rows[0]?.n ?? 0;
  }

  async channelLayoutCount(clientId: string, channelIds: readonly string[]): Promise<number> {
    if (channelIds.length === 0) return 0;
    const ids = sql.join(
      channelIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const found = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from storefront_layout
       where storefront_client_id = ${clientId} and channel_id in (${ids})`);
    return found.rows[0]?.n ?? 0;
  }

  /**
   * Affected layouts need attention, with the report's reasons. A layout that needed attention
   * and is not affected now is revalidated against the active definitions: a valid draft returns
   * to `ok` (BR-F27-05). The push emits `attention_changed` for the affected ones; this emits it
   * for the ones that recover.
   */
  async markAttention(clientId: string, affected: readonly AffectedLayout[]): Promise<void> {
    const marked = new Set<string>();
    for (const layout of affected) {
      const id = decodePublicId('lay', layout.layout_id);
      if (id === undefined) continue;
      marked.add(id);
      await db
        .update(schema.storefrontLayout)
        .set({
          attention_state: 'needs_attention',
          attention_reasons: layout.reasons.slice(0, 100),
        })
        .where(sql`${schema.storefrontLayout.id} = ${id}`);
    }
    const waiting = await db
      .select()
      .from(schema.storefrontLayout)
      .where(
        sql`${schema.storefrontLayout.storefront_client_id} = ${clientId} and ${schema.storefrontLayout.attention_state} = 'needs_attention'`,
      );
    const pending = waiting.filter((row) => !marked.has(row.id));
    if (pending.length === 0) return;
    const { definitions } = await activeDefinitions(await loadClientRow(clientId));
    for (const row of pending) {
      const draft = row.draft_document as unknown as LayoutDocument;
      const checked = validateDocument(draft, definitions, {
        templateKey: row.template_key,
        targetType: row.target_type,
        phase: 'write',
        previous: draft,
      });
      if (!checked.valid) continue;
      await clearAttention(row, { type: 'system', id: null });
    }
  }
}

/** Sets a layout back to `ok` and emits `attention_changed` (BR-F27-05). */
export async function clearAttention(
  row: LayoutRow,
  actor: { type: 'system' | 'user' | 'api_key' | 'app' | 'agent'; id: string | null },
  extra: { via?: Record<string, unknown> | undefined; correlationId?: string } = {},
): Promise<void> {
  await db
    .update(schema.storefrontLayout)
    .set({ attention_state: 'ok', attention_reasons: [] })
    .where(sql`${schema.storefrontLayout.id} = ${row.id}`);
  await emitEvent({
    type: 'storefront_layout.attention_changed',
    subject: { id: row.id },
    data: { layout_id: encodePublicId('lay', row.id), state: 'ok' as const, reasons: [] },
    actor,
    ...(extra.via ? { actorVia: extra.via } : {}),
    ...(extra.correlationId ? { correlationId: extra.correlationId } : {}),
  });
}
