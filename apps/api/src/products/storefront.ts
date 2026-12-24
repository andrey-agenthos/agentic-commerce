import { storefrontLabels } from '../collections/catalog-filter.js';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  resolveSort,
  StorefrontProductFilterSchema,
  type ListSpec,
  type StorefrontProduct,
  type StorefrontProductFilter,
  type StorefrontProductSummary,
  type StorefrontStock,
  type StorefrontVariant,
  type storefrontProductAvailability,
  type storefrontProductGet,
  type storefrontProductList,
  type storefrontVariantGet,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql, type SQL } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { likeEscape, parseCatalogFilter } from './list-sql.js';
import { money, purchasability } from './listing-present.js';
import { rankSql } from './product-list.js';
import type {
  CatalogSettings,
  DeliveredAsset,
  ProductDependencies,
  StorefrontAttribute,
} from './ports.js';
import { groupAttributes } from './ports.js';
import { unitsSoldSql } from '../analytics/sales-rank.js';
import { fromGrams } from './rules.js';
import { environmentOf } from './support.js';
import {
  channelTag,
  productListTag,
  resolveStorefrontChannel,
  type StorefrontChannel,
} from '../storefront/channel.js';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type TypeRow = schema.ProductTypeRow;
type PcListing = schema.ProductChannelListingRow;
type VcListing = schema.VariantChannelListingRow;
type Translation = typeof schema.productTranslation.$inferSelect;

const iso = (value: Date | string) => new Date(value).toISOString();
const decimal = (value: string | null): string | null =>
  value === null ? null : Number(value).toString();

/** Seconds a shared cache may keep a response; it never outlives the next scheduled change. */
const MAX_TTL_SECONDS = 60;

export function storefrontHandlers(deps: ProductDependencies) {
  // -------------------------------------------------------------------------------------------
  // Channel and locale

  /** BR-F04-46 and BR-F04-47 through the shared Storefront resolver (F04.15). */
  async function channelOf(
    context: OperationContext,
    ref: string | undefined,
    askedLocale: string | undefined,
  ): Promise<StorefrontChannel> {
    return resolveStorefrontChannel(context, {
      channel: ref,
      locale: askedLocale,
      restriction: await deps.channels.allowed(context),
    });
  }

  /** A product that shows in the channel: active, not deleted, published and not expired. */
  const visibleWhere = (now: Date): SQL =>
    sql`p.deleted_at is null and p.status = 'active' and c.is_visible_cached
      and (c.unpublish_at is null or c.unpublish_at > ${now})`;

  /** `prd_…`, or a slug (a localized one with the locale). `ext:` references are never accepted. */
  async function findVisible(
    context: OperationContext,
    channel: StorefrontChannel,
    ref: string,
    now: Date,
  ): Promise<{ product: ProductRow; type: TypeRow; listing: PcListing }> {
    const environment = environmentOf(context);
    if (ref.startsWith('ext:')) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    const id = decodePublicId('prd', ref);
    const slug = ref.startsWith('slug:') ? ref.slice(5) : ref;
    const match =
      id === undefined
        ? sql`(${schema.product.slug} = ${slug} or exists (select 1 from product_translation t
            where t.product_id = ${schema.product.id} and lower(t.locale) = ${channel.locale.toLowerCase()}
              and t.slug = ${slug} and t.status = 'published'))`
        : sql`${schema.product.id} = ${id}`;
    const [row] = await db
      .select({
        product: schema.product,
        type: schema.productType,
        listing: schema.productChannelListing,
      })
      .from(schema.product)
      .innerJoin(
        schema.productChannelListing,
        and(
          eq(schema.productChannelListing.product_id, schema.product.id),
          eq(schema.productChannelListing.channel_id, channel.id),
        ),
      )
      .innerJoin(schema.productType, eq(schema.productType.id, schema.product.product_type_id))
      .where(
        and(
          eq(schema.product.environment_id, environment.id),
          match,
          sql`${schema.product.deleted_at} is null and ${schema.product.status} = 'active'
            and ${schema.productChannelListing.is_visible_cached}
            and (${schema.productChannelListing.unpublish_at} is null or ${schema.productChannelListing.unpublish_at} > ${now})`,
        ),
      )
      .limit(1);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    return row;
  }

  // -------------------------------------------------------------------------------------------
  // Projections

  async function translations(
    productIds: readonly string[],
    locale: string,
  ): Promise<Map<string, Translation>> {
    if (productIds.length === 0) return new Map();
    const rows = await db
      .select()
      .from(schema.productTranslation)
      .where(
        and(
          inArray(schema.productTranslation.product_id, [...productIds]),
          sql`lower(${schema.productTranslation.locale}) = ${locale.toLowerCase()}`,
          eq(schema.productTranslation.status, 'published'),
        ),
      );
    return new Map(rows.map((row) => [row.product_id, row]));
  }

  /** The thumbnail asset uuid of each product (BR-F07-43) and the media rows behind it. */
  async function mediaOf(productIds: readonly string[]) {
    if (productIds.length === 0) return [];
    return db
      .select()
      .from(schema.productMedia)
      .where(inArray(schema.productMedia.product_id, [...productIds]))
      .orderBy(schema.productMedia.sort_order, schema.productMedia.id);
  }

  function thumbnailOf(
    media: readonly schema.ProductMediaRow[],
    assets: ReadonlyMap<string, DeliveredAsset>,
  ): { url: string; alt: string | null } | null {
    const usable = (row: schema.ProductMediaRow) => assets.get(row.asset_id)?.kind === 'image';
    const chosen =
      media.find((row) => row.role === 'thumbnail' && usable(row)) ??
      media.find((row) => row.role === 'gallery' && usable(row));
    if (!chosen) return null;
    const asset = assets.get(chosen.asset_id) as DeliveredAsset;
    return { url: asset.url, alt: chosen.alt ?? asset.alt };
  }

  /**
   * B1A.20: per product channel listing, the compare-at price of its cheapest buyable variant
   * (by effective price) when higher than that price.
   */
  async function compareAtOf(listingIds: readonly string[]): Promise<Map<string, string>> {
    if (listingIds.length === 0) return new Map();
    const rows = await db.execute<{
      listing: string;
      compare_at: string | null;
      price: string;
    }>(sql`
      select distinct on (l.product_channel_listing_id)
        l.product_channel_listing_id::text as listing, l.compare_at_amount::text as compare_at,
        coalesce(l.discounted_price_amount, l.price_amount)::text as price
      from variant_channel_listing l join product_variant v on v.id = l.variant_id
      where l.product_channel_listing_id in (${sql.join(
        listingIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        and v.deleted_at is null and l.price_amount is not null and l.is_available_for_purchase
      order by l.product_channel_listing_id, coalesce(l.discounted_price_amount, l.price_amount), v.id`);
    const out = new Map<string, string>();
    for (const row of rows.rows) {
      if (row.compare_at !== null && Number(row.compare_at) > Number(row.price)) {
        out.set(row.listing, row.compare_at);
      }
    }
    return out;
  }

  function rangeOf(listing: PcListing, decimals: number, compareAt?: string) {
    const amount = (value: string | null) =>
      value === null
        ? null
        : { amount: money(value, decimals) as string, currency: listing.currency };
    return {
      min: amount(listing.price_min_amount),
      max: amount(listing.price_max_amount),
      discounted_min: amount(listing.discounted_price_min_amount),
      discounted_max: amount(listing.discounted_price_max_amount),
      compare_at_min: amount(compareAt ?? null),
      is_on_sale: listing.is_on_sale_cached,
    };
  }

  const availabilityOf = (listing: PcListing, now: Date): 'available' | 'coming_soon' =>
    listing.available_for_purchase_at !== null && listing.available_for_purchase_at <= now
      ? 'available'
      : 'coming_soon';

  /** Summaries of visible products, in the order of `ids`. */
  async function summaries(
    ids: readonly string[],
    channel: StorefrontChannel,
    now: Date,
  ): Promise<StorefrontProductSummary[]> {
    if (ids.length === 0) return [];
    const list = [...ids];
    const found = await db
      .select({
        product: schema.product,
        type: schema.productType,
        listing: schema.productChannelListing,
      })
      .from(schema.product)
      .innerJoin(
        schema.productChannelListing,
        and(
          eq(schema.productChannelListing.product_id, schema.product.id),
          eq(schema.productChannelListing.channel_id, channel.id),
        ),
      )
      .innerJoin(schema.productType, eq(schema.productType.id, schema.product.product_type_id))
      .where(inArray(schema.product.id, list));
    const byId = new Map(found.map((row) => [row.product.id, row]));
    const refs = await catalogRefs(
      found.map((row) => row.product),
      channel,
    );
    const texts = await translations(list, channel.locale);
    const media = await mediaOf(list);
    const assets = await deps.delivery.deliver([...new Set(media.map((row) => row.asset_id))]);
    const compareAt = await compareAtOf(found.map((row) => row.listing.id));
    const out: StorefrontProductSummary[] = [];
    for (const id of list) {
      const entry = byId.get(id);
      if (!entry) continue;
      const text = texts.get(id);
      out.push(
        summaryOf(
          entry.product,
          entry.type,
          entry.listing,
          text,
          thumbnailOf(
            media.filter((row) => row.product_id === id),
            assets,
          ),
          refs(entry.product),
          channel,
          now,
          compareAt.get(entry.listing.id),
        ),
      );
    }
    return out;
  }

  /**
   * The primary category and brand of each product through the F08 port: one lookup of each per
   * page. Hidden categories and brands are absent from the maps, so they show as null.
   */
  async function catalogRefs(
    products: readonly ProductRow[],
    channel: StorefrontChannel,
  ): Promise<(product: ProductRow) => Pick<StorefrontProductSummary, 'category' | 'brand'>> {
    const environmentId = products[0]?.environment_id;
    if (environmentId === undefined) return () => ({ category: null, brand: null });
    const present = (values: (string | null)[]) => [
      ...new Set(values.filter((value): value is string => value !== null)),
    ];
    // One after the other: both run on the request's transaction client.
    const categories = await deps.catalogRefs.categories(
      environmentId,
      present(products.map((product) => product.primary_category_id)),
      channel.locale,
    );
    const brands = await deps.catalogRefs.brands(
      environmentId,
      present(products.map((product) => product.brand_id)),
      channel.locale,
    );
    return (product) => ({
      category: product.primary_category_id
        ? (categories.get(product.primary_category_id) ?? null)
        : null,
      brand: product.brand_id ? (brands.get(product.brand_id) ?? null) : null,
    });
  }

  function summaryOf(
    product: ProductRow,
    type: TypeRow,
    listing: PcListing,
    text: Translation | undefined,
    thumbnail: { url: string; alt: string | null } | null,
    refs: Pick<StorefrontProductSummary, 'category' | 'brand'>,
    channel: StorefrontChannel,
    now: Date,
    compareAt?: string,
  ): StorefrontProductSummary {
    return {
      id: encodePublicId('prd', product.id),
      slug: text?.slug ?? product.slug,
      name: text?.name ?? product.name,
      short_description: text?.short_description ?? product.short_description,
      product_type: { slug: type.slug, kind: type.kind, has_variants: type.has_variants },
      category: refs.category,
      brand: refs.brand,
      thumbnail,
      pricing_range: rangeOf(listing, channel.decimals, compareAt),
      availability: availabilityOf(listing, now),
      available_for_purchase_at: listing.available_for_purchase_at
        ? iso(listing.available_for_purchase_at)
        : null,
      rating: { average: decimal(product.rating_average), count: product.rating_count },
      metadata: product.metadata,
      updated_at: iso(product.updated_at),
    };
  }

  /** §8.8: the price block of a variant listing. */
  function pricingOf(
    listing: VcListing | undefined,
    type: TypeRow,
    channel: StorefrontChannel,
    settings: CatalogSettings,
  ): StorefrontVariant['pricing'] {
    const places = channel.decimals;
    const amount = (value: string | null) =>
      value === null
        ? null
        : { amount: money(value, places) as string, currency: channel.currency };
    const price = listing?.price_amount ?? null;
    const discounted =
      listing?.discounted_price_amount !== null &&
      listing?.discounted_price_amount !== undefined &&
      price !== null &&
      Number(listing.discounted_price_amount) < Number(price)
        ? listing.discounted_price_amount
        : null;
    // A compare-at price at or under the price is not shown (BR-F07-36, AC-F07-45).
    const compareAt =
      listing?.compare_at_amount !== null &&
      listing?.compare_at_amount !== undefined &&
      price !== null &&
      Number(listing.compare_at_amount) > Number(price)
        ? listing.compare_at_amount
        : null;
    const reduced = listing?.reduction_started_at !== undefined;
    const prior =
      settings.omnibusMode === 'eu' && type.kind !== 'gift_card' && reduced
        ? (listing.prior_price_override_amount ?? listing.prior_price_amount ?? null)
        : null;
    return {
      channel: channel.slug,
      price: amount(price),
      discounted_price: amount(discounted),
      compare_at: amount(compareAt),
      prior_price: amount(prior),
      is_on_sale: discounted !== null || compareAt !== null,
      discount:
        discounted !== null && price !== null
          ? {
              amount: (Number(price) - Number(discounted)).toFixed(places),
              percent: (((Number(price) - Number(discounted)) / Number(price)) * 100).toFixed(2),
              promotion_name: null,
            }
          : null,
      reduction_started_at: listing?.reduction_started_at
        ? iso(listing.reduction_started_at)
        : null,
      price_includes_tax: null,
    };
  }

  type Loaded = {
    product: ProductRow;
    type: TypeRow;
    listing: PcListing;
    variants: { row: VariantRow; listing: VcListing }[];
    text: Translation | undefined;
    media: schema.ProductMediaRow[];
    mediaTexts: schema.ProductMediaTranslationRow[];
    variantMedia: schema.VariantMediaRow[];
    assets: Map<string, DeliveredAsset>;
    variantTexts: Map<string, string | null>;
    settings: CatalogSettings;
    quantities: Map<string, number | null>;
    stock: Map<string, StorefrontStock>;
  };

  /** Everything a product page needs, loaded for one visible product. */
  async function load(
    context: OperationContext,
    channel: StorefrontChannel,
    found: { product: ProductRow; type: TypeRow; listing: PcListing },
    country?: string,
  ): Promise<Loaded> {
    const environment = environmentOf(context);
    const { product } = found;
    const variantRows = await db
      .select({ row: schema.productVariant, listing: schema.variantChannelListing })
      .from(schema.productVariant)
      .innerJoin(
        schema.variantChannelListing,
        and(
          eq(schema.variantChannelListing.variant_id, schema.productVariant.id),
          eq(schema.variantChannelListing.channel_id, channel.id),
        ),
      )
      .where(
        and(
          eq(schema.productVariant.product_id, product.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      )
      .orderBy(schema.productVariant.sort_order, schema.productVariant.id);
    const variantIds = variantRows.map((entry) => entry.row.id);
    // F13 §8.12.3: past a promotion boundary the price is computed live until the cache catches up.
    const live = deps.promotionPrices
      ? await deps.promotionPrices.live(environment.id, variantIds, channel.id)
      : undefined;
    if (live && live.size > 0) {
      for (const entry of variantRows) {
        const price = live.get(entry.row.id);
        if (!price) continue;
        entry.listing = {
          ...entry.listing,
          discounted_price_amount: price.discounted_price,
          discount_promotion_id: price.promotion_id,
        };
      }
    }
    const media = await mediaOf([product.id]);
    const mediaIds = media.map((row) => row.id);
    const mediaTexts =
      mediaIds.length === 0
        ? []
        : await db
            .select()
            .from(schema.productMediaTranslation)
            .where(
              and(
                inArray(schema.productMediaTranslation.product_media_id, mediaIds),
                sql`lower(${schema.productMediaTranslation.locale}) = ${channel.locale.toLowerCase()}`,
                eq(schema.productMediaTranslation.status, 'published'),
              ),
            );
    const variantMedia =
      variantIds.length === 0 || mediaIds.length === 0
        ? []
        : await db
            .select()
            .from(schema.variantMedia)
            .where(inArray(schema.variantMedia.variant_id, variantIds))
            .orderBy(schema.variantMedia.sort_order);
    const wanted = new Set(media.map((row) => row.asset_id));
    if (product.og_image_asset_id) wanted.add(product.og_image_asset_id);
    const variantTexts = new Map<string, string | null>();
    if (variantIds.length > 0) {
      const rows = await db
        .select()
        .from(schema.productVariantTranslation)
        .where(
          and(
            inArray(schema.productVariantTranslation.variant_id, variantIds),
            sql`lower(${schema.productVariantTranslation.locale}) = ${channel.locale.toLowerCase()}`,
            eq(schema.productVariantTranslation.status, 'published'),
          ),
        );
      for (const row of rows) variantTexts.set(row.variant_id, row.name);
    }
    const stock = deps.availability.describe
      ? await deps.availability.describe(variantIds, channel.id, country)
      : undefined;
    return {
      ...found,
      variants: variantRows,
      text: (await translations([product.id], channel.locale)).get(product.id),
      media,
      mediaTexts,
      variantMedia,
      assets: await deps.delivery.deliver([...wanted]),
      variantTexts,
      settings: await deps.settings.read(environment.id),
      quantities: stock
        ? new Map([...stock].map(([id, entry]) => [id, entry.quantity_available]))
        : await deps.availability.quantities(variantIds, channel.id, country),
      stock: stock ?? new Map<string, StorefrontStock>(),
    };
  }

  function mediaView(loaded: Loaded) {
    const out: StorefrontProduct['media'] = [];
    for (const row of loaded.media) {
      const asset = loaded.assets.get(row.asset_id);
      if (!asset) continue;
      const text = loaded.mediaTexts.find((entry) => entry.product_media_id === row.id);
      out.push({
        id: encodePublicId('pmd', row.id),
        role: row.role,
        type: asset.kind,
        url: asset.url,
        alt: text?.alt ?? row.alt ?? asset.alt,
        caption: text?.caption ?? row.caption,
        width: asset.width,
        height: asset.height,
        renditions: asset.renditions,
      });
    }
    return out;
  }

  function variantView(
    loaded: Loaded,
    entry: { row: VariantRow; listing: VcListing },
    channel: StorefrontChannel,
    now: Date,
    selection: Record<string, string>,
    attributes: StorefrontVariant['attributes'],
  ): StorefrontVariant {
    const { row, listing } = entry;
    const { product, type } = loaded;
    const state = purchasability(row, loaded.listing, listing, now);
    const mediaIds = loaded.variantMedia
      .filter((link) => link.variant_id === row.id)
      .map((link) => link.product_media_id)
      .filter((id) => {
        const media = loaded.media.find((candidate) => candidate.id === id);
        return media !== undefined && loaded.assets.has(media.asset_id);
      })
      .map((id) => encodePublicId('pmd', id));
    const grams = row.weight_grams ?? product.weight_grams ?? type.default_weight_grams;
    const quantity = row.track_inventory ? (loaded.quantities.get(row.id) ?? null) : null;
    return {
      id: encodePublicId('var', row.id),
      sku: row.sku,
      name: loaded.variantTexts.get(row.id) ?? row.name ?? loaded.text?.name ?? product.name,
      is_default: product.default_variant_id === row.id,
      selection,
      attributes,
      media_ids: mediaIds,
      pricing: pricingOf(listing, type, channel, loaded.settings),
      purchasable: state.purchasable,
      unpurchasable_reason: state.reason,
      quantity_available: quantity,
      availability: loaded.stock.get(row.id) ?? null,
      is_preorder: row.is_preorder,
      quantity_limits: {
        min: row.min_quantity_per_order,
        max: row.max_quantity_per_order,
        increment: row.quantity_increment,
      },
      gtin: row.gtin,
      weight:
        grams === null
          ? null
          : {
              value: fromGrams(grams, loaded.settings.weightUnit),
              unit: loaded.settings.weightUnit,
            },
      open_amount:
        row.is_open_amount && listing.open_amount_min !== null && listing.open_amount_max !== null
          ? {
              min: money(listing.open_amount_min, channel.decimals) as string,
              max: money(listing.open_amount_max, channel.decimals) as string,
              currency: listing.currency,
            }
          : null,
    };
  }

  /** The cache headers of a response: surrogate keys, and a lifetime that ends at the next change. */
  function cacheHeaders(
    context: OperationContext,
    keys: readonly string[],
    listings: readonly PcListing[],
    now: Date,
    maxTtl = MAX_TTL_SECONDS,
  ): void {
    let ttl = maxTtl;
    for (const listing of listings) {
      for (const at of [
        listing.published_at,
        listing.unpublish_at,
        listing.available_for_purchase_at,
      ]) {
        if (at !== null && at > now)
          ttl = Math.min(ttl, Math.ceil((at.getTime() - now.getTime()) / 1000));
      }
    }
    context.cache?.tag(...keys).maxAge(ttl);
  }

  async function fullProduct(
    context: OperationContext,
    channel: StorefrontChannel,
    loaded: Loaded,
    now: Date,
    show: {
      groupBy?: 'attribute_group' | undefined;
      unitSystem?: 'metric' | 'imperial' | undefined;
    } = {},
  ): Promise<StorefrontProduct> {
    const { product, type, listing, text } = loaded;
    const variantIds = loaded.variants.map((entry) => entry.row.id);
    const selection = (await deps.assignments.storefrontSelection?.(
      type.id,
      variantIds,
      options(channel),
    )) ?? {
      axes: [],
      byVariant: new Map<string, Record<string, string>>(),
    };
    const variants: StorefrontVariant[] = [];
    for (const entry of loaded.variants) {
      const own = await deps.assignments.storefrontAttributes?.(
        { kind: 'variant', id: entry.row.id },
        options(channel),
      );
      variants.push(
        variantView(
          loaded,
          entry,
          channel,
          now,
          selection.byVariant.get(entry.row.id) ?? {},
          (own ?? []).map(attributeView),
        ),
      );
    }
    const purchasable = new Set(
      variants.filter((variant) => variant.purchasable).map((variant) => variant.id),
    );
    const media = mediaView(loaded);
    const assets = loaded.assets;
    const og = product.og_image_asset_id ? assets.get(product.og_image_asset_id) : undefined;
    const productAttributes = await deps.assignments.storefrontAttributes?.(
      { kind: 'product', id: product.id },
      { ...options(channel), unitSystem: show.unitSystem },
    );
    const summary = summaryOf(
      product,
      type,
      listing,
      text,
      thumbnailOf(loaded.media, assets),
      (await catalogRefs([product], channel))(product),
      channel,
      now,
      (await compareAtOf([listing.id])).get(listing.id),
    );
    return {
      ...summary,
      description: text?.description ?? product.description,
      ...(await storefrontLabels(environmentOf(context).id, product.id, channel.id)),
      attributes: (productAttributes ?? []).map(attributeView),
      ...(show.groupBy === 'attribute_group'
        ? { attribute_groups: groupAttributes(productAttributes ?? []).map(groupView) }
        : {}),
      media,
      selection_attributes: selection.axes.map((axis) => ({
        slug: axis.slug,
        name: axis.name,
        input_type: axis.inputType,
        display: axis.display,
        values: axis.values.map((value) => ({
          slug: value.slug,
          name: value.name,
          swatch_hex: value.swatchHex,
          available: loaded.variants.some(
            (entry) =>
              purchasable.has(encodePublicId('var', entry.row.id)) &&
              selection.byVariant.get(entry.row.id)?.[axis.slug] === value.slug,
          ),
        })),
      })),
      variants,
      seo: {
        title: text?.seo_title ?? product.seo_title ?? text?.name ?? product.name,
        description:
          text?.seo_description ??
          product.seo_description ??
          text?.short_description ??
          product.short_description,
        canonical_url: product.canonical_url,
        noindex: product.noindex,
        og_image: og?.url ?? null,
        alternates: await alternatesOf(context, channel, product),
      },
      locale: channel.locale,
    };
  }

  /**
   * B1A.15: the product's URL in every locale of the channel, with that locale's published slug
   * (else the base slug), so a storefront writes hreflang without more calls. Empty when the
   * channel has no storefront base URL.
   */
  async function alternatesOf(
    context: OperationContext,
    channel: StorefrontChannel,
    product: ProductRow,
  ): Promise<{ locale: string; url: string }[]> {
    if (!deps.storefrontUrls) return [];
    const urls = await deps.storefrontUrls.forChannel(context, channel.id);
    const rows = await db
      .select({
        locale: schema.productTranslation.locale,
        slug: schema.productTranslation.slug,
      })
      .from(schema.productTranslation)
      .where(
        and(
          eq(schema.productTranslation.product_id, product.id),
          eq(schema.productTranslation.status, 'published'),
        ),
      );
    const slugs = new Map(
      rows.flatMap((row) => (row.slug ? [[row.locale.toLowerCase(), row.slug] as const] : [])),
    );
    const id = encodePublicId('prd', product.id);
    return urls.locales.flatMap((locale) => {
      const slug = slugs.get(locale.toLowerCase()) ?? product.slug;
      const url = urls.url(locale, { slug, id });
      return url === null ? [] : [{ locale, url }];
    });
  }

  /** What the attribute projections of F06 need to know of the request. */
  const options = (channel: StorefrontChannel) => ({
    locale: channel.locale,
    channelId: channel.id,
  });

  const attributeView = (value: StorefrontAttribute): StorefrontVariant['attributes'][number] => ({
    attribute: {
      slug: value.attribute.slug,
      name: value.attribute.name,
      input_type: value.attribute.inputType,
      group: value.attribute.group,
      ...(value.attribute.unit !== undefined ? { unit: value.attribute.unit } : {}),
      ...(value.attribute.helpText !== undefined ? { help_text: value.attribute.helpText } : {}),
      ...(value.attribute.isVariantSelection !== undefined
        ? {
            is_variant_selection: value.attribute.isVariantSelection,
            selection_display: value.attribute.selectionDisplay ?? null,
          }
        : {}),
      ...(value.attribute.required !== undefined ? { required: value.attribute.required } : {}),
      ...(value.attribute.keySpec !== undefined ? { key_spec: value.attribute.keySpec } : {}),
      ...(value.attribute.badge !== undefined ? { badge: value.attribute.badge } : {}),
    },
    values: value.values,
    ...(value.displayValue !== undefined ? { display_value: value.displayValue } : {}),
  });

  const groupView = (entry: ReturnType<typeof groupAttributes>[number]) => ({
    group: entry.group,
    attributes: entry.attributes.map(attributeView),
  });

  function surrogateKeys(loaded: Loaded, channel: StorefrontChannel): string[] {
    return [
      encodePublicId('prd', loaded.product.id),
      // B1A.11: the product type decides which attributes render, so its changes purge the product.
      encodePublicId('pty', loaded.product.product_type_id),
      channelTag(channel.id),
      ...loaded.variants.map((entry) => encodePublicId('var', entry.row.id)),
      ...loaded.media.map((row) => encodePublicId('ast', row.asset_id)),
    ];
  }

  // -------------------------------------------------------------------------------------------
  // Operations

  const get: OperationHandler<typeof storefrontProductGet> = async (input, context) => {
    const now = deps.now();
    const channel = await channelOf(context, input.channel, input.locale);
    const found = await findVisible(context, channel, input.id, now);
    const loaded = await load(context, channel, found);
    cacheHeaders(context, surrogateKeys(loaded, channel), [loaded.listing], now);
    return fullProduct(context, channel, loaded, now, {
      groupBy: input.group_by,
      unitSystem: input.unit_system,
    });
  };

  const variantGet: OperationHandler<typeof storefrontVariantGet> = async (input, context) => {
    const environment = environmentOf(context);
    const now = deps.now();
    const channel = await channelOf(context, input.channel, input.locale);
    if (input.id.startsWith('ext:')) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    const id = decodePublicId('var', input.id);
    const sku = input.id.startsWith('sku:') ? input.id.slice(4) : input.id;
    const [variant] = await db
      .select()
      .from(schema.productVariant)
      .where(
        and(
          eq(schema.productVariant.environment_id, environment.id),
          id === undefined
            ? sql`${schema.productVariant.sku} = ${sku}`
            : eq(schema.productVariant.id, id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      )
      .limit(1);
    if (!variant) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    const found = await findVisible(
      context,
      channel,
      encodePublicId('prd', variant.product_id),
      now,
    );
    const loaded = await load(context, channel, found);
    const entry = loaded.variants.find((candidate) => candidate.row.id === variant.id);
    if (!entry) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    const selection = await deps.assignments.storefrontSelection?.(
      found.type.id,
      [variant.id],
      options(channel),
    );
    const own = await deps.assignments.storefrontAttributes?.(
      { kind: 'variant', id: variant.id },
      options(channel),
    );
    const view = variantView(
      loaded,
      entry,
      channel,
      now,
      selection?.byVariant.get(variant.id) ?? {},
      (own ?? []).map(attributeView),
    );
    // BR-F07-44: the variant's own media, else the product gallery.
    const all = mediaView(loaded);
    const own_ = new Set(view.media_ids);
    const media = own_.size > 0 ? all.filter((item) => own_.has(item.id)) : all;
    const [summary] = await summaries([found.product.id], channel, now);
    cacheHeaders(
      context,
      [...surrogateKeys(loaded, channel)].filter(
        (key) => !key.startsWith('var_') || key === view.id,
      ),
      [loaded.listing],
      now,
    );
    return { ...view, product: summary as StorefrontProductSummary, media };
  };

  const availability: OperationHandler<typeof storefrontProductAvailability> = async (
    input,
    context,
  ) => {
    const now = deps.now();
    const channel = await channelOf(context, input.channel, undefined);
    const found = await findVisible(context, channel, input.id, now);
    const loaded = await load(context, channel, found, input.country);
    cacheHeaders(context, surrogateKeys(loaded, channel), [loaded.listing], now, 15);
    return {
      product: encodePublicId('prd', found.product.id),
      channel: channel.slug,
      availability: availabilityOf(found.listing, now),
      variants: loaded.variants.map((entry) => {
        const state = purchasability(entry.row, loaded.listing, entry.listing, now);
        return {
          id: encodePublicId('var', entry.row.id),
          sku: entry.row.sku,
          purchasable: state.purchasable,
          reason: state.reason,
          quantity_available: entry.row.track_inventory
            ? (loaded.quantities.get(entry.row.id) ?? null)
            : null,
          availability: loaded.stock.get(entry.row.id) ?? null,
          is_preorder: entry.row.is_preorder,
          ships_on: entry.row.is_preorder ? entry.row.preorder_ships_on : null,
        };
      }),
    };
  };

  // -------------------------------------------------------------------------------------------
  // List

  const SORTABLE = [
    'name',
    'price',
    'newest',
    'rating',
    'rank',
    'best_selling',
    'discount',
  ] as const;
  const DEFAULT_DIRECTION = {
    name: 'asc',
    price: 'asc',
    newest: 'desc',
    rating: 'desc',
    rank: 'desc',
    best_selling: 'desc',
    discount: 'desc',
  } as const;
  /** Sorts whose ties go to the newest product (F08 §8.11). */
  const NEWEST_TIES: ReadonlySet<string> = new Set(['best_selling', 'discount']);

  const refusal = (field: string, reason: string) =>
    new ApiError({ code: 'INVALID', field, details: { reason } });

  async function filterConditions(
    filter: StorefrontProductFilter,
    channel: StorefrontChannel,
    now: Date,
  ): Promise<{ conditions: SQL[]; listed: boolean }> {
    const conditions: SQL[] = [];
    let listed = true;
    const reference = (prefix: string, value: string, field: string) => {
      const id = decodePublicId(prefix, value);
      if (id === undefined) throw refusal(field, 'invalid_reference');
      return id;
    };
    const idList = (ids: readonly string[]) =>
      sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      );
    if (filter.ids) {
      listed = false;
      const ids = filter.ids.map((value, index) =>
        reference('prd', value, `filter.ids[${String(index)}]`),
      );
      conditions.push(sql`p.id in (${idList(ids)})`);
    }
    if (filter.slugs) {
      listed = false;
      const slugs = idList(filter.slugs);
      conditions.push(
        sql`(p.slug in (${slugs}) or exists (select 1 from product_translation t where t.product_id = p.id
          and lower(t.locale) = ${channel.locale.toLowerCase()} and t.status = 'published' and t.slug in (${slugs})))`,
      );
    }
    if (filter.categories) {
      const ids = filter.categories.ids.map((value, index) =>
        reference('cat', value, `filter.categories.ids[${String(index)}]`),
      );
      const all = filter.categories.include_descendants
        ? await deps.categories.descendants(ids)
        : ids;
      const primary = sql`p.primary_category_id in (${idList(all)})`;
      const additional = deps.categories.additionalMembership(sql`p.id`, all);
      conditions.push(additional ? sql`(${primary} or ${additional})` : primary);
    }
    if (filter.product_types) {
      const slugs = filter.product_types.filter(
        (value) => decodePublicId('pty', value) === undefined,
      );
      const ids = filter.product_types.flatMap((value) => {
        const id = decodePublicId('pty', value);
        return id === undefined ? [] : [id];
      });
      const parts: SQL[] = [];
      if (slugs.length > 0) parts.push(sql`pt.slug in (${idList(slugs)})`);
      if (ids.length > 0) parts.push(sql`p.product_type_id in (${idList(ids)})`);
      conditions.push(sql`(${sql.join(parts, sql` or `)})`);
    }
    if (filter.kinds) conditions.push(sql`pt.kind in (${idList(filter.kinds)})`);
    if (filter.price) {
      // The effective price range of the product reaches into the asked range.
      if (filter.price.gte !== undefined) {
        conditions.push(sql`c.discounted_price_max_amount >= ${filter.price.gte}`);
      }
      if (filter.price.lte !== undefined) {
        conditions.push(sql`c.discounted_price_min_amount <= ${filter.price.lte}`);
      }
    }
    if (filter.on_sale !== undefined) conditions.push(sql`c.is_on_sale_cached = ${filter.on_sale}`);
    if (filter.in_stock !== undefined) {
      // F10 is not built: in stock means there is a variant that can be bought.
      const buyable = sql`(c.available_for_purchase_at is not null and c.available_for_purchase_at <= ${now}
        and exists (select 1 from variant_channel_listing l join product_variant v on v.id = l.variant_id
          where l.product_channel_listing_id = c.id and v.deleted_at is null
            and l.price_amount is not null and l.is_available_for_purchase
            and not (v.is_open_amount and (l.open_amount_min is null or l.open_amount_max is null))))`;
      conditions.push(filter.in_stock ? buyable : sql`(not ${buyable})`);
    }
    if (filter.attributes && filter.attributes.length > 0) {
      conditions.push(
        deps.attributeFilters.matching('product', sql`p.id`, filter.attributes) ?? sql`false`,
      );
    }
    if (filter.rating_gte !== undefined) {
      conditions.push(sql`p.rating_average >= ${filter.rating_gte}`);
    }
    return { conditions, listed };
  }

  const list: OperationHandler<typeof storefrontProductList> = async (input, context) => {
    const environment = environmentOf(context);
    const now = deps.now();
    const channel = await channelOf(context, input.channel, input.locale);
    const filter = parseCatalogFilter<StorefrontProductFilter>(
      input.filter,
      StorefrontProductFilterSchema,
      'filter',
    );
    const searching = input.search !== undefined;
    const field = ((): (typeof SORTABLE)[number] => {
      if (input.sort === undefined) return searching ? 'rank' : 'newest';
      if (input.sort === 'relevance') return searching ? 'rank' : 'newest';
      return input.sort === 'newest' ? 'newest' : input.sort;
    })();
    const spec: Pick<ListSpec, 'sortable' | 'defaultSort'> = { sortable: SORTABLE };
    const sort = resolveSort(
      [
        { field, direction: input.direction ?? DEFAULT_DIRECTION[field] },
        ...(NEWEST_TIES.has(field) ? [{ field: 'newest', direction: 'desc' as const }] : []),
      ],
      spec,
    );
    const { conditions, listed } = filter
      ? await filterConditions(filter, channel, now)
      : { conditions: [], listed: true };

    const where: SQL[] = [
      sql`p.environment_id = ${environment.id}`,
      visibleWhere(now),
      ...(listed ? [sql`c.visible_in_listings`] : []),
      ...conditions,
    ];
    if (input.search) {
      const search = input.search;
      const lowered = search.toLowerCase();
      const prefix = `${likeEscape(lowered)}%`;
      const exact = lowered.replace(/[\s-]/g, '');
      where.push(
        sql`p.id in (
          select s.id from product s where s.name ilike ${`%${likeEscape(search)}%`}
          union select s.id from product s
            where unaccent(s.name) ilike unaccent(${`%${likeEscape(search)}%`})
          union select s.id from product s where s.name % ${search}
          union select s.id from product s where s.slug ilike ${prefix}
          union select t.product_id from product_translation t
            where lower(t.locale) = ${channel.locale.toLowerCase()} and t.status = 'published'
              and unaccent(t.name) ilike unaccent(${`%${likeEscape(search)}%`})
          union select sv.product_id from product_variant sv
            where sv.deleted_at is null and (sv.sku::text ilike ${prefix} or sv.gtin = ${exact})
        )`,
      );
    }
    const columns: SortColumns = {
      id: sql`p.id`,
      name: sql`lower(p.name)`,
      price: sql`c.discounted_price_min_amount`,
      newest: sql`p.first_published_at`,
      rating: sql`p.rating_average`,
      rank: input.search ? rankSql(input.search) : sql`null`,
      best_selling: unitsSoldSql(sql`p.id`, channel.id),
      // The largest percentage off of a variant: the shown price (discounted, else the price)
      // against the higher of the price and the compare-at price; 0 when nothing is reduced.
      discount: sql`coalesce((select max(round(
          (greatest(vl.price_amount, coalesce(vl.compare_at_amount, 0))
            - least(vl.price_amount, coalesce(vl.discounted_price_amount, vl.price_amount)))
          * 100 / greatest(vl.price_amount, coalesce(vl.compare_at_amount, 0)), 4))
        from variant_channel_listing vl join product_variant vv on vv.id = vl.variant_id
        where vl.product_channel_listing_id = c.id and vv.deleted_at is null
          and vl.price_amount > 0), 0)`,
    };
    const cursorQuery = {
      op: 'storefront_product.list',
      filter: { filter: input.filter ?? null, channel: channel.id, locale: channel.locale },
      search: input.search,
      channel: channel.id,
      sort,
    };
    const after = input.after ? context.cursors.verify(input.after, cursorQuery) : undefined;
    const base = sql.join(where, sql` and `);
    const paged = after ? sql`${base} and ${keysetWhere(sort, after, columns)}` : base;
    const selected = sql.join(
      sort
        .filter((key) => key.field !== 'id')
        .map((key) => sql`${columns[key.field] as SQL} as ${sql.raw(`"${key.field}"`)}`),
      sql`, `,
    );
    const found = await db.execute<{ id: string } & Record<string, unknown>>(sql`
      select p.id${sort.length > 1 ? sql`, ${selected}` : sql``}
        from product p
        join product_channel_listing c on c.product_id = p.id and c.channel_id = ${channel.id}
        join product_type pt on pt.id = p.product_type_id
       where ${paged}
       order by ${orderBy(sort, columns)}
       limit ${input.first + 1}`);
    const page = buildPage(
      found.rows,
      { first: input.first, sort, after: input.after },
      cursorQuery,
      context.cursors,
    );
    const items = await summaries(
      page.items.map((row) => row.id),
      channel,
      now,
    );
    context.cache
      ?.tag(channelTag(channel.id), productListTag(channel.id), 'list:product')
      .tag(...items.map((item) => item.id))
      .maxAge(15);
    return { items, page_info: page.page_info };
  };

  return { get, list, variantGet, availability };
}
