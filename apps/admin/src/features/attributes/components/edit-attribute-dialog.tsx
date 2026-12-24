import type { ApiClientOptions } from '@commerce/api-client';
import type { Attribute } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { DetailForm, EntitySurface } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Dialog } from '../../../shared/ui';
import { attributeQuery } from '../api/queries';
import { useAttributeEditor } from '../hooks/use-attribute-editor';
import { FIELD_LABEL } from '../lib/field-labels';
import { attributesMessages as m } from '../lib/messages';
import { AttributeFormCards } from './attribute-form-cards';
import { PropertiesCard } from './properties-card';

type EditAttributeDialogProps = {
  client: ApiClientOptions & { environmentId: string };
  attributeId: string;
  groups: readonly { id: string; name: string }[];
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  /** After a save, for what the page shows of the attribute; the dialog closes by itself. */
  onSaved: () => void;
};

function EditSurface({
  client,
  attribute: initial,
  groups,
  canWrite,
  canDelete,
  onClose,
  onSaved,
}: Omit<EditAttributeDialogProps, 'attributeId'> & { attribute: Attribute }) {
  const t = useT();
  const formId = useId();
  const { environmentId } = client;
  const { data: attribute } = useQuery({
    ...attributeQuery(client, environmentId, initial.id),
    initialData: initial,
  });
  const editor = useAttributeEditor({
    client,
    environmentId,
    attribute: initial,
    onSaved: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <EntitySurface
      open
      width="large"
      mode="edit"
      title={attribute.name}
      formId={formId}
      canWrite={canWrite}
      dirty={editor.form.formState.isDirty}
      submitting={editor.saving}
      onClose={onClose}
      onReset={editor.discard}
    >
      <DetailForm
        detail={editor}
        formId={formId}
        writePermission="attributes:write"
        entity={t(m.detail.entity)}
        labelOf={(field) => FIELD_LABEL[field] ?? m.cards.general}
      >
        <p className="text-muted-fg text-sm">
          {t(m.dialogs.editScope, { count: attribute.assigned_type_count })}
        </p>
        <AttributeFormCards
          client={client}
          environmentId={environmentId}
          attribute={attribute}
          groups={groups}
          canWrite={canWrite}
          canDelete={canDelete}
          onValuesChanged={editor.reload}
        />
        <PropertiesCard type={attribute.input_type} />
      </DetailForm>
    </EntitySurface>
  );
}

/** The attribute's edit form over the page that uses it (F06 §12.6, F25 §12.8.2). Mount it to open it. */
export function EditAttributeDialog({ attributeId, ...props }: EditAttributeDialogProps) {
  const t = useT();
  const { data, isError } = useQuery(
    attributeQuery(props.client, props.client.environmentId, attributeId),
  );
  if (data) return <EditSurface {...props} attribute={data} />;
  return (
    <Dialog
      open
      variant="large"
      title={t(m.dialogs.editTitle)}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.dialogs.loadFailed)}
        </p>
      ) : (
        <p role="status" className="text-muted-fg text-sm">
          {t(m.detail.loading)}
        </p>
      )}
    </Dialog>
  );
}
