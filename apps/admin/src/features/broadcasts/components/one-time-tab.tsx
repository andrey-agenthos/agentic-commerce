import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery } from '@tanstack/react-query';
import { useT, useNamespaces } from '../../../shared/i18n';
import { Button, ErrorPanel } from '../../../shared/ui';
import { broadcastQuery } from '../api/queries';
import { broadcastMessages as m } from '../lib/messages';
import { BroadcastDetail } from './broadcast-detail';
import { BroadcastFlow } from './broadcast-flow';
import { BroadcastList } from './broadcast-list';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  /** The store's time zone: sending times are chosen and shown in it. */
  timeZone: string;
  canSend: boolean;
  /** `new`, an email's id, or nothing for the list. */
  selected: string | undefined;
  onSelect: (selected: string | undefined) => void;
};

/** F19 §12.9 one-time emails: the list, the four steps and the results of one. */
export function OneTimeTab(props: Props) {
  useNamespaces(['campaigns']);
  const { selected, onSelect } = props;
  const t = useT();
  if (selected === undefined) return <BroadcastList {...props} onSelect={onSelect} />;
  return (
    <div className="flex flex-col gap-4">
      <Button
        variant="ghost"
        className="self-start"
        onClick={() => {
          onSelect(undefined);
        }}
      >
        {t(m.back)}
      </Button>
      <Selected {...props} selected={selected} />
    </div>
  );
}

/** One tree for a new email and for the draft it becomes, so the step shown stays. */
function Selected(props: Props & { selected: string }) {
  const { client, environmentId, selected, canSend, onSelect } = props;
  const t = useT();
  const isNew = selected === 'new';
  const found = useQuery({
    ...broadcastQuery(client, environmentId, isNew ? '' : selected),
    enabled: !isNew,
  });
  if (!isNew && found.isError) return <ErrorPanel error={found.error} />;
  const broadcast = isNew ? null : found.data;
  if (broadcast === undefined) {
    return (
      <p role="status" className="text-muted-fg text-sm">
        {t(m.loading)}
      </p>
    );
  }
  if (broadcast !== null && (broadcast.status !== 'draft' || !canSend)) {
    return <BroadcastDetail {...props} broadcast={broadcast} />;
  }
  return <BroadcastFlow {...props} broadcast={broadcast} onSaved={onSelect} />;
}
