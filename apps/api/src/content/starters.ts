import {
  ApiError,
  attributeCreate,
  decodePublicId,
  encodePublicId,
  type PageType,
  type pageTypeCreate,
  type pageTypeInstallStarter,
} from '@commerce/contracts';
import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { db, sql } from '@commerce/db';
import type { z } from 'zod';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { environmentOf } from '../attributes/support.js';
import { atr, type AttributeReader } from './page-type-attributes.js';

// F21 §9.1 starter templates (slice F21.2): ready-made content models with their page_type
// attributes. Names are F26 messages rendered in the request language (English fallback).

type Starter = z.infer<typeof pageTypeInstallStarter.input>['templates'][number];
type InstallOutput = z.input<typeof pageTypeInstallStarter.output>;
type CreateInput = z.input<typeof pageTypeCreate.input>;
type AttributeCreateInput = z.input<typeof attributeCreate.input>;

/** Renders a starter name; the default is the English source. */
export interface StarterTexts {
  render(message: MessageDescriptor, acceptLanguage: string | undefined): Promise<string>;
}
export const englishStarterTexts: StarterTexts = {
  render: (message) => Promise.resolve(message.source),
};

const T = {
  type_author: defineMessage({
    key: 'content.starter.type_author',
    source: 'Author',
    description:
      'Name of a starter content model (page type) created by Install starter models; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  type_blog_post: defineMessage({
    key: 'content.starter.type_blog_post',
    source: 'Blog post',
    description:
      'Name of a starter content model (page type) created by Install starter models; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  type_size_guide: defineMessage({
    key: 'content.starter.type_size_guide',
    source: 'Size guide',
    description:
      'Name of a starter content model (page type) created by Install starter models; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  type_store_location: defineMessage({
    key: 'content.starter.type_store_location',
    source: 'Store location',
    description:
      'Name of a starter content model (page type) created by Install starter models; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  type_faq: defineMessage({
    key: 'content.starter.type_faq',
    source: 'FAQ',
    description:
      'Name of a starter content model (page type) created by Install starter models; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  type_landing_page: defineMessage({
    key: 'content.starter.type_landing_page',
    source: 'Landing page',
    description:
      'Name of a starter content model (page type) created by Install starter models; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_avatar: defineMessage({
    key: 'content.starter.attribute_avatar',
    source: 'Avatar',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_job_title: defineMessage({
    key: 'content.starter.attribute_job_title',
    source: 'Job title',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_social_links: defineMessage({
    key: 'content.starter.attribute_social_links',
    source: 'Social links',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_author: defineMessage({
    key: 'content.starter.attribute_author',
    source: 'Author',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_cover_image: defineMessage({
    key: 'content.starter.attribute_cover_image',
    source: 'Cover image',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_blog_tags: defineMessage({
    key: 'content.starter.attribute_blog_tags',
    source: 'Tags',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_blog_category: defineMessage({
    key: 'content.starter.attribute_blog_category',
    source: 'Category',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_reading_time: defineMessage({
    key: 'content.starter.attribute_reading_time',
    source: 'Reading time',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_size_system: defineMessage({
    key: 'content.starter.attribute_size_system',
    source: 'Size system',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_applies_to_categories: defineMessage({
    key: 'content.starter.attribute_applies_to_categories',
    source: 'Applies to categories',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_street: defineMessage({
    key: 'content.starter.attribute_street',
    source: 'Street',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_city: defineMessage({
    key: 'content.starter.attribute_city',
    source: 'City',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_postal_code: defineMessage({
    key: 'content.starter.attribute_postal_code',
    source: 'Postal code',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_country: defineMessage({
    key: 'content.starter.attribute_country',
    source: 'Country',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_latitude: defineMessage({
    key: 'content.starter.attribute_latitude',
    source: 'Latitude',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_longitude: defineMessage({
    key: 'content.starter.attribute_longitude',
    source: 'Longitude',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_phone: defineMessage({
    key: 'content.starter.attribute_phone',
    source: 'Phone',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_opening_hours: defineMessage({
    key: 'content.starter.attribute_opening_hours',
    source: 'Opening hours',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_photo: defineMessage({
    key: 'content.starter.attribute_photo',
    source: 'Photo',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_services: defineMessage({
    key: 'content.starter.attribute_services',
    source: 'Services',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_faq_topic: defineMessage({
    key: 'content.starter.attribute_faq_topic',
    source: 'Topic',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_hero_image: defineMessage({
    key: 'content.starter.attribute_hero_image',
    source: 'Hero image',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_hero_headline: defineMessage({
    key: 'content.starter.attribute_hero_headline',
    source: 'Hero headline',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_hero_cta_label: defineMessage({
    key: 'content.starter.attribute_hero_cta_label',
    source: 'Hero button label',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_hero_cta_link: defineMessage({
    key: 'content.starter.attribute_hero_cta_link',
    source: 'Hero button link',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  attribute_campaign: defineMessage({
    key: 'content.starter.attribute_campaign',
    source: 'Campaign',
    description:
      'Name of an attribute created with a starter content model (Install starter models); the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  value_click_collect: defineMessage({
    key: 'content.starter.value_click_collect',
    source: 'Click & collect',
    description:
      'Name of a value of the store services attribute created with the store location starter content model; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  value_tailoring: defineMessage({
    key: 'content.starter.value_tailoring',
    source: 'Tailoring',
    description:
      'Name of a value of the store services attribute created with the store location starter content model; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
  value_returns: defineMessage({
    key: 'content.starter.value_returns',
    source: 'Returns',
    description:
      'Name of a value of the store services attribute created with the store location starter content model; the merchant can rename it.',
    ui_element: 'label',
    max_length: 64,
  }),
};

type AttributeSpec = {
  slug: string;
  name: MessageDescriptor;
  input_type: AttributeCreateInput['input_type'];
  entity_type?: AttributeCreateInput['entity_type'];
  /** Starter templates whose page types the reference may point to. */
  reference_starters?: Starter[];
  unit_system?: AttributeCreateInput['unit_system'];
  unit?: string;
  input_config?: AttributeCreateInput['input_config'];
  /** Value names: messages, or codes that are the same in every language. */
  values?: (MessageDescriptor | string)[];
  role?: string;
};

type StarterSpec = {
  slug: string;
  name: MessageDescriptor;
  type: Omit<CreateInput, 'name' | 'slug' | 'attributes' | 'role_attribute_map'>;
  attributes: AttributeSpec[];
  /** Installed first (and referenced). */
  requires?: Starter[];
};

const STARTERS: Record<Starter, StarterSpec> = {
  author: {
    slug: 'author',
    name: T.type_author,
    type: {
      is_routable: true,
      url_prefix: 'authors',
      structured_data_type: 'person',
      has_content: true,
    },
    attributes: [
      { slug: 'avatar', name: T.attribute_avatar, input_type: 'file', role: 'image' },
      {
        slug: 'job-title',
        name: T.attribute_job_title,
        input_type: 'plain_text',
        role: 'job_title',
      },
      { slug: 'social-links', name: T.attribute_social_links, input_type: 'plain_text' },
    ],
  },
  blog_post: {
    slug: 'blog-post',
    name: T.type_blog_post,
    requires: ['author'],
    type: { is_routable: true, url_prefix: 'blog', structured_data_type: 'blog_posting' },
    attributes: [
      {
        slug: 'author',
        name: T.attribute_author,
        input_type: 'reference',
        entity_type: 'page',
        reference_starters: ['author'],
        role: 'author',
      },
      { slug: 'cover-image', name: T.attribute_cover_image, input_type: 'file', role: 'image' },
      { slug: 'blog-tags', name: T.attribute_blog_tags, input_type: 'multiselect', role: 'tags' },
      {
        slug: 'blog-category',
        name: T.attribute_blog_category,
        input_type: 'dropdown',
        role: 'category',
      },
      {
        slug: 'reading-time',
        name: T.attribute_reading_time,
        input_type: 'numeric',
        unit_system: 'time',
        unit: 'min',
        input_config: { decimal_places: 0 },
        role: 'reading_time',
      },
    ],
  },
  size_guide: {
    slug: 'size-guide',
    name: T.type_size_guide,
    type: { is_routable: false, structured_data_type: 'web_page', has_content: true },
    attributes: [
      {
        slug: 'size-system',
        name: T.attribute_size_system,
        input_type: 'dropdown',
        values: ['EU', 'UK', 'US', 'INT'],
      },
      {
        slug: 'applies-to-categories',
        name: T.attribute_applies_to_categories,
        input_type: 'multi_reference',
        entity_type: 'category',
        role: 'applies_to',
      },
    ],
  },
  store_location: {
    slug: 'store-location',
    name: T.type_store_location,
    type: { is_routable: true, url_prefix: 'stores', structured_data_type: 'store' },
    attributes: [
      {
        slug: 'street',
        name: T.attribute_street,
        input_type: 'plain_text',
        role: 'address_street',
      },
      { slug: 'city', name: T.attribute_city, input_type: 'plain_text', role: 'address_city' },
      {
        slug: 'postal-code',
        name: T.attribute_postal_code,
        input_type: 'plain_text',
        role: 'address_postal_code',
      },
      {
        slug: 'country',
        name: T.attribute_country,
        input_type: 'dropdown',
        role: 'address_country',
      },
      { slug: 'latitude', name: T.attribute_latitude, input_type: 'numeric', role: 'geo_latitude' },
      {
        slug: 'longitude',
        name: T.attribute_longitude,
        input_type: 'numeric',
        role: 'geo_longitude',
      },
      { slug: 'phone', name: T.attribute_phone, input_type: 'plain_text', role: 'telephone' },
      {
        slug: 'opening-hours',
        name: T.attribute_opening_hours,
        input_type: 'plain_text',
        role: 'opening_hours',
      },
      { slug: 'photo', name: T.attribute_photo, input_type: 'file', role: 'photos' },
      {
        slug: 'services',
        name: T.attribute_services,
        input_type: 'multiselect',
        values: [T.value_click_collect, T.value_tailoring, T.value_returns],
      },
    ],
  },
  faq: {
    slug: 'faq',
    name: T.type_faq,
    type: { is_routable: true, url_prefix: 'faq', structured_data_type: 'faq_page' },
    attributes: [
      { slug: 'faq-topic', name: T.attribute_faq_topic, input_type: 'dropdown', role: 'category' },
    ],
  },
  landing_page: {
    slug: 'landing-page',
    name: T.type_landing_page,
    type: { is_routable: true, url_prefix: '', structured_data_type: 'web_page' },
    attributes: [
      { slug: 'hero-image', name: T.attribute_hero_image, input_type: 'file', role: 'image' },
      { slug: 'hero-headline', name: T.attribute_hero_headline, input_type: 'plain_text' },
      { slug: 'hero-cta-label', name: T.attribute_hero_cta_label, input_type: 'plain_text' },
      { slug: 'hero-cta-link', name: T.attribute_hero_cta_link, input_type: 'plain_text' },
      { slug: 'campaign', name: T.attribute_campaign, input_type: 'dropdown' },
    ],
  },
};

/** Requested templates with their requirements, requirements first, each once. */
export function installOrder(templates: readonly Starter[]): Starter[] {
  const out: Starter[] = [];
  const visit = (template: Starter) => {
    if (out.includes(template)) return;
    for (const required of STARTERS[template].requires ?? []) visit(required);
    out.push(template);
  };
  for (const template of templates) visit(template);
  return out;
}

/** The starter specs, for tests and the dashboard preview. */
export const starterSpec = (template: Starter): Readonly<StarterSpec> => STARTERS[template];

type Deps = {
  reader: AttributeReader;
  handlers: OperationHandlers;
  texts: StarterTexts;
  createType: (input: CreateInput, context: OperationContext) => Promise<PageType>;
};

export function installStarterHandler(deps: Deps) {
  return (async (input, context) => {
    const environment = environmentOf(context);
    const language = context.request.acceptLanguage;
    const render = (message: MessageDescriptor | string) =>
      typeof message === 'string' ? Promise.resolve(message) : deps.texts.render(message, language);
    const out: InstallOutput = { created: [], skipped: [], attributes_created: [] };
    /** Page type ids by template, existing or installed now. */
    const typeIds = new Map<Starter, string>();

    for (const template of installOrder(input.templates)) {
      const spec = STARTERS[template];
      const existing = await db.execute<{ id: string }>(sql`select id from page_type
        where environment_id = ${environment.id} and slug = ${spec.slug} limit 1`);
      const existingId = existing.rows[0]?.id;
      if (existingId) {
        typeIds.set(template, existingId);
        if (input.templates.includes(template)) out.skipped.push({ template, reason: 'exists' });
        continue;
      }
      const prefix = spec.type.url_prefix;
      if (typeof prefix === 'string') {
        const taken = await db.execute(sql`select 1 from page_type
          where environment_id = ${environment.id} and is_routable and url_prefix = ${prefix} limit 1`);
        if (taken.rows.length > 0) {
          out.skipped.push({ template, reason: 'url_prefix_taken' });
          continue;
        }
      }
      // Attributes: reuse page_type ones of the same slug and input type, else create; any other
      // attribute of the slug skips the template before anything is written for it.
      const plan: { spec: AttributeSpec; ref?: string }[] = [];
      let conflict: string | undefined;
      for (const attribute of spec.attributes) {
        const found = await deps.reader.find(`slug:${attribute.slug}`, context);
        if (!found) plan.push({ spec: attribute });
        else if (
          found.attribute_type === 'page_type' &&
          found.input_type === attribute.input_type &&
          found.slug === attribute.slug
        ) {
          plan.push({ spec: attribute, ref: atr(found.id) });
        } else {
          conflict = attribute.slug;
          break;
        }
      }
      if (conflict !== undefined) {
        out.skipped.push({ template, reason: 'attribute_conflict', attribute: conflict });
        continue;
      }
      const missing = spec.attributes.some((attribute) =>
        (attribute.reference_starters ?? []).some((required) => !typeIds.has(required)),
      );
      if (missing) {
        out.skipped.push({ template, reason: 'requirement_skipped' });
        continue;
      }
      const assigned: string[] = [];
      const roles: Record<string, string> = {};
      for (const item of plan) {
        let ref = item.ref;
        if (ref === undefined) {
          ref = await createAttribute(deps, context, item.spec, typeIds, render);
          out.attributes_created.push(ref);
        }
        assigned.push(ref);
        if (item.spec.role) roles[item.spec.role] = ref;
      }
      const created = await deps.createType(
        {
          ...spec.type,
          name: await render(spec.name),
          slug: spec.slug,
          attributes: assigned.map((attribute_id) => ({ attribute_id })),
          role_attribute_map: roles,
        },
        context,
      );
      const id = decodePublicId('ptp', created.id);
      if (!id) throw new ApiError({ code: 'INTERNAL' });
      typeIds.set(template, id);
      out.created.push(created);
    }
    return out;
  }) satisfies OperationHandler<typeof pageTypeInstallStarter>;
}

/** F06 `attribute.create` of one starter attribute (attribute_type page_type); returns `atr_…`. */
async function createAttribute(
  deps: Deps,
  context: OperationContext,
  spec: AttributeSpec,
  typeIds: ReadonlyMap<Starter, string>,
  render: (message: MessageDescriptor | string) => Promise<string>,
): Promise<string> {
  const handler = deps.handlers.get(attributeCreate.name);
  if (!handler) throw new ApiError({ code: 'SERVICE_UNAVAILABLE' });
  const values = spec.values
    ? await Promise.all(spec.values.map(async (value) => ({ name: await render(value) })))
    : undefined;
  const referenceTypes = (spec.reference_starters ?? []).flatMap((starter) => {
    const id = typeIds.get(starter);
    return id ? [encodePublicId('ptp', id)] : [];
  });
  const input: AttributeCreateInput = {
    attribute_type: 'page_type',
    input_type: spec.input_type,
    name: await render(spec.name),
    slug: spec.slug,
    ...(spec.entity_type ? { entity_type: spec.entity_type } : {}),
    ...(referenceTypes.length > 0 ? { reference_type_ids: referenceTypes } : {}),
    ...(spec.unit_system ? { unit_system: spec.unit_system } : {}),
    ...(spec.unit ? { unit: spec.unit } : {}),
    ...(spec.input_config ? { input_config: spec.input_config } : {}),
    ...(values ? { values } : {}),
  };
  const created = (await handler(attributeCreate.input.parse(input), {
    ...context,
    operation: attributeCreate.name,
  })) as { id: string };
  return created.id;
}
