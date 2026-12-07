import { encodePublicId, type inventoryReconcile } from '@commerce/contracts';
import { emit, environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { findWarehouse } from '../warehouses/warehouse.handlers.js';
import type { InventoryDependencies } from './ports.js';
import { reconcileEnvironment } from './reconciliation.js';

// F10 §8.19 `inventory.reconcile` (slice F10.11): the on-demand run of the reconciliation job.

export function reconciliationHandlers(deps: InventoryDependencies) {
  return {
    reconcile: (async (input, context) => {
      const environment = environmentOf(context);
      const warehouseId = input.warehouse_id
        ? (await findWarehouse(environment.id, input.warehouse_id, { field: 'warehouse_id' })).id
        : undefined;
      const result = await reconcileEnvironment(context, { warehouseId, full: input.full });
      await emit(context, 'inventory.reconciliation.completed', environment.id, {
        rows_checked: result.rowsChecked,
        drifts: result.drifts.length,
        full: input.full ?? false,
      });
      await writeAudit(deps.audit, context, {
        operation: 'inventory.reconcile',
        action: 'execute',
        resource: { type: 'environment', id: environment.id },
        context: { rows_checked: result.rowsChecked, drifts: result.drifts.length },
      });
      return {
        rows_checked: result.rowsChecked,
        drifts: result.drifts.map((drift) => ({
          stock_id: encodePublicId('stk', drift.stockId),
          field: drift.field,
          cached: drift.cached,
          computed: drift.computed,
        })),
      };
    }) satisfies OperationHandler<typeof inventoryReconcile>,
  };
}
