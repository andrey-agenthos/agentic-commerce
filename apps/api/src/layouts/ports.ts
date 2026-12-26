import {
  entityKey,
  type AffectedLayout,
  type AssetFacts,
  type EntityFacts,
  type LayoutUsage,
  type Reference,
  type ReferenceFacts,
} from '@commerce/layouts';
import { db, schema, sql } from '@commerce/db';
import { decodePublicId } from '@commerce/contracts';
import type { AuditWriter } from '../audit/ports.js';
import { lookupAssetFacts } from '../media/lookup.js';
import { removeEntityUsages, syncAssetUsages } from '../media/usages.js';
import type { StepUp } from '../members/ports.js';
import type { ChannelAccess } from '../products/ports.js';
import type { PreviewKeys } from './preview.js';
import type { LayoutStorefrontReads } from './storefront-reads.js';

/**
 * What the layout documents (F27.3) tell the definition push (F27.2): which layouts use a
 * client's definitions, how many there are, and the "needs attention" state a breaking push
 * leaves behind (BR-F27-05). F27.3 implements it over `storefront_layout`; until then nothing
 * exists to be affected (91 rule 3).
 */
export interface LayoutAttentionPort {
  /** Every layout of the client, with the default-locale draft and the published document. */
  usage(clientId: string): Promise<LayoutUsage[]>;
  /** Layouts of the client (shown when deleting it). */
  layoutCount(clientId: string): Promise<number>;
  /** Layouts of the client that belong to one of the channels. */
  channelLayoutCount(clientId: string, channelIds: readonly string[]): Promise<number>;
  /** Marks the affected layouts `needs_attention` and the others `ok` again (BR-F27-05). */
  markAttention(clientId: string, affected: readonly AffectedLayout[]): Promise<void>;
}

export class NoLayouts implements LayoutAttentionPort {
  usage(): Promise<LayoutUsage[]> {
    return Promise.resolve([]);
  }
  layoutCount(): Promise<number> {
    return Promise.resolve(0);
  }
  channelLayoutCount(): Promise<number> {
    return Promise.resolve(0);
  }
  markAttention(): Promise<void> {
    return Promise.resolve();
  }
}

/** The channels of the environment: `chn_…` id or slug to the raw id. */
export interface ChannelDirectory {
  /** The raw ids of the given references; a reference that matches no channel is missing from the map. */
  resolve(references: readonly string[]): Promise<Map<string, string>>;
}

export class DbChannelDirectory implements ChannelDirectory {
  async resolve(references: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const reference of references) {
      const id = decodePublicId('chn', reference);
      const rows = await db
        .select({ id: schema.channel.id })
        .from(schema.channel)
        .where(
          id === undefined
            ? sql`${schema.channel.slug} = ${reference}`
            : sql`${schema.channel.id} = ${id}`,
        )
        .limit(1);
      const row = rows[0];
      if (row) found.set(reference, row.id);
    }
    return found;
  }
}

/** Plan limit: clients per environment (F27 §5.1). */
export const MAX_STOREFRONT_CLIENTS = 10;

// ---------------------------------------------------------------------------------------------
// References (BR-F27-15)

export type EntityTargetType = 'product' | 'category' | 'collection' | 'brand' | 'page';

export const ENTITY_PREFIXES: Record<EntityTargetType | 'variant', string> = {
  product: 'prd',
  variant: 'var',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
};

/**
 * What the owners of referenced things say about them: F09 for assets, F07/F08 (and F21 for
 * pages) for entities (03 C-24 b). The default reads the owners' published state until they
 * expose the internal `is_visible` predicate.
 */
export interface LayoutReferenceDirectory {
  /** Facts about the assets and entities of a document, keyed as `checkReferences` expects. */
  facts(references: readonly Reference[]): Promise<ReferenceFacts>;
  /** Does the entity of a per-entity target exist (raw uuid)? */
  targetExists(type: EntityTargetType, id: string): Promise<boolean>;
  /** Does the group of a group default exist: product type slug, page type slug? */
  groupExists(type: 'product' | 'page', key: string): Promise<boolean>;
}

export class CatalogReferenceDirectory implements LayoutReferenceDirectory {
  async facts(references: readonly Reference[]): Promise<ReferenceFacts> {
    const assetIds = new Set<string>();
    const byType = new Map<EntityTargetType | 'variant', Set<string>>();
    for (const ref of references) {
      if (ref.kind === 'asset') assetIds.add(ref.asset_id);
      else {
        const set = byType.get(ref.entity_type) ?? new Set<string>();
        set.add(ref.id);
        byType.set(ref.entity_type, set);
      }
    }
    const assets = new Map<string, AssetFacts>();
    for (const [id, asset] of await lookupAssetFacts([...assetIds])) {
      assets.set(id, {
        kind: asset.kind,
        visibility: asset.visibility,
        trashed: asset.trashed,
        width: asset.width,
        height: asset.height,
      });
    }
    const entities = new Map<string, EntityFacts>();
    for (const [type, ids] of byType) {
      const uuids = new Map<string, string>();
      for (const id of ids) {
        const uuid = decodePublicId(ENTITY_PREFIXES[type], id);
        if (uuid !== undefined) uuids.set(uuid, id);
      }
      for (const [uuid, published] of await this.published(type, [...uuids.keys()])) {
        const id = uuids.get(uuid);
        if (id !== undefined) entities.set(entityKey(type, id), { published });
      }
    }
    return { assets, entities };
  }

  async targetExists(type: EntityTargetType, id: string): Promise<boolean> {
    return (await this.published(type, [id])).has(id);
  }

  async groupExists(type: 'product' | 'page', key: string): Promise<boolean> {
    const table = type === 'page' ? schema.pageType : schema.productType;
    const rows = await db
      .select({ id: table.id })
      .from(table)
      .where(sql`${table.slug} = ${key}`)
      .limit(1);
    return rows.length > 0;
  }

  /** Existing entities of a type (raw uuid → published). */
  private async published(
    type: EntityTargetType | 'variant',
    ids: readonly string[],
  ): Promise<Map<string, boolean>> {
    const valid = ids.filter((id) => UUID.test(id));
    if (valid.length === 0) return new Map();
    const list = sql.join(
      valid.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const query = {
      product: sql`select id, status = 'active' as published from product where id in (${list}) and deleted_at is null`,
      variant: sql`select id, true as published from product_variant where id in (${list}) and deleted_at is null`,
      category: sql`select id, is_visible as published from category where id in (${list})`,
      brand: sql`select id, is_visible as published from brand where id in (${list})`,
      collection: sql`select c.id, exists (select 1 from collection_channel_listing l
          where l.collection_id = c.id and l.is_published) as published
        from collection c where c.id in (${list})`,
      page: sql`select id, status = 'published' as published from page where id in (${list}) and deleted_at is null`,
    }[type];
    const found = await db.execute<{ id: string; published: boolean }>(query);
    return new Map(found.rows.map((row) => [row.id, row.published]));
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------------
// Asset usage (S-06, 03 C-24 c)

export type LayoutUsageField = 'layout.draft' | 'layout.revision';

/** F09 `asset_usage.sync` for layouts: the draft and the current revision, in the write's transaction. */
export interface LayoutAssetUsages {
  sync(layoutId: string, field: LayoutUsageField, assetIds: readonly string[]): Promise<void>;
  remove(layoutId: string): Promise<void>;
}

export const LAYOUT_USAGE_ENTITY = 'storefront_layout';

export class MediaLayoutUsages implements LayoutAssetUsages {
  async sync(layoutId: string, field: LayoutUsageField, assetIds: readonly string[]) {
    await syncAssetUsages({
      entityType: LAYOUT_USAGE_ENTITY,
      entityId: layoutId,
      field,
      refs: [...new Set(assetIds)].map((assetId) => ({ assetId })),
    });
  }
  async remove(layoutId: string) {
    await removeEntityUsages(LAYOUT_USAGE_ENTITY, layoutId);
  }
}

export type LayoutsDependencies = {
  audit: AuditWriter;
  stepUp: StepUp;
  layouts: LayoutAttentionPort;
  channels: ChannelDirectory;
  references: LayoutReferenceDirectory;
  assets: LayoutAssetUsages;
  /** The caller's channel restriction (BR-F27-18). */
  channelAccess: ChannelAccess;
  /** `env_preview_key` of the preview-token HMAC (F27.4, §9.1). */
  previewKeys: PreviewKeys;
  /** The environment's locales, for translations (F27.5). */
  locales: LayoutLocales;
  /**
   * What the Storefront read needs of the owners of referenced entities (F27.6, 03 C-24 b).
   * Default: their Storefront operations, bound by the module.
   */
  storefront?: LayoutStorefrontReads;
  /** The clock of preview-token expiry on the Storefront read. */
  now?: () => Date;
};

/** The environment's locales (F05 `environment_locale`): translations go to active, non-default ones. */
export interface LayoutLocales {
  enabled(): Promise<{ default: string | null; active: ReadonlySet<string> }>;
}

/** Reads F05's `environment_locale` read-only (03 C-24 d) until F05 exposes a locale read. */
export class DbLayoutLocales implements LayoutLocales {
  async enabled() {
    const rows = await db
      .select({
        locale: schema.environmentLocale.locale,
        is_default: schema.environmentLocale.is_default,
      })
      .from(schema.environmentLocale)
      .where(sql`${schema.environmentLocale.is_active}`);
    return {
      default: rows.find((row) => row.is_default)?.locale ?? null,
      active: new Set(rows.map((row) => row.locale)),
    };
  }
}
