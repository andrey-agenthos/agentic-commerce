import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';

const stkId = (id: string) => encodePublicId('stk', id);

/**
 * F07 BR-F07-50: removes the stock rows of variants whose product is purged; the ledger keeps its
 * history. Units still promised to an order or on their way are refused, like in `stock.delete`.
 */
export async function purgeStock(
  context: EventContext,
  variantIds: readonly string[],
): Promise<void> {
  if (variantIds.length === 0) return;
  const rows = await db
    .select()
    .from(schema.stock)
    .where(inArray(schema.stock.variant_id, [...variantIds]))
    .orderBy(schema.stock.id)
    .for('update');
  const promised = rows.filter(
    (row) =>
      row.quantity_allocated !== 0 || row.quantity_reserved !== 0 || row.quantity_incoming !== 0,
  );
  if (promised.length > 0) {
    throw new ApiError({
      code: 'DEPENDENCY',
      field: 'id',
      details: {
        references: [
          {
            type: 'stock',
            count: promised.length,
            sample_ids: promised.slice(0, 5).map((row) => stkId(row.id)),
          },
        ],
      },
    });
  }
  if (rows.length === 0) return;
  await db.delete(schema.stock).where(
    inArray(
      schema.stock.id,
      rows.map((row) => row.id),
    ),
  );
  for (const row of rows) {
    await emit(context, 'stock.deleted', row.id, {
      stock_id: stkId(row.id),
      variant_id: encodePublicId('var', row.variant_id),
      warehouse_id: encodePublicId('wh', row.warehouse_id),
    });
  }
}
