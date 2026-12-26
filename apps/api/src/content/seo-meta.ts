import {
  ApiError,
  decodePublicId,
  encodePublicId,
  storefrontProductGet,
  storefrontShopGet,
  type Operation,
  type PublicAsset,
  type SeoMeta,
  type seoSettingsPreviewTitle,
  type StorefrontPage,
  type storefrontSeoMeta,
} from '@commerce/contracts';
import { and, db, eq, schema } from '@commerce/db';
import { plaintextOf } from '@commerce/rich-text';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';
import type { LayoutStorefrontReads, StorefrontReadScope } from '../layouts/storefront-reads.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { channelUrls, type ChannelUrls, type EntityKind } from './entity-urls.js';
import {
  roleImages,
  rolePage,
  roleProperties,
  roleText,
  type Author,
} from './page-structured-data.js';
import { loadSeoSettings, presentSeoSettings } from './seo-settings.js';
import { renderTemplate, templateFor, truncateWords } from './seo-templates.js';

// F21 §8.5 titles and §8.8 SEO meta and JSON-LD (slices F21.4 preview and F21.8, MVP part; spec
// "F21.8 as built"). Entities are read through their owners' Storefront operations (03 C-24 b),
// pages through F21's own Storefront read.

type Settings = ReturnType<typeof presentSeoSettings>;
type Json = Record<string, unknown>;
type MetaType = z.output<typeof storefrontSeoMeta.input>['type'];

/** What the meta of one entity is built from. */
type Subject = {
  type: MetaType;
  name: string;
  /** Merchant SEO title / description, when set. */
  customTitle: string | null;
  customDescription: string | null;
  /** Plain text of the description or content. */
  text: string | null;
  templateKeys: string[];
  vars: Record<string, string>;
  path: string;
  /** The entity's path in another locale (its translated slug); null when not visible there. */
  pathIn?: (locale: string) => Promise<string | null>;
  canonical: string | null;
  noindex: boolean;
  image: { asset_id: string | null; url: string } | null;
  ogType: SeoMeta['og']['type'];
  jsonLd: Json[];
  /** Breadcrumb trail below home: name and path. */
  trail: { name: string; path: string }[];
};

const ARTICLE_TYPES = new Set(['article', 'blog_posting', 'news_article']);
const LD_TYPE: Record<string, string> = {
  web_page: 'WebPage',
  article: 'Article',
  blog_posting: 'BlogPosting',
  news_article: 'NewsArticle',
  faq_page: 'FAQPage',
  local_business: 'LocalBusiness',
  store: 'Store',
  person: 'Person',
  about_page: 'AboutPage',
  contact_page: 'ContactPage',
  how_to: 'HowTo',
};
const AVAILABILITY: Record<string, string> = {
  in_stock: 'https://schema.org/InStock',
  low_stock: 'https://schema.org/LimitedAvailability',
  out_of_stock: 'https://schema.org/OutOfStock',
  backorder: 'https://schema.org/BackOrder',
  preorder: 'https://schema.org/PreOrder',
  not_tracked: 'https://schema.org/InStock',
};

const stripHtml = (value: unknown) =>
  typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

export function plain(document: unknown): string | null {
  if (typeof document !== 'object' || document === null) return null;
  const blocks = (document as { blocks?: unknown }).blocks;
  if (!Array.isArray(blocks)) return null;
  const text = plaintextOf({ blocks: blocks as never }).trim();
  return text === '' ? null : text;
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The keys of `over` win; objects are merged, lists replaced. */
function deepMerge(base: Json, over: Json): Json {
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const held = out[key];
    out[key] = isObject(held) && isObject(value) ? deepMerge(held, value) : value;
  }
  return out;
}

/** The question and answer pairs of the `faq` blocks of a rich-text document. */
function faqItems(document: unknown): { question: string; answer: string }[] {
  const blocks = (document as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block: { type?: unknown; data?: { items?: unknown } }) =>
    block.type === 'faq' && Array.isArray(block.data?.items)
      ? (block.data.items as { question?: unknown; answer?: unknown }[])
          .map((item) => ({ question: stripHtml(item.question), answer: stripHtml(item.answer) }))
          .filter((item) => item.question !== '' && item.answer !== '')
      : [],
  );
}

async function invoke<O extends Operation>(
  handlers: OperationHandlers,
  operation: O,
  input: z.input<O['input']>,
  context: OperationContext,
): Promise<z.output<O['output']> | null> {
  const handler = handlers.get(operation.name);
  if (!handler) throw new ApiError({ code: 'INTERNAL' });
  try {
    const value = await handler(parseInput(operation.input, input), {
      ...context,
      operation: operation.name,
      response: { append: () => undefined },
    });
    return operation.output.parse(value) as z.output<O['output']>;
  } catch (error) {
    if (error instanceof ApiError && error.items.some((item) => item.code === 'NOT_FOUND')) {
      return null;
    }
    throw error;
  }
}

type Loader = {
  handlers: OperationHandlers;
  reads: LayoutStorefrontReads;
  page: (
    input: { id?: string; slug?: string; channel: string; locale: string },
    context: OperationContext,
  ) => Promise<StorefrontPage>;
  /** The page whatever its status, for the dashboard. */
  anyPage: Loader['page'];
};

type Request = {
  type: MetaType;
  id?: string | undefined;
  slug?: string | undefined;
  scope: StorefrontReadScope;
  urls: ChannelUrls;
  settings: Settings;
};

async function loadSubject(loader: Loader, request: Request): Promise<Subject> {
  const { scope, urls, settings } = request;
  const ref = request.id !== undefined ? { id: request.id } : { slug: request.slug ?? '' };
  const pathOf = (kind: EntityKind, values: { slug: string; path?: string; id?: string }) =>
    urls.of(kind, values, scope.locale).path;
  const base = {
    customTitle: null,
    customDescription: null,
    text: null,
    canonical: null,
    noindex: false,
    image: null,
    ogType: 'website' as const,
    jsonLd: [],
    trail: [],
  };
  switch (request.type) {
    case 'home':
      return {
        ...base,
        type: 'home',
        name: '',
        templateKeys: ['home'],
        vars: { tagline: '' },
        path: '/',
      };
    case 'product': {
      const product = await invoke(
        loader.handlers,
        storefrontProductGet,
        { id: request.id ?? request.slug ?? '', channel: scope.channel, locale: scope.locale },
        scope.context,
      );
      if (!product) throw new ApiError({ code: 'NOT_FOUND' });
      const path = pathOf('product', { slug: product.slug, id: product.id });
      const variants = product.variants;
      const defaultVariant = variants.find((v) => v.is_default) ?? variants[0];
      const images = product.media.filter((m) => m.type === 'image' || m.role === 'gallery');
      const priceOf = (v: (typeof variants)[number]) =>
        v.pricing.discounted_price ?? v.pricing.price;
      const offers = variants
        .map((v) => {
          const price = priceOf(v);
          if (!price) return null;
          return {
            '@type': 'Offer',
            price: price.amount,
            priceCurrency: price.currency,
            availability:
              AVAILABILITY[
                v.availability?.stock_status ?? (v.purchasable ? 'in_stock' : 'out_of_stock')
              ],
            itemCondition: 'https://schema.org/NewCondition',
            ...(v.sku ? { sku: v.sku } : {}),
          };
        })
        .filter((offer) => offer !== null);
      const amounts = offers.map((offer) => Number(offer.price));
      const url = urls.baseUrl ? `${urls.baseUrl}${path}` : path;
      const ld: Json = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.name,
        url,
        ...(plain(product.description)
          ? { description: truncateWords(plain(product.description) ?? '', 5000) }
          : {}),
        ...(images.length > 0 ? { image: images.slice(0, 10).map((m) => m.url) } : {}),
        ...(defaultVariant?.sku ? { sku: defaultVariant.sku } : {}),
        ...(defaultVariant?.gtin ? { gtin: defaultVariant.gtin } : {}),
        ...(product.brand ? { brand: { '@type': 'Brand', name: product.brand.name } } : {}),
        ...(product.category ? { category: product.category.name } : {}),
      };
      if (offers.length === 1) ld['offers'] = { ...offers[0], url };
      else if (offers.length > 1) {
        ld['offers'] = {
          '@type': 'AggregateOffer',
          lowPrice: String(Math.min(...amounts)),
          highPrice: String(Math.max(...amounts)),
          offerCount: offers.length,
          priceCurrency: offers[0]?.priceCurrency,
          availability: offers.some((o) => o.availability !== AVAILABILITY['out_of_stock'])
            ? AVAILABILITY['in_stock']
            : AVAILABILITY['out_of_stock'],
        };
      }
      if (product.rating.count >= 1 && product.rating.average !== null) {
        ld['aggregateRating'] = {
          '@type': 'AggregateRating',
          ratingValue: product.rating.average,
          reviewCount: product.rating.count,
        };
      }
      const price = product.pricing_range.discounted_min ?? product.pricing_range.min;
      return {
        ...base,
        type: 'product',
        name: product.name,
        customTitle: product.seo.title !== product.name ? product.seo.title : null,
        customDescription: product.seo.description,
        text: plain(product.description) ?? product.short_description,
        templateKeys: ['product'],
        vars: {
          name: product.name,
          brand: product.brand?.name ?? '',
          category: product.category?.name ?? '',
          price: price ? `${price.amount} ${price.currency}` : '',
          sku: defaultVariant?.sku ?? '',
          ...Object.fromEntries(
            product.attributes.map((a) => [
              `attribute:${a.attribute.slug}`,
              a.display_value ??
                a.values.map((v) => (v as { name?: string }).name ?? '').join(', '),
            ]),
          ),
        },
        path,
        pathIn: async (locale) => {
          const other = await invoke(
            loader.handlers,
            storefrontProductGet,
            { id: product.id, channel: scope.channel, locale },
            scope.context,
          ).catch(() => null);
          return other ? urls.of('product', { slug: other.slug, id: other.id }, locale).path : null;
        },
        canonical: product.seo.canonical_url,
        noindex: product.seo.noindex,
        image: images[0] ? { asset_id: null, url: images[0].url } : null,
        ogType: 'product',
        jsonLd: settings.structured_data_enabled.product === false ? [] : [ld],
        trail: product.category
          ? [{ name: product.category.name, path: product.category.url_path }]
          : [],
      };
    }
    case 'category': {
      const category = await loader.reads.category(scope, ref);
      if (!category) throw new ApiError({ code: 'NOT_FOUND' });
      const segments = category.slug_path.split('/');
      const trail = category.breadcrumbs.map((crumb, index) => ({
        name: crumb.name,
        path: pathOf('category', {
          slug: crumb.slug,
          path: segments.slice(0, index + 1).join('/'),
        }),
      }));
      const path = pathOf('category', { slug: category.slug, path: category.slug_path });
      if (trail.at(-1)?.name !== category.name) trail.push({ name: category.name, path });
      return {
        ...base,
        type: 'category',
        name: category.name,
        customTitle: category.seo.title,
        customDescription: category.seo.description,
        text: plain(category.description),
        templateKeys: ['category'],
        vars: { name: category.name, parent: category.parent?.name ?? '' },
        path,
        pathIn: async (locale) => {
          const other = await loader.reads.category({ ...scope, locale }, { id: category.id });
          return other
            ? urls.of('category', { slug: other.slug, path: other.slug_path }, locale).path
            : null;
        },
        canonical: category.seo.canonical_url,
        noindex: category.seo.noindex,
        jsonLd:
          settings.structured_data_enabled.category === false
            ? []
            : [
                {
                  '@context': 'https://schema.org',
                  '@type': 'CollectionPage',
                  name: category.name,
                },
              ],
        trail,
      };
    }
    case 'collection': {
      const collection = await loader.reads.collection(scope, ref);
      if (!collection) throw new ApiError({ code: 'NOT_FOUND' });
      const background = collection.background_image
        ? (await loader.reads.assets(scope, [collection.background_image.asset_id])).get(
            collection.background_image.asset_id,
          )
        : undefined;
      return {
        ...base,
        type: 'collection',
        name: collection.name,
        customTitle: collection.seo.title,
        customDescription: collection.seo.description,
        text: plain(collection.description),
        templateKeys: ['collection'],
        vars: { name: collection.name },
        path: pathOf('collection', { slug: collection.slug }),
        pathIn: async (locale) => {
          const other = await loader.reads.collection({ ...scope, locale }, { id: collection.id });
          return other ? urls.of('collection', { slug: other.slug }, locale).path : null;
        },
        canonical: collection.seo.canonical_url,
        noindex: collection.seo.noindex,
        image: background ? { asset_id: background.id, url: background.url } : null,
        jsonLd:
          settings.structured_data_enabled.collection === false
            ? []
            : [
                {
                  '@context': 'https://schema.org',
                  '@type': 'CollectionPage',
                  name: collection.name,
                },
              ],
      };
    }
    case 'brand': {
      const brand = await loader.reads.brand(scope, ref);
      if (!brand) throw new ApiError({ code: 'NOT_FOUND' });
      const logo = brand.logo_asset_id
        ? (await loader.reads.assets(scope, [brand.logo_asset_id])).get(brand.logo_asset_id)
        : undefined;
      return {
        ...base,
        type: 'brand',
        name: brand.name,
        customTitle: brand.seo.title,
        customDescription: brand.seo.description,
        text: plain(brand.description),
        templateKeys: ['brand'],
        vars: { name: brand.name },
        path: pathOf('brand', { slug: brand.slug }),
        pathIn: async (locale) => {
          const other = await loader.reads.brand({ ...scope, locale }, { id: brand.id });
          return other ? urls.of('brand', { slug: other.slug }, locale).path : null;
        },
        canonical: brand.seo.canonical_url,
        noindex: brand.seo.noindex,
        image: logo ? { asset_id: logo.id, url: logo.url } : null,
        jsonLd:
          settings.structured_data_enabled.brand === false
            ? []
            : [
                {
                  '@context': 'https://schema.org',
                  '@type': 'Brand',
                  name: brand.name,
                  ...(logo ? { logo: logo.url } : {}),
                },
              ],
      };
    }
    case 'page': {
      const page = await loader.page(
        { ...ref, channel: scope.channel, locale: scope.locale },
        scope.context,
      );
      const environment = environmentOf(scope.context);
      const [type] = await db
        .select({
          structured: schema.pageType.structured_data_type,
          overrides: schema.page.structured_data_overrides,
        })
        .from(schema.page)
        .innerJoin(schema.pageType, eq(schema.pageType.id, schema.page.page_type_id))
        .where(
          and(
            eq(schema.page.environment_id, environment.id),
            eq(schema.page.id, decodePublicId('pag', page.id) ?? ''),
          ),
        )
        .limit(1);
      const structured = type?.structured ?? 'web_page';
      const ogImage = page.seo.og_image_asset_id
        ? (await loader.reads.assets(scope, [page.seo.og_image_asset_id])).get(
            page.seo.og_image_asset_id,
          )
        : undefined;
      const roleImage = roleImages(page, 'image')[0] ?? roleImages(page, 'photos')[0];
      const image = ogImage
        ? { asset_id: ogImage.id, url: ogImage.url }
        : roleImage
          ? { asset_id: null, url: roleImage }
          : null;
      const author = ARTICLE_TYPES.has(structured)
        ? await authorOf(loader, page, scope, urls)
        : null;
      const path = page.path ?? `/${page.slug}`;
      const ld: Json[] = [];
      const faq = faqItems(page.content);
      if (settings.structured_data_enabled.page !== false && structured !== 'none') {
        if (structured === 'faq_page' || (faq.length > 0 && structured === 'web_page')) {
          ld.push({
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: faq.map((item) => ({
              '@type': 'Question',
              name: item.question,
              acceptedAnswer: { '@type': 'Answer', text: item.answer },
            })),
          });
        }
        if (structured !== 'faq_page') {
          const article = ARTICLE_TYPES.has(structured);
          ld.push({
            '@context': 'https://schema.org',
            '@type': LD_TYPE[structured] ?? 'WebPage',
            ...(article ? { headline: page.title } : { name: page.title }),
            ...(article && page.published_at ? { datePublished: page.published_at } : {}),
            ...(article ? { dateModified: page.updated_at } : {}),
            ...(image ? { image: image.url } : {}),
            ...roleProperties(structured, page, author),
          });
        }
        // §8.8: what the merchant wrote wins over the generated properties of the page.
        const main = ld.pop();
        if (main) ld.push(deepMerge(main, type?.overrides ?? {}));
      }
      return {
        ...base,
        type: 'page',
        name: page.title,
        customTitle: page.seo.title,
        customDescription: page.seo.description,
        text: page.excerpt ?? plain(page.content),
        templateKeys: [`page_type:${page.page_type.slug}`, 'page'],
        vars: {
          title: page.title,
          page_type: page.page_type.name,
          parent: page.parent?.title ?? '',
          ...Object.fromEntries(
            page.attributes.map((entry) => [
              `attribute:${entry.attribute.slug}`,
              entry.values[0]?.name ?? '',
            ]),
          ),
        },
        path,
        canonical: page.seo.canonical_url,
        noindex: page.seo.noindex,
        image,
        ogType: ARTICLE_TYPES.has(structured) ? 'article' : 'website',
        jsonLd: ld,
        trail: [
          ...(page.parent
            ? [{ name: page.parent.title, path: path.split('/').slice(0, -1).join('/') || '/' }]
            : []),
          { name: page.title, path },
        ],
      };
    }
  }
}

/** §5.1.1 `author`: the referenced page (its title and address), or the text of another attribute. */
async function authorOf(
  loader: Loader,
  page: StorefrontPage,
  scope: StorefrontReadScope,
  urls: ChannelUrls,
): Promise<Author | null> {
  const name = roleText(page, 'author');
  if (name === null) return null;
  const id = rolePage(page, 'author');
  if (id === null) return { name, url: null };
  const { path } = await loader.page(
    { id, channel: scope.channel, locale: scope.locale },
    scope.context,
  );
  return {
    name,
    url:
      path !== null && urls.baseUrl !== null
        ? `${urls.baseUrl}${urls.localize(path, scope.locale)}`
        : null,
  };
}

/** §8.5 title and description of a subject. */
export type TitleSubject = Pick<
  Subject,
  'type' | 'name' | 'customTitle' | 'customDescription' | 'text' | 'templateKeys' | 'vars'
>;

export function titleOf(
  subject: TitleSubject,
  settings: Settings,
  locale: string,
  storeName: string,
  channelName: string,
  template?: string,
) {
  const vars = { ...subject.vars, store_name: storeName, channel_name: channelName };
  const custom = subject.customTitle;
  let title: string;
  if (custom && !settings.apply_template_to_custom_titles) title = custom;
  else {
    const text =
      template ??
      templateFor(settings.title_templates, subject.templateKeys, locale) ??
      (subject.type === 'home' ? '{store_name}' : '{name}');
    const name = custom ?? subject.name;
    title = renderTemplate(text, { ...vars, name, title: name });
  }
  const describe = templateFor(settings.description_templates, subject.templateKeys, locale);
  const language = locale.split('-')[0] ?? locale;
  const description =
    subject.customDescription ??
    (describe ? renderTemplate(describe, vars) || null : null) ??
    (subject.text ? truncateWords(subject.text, 160) : null) ??
    settings.default_meta_description[locale] ??
    settings.default_meta_description[language] ??
    settings.default_meta_description['default'] ??
    null;
  return { title: title || storeName, description };
}

/** The subject with the texts of the editor in place of the saved ones. */
function withDraft(
  subject: Subject,
  draft: NonNullable<z.output<typeof seoSettingsPreviewTitle.input>['draft']>,
): Subject {
  const given = (value: string | null | undefined, held: string | null) =>
    value === undefined ? held : value?.trim() || null;
  const name = given(draft.title, subject.name) ?? '';
  return {
    ...subject,
    name,
    vars: { ...subject.vars, title: name },
    customTitle: given(draft.seo_title, subject.customTitle),
    customDescription: given(draft.seo_description, subject.customDescription),
    text: given(draft.excerpt, null) ?? subject.text,
  };
}

export function seoMetaHandlers(loader: Loader) {
  const meta = async (
    input: z.output<typeof storefrontSeoMeta.input>,
    context: OperationContext,
  ): Promise<SeoMeta> => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, input);
    const locale = input.locale ?? channel.defaultLocale;
    const scope: StorefrontReadScope = {
      context,
      channel: encodePublicId('chn', channel.id),
      locale,
    };
    const [urls, settings, shop] = await Promise.all([
      channelUrls(loader.handlers, context, channel.id),
      loadSeoSettings(environment.id).then(presentSeoSettings),
      invoke(loader.handlers, storefrontShopGet, { channel: scope.channel, locale }, context),
    ]);
    const storeName = shop?.store_name ?? channel.slug;
    const subject = await loadSubject(loader, {
      type: input.type,
      id: input.id,
      slug: input.slug,
      scope,
      urls,
      settings,
    });
    const { title, description } = titleOf(subject, settings, locale, storeName, channel.slug);
    const absolute = (path: string) => (urls.baseUrl ? `${urls.baseUrl}${path}` : path);
    const localizedPath = (target: string, to: string) =>
      subject.type === 'page' || subject.type === 'home' ? urls.localize(target, to) : target;
    const path = localizedPath(subject.path, locale);
    const canonical = subject.canonical ?? absolute(path);
    const production = environment.kind === 'production';
    const robots =
      subject.noindex || !production
        ? 'noindex, nofollow'
        : 'index, follow, max-image-preview:large';

    // Alternates (§8.6.4, strategy channel_locales): each locale's own URL of the entity (its
    // translated slug), leaving out locales where it is not visible, and x-default.
    const pathIn = (other: string): Promise<string | null> =>
      other === locale
        ? Promise.resolve(path)
        : (subject.pathIn?.(other) ?? Promise.resolve(alternatePath(subject, urls, other)));
    const found =
      urls.locales.length > 1
        ? await Promise.all(
            urls.locales.map(async (other) => ({ hreflang: other, path: await pathIn(other) })),
          )
        : [];
    const visible = found.flatMap((entry) =>
      entry.path === null ? [] : [{ hreflang: entry.hreflang, url: absolute(entry.path) }],
    );
    const defaultPath = found.find((entry) => entry.hreflang === urls.defaultLocale)?.path;
    const alternates =
      visible.length > 1
        ? [
            ...visible,
            ...(defaultPath ? [{ hreflang: 'x-default', url: absolute(defaultPath) }] : []),
          ]
        : [];

    const assetIds = [
      ...(subject.image === null && settings.default_og_image_asset_id
        ? [settings.default_og_image_asset_id]
        : []),
      ...(subject.type === 'home' && settings.organization.logo_asset_id
        ? [settings.organization.logo_asset_id]
        : []),
      ...(subject.type === 'home' && !settings.organization.logo_asset_id && shop?.logo_asset_id
        ? [shop.logo_asset_id]
        : []),
    ];
    const assets =
      assetIds.length > 0
        ? await loader.reads.assets(scope, assetIds)
        : new Map<string, PublicAsset>();
    const fallback = settings.default_og_image_asset_id
      ? assets.get(settings.default_og_image_asset_id)
      : undefined;
    const image = subject.image ?? (fallback ? { asset_id: fallback.id, url: fallback.url } : null);

    const jsonLd: Json[] = [];
    const enabled = settings.structured_data_enabled;
    if (subject.type === 'home') {
      const org = settings.organization;
      const logoId = org.logo_asset_id ?? shop?.logo_asset_id ?? null;
      const logo = logoId ? assets.get(logoId) : undefined;
      if (enabled.organization !== false) {
        jsonLd.push({
          '@context': 'https://schema.org',
          '@type': org.type ?? 'OnlineStore',
          name: org.name ?? storeName,
          url: org.url ?? absolute('/'),
          ...((org.legal_name ?? shop?.legal_name)
            ? { legalName: org.legal_name ?? shop?.legal_name }
            : {}),
          ...(logo ? { logo: logo.url } : {}),
          ...(org.same_as && org.same_as.length > 0 ? { sameAs: org.same_as } : {}),
          ...((org.vat_id ?? shop?.vat_id) ? { vatID: org.vat_id ?? shop?.vat_id } : {}),
          ...(org.contact_points && org.contact_points.length > 0
            ? {
                contactPoint: org.contact_points.map((point) => ({
                  '@type': 'ContactPoint',
                  contactType: point.contact_type,
                  ...(point.telephone ? { telephone: point.telephone } : {}),
                  ...(point.email ? { email: point.email } : {}),
                  ...(point.area_served ? { areaServed: point.area_served } : {}),
                  ...(point.available_language
                    ? { availableLanguage: point.available_language }
                    : {}),
                })),
              }
            : {}),
          ...(org.address
            ? {
                address: {
                  '@type': 'PostalAddress',
                  streetAddress: org.address.street_address_1,
                  addressLocality: org.address.city,
                  postalCode: org.address.postal_code,
                  addressCountry: org.address.country,
                },
              }
            : {}),
        });
      }
      if (enabled.website !== false) {
        const action = settings.website_search_action;
        jsonLd.push({
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: storeName,
          url: absolute('/'),
          ...(action.enabled
            ? {
                potentialAction: {
                  '@type': 'SearchAction',
                  target: {
                    '@type': 'EntryPoint',
                    urlTemplate: action.target_template.replace(
                      '{storefront_url}',
                      urls.baseUrl ?? '',
                    ),
                  },
                  'query-input': 'required name=search_term_string',
                },
              }
            : {}),
        });
      }
    }
    jsonLd.push(...subject.jsonLd);
    if (
      enabled.breadcrumbs !== false &&
      settings.breadcrumbs.enabled &&
      subject.trail.length > 0 &&
      (subject.type !== 'page' || subject.trail.length > 1)
    ) {
      const language = locale.split('-')[0] ?? locale;
      const homeLabel =
        settings.breadcrumbs.home_label[locale] ??
        settings.breadcrumbs.home_label[language] ??
        settings.breadcrumbs.home_label['default'] ??
        settings.breadcrumbs.home_label['en'] ??
        storeName;
      const items = [
        ...(settings.breadcrumbs.include_home ? [{ name: homeLabel, path: '/' }] : []),
        ...subject.trail,
      ];
      jsonLd.push({
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: items.map((item, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: item.name,
          item: absolute(item.path === '/' ? urls.localize('/', locale) : item.path),
        })),
      });
    }

    return {
      title,
      description,
      canonical,
      robots,
      og: {
        type: subject.ogType,
        title,
        description,
        url: canonical,
        image,
        locale: locale.replace('-', '_'),
        site_name: storeName,
      },
      twitter: {
        card: 'summary_large_image',
        site: settings.twitter_site,
        title,
        description,
        image: image?.url ?? null,
      },
      alternates,
      json_ld: jsonLd,
      verification:
        subject.type === 'home' && Object.keys(settings.verification_tags).length > 0
          ? settings.verification_tags
          : null,
    };
  };

  /** `seo_settings.preview_title` (F21.4): the meta title of an entity in a channel. */
  const previewTitle = async (
    input: z.output<typeof seoSettingsPreviewTitle.input>,
    context: OperationContext,
  ) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, { channel: input.channel_id });
    const locale = input.locale ?? channel.defaultLocale;
    const scope: StorefrontReadScope = {
      context,
      channel: encodePublicId('chn', channel.id),
      locale,
    };
    const [urls, settings, shop] = await Promise.all([
      channelUrls(loader.handlers, context, channel.id),
      loadSeoSettings(environment.id).then(presentSeoSettings),
      invoke(loader.handlers, storefrontShopGet, { channel: scope.channel, locale }, context),
    ]);
    const isPage = input.entity.type === 'page';
    const subject = await loadSubject(isPage ? { ...loader, page: loader.anyPage } : loader, {
      type: input.entity.type,
      id: input.entity.id,
      scope,
      urls,
      settings,
    });
    const out = titleOf(
      isPage && input.draft ? withDraft(subject, input.draft) : subject,
      settings,
      locale,
      shop?.store_name ?? channel.slug,
      channel.slug,
      input.template,
    );
    return { ...out, length: out.title.length };
  };

  return { meta, previewTitle };
}

/** The path of the subject in another locale of the channel. */
function alternatePath(subject: Subject, urls: ChannelUrls, locale: string): string {
  if (subject.type === 'page' || subject.type === 'home')
    return urls.localize(subject.path, locale);
  const first = subject.path.split('/')[1] ?? '';
  const own = urls.locales.find((l) => l.toLowerCase() === first.toLowerCase());
  const bare = own ? subject.path.slice(own.length + 1) || '/' : subject.path;
  return urls.localize(bare, locale);
}
