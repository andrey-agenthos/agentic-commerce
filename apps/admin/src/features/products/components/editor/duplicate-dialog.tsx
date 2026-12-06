import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import { Button, Dialog, inputClass } from '../../../../shared/ui';
import { productDuplicate } from '../../api/catalog-contracts';
import { editorMessages as m } from '../../lib/editor-messages';

type DuplicateDialogProps = {
  client: ApiClientOptions;
  productId: string;
  productName: string;
  onClose: () => void;
  /** The id of the copy; null when it is made in the background. */
  onDuplicated: (id: string | null) => void;
};

/** The minimal "Duplicate…" modal: a name, then a draft copy (the full option set is F07.15). */
export function DuplicateDialog({
  client,
  productId,
  productName,
  onClose,
  onDuplicated,
}: DuplicateDialogProps) {
  const t = useT();
  const [name, setName] = useState(t(m.duplicate.copyOf, { name: productName }));
  const duplicate = useMutation({
    mutationFn: () => callOperation(client, productDuplicate, { id: productId, name: name.trim() }),
    onSuccess: (copy) => {
      onDuplicated(copy.product?.id ?? null);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.duplicate.title)}
      description={t(m.duplicate.description)}
      footer={
        <Button
          type="button"
          variant="primary"
          disabled={duplicate.isPending || name.trim() === ''}
          onClick={() => {
            duplicate.mutate();
          }}
        >
          {t(m.duplicate.confirm)}
        </Button>
      }
    >
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t(m.duplicate.name)}
        <input
          className={inputClass}
          value={name}
          maxLength={250}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </label>
      {duplicate.isError ? (
        <p role="alert" className="text-bad-fg mt-2 text-xs">
          {duplicate.error instanceof ApiRequestError
            ? duplicate.error.message
            : t(m.actions.lifecycleFailed)}
        </p>
      ) : null}
    </Dialog>
  );
}
