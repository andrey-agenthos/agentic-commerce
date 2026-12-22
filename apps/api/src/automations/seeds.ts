import type { PropertiesSchema } from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';

// F19 §8.2.5 standard behavioural events, §8.2.6 projected domain events and the seeded `tags`
// attribute (BR-F19-05). Seeded once per environment with the automation settings row; the
// display names are editable data, derived from the event name.

type Property = PropertiesSchema['properties'][string];
const id = (prefix: string, required = false): Property => ({
  type: 'id',
  id_prefix: prefix,
  ...(required ? { required: true } : {}),
});
const str = (required = false): Property => ({ type: 'string', ...(required ? { required } : {}) });
const num = (required = false): Property => ({ type: 'number', ...(required ? { required } : {}) });
const choice = (values: string[], required = false): Property => ({
  type: 'enum',
  values,
  ...(required ? { required } : {}),
});
const money: Property = { type: 'money' };

type Standard = {
  name: string;
  kind: 'behavioural' | 'page';
  properties: Record<string, Property>;
};

export const STANDARD_EVENTS: readonly Standard[] = [
  {
    name: 'page_viewed',
    kind: 'page',
    properties: {
      path: str(true),
      url: str(),
      title: str(),
      referrer: str(),
      page_type: choice([
        'home',
        'category',
        'product',
        'search',
        'cart',
        'checkout',
        'account',
        'content',
      ]),
    },
  },
  {
    name: 'product_viewed',
    kind: 'behavioural',
    properties: {
      product_id: id('prd', true),
      variant_id: id('var'),
      price: money,
      category_id: id('cat'),
      brand_id: id('brd'),
      list_id: str(),
    },
  },
  {
    name: 'product_list_viewed',
    kind: 'behavioural',
    properties: {
      list_type: choice(['category', 'collection', 'search', 'brand', 'recommendation'], true),
      list_id: str(),
      product_ids: { type: 'string_list' },
    },
  },
  {
    name: 'search_performed',
    kind: 'behavioural',
    properties: { query: str(true), results_count: num() },
  },
  {
    name: 'added_to_cart',
    kind: 'behavioural',
    properties: {
      variant_id: id('var', true),
      quantity: num(true),
      checkout_id: id('chk'),
      price: money,
      product_id: id('prd'),
    },
  },
  {
    name: 'removed_from_cart',
    kind: 'behavioural',
    properties: { variant_id: id('var', true), quantity: num(true), checkout_id: id('chk') },
  },
  {
    name: 'checkout_started',
    kind: 'behavioural',
    properties: { checkout_id: id('chk', true), total: money },
  },
  {
    name: 'checkout_step_completed',
    kind: 'behavioural',
    properties: {
      checkout_id: id('chk', true),
      step: choice(['contact', 'shipping', 'delivery', 'payment'], true),
    },
  },
  {
    name: 'wishlist_added',
    kind: 'behavioural',
    properties: { product_id: id('prd', true), variant_id: id('var') },
  },
  {
    name: 'recommendation_clicked',
    kind: 'behavioural',
    properties: { placement_key: str(true), product_id: id('prd', true), position: num() },
  },
  {
    name: 'newsletter_form_submitted',
    kind: 'behavioural',
    properties: { form_id: str(true), email: { type: 'string', is_pii: true } },
  },
  {
    name: 'survey_responded',
    kind: 'behavioural',
    properties: {
      survey_key: str(true),
      score: num(true),
      comment: { type: 'string', is_pii: true },
      order_id: id('ord'),
    },
  },
  { name: 'push_opened', kind: 'behavioural', properties: { message_id: str(true) } },
  { name: 'referral_link_clicked', kind: 'behavioural', properties: { code: str(true) } },
];

/** §8.2.6: domain events projected into the timeline (the projector lands in F19.3). */
export const DOMAIN_PROJECTIONS: readonly string[] = [
  'customer.created',
  'customer.signed_in',
  'customer.group_membership_changed',
  'wishlist.item_added',
  'wishlist.item_removed',
  'review.submitted',
  'review.published',
  'checkout.created',
  'checkout.updated',
  'checkout.email_captured',
  'checkout.abandoned',
  'checkout.completed',
  'payment.transaction.authorized',
  'payment.transaction.charged',
  'payment.transaction.failed',
  'payment.transaction.refunded',
  'payment.transaction.canceled',
  'order.created',
  'order.confirmed',
  'order.paid',
  'order.cancelled',
  'order.refunded',
  'order.fulfilled',
  'order.fulfillment.created',
  'order.fulfillment.shipped',
  'order.fulfillment.delivered',
  'order.return.requested',
  'order.return.approved',
  'order.return.received',
  'order.return.completed',
  'voucher.code_redeemed',
  'gift_card.issued',
  'gift_card.used',
  'gift_card.balance_changed',
  'gift_card.expiring',
  'segment.entered',
  'segment.exited',
  'journey.enrolled',
  'journey.exited',
  'journey.converted',
];

/** `order.fulfillment.shipped` → `Order fulfillment shipped`. */
export function displayNameOf(name: string): string {
  const words = name.replace(/[._]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Seeds the standard definitions of the current environment; existing rows are left alone. */
export async function seedDefinitions(environmentId: string): Promise<void> {
  const rows = [
    ...STANDARD_EVENTS.map((event) => ({
      environment_id: environmentId,
      name: event.name,
      kind: event.kind,
      display_name: displayNameOf(event.name),
      is_system: true,
      properties_schema: { properties: event.properties, additional_properties: true },
      enforcement: 'warn' as const,
      allowed_sources: ['storefront', 'server', 'import'],
      created_by_type: 'system' as const,
    })),
    ...DOMAIN_PROJECTIONS.map((name) => ({
      environment_id: environmentId,
      name,
      kind: 'domain_projection' as const,
      display_name: displayNameOf(name),
      is_system: true,
      properties_schema: { properties: {}, additional_properties: true },
      enforcement: 'none' as const,
      allowed_sources: ['server'],
      created_by_type: 'system' as const,
    })),
  ];
  await db.insert(schema.eventDefinition).values(rows).onConflictDoNothing();
  await db
    .insert(schema.customerAttributeDefinition)
    .values({
      environment_id: environmentId,
      key: 'tags',
      label: displayNameOf('tags'),
      data_type: 'string_list',
      created_by_type: 'system',
    })
    .onConflictDoNothing();
}

const DAY_S = 24 * 3600;
/** §5.27 seeded caps. */
const SEEDED_CAPS = [
  { name: 'Email: max 4 / 7 days', channel: 'email', max_messages: 4, window_seconds: 7 * DAY_S },
  { name: 'SMS: max 2 / 7 days', channel: 'sms', max_messages: 2, window_seconds: 7 * DAY_S },
  { name: 'Push: max 1 / day', channel: 'push', max_messages: 1, window_seconds: DAY_S },
] as const;

/**
 * BR-F19-163: a new environment starts with the email cap switched on; SMS and push, and every
 * cap of an environment that existed before, start switched off.
 */
export async function seedFrequencyCaps(
  environmentId: string,
  options: { emailActive: boolean },
): Promise<void> {
  await db.insert(schema.frequencyCapPolicy).values(
    SEEDED_CAPS.map((cap) => ({
      ...cap,
      environment_id: environmentId,
      is_active: options.emailActive && cap.channel === 'email',
      created_by_type: 'system' as const,
    })),
  );
  await db
    .update(schema.automationSettings)
    .set({
      metadata: sql`${schema.automationSettings.metadata} || '{"frequency_caps_seeded": true}'::jsonb`,
    })
    .where(eq(schema.automationSettings.environment_id, environmentId));
}
