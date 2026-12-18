// F07 §5.11–5.12, §8.14, §9 digital products (slice F07.11): the downloadable content of a digital
// variant, the download links F18 fulfillment issues for it, and the shopper's download.
// Handlers: apps/api/src/products/digital.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Timestamp = z.iso.datetime({ offset: true });

export const DOWNLOAD_LINK_STATUS_VALUES = ['active', 'exhausted', 'expired', 'revoked'] as const;

export const DigitalContentSchema = z.object({
  id: z.string(),
  variant_id: z.string(),
  asset_id: z.string().nullable(),
  external_url: z.string().nullable(),
  use_default_settings: z.boolean(),
  max_downloads: z.number().int().nullable(),
  url_valid_days: z.number().int().nullable(),
  automatic_fulfillment: z.boolean(),
  license_text: z.string().nullable(),
  /** What applies: the store defaults (`store_settings.catalog_settings.digital_*`) or the own values. */
  effective: z.object({
    max_downloads: z.number().int().nullable(),
    url_valid_days: z.number().int().nullable(),
    automatic_fulfillment: z.boolean(),
  }),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type DigitalContent = z.infer<typeof DigitalContentSchema>;

export const DownloadLinkSchema = z.object({
  id: z.string(),
  digital_content_id: z.string(),
  variant_id: z.string(),
  order_id: z.string(),
  order_line_id: z.string(),
  customer_id: z.string().nullable(),
  token_last4: z.string(),
  status: z.enum(DOWNLOAD_LINK_STATUS_VALUES),
  max_downloads: z.number().int().nullable(),
  download_count: z.number().int(),
  expires_at: Timestamp.nullable(),
  first_downloaded_at: Timestamp.nullable(),
  last_downloaded_at: Timestamp.nullable(),
  revoked_at: Timestamp.nullable(),
  revoked_reason: z.string().nullable(),
  replaced_by_link_id: z.string().nullable(),
  created_at: Timestamp,
});
export type DownloadLink = z.infer<typeof DownloadLinkSchema>;

export const digitalContentGet = registry.define({
  name: 'digital_content.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the digital content of a variant',
  summary: 'The downloadable file of a digital variant and the download settings in effect.',
  input: z.object({ variant: Reference }),
  output: DigitalContentSchema,
  permissions: ['products:read'],
  http: { method: 'GET', path: '/digital-content/{variant}' },
});

export const digitalContentSet = registry.define({
  name: 'digital_content.set',
  surface: 'admin',
  kind: 'action',
  title: 'Set the digital content of a variant',
  summary:
    'Creates or replaces the downloadable content of a variant of a digital product (DIGITAL_CONTENT_NOT_ALLOWED for other kinds): a private media asset or an https `external_url`, and the download limits. With `use_default_settings` the store defaults apply.',
  input: z
    .object({
      variant: Reference,
      asset: Reference.optional(),
      external_url: z
        .url({ protocol: /^https$/ })
        .max(2048)
        .optional(),
      use_default_settings: z.boolean().optional(),
      max_downloads: z.number().int().min(1).max(1000).nullable().optional(),
      url_valid_days: z.number().int().min(1).max(3650).nullable().optional(),
      automatic_fulfillment: z.boolean().optional(),
      license_text: z.string().max(5000).nullable().optional(),
    })
    .refine((input) => !(input.asset !== undefined && input.external_url !== undefined), {
      error: 'Give either asset or external_url, not both.',
      path: ['external_url'],
    }),
  output: DigitalContentSchema,
  permissions: ['products:write'],
  http: { method: 'PUT', path: '/digital-content/{variant}', success: 200 },
});

export const digitalContentRemove = registry.define({
  name: 'digital_content.remove',
  surface: 'admin',
  kind: 'action',
  title: 'Remove the digital content of a variant',
  summary:
    'Removes the downloadable content. Refused with DEPENDENCY while download links exist unless `force`; forced, the active links are revoked.',
  input: z.object({ variant: Reference, force: z.boolean().default(false) }),
  output: z.object({ revoked_links: z.number().int() }),
  permissions: ['products:write'],
  destructive: true,
  http: { method: 'DELETE', path: '/digital-content/{variant}', success: 200 },
});

export const digitalDownloadLinkList = registry.define({
  name: 'digital_download_link.list',
  surface: 'admin',
  kind: 'list',
  title: 'List download links',
  summary:
    'Download links issued for order lines, newest first (the token is never shown; `token_last4` helps support). Narrow with `order_id`, `order_line_id`, `customer_id` and `status`.',
  input: listInput({
    order_id: Reference.optional(),
    order_line_id: Reference.optional(),
    customer_id: Reference.optional(),
    status: z.enum(DOWNLOAD_LINK_STATUS_VALUES).optional(),
  }),
  output: listOutput(DownloadLinkSchema),
  permissions: ['orders:read'],
});

export const digitalDownloadLinkReissue = registry.define({
  name: 'digital_download_link.reissue',
  surface: 'admin',
  kind: 'action',
  title: 'Reissue a download link',
  summary:
    'Revokes the link and issues a new one for the same order line, optionally with other limits. The new `url` is answered once; it is never stored.',
  input: z.object({
    id: Reference,
    max_downloads: z.number().int().min(1).max(1000).optional(),
    valid_days: z.number().int().min(1).max(3650).optional(),
    notify_customer: z.boolean().default(false),
  }),
  output: z.object({ link: DownloadLinkSchema, url: z.string() }),
  permissions: ['orders:fulfill'],
});

export const digitalDownloadLinkRevoke = registry.define({
  name: 'digital_download_link.revoke',
  surface: 'admin',
  kind: 'action',
  title: 'Revoke a download link',
  summary: 'Stops a link from working (STATE_TRANSITION when it is already revoked).',
  input: z.object({ id: Reference, reason: z.string().min(1).max(500) }),
  output: DownloadLinkSchema,
  permissions: ['orders:fulfill'],
  destructive: true,
});

export const digitalDownloadResolve = registry.define({
  name: 'digital_download.resolve',
  surface: 'storefront',
  kind: 'action',
  title: 'Download a purchased file',
  summary:
    'Counts one download of the link the token belongs to and answers a short-lived URL of the file (the storefront redirects to it). NOT_FOUND for an unknown token; GONE with `details.status` for an expired, exhausted or revoked link. The token travels in the body, never in a URL.',
  input: z.object({ token: z.string().min(20).max(200) }),
  output: z.object({
    url: z.string(),
    expires_at: Timestamp.nullable(),
    license_text: z.string().nullable(),
    remaining: z.number().int().nullable(),
  }),
  permissions: [],
  http: { method: 'POST', path: '/digital-download/resolve', success: 200 },
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

export const digitalDownloadLinkCreated = eventRegistry.define({
  type: 'digital_download.link_created',
  emitterModule: 'F07',
  subjectType: 'digital_download_link',
  description: 'A download link was issued for a fulfilled digital order line (or reissued).',
  data: z.object({
    link_id: z.string(),
    order_id: z.string(),
    order_line_id: z.string(),
    customer_id: z.string().nullable(),
    expires_at: Timestamp.nullable(),
    max_downloads: z.number().int().nullable(),
  }),
  sample: {
    link_id: 'dlk_2KqX7mQ2nWc9RtYb1KzLpE',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE',
    customer_id: null,
    expires_at: '2027-01-17T10:00:00.000Z',
    max_downloads: 5,
  },
  requiredPermission: 'orders:read',
});

export const digitalDownloadDownloaded = eventRegistry.define({
  type: 'digital_download.downloaded',
  emitterModule: 'F07',
  subjectType: 'digital_download_link',
  description: 'A purchased file was downloaded through its link.',
  data: z.object({
    link_id: z.string(),
    download_count: z.number().int(),
    remaining: z.number().int().nullable(),
  }),
  sample: { link_id: 'dlk_2KqX7mQ2nWc9RtYb1KzLpE', download_count: 1, remaining: 4 },
  requiredPermission: 'orders:read',
});

export const digitalDownloadLinkRevoked = eventRegistry.define({
  type: 'digital_download.link_revoked',
  emitterModule: 'F07',
  subjectType: 'digital_download_link',
  description: 'A download link stopped working (revoked, reissued or its content removed).',
  data: z.object({ link_id: z.string(), reason: z.string() }),
  sample: { link_id: 'dlk_2KqX7mQ2nWc9RtYb1KzLpE', reason: 'reissued' },
  requiredPermission: 'orders:read',
});
