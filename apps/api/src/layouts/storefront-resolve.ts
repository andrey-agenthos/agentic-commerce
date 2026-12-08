import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type LayoutExpansion,
  type LayoutReference,
  type PublicAsset,
  type ResolvedLayout,
  type ResolvedLayoutBlock,
  type ResolvedLayoutSection,
  type StorefrontProductSummary,
  type storefrontLayoutResolve,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import {
  layoutTargetTag,
  type BlockNode,
  type Definitions,
  type FieldSpec,
  type LayoutDocument,
  type SectionNode,
  type TargetType,
} from '@commerce/layouts';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { layoutError } from './errors.js';
import type { StoredValues, TranslationSnapshot } from './layout-translations.js';
import {
  loadClientByKey,
  loadVersionRow,
  publicTargetId,
  type ClientRow,
  type LayoutRow,
} from './layout-store.js';
import type { LayoutsDependencies } from './ports.js';
import { readPreviewToken, verifyPreviewToken } from './preview.js';
import type { LayoutStorefrontReads, StorefrontReadScope } from './storefront-reads.js';

// F27 §8.7, §9.2 (slice F27.6): `storefront_layout.resolve`, the Storefront read of a page's
// layout. Resolution order (BR-F27-30), preview drafts (BR-F27-33), translations with the default
// locale as fallback (BR-F27-17), reference filtering and `on_unavailable` (BR-F27-31),
// `product_list` evaluation, `hide_when_empty`, expansion and surrogate tags (BR-F27-34). The
// published content is never rewritten beyond those steps; node types the definitions no longer
// have are returned as stored (BR-F27-32).

/** Seconds a shared cache keeps a response; purges by tag keep it fresh before that. */
const SHARED_TTL_SECONDS = 60;
/** F04 §8.16: at most 1 000 tags per response. */
const MAX_TAGS = 1000;

type Candidate = { type: TargetType; id: string | null; key: string | null };
type Channel = { id: string; publicId: string; locale: string };
type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ENTITY_TYPES = ['product', 'category', 'collection', 'brand', 'page'] as const;
type EntityType = (typeof ENTITY_TYPES)[number];

/** Sets a translated value at a field path (`heading`, `cta.label`, `items.<item_id>.question`). */
function setPath(fields: Json, path: string, value: unknown): void {
  const parts = path.split('.');
  let current: unknown = fields;
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    if (Array.isArray(current)) {
      const item: unknown = current.find((entry) => isRecord(entry) && entry['id'] === part);
      if (!isRecord(item) || last) return;
      current = item;
      continue;
    }
    if (!isRecord(current)) return;
    if (last) {
      current[part] = value;
      return;
    }
    current = current[part];
  }
}

function applyTranslations(
  doc: LayoutDocument,
  values: Record<string, Record<string, unknown>> | undefined,
): void {
  if (!values) return;
  const apply = (node: { id: string; fields: Json }) => {
    for (const [path, value] of Object.entries(values[node.id] ?? {})) {
      setPath(node.fields, path, value);
    }
  };
  for (const sections of Object.values(doc.zones)) {
    for (const section of sections) {
      apply(section);
      for (const block of Object.values(section.slots)) apply(block);
    }
  }
}

export function storefrontLayoutResolveHandler(
  deps: LayoutsDependencies,
  reads: LayoutStorefrontReads,
  now: () => Date = () => new Date(),
): OperationHandler<typeof storefrontLayoutResolve> {
  async function channelOf(
    context: OperationContext,
    ref: string | undefined,
    askedLocale: string | undefined,
  ): Promise<Channel> {
    const allowed = await deps.channelAccess.allowed(context);
    let wanted = ref;
    if (wanted === undefined) {
      const only = allowed?.size === 1 ? [...allowed][0] : undefined;
      if (only === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
      wanted = encodePublicId('chn', only);
    }
    const id = decodePublicId('chn', wanted);
    const [row] = await db
      .select()
      .from(schema.channel)
      .where(
        id === undefined
          ? sql`${schema.channel.slug} = ${wanted}`
          : sql`${schema.channel.id} = ${id}`,
      )
      .limit(1);
    if (!row || row.status !== 'active' || (allowed && !allowed.has(row.id))) {
      throw new ApiError({ code: 'NOT_FOUND', field: 'channel' });
    }
    const locales = (
      await db
        .select({ locale: schema.channelLocale.locale })
        .from(schema.channelLocale)
        .where(sql`${schema.channelLocale.channel_id} = ${row.id}`)
    ).map((entry) => entry.locale);
    const asked = (askedLocale ?? '').toLowerCase();
    const locale =
      locales.find((candidate) => candidate.toLowerCase() === asked) ??
      locales.find(
        (candidate) =>
          asked !== '' && candidate.toLowerCase().split('-')[0] === asked.split('-')[0],
      ) ??
      row.default_locale;
    return { id: row.id, publicId: encodePublicId('chn', row.id), locale };
  }

  /** §8.7 candidates: entity first, then the group default, then the type default. */
  async function candidatesOf(
    input: Parameters<OperationHandler<typeof storefrontLayoutResolve>>[0],
    scope: StorefrontReadScope,
  ): Promise<Candidate[]> {
    const type = input.target_type;
    if (type === 'home') return [{ type, id: null, key: null }];
    if (type === 'custom') {
      if (input.target_key === undefined) {
        throw new ApiError({ code: 'REQUIRED', field: 'target_key' });
      }
      return [{ type, id: null, key: input.target_key }];
    }
    const field = input.target_id === undefined ? 'target_slug' : 'target_id';
    const ref =
      input.target_id !== undefined
        ? { id: input.target_id }
        : input.target_slug !== undefined
          ? { slug: input.target_slug }
          : undefined;
    if (ref === undefined) throw new ApiError({ code: 'REQUIRED', field: 'target_id' });
    const notFound = () => new ApiError({ code: 'NOT_FOUND', field });
    if (type === 'page') {
      // F21 pages do not exist yet (C-24 e): an id still finds a per-page layout.
      const id = 'id' in ref ? decodePublicId('pag', ref.id) : undefined;
      return [
        ...(id === undefined ? [] : [{ type, id, key: null }]),
        { type, id: null, key: null },
      ];
    }
    if (type === 'product') {
      const product = await reads.product(scope, ref);
      if (!product) throw notFound();
      return [
        { type, id: decodePublicId('prd', product.id) ?? null, key: null },
        { type, id: null, key: product.product_type.slug },
        { type, id: null, key: null },
      ];
    }
    const found =
      type === 'category'
        ? await reads.category(scope, ref)
        : type === 'collection'
          ? await reads.collection(scope, ref)
          : await reads.brand(scope, ref);
    if (!found) throw notFound();
    const prefix = { category: 'cat', collection: 'col', brand: 'brd' }[type];
    return [
      { type, id: decodePublicId(prefix, found.id) ?? null, key: null },
      { type, id: null, key: null },
    ];
  }

  const candidateTag = (client: ClientRow, candidate: Candidate, channelId: string | null) =>
    layoutTargetTag(
      client.key,
      {
        type: candidate.type,
        id: publicTargetId(candidate.type, candidate.id),
        key: candidate.key,
      },
      channelId === null ? null : encodePublicId('chn', channelId),
    );

  const matches = (row: LayoutRow, candidate: Candidate) =>
    row.target_type === candidate.type &&
    row.target_id === candidate.id &&
    row.target_key === candidate.key;

  /** The published layout of the first candidate (channel-specific before all channels). */
  async function findPublished(
    client: ClientRow,
    candidates: readonly Candidate[],
    channel: Channel,
    tags: Set<string>,
  ): Promise<LayoutRow | null> {
    const targetSql = sql.join(
      candidates.map(
        (c) =>
          sql`(${schema.storefrontLayout.target_id} is not distinct from ${c.id}::uuid and ${schema.storefrontLayout.target_key} is not distinct from ${c.key}::text)`,
      ),
      sql` or `,
    );
    const rows = await db
      .select()
      .from(schema.storefrontLayout)
      .where(
        sql`${schema.storefrontLayout.storefront_client_id} = ${client.id}
          and ${schema.storefrontLayout.target_type} = ${candidates[0]?.type ?? 'home'}
          and (${targetSql})
          and (${schema.storefrontLayout.channel_id} = ${channel.id} or ${schema.storefrontLayout.channel_id} is null)
          and ${schema.storefrontLayout.published_revision_id} is not null`,
      );
    for (const candidate of candidates) {
      for (const channelId of [channel.id, null]) {
        tags.add(candidateTag(client, candidate, channelId));
        const row = rows.find((r) => matches(r, candidate) && r.channel_id === channelId);
        if (row) return row;
      }
    }
    return null;
  }

  /** BR-F27-33: the token's layout, when it belongs to this client, target and channel. */
  async function findPreview(
    context: OperationContext,
    client: ClientRow,
    candidates: readonly Candidate[],
    channel: Channel,
    token: string,
  ): Promise<{ row: LayoutRow; locale: string | null }> {
    const invalid = (reason: string) =>
      layoutError('INVALID_PREVIEW_TOKEN', 'preview_token', { reason });
    const claims = readPreviewToken(token);
    const id = decodePublicId('lay', claims.layoutId);
    const [row] =
      id === undefined
        ? []
        : await db
            .select()
            .from(schema.storefrontLayout)
            .where(sql`${schema.storefrontLayout.id} = ${id}`)
            .limit(1);
    if (!row || row.storefront_client_id !== client.id) throw invalid('layout');
    const environment = context.environment;
    if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    const verified = verifyPreviewToken(
      token,
      deps.previewKeys.environmentKey(environment.id),
      row.preview_secret,
      now(),
    );
    if (verified.channelId !== channel.publicId) throw invalid('channel');
    if (!candidates.some((c) => matches(row, c))) throw invalid('target');
    if (row.channel_id !== null && row.channel_id !== channel.id) throw invalid('channel');
    return { row, locale: verified.locale };
  }

  async function definitionsOf(versionId: string): Promise<Definitions | null> {
    const version = await loadVersionRow(versionId);
    return (version?.definitions as unknown as Definitions | undefined) ?? null;
  }

  async function draftTranslations(
    layoutId: string,
    locale: string,
  ): Promise<Record<string, Record<string, unknown>> | undefined> {
    const [row] = await db
      .select({ values: schema.storefrontLayoutTranslation.values })
      .from(schema.storefrontLayoutTranslation)
      .where(
        sql`${schema.storefrontLayoutTranslation.storefront_layout_id} = ${layoutId} and ${schema.storefrontLayoutTranslation.locale} = ${locale}`,
      )
      .limit(1);
    if (!row) return undefined;
    const out: Record<string, Record<string, unknown>> = {};
    for (const [nodeId, paths] of Object.entries(row.values as StoredValues)) {
      out[nodeId] = Object.fromEntries(
        Object.entries(paths).map(([path, stored]) => [path, stored.value]),
      );
    }
    return out;
  }

  return async (input, context) => {
    const asked = await channelOf(context, input.channel, input.locale);
    const client = await loadClientByKey(input.client, 'client');
    if (client.channel_ids.length > 0 && !client.channel_ids.includes(asked.id)) {
      throw layoutError('CHANNEL_NOT_SERVED', 'channel');
    }
    const scope: StorefrontReadScope = { context, channel: asked.publicId, locale: asked.locale };
    const candidates = await candidatesOf(input, scope);
    const tags = new Set<string>();
    const preview = input.preview_token;

    let row: LayoutRow | null;
    let channel = asked;
    if (preview !== undefined) {
      const found = await findPreview(context, client, candidates, asked, preview);
      row = found.row;
      if (found.locale !== null) {
        channel = await channelOf(context, asked.publicId, found.locale);
      }
    } else {
      row = await findPublished(client, candidates, asked, tags);
    }
    const readScope: StorefrontReadScope = { ...scope, locale: channel.locale };

    if (!row) {
      cacheHeaders(context, tags, preview !== undefined, asked);
      return { layout: null };
    }

    let doc: LayoutDocument;
    let versionId: string;
    let translations: Record<string, Record<string, unknown>> | undefined;
    let revision: number | 'draft';
    if (preview !== undefined) {
      doc = structuredClone(row.draft_document as unknown as LayoutDocument);
      versionId = row.draft_definition_version_id;
      translations = await draftTranslations(row.id, channel.locale);
      revision = 'draft';
    } else {
      const [published] = await db
        .select()
        .from(schema.storefrontLayoutRevision)
        .where(sql`${schema.storefrontLayoutRevision.id} = ${row.published_revision_id}`)
        .limit(1);
      if (!published) {
        cacheHeaders(context, tags, false, asked);
        return { layout: null };
      }
      doc = structuredClone(published.document as unknown as LayoutDocument);
      versionId = published.definition_version_id;
      translations = (published.translations as TranslationSnapshot)[channel.locale];
      revision = published.number;
    }
    tags.add(encodePublicId('lay', row.id));

    const own = (await definitionsOf(versionId)) ?? EMPTY;
    const active =
      client.active_definition_version_id === null
        ? own
        : ((await definitionsOf(client.active_definition_version_id)) ?? own);
    applyTranslations(doc, translations);

    const presenter = new Presenter(reads, readScope, new Set(input.expand ?? []), tags);
    await presenter.prefetch(doc, own);
    const zones: ResolvedLayout['zones'] = {};
    const fixed = new Set(
      (active.templates[row.template_key]?.zones ?? [])
        .filter((zone) => zone.mode === 'fixed')
        .map((zone) => zone.key),
    );
    for (const [zoneKey, sections] of Object.entries(doc.zones)) {
      if (fixed.has(zoneKey)) continue;
      const out: ResolvedLayoutSection[] = [];
      for (const section of sections) {
        const presented = await presenter.section(section, own, active);
        if (presented) out.push(presented);
      }
      zones[zoneKey] = out;
    }

    cacheHeaders(context, tags, preview !== undefined, asked);
    return {
      layout: {
        layout_id: encodePublicId('lay', row.id),
        revision,
        resolved_from: {
          target: {
            type: row.target_type,
            id: publicTargetId(row.target_type, row.target_id),
            key: row.target_key,
          },
          channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
        },
        template: row.template_key,
        locale: channel.locale,
        zones,
      },
    };
  };
}

const EMPTY: Definitions = { format: 1, blocks: {}, sections: {}, templates: {} };

/** BR-F27-33 (preview never cached), BR-F27-34 (tags), F04 §8.16 (shared cache headers). */
function cacheHeaders(
  context: OperationContext,
  tags: ReadonlySet<string>,
  preview: boolean,
  channel: Channel,
): void {
  if (preview) {
    context.response.append('Cache-Control', 'private, no-store');
    return;
  }
  context.response.append(
    'Cache-Control',
    `public, max-age=0, s-maxage=${String(SHARED_TTL_SECONDS)}`,
  );
  context.response.append('Vary', 'Authorization, X-Publishable-Key, Accept-Language');
  const all = [`chn:${channel.publicId}`, ...tags].filter((tag) => tag.length <= 64);
  context.response.append('Surrogate-Key', all.slice(0, MAX_TAGS).join(' '));
}

/** The response form of field values, with the references looked up once per request. */
class Presenter {
  private readonly products = new Map<string, StorefrontProductSummary>();
  private readonly assets = new Map<string, PublicAsset>();
  /** Product ids already asked for, visible or not. */
  private readonly looked = new Set<string>();
  private readonly entities = new Map<string, Promise<LayoutReference>>();

  constructor(
    private readonly reads: LayoutStorefrontReads,
    private readonly scope: StorefrontReadScope,
    private readonly expand: ReadonlySet<LayoutExpansion>,
    private readonly tags: Set<string>,
  ) {}

  /** One batched read for the products and assets the document names directly. */
  async prefetch(doc: LayoutDocument, defs: Definitions): Promise<void> {
    const products = new Set<string>();
    const assets = new Set<string>();
    const visit = (specs: Record<string, FieldSpec> | undefined, values: Json) => {
      for (const [key, spec] of Object.entries(specs ?? {})) {
        const value = values[key];
        if (spec.type === 'product' && isRecord(value) && typeof value['product_id'] === 'string') {
          products.add(value['product_id']);
        } else if (
          spec.type === 'asset' &&
          isRecord(value) &&
          typeof value['asset_id'] === 'string'
        ) {
          assets.add(value['asset_id']);
        } else if (spec.type === 'product_list' && isRecord(value)) {
          if (value['source'] === 'manual' && spec['exclude_out_of_stock'] !== true) {
            for (const id of Array.isArray(value['product_ids']) ? value['product_ids'] : []) {
              if (typeof id === 'string') products.add(id);
            }
          }
        } else if (spec.type === 'link' && isRecord(value) && typeof value['href'] === 'string') {
          const match = /^entity:product\/(.+)$/.exec(value['href']);
          if (match?.[1]) products.add(match[1]);
        } else if (spec.type === 'list' && Array.isArray(value)) {
          const item = isRecord(spec['item']) ? (spec['item'] as Record<string, FieldSpec>) : {};
          for (const entry of value) if (isRecord(entry)) visit(item, entry);
        }
      }
    };
    for (const sections of Object.values(doc.zones)) {
      for (const section of sections) {
        visit(defs.sections[section.type]?.fields, section.fields);
        for (const block of Object.values(section.slots)) {
          visit(defs.blocks[block.type]?.fields, block.fields);
        }
      }
    }
    await this.knownProducts([...products]);
    if (this.expand.has('assets') && assets.size > 0) {
      for (const [id, asset] of await this.reads.assets(this.scope, [...assets])) {
        this.assets.set(id, asset);
      }
    }
  }

  async section(
    section: SectionNode,
    own: Definitions,
    active: Definitions,
  ): Promise<ResolvedLayoutSection | null> {
    const definition = own.sections[section.type] ?? active.sections[section.type];
    const slots: Record<string, ResolvedLayoutBlock> = {};
    for (const [slotKey, block] of Object.entries(section.slots)) {
      const presented = await this.block(
        block,
        own.blocks[block.type] ?? active.blocks[block.type],
      );
      if (presented) slots[slotKey] = presented;
    }
    // BR-F27-31: a section that hides when empty and lost all its blocks is not returned.
    if (definition?.hide_when_empty === true && Object.keys(slots).length === 0) return null;
    const option =
      active.sections[section.type]?.layouts[section.layout] ?? definition?.layouts[section.layout];
    const { fields } = await this.fields(definition?.fields, section.fields);
    return {
      id: section.id,
      type: section.type,
      layout: section.layout,
      areas: option ? structuredClone(option.areas) : null,
      variant: section.variant ?? null,
      fields,
      slots,
    };
  }

  private async block(
    block: BlockNode,
    definition: Definitions['blocks'][string] | undefined,
  ): Promise<ResolvedLayoutBlock | null> {
    const { fields, unavailable } = await this.fields(definition?.fields, block.fields);
    if (unavailable) {
      if ((definition?.on_unavailable ?? 'hide_block') === 'hide_block') return null;
      return { id: block.id, type: block.type, fields, available: false };
    }
    return { id: block.id, type: block.type, fields, available: true };
  }

  /** The fields of a node; `unavailable` when a direct entity reference is not visible. */
  private async fields(
    specs: Record<string, FieldSpec> | undefined,
    values: Json,
  ): Promise<{ fields: Json; unavailable: boolean }> {
    const out: Json = {};
    let unavailable = false;
    for (const [key, value] of Object.entries(values)) {
      const spec = specs?.[key];
      if (!spec || value === null || value === undefined) {
        out[key] = value;
        continue;
      }
      const presented = await this.value(spec, value);
      out[key] = presented.value;
      if (presented.unavailable) unavailable = true;
    }
    return { fields: out, unavailable };
  }

  private async value(
    spec: FieldSpec,
    value: unknown,
  ): Promise<{ value: unknown; unavailable: boolean }> {
    switch (spec.type) {
      case 'asset': {
        if (!isRecord(value) || typeof value['asset_id'] !== 'string') break;
        const id = value['asset_id'];
        this.tags.add(id);
        const asset = this.expand.has('assets') ? (this.assets.get(id) ?? null) : undefined;
        const alt = typeof value['alt_override'] === 'string' ? value['alt_override'] : null;
        return {
          value: {
            asset_id: id,
            alt: alt ?? asset?.alt ?? null,
            ...(asset === undefined ? {} : { asset }),
          },
          unavailable: false,
        };
      }
      case 'link': {
        if (!isRecord(value) || typeof value['href'] !== 'string') break;
        const href = value['href'];
        const match = /^entity:([a-z]+)\/(.+)$/.exec(href);
        const type = match?.[1] as EntityType | undefined;
        const target =
          match?.[2] && type && ENTITY_TYPES.includes(type)
            ? await this.reference(type, match[2])
            : null;
        return {
          value: {
            href: target ? target.href : href,
            label: typeof value['label'] === 'string' ? value['label'] : null,
            open_in_new_tab: value['open_in_new_tab'] === true,
            target,
          },
          unavailable: target !== null && !target.available,
        };
      }
      case 'product': {
        if (!isRecord(value) || typeof value['product_id'] !== 'string') break;
        const ref = await this.reference('product', value['product_id']);
        const variant = value['variant_id'];
        return {
          value: typeof variant === 'string' ? { ...ref, variant_id: variant } : ref,
          unavailable: !ref.available,
        };
      }
      case 'category':
      case 'collection':
      case 'brand':
      case 'page': {
        if (!isRecord(value) || typeof value['id'] !== 'string') break;
        const ref = await this.reference(spec.type, value['id']);
        return { value: ref, unavailable: !ref.available };
      }
      case 'product_list':
        if (!isRecord(value)) break;
        return { value: await this.productList(spec, value), unavailable: false };
      case 'list': {
        if (!Array.isArray(value)) break;
        const item = isRecord(spec['item']) ? (spec['item'] as Record<string, FieldSpec>) : {};
        const items: unknown[] = [];
        for (const entry of value) {
          items.push(isRecord(entry) ? (await this.fields(item, entry)).fields : entry);
        }
        return { value: items, unavailable: false };
      }
      // Plain values are returned as stored (translated above).
      case 'text':
      case 'rich_text':
      case 'number':
      case 'boolean':
      case 'select':
      case 'date_time':
        break;
    }
    return { value, unavailable: false };
  }

  private productRef(id: string, summary: StorefrontProductSummary | undefined): LayoutReference {
    this.tags.add(id);
    return {
      type: 'product',
      id,
      slug: summary?.slug ?? null,
      available: summary !== undefined,
      href: null,
      ...(summary && this.expand.has('products') ? { product: summary } : {}),
    };
  }

  /** One entity reference, looked up once per request (BR-F27-31 visibility in the channel). */
  private reference(type: EntityType, id: string): Promise<LayoutReference> {
    const key = `${type}:${id}`;
    let found = this.entities.get(key);
    if (!found) {
      found = this.lookup(type, id);
      this.entities.set(key, found);
    }
    return found;
  }

  private async lookup(type: EntityType, id: string): Promise<LayoutReference> {
    this.tags.add(id);
    const missing: LayoutReference = { type, id, slug: null, available: false, href: null };
    switch (type) {
      case 'product': {
        const known = await this.knownProducts([id]);
        return this.productRef(id, known.get(id));
      }
      case 'category': {
        const category = await this.reads.category(this.scope, { id });
        if (!category) return missing;
        return {
          type,
          id,
          slug: category.slug,
          available: true,
          href: category.url_path,
          ...(this.expand.has('categories') ? { category } : {}),
        };
      }
      case 'collection': {
        const collection = await this.reads.collection(this.scope, { id });
        if (!collection) return missing;
        return {
          type,
          id,
          slug: collection.slug,
          available: true,
          href: null,
          ...(this.expand.has('collections') ? { collection } : {}),
        };
      }
      case 'brand': {
        const brand = await this.reads.brand(this.scope, { id });
        if (!brand) return missing;
        return {
          type,
          id,
          slug: brand.slug,
          available: true,
          href: null,
          ...(this.expand.has('brands') ? { brand } : {}),
        };
      }
      case 'page':
        // F21 pages are not built: a page reference is never visible yet (C-24 b, e).
        return missing;
    }
  }

  /** §8.7: a `product_list` source evaluated for the channel, sorted, limited, visible only. */
  private async productList(spec: FieldSpec, value: Json) {
    const source = value['source'] as 'manual' | 'collection' | 'category';
    const limit = typeof value['limit'] === 'number' ? value['limit'] : 12;
    const sort = typeof value['sort'] === 'string' ? value['sort'] : undefined;
    const inStock = spec['exclude_out_of_stock'] === true;
    const fetch = inStock ? Math.min(100, limit * 3) : limit;
    let summaries: StorefrontProductSummary[];
    if (source === 'manual') {
      const ids = (Array.isArray(value['product_ids']) ? value['product_ids'] : []).filter(
        (id): id is string => typeof id === 'string',
      );
      for (const id of ids) this.tags.add(id);
      const visible = inStock
        ? await this.reads.products(this.scope, ids, { inStock: true })
        : await this.knownProducts(ids);
      summaries = ids.flatMap((id) => {
        const summary = visible.get(id);
        return summary ? [summary] : [];
      });
    } else {
      const ownerId = value[source === 'collection' ? 'collection_id' : 'category_id'];
      if (typeof ownerId !== 'string') return { source, sort: sort ?? null, products: [] };
      this.tags.add(ownerId);
      this.tags.add(`list:product:${this.scope.channel}`);
      summaries =
        source === 'collection'
          ? await this.reads.collectionProducts(this.scope, ownerId, fetch, sort)
          : await this.reads.categoryProducts(this.scope, ownerId, fetch, sort);
      if (inStock && summaries.length > 0) {
        const stocked = await this.reads.products(
          this.scope,
          summaries.map((summary) => summary.id),
          { inStock: true },
        );
        summaries = summaries.filter((summary) => stocked.has(summary.id));
      }
    }
    return {
      source,
      sort: sort ?? null,
      products: summaries.slice(0, limit).map((summary) => this.productRef(summary.id, summary)),
    };
  }

  private async knownProducts(
    ids: readonly string[],
  ): Promise<Map<string, StorefrontProductSummary>> {
    const unknown = [...new Set(ids)].filter((id) => !this.looked.has(id));
    for (const id of unknown) this.looked.add(id);
    if (unknown.length > 0) {
      for (const [id, summary] of await this.reads.products(this.scope, unknown)) {
        this.products.set(id, summary);
      }
    }
    return this.products;
  }
}
