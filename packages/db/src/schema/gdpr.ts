import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { customer } from './customers.js';
import { citext } from './identity.js';
import { asset } from './media.js';
import { environment } from './tenancy.js';

// F14 §5.11 `gdpr_request` (gdr, slice F14.10): exports and erasures of one person's data.

export const GDPR_REQUEST_TYPES = ['export', 'erasure'] as const;
export type GdprRequestType = (typeof GDPR_REQUEST_TYPES)[number];
export const GDPR_REQUEST_STATUSES = [
  'pending',
  'scheduled',
  'processing',
  'completed',
  'failed',
  'cancelled',
  'rejected',
] as const;
export type GdprRequestStatus = (typeof GDPR_REQUEST_STATUSES)[number];
export const GDPR_REQUEST_SOURCES = ['customer', 'staff', 'api'] as const;
export type GdprRequestSource = (typeof GDPR_REQUEST_SOURCES)[number];

/** The progress of one section (§8.16, §8.17), in the order the sections run. */
export type GdprSectionProgress = {
  section: string;
  module: string;
  status: 'completed' | 'failed';
  attempts: number;
  /** Records exported, or erased and anonymized. */
  records: number;
  /** Records kept, with the reason (`accounting`, `consent_proof`). */
  retained: number;
  retained_reason: string | null;
};

export const gdprRequest = pgTable(
  'gdpr_request',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    type: text('type').$type<GdprRequestType>().notNull(),
    status: text('status').$type<GdprRequestStatus>().notNull().default('pending'),
    source: text('source').$type<GdprRequestSource>().notNull(),
    /** Null when the subject is an email no customer has. */
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    /** Null once an erasure completed; `subject_email_hash` stays as the proof. */
    subject_email: citext('subject_email'),
    subject_email_hash: text('subject_email_hash'),
    legal_basis_note: text('legal_basis_note'),
    /** Erasures: the end of the grace period; it waits longer while orders are open (E16). */
    scheduled_for: timestamptz('scheduled_for'),
    options: jsonb('options')
      .$type<{ force?: boolean; erase_review_content?: boolean }>()
      .notNull()
      .default({}),
    started_at: timestamptz('started_at'),
    completed_at: timestamptz('completed_at'),
    sections: jsonb('sections').$type<GdprSectionProgress[]>().notNull().default([]),
    export_asset_id: uuid('export_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    export_expires_at: timestamptz('export_expires_at'),
    download_count: integer('download_count').notNull().default(0),
    failure_reason: text('failure_reason'),
    rejection_reason: text('rejection_reason'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('gdpr_request_type_valid', sql`${t.type} IN ('export','erasure')`),
    check(
      'gdpr_request_status_valid',
      sql`${t.status} IN ('pending','scheduled','processing','completed','failed','cancelled','rejected')`,
    ),
    check('gdpr_request_source_valid', sql`${t.source} IN ('customer','staff','api')`),
    check('gdpr_request_note_length', sql`char_length(${t.legal_basis_note}) <= 2000`),
    check('gdpr_request_rejection_length', sql`char_length(${t.rejection_reason}) <= 1000`),
    // One open request per person and type: per customer, or per email of a guest.
    uniqueIndex('uq_gdpr_open_customer')
      .on(t.environment_id, t.type, t.customer_id)
      .where(sql`${t.status} IN ('pending','scheduled','processing')`),
    uniqueIndex('uq_gdpr_open_email')
      .on(t.environment_id, t.type, t.subject_email)
      .where(sql`${t.status} IN ('pending','scheduled','processing') AND ${t.customer_id} IS NULL`),
    index('ix_gdpr_status').on(t.environment_id, t.status, t.scheduled_for),
    index('ix_gdpr_customer').on(t.environment_id, t.customer_id),
  ],
);
export type GdprRequestRow = typeof gdprRequest.$inferSelect;
