import type { AffectedLayout, LayoutUsage } from '@commerce/layouts';
import { db, schema, sql } from '@commerce/db';
import { decodePublicId } from '@commerce/contracts';
import type { AuditWriter } from '../audit/ports.js';
import type { StepUp } from '../members/ports.js';

/**
 * What the layout documents (F27.3) tell the definition push (F27.2): which layouts use a
 * client's definitions, how many there are, and the "needs attention" state a breaking push
 * leaves behind (BR-F27-05). F27.3 implements it over `storefront_layout`; until then nothing
 * exists to be affected (91 rule 3).
 */
export interface LayoutAttentionPort {
  /** Every layout of the client, with the default-locale draft and the published document. */
  usage(clientId: string): Promise<LayoutUsage[]>;
  /** Layouts of the client (shown when deleting it). */
  layoutCount(clientId: string): Promise<number>;
  /** Layouts of the client that belong to one of the channels. */
  channelLayoutCount(clientId: string, channelIds: readonly string[]): Promise<number>;
  /** Marks the affected layouts `needs_attention` and the others `ok` again (BR-F27-05). */
  markAttention(clientId: string, affected: readonly AffectedLayout[]): Promise<void>;
}

export class NoLayouts implements LayoutAttentionPort {
  usage(): Promise<LayoutUsage[]> {
    return Promise.resolve([]);
  }
  layoutCount(): Promise<number> {
    return Promise.resolve(0);
  }
  channelLayoutCount(): Promise<number> {
    return Promise.resolve(0);
  }
  markAttention(): Promise<void> {
    return Promise.resolve();
  }
}

/** The channels of the environment: `chn_…` id or slug to the raw id. */
export interface ChannelDirectory {
  /** The raw ids of the given references; a reference that matches no channel is missing from the map. */
  resolve(references: readonly string[]): Promise<Map<string, string>>;
}

export class DbChannelDirectory implements ChannelDirectory {
  async resolve(references: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const reference of references) {
      const id = decodePublicId('chn', reference);
      const rows = await db
        .select({ id: schema.channel.id })
        .from(schema.channel)
        .where(
          id === undefined
            ? sql`${schema.channel.slug} = ${reference}`
            : sql`${schema.channel.id} = ${id}`,
        )
        .limit(1);
      const row = rows[0];
      if (row) found.set(reference, row.id);
    }
    return found;
  }
}

/** Plan limit: clients per environment (F27 §5.1). */
export const MAX_STOREFRONT_CLIENTS = 10;

export type LayoutsDependencies = {
  audit: AuditWriter;
  stepUp: StepUp;
  layouts: LayoutAttentionPort;
  channels: ChannelDirectory;
};
