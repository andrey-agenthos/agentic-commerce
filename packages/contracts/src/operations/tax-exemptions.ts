// F12 §5.5, §7.1, §9.3 (slice F12.5): customer and customer-group tax exemptions. Handlers:
// apps/api/src/taxes/exemptions.ts. Matching exemptions feed the engine's `determine_scheme`
// (BR-F12-30); the nightly job expires them (BR-F12-33).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

export const TAX_EXEMPTION_SUBJECTS = ['customer', 'customer_group'] as const;
export const TAX_EXEMPTION_KINDS = ['exempt', 'reverse_charge'] as const;
export const TAX_EXEMPTION_REASONS = [
  'resale',
  'nonprofit',
  'government',
  'diplomatic',
  'education',
  'medical',
  'agricultural',
  'manufacturing',
  'export',
  'b2b_verified',
  'other',
] as const;
export const TAX_EXEMPTION_STATUSES = [
  'pending_review',
  'active',
  'rejected',
  'revoked',
  'expired',
] as const;

const Id = z.string().min(1).max(100);
const Country = z.string().regex(/^[A-Z]{2}$/);
const Subdivision = z.string().min(2).max(10);
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

export const TaxExemptionSchema = z.object({
  id: z.string(),
  subject_type: z.enum(TAX_EXEMPTION_SUBJECTS),
  customer_id: z.string().nullable(),
  customer_group_id: z.string().nullable(),
  kind: z.enum(TAX_EXEMPTION_KINDS),
  reason: z.enum(TAX_EXEMPTION_REASONS),
  reason_note: z.string().nullable(),
  certificate_number: z.string().nullable(),
  certificate_asset_id: z.string().nullable(),
  issuing_country: z.string().nullable(),
  issuing_subdivision: z.string().nullable(),
  countries: z.array(z.string()),
  subdivisions: z.array(z.string()),
  tax_class_ids: z.array(z.string()),
  applies_to_shipping: z.boolean(),
  valid_from: z.string(),
  valid_until: z.string().nullable(),
  status: z.enum(TAX_EXEMPTION_STATUSES),
  tax_app_exemption_code: z.string().nullable(),
  reviewed_at: z.string().nullable(),
  rejection_reason: z.string().nullable(),
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type TaxExemption = z.infer<typeof TaxExemptionSchema>;

/** The certificate and scope fields staff and shoppers both write. */
const CertificateFields = {
  reason: z.enum(TAX_EXEMPTION_REASONS),
  reason_note: Nullable(z.string().min(1).max(500)),
  certificate_number: Nullable(z.string().min(1).max(64)),
  certificate_asset_id: Nullable(Id),
  issuing_country: Nullable(Country),
  issuing_subdivision: Nullable(Subdivision),
  countries: z.array(Country).max(250).optional(),
  subdivisions: z.array(Subdivision).max(500).optional(),
  valid_from: IsoDate.optional(),
  valid_until: Nullable(IsoDate),
};
const StaffFields = {
  kind: z.enum(TAX_EXEMPTION_KINDS).optional(),
  tax_class_ids: z.array(Id).max(100).optional(),
  applies_to_shipping: z.boolean().optional(),
  tax_app_exemption_code: Nullable(z.string().min(1).max(32)),
  metadata: z.record(z.string(), z.unknown()).optional(),
};

export const taxExemptionList = registry.define({
  name: 'tax_exemption.list',
  surface: 'admin',
  kind: 'get',
  title: 'List tax exemptions',
  summary:
    'Exemptions of customers and customer groups, newest first. Filter by status, kind, subject, customer, group, reason, or `expiring_within_days` (active ones whose `valid_until` falls in the next N days).',
  input: z.object({
    status: z.array(z.enum(TAX_EXEMPTION_STATUSES)).max(5).optional(),
    kind: z.enum(TAX_EXEMPTION_KINDS).optional(),
    subject_type: z.enum(TAX_EXEMPTION_SUBJECTS).optional(),
    customer_id: Id.optional(),
    customer_group_id: Id.optional(),
    reason: z.array(z.enum(TAX_EXEMPTION_REASONS)).max(11).optional(),
    expiring_within_days: z.number().int().min(1).max(366).optional(),
  }),
  output: z.object({ items: z.array(TaxExemptionSchema) }),
  permissions: ['taxes:read'],
  http: { method: 'POST', path: '/tax-exemption/list' },
});

export const taxExemptionGet = registry.define({
  name: 'tax_exemption.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a tax exemption',
  summary: 'One exemption by id (`txe_…`).',
  input: z.object({ id: Id }),
  output: TaxExemptionSchema,
  permissions: ['taxes:read'],
  http: { method: 'GET', path: '/tax-exemption/{id}' },
});

export const taxExemptionCreate = registry.define({
  name: 'tax_exemption.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a tax exemption',
  summary:
    'Exempts a customer or a customer group from tax (or forces reverse charge) for the given countries, subdivisions and tax classes (empty = all) between `valid_from` and `valid_until`. Staff exemptions start active. `reason_note` is required for reason `other`.',
  input: z.object({
    subject_type: z.enum(TAX_EXEMPTION_SUBJECTS),
    customer_id: Id.optional(),
    customer_group_id: Id.optional(),
    ...CertificateFields,
    ...StaffFields,
  }),
  output: TaxExemptionSchema,
  permissions: ['taxes:exempt'],
  http: { path: '/tax-exemption' },
});

export const taxExemptionUpdate = registry.define({
  name: 'tax_exemption.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a tax exemption',
  summary:
    'Changes the certificate, scope or validity of an exemption. Rejected and revoked exemptions cannot be edited (STATE_TRANSITION). Extending `valid_until` of an expired exemption into the future makes it active again.',
  input: z.object({
    id: Id,
    reason: z.enum(TAX_EXEMPTION_REASONS).optional(),
    reason_note: CertificateFields.reason_note,
    certificate_number: CertificateFields.certificate_number,
    certificate_asset_id: CertificateFields.certificate_asset_id,
    issuing_country: CertificateFields.issuing_country,
    issuing_subdivision: CertificateFields.issuing_subdivision,
    countries: CertificateFields.countries,
    subdivisions: CertificateFields.subdivisions,
    valid_from: CertificateFields.valid_from,
    valid_until: CertificateFields.valid_until,
    ...StaffFields,
    expected_version: z.number().int().min(1).optional(),
  }),
  output: TaxExemptionSchema,
  permissions: ['taxes:exempt'],
  http: { method: 'PATCH', path: '/tax-exemption/{id}' },
});

const transition = (verb: 'approve' | 'reject' | 'revoke', title: string, summary: string) =>
  registry.define({
    name: `tax_exemption.${verb}`,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: Id, reason: Nullable(z.string().min(1).max(500)) }),
    output: TaxExemptionSchema,
    permissions: ['taxes:exempt'],
  });

export const taxExemptionApprove = transition(
  'approve',
  'Approve a tax exemption',
  'Activates an exemption a customer submitted (pending_review → active).',
);
export const taxExemptionReject = transition(
  'reject',
  'Reject a tax exemption',
  'Rejects a submitted exemption with a reason the customer sees (pending_review → rejected).',
);
export const taxExemptionRevoke = transition(
  'revoke',
  'Revoke a tax exemption',
  'Ends an active exemption now (active → revoked). Checkouts recalculate without it.',
);

const STOREFRONT = {
  surface: 'storefront' as const,
  permissions: [] as string[],
  mcp: { exclude: true },
};

export const taxExemptionSubmit = registry.define({
  ...STOREFRONT,
  name: 'tax_exemption.submit',
  kind: 'action',
  http: { method: 'POST', path: '/customer/me/tax-exemptions' },
  title: 'Submit a tax exemption certificate',
  summary:
    'The signed-in shopper (X-Customer-Token) submits an exemption certificate. It waits for review when the store requires it (`exemption_requires_review`) and never applies before it is active. A rejected certificate is resubmitted by sending a new one.',
  input: z.object(CertificateFields),
  output: TaxExemptionSchema,
});

export const taxExemptionListMine = registry.define({
  ...STOREFRONT,
  name: 'tax_exemption.list_mine',
  kind: 'read_action',
  http: { method: 'GET', path: '/customer/me/tax-exemptions' },
  title: 'List my tax exemptions',
  summary: 'The exemption certificates of the signed-in shopper and their review status.',
  input: z.object({}),
  output: z.object({ items: z.array(TaxExemptionSchema) }),
});

const EVENT = {
  emitterModule: 'F12',
  requiredPermission: 'taxes:read',
  subjectType: 'tax_exemption',
};
const TaxExemptionEventData = z.object({
  id: z.string(),
  subject_type: z.enum(TAX_EXEMPTION_SUBJECTS),
  customer_id: z.string().nullable(),
  customer_group_id: z.string().nullable(),
  status: z.enum(TAX_EXEMPTION_STATUSES),
  reason: z.enum(TAX_EXEMPTION_REASONS),
  valid_until: z.string().nullable(),
  changed_fields: z.array(z.string()).optional(),
  days_left: z.number().int().optional(),
});
const sample = {
  id: 'txe_4xY2mK9pQ',
  subject_type: 'customer' as const,
  customer_id: 'cus_3vP8nR2kL',
  customer_group_id: null,
  status: 'active' as const,
  reason: 'resale' as const,
  valid_until: '2027-12-31',
};
const event = (type: string, description: string) =>
  eventRegistry.define({ type, ...EVENT, description, data: TaxExemptionEventData, sample });

export const taxExemptionCreated = event(
  'tax_exemption.created',
  'An exemption was created by staff (active) or submitted by a customer (pending_review or active).',
);
export const taxExemptionUpdated = event(
  'tax_exemption.updated',
  'The certificate, scope or validity of an exemption changed.',
);
export const taxExemptionApproved = event(
  'tax_exemption.approved',
  'A submitted exemption was approved.',
);
export const taxExemptionRejected = event(
  'tax_exemption.rejected',
  'A submitted exemption was rejected.',
);
export const taxExemptionRevoked = event(
  'tax_exemption.revoked',
  'An active exemption was revoked.',
);
export const taxExemptionExpired = event(
  'tax_exemption.expired',
  'An exemption passed its `valid_until` (nightly job).',
);
export const taxExemptionExpiring = event(
  'tax_exemption.expiring',
  'An active exemption ends in 30 or 7 days (`days_left`).',
);
