// F14 §5.11, §9.3, §9.6 data requests (slice F14.10): the export and the erasure of one person's
// data across modules, asked for by staff, an API client or the signed-in shopper.
// Handlers: apps/api/src/customers/privacy.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const GDPR_REQUEST_TYPE_VALUES = ['export', 'erasure'] as const;
export const GDPR_REQUEST_STATUS_VALUES = [
  'pending',
  'scheduled',
  'processing',
  'completed',
  'failed',
  'cancelled',
  'rejected',
] as const;
export const GDPR_REQUEST_SOURCE_VALUES = ['customer', 'staff', 'api'] as const;
export const GDPR_RETAINED_REASON_VALUES = ['accounting', 'consent_proof'] as const;

const Id = z.string().min(1).max(100);
/** `cus_…`, `email:<address>` or `ext:<external_reference>`. */
const CustomerReference = z.string().min(1).max(300);

export const GdprSectionSchema = z.object({
  /** For example `orders` or `consents`; the folder of the section in an export file. */
  section: z.string(),
  /** The module that owns the data, for example `F18`. */
  module: z.string(),
  status: z.enum(['completed', 'failed']),
  /** Records exported, or erased and anonymized. */
  records: z.number().int(),
  /** Records that stay, and why. */
  retained: z.number().int(),
  retained_reason: z.enum(GDPR_RETAINED_REASON_VALUES).nullable(),
});

export const GdprRequestSchema = z.object({
  id: z.string(),
  type: z.enum(GDPR_REQUEST_TYPE_VALUES),
  status: z.enum(GDPR_REQUEST_STATUS_VALUES),
  source: z.enum(GDPR_REQUEST_SOURCE_VALUES),
  customer_id: z.string().nullable(),
  /** Null once an erasure completed. */
  subject_email: z.string().nullable(),
  /** SHA-256 of the lower-case email, kept after an erasure as the proof. */
  subject_email_hash: z.string().nullable(),
  legal_basis_note: z.string().nullable(),
  scheduled_for: z.iso.datetime().nullable(),
  /** A due erasure that waits because the person still has open orders. */
  is_waiting_for_orders: z.boolean(),
  started_at: z.iso.datetime().nullable(),
  completed_at: z.iso.datetime().nullable(),
  sections: z.array(GdprSectionSchema),
  /** The export file can still be downloaded. */
  is_downloadable: z.boolean(),
  export_expires_at: z.iso.datetime().nullable(),
  download_count: z.number().int(),
  failure_reason: z.string().nullable(),
  rejection_reason: z.string().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type GdprRequest = z.infer<typeof GdprRequestSchema>;

export const gdprRequestList = registry.define({
  name: 'gdpr_request.list',
  surface: 'admin',
  kind: 'list',
  title: 'List data requests',
  summary:
    'Exports and erasures of personal data, newest first. Filter by type, status, source, customer_id, scheduled_for, completed_at and created_at; `search` matches the email of the person. Sort by created_at, scheduled_for or completed_at.',
  input: listInput(),
  output: listOutput(GdprRequestSchema),
  permissions: ['customers:read'],
});

export const gdprRequestGet = registry.define({
  name: 'gdpr_request.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a data request',
  summary: 'One data request with the progress of every section.',
  input: z.object({ id: Id }),
  output: GdprRequestSchema,
  permissions: ['customers:read'],
});

export const gdprRequestCreate = registry.define({
  name: 'gdpr_request.create',
  surface: 'admin',
  kind: 'create',
  title: 'Request an export or an erasure',
  summary:
    'Exports (needs `customers:export`) or erases (needs `customers:erase`) the data of a customer, or of a guest by `subject_email`. `legal_basis_note` says why, for example the ticket. An erasure deletes the customer at once and runs after the grace period (`account_deletion_grace_days`), or within a minute with `immediate`; on a request that already waits, `immediate` runs it now. It is refused with ACTIVE_ORDERS while the person has open orders, unless `force`. `erase_review_content` also removes the text of their reviews. Irreversible once it ran.',
  input: z.object({
    type: z.enum(GDPR_REQUEST_TYPE_VALUES),
    customer_id: CustomerReference.optional(),
    subject_email: z.string().max(254).optional(),
    legal_basis_note: z.string().trim().min(1).max(2000),
    immediate: z.boolean().optional(),
    force: z.boolean().optional(),
    erase_review_content: z.boolean().optional(),
  }),
  output: GdprRequestSchema,
  // The handler asks for `customers:export` or `customers:erase` by the type.
  permissions: ['customers:read'],
  destructive: true,
});

export const gdprRequestCancel = registry.define({
  name: 'gdpr_request.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a data request',
  summary:
    'Cancels a request that has not started. The customer of a cancelled erasure stays deleted; `customer.restore` brings the account back and cancels the erasure too.',
  input: z.object({ id: Id }),
  output: GdprRequestSchema,
  permissions: ['customers:erase'],
});

export const gdprRequestReject = registry.define({
  name: 'gdpr_request.reject',
  surface: 'admin',
  kind: 'action',
  title: 'Reject a data request',
  summary: 'Refuses a request that has not started, with the reason kept on the request.',
  input: z.object({ id: Id, reason: z.string().trim().min(1).max(1000) }),
  output: GdprRequestSchema,
  permissions: ['customers:erase'],
});

export const gdprRequestRetry = registry.define({
  name: 'gdpr_request.retry',
  surface: 'admin',
  kind: 'action',
  title: 'Retry a failed data request',
  summary: 'Runs a failed request again from the section that failed.',
  input: z.object({ id: Id }),
  output: GdprRequestSchema,
  permissions: ['customers:erase'],
});

const Download = z.object({ url: z.string(), expires_at: z.iso.datetime() });

export const gdprRequestDownloadUrl = registry.define({
  name: 'gdpr_request.download_url',
  surface: 'admin',
  kind: 'action',
  title: 'Download an export',
  summary:
    'A link to the ZIP file of a completed export, valid for 5 minutes. EXPIRED once the download period (`gdpr_export_link_ttl_days`) is over. Every link is audited.',
  input: z.object({ id: Id }),
  output: Download,
  permissions: ['customers:export'],
});

// ---------------------------------------------------------------------------------------------
// Storefront (§9.6): the signed-in shopper's own export

export const StorefrontDataExportSchema = z.object({
  id: z.string(),
  status: z.enum(GDPR_REQUEST_STATUS_VALUES),
  requested_at: z.iso.datetime(),
  completed_at: z.iso.datetime().nullable(),
  is_downloadable: z.boolean(),
  expires_at: z.iso.datetime().nullable(),
});
export type StorefrontDataExport = z.infer<typeof StorefrontDataExportSchema>;

export const customerGdprExportGet = registry.define({
  name: 'customer.gdpr_export_get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'My latest data export',
  summary:
    'The signed-in shopper’s most recent export of their data, or null when they never asked for one.',
  input: z.object({}),
  output: z.object({ export: StorefrontDataExportSchema.nullable() }),
  permissions: [],
  http: { method: 'GET', path: '/customer/me/data-export' },
});

export const customerGdprExportRequest = registry.define({
  name: 'customer.gdpr_export_request',
  surface: 'storefront',
  kind: 'action',
  title: 'Ask for my data',
  summary:
    'Starts an export of everything the shop holds about the signed-in shopper. It is usually ready within minutes and an email says so. RATE_LIMITED when they already asked in the last 24 hours.',
  input: z.object({}),
  output: StorefrontDataExportSchema,
  permissions: [],
  http: { method: 'POST', path: '/customer/me/data-export' },
});

export const customerGdprExportDownload = registry.define({
  name: 'customer.gdpr_export_download',
  surface: 'storefront',
  kind: 'action',
  title: 'Download my data',
  summary:
    'A link to the ZIP file of the shopper’s own completed export, valid for 5 minutes. EXPIRED once the download period is over.',
  input: z.object({ id: Id }),
  output: Download,
  permissions: [],
  http: { method: 'POST', path: '/customer/me/data-export/download' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1). The subject is the customer, so only requests of a customer emit them.

const CUSTOMER_ID = 'cus_2KqX7mQ2nWc9RtYb1KzLpE';
const REQUEST_ID = 'gdr_2KqX7mQ2nWc9RtYb1KzLpE';

export const customerGdprExportRequested = eventRegistry.define({
  type: 'customer.gdpr_export_requested',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'An export of a customer’s data was requested.',
  data: z.object({ customer_id: z.string(), request_id: z.string() }),
  sample: { customer_id: CUSTOMER_ID, request_id: REQUEST_ID },
  requiredPermission: 'customers:read',
});

export const customerGdprExportCompleted = eventRegistry.define({
  type: 'customer.gdpr_export_completed',
  emitterModule: 'F14',
  subjectType: 'customer',
  description:
    'The export file is ready. F19 sends the link to the customer; the link is valid until `expires_at`.',
  data: z.object({
    customer_id: z.string(),
    request_id: z.string(),
    download_url: z.string(),
    expires_at: z.iso.datetime(),
  }),
  sample: {
    customer_id: CUSTOMER_ID,
    request_id: REQUEST_ID,
    download_url: 'https://media.example.com/tok/x/ast_1/r1/o/data-export.zip?exp=1&s=sig',
    expires_at: '2026-12-30T10:00:00.000Z',
  },
  requiredPermission: 'customers:export',
  sensitive: true,
});

export const customerErasureRequested = eventRegistry.define({
  type: 'customer.erasure_requested',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'The erasure of a customer’s data was scheduled.',
  data: z.object({
    customer_id: z.string(),
    request_id: z.string(),
    scheduled_for: z.iso.datetime(),
  }),
  sample: {
    customer_id: CUSTOMER_ID,
    request_id: REQUEST_ID,
    scheduled_for: '2026-12-30T10:00:00.000Z',
  },
  requiredPermission: 'customers:read',
});

export const customerErased = eventRegistry.define({
  type: 'customer.erased',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'The personal data of a customer was erased in every module. Carries none of it.',
  data: z.object({ customer_id: z.string(), request_id: z.string() }),
  sample: { customer_id: CUSTOMER_ID, request_id: REQUEST_ID },
  requiredPermission: 'customers:read',
});
