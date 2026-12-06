import { sql, type SQL } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type PgColumn,
} from 'drizzle-orm/pg-core';
import { organizationId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { citext, userAccount } from './identity.js';
import { organization } from './tenancy.js';

// F02 §5.3 `invitation` (slice F02.6, class O). `organization_member.invitation_id` and
// `invitation.member_id` point at each other; the member's foreign key is added by hand in the
// migration (the member table is older), the invitation's is declared by id only for the same
// reason (a circular reference cannot be written in two files). `requires_sso_connection_id` has no
// foreign key until F01 builds `sso_connection`.

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

const std = standardColumns();
const stdNoMetadata = {
  id: std.id,
  created_at: std.created_at,
  updated_at: std.updated_at,
  created_by_type: std.created_by_type,
  created_by_id: std.created_by_id,
  updated_by_type: std.updated_by_type,
  updated_by_id: std.updated_by_id,
  version: std.version,
};

function oneOf(name: string, column: PgColumn | SQL, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column} IN (${list})`);
}

export const INVITATION_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];
export const INVITATION_DELIVERY_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'bounced',
  'complained',
] as const;

/** One item of `invitation.assignments` and the input of `member.update_roles` (F02 §5.3.1). */
export type AssignmentItem = {
  role_id: string;
  scope_type: 'organization' | 'store' | 'environment';
  store_id?: string | undefined;
  environment_id?: string | undefined;
  environment_types?: string[] | undefined;
  channel_ids?: string[] | undefined;
  expires_at?: string | null | undefined;
};

export const invitation = pgTable(
  'invitation',
  {
    ...stdNoMetadata,
    organization_id: organizationId().references(() => organization.id, { onDelete: 'cascade' }),
    email: citext('email').notNull(),
    token_hash: bytea('token_hash').notNull(),
    status: text('status', { enum: INVITATION_STATUSES }).notNull().default('pending'),
    assignments: jsonb('assignments').$type<AssignmentItem[]>().notNull(),
    message: text('message'),
    requires_sso_connection_id: uuid('requires_sso_connection_id'),
    invited_by_user_id: uuid('invited_by_user_id')
      .notNull()
      .references(() => userAccount.id),
    expires_at: timestamptz('expires_at')
      .notNull()
      .default(sql`now() + interval '7 days'`),
    send_count: integer('send_count').notNull().default(1),
    last_sent_at: timestamptz('last_sent_at').notNull().defaultNow(),
    last_delivery_status: text('last_delivery_status', { enum: INVITATION_DELIVERY_STATUSES }),
    accepted_at: timestamptz('accepted_at'),
    accepted_user_id: uuid('accepted_user_id').references(() => userAccount.id),
    member_id: uuid('member_id'),
    revoked_at: timestamptz('revoked_at'),
    revoked_by_user_id: uuid('revoked_by_user_id').references(() => userAccount.id),
  },
  (t) => [
    tenantIsolation('organization'),
    oneOf('invitation_status_enum', t.status, INVITATION_STATUSES),
    check('invitation_send_count_range', sql`${t.send_count} between 1 and 5`),
    check('invitation_message_length', sql`char_length(${t.message}) <= 500`),
    check('invitation_email_length', sql`char_length(${t.email}) <= 254`),
    check('invitation_assignments_array', sql`jsonb_typeof(${t.assignments}) = 'array'`),
    uniqueIndex('ux_invitation_token').on(t.token_hash),
    uniqueIndex('ux_invitation_pending_email')
      .on(t.organization_id, t.email)
      .where(sql`${t.status} = 'pending'`),
    index('ix_invitation_status').on(t.organization_id, t.status, sql`${t.created_at} desc`),
    index('ix_invitation_expiry')
      .on(t.expires_at)
      .where(sql`${t.status} = 'pending'`),
    index('ix_invitation_email')
      .on(t.email)
      .where(sql`${t.status} = 'pending'`),
  ],
);
