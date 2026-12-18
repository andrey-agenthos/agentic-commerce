import { db, eq, schema } from '@commerce/db';

// F05 in-process contract for other modules (03 C-27): what they need of the store settings, so
// they never read `store_settings` themselves.

/** The seller block of an invoice (F18 BR-F18-70), read at issue time. */
export type InvoiceSeller = {
  name: string;
  legal_name: string | null;
  legal_form: string | null;
  company_registration_number: string | null;
  registration_authority: string | null;
  vat_id: string | null;
  company_identifiers: { type: string; value: string; country?: string; scheme?: string }[];
  address: Record<string, unknown> | null;
  email: string | null;
  phone: string | null;
};

/** F18 invoices (§8.16): the legal entity of the environment in scope (store name alone when unset). */
export async function invoiceSeller(environmentId: string): Promise<InvoiceSeller> {
  const [row] = await db
    .select()
    .from(schema.storeSettings)
    .where(eq(schema.storeSettings.environment_id, environmentId))
    .limit(1);
  return {
    name: row?.store_name ?? '',
    legal_name: row?.legal_name ?? null,
    legal_form: row?.legal_form ?? null,
    company_registration_number: row?.company_registration_number ?? null,
    registration_authority: row?.registration_authority ?? null,
    vat_id: row?.vat_id ?? null,
    company_identifiers: row?.company_identifiers ?? [],
    address: row?.legal_address ?? null,
    email: row?.support_email ?? null,
    phone: row?.support_phone ?? null,
  };
}

/** The store's public name (F14.12 review replies sign with it); null when the settings row is missing. */
export async function storeDisplayName(environmentId: string): Promise<string | null> {
  const [row] = await db
    .select({ name: schema.storeSettings.store_name })
    .from(schema.storeSettings)
    .where(eq(schema.storeSettings.environment_id, environmentId))
    .limit(1);
  return row?.name ?? null;
}
