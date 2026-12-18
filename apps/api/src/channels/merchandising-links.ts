import { db, inArray, schema, sql } from '@commerce/db';
import type { MerchandisingChannels } from '../merchandising/ports.js';

// F05 side of the F11 `MerchandisingChannels` port: which channels of a relation exist.

export class DatabaseMerchandisingChannels implements MerchandisingChannels {
  async existing(environmentId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(
        sql`${schema.channel.environment_id} = ${environmentId} and ${inArray(schema.channel.id, [...ids])}`,
      );
    return new Set(rows.map((row) => row.id));
  }
}
