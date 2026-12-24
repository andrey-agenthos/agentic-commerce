import type { ProductType } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { Dialog } from '../../../shared/ui';
import { productTypesMessages as m } from '../lib/messages';
import { TypeAssignments } from './type-assignments';

type EditTypeAttributesDialogProps = Omit<
  Parameters<typeof TypeAssignments>[0],
  'levels' | 'offerDefaults' | 'onType'
> & {
  onClose: () => void;
  onChanged: (type: ProductType) => void;
};

/**
 * "Edit product type" over the product editor (F06 §12.4.1, F25 §12.8.2): the product-level
 * attributes of the type, each change saved at once. Mount it to open it.
 */
export function EditTypeAttributesDialog({
  onClose,
  onChanged,
  ...props
}: EditTypeAttributesDialogProps) {
  const t = useT();
  return (
    <Dialog
      open
      variant="wide"
      title={t(m.editDialog.title, { type: props.type.name })}
      description={t(m.editDialog.scope, { type: props.type.name })}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <TypeAssignments {...props} levels={['product']} offerDefaults={false} onType={onChanged} />
    </Dialog>
  );
}
