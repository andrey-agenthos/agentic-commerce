import { decodePublicId } from '@commerce/contracts';
import {
  PendingAttributeAssignments,
  type AttributeAssignments,
  type AttributeEntry,
  type AttributeOwner,
  type MissingAttribute,
  type VariantSelection,
} from '../../src/products/ports.js';

/**
 * An in-memory stand-in for the F06.6 assignment service. An entry is
 * `{ attribute: 'atr_…', value: '<key>' }`; `value: null` clears. Which attributes are required
 * and how many selection axes a type has still come from the product type tables.
 */
export class FakeAssignments implements AttributeAssignments {
  readonly #values = new Map<string, Map<string, string>>();
  readonly #definitions = new PendingAttributeAssignments();

  set(
    owner: AttributeOwner,
    entries: readonly AttributeEntry[],
  ): Promise<Record<string, [unknown, unknown]>> {
    const held = this.#values.get(owner.id) ?? new Map<string, string>();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const entry of entries) {
      const id = decodePublicId('atr', entry.attribute) ?? entry.attribute;
      const before = held.get(id) ?? null;
      const value = entry['value'];
      if (value === null || value === undefined) held.delete(id);
      else held.set(id, typeof value === 'string' ? value : JSON.stringify(value));
      changes[entry.attribute] = [before, value ?? null];
    }
    this.#values.set(owner.id, held);
    return Promise.resolve(changes);
  }

  async missingRequired(owners: readonly AttributeOwner[]): Promise<MissingAttribute[]> {
    const all = await this.#definitions.missingRequired(owners);
    return all.filter((item) => !this.#values.get(item.owner.id)?.has(item.attribute));
  }

  async selection(variantIds: readonly string[]): Promise<Map<string, VariantSelection>> {
    const base = await this.#definitions.selection(variantIds);
    const out = new Map<string, VariantSelection>();
    for (const [id, state] of base) {
      const held = this.#values.get(id) ?? new Map<string, string>();
      out.set(id, {
        axes: state.axes,
        pairs: [...held].map(([attributeId, key]) => ({ attributeId, key })),
      });
    }
    return out;
  }
}
