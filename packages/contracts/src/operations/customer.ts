// F14 §9.2 and §9.3 customers, addresses and notes (slice F14.1) and their events (§10.1).
// Handlers: apps/api/src/customers. Groups, sign-in, impersonation, merge, GDPR and the rest add
// their operations in later slices.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MAX_CUSTOMER_TAGS = 50;
export const MAX_CUSTOMER_ADDRESSES = 100;
export const MAX_CREATE_ADDRESSES = 10;
export const MAX_PINNED_NOTES = 3;
export const MAX_CUSTOMER_BULK = 100;
export const CUSTOMER_TAG_PATTERN = /^[a-z0-9][a-z0-9 _:-]{0,63}$/;

export const CUSTOMER_STATUS_VALUES = [
  'active',
  'disabled',
  'deleted',
  'merged',
  'erased',
] as const;
export const CUSTOMER_SOURCE_VALUES = [
  'storefront_signup',
  'checkout_guest',
  'admin',
  'import',
  'api',
  'social',
  'app',
  'merge',
] as const;
export const CUSTOMER_GENDER_VALUES = [
  'female',
  'male',
  'non_binary',
  'other',
  'prefer_not_to_say',
] as const;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `cus_…`, `email:<address>` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);

export const CustomerAddressSchema = z.object({
  id: z.string(),
  customer_id: z.string(),
  label: z.string().nullable(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  company_name: z.string().nullable(),
  street_address_1: z.string(),
  street_address_2: z.string().nullable(),
  city: z.string(),
  city_area: z.string().nullable(),
  postal_code: z.string().nullable(),
  country: z.string(),
  country_area: z.string().nullable(),
  phone: z.string().nullable(),
  vat_id: z.string().nullable(),
  validation_status: z.enum(['unvalidated', 'valid', 'invalid', 'overridden']),
  is_default_billing: z.boolean(),
  is_default_shipping: z.boolean(),
  last_used_at: z.iso.datetime().nullable(),
  metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type CustomerAddress = z.infer<typeof CustomerAddressSchema>;

const MoneyAmount = z.object({ amount: z.string(), currency: z.string().nullable() });

export const CustomerStatsSchema = z.object({
  orders_count: z.number().int(),
  ltv: MoneyAmount,
  aov: MoneyAmount,
  spend_by_currency: z.array(Json),
  first_order_at: z.iso.datetime().nullable(),
  last_order_at: z.iso.datetime().nullable(),
  returns_count: z.number().int(),
  refunded: MoneyAmount,
  rfm: z.object({
    recency: z.number().int().nullable(),
    frequency: z.number().int().nullable(),
    monetary: z.number().int().nullable(),
    segment: z.string().nullable(),
  }),
  refreshed_at: z.iso.datetime().nullable(),
});

export const CustomerSchema = z.object({
  id: z.string(),
  email: z.string(),
  is_email_confirmed: z.boolean(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  phone: z.string().nullable(),
  is_phone_confirmed: z.boolean(),
  locale: z.string().nullable(),
  birth_date: z.string().nullable(),
  gender: z.enum(CUSTOMER_GENDER_VALUES).nullable(),
  status: z.enum(CUSTOMER_STATUS_VALUES),
  disabled_reason: z.string().nullable(),
  is_guest_profile: z.boolean(),
  source: z.enum(CUSTOMER_SOURCE_VALUES),
  signup_channel_id: z.string().nullable(),
  customer_type_id: z.string().nullable(),
  default_billing_address: CustomerAddressSchema.nullable(),
  default_shipping_address: CustomerAddressSchema.nullable(),
  company_name: z.string().nullable(),
  vat_id: z.string().nullable(),
  vat_id_status: z.enum(['unvalidated', 'valid', 'invalid', 'unavailable']),
  note: z.string().nullable(),
  tags: z.array(z.string()),
  /** F14.7: the groups the customer is in now (`customer.group_membership_changed` announces changes). */
  groups: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })).optional(),
  external_reference: z.string().nullable(),
  last_login_at: z.iso.datetime().nullable(),
  stats: CustomerStatsSchema,
  merged_into: z.string().nullable(),
  deleted_at: z.iso.datetime().nullable(),
  erasure_scheduled_for: z.iso.datetime().nullable(),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Customer = z.infer<typeof CustomerSchema>;

export const CustomerNoteSchema = z.object({
  id: z.string(),
  customer_id: z.string(),
  body: z.string(),
  is_pinned: z.boolean(),
  order_id: z.string().nullable(),
  author: z.object({ type: z.string().nullable(), id: z.string().nullable() }),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type CustomerNote = z.infer<typeof CustomerNoteSchema>;

export const CustomerTimelineEntrySchema = z.object({
  id: z.string(),
  customer_id: z.string(),
  type: z.string(),
  occurred_at: z.iso.datetime(),
  actor: z.object({ type: z.string(), id: z.string().nullable() }),
  order_id: z.string().nullable(),
  related_customer_id: z.string().nullable(),
  data: Json,
});
export type CustomerTimelineEntry = z.infer<typeof CustomerTimelineEntrySchema>;

/** The address value object of 01 §5.1 as input. */
export const AddressInputSchema = z.object({
  first_name: Nullable(z.string().max(256)),
  last_name: Nullable(z.string().max(256)),
  company_name: Nullable(z.string().max(256)),
  street_address_1: z.string().min(1).max(256),
  street_address_2: Nullable(z.string().max(256)),
  city: z.string().min(1).max(256),
  city_area: Nullable(z.string().max(128)),
  postal_code: Nullable(z.string().max(20)),
  country: z.string().length(2),
  country_area: Nullable(z.string().max(128)),
  phone: Nullable(z.string().max(40)),
  vat_id: Nullable(z.string().max(32)),
  label: Nullable(z.string().max(64)),
});

const CreateAddressInput = AddressInputSchema.extend({
  set_default_billing: z.boolean().optional(),
  set_default_shipping: z.boolean().optional(),
});

const profileFields = {
  first_name: Nullable(z.string().max(256)),
  last_name: Nullable(z.string().max(256)),
  phone: Nullable(z.string().max(40)),
  locale: Nullable(z.string().min(2).max(35)),
  birth_date: Nullable(z.string().max(10)),
  gender: Nullable(z.enum(CUSTOMER_GENDER_VALUES)),
  company_name: Nullable(z.string().max(256)),
  vat_id: Nullable(z.string().max(40)),
  note: Nullable(z.string().max(2000)),
  tags: z.array(z.string().max(64)).max(MAX_CUSTOMER_TAGS).optional(),
  external_reference: Nullable(z.string().min(1).max(255)),
  signup_channel_id: Nullable(z.string().min(1).max(100)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

/** A list argument that a GET query string sends as one value (`a=x`) or repeated keys. */
const queryList = <T extends z.ZodType>(items: T, max: number) =>
  z.preprocess((value) => (typeof value === 'string' ? [value] : value), z.array(items).max(max));
/** The same for codes, which hold no comma: the clients send a list as `a,b`. */
const codeList = <T extends z.ZodType>(items: T, max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.split(',') : value),
    z.array(items).max(max),
  );
const CUSTOMER_FILTER_STATUS = codeList(z.enum(CUSTOMER_STATUS_VALUES), 5);

export const customerList = registry.define({
  name: 'customer.list',
  surface: 'admin',
  kind: 'list',
  title: 'List customers',
  summary:
    'Customers, newest first by default; deleted, merged and erased customers are left out unless `status` asks for them. Filter (predicate) by is_guest_profile, is_email_confirmed, orders_count, ltv_amount, aov_amount, last_order_at, first_order_at, created_at, last_login_at, locale, signup_channel_id, rfm_segment, source, company_name, vat_id and external_reference; `status`, `tags_any`, `tags_none`, `countries` (any address in these countries), `city`, `has_vat_id` and `no_order_since_days` are separate arguments. `search` matches email, name, phone, company and external reference; `@example.com` searches an email domain. Sort by email, name, created_at, last_order_at, orders_count, ltv or last_login_at.',
  input: listInput({
    status: CUSTOMER_FILTER_STATUS.optional(),
    tags_any: queryList(z.string().max(64), MAX_CUSTOMER_TAGS).optional(),
    tags_none: queryList(z.string().max(64), MAX_CUSTOMER_TAGS).optional(),
    countries: codeList(z.string().length(2), 50).optional(),
    city: z.string().min(1).max(256).optional(),
    has_vat_id: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .optional(),
    no_order_since_days: z.coerce.number().int().min(1).max(3650).optional(),
  }),
  output: listOutput(CustomerSchema),
  permissions: ['customers:read'],
  bulk: true,
});

export const customerGet = registry.define({
  name: 'customer.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a customer',
  summary:
    'One customer by id, `email:<address>` or `ext:<external_reference>`. A merged customer is returned with `merged_into` set.',
  input: z.object({ id: Reference }),
  output: CustomerSchema,
  permissions: ['customers:read'],
});

export const customerCreate = registry.define({
  name: 'customer.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a customer',
  summary:
    'Adds a customer (source `admin` or `api`). Email must be unique among active and disabled customers; up to 10 addresses can be added with it. Static group membership and the invitation email arrive with the groups and sign-in slices.',
  input: z.object({
    email: z.string().min(3).max(320),
    ...profileFields,
    addresses: z.array(CreateAddressInput).max(MAX_CREATE_ADDRESSES).optional(),
  }),
  output: CustomerSchema,
  permissions: ['customers:write'],
});

export const customerUpdate = registry.define({
  name: 'customer.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a customer',
  summary:
    'Changes profile fields. Setting `tags` replaces the tag list. Only active and disabled customers can be edited. A changed email also emits customer.email_changed.',
  input: z.object({
    id: Reference,
    email: z.string().min(3).max(320).optional(),
    ...profileFields,
  }),
  output: CustomerSchema,
  permissions: ['customers:write'],
});

export const customerBulkUpdate = registry.define({
  name: 'customer.bulk_update',
  surface: 'admin',
  kind: 'action',
  title: 'Update customers in bulk',
  summary:
    'Up to 100 customers: add or remove tags, set the locale, merge metadata. Failures are reported per customer.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_CUSTOMER_BULK),
    add_tags: z.array(z.string().max(64)).max(MAX_CUSTOMER_TAGS).optional(),
    remove_tags: z.array(z.string().max(64)).max(MAX_CUSTOMER_TAGS).optional(),
    locale: z.string().min(2).max(35).optional(),
    metadata: Json.optional(),
  }),
  output: z.object({
    updated: z.number().int(),
    errors: z.array(z.object({ id: z.string(), code: z.string(), message: z.string() })),
  }),
  permissions: ['customers:write'],
  bulk: true,
  idempotent: true,
});

export const customerDisable = registry.define({
  name: 'customer.disable',
  surface: 'admin',
  kind: 'action',
  title: 'Disable a customer',
  summary:
    'Disables an active customer; a reason is required. A disabled customer cannot sign in or check out as that account; orders, reviews and wishlists stay.',
  input: z.object({ id: Reference, reason: z.string().min(1).max(500) }),
  output: CustomerSchema,
  permissions: ['customers:write'],
});

export const customerEnable = registry.define({
  name: 'customer.enable',
  surface: 'admin',
  kind: 'action',
  title: 'Enable a customer',
  summary: 'Re-enables a disabled customer.',
  input: z.object({ id: Reference }),
  output: CustomerSchema,
  permissions: ['customers:write'],
});

export const customerBulkSetStatus = registry.define({
  name: 'customer.bulk_set_status',
  surface: 'admin',
  kind: 'action',
  title: 'Disable or enable customers in bulk',
  summary: 'Up to 100 customers become active or disabled (a reason is required to disable).',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_CUSTOMER_BULK),
    status: z.enum(['active', 'disabled']),
    reason: z.string().min(1).max(500).optional(),
  }),
  output: z.object({
    updated: z.number().int(),
    errors: z.array(z.object({ id: z.string(), code: z.string(), message: z.string() })),
  }),
  permissions: ['customers:write'],
  bulk: true,
  idempotent: true,
});

export const customerDelete = registry.define({
  name: 'customer.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a customer',
  summary:
    'Soft-deletes an active or disabled customer: status `deleted`, email freed for reuse, personal data erased after `erase_after_days` (0 to 90) unless restored first. Orders keep their snapshots.',
  input: z.object({ id: Reference, erase_after_days: z.number().int().min(0).max(90).optional() }),
  output: CustomerSchema,
  permissions: ['customers:delete'],
  destructive: true,
});

export const customerBulkDelete = registry.define({
  name: 'customer.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete customers in bulk',
  summary: 'Soft-deletes up to 100 customers. Failures are reported per customer.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_CUSTOMER_BULK),
    erase_after_days: z.number().int().min(0).max(90).optional(),
  }),
  output: z.object({
    deleted: z.number().int(),
    errors: z.array(z.object({ id: z.string(), code: z.string(), message: z.string() })),
  }),
  permissions: ['customers:delete'],
  destructive: true,
  bulk: true,
});

export const customerRestore = registry.define({
  name: 'customer.restore',
  surface: 'admin',
  kind: 'action',
  title: 'Restore a deleted customer',
  summary:
    'Brings a deleted customer back to active while the erasure has not run. Fails with UNIQUE when another customer has taken the email since.',
  input: z.object({ id: Reference }),
  output: CustomerSchema,
  permissions: ['customers:delete'],
});

export const customerMetadataUpdate = registry.define({
  name: 'customer.metadata_update',
  surface: 'admin',
  kind: 'action',
  title: 'Update customer metadata',
  summary:
    'Sets and deletes keys of the public and private metadata (`null` deletes a key). Limits: 50 keys, 8 KB each object.',
  input: z.object({
    id: Reference,
    metadata: Json.optional(),
    private_metadata: Json.optional(),
  }),
  output: CustomerSchema,
  permissions: ['customers:write'],
  idempotent: true,
});

export const customerTimeline = registry.define({
  name: 'customer.timeline',
  surface: 'admin',
  kind: 'list',
  title: 'Customer timeline',
  summary:
    'The business history of a customer (account, address, note, tag and status events), newest first.',
  input: listInput({
    id: Reference,
    types: queryList(z.string().max(64), 60).optional(),
  }),
  output: listOutput(CustomerTimelineEntrySchema),
  permissions: ['customers:read'],
  http: { method: 'GET', path: '/customer/{id}/timeline' },
});

// ---------------------------------------------------------------------------------------------
// Addresses

export const customerAddressList = registry.define({
  name: 'customer.address_list',
  surface: 'admin',
  kind: 'list',
  title: 'List the addresses of a customer',
  summary: 'The address book of a customer, defaults first, then by creation.',
  input: listInput({ customer_id: Reference }),
  output: listOutput(CustomerAddressSchema),
  permissions: ['customers:read'],
  http: { method: 'GET', path: '/customer/{customer_id}/addresses' },
});

export const customerAddressCreate = registry.define({
  name: 'customer.address_create',
  surface: 'admin',
  kind: 'create',
  title: 'Add an address to a customer',
  summary:
    'Adds an address (at most 100 per customer). An address equal to an existing one (same normalized fields) is not added twice: the existing address is returned. `set_default_billing` / `set_default_shipping` make it the default.',
  input: z.object({
    customer_id: Reference,
    ...CreateAddressInput.shape,
  }),
  output: CustomerAddressSchema,
  permissions: ['customers:write'],
  http: { method: 'POST', path: '/customer/{customer_id}/addresses' },
});

export const customerAddressUpdate = registry.define({
  name: 'customer.address_update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a customer address',
  summary: 'Changes fields of an address.',
  input: z.object({
    id: z.string().min(1).max(100),
    label: Nullable(z.string().max(64)),
    first_name: Nullable(z.string().max(256)),
    last_name: Nullable(z.string().max(256)),
    company_name: Nullable(z.string().max(256)),
    street_address_1: z.string().min(1).max(256).optional(),
    street_address_2: Nullable(z.string().max(256)),
    city: z.string().min(1).max(256).optional(),
    city_area: Nullable(z.string().max(128)),
    postal_code: Nullable(z.string().max(20)),
    country: z.string().length(2).optional(),
    country_area: Nullable(z.string().max(128)),
    phone: Nullable(z.string().max(40)),
    vat_id: Nullable(z.string().max(32)),
  }),
  output: CustomerAddressSchema,
  permissions: ['customers:write'],
  http: { method: 'PATCH', path: '/customer-address/{id}' },
});

export const customerAddressDelete = registry.define({
  name: 'customer.address_delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a customer address',
  summary: 'Deletes an address; a default pointer to it is cleared.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['customers:write'],
  destructive: true,
  http: { method: 'DELETE', path: '/customer-address/{id}' },
});

export const customerAddressSetDefault = registry.define({
  name: 'customer.address_set_default',
  surface: 'admin',
  kind: 'action',
  title: 'Set a default address',
  summary: 'Makes an address of the customer its default billing or shipping address.',
  input: z.object({
    customer_id: Reference,
    address_id: z.string().min(1).max(100),
    type: z.enum(['billing', 'shipping']),
  }),
  output: CustomerSchema,
  permissions: ['customers:write'],
  idempotent: true,
  http: { method: 'POST', path: '/customer/{customer_id}/default-address' },
});

// ---------------------------------------------------------------------------------------------
// Notes

export const customerNoteList = registry.define({
  name: 'customer.note_list',
  surface: 'admin',
  kind: 'list',
  title: 'List the notes of a customer',
  summary: 'Staff notes of a customer: pinned first, then newest first.',
  input: listInput({ customer_id: Reference }),
  output: listOutput(CustomerNoteSchema),
  permissions: ['customers:read'],
  http: { method: 'GET', path: '/customer/{customer_id}/notes' },
});

export const customerNoteCreate = registry.define({
  name: 'customer.note_create',
  surface: 'admin',
  kind: 'create',
  title: 'Add a note to a customer',
  summary: 'A staff note of 1 to 5000 characters. At most 3 notes of a customer can be pinned.',
  input: z.object({
    customer_id: Reference,
    body: z.string().min(1).max(5000),
    is_pinned: z.boolean().optional(),
    order_id: Nullable(z.string().min(1).max(100)),
  }),
  output: CustomerNoteSchema,
  permissions: ['customers:write'],
  http: { method: 'POST', path: '/customer/{customer_id}/notes' },
});

export const customerNoteUpdate = registry.define({
  name: 'customer.note_update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a customer note',
  summary:
    'Edits the text or the pin of a note. Only the author can edit; `customers:delete` also covers notes of others.',
  input: z.object({
    id: z.string().min(1).max(100),
    body: z.string().min(1).max(5000).optional(),
    is_pinned: z.boolean().optional(),
  }),
  output: CustomerNoteSchema,
  permissions: ['customers:write'],
  http: { method: 'PATCH', path: '/customer-note/{id}' },
});

export const customerNoteDelete = registry.define({
  name: 'customer.note_delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a customer note',
  summary:
    'Deletes a note (kept for the audit trail). Notes of other staff need `customers:delete`.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['customers:write'],
  destructive: true,
  http: { method: 'DELETE', path: '/customer-note/{id}' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1). `customer.*` snapshots exclude stats and private metadata.

export const CustomerEventSchema = CustomerSchema.omit({
  private_metadata: true,
  stats: true,
  groups: true,
});

const SAMPLE_ADDRESS = null;
const SAMPLE_CUSTOMER = {
  id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
  email: 'anna.kowalska@example.com',
  is_email_confirmed: true,
  first_name: 'Anna',
  last_name: 'Kowalska',
  phone: '+48601234567',
  is_phone_confirmed: false,
  locale: 'pl',
  birth_date: null,
  gender: null,
  status: 'active' as const,
  disabled_reason: null,
  is_guest_profile: false,
  source: 'admin' as const,
  signup_channel_id: null,
  customer_type_id: null,
  default_billing_address: SAMPLE_ADDRESS,
  default_shipping_address: SAMPLE_ADDRESS,
  company_name: null,
  vat_id: null,
  vat_id_status: 'unvalidated' as const,
  note: null,
  tags: ['vip'],
  external_reference: null,
  last_login_at: null,
  merged_into: null,
  deleted_at: null,
  erasure_scheduled_for: null,
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

const customerEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F14',
    subjectType: 'customer',
    description,
    data: CustomerEventSchema,
    sample: SAMPLE_CUSTOMER,
    requiredPermission: 'customers:read',
    containsPii: true,
  });

export const customerCreated = customerEvent(
  'customer.created',
  'A customer was created (admin, API, import, storefront sign-up or guest profile).',
);
export const customerUpdated = customerEvent(
  'customer.updated',
  'A customer profile field changed; `changes` lists the old and new values.',
);
export const customerRestored = customerEvent(
  'customer.restored',
  'A deleted customer was restored.',
);
export const customerEmailChanged = eventRegistry.define({
  type: 'customer.email_changed',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'Staff changed the email of a customer.',
  data: z.object({
    customer_id: z.string(),
    previous_email: z.string(),
    new_email: z.string(),
  }),
  sample: {
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    previous_email: 'anna@example.com',
    new_email: 'anna.kowalska@example.com',
  },
  requiredPermission: 'customers:read',
  containsPii: true,
});
export const customerDeleted = eventRegistry.define({
  type: 'customer.deleted',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'A customer was soft-deleted; the erasure is scheduled.',
  data: z.object({
    id: z.string(),
    email: z.string(),
    erasure_scheduled_for: z.iso.datetime().nullable(),
    /** Set when F14 has erased the personal data; modules then erase theirs (F19 §8.1.5). */
    erased: z.literal(true).optional(),
  }),
  sample: {
    id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    email: 'anna.kowalska@example.com',
    erasure_scheduled_for: '2026-12-30T10:00:00.000Z',
  },
  requiredPermission: 'customers:read',
  containsPii: true,
});
const statusEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F14',
    subjectType: 'customer',
    description,
    data: z.object({ id: z.string(), reason: z.string().nullable() }),
    sample: { id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE', reason: null },
    requiredPermission: 'customers:read',
  });
export const customerDisabled = statusEvent('customer.disabled', 'A customer was disabled.');
export const customerEnabled = statusEvent('customer.enabled', 'A customer was enabled again.');
export const customerMetadataUpdated = eventRegistry.define({
  type: 'customer.metadata_updated',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'Only the metadata of a customer changed.',
  data: z.object({
    id: z.string(),
    metadata: Json,
    private_metadata_keys_changed: z.array(z.string()),
  }),
  sample: {
    id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    metadata: { crm_status: 'lead' },
    private_metadata_keys_changed: [],
  },
  requiredPermission: 'customers:read',
});

const AddressEventSchema = CustomerAddressSchema;
const SAMPLE_CUSTOMER_ADDRESS = {
  id: 'adr_2KqX7mQ2nWc9RtYb1KzLpE',
  customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
  label: 'Home',
  first_name: 'Anna',
  last_name: 'Kowalska',
  company_name: null,
  street_address_1: 'Kralja Petra I 12',
  street_address_2: null,
  city: 'Banja Luka',
  city_area: null,
  postal_code: '78000',
  country: 'BA',
  country_area: null,
  phone: null,
  vat_id: null,
  validation_status: 'unvalidated' as const,
  is_default_billing: false,
  is_default_shipping: true,
  last_used_at: null,
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};
const addressEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F14',
    subjectType: 'customer_address',
    description,
    data: AddressEventSchema,
    sample: SAMPLE_CUSTOMER_ADDRESS,
    requiredPermission: 'customers:read',
    containsPii: true,
  });
export const customerAddressCreated = addressEvent(
  'customer.address.created',
  'An address was added to a customer.',
);
export const customerAddressUpdated = addressEvent(
  'customer.address.updated',
  'An address of a customer changed.',
);
export const customerAddressDeleted = addressEvent(
  'customer.address.deleted',
  'An address of a customer was deleted.',
);

const NoteEventSchema = z.object({
  customer_id: z.string(),
  note_id: z.string(),
  author: z.object({ type: z.string().nullable(), id: z.string().nullable() }),
  body: z.string().optional(),
});
const noteEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F14',
    subjectType: 'customer_note',
    description,
    data: NoteEventSchema,
    sample: {
      customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
      note_id: 'cnt_2KqX7mQ2nWc9RtYb1KzLpE',
      author: { type: 'user', id: null },
      body: 'Prefers delivery in the afternoon.',
    },
    requiredPermission: 'customers:read',
    containsPii: true,
    webhookSubscribable: false,
  });
export const customerNoteCreated = noteEvent('customer.note.created', 'A staff note was added.');
export const customerNoteUpdated = noteEvent('customer.note.updated', 'A staff note changed.');
export const customerNoteDeleted = noteEvent('customer.note.deleted', 'A staff note was deleted.');
