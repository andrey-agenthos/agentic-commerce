import { callOperation } from '@commerce/api-client';
import { productRestore } from '@commerce/contracts';
import { productBulkDelete, productDuplicate, productPurge } from '../../api/catalog-contracts';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import type { BulkDialogProps } from '../../../../shared/list';
import { inputClass } from '../../../../shared/ui';
import { runEach } from '../../lib/bulk';
import { productMessages as m } from '../../lib/messages';
import { BulkDialog } from './bulk-dialog';

const MAX_DUPLICATE = 10;
const idsOf = (props: BulkDialogProps) =>
  props.request.kind === 'ids' ? [...props.request.ids] : [];
const nameOf = (props: BulkDialogProps, id: string) => {
  const name = props.rows.find((row) => row.id === id)?.['name'];
  return typeof name === 'string' ? name : id;
};

/** "Delete": move to Trash, restorable for 30 days. */
export function DeleteDialog(props: BulkDialogProps) {
  const t = useT();
  return (
    <BulkDialog
      title={t(m.bulk.deleteTitle, { count: props.count })}
      description={t(m.bulk.deleteBody)}
      confirmLabel={t(m.bulk.moveToTrash)}
      destructive
      canRun
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() => callOperation(props.api, productBulkDelete, { ids: idsOf(props) })}
    />
  );
}

/** "Duplicate" for at most ten products: each copy is a draft named "Copy of …". */
export function DuplicateDialog(props: BulkDialogProps) {
  const t = useT();
  const ids = idsOf(props);
  return (
    <BulkDialog
      title={t(m.bulk.duplicateTitle, { count: props.count })}
      description={t(m.bulk.duplicateBody)}
      confirmLabel={t(m.bulk.duplicate)}
      canRun={ids.length > 0 && ids.length <= MAX_DUPLICATE}
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() =>
        runEach(ids, (id) =>
          callOperation(props.api, productDuplicate, {
            id,
            name: t(m.bulk.copyOf, { name: nameOf(props, id) }),
          }),
        )
      }
    >
      {ids.length > MAX_DUPLICATE ? (
        <p role="alert" className="text-bad-fg">
          {t(m.bulk.duplicateLimit)}
        </p>
      ) : null}
    </BulkDialog>
  );
}

/** Trash: "Restore" brings the products back as drafts. */
export function RestoreDialog(props: BulkDialogProps) {
  const t = useT();
  return (
    <BulkDialog
      title={t(m.bulk.restoreTitle, { count: props.count })}
      description={t(m.bulk.restoreBody)}
      confirmLabel={t(m.bulk.restore)}
      canRun
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() => runEach(idsOf(props), (id) => callOperation(props.api, productRestore, { id }))}
    />
  );
}

/** Trash: "Delete permanently", confirmed by typing the product name (or DELETE for several). */
export function PurgeDialog(props: BulkDialogProps) {
  const t = useT();
  const ids = idsOf(props);
  const first = ids[0];
  const phrase = ids.length === 1 && first ? nameOf(props, first) : t(m.bulk.purgePhrase);
  const [typed, setTyped] = useState('');
  return (
    <BulkDialog
      title={t(m.bulk.purgeTitle, { count: props.count })}
      description={t(m.bulk.purgeBody)}
      confirmLabel={t(m.bulk.purge)}
      destructive
      canRun={typed === phrase}
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() => runEach(ids, (id) => callOperation(props.api, productPurge, { id }))}
    >
      <label className="flex flex-col gap-1">
        {t(m.bulk.purgeType, { phrase })}
        <input
          aria-label={t(m.bulk.purgeTypeLabel)}
          autoComplete="off"
          className={inputClass}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
          }}
        />
      </label>
    </BulkDialog>
  );
}
