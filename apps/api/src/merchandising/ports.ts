import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DatabaseMerchandisingChannels } from '../channels/merchandising-links.js';
import { DatabaseMerchandisingProducts } from '../products/merchandising-links.js';

// Ports of the merchandising module (F11). F07 owns products and variants and F05 channels: F11
// reads them through these, never from their tables.

export type RelationProduct = {
  id: string;
  name: string;
  slug: string;
  status: string;
};

export interface MerchandisingProducts {
  /** The products among `ids` (raw uuids) of the environment; deleted ones only when asked. */
  find(
    environmentId: string,
    ids: readonly string[],
    options?: { includeDeleted?: boolean },
  ): Promise<Map<string, RelationProduct>>;
  /** variant id → product id, for the non-deleted variants among `ids`. */
  variantOwners(environmentId: string, ids: readonly string[]): Promise<Map<string, string>>;
  /** product id → its non-deleted variants, the default first, then by sort order (§8.8.5). */
  variantsOf(environmentId: string, productIds: readonly string[]): Promise<Map<string, string[]>>;
}

export interface MerchandisingChannels {
  /** The channel ids among `ids` that exist in the environment. */
  existing(environmentId: string, ids: readonly string[]): Promise<Set<string>>;
}

/** F10 §9.10 availability as the shopper sees it, per variant (raw ids). */
export interface MerchandisingStock {
  describe(
    variantIds: readonly string[],
    channelId: string,
    country: string | undefined,
  ): Promise<Map<string, { is_available: boolean }>>;
}

/** Without F10 wired every variant counts as available. */
export class NoMerchandisingStock implements MerchandisingStock {
  describe(variantIds: readonly string[]): Promise<Map<string, { is_available: boolean }>> {
    return Promise.resolve(new Map(variantIds.map((id) => [id, { is_available: true }])));
  }
}

export type MerchandisingDependencies = {
  audit: AuditWriter;
  products: MerchandisingProducts;
  channels: MerchandisingChannels;
  stock: MerchandisingStock;
};

export type MerchandisingModuleOptions = Partial<MerchandisingDependencies>;

export function resolveMerchandisingDependencies(
  options: MerchandisingModuleOptions = {},
): MerchandisingDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    products: options.products ?? new DatabaseMerchandisingProducts(),
    channels: options.channels ?? new DatabaseMerchandisingChannels(),
    stock: options.stock ?? new NoMerchandisingStock(),
  };
}
