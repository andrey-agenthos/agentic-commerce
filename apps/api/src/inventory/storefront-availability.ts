import { decodePublicId, type StorefrontStock } from '@commerce/contracts';
import { availabilityEngine } from './availability.js';
import { finite, shopperView } from './availability-rules.js';
import type { StockAvailability } from '../products/ports.js';
import type { InventoryDependencies } from './ports.js';

// F10 §8.18, §9.10: the availability a shopper sees, behind the port the storefront operations of
// F07 read. The channel's `stock_display_mode` decides what of the quantity is shown.

export class EngineStockAvailability implements StockAvailability {
  readonly #engine: ReturnType<typeof availabilityEngine>;

  constructor(deps: Pick<InventoryDependencies, 'zones' | 'bundles' | 'commitments'>) {
    this.#engine = availabilityEngine(deps);
  }

  async describe(
    variantIds: readonly string[],
    channelId: string,
    country: string | undefined,
  ): Promise<Map<string, StorefrontStock>> {
    const out = new Map<string, StorefrontStock>();
    if (variantIds.length === 0) return out;
    const context = await this.#engine.context({ channelId });
    // Open question 5: a visitor without a destination is served as the channel's default country.
    const destinationCountry = country ?? context.channel.defaultCountry ?? undefined;
    const { results } = await this.#engine.compute(variantIds, {
      channelId,
      ...(destinationCountry ? { destination: { country: destinationCountry } } : {}),
    });
    for (const [id, result] of results) {
      const view = shopperView(
        result.computed,
        context.channel.displayMode,
        result.maxQuantityPerOrder,
      );
      out.set(id, {
        ...view,
        preorder:
          result.kind === 'preorder' && result.preorder
            ? {
                end_at: result.preorder.endsAt ? result.preorder.endsAt.toISOString() : null,
                remaining:
                  context.channel.displayMode === 'exact' ? finite(result.preorder.room) : null,
              }
            : null,
      });
    }
    return out;
  }

  async quantities(
    variantIds: readonly string[],
    channelId: string,
    country: string | undefined,
  ): Promise<Map<string, number | null>> {
    const described = await this.describe(variantIds, channelId, country);
    return new Map([...described].map(([id, stock]) => [id, stock.quantity_available]));
  }
}

/** Resolves a public channel id to its uuid (for callers that hold the public form). */
export const channelUuid = (ref: string): string | undefined => decodePublicId('chn', ref);
