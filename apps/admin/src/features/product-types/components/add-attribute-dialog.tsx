import type { ApiClientOptions } from '@commerce/api-client';
import type { ProductType } from '@commerce/contracts';
import { useState } from 'react';
import type { EditorContext } from '../../attributes';
import { useT } from '../../../shared/i18n';
import { useTypeActions } from '../hooks/use-type-actions';
import { productTypesMessages as m } from '../lib/messages';
import { AssignDialog, CreateAttributeDialog } from './type-dialogs';

type AddAttributeDialogProps = {
  type: ProductType;
  client: ApiClientOptions & { environmentId: string };
  groups: readonly { id: string; name: string }[];
  context: EditorContext;
  /** `attributes:write`: a new attribute can be made here too. */
  canCreate: boolean;
  onClose: () => void;
  onAdded: () => void;
};

/**
 * "Add attribute" in the product editor (F06 §12.4.1): assigns product-level attributes to the
 * product's type, so every product of the type gets them. Mount it to open it.
 */
export function AddAttributeDialog({
  type,
  client,
  groups,
  context,
  canCreate,
  onClose,
  onAdded,
}: AddAttributeDialogProps) {
  const t = useT();
  const [creating, setCreating] = useState(false);
  const { run, busy } = useTypeActions({
    client,
    environmentId: client.environmentId,
    typeId: type.id,
    onType: () => undefined,
  });
  const shared = {
    open: true,
    onOpenChange: (open: boolean) => {
      if (!open) onClose();
    },
    type,
    client,
    run,
    busy,
    level: 'product' as const,
    description: t(m.addDialog.scope, { type: type.name }),
    onAssigned: onAdded,
  };
  if (creating) return <CreateAttributeDialog {...shared} />;
  return (
    <AssignDialog
      {...shared}
      title={t(m.addDialog.title)}
      groups={groups}
      context={context}
      offerDefaults={false}
      onCreate={
        canCreate
          ? () => {
              setCreating(true);
            }
          : undefined
      }
    />
  );
}
