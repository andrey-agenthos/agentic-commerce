import { db, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';

// Ports of the customers module (F14). F05 owns channels, countries and locales: the customer
// handlers ask through this port and never join those tables themselves.

export interface CustomerReferences {
  /** The locale is an active locale of the environment (default or translation). */
  isEnvironmentLocale(locale: string): Promise<boolean>;
  /** The channel (raw uuid) exists in the environment. */
  channelExists(channelId: string): Promise<boolean>;
  /** The ISO 3166-1 alpha-2 code is a known country. */
  countryExists(code: string): Promise<boolean>;
}

export class DbCustomerReferences implements CustomerReferences {
  async isEnvironmentLocale(locale: string): Promise<boolean> {
    const rows = await db
      .select({ locale: schema.environmentLocale.locale })
      .from(schema.environmentLocale)
      .where(
        sql`${schema.environmentLocale.locale} = ${locale} and ${schema.environmentLocale.is_active}`,
      )
      .limit(1);
    return rows.length > 0;
  }

  async channelExists(channelId: string): Promise<boolean> {
    const rows = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(sql`${schema.channel.id} = ${channelId}`)
      .limit(1);
    return rows.length > 0;
  }

  async countryExists(code: string): Promise<boolean> {
    const rows = await db
      .select({ code: schema.country.code })
      .from(schema.country)
      .where(sql`${schema.country.code} = ${code}`)
      .limit(1);
    return rows.length > 0;
  }
}

export type CustomerDependencies = {
  audit: AuditWriter;
  references: CustomerReferences;
};

export type CustomersModuleOptions = Partial<CustomerDependencies>;

export function resolveCustomerDependencies(
  options: CustomersModuleOptions = {},
): CustomerDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    references: options.references ?? new DbCustomerReferences(),
  };
}
