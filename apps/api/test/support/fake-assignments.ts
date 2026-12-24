import { ApiError, decodePublicId, encodePublicId, slugify } from '@commerce/contracts';
import { and, db, eq, schema } from '@commerce/db';
import { findAttribute, findValue } from '../../src/attributes/support.js';
import type { OperationContext } from '../../src/gateway/handlers.js';
import {
  PendingAttributeAssignments,
  type AttributeAssignments,
  type AttributeEntry,
  type AttributeOwner,
  type AxisValueInput,
  type HeldValue,
  type MissingAttribute,
  type ResolvedAxis,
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

  /** The fake keeps bare keys, not values, so the outputs embed nothing. */
  assigned() {
    return this.#definitions.assigned();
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

  /** Dropdown axes only: an existing value by id or `slug:`, or a new one (needs `attributes:write`). */
  async resolveAxis(
    axis: { attribute: string; values: readonly AxisValueInput[] },
    context: OperationContext,
    options: { create: boolean },
  ): Promise<ResolvedAxis> {
    const environmentId = context.environment?.id as string;
    const attribute = await findAttribute(environmentId, axis.attribute, { field: 'axes' });
    const values: ResolvedAxis['values'] = [];
    for (const value of axis.values) {
      if (typeof value === 'string') {
        const row = await findValue(environmentId, attribute, value, { field: 'axes' });
        const key = encodePublicId('atv', row.id);
        values.push({
          key,
          slug: row.slug ?? '',
          code: row.external_reference ?? row.slug ?? '',
          name: row.name,
          isNew: false,
          entry: { attribute: encodePublicId('atr', attribute.id), value: key },
        });
        continue;
      }
      const slug = slugify(value.new);
      const [existing] = await db
        .select()
        .from(schema.attributeValue)
        .where(
          and(
            eq(schema.attributeValue.attribute_id, attribute.id),
            eq(schema.attributeValue.slug, slug),
          ),
        )
        .limit(1);
      if (existing) {
        const key = encodePublicId('atv', existing.id);
        values.push({
          key,
          slug,
          code: slug,
          name: existing.name,
          isNew: false,
          entry: { attribute: encodePublicId('atr', attribute.id), value: key },
        });
        continue;
      }
      if (!context.principal.permissions.has('attributes:write')) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { required: ['attributes:write'] },
        });
      }
      let key: string | null = null;
      if (options.create) {
        const [row] = await db
          .insert(schema.attributeValue)
          .values({
            environment_id: environmentId,
            attribute_id: attribute.id,
            value_kind: 'dropdown',
            name: value.new,
            slug,
          })
          .returning();
        key = encodePublicId('atv', (row as { id: string }).id);
      }
      values.push({
        key,
        slug,
        code: slug,
        name: value.new,
        isNew: true,
        entry: { attribute: encodePublicId('atr', attribute.id), value: key },
      });
    }
    return {
      attribute: { id: attribute.id, slug: attribute.slug, name: attribute.name },
      values,
    };
  }

  held(owners: readonly AttributeOwner[]): Promise<HeldValue[]> {
    const out: HeldValue[] = [];
    for (const owner of owners) {
      for (const [attribute, key] of this.#values.get(owner.id) ?? []) {
        out.push({ owner, attribute, key, preview: key });
      }
    }
    return Promise.resolve(out);
  }

  remove(owner: AttributeOwner, attributes: readonly string[]): Promise<void> {
    const held = this.#values.get(owner.id);
    for (const attribute of attributes) held?.delete(attribute);
    return Promise.resolve();
  }

  copy(pairs: readonly { from: AttributeOwner; to: AttributeOwner }[]): Promise<void> {
    for (const { from, to } of pairs) {
      this.#values.set(to.id, new Map(this.#values.get(from.id) ?? []));
    }
    return Promise.resolve();
  }

  clear(owners: readonly AttributeOwner[]): Promise<void> {
    for (const owner of owners) this.#values.delete(owner.id);
    return Promise.resolve();
  }

  /** What the test wants to know: the attribute ids the owner holds. */
  heldBy(ownerId: string): string[] {
    return [...(this.#values.get(ownerId)?.keys() ?? [])];
  }
}
