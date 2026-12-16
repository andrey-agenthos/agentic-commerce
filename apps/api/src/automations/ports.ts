import { db, schema, sql } from '@commerce/db';
import type { Redis } from 'ioredis';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { findCustomer } from '../customers/lookup.js';
import {
  LateBoundProviders,
  NoSenderAlerts,
  SystemDnsResolver,
  type DnsResolver,
  type MessagingProviders,
  type SenderAlertSink,
} from './messaging-ports.js';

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
};

export type AutomationDependencies = {
  audit: AuditWriter;
  customers: CustomerDirectory;
  now: () => Date;
  dns: DnsResolver;
  providers: MessagingProviders;
  senderAlerts: SenderAlertSink;
  trackingHost: string;
};

export function resolveAutomationDependencies(
  options: AutomationsModuleOptions = {},
): AutomationDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    customers: options.customers ?? new F14CustomerDirectory(),
    now: options.now ?? (() => new Date()),
    dns: options.dns ?? new SystemDnsResolver(),
    providers: options.providers ?? new LateBoundProviders(),
    senderAlerts: options.senderAlerts ?? new NoSenderAlerts(),
    trackingHost: options.trackingHost ?? process.env['TRACKING_HOST'] ?? 't.commerce.example',
  };
}
