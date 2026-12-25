import { useRouter } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import type { BulkDialogProps } from '../../../shared/list';
import { Dialog } from '../../../shared/ui';
import { useInventory } from '../hooks/use-inventory';
import { stocktakeMessages } from '../lib/stocktake-messages';
import { transferMessages } from '../lib/transfer-messages';
import type { StockRow } from '../lib/types';
import { StocktakeDialog } from './stocktake-dialog';
import { TransferDialog } from './transfer-dialog';

const nameOf = ({ variant }: StockRow) =>
  variant.name ? `${variant.product_name} · ${variant.name}` : variant.product_name;

/** The rows of one warehouse, else a note that says why the action needs that. */
function OneWarehouse({
  rows,
  title,
  mixed,
  onClose,
  children,
}: {
  rows: readonly StockRow[];
  title: string;
  mixed: string;
  onClose: () => void;
  children: (warehouseId: string) => ReactNode;
}) {
  const [first, ...others] = new Set(rows.map((row) => row.warehouse.id));
  if (first !== undefined && others.length === 0) return children(first);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      description={mixed}
    >
      {null}
    </Dialog>
  );
}

/** §12.4 bulk "Transfer selected": a draft from the warehouse of the selection. */
export function BulkTransfer({ rows, onClose, onDone }: BulkDialogProps) {
  const t = useT();
  const items = rows as unknown as readonly StockRow[];
  return (
    <OneWarehouse
      rows={items}
      title={t(transferMessages.form.selection)}
      mixed={t(transferMessages.form.mixed)}
      onClose={onClose}
    >
      {(sourceId) => (
        <TransferDialog
          initial={{
            sourceId,
            lines: items.map((row) => ({
              variantId: row.variant.id,
              name: nameOf(row),
              sku: row.variant.sku,
              quantity: '1',
              note: '',
            })),
          }}
          onClose={onClose}
          onSaved={onDone}
        />
      )}
    </OneWarehouse>
  );
}

/** §12.4 bulk "Start stocktake for selection": a partial count of the selected products. */
export function BulkStocktake({ rows, onClose, onDone }: BulkDialogProps) {
  const t = useT();
  const router = useRouter();
  const { base } = useInventory();
  const items = rows as unknown as readonly StockRow[];
  return (
    <OneWarehouse
      rows={items}
      title={t(stocktakeMessages.form.selection)}
      mixed={t(stocktakeMessages.form.mixed)}
      onClose={onClose}
    >
      {(warehouseId) => (
        <StocktakeDialog
          initial={{
            warehouseId,
            variants: items.map((row) => ({ id: row.variant.id, label: nameOf(row) })),
          }}
          onClose={onClose}
          onSaved={(take) => {
            onDone();
            void router.navigate({ href: `${base}/inventory/stocktakes/${take.id}` });
          }}
        />
      )}
    </OneWarehouse>
  );
}
