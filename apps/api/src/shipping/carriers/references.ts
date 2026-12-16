import { db, schema, sql } from '@commerce/db';
import type { ConnectionReference, ConnectionReferences } from '../../integrations/ports.js';
import { craId } from './present.js';

/**
 * F17's side of F24 BR-F24-07: carrier accounts bound to a connection. A forced delete of the
 * connection deactivates them (they keep their settings; reconnecting needs a new account).
 * Runs inside the integration operation's environment scope.
 */
export class CarrierConnectionReferences implements ConnectionReferences {
  async list(connectionId: string): Promise<ConnectionReference[]> {
    const rows = await db
      .select({ id: schema.carrierAccount.id, name: schema.carrierAccount.name })
      .from(schema.carrierAccount)
      .where(sql`${schema.carrierAccount.integration_connection_id} = ${connectionId}`);
    return rows.map((row) => ({
      module: 'F17',
      type: 'carrier_account',
      id: craId(row.id),
      name: row.name,
    }));
  }

  async disable(connectionId: string): Promise<void> {
    await db
      .update(schema.carrierAccount)
      .set({ is_active: false, health_status: 'failing' })
      .where(sql`${schema.carrierAccount.integration_connection_id} = ${connectionId}`);
  }
}
