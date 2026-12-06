import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { recountAllCategories, removeStaleCategoryPins, runInScope } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F08 `catalog_membership` consumer (BR-F08-23, §8.4): when a product's categories change, are
 * deleted or restored, or a subtree moves, the counters of the categories are recounted and the
 * pins of products that are no longer in their category (nor a descendant) are removed, with a
 * `category.pins_changed` event per category. The recount runs for the whole environment; a
 * per-category debounce is a later optimisation.
 */

const WATCHED = ['product.updated', 'product.deleted', 'product.restored', 'category.moved'];

/** `product.updated` only matters when the categories changed. */
export function affectsMembership(envelope: EventEnvelope): boolean {
  if (envelope.type !== 'product.updated') return true;
  const changes = envelope.changes ?? {};
  return 'primary_category_id' in changes || 'additional_category_ids' in changes;
}

export async function removeStalePins(environmentId: string): Promise<number> {
  const changed = await removeStaleCategoryPins(environmentId);
  for (const { categoryId, pins } of changed) {
    await emitEvent({
      type: 'category.pins_changed',
      subject: { id: categoryId },
      data: {
        category_id: encodePublicId('cat', categoryId),
        pins: pins.map((pin) => ({
          product_id: encodePublicId('prd', pin.productId),
          position: pin.position,
        })),
      },
      actor: { type: 'system', id: null },
    });
  }
  return changed.length;
}

export const catalogMembershipConsumer: ConsumerDefinition = {
  key: 'catalog_membership',
  types: WATCHED,
  async handle(envelope, { scope }) {
    if (!affectsMembership(envelope)) return;
    if (scope.kind !== 'environment') return;
    await runInScope(scope, async () => {
      await removeStalePins(scope.environmentId);
      await recountAllCategories(scope.environmentId);
    });
  },
};
