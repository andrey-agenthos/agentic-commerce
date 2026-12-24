import type { ApiClientOptions } from '@commerce/api-client';
import { attributeList, type Attribute } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import { Dialog } from '../../../shared/ui';
import { attributeQuery } from '../api/queries';
import { attributesMessages as m } from '../lib/messages';
import { ValuesCard } from './values-card';

type ManageValuesDialogProps = {
  client: ApiClientOptions & { environmentId: string };
  attribute: Attribute;
  canDelete: boolean;
  onClose: () => void;
};

/**
 * "Manage values" over the page that needs a value (F06 §12.4.2, F25 §12.8.2): every change saves at
 * once and the field under the dialog shows it. Mount it to open it.
 */
export function ManageValuesDialog({
  client,
  attribute: initial,
  canDelete,
  onClose,
}: ManageValuesDialogProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const query = attributeQuery(client, client.environmentId, initial.id);
  const { data } = useQuery(query);
  const attribute = data ?? initial;
  return (
    <Dialog
      open
      variant="large"
      title={t(m.dialogs.valuesTitle, { name: attribute.name })}
      description={t(m.dialogs.valuesScope)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ValuesCard
        client={client}
        environmentId={client.environmentId}
        attribute={attribute}
        canWrite
        canDelete={canDelete}
        onChanged={async () => {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: query.queryKey }),
            queryClient.invalidateQueries({ queryKey: [attributeList.name] }),
          ]);
        }}
      />
    </Dialog>
  );
}
