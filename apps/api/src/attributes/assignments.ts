import {
  ApiError,
  attributeError,
  decodePublicId,
  encodePublicId,
  type AssignedAttribute,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type {
  AttributeAssignments,
  AttributeEntry,
  AttributeOwner,
  AxisValueInput,
  HeldValue,
  StorefrontAttribute,
  StorefrontOptions,
  StorefrontSelection,
  MissingAttribute,
  ResolvedAxis,
  ResolvedAxisValue,
  VariantSelection,
} from '../products/ports.js';
import {
  allowedAttributes,
  assignmentTable,
  describeHeld,
  heldRows,
  loadOwner,
  OWNER_KINDS,
  refreshUsage,
  selectionKey,
  uuidArray,
  type AllowedAttribute,
  type OwnerInfo,
  type OwnerKind,
  type OwnerRef,
} from './assignment-store.js';
import { saveOwnedValue } from './owned.js';
import type { AttributeDependencies } from './ports.js';
import { ensureReferenceRows, validateReferences } from './references.js';
import { isReferenceType, slugBase } from './rules.js';
import { emit, environmentOf, findAttribute, omit, valueEventData } from './support.js';
import { assignedAttributesOf } from './admin-projection.js';
import {
  attributeTexts,
  elementOf,
  prepare,
  storefrontAttributesByOwner,
  storefrontAttributesOf,
  storefrontSelectionOf,
} from './storefront-projection.js';
import { textTranslationsOf, translateTexts, type TextTranslation } from './text-translations.js';
import { canonical } from './validation/decimal.js';
import { OWNED_TYPES, validateOwnedValue, type ValidatedValue } from './validation/validate.js';
import { insertChoiceValues, MAX_VALUES_PER_ATTRIBUTE } from './values.js';

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

/** What `set` is told about the write: a create applies the attribute defaults (BR-F06-37). */
export type SetOptions = { create?: boolean };

type ChoiceItem = { id: string } | { create: string; swatchHex?: string | undefined };
type Planned =
  | { attribute: AttributeRow; field: string; kind: 'clear' }
  | { attribute: AttributeRow; field: string; kind: 'choice'; items: ChoiceItem[] }
  | {
      attribute: AttributeRow;
      field: string;
      kind: 'reference';
      targets: Parameters<typeof ensureReferenceRows>[2];
    }
  | { attribute: AttributeRow; field: string; kind: 'owned'; validated: ValidatedValue };

export type PageFacet = {
  slug: string;
  name: string;
  input_type: string;
  values: { slug: string; name: string; count: number }[];
};

const attributeRef = (attribute: Pick<AttributeRow, 'id' | 'slug'>) => ({
  id: encodePublicId('atr', attribute.id),
  slug: attribute.slug,
});

const invalidValue = (field: string, attribute: AttributeRow, reason: string) =>
  attributeError('ATTRIBUTE_VALUE_INVALID', field, { attribute: attributeRef(attribute), reason });

/**
 * F06 §8.1: the only writer of `product_attribute_value`, `variant_attribute_value`,
 * `page_attribute_value` and the owned value rows. F07 and F21 reach it through the
 * `AttributeAssignments` port; F06 operations (`attribute.bulk_assign`) call it directly.
 */
export class DatabaseAttributeAssignments implements AttributeAssignments {
  constructor(private readonly deps: AttributeDependencies) {}

  // -------------------------------------------------------------------------------------------
  // set

  async set(
    owner: AttributeOwner,
    entries: readonly AttributeEntry[],
    context: OperationContext,
    options: SetOptions = {},
  ): Promise<Record<string, [unknown, unknown]>> {
    const environment = environmentOf(context);
    const info = await loadOwner(owner);
    if (!info) throw new ApiError({ code: 'NOT_FOUND' });
    const allowed = await allowedAttributes(owner.kind, info.typeId);

    const errors: ApiError[] = [];
    const seen = new Set<string>();
    const plan: Planned[] = [];
    const heldBefore = await heldRows(owner.kind, [owner.id], null);
    const heldIds = new Set((heldBefore.get(owner.id) ?? []).map((row) => row.value.id));

    for (const [index, entry] of entries.entries()) {
      const field = `attributes[${String(index)}]`;
      try {
        const attribute = await this.resolveAttribute(environment.id, entry.attribute, field);
        if (seen.has(attribute.id)) {
          throw new ApiError({
            code: 'INVALID',
            field: `${field}.attribute`,
            details: { reason: 'duplicate_attribute' },
          });
        }
        seen.add(attribute.id);
        if (!allowed.has(attribute.id)) {
          throw attributeError(
            owner.kind === 'page' ? 'ATTRIBUTE_NOT_IN_TYPE' : 'ATTRIBUTE_NOT_IN_PRODUCT_TYPE',
            `${field}.attribute`,
            { attribute: attributeRef(attribute) },
          );
        }
        plan.push(await this.plan(context, info, attribute, entry, field, heldIds));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        errors.push(error);
      }
    }
    if (options.create === true) {
      for (const entry of defaultEntries(allowed, seen)) {
        try {
          const attribute = allowed.get(decodePublicId('atr', entry.attribute) ?? '')?.attribute;
          if (!attribute) continue;
          plan.push(
            await this.plan(context, info, attribute, entry, `defaults.${attribute.slug}`, heldIds),
          );
        } catch (error) {
          // A default that no longer fits (archived value, removed target) is left out, not an error.
          if (!(error instanceof ApiError)) throw error;
        }
      }
    }
    if (errors.length > 0) {
      throw new ApiError(
        errors.flatMap((error) =>
          error.items.map((item) => ({
            code: item.code,
            message: item.message,
            messageKey: item.message_key,
            ...(item.field === undefined ? {} : { field: item.field }),
            ...(item.params === undefined ? {} : { params: item.params }),
            ...(item.details === undefined ? {} : { details: item.details }),
          })),
        ),
        { status: errors[0]?.status ?? 422 },
      );
    }

    // Writes, in the caller's transaction (BR-F06-38).
    const changes: Record<string, [unknown, unknown]> = {};
    const touched: string[] = [];
    for (const item of plan) {
      const before = describeHeld(
        item.attribute,
        (heldBefore.get(owner.id) ?? []).filter((row) => row.attributeId === item.attribute.id),
      );
      const oldIds = (heldBefore.get(owner.id) ?? [])
        .filter((row) => row.attributeId === item.attribute.id)
        .map((row) => row.value.id);
      const valueIds = await this.write(context, info, item);
      touched.push(...oldIds, ...valueIds);
      const after = await heldRows(owner.kind, [owner.id], [item.attribute.id]);
      const now = describeHeld(item.attribute, after.get(owner.id) ?? []);
      if (JSON.stringify(before) !== JSON.stringify(now)) {
        changes[item.attribute.slug] = [before, now];
      }
    }
    await refreshUsage(touched);
    return changes;
  }

  private async resolveAttribute(
    environmentId: string,
    reference: string,
    field: string,
  ): Promise<AttributeRow> {
    try {
      return await findAttribute(environmentId, reference, { field: `${field}.attribute` });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw error;
    }
  }

  /** Validates one entry against its attribute (§8.2); nothing is written. */
  private async plan(
    context: OperationContext,
    info: OwnerInfo,
    attribute: AttributeRow,
    entry: AttributeEntry,
    field: string,
    heldIds: ReadonlySet<string>,
  ): Promise<Planned> {
    const keys = Object.keys(entry).filter((key) => key !== 'attribute');
    if (keys.length !== 1) throw invalidValue(field, attribute, 'exactly_one_value_key');
    const key = keys[0] as string;
    if (key !== attribute.input_type) {
      throw invalidValue(`${field}.${key}`, attribute, 'input_key_does_not_match_input_type');
    }
    const raw = entry[key];
    const valueField = `${field}.${key}`;
    const type = attribute.input_type;

    if (OWNED_TYPES.includes(type)) {
      const validated = await validateOwnedValue(
        { attribute, field: valueField, assets: this.deps.assets, store: this.deps.store },
        raw,
      );
      return validated.kind === 'clear'
        ? { attribute, field, kind: 'clear' }
        : { attribute, field, kind: 'owned', validated };
    }
    if (isReferenceType(type)) {
      const targets = await validateReferences(
        {
          attribute,
          field: valueField,
          targets: this.deps.targets,
          owner: { kind: info.kind, id: info.id, productId: info.productId ?? undefined },
        },
        raw,
      );
      return targets.length === 0
        ? { attribute, field, kind: 'clear' }
        : { attribute, field, kind: 'reference', targets };
    }
    if (type === 'boolean') {
      if (raw === null || raw === undefined) return { attribute, field, kind: 'clear' };
      if (typeof raw !== 'boolean') throw invalidValue(valueField, attribute, 'not_a_boolean');
      const [row] = await db
        .select({ id: schema.attributeValue.id })
        .from(schema.attributeValue)
        .where(
          sql`${schema.attributeValue.attribute_id} = ${attribute.id}
            and ${schema.attributeValue.boolean_value} = ${raw}`,
        )
        .limit(1);
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      return { attribute, field, kind: 'choice', items: [{ id: row.id }] };
    }

    // dropdown, swatch, multiselect
    const multi = type === 'multiselect';
    let tokens: unknown[];
    if (raw === null || raw === undefined) tokens = [];
    else if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw invalidValue(valueField, attribute, 'not_an_object');
    } else if (multi) {
      const values = (raw as { values?: unknown }).values;
      if (values !== undefined && values !== null && !Array.isArray(values)) {
        throw invalidValue(valueField, attribute, 'values_must_be_a_list');
      }
      tokens = (values as unknown[] | null | undefined) ?? [];
    } else {
      const value = (raw as { value?: unknown }).value;
      tokens = value === undefined || value === null || value === '' ? [] : [value];
    }
    if (tokens.length === 0) return { attribute, field, kind: 'clear' };
    const config = attribute.input_config;
    if (multi) {
      const max = Number(config['max_values'] ?? 100);
      const min = Number(config['min_values'] ?? 0);
      if (tokens.length > max) {
        throw attributeError('TOO_MANY_VALUES', valueField, {
          attribute: attributeRef(attribute),
          max,
        });
      }
      if (tokens.length < min) {
        throw attributeError('TOO_FEW_VALUES', valueField, {
          attribute: attributeRef(attribute),
          min,
        });
      }
    }
    const items: ChoiceItem[] = [];
    const seen = new Set<string>();
    for (const [position, token] of tokens.entries()) {
      const at = multi ? `${valueField}.values[${String(position)}]` : `${valueField}.value`;
      const item = await this.resolveToken(context, attribute, token, at, heldIds);
      const identity = 'id' in item ? item.id : `new:${item.create.toLowerCase()}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      items.push(item);
    }
    return { attribute, field, kind: 'choice', items };
  }

  /** §8.1.1 `resolve_choice`: an id, `slug:`, `ext:` or `{new}` to a value of the attribute. */
  private async resolveToken(
    context: OperationContext,
    attribute: AttributeRow,
    token: unknown,
    field: string,
    heldIds: ReadonlySet<string>,
  ): Promise<ChoiceItem> {
    const environment = environmentOf(context);
    const archived = (row: ValueRow): ChoiceItem => {
      if (row.is_archived && !heldIds.has(row.id)) {
        throw attributeError('VALUE_ARCHIVED', field, { attribute: attributeRef(attribute) });
      }
      return { id: row.id };
    };
    if (typeof token === 'string') {
      const found = await this.findChoice(environment.id, attribute, token);
      if (found) return archived(found);
      const id = decodePublicId('atv', token);
      if (id) {
        const [elsewhere] = await db
          .select({ id: schema.attributeValue.id })
          .from(schema.attributeValue)
          .where(sql`${schema.attributeValue.id} = ${id}`)
          .limit(1);
        if (elsewhere) {
          throw attributeError('VALUE_NOT_IN_ATTRIBUTE', field, {
            attribute: attributeRef(attribute),
          });
        }
      }
      throw new ApiError({ code: 'NOT_FOUND', field });
    }
    if (
      token &&
      typeof token === 'object' &&
      typeof (token as { new?: unknown }).new === 'string'
    ) {
      const name = (token as { new: string }).new.normalize('NFC').trim().replace(/\s+/g, ' ');
      if (name === '' || name.length > 255) {
        throw invalidValue(field, attribute, 'invalid_name');
      }
      const [existing] = await db
        .select()
        .from(schema.attributeValue)
        .where(
          sql`${schema.attributeValue.attribute_id} = ${attribute.id}
            and (lower(${schema.attributeValue.name}) = lower(${name})
              or ${schema.attributeValue.slug} = ${slugBase(name, 'value')})`,
        )
        .limit(1);
      if (existing) return archived(existing);
      const config = attribute.input_config;
      if (attribute.input_type === 'swatch' || config['allow_inline_values'] === false) {
        throw attributeError('INLINE_VALUE_CREATION_DISABLED', field, {
          attribute: attributeRef(attribute),
        });
      }
      const required =
        (config['inline_values_require_permission'] as string | undefined) ??
        (attribute.attribute_type === 'page_type' ? 'pages:write' : 'products:write');
      if (!context.principal.permissions.has(required)) {
        throw new ApiError({ code: 'PERMISSION_DENIED', field, details: { required: [required] } });
      }
      if (attribute.value_count >= MAX_VALUES_PER_ATTRIBUTE) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          field,
          details: { max: MAX_VALUES_PER_ATTRIBUTE },
        });
      }
      return { create: name };
    }
    throw invalidValue(field, attribute, 'not_a_value');
  }

  /** The public ids of the values `tokens` name (ids, `slug:`, `ext:`); tokens that match nothing are dropped. */
  async choiceIds(
    environmentId: string,
    attribute: AttributeRow,
    tokens: readonly unknown[],
  ): Promise<string[]> {
    const out: string[] = [];
    for (const token of tokens) {
      if (typeof token !== 'string') continue;
      const row = await this.findChoice(environmentId, attribute, token);
      if (row) out.push(encodePublicId('atv', row.id));
    }
    return out;
  }

  private async findChoice(
    environmentId: string,
    attribute: AttributeRow,
    token: string,
  ): Promise<ValueRow | undefined> {
    let where;
    if (token.startsWith('slug:')) {
      const slug = token.slice(5);
      where = sql`(${schema.attributeValue.slug} = ${slug} or ${slug} = any(${schema.attributeValue.previous_slugs}))`;
    } else if (token.startsWith('ext:')) {
      where = sql`${schema.attributeValue.external_reference} = ${token.slice(4)}`;
    } else {
      const id = decodePublicId('atv', token);
      if (!id) return undefined;
      where = sql`${schema.attributeValue.id} = ${id}`;
    }
    const [row] = await db
      .select()
      .from(schema.attributeValue)
      .where(
        sql`${schema.attributeValue.environment_id} = ${environmentId}
          and ${schema.attributeValue.attribute_id} = ${attribute.id} and ${where}`,
      )
      .limit(1);
    return row;
  }

  /** Writes one planned attribute; returns the ids of the values the owner holds for it afterwards. */
  private async write(
    context: OperationContext,
    info: OwnerInfo,
    item: Planned,
  ): Promise<string[]> {
    const { attribute } = item;
    const owner = { kind: info.kind, id: info.id } as const;
    if (item.kind === 'clear') {
      if (OWNED_TYPES.includes(attribute.input_type)) {
        await saveOwnedValue(
          context,
          attribute,
          owner,
          { kind: 'clear' },
          this.deps.assets,
          item.field,
        );
      } else {
        await this.setAssignments(info, attribute.id, []);
      }
      return [];
    }
    if (item.kind === 'owned') {
      const saved = await saveOwnedValue(
        context,
        attribute,
        owner,
        item.validated,
        this.deps.assets,
        `${item.field}.${attribute.input_type}`,
      );
      const ids = saved ? [saved.id] : [];
      await this.setAssignments(info, attribute.id, ids);
      return ids;
    }
    if (item.kind === 'reference') {
      const rows = await ensureReferenceRows(context, attribute, item.targets);
      const ids = rows.map((row) => row.id);
      await this.setAssignments(info, attribute.id, ids);
      return ids;
    }
    const ids: string[] = [];
    for (const choice of item.items) {
      if ('id' in choice) {
        ids.push(choice.id);
        continue;
      }
      ids.push(await this.createInline(context, attribute, choice.create));
    }
    await this.setAssignments(info, attribute.id, [...new Set(ids)]);
    return ids;
  }

  private async createInline(
    context: OperationContext,
    attribute: AttributeRow,
    name: string,
  ): Promise<string> {
    const result = await insertChoiceValues(context, attribute, [{ name }], this.deps.assets, {
      skipExisting: false,
      fieldPrefix: () => '',
      collectErrors: false,
    });
    const created = result.created[0];
    if (!created) throw new ApiError({ code: 'INTERNAL' });
    await emit(context, 'attribute.value.created', created.id, {
      attribute: attributeRef(attribute),
      value: valueEventData(created),
      source: 'inline',
    });
    return created.id;
  }

  /** Replace semantics (BR-F06-32): the owner holds exactly `valueIds` for the attribute, in that order. */
  private async setAssignments(
    info: OwnerInfo,
    attributeId: string,
    valueIds: readonly string[],
  ): Promise<void> {
    const table = assignmentTable(info.kind);
    await db.execute(
      sql`delete from ${table.name} where ${table.owner} = ${info.id}::uuid and attribute_id = ${attributeId}::uuid
        and attribute_value_id <> all(${uuidArray(valueIds)})`,
    );
    for (const [position, valueId] of valueIds.entries()) {
      if (info.kind !== 'variant') {
        await db.execute(
          sql`insert into ${table.name} (environment_id, ${table.owner}, attribute_id, attribute_value_id, sort_order)
            values (${info.environmentId}::uuid, ${info.id}::uuid, ${attributeId}::uuid, ${valueId}::uuid, ${position})
            on conflict (${table.owner}, attribute_id, attribute_value_id) do update set sort_order = excluded.sort_order`,
        );
      } else {
        await db.execute(
          sql`insert into variant_attribute_value (environment_id, variant_id, product_id, attribute_id, attribute_value_id, sort_order)
            values (${info.environmentId}::uuid, ${info.id}::uuid, ${info.productId}::uuid, ${attributeId}::uuid, ${valueId}::uuid, ${position})
            on conflict (variant_id, attribute_id, attribute_value_id) do update set sort_order = excluded.sort_order`,
        );
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Reads

  /** §8.5 `missing_required` for each owner. */
  async missingRequired(owners: readonly AttributeOwner[]): Promise<MissingAttribute[]> {
    const out: MissingAttribute[] = [];
    for (const kind of OWNER_KINDS) {
      const ids = owners.filter((owner) => owner.kind === kind).map((owner) => owner.id);
      if (ids.length === 0) continue;
      out.push(...(await missingRequiredOf(kind, ids)));
    }
    // Keep the caller's owner order.
    const order = new Map(owners.map((owner, index) => [`${owner.kind}:${owner.id}`, index]));
    return out.sort(
      (a, b) =>
        (order.get(`${a.owner.kind}:${a.owner.id}`) ?? 0) -
        (order.get(`${b.owner.kind}:${b.owner.id}`) ?? 0),
    );
  }

  assigned(
    kind: AttributeOwner['kind'],
    typeId: string,
    ownerIds: readonly string[],
  ): Promise<Map<string, AssignedAttribute[]>> {
    return assignedAttributesOf(this.deps, kind, typeId, ownerIds);
  }

  storefrontAttributes(
    owner: AttributeOwner,
    options?: StorefrontOptions,
  ): Promise<StorefrontAttribute[]> {
    return storefrontAttributesOf(this.deps, owner, options);
  }

  /** What pages of one type show, by raw page id (F21 lists). */
  storefrontPages(
    pageTypeId: string,
    pageIds: readonly string[],
    options?: StorefrontOptions,
  ): Promise<Map<string, StorefrontAttribute[]>> {
    return storefrontAttributesByOwner(this.deps, 'page', pageTypeId, pageIds, options);
  }

  /**
   * The values the pages of `pages` (a query of page ids) hold of each attribute, with how many
   * pages hold them. Values without a slug (free text, numbers, dates) are no filter values.
   */
  async pageFacets(
    attributes: readonly AttributeRow[],
    pages: SQL,
    options: StorefrontOptions,
  ): Promise<PageFacet[]> {
    if (attributes.length === 0) return [];
    const ids = attributes.map((attribute) => attribute.id);
    const counted = await db.execute<{ id: string; n: number }>(
      sql`select x.attribute_value_id as id, count(*)::int as n from page_attribute_value x
        join attribute_value v on v.id = x.attribute_value_id
        where x.attribute_id = any(${uuidArray(ids)}) and v.slug is not null and x.page_id in (${pages})
        group by x.attribute_value_id`,
    );
    const counts = new Map(counted.rows.map((row) => [row.id, row.n]));
    const values =
      counts.size === 0
        ? []
        : await db
            .select()
            .from(schema.attributeValue)
            .where(sql`${schema.attributeValue.id} = any(${uuidArray([...counts.keys()])})`)
            .orderBy(schema.attributeValue.sort_order, schema.attributeValue.name);
    const rows = values.map((value) => ({ attributeId: value.attribute_id, value, sort: 0 }));
    const byId = new Map(attributes.map((attribute) => [attribute.id, attribute]));
    const projector = await prepare(this.deps, options, byId, rows);
    const texts = await attributeTexts(ids, options.locale);
    return attributes.map((attribute) => ({
      slug: attribute.slug,
      name: texts.get(attribute.id)?.name ?? attribute.name,
      input_type: attribute.input_type,
      values: values
        .filter((value) => value.attribute_id === attribute.id)
        .flatMap((value) => {
          // A reference whose target the channel does not show is left out.
          const element = elementOf(projector, attribute, value);
          return element && value.slug !== null
            ? [{ slug: value.slug, name: element.name, count: counts.get(value.id) ?? 0 }]
            : [];
        }),
    }));
  }

  /** The texts an owner holds, in another language (§5.13.5, §5.13.6). */
  translate(
    owner: OwnerRef,
    entries: readonly AttributeEntry[],
    into: Parameters<typeof translateTexts>[3],
    context: OperationContext,
  ): Promise<void> {
    return translateTexts(this.deps, owner, entries, into, context);
  }

  /** The translated texts the owners hold, drafts included. */
  translations(kind: OwnerKind, ownerIds: readonly string[]): Promise<TextTranslation[]> {
    return textTranslationsOf(kind, ownerIds);
  }

  /** Which products, pages, categories… the reference attributes of the owners name. */
  async references(
    kind: 'product' | 'page',
    ownerIds: readonly string[],
  ): Promise<{ ownerId: string; attribute: string; entity: schema.EntityType; id: string }[]> {
    if (ownerIds.length === 0) return [];
    const table = assignmentTable(kind);
    const found = await db.execute<{
      owner: string;
      slug: string;
      entity: schema.EntityType;
      id: string;
    }>(
      sql`select a.${table.owner} as owner, t.slug, r.entity, r.id::text
        from ${table.name} a
        join attribute_value v on v.id = a.attribute_value_id
        join attribute t on t.id = v.attribute_id
        cross join lateral (values
          ('product', v.reference_product_id), ('product_variant', v.reference_variant_id),
          ('category', v.reference_category_id), ('collection', v.reference_collection_id),
          ('page', v.reference_page_id), ('brand', v.reference_brand_id)) r(entity, id)
        where a.${table.owner} = any(${uuidArray(ownerIds)}) and r.id is not null
        order by owner, t.slug, r.id`,
    );
    return found.rows.map((row) => ({
      ownerId: row.owner,
      attribute: row.slug,
      entity: row.entity,
      id: row.id,
    }));
  }

  /** The pages of a type, trashed ones included, that hold values of any of the attributes. */
  async pagesHolding(pageTypeId: string, attributeIds: readonly string[]): Promise<string[]> {
    const found = await db.execute<{ id: string }>(
      sql`select distinct x.page_id as id from page_attribute_value x join page p on p.id = x.page_id
        where p.page_type_id = ${pageTypeId}::uuid and x.attribute_id = any(${uuidArray(attributeIds)})`,
    );
    return found.rows.map((row) => row.id);
  }

  storefrontSelection(
    typeId: string,
    variantIds: readonly string[],
    options?: StorefrontOptions,
  ): Promise<StorefrontSelection> {
    return storefrontSelectionOf(this.deps, typeId, variantIds, options);
  }

  async selection(variantIds: readonly string[]): Promise<Map<string, VariantSelection>> {
    const out = new Map<string, VariantSelection>();
    if (variantIds.length === 0) return out;
    const variants = await db
      .select({ id: schema.productVariant.id, typeId: schema.product.product_type_id })
      .from(schema.productVariant)
      .innerJoin(schema.product, sql`${schema.product.id} = ${schema.productVariant.product_id}`)
      .where(sql`${schema.productVariant.id} = any(${uuidArray(variantIds)})`);
    const axes = await selectionAxes([...new Set(variants.map((variant) => variant.typeId))]);
    const held = await heldRows('variant', variantIds, [
      ...new Set([...axes.values()].flat().map((axis) => axis.id)),
    ]);
    for (const variant of variants) {
      const own = axes.get(variant.typeId) ?? [];
      const pairs: VariantSelection['pairs'] = [];
      for (const axis of own) {
        const row = (held.get(variant.id) ?? []).find((entry) => entry.attributeId === axis.id);
        const key = row ? selectionKey(axis.inputType, row.value) : null;
        if (key !== null) pairs.push({ attributeId: axis.id, key });
      }
      out.set(variant.id, { axes: own.length, pairs });
    }
    return out;
  }

  async held(owners: readonly AttributeOwner[]): Promise<HeldValue[]> {
    const out: HeldValue[] = [];
    for (const kind of OWNER_KINDS) {
      const ids = owners.filter((owner) => owner.kind === kind).map((owner) => owner.id);
      const rows = await heldRows(kind, ids, null);
      for (const [ownerId, list] of rows) {
        for (const row of list) {
          out.push({
            owner: { kind, id: ownerId },
            attribute: row.attributeId,
            key: selectionKey(row.value.value_kind, row.value),
            preview: row.value.name,
          });
        }
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------
  // Matrix axes (F07.8)

  async resolveAxis(
    axis: { attribute: string; values: readonly AxisValueInput[] },
    context: OperationContext,
    options: { create: boolean },
  ): Promise<ResolvedAxis> {
    const environment = environmentOf(context);
    const attribute = await findAttribute(environment.id, axis.attribute, { field: 'axes' });
    const type = attribute.input_type;
    const ref = encodePublicId('atr', attribute.id);
    const values: ResolvedAxisValue[] = [];
    for (const [position, input] of axis.values.entries()) {
      const field = `axes.values[${String(position)}]`;
      if (type === 'numeric') {
        const token = typeof input === 'string' ? input : '';
        const validated = await validateOwnedValue(
          { attribute, field, assets: this.deps.assets, store: this.deps.store },
          token,
        );
        if (validated.kind !== 'owned') throw invalidValue(field, attribute, 'empty_value');
        const number = validated.columns.numeric_value ?? token;
        const base = validated.columns.numeric_value_base ?? number;
        const slug = attribute.unit ? `${number}-${attribute.unit}` : number;
        values.push({
          key: canonical(parseCanonical(base)),
          slug,
          code: slug,
          name: validated.name,
          isNew: false,
          entry: { attribute: ref, numeric: number },
        });
        continue;
      }
      if (type !== 'dropdown' && type !== 'swatch' && type !== 'boolean') {
        throw invalidValue('axes', attribute, 'not_a_selection_type');
      }
      if (type === 'boolean') {
        const flag = input === 'true' ? true : input === 'false' ? false : undefined;
        if (flag === undefined) throw invalidValue(field, attribute, 'not_a_boolean');
        const [row] = await db
          .select()
          .from(schema.attributeValue)
          .where(
            sql`${schema.attributeValue.attribute_id} = ${attribute.id} and ${schema.attributeValue.boolean_value} = ${flag}`,
          )
          .limit(1);
        if (!row) throw new ApiError({ code: 'INTERNAL' });
        values.push(axisValue(ref, row, 'boolean', false));
        continue;
      }
      let row: ValueRow | undefined;
      if (typeof input === 'string') {
        row = await this.findChoice(environment.id, attribute, input);
        if (!row) throw new ApiError({ code: 'NOT_FOUND', field });
      } else {
        const name = input.new.normalize('NFC').trim().replace(/\s+/g, ' ');
        [row] = await db
          .select()
          .from(schema.attributeValue)
          .where(
            sql`${schema.attributeValue.attribute_id} = ${attribute.id}
              and (lower(${schema.attributeValue.name}) = lower(${name})
                or ${schema.attributeValue.slug} = ${slugBase(name, 'value')})`,
          )
          .limit(1);
        if (!row) {
          const allowedToCreate =
            context.principal.permissions.has('attributes:write') ||
            (type === 'dropdown' &&
              attribute.input_config['allow_inline_values'] !== false &&
              context.principal.permissions.has(
                (attribute.input_config['inline_values_require_permission'] as
                  string | undefined) ?? 'products:write',
              ));
          if (!allowedToCreate) {
            throw new ApiError({
              code: 'PERMISSION_DENIED',
              field,
              details: { required: ['attributes:write'] },
            });
          }
          if (!options.create) {
            values.push({
              key: null,
              slug: slugBase(name, 'value'),
              code: slugBase(name, 'value'),
              name,
              isNew: true,
              entry: { attribute: ref, [type]: { value: { new: name } } },
            });
            continue;
          }
          const created = await insertChoiceValues(
            context,
            attribute,
            [{ name, ...(input.swatch_hex === undefined ? {} : { swatch_hex: input.swatch_hex }) }],
            this.deps.assets,
            { skipExisting: false, fieldPrefix: () => `${field}.`, collectErrors: false },
          );
          row = created.created[0];
          if (!row) throw new ApiError({ code: 'INTERNAL' });
          await emit(context, 'attribute.value.created', row.id, {
            attribute: attributeRef(attribute),
            value: valueEventData(row),
            source: 'inline',
          });
          values.push(axisValue(ref, row, type, true));
          continue;
        }
      }
      values.push(axisValue(ref, row, type, false));
    }
    return { attribute: { id: attribute.id, slug: attribute.slug, name: attribute.name }, values };
  }

  // -------------------------------------------------------------------------------------------
  // F07.9: change type, duplicate, purge

  async remove(owner: AttributeOwner, attributes: readonly string[]): Promise<void> {
    if (attributes.length === 0) return;
    await this.deleteHeld(owner.kind, [owner.id], attributes);
  }

  async clear(owners: readonly AttributeOwner[]): Promise<void> {
    for (const kind of OWNER_KINDS) {
      const ids = owners.filter((owner) => owner.kind === kind).map((owner) => owner.id);
      await this.deleteHeld(kind, ids, null);
    }
  }

  /** Deletes the assignments and the owned value rows of the owners (all attributes when null). */
  async deleteHeld(
    kind: AttributeOwner['kind'],
    ownerIds: readonly string[],
    attributeIds: readonly string[] | null,
  ): Promise<void> {
    if (ownerIds.length === 0) return;
    const table = assignmentTable(kind);
    const held = await heldRows(kind, ownerIds, attributeIds);
    const values = [...held.values()].flat().map((row) => row.value);
    const attributeFilter =
      attributeIds === null ? sql`true` : sql`attribute_id = any(${uuidArray(attributeIds)})`;
    await db.execute(
      sql`delete from ${table.name} where ${table.owner} = any(${uuidArray(ownerIds)}) and ${attributeFilter}`,
    );
    const owned = await db.execute<{
      id: string;
      value_kind: string;
      file_asset_id: string | null;
    }>(
      sql`delete from attribute_value where ${table.owned} = any(${uuidArray(ownerIds)}) and ${attributeFilter}
        returning id, value_kind, file_asset_id`,
    );
    for (const row of owned.rows) {
      if (row.value_kind === 'file') await this.deps.assets.recordFileUsage(row.id, null);
    }
    await refreshUsage(values.map((value) => value.id));
  }

  async copy(
    pairs: readonly { from: AttributeOwner; to: AttributeOwner }[],
    context: OperationContext,
  ): Promise<void> {
    const environment = environmentOf(context);
    for (const { from, to } of pairs) {
      const target = await loadOwner(to);
      if (!target) continue;
      const allowed = await allowedAttributes(to.kind, target.typeId);
      const held = (await heldRows(from.kind, [from.id], null)).get(from.id) ?? [];
      const byAttribute = new Map<string, HeldRowLike[]>();
      for (const row of held) {
        if (!allowed.has(row.attributeId)) continue;
        byAttribute.set(row.attributeId, [...(byAttribute.get(row.attributeId) ?? []), row]);
      }
      for (const [attributeId, rows] of byAttribute) {
        const attribute = allowed.get(attributeId)?.attribute as AttributeRow;
        const ids: string[] = [];
        for (const row of rows) {
          if (
            row.value.owner_product_id === null &&
            row.value.owner_variant_id === null &&
            row.value.owner_page_id === null
          ) {
            ids.push(row.value.id);
            continue;
          }
          // Owned values are copied; a unique value stays with the original.
          if (attribute.is_unique) continue;
          const rest = omit(row.value, 'id', 'created_at', 'updated_at', 'version');
          const [created] = await db
            .insert(schema.attributeValue)
            .values({
              ...rest,
              environment_id: environment.id,
              unique_key: null,
              owner_product_id: to.kind === 'product' ? to.id : null,
              owner_variant_id: to.kind === 'variant' ? to.id : null,
              owner_page_id: to.kind === 'page' ? to.id : null,
              usage_count: 0,
            })
            .returning();
          if (!created) continue;
          if (created.file_asset_id) {
            await this.deps.assets.recordFileUsage(created.id, created.file_asset_id);
          }
          ids.push(created.id);
        }
        if (ids.length > 0) {
          await this.setAssignments(target, attributeId, ids);
          await refreshUsage(ids);
        }
      }
    }
  }
}

type HeldRowLike = { attributeId: string; value: ValueRow };

function parseCanonical(text: string) {
  const [whole = '0', fraction = ''] = text.split('.');
  const digits = (whole + fraction).replace(/^(-?)0+(?=\d)/, '$1');
  return { n: BigInt(digits), s: fraction.length };
}

function axisValue(
  attribute: string,
  row: ValueRow,
  type: 'dropdown' | 'swatch' | 'boolean',
  isNew: boolean,
): ResolvedAxisValue {
  const publicId = encodePublicId('atv', row.id);
  const slug = row.slug ?? row.id;
  return {
    key: row.id,
    slug,
    code: row.external_reference ?? slug,
    name: row.name,
    isNew,
    entry:
      type === 'boolean'
        ? { attribute, boolean: row.boolean_value === true }
        : { attribute, [type]: { value: publicId } },
  };
}

/** The attributes a type's defaults add to a create: the ones the input did not mention (BR-F06-37). */
function defaultEntries(
  allowed: ReadonlyMap<string, AllowedAttribute>,
  mentioned: ReadonlySet<string>,
): AttributeEntry[] {
  const entries: AttributeEntry[] = [];
  for (const [id, { attribute }] of allowed) {
    if (mentioned.has(id) || attribute.default_value === null) continue;
    entries.push({
      ...attribute.default_value,
      attribute: encodePublicId('atr', id),
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------------------------
// Selection axes and required attributes (shared with the completeness service)

export type Axis = { id: string; inputType: schema.InputType };

/** The selection attributes of each type, ordered by attribute id (§8.3). */
export async function selectionAxes(typeIds: readonly string[]): Promise<Map<string, Axis[]>> {
  const out = new Map<string, Axis[]>();
  if (typeIds.length === 0) return out;
  const rows = await db
    .select({
      typeId: schema.productTypeVariantAttribute.product_type_id,
      id: schema.attribute.id,
      inputType: schema.attribute.input_type,
    })
    .from(schema.productTypeVariantAttribute)
    .innerJoin(
      schema.attribute,
      sql`${schema.attribute.id} = ${schema.productTypeVariantAttribute.attribute_id}`,
    )
    .where(
      sql`${schema.productTypeVariantAttribute.product_type_id} = any(${uuidArray(typeIds)})
        and ${schema.productTypeVariantAttribute.is_variant_selection}`,
    )
    .orderBy(schema.attribute.id);
  for (const row of rows) {
    out.set(row.typeId, [...(out.get(row.typeId) ?? []), { id: row.id, inputType: row.inputType }]);
  }
  return out;
}

export async function missingRequiredOf(
  kind: AttributeOwner['kind'],
  ownerIds: readonly string[],
): Promise<MissingAttribute[]> {
  const owners =
    kind === 'page'
      ? await db
          .select({ id: schema.page.id, typeId: schema.page.page_type_id })
          .from(schema.page)
          .where(sql`${schema.page.id} = any(${uuidArray(ownerIds)})`)
      : kind === 'product'
        ? await db
            .select({ id: schema.product.id, typeId: schema.product.product_type_id })
            .from(schema.product)
            .where(sql`${schema.product.id} = any(${uuidArray(ownerIds)})`)
        : await db
            .select({ id: schema.productVariant.id, typeId: schema.product.product_type_id })
            .from(schema.productVariant)
            .innerJoin(
              schema.product,
              sql`${schema.product.id} = ${schema.productVariant.product_id}`,
            )
            .where(sql`${schema.productVariant.id} = any(${uuidArray(ownerIds)})`);
  const typeIds = [...new Set(owners.map((owner) => owner.typeId))];
  const requiredByType = new Map<string, AllowedAttribute[]>();
  for (const typeId of typeIds) {
    const allowed = await allowedAttributes(kind, typeId);
    requiredByType.set(
      typeId,
      [...allowed.values()]
        .filter((entry) => entry.selection || (entry.override ?? entry.attribute.value_required))
        .sort((a, b) => a.sort - b.sort),
    );
  }
  const attributeIds = [
    ...new Set([...requiredByType.values()].flat().map((entry) => entry.attribute.id)),
  ];
  const held = await heldRows(kind, ownerIds, attributeIds);
  const out: MissingAttribute[] = [];
  for (const owner of owners) {
    const rows = held.get(owner.id) ?? [];
    for (const entry of requiredByType.get(owner.typeId) ?? []) {
      const own = rows.filter((row) => row.attributeId === entry.attribute.id);
      if (
        !isFilled(
          entry.attribute,
          own.map((row) => row.value),
        )
      ) {
        out.push({
          owner: { kind, id: owner.id },
          attribute: entry.attribute.id,
          slug: entry.attribute.slug,
          name: entry.attribute.name,
        });
      }
    }
  }
  return out;
}

/** §8.5: whether the held values satisfy a required attribute. */
function isFilled(attribute: AttributeRow, values: readonly ValueRow[]): boolean {
  const config = attribute.input_config;
  const type = attribute.input_type;
  if (type === 'multiselect' || type === 'multi_reference') {
    return values.length >= Math.max(1, Number(config['min_values'] ?? 0));
  }
  if (type === 'boolean' && config['false_means_unset'] === true) {
    return values.some((value) => value.boolean_value === true);
  }
  return values.length >= 1;
}
