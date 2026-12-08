// F14 §9.6 storefront account self-service (slice F14.5): the signed-in shopper's profile,
// address book, order history, sessions and account deletion. Every operation needs the
// X-Customer-Token; names that would collide with the admin operations of the same resource use
// the `storefront_customer` resource. Handlers: apps/api/src/customers/account.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { CustomerSessionSchema, StorefrontCustomerSchema } from './customer-auth.js';
import { AddressInputSchema, CUSTOMER_GENDER_VALUES, CustomerAddressSchema } from './customer.js';
import { registry } from './registry.js';

const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Id = z.string().min(1).max(100);
const Password = z.string().min(1).max(4096);
const OneTimeToken = z.string().min(16).max(200);

export const StorefrontMeSchema = StorefrontCustomerSchema.extend({
  /** Groups with `is_storefront_visible`. */
  groups: z.array(z.object({ slug: z.string(), name: z.string() })),
  sign_in_methods: z.object({ password: z.boolean() }),
  /** Set while staff view the account (F14.8). */
  impersonation: z.object({ expires_at: z.iso.datetime() }).nullable(),
});

export const customerMe = registry.define({
  name: 'customer.me',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get my account',
  summary:
    'The signed-in shopper (X-Customer-Token): profile, default addresses, visible groups and sign-in methods.',
  input: z.object({}),
  output: StorefrontMeSchema,
  permissions: [],
  http: { method: 'GET', path: '/customer/me' },
});

export const customerMeUpdate = registry.define({
  name: 'customer.me_update',
  surface: 'storefront',
  kind: 'action',
  title: 'Update my profile',
  summary:
    'Changes name, phone (unconfirmed again after a change), language, birth date, gender, company and VAT ID of the signed-in shopper.',
  input: z.object({
    first_name: Nullable(z.string().max(256)),
    last_name: Nullable(z.string().max(256)),
    phone: Nullable(z.string().max(40)),
    locale: Nullable(z.string().min(2).max(35)),
    birth_date: Nullable(z.string().max(10)),
    gender: Nullable(z.enum(CUSTOMER_GENDER_VALUES)),
    company_name: Nullable(z.string().max(256)),
    vat_id: Nullable(z.string().max(40)),
  }),
  output: StorefrontMeSchema,
  permissions: [],
});

export const storefrontCustomerAddressList = registry.define({
  name: 'storefront_customer.address_list',
  surface: 'storefront',
  kind: 'read_action',
  title: 'List my addresses',
  summary: "The signed-in shopper's address book, defaults first.",
  input: z.object({}),
  output: z.object({ items: z.array(CustomerAddressSchema) }),
  permissions: [],
  http: { method: 'GET', path: '/customer/me/addresses' },
});

export const storefrontCustomerAddressCreate = registry.define({
  name: 'storefront_customer.address_create',
  surface: 'storefront',
  kind: 'create',
  title: 'Add an address',
  summary:
    'Adds an address to the signed-in shopper (at most 100); an equal address is returned instead of a copy.',
  input: AddressInputSchema.extend({
    set_default_billing: z.boolean().optional(),
    set_default_shipping: z.boolean().optional(),
  }),
  output: CustomerAddressSchema,
  permissions: [],
  http: { method: 'POST', path: '/customer/me/addresses' },
});

export const storefrontCustomerAddressUpdate = registry.define({
  name: 'storefront_customer.address_update',
  surface: 'storefront',
  kind: 'update',
  title: 'Update an address',
  summary: 'Changes one of the signed-in shopper’s addresses.',
  input: AddressInputSchema.partial().extend({ id: Id }),
  output: CustomerAddressSchema,
  permissions: [],
  http: { method: 'PATCH', path: '/customer/me/addresses/{id}' },
});

export const storefrontCustomerAddressDelete = registry.define({
  name: 'storefront_customer.address_delete',
  surface: 'storefront',
  kind: 'delete',
  title: 'Delete an address',
  summary: 'Deletes one of the signed-in shopper’s addresses.',
  input: z.object({ id: Id }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: [],
  http: { method: 'DELETE', path: '/customer/me/addresses/{id}' },
});

export const storefrontCustomerAddressSetDefault = registry.define({
  name: 'storefront_customer.address_set_default',
  surface: 'storefront',
  kind: 'action',
  title: 'Set a default address',
  summary:
    'Makes one of the signed-in shopper’s addresses the default billing or shipping address.',
  input: z.object({ address_id: Id, type: z.enum(['billing', 'shipping']) }),
  output: StorefrontMeSchema,
  permissions: [],
  idempotent: true,
  http: { method: 'POST', path: '/customer/me/default-address' },
});

export const CustomerOrderSummarySchema = z.object({
  id: z.string(),
  currency: z.string(),
  total: z.string(),
  refunded: z.string(),
  placed_at: z.iso.datetime(),
});

export const customerOrdersList = registry.define({
  name: 'customer.orders_list',
  surface: 'storefront',
  kind: 'list',
  title: 'List my orders',
  summary:
    'The signed-in shopper’s orders, newest first, including the orders of a claimed guest profile. Until F18 the summary carries id, currency, total, refunded and placed_at.',
  input: listInput(),
  output: listOutput(CustomerOrderSummarySchema),
  permissions: [],
  http: { method: 'GET', path: '/customer/me/orders' },
});

export const storefrontCustomerSessionsList = registry.define({
  name: 'storefront_customer.sessions_list',
  surface: 'storefront',
  kind: 'read_action',
  title: 'List my sessions',
  summary: 'The signed-in shopper’s active sessions; `current` marks the one making the request.',
  input: z.object({}),
  output: z.object({
    items: z.array(CustomerSessionSchema.extend({ current: z.boolean() })),
  }),
  permissions: [],
  http: { method: 'GET', path: '/customer/me/sessions' },
});

export const storefrontCustomerSessionRevoke = registry.define({
  name: 'storefront_customer.session_revoke',
  surface: 'storefront',
  kind: 'action',
  title: 'Sign out a session',
  summary: 'Ends one of the signed-in shopper’s sessions (`cses_…`), for example a lost device.',
  input: z.object({ session_id: Id }),
  output: z.object({ revoked: z.number().int() }),
  permissions: [],
  idempotent: true,
  http: { method: 'POST', path: '/customer/me/sessions/revoke' },
});

export const customerDeletionRequest = registry.define({
  name: 'customer.deletion_request',
  surface: 'storefront',
  kind: 'action',
  title: 'Request account deletion',
  summary:
    'Needs the X-Customer-Token and the password. A confirmation link goes out (customer.deletion_requested); nothing is deleted until it is confirmed.',
  input: z.object({
    password: Password,
    channel: z.string().min(1).max(100),
    redirect_url: z.string().min(1).max(2048).optional(),
  }),
  output: z.object({ accepted: z.literal(true) }),
  permissions: [],
});

export const customerDeletionConfirm = registry.define({
  name: 'customer.deletion_confirm',
  surface: 'storefront',
  kind: 'action',
  title: 'Confirm account deletion',
  summary:
    'Consumes the deletion token: the account is deleted, every session ends and the erasure of the personal data is scheduled after the grace period (`account_deletion_grace_days`). Staff can restore the account until then.',
  input: z.object({ token: OneTimeToken }),
  output: z.object({ deleted: z.literal(true), erasure_scheduled_for: z.iso.datetime() }),
  permissions: [],
});

export const customerDeletionRequested = eventRegistry.define({
  type: 'customer.deletion_requested',
  emitterModule: 'F14',
  subjectType: 'customer',
  description:
    'A shopper asked to delete the account. F19 sends the confirmation link; carries the one-time token.',
  data: z.object({
    customer_id: z.string(),
    token: z.string(),
    confirm_url: z.string().nullable(),
  }),
  sample: {
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    token: 'Q2xJ3sample',
    confirm_url: 'https://shop.example.com/account/delete/confirm?token=Q2xJ3sample',
  },
  requiredPermission: 'customers:write',
  sensitive: true,
});
