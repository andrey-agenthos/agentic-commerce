import { ApiError, decodePublicId, type ErrorItem } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { notFound } from '../attributes/support.js';

export {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  omit,
  writeAudit,
} from '../attributes/support.js';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type TypeRow = schema.ProductTypeRow;

export type Finder = { lock?: boolean; deleted?: 'exclude' | 'include' | 'only'; field?: string };

const deletedFilter = (column: unknown, mode: Finder['deleted']) =>
  mode === 'include'
    ? sql`true`
    : mode === 'only'
      ? sql`${column} is not null`
      : sql`${column} is null`;

/** `prd_…`, `slug:<slug>` or `ext:<external_reference>`. */
export async function findProduct(
  environmentId: string,
  ref: string,
  options: Finder = {},
): Promise<ProductRow> {
  let where: ReturnType<typeof sql> | undefined;
  if (ref.startsWith('slug:')) where = sql`${schema.product.slug} = ${ref.slice(5)}`;
  else if (ref.startsWith('ext:')) {
    where = sql`${schema.product.external_reference} = ${ref.slice(4)}`;
  } else {
    const id = decodePublicId('prd', ref);
    if (id) where = sql`${schema.product.id} = ${id}`;
  }
  if (!where) throw notFound(options.field);
  const query = db
    .select()
    .from(schema.product)
    .where(
      and(
        eq(schema.product.environment_id, environmentId),
        where,
        deletedFilter(schema.product.deleted_at, options.deleted),
      ),
    )
    // A slug or reference may exist on a live and a deleted product: the live one wins.
    .orderBy(sql`${schema.product.deleted_at} desc nulls first`)
    .limit(1);
  const row = (await (options.lock ? query.for('update') : query))[0];
  if (!row) throw notFound(options.field);
  return row;
}

/** `var_…`, `sku:<sku>` or `ext:<external_reference>`. */
export async function findVariant(
  environmentId: string,
  ref: string,
  options: Finder = {},
): Promise<VariantRow> {
  let where: ReturnType<typeof sql> | undefined;
  if (ref.startsWith('sku:')) where = sql`${schema.productVariant.sku} = ${ref.slice(4)}`;
  else if (ref.startsWith('ext:')) {
    where = sql`${schema.productVariant.external_reference} = ${ref.slice(4)}`;
  } else {
    const id = decodePublicId('var', ref);
    if (id) where = sql`${schema.productVariant.id} = ${id}`;
  }
  if (!where) throw notFound(options.field);
  const query = db
    .select()
    .from(schema.productVariant)
    .where(
      and(
        eq(schema.productVariant.environment_id, environmentId),
        where,
        deletedFilter(schema.productVariant.deleted_at, options.deleted),
      ),
    )
    .limit(1);
  const row = (await (options.lock ? query.for('update') : query))[0];
  if (!row) throw notFound(options.field);
  return row;
}

/** A product type by `pty_…`, `slug:<slug>` or `ext:<external_reference>`. */
export async function findType(
  environmentId: string,
  ref: string,
  field = 'product_type',
): Promise<TypeRow> {
  let where: ReturnType<typeof sql> | undefined;
  if (ref.startsWith('slug:')) where = sql`${schema.productType.slug} = ${ref.slice(5)}`;
  else if (ref.startsWith('ext:')) {
    where = sql`${schema.productType.external_reference} = ${ref.slice(4)}`;
  } else {
    const id = decodePublicId('pty', ref);
    if (id) where = sql`${schema.productType.id} = ${id}`;
  }
  if (!where) throw notFound(field);
  const [row] = await db
    .select()
    .from(schema.productType)
    .where(and(eq(schema.productType.environment_id, environmentId), where))
    .limit(1);
  if (!row) throw notFound(field);
  return row;
}

export async function typeOf(typeId: string): Promise<TypeRow> {
  const [row] = await db
    .select()
    .from(schema.productType)
    .where(eq(schema.productType.id, typeId))
    .limit(1);
  if (!row) throw notFound();
  return row;
}

/** Collects the items of several failures so one response lists them all (BR-F07-63). */
export class Issues {
  readonly #items: ErrorItem[] = [];
  #status: number | undefined;

  /** Runs `fn`; an ApiError is recorded and `undefined` returned. */
  run<T>(fn: () => T): T | undefined {
    try {
      return fn();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      this.add(error);
      return undefined;
    }
  }

  add(error: ApiError): void {
    this.#items.push(...error.items);
    this.#status ??= error.status;
  }

  get any(): boolean {
    return this.#items.length > 0;
  }

  throwIfAny(): void {
    if (this.#items.length === 0) return;
    throw new ApiError(
      this.#items.map((item) => ({
        code: item.code,
        message: item.message,
        messageKey: item.message_key,
        ...(item.field === undefined ? {} : { field: item.field }),
        ...(item.details === undefined ? {} : { details: item.details }),
      })),
      { status: this.#status ?? 422 },
    );
  }
}
