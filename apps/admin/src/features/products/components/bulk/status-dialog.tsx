import { callOperation } from '@commerce/api-client';
import { productBulkUpdate } from '../../api/catalog-contracts';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import type { BulkDialogProps } from '../../../../shared/list';
import { inputClass } from '../../../../shared/ui';
import { selectionInput } from '../../lib/bulk';
import { productMessages as m } from '../../lib/messages';
import { BulkDialog } from './bulk-dialog';

const OPTIONS = [
  ['active', m.bulk.statusActive],
  ['draft', m.bulk.statusDraft],
  ['archived', m.bulk.statusArchived],
] as const;

/** "Set status…": one `set status` patch for the selection or everything matching. */
export function StatusDialog(props: BulkDialogProps) {
  const t = useT();
  const [status, setStatus] = useState<string>('active');
  return (
    <BulkDialog
      title={t(m.bulk.statusTitle, { count: props.count })}
      confirmLabel={t(m.bulk.apply)}
      canRun
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() =>
        callOperation(props.api, productBulkUpdate, {
          ...selectionInput(props.request),
          operations: [{ op: 'set', field: 'status', value: status }],
          error_policy: 'reject_failed_rows',
        })
      }
    >
      <label className="flex flex-col gap-1">
        {t(m.bulk.statusLabel)}
        <select
          className={inputClass}
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
          }}
        >
          {OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
      </label>
    </BulkDialog>
  );
}
