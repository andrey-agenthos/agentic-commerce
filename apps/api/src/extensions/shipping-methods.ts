import {
  checkoutFilterShippingMethods,
  orderFilterShippingMethods,
  shippingListMethodsForCheckout,
  type ExtensionPoint,
} from '@commerce/contracts';
import { currentScope } from '@commerce/db';
import type { z } from 'zod';
import type { ShippingAppAnswer, ShippingAppExtensions } from '../shipping/ports.js';
import type { ExtensionOutcome, SyncExtensionClient } from './client.js';

/**
 * F17.6 the shipping chain points (F17 §9.9) over the sync extension framework (F04.11): every
 * active sync endpoint subscribed to the point answers, in priority order. Called inside F17's
 * scope; outside an environment scope no app is asked.
 */
export class AppShippingExtensions implements ShippingAppExtensions {
  constructor(private readonly client: SyncExtensionClient) {}

  async #chain<P extends ExtensionPoint>(
    point: P,
    data: z.input<P['request']>,
  ): Promise<ShippingAppAnswer<z.output<P['response']>>[]> {
    const scope = currentScope();
    if (scope?.kind !== 'environment') return [];
    const outcomes: ExtensionOutcome<z.output<P['response']>>[] = await this.client.callChain(
      point,
      { environment: { id: scope.environmentId, organizationId: scope.organizationId } },
      data,
    );
    return outcomes.map((outcome) =>
      outcome.ok
        ? { ok: true, appId: outcome.appId, value: outcome.value }
        : { ok: false, appId: outcome.appId, reason: outcome.reason },
    );
  }

  listMethods(data: Record<string, unknown>) {
    return this.#chain(shippingListMethodsForCheckout, data);
  }

  filterMethods(purpose: 'checkout' | 'order', data: Record<string, unknown>) {
    return this.#chain(
      purpose === 'checkout' ? checkoutFilterShippingMethods : orderFilterShippingMethods,
      data,
    );
  }
}
