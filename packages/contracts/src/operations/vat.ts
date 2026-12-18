// F12 §5.6, §8.8, §9.3 (slice F12.4): VAT number validation (VIES) and its evidence. Handlers:
// apps/api/src/taxes/vat.ts. A valid buyer VAT ID drives the reverse-charge scheme (BR-F12-21).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

export const VAT_VALIDATION_STATUSES = [
  'valid',
  'invalid',
  'format_invalid',
  'unavailable',
  'error',
] as const;
export const VAT_VALIDATION_SOURCES = [
  'vies',
  'hmrc',
  'ch_uid',
  'tax_app',
  'format_only',
  'manual',
] as const;

const VatContext = z.object({
  subject: z.enum(['customer', 'checkout', 'order', 'store']),
  subject_id: z.string().min(1).max(100).optional(),
});

export const VatValidationSchema = z.object({
  id: z.string(),
  vat_id: z.string(),
  country_prefix: z.string(),
  status: z.enum(VAT_VALIDATION_STATUSES),
  source: z.enum(VAT_VALIDATION_SOURCES),
  registered_name: z.string().nullable(),
  registered_address: z.string().nullable(),
  consultation_number: z.string().nullable(),
  requester_vat_id: z.string().nullable(),
  note: z.string().nullable(),
  checked_at: z.string(),
  expires_at: z.string(),
  /** True when an earlier check inside its reuse window answered. */
  cached: z.boolean(),
});
export type VatValidation = z.infer<typeof VatValidationSchema>;

const VatId = z.string().min(3).max(32);

export const vatValidate = registry.define({
  name: 'vat.validate',
  surface: 'admin',
  kind: 'action',
  http: { method: 'POST', path: '/vat/validate' },
  title: 'Validate a VAT number',
  summary:
    'Normalizes a VAT ID, checks its format and asks VIES (EU) unless the environment validates by format only. A valid or invalid answer is reused for the cache window; VIES being down returns `unavailable` (retried after an hour). Every check is kept as evidence.',
  input: z.object({ vat_id: VatId, context: VatContext.optional() }),
  output: VatValidationSchema,
  permissions: ['taxes:read'],
});

export const vatOverride = registry.define({
  name: 'vat.override',
  surface: 'admin',
  kind: 'action',
  http: { method: 'POST', path: '/vat/override' },
  title: 'Override a VAT number check',
  summary:
    'Records a manual verdict (valid or invalid) for a VAT ID with a required note, e.g. after checking a registry by hand. Applies like a VIES answer for the cache window.',
  input: z.object({
    vat_id: VatId,
    status: z.enum(['valid', 'invalid']),
    note: z.string().min(1).max(500),
  }),
  output: VatValidationSchema,
  permissions: ['taxes:exempt'],
});

export const vatValidationHistory = registry.define({
  name: 'vat.validation_history',
  surface: 'admin',
  kind: 'read_action',
  http: { method: 'POST', path: '/vat/history' },
  title: 'VAT number check history',
  summary: 'Every check of a VAT ID, newest first: the evidence behind reverse charge.',
  input: z.object({ vat_id: VatId }),
  output: z.object({ items: z.array(VatValidationSchema) }),
  permissions: ['taxes:read'],
});

export const vatCheckNumber = registry.define({
  name: 'vat.check_number',
  surface: 'storefront',
  kind: 'action',
  permissions: [],
  mcp: { exclude: true },
  http: { method: 'POST', path: '/vat/validate' },
  title: 'Check a VAT number',
  summary:
    'The storefront check of a buyer VAT ID (company checkout, account form): the status and, when valid, the registered name. No address or consultation number.',
  input: z.object({ vat_id: VatId }),
  output: z.object({
    vat_id: z.string(),
    status: z.enum(VAT_VALIDATION_STATUSES),
    registered_name: z.string().nullable(),
  }),
});

export const vatNumberValidated = eventRegistry.define({
  type: 'vat_number.validated',
  emitterModule: 'F12',
  requiredPermission: 'taxes:read',
  subjectType: 'vat_number_validation',
  description:
    'A VAT ID was checked (VIES, format only or a manual override). `vat_id` is masked to its last four characters.',
  data: z.object({
    vat_id: z.string(),
    status: z.enum(VAT_VALIDATION_STATUSES),
    source: z.enum(VAT_VALIDATION_SOURCES),
    context: z.record(z.string(), z.unknown()),
  }),
  sample: { vat_id: '…5045', status: 'valid', source: 'vies', context: { subject: 'checkout' } },
});
