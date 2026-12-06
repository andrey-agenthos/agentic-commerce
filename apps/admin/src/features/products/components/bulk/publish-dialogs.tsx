import { callOperation } from '@commerce/api-client';
import { productBulkPublish, productBulkUnpublish } from '../../api/catalog-contracts';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import { DateTimeInput } from '../../../../shared/inputs';
import type { BulkDialogProps } from '../../../../shared/list';
import { Checkbox } from '../../../../shared/ui';
import { useStoreContext } from '../../hooks/use-channels';
import { productMessages as m } from '../../lib/messages';
import { BulkDialog } from './bulk-dialog';
import { ChannelCheckboxes } from './channel-checkboxes';

const idsOf = (props: BulkDialogProps) =>
  props.request.kind === 'ids' ? [...props.request.ids] : [];

/** "Publish in channels…": channels, publish date, purchase date, optionally activate (§12.1). */
export function PublishDialog(props: BulkDialogProps) {
  const t = useT();
  const { channels, timeZone } = useStoreContext(props.api);
  const [selected, setSelected] = useState<string[]>([]);
  const [scheduled, setScheduled] = useState(false);
  const [publishAt, setPublishAt] = useState('');
  const [activate, setActivate] = useState(false);
  const ids = idsOf(props);
  return (
    <BulkDialog
      title={t(m.bulk.publishTitle, { count: props.count })}
      confirmLabel={t(m.bulk.publish)}
      canRun={selected.length > 0 && (!scheduled || publishAt !== '')}
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() =>
        callOperation(props.api, productBulkPublish, {
          ids,
          channels: selected,
          published_at: scheduled ? publishAt : null,
          available_for_purchase_at: scheduled ? publishAt : null,
          activate,
        })
      }
    >
      <ChannelCheckboxes channels={channels} value={selected} onChange={setSelected} />
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 font-medium">{t(m.bulk.publishOn)}</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="publish-on"
            checked={!scheduled}
            onChange={() => {
              setScheduled(false);
            }}
          />
          {t(m.bulk.now)}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="publish-on"
            checked={scheduled}
            onChange={() => {
              setScheduled(true);
            }}
          />
          {t(m.bulk.scheduledAt)}
        </label>
        {scheduled ? (
          <DateTimeInput
            mode="datetime"
            value={publishAt}
            onChange={setPublishAt}
            timeZone={timeZone}
            label={t(m.bulk.publishOn)}
          />
        ) : null}
      </fieldset>
      <label className="flex items-center gap-2">
        <Checkbox checked={activate} onCheckedChange={setActivate} />
        {t(m.bulk.alsoActivate)}
      </label>
    </BulkDialog>
  );
}

export function UnpublishDialog(props: BulkDialogProps) {
  const t = useT();
  const { channels } = useStoreContext(props.api);
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <BulkDialog
      title={t(m.bulk.unpublishTitle, { count: props.count })}
      confirmLabel={t(m.bulk.unpublish)}
      canRun={selected.length > 0}
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() =>
        callOperation(props.api, productBulkUnpublish, { ids: idsOf(props), channels: selected })
      }
    >
      <ChannelCheckboxes channels={channels} value={selected} onChange={setSelected} />
    </BulkDialog>
  );
}
