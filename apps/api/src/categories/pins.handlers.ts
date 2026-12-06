import {
  categoryError,
  decodePublicId,
  MAX_CATEGORY_PINS,
  type categoryPinProducts,
  type categorySetPins,
  type categoryUnpinProducts,
} from '@commerce/contracts';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import type { CategoryDependencies } from './ports.js';
import { productsInCategory, readPins, writePins } from './pins.js';
import { findCategory, lockTree } from './tree.js';

// F08 §9.2 pins (slice F08.4).

export function pinHandlers(deps: CategoryDependencies) {
  const rawProducts = (refs: readonly string[]): string[] => {
    const ids: string[] = [];
    for (const ref of refs) {
      const id = decodePublicId('prd', ref);
      if (id === undefined) throw categoryError('PRODUCT_NOT_IN_CATEGORY', 'product_id', { ref });
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  };

  const audit = async (
    context: Parameters<OperationHandler<typeof categorySetPins>>[1],
    operation: string,
    category: { id: string; name: string },
    after: readonly string[],
  ) =>
    writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'category', id: category.id, display: category.name },
      context: { pins: after.length },
    });

  const pin: OperationHandler<typeof categoryPinProducts> = async (input, context) => {
    const environment = environmentOf(context);
    await lockTree(environment.id);
    const category = await findCategory(environment.id, input.id, { field: 'id' });
    const items = input.items.map((item) => ({
      id: rawProducts([item.product_id])[0] as string,
      position: item.position,
    }));
    const inside = await productsInCategory(
      environment.id,
      category.path,
      items.map((item) => item.id),
    );
    for (const item of items) {
      if (!inside.has(item.id)) {
        throw categoryError('PRODUCT_NOT_IN_CATEGORY', 'items', {
          product_id: item.id,
          category_id: category.id,
        });
      }
    }
    const current = await readPins(environment.id, category.id);
    const moving = new Set(items.map((item) => item.id));
    const next = current.filter((id) => !moving.has(id));
    // Insert in ascending position order so each lands where it was asked to once the earlier ones
    // are in place.
    for (const item of [...items].sort((a, b) => a.position - b.position)) {
      next.splice(Math.min(item.position - 1, next.length), 0, item.id);
    }
    if (next.length > MAX_CATEGORY_PINS) {
      throw categoryError('TOO_MANY_PINS', 'items', { max: MAX_CATEGORY_PINS });
    }
    const pins = await writePins(environment.id, category.id, next, context);
    await audit(context, 'category.pin_products', category, next);
    return { pins };
  };

  const unpin: OperationHandler<typeof categoryUnpinProducts> = async (input, context) => {
    const environment = environmentOf(context);
    await lockTree(environment.id);
    const category = await findCategory(environment.id, input.id, { field: 'id' });
    const gone = new Set(rawProducts(input.product_ids));
    const current = await readPins(environment.id, category.id);
    const next = current.filter((id) => !gone.has(id));
    const pins = await writePins(environment.id, category.id, next, context);
    await audit(context, 'category.unpin_products', category, next);
    return { pins };
  };

  const set: OperationHandler<typeof categorySetPins> = async (input, context) => {
    const environment = environmentOf(context);
    await lockTree(environment.id);
    const category = await findCategory(environment.id, input.id, { field: 'id' });
    const ordered = rawProducts(input.product_ids);
    const inside = await productsInCategory(environment.id, category.path, ordered);
    for (const id of ordered) {
      if (!inside.has(id)) {
        throw categoryError('PRODUCT_NOT_IN_CATEGORY', 'product_ids', {
          product_id: id,
          category_id: category.id,
        });
      }
    }
    const pins = await writePins(environment.id, category.id, ordered, context);
    await audit(context, 'category.set_pins', category, ordered);
    return { pins };
  };

  return { pin, unpin, set };
}
