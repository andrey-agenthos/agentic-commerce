import { merchandisingError } from '@commerce/contracts';
import { and, asc, db, eq, schema } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { CheckoutBundleChild, CheckoutBundles } from '../checkout/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { allocationWeights, toCents, type AllocationMethod } from './bundle-pricing.js';

// F11's side of BR-F15-06 (F11.14): the children of one bundle unit for the checkout, with the
// §8.10.4 weights F15 allocates the parent's total by (step 5b). Fixed components and optional
// ones by `default_selected`; a choice group needs `bundle_choices`, which `lines_add` does not
// take yet, so it answers BUNDLE_CHOICES_REQUIRED.

export class F11CheckoutBundles implements CheckoutBundles {
  async composition(
    context: OperationContext,
    bundle: { variantId: string; productId: string },
    prices: (variantIds: readonly string[]) => Promise<ReadonlyMap<string, string | null>>,
  ): Promise<CheckoutBundleChild[]> {
    const environmentId = environmentOf(context).id;
    const components = await db
      .select()
      .from(schema.bundleComponent)
      .where(
        and(
          eq(schema.bundleComponent.environment_id, environmentId),
          eq(schema.bundleComponent.bundle_variant_id, bundle.variantId),
        ),
      )
      .orderBy(asc(schema.bundleComponent.sort_order), asc(schema.bundleComponent.created_at));
    const chosen = components.filter((row) => !row.is_optional || row.default_selected);
    const group = chosen.find((row) => row.component_variant_id === null);
    if (group) {
      throw merchandisingError('BUNDLE_CHOICES_REQUIRED', 'lines', {
        choice_group_id: group.choice_group_id,
      });
    }
    const children = chosen.map((row) => ({
      variant_id: row.component_variant_id as string,
      quantity: row.quantity,
      component_id: row.id,
      choice_group_id: null,
      manual_weight: row.allocation_weight,
    }));
    if (children.length === 0) return [];
    const [definition] = await db
      .select({ allocation_method: schema.bundleDefinition.allocation_method })
      .from(schema.bundleDefinition)
      .where(
        and(
          eq(schema.bundleDefinition.environment_id, environmentId),
          eq(schema.bundleDefinition.product_id, bundle.productId),
        ),
      );
    const method: AllocationMethod = definition?.allocation_method ?? 'list_price';
    const listed = await prices(children.map((child) => child.variant_id));
    const cents = new Map<string, number>();
    for (const [variant, price] of listed) if (price !== null) cents.set(variant, toCents(price));
    // `cost` needs `products:read_cost` per channel, which the checkout does not have: list price.
    const weights = allocationWeights(
      method === 'cost' ? 'list_price' : method,
      children,
      cents,
      new Map(),
    );
    return children.map((child, index) => ({
      variantId: child.variant_id,
      quantityPerBundle: child.quantity,
      componentId: child.component_id,
      choiceGroupId: null,
      allocationWeight: String(weights[index] ?? 0),
    }));
  }
}
