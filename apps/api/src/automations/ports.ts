import { db, schema, sql } from '@commerce/db';
import type { Redis } from 'ioredis';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { resolveForOrder } from '../customers/guest-profiles.js';
import { findCustomer } from '../customers/lookup.js';
import { DbCustomerReferences, type CustomerDependencies } from '../customers/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { DEVELOPMENT_MESSAGING_TOKEN_KEY } from './consent-tokens.js';
import { confirmSnsSubscription } from './sns.js';
import { NoRecommendations, type RecommendationSource } from './liquid.js';
import { SAMPLE_STORE, type StoreObject } from './template-context.js';
import {
  LateBoundProviders,
  NoSenderAlerts,
  SystemDnsResolver,
  type DnsResolver,
  type MessagingProviders,
  type SenderAlertSink,
} from './messaging-ports.js';
import {
  DbStaffMemberDirectory,
  LateBoundOrders,
  NoStaffInbox,
  type OrderSource,
  type StaffInbox,
  type StaffMemberDirectory,
} from './notification-ports.js';

// Ports of the automation module (F19). F14 owns `customer`: F19 reads a customer through this
// port (F14's lookup code) and never joins the table in its own queries.

/** What F19 needs of an F14 customer. `id` is the raw uuid. */
export type CustomerSummary = {
  id: string;
  email: string | null;
  phone: string | null;
  first_name: string | null;
  last_name: string | null;
  locale: string | null;
  is_guest_profile: boolean;
  status: string;
  created_at: Date;
};

export interface CustomerDirectory {
  /** `cus_…`, `email:<address>` or `ext:<reference>` in the current environment; NOT_FOUND otherwise. */
  find(environmentId: string, ref: string): Promise<CustomerSummary>;
  /** By raw uuid, or null. */
  byId(environmentId: string, id: string): Promise<CustomerSummary | null>;
  /**
   * Up to `limit` customers of the current environment that have no F19 profile yet, oldest first
   * (the profile backfill, F19 §5.3). Stand-in until F14 offers a paged id export
   * (`customer.list_ids`); recorded in F19 §16.1.
   */
  withoutProfile(limit: number): Promise<{ id: string; created_at: Date; locale: string | null }[]>;
  /**
   * F19.8 `consent.subscribe`: the live customer with this email, else a new guest profile (F14
   * `customer.resolve_for_order`, the in-process contract of 03 §2.3); null when the store keeps
   * no guest profiles.
   */
  ensureByEmail(context: OperationContext, email: string): Promise<CustomerSummary | null>;
  /** The live customer with this phone (E.164), or null. */
  byPhone(environmentId: string, phone: string): Promise<CustomerSummary | null>;
}

function summary(row: schema.CustomerRow): CustomerSummary {
  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    first_name: row.first_name,
    last_name: row.last_name,
    locale: row.locale,
    is_guest_profile: row.is_guest_profile,
    status: row.status,
    created_at: row.created_at,
  };
}

export class F14CustomerDirectory implements CustomerDirectory {
  constructor(private readonly audit: AuditWriter = new DatabaseAuditWriter()) {}

  async find(environmentId: string, ref: string): Promise<CustomerSummary> {
    return summary(await findCustomer(environmentId, ref, { field: 'id' }));
  }

  async byId(environmentId: string, id: string): Promise<CustomerSummary | null> {
    const [row] = await db
      .select()
      .from(schema.customer)
      .where(
        sql`${schema.customer.environment_id} = ${environmentId} and ${schema.customer.id} = ${id}`,
      )
      .limit(1);
    return row ? summary(row) : null;
  }

  async ensureByEmail(context: OperationContext, email: string): Promise<CustomerSummary | null> {
    // Only the fields resolveForOrder reads (audit, address references, clock).
    const deps = {
      audit: this.audit,
      references: new DbCustomerReferences(),
      now: () => new Date(),
    } as unknown as CustomerDependencies;
    const id = await resolveForOrder(deps, context, { email, channelId: null });
    if (!id || !context.environment) return null;
    return this.byId(context.environment.id, id);
  }

  async byPhone(environmentId: string, phone: string): Promise<CustomerSummary | null> {
    const [row] = await db
      .select()
      .from(schema.customer)
      .where(
        sql`${schema.customer.environment_id} = ${environmentId} and ${schema.customer.phone} = ${phone} and ${schema.customer.status} = 'active'`,
      )
      .orderBy(schema.customer.created_at)
      .limit(1);
    return row ? summary(row) : null;
  }

  async withoutProfile(
    limit: number,
  ): Promise<{ id: string; created_at: Date; locale: string | null }[]> {
    const found = await db.execute<{
      id: string;
      created_at: string | Date;
      locale: string | null;
    }>(sql`
      select c.id, c.created_at, c.locale from customer c
       where not exists (select 1 from customer_profile p where p.customer_id = c.id)
         and c.status in ('active', 'disabled')
       order by c.created_at, c.id
       limit ${limit}`);
    return found.rows.map((row) => ({
      id: row.id,
      created_at: new Date(row.created_at),
      locale: row.locale,
    }));
  }
}

export type AutomationsModuleOptions = {
  audit?: AuditWriter;
  customers?: CustomerDirectory;
  now?: () => Date;
  /** Redis connection of the scheduled jobs (`automations.profile_backfill`); none in most tests. */
  jobsConnection?: Redis;
  /** F19.7: DNS lookups of sender domains and tracking domains. Tests pass a fake. */
  dns?: DnsResolver;
  /** F19.7: the F24 runtime; bound to `IntegrationService` at startup when omitted. */
  providers?: MessagingProviders;
  /** F19.7: `staff.integration_error` alerts of sender identities. */
  senderAlerts?: SenderAlertSink;
  /** F19.7 §8.12.4: the platform tracking host a tracking domain is a CNAME of. */
  trackingHost?: string;
  /** F19.8: the key consent links and address hashes are derived from (`MESSAGING_TOKEN_KEY`). */
  messagingTokenKey?: string;
  /** F19.8: sends the double opt-in confirmation (F19.12 notifications). Tests pass a fake. */
  consentNotifications?: ConsentNotifications;
  /** F19.9: F11 `recommendation.get_for_message` of the `recommendations` Liquid tag. */
  recommendations?: RecommendationSource;
  /** F19.9: the `store` object; bound to F05 `store_settings.get` at startup when omitted. */
  storeInfo?: StoreInfoSource;
  /** F19.9: whether a test-send recipient is a staff member of the organization. */
  staff?: StaffDirectory;
  /** F19.11: confirms an SNS subscription of the SES event webhook. Tests pass a fake. */
  confirmSubscription?: (url: string) => Promise<void>;
  /** F19.12: F18 `order.get` for order notifications; bound in-process when omitted. */
  orders?: OrderSource;
  /** F19.12: staff members and their F05 alert preferences (BR-F19-102). */
  staffMembers?: StaffMemberDirectory;
  /** F19.12: the F25 staff inbox and Slack delivery (not built: dropped by default). */
  staffInbox?: StaffInbox;
};

/** F19.9 the `store` Liquid object (§8.12.1) of the current environment. */
export interface StoreInfoSource {
  get(context: OperationContext): Promise<StoreObject>;
}

/** Bound by the module to F05 `store_settings.get`; the sample store until then. */
export class LateBoundStoreInfo implements StoreInfoSource {
  #target: StoreInfoSource | undefined;
  bind(target: StoreInfoSource): void {
    this.#target ??= target;
  }
  get bound(): boolean {
    return this.#target !== undefined;
  }
  get(context: OperationContext): Promise<StoreObject> {
    return this.#target ? this.#target.get(context) : Promise.resolve({ ...SAMPLE_STORE });
  }
}

/** F19.9 `template.test_send` (§8.10): test messages go to staff members only (or allow-listed). */
export interface StaffDirectory {
  isStaffEmail(email: string): Promise<boolean>;
}

/**
 * Stand-in until F01/F02 offer a member lookup by email: reads the active members of the current
 * organization (the scope sets `app.organization_id`). Recorded in F19 §16.1.
 */
export class F01StaffDirectory implements StaffDirectory {
  async isStaffEmail(email: string): Promise<boolean> {
    const found = await db.execute<{ found: number }>(sql`
      select 1 as found from organization_member m
        join user_account u on u.id = m.user_account_id
       where m.status = 'active' and u.email = ${email.trim()}
       limit 1`);
    return found.rows.length > 0;
  }
}

/** F19 §8.11.1: what the double opt-in confirmation message needs. */
export type ConsentConfirmationRequest = {
  environmentId: string;
  customerId: string;
  channel: string;
  /** Normalised email or phone. */
  address: string;
  topicKeys: string[];
  token: string;
  /** `https://{tracking host}/confirm/{token}`. */
  confirmUrl: string;
  locale: string | null;
};

/**
 * Sends `consent.double_opt_in_confirmation` (transactional). The module binds it to the F19.12
 * notifications (`NotificationConsentSender`); the drop-everything default is for unit setups.
 */
export interface ConsentNotifications {
  sendConfirmation(request: ConsentConfirmationRequest): Promise<void>;
}
export class NoConsentNotifications implements ConsentNotifications {
  sendConfirmation(): Promise<void> {
    return Promise.resolve();
  }
}

export type AutomationDependencies = {
  audit: AuditWriter;
  customers: CustomerDirectory;
  now: () => Date;
  dns: DnsResolver;
  providers: MessagingProviders;
  senderAlerts: SenderAlertSink;
  trackingHost: string;
  messagingTokenKey: string;
  consentNotifications: ConsentNotifications;
  recommendations: RecommendationSource;
  storeInfo: StoreInfoSource;
  staff: StaffDirectory;
  confirmSubscription: (url: string) => Promise<void>;
  orders: OrderSource;
  staffMembers: StaffMemberDirectory;
  staffInbox: StaffInbox;
};

export function resolveAutomationDependencies(
  options: AutomationsModuleOptions = {},
): AutomationDependencies {
  const audit = options.audit ?? new DatabaseAuditWriter();
  return {
    audit,
    customers: options.customers ?? new F14CustomerDirectory(audit),
    now: options.now ?? (() => new Date()),
    dns: options.dns ?? new SystemDnsResolver(),
    providers: options.providers ?? new LateBoundProviders(),
    senderAlerts: options.senderAlerts ?? new NoSenderAlerts(),
    trackingHost: options.trackingHost ?? process.env['TRACKING_HOST'] ?? 't.commerce.example',
    messagingTokenKey:
      options.messagingTokenKey ??
      process.env['MESSAGING_TOKEN_KEY'] ??
      DEVELOPMENT_MESSAGING_TOKEN_KEY,
    consentNotifications: options.consentNotifications ?? new NoConsentNotifications(),
    recommendations: options.recommendations ?? new NoRecommendations(),
    storeInfo: options.storeInfo ?? new LateBoundStoreInfo(),
    staff: options.staff ?? new F01StaffDirectory(),
    confirmSubscription: options.confirmSubscription ?? confirmSnsSubscription,
    orders: options.orders ?? new LateBoundOrders(),
    staffMembers: options.staffMembers ?? new DbStaffMemberDirectory(),
    staffInbox: options.staffInbox ?? new NoStaffInbox(),
  };
}
