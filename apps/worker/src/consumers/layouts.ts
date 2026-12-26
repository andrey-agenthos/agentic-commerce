import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F27 §10.2 (slice F27.3): deleting a target entity for good deletes its per-entity layouts
 * (BR-F27-20; a soft-deleted product keeps them until it is purged), and purging an asset puts
 * the layouts that still reference it into `needs_attention` (`ASSET_DELETED`). A deleted channel
 * takes its channel-scoped layouts by FK cascade. Removing a locale from a channel drops that
 * locale's translations of the channel's layouts (F27.5); all-channel layouts keep theirs, other
 * channels may still use the locale. Idempotent: a replay finds nothing left to do.
 */

const TARGET_OF: Record<string, { type: string; prefix: string }> = {
  'product.purged': { type: 'product', prefix: 'prd' },
  'category.deleted': { type: 'category', prefix: 'cat' },
  'collection.deleted': { type: 'collection', prefix: 'col' },
  'brand.deleted': { type: 'brand', prefix: 'brd' },
  'page.deleted': { type: 'page', prefix: 'pag' },
};

type LayoutRow = {
  id: string;
  client_key: string;
  target_type: string;
  target_id: string | null;
  target_key: string | null;
  channel_id: string | null;
  template_key: string;
  has_unpublished_changes: boolean;
  published_revision_id: string | null;
  revision_number: number | null;
  revision_published_at: Date | null;
  attention_state: 'ok' | 'needs_attention';
  attention_reasons: unknown[];
  draft_definition_version_id: string;
  version_number: number;
  version: number;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
};

const iso = (value: Date | string) => new Date(value).toISOString();

/** The `storefront_layout.deleted` payload (StorefrontLayoutSummary). */
function summary(row: LayoutRow, prefix: string) {
  return {
    id: encodePublicId('lay', row.id),
    client_key: row.client_key,
    target: {
      type: row.target_type,
      id: row.target_id === null ? null : encodePublicId(prefix, row.target_id),
      key: row.target_key,
    },
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    template_key: row.template_key,
    state:
      row.published_revision_id === null
        ? 'draft'
        : row.has_unpublished_changes
          ? 'changed'
          : 'published',
    has_unpublished_changes: row.has_unpublished_changes,
    published_revision:
      row.published_revision_id === null
        ? null
        : {
            id: encodePublicId('lrv', row.published_revision_id),
            number: row.revision_number ?? 0,
            published_at: iso(row.revision_published_at ?? row.updated_at),
          },
    attention_state: row.attention_state,
    attention_reasons: row.attention_reasons,
    draft_definition_version: {
      id: encodePublicId('ldv', row.draft_definition_version_id),
      number: row.version_number,
    },
    version: row.version,
    metadata: row.metadata,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

async function deleteEntityLayouts(envelope: EventEnvelope, type: string, prefix: string) {
  const entityId = envelope.subject.id;
  if (!entityId) return;
  const found = await db.execute<LayoutRow>(sql`
    select l.id, c.key as client_key, l.target_type, l.target_id, l.target_key, l.channel_id,
           l.template_key, l.has_unpublished_changes, l.published_revision_id, l.attention_state,
           l.attention_reasons, l.draft_definition_version_id, v.number as version_number,
           l.version, l.metadata, l.created_at, l.updated_at,
           r.number as revision_number, r.published_at as revision_published_at
      from storefront_layout l
      join storefront_client c on c.id = l.storefront_client_id
      join layout_definition_version v on v.id = l.draft_definition_version_id
      left join storefront_layout_revision r on r.id = l.published_revision_id
     where l.target_type = ${type} and l.target_id = ${entityId}::uuid
     for update of l`);
  for (const row of found.rows) {
    await db.execute(sql`delete from storefront_layout where id = ${row.id}::uuid`);
    await emitEvent({
      type: 'storefront_layout.deleted',
      subject: { id: row.id },
      data: summary(row, prefix),
      actor: { type: 'system', id: null },
      ...(envelope.correlation_id ? { correlationId: envelope.correlation_id } : {}),
      causationId: envelope.id,
    });
  }
}

async function flagAssetLayouts(envelope: EventEnvelope) {
  const data = envelope.data as { asset_id?: unknown } | null;
  const assetId = typeof data?.asset_id === 'string' ? data.asset_id : undefined;
  if (!assetId) return;
  const reason = {
    code: 'ASSET_DELETED',
    path: '',
    message_key: 'layouts.attention.ASSET_DELETED',
    params: { asset_id: assetId },
  };
  const flagged = await db.execute<{ id: string; attention_reasons: unknown[] }>(sql`
    update storefront_layout
       set attention_state = 'needs_attention',
           attention_reasons = case when jsonb_array_length(attention_reasons) < 100
             then attention_reasons || ${JSON.stringify([reason])}::jsonb
             else attention_reasons end
     where (position(${`"${assetId}"`} in draft_document::text) > 0
            or exists (select 1 from storefront_layout_revision r
                        where r.id = storefront_layout.published_revision_id
                          and position(${`"${assetId}"`} in r.document::text) > 0))
       and not attention_reasons @> ${JSON.stringify([{ code: 'ASSET_DELETED', params: { asset_id: assetId } }])}::jsonb
    returning id, attention_reasons`);
  for (const row of flagged.rows) {
    await emitEvent({
      type: 'storefront_layout.attention_changed',
      subject: { id: row.id },
      data: {
        layout_id: encodePublicId('lay', row.id),
        state: 'needs_attention',
        reasons: row.attention_reasons,
      },
      actor: { type: 'system', id: null },
      ...(envelope.correlation_id ? { correlationId: envelope.correlation_id } : {}),
      causationId: envelope.id,
    });
  }
}

async function dropChannelLocale(envelope: EventEnvelope) {
  const data = envelope.data as { locale?: unknown } | null;
  const locale = typeof data?.locale === 'string' ? data.locale : undefined;
  if (!locale || !envelope.subject.id) return;
  await db.execute(sql`
    delete from storefront_layout_translation t
     using storefront_layout l
     where l.id = t.storefront_layout_id and l.channel_id = ${envelope.subject.id}::uuid
       and t.locale = ${locale}`);
}

export const storefrontLayoutCleanupConsumer: ConsumerDefinition = {
  key: 'layout_cleanup',
  types: [...Object.keys(TARGET_OF), 'asset.purged', 'channel.locale_removed'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, async () => {
      if (envelope.type === 'asset.purged') {
        await flagAssetLayouts(envelope);
        return;
      }
      if (envelope.type === 'channel.locale_removed') {
        await dropChannelLocale(envelope);
        return;
      }
      const target = TARGET_OF[envelope.type];
      if (target) await deleteEntityLayouts(envelope, target.type, target.prefix);
    });
  },
};
