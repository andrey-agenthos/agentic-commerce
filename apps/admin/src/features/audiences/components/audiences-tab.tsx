import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { segmentDelete, type Segment } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, EmptyPanel, ErrorPanel } from '../../../shared/ui';
import { segmentQuery, segmentsQuery } from '../api/queries';
import { audienceMessages as m } from '../lib/messages';
import { AudienceBuilder } from './audience-builder';

const SEPARATOR = ' · ';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  currencies: readonly string[];
  languages: readonly string[];
  permissions: { write: boolean; delete: boolean };
  technical: boolean;
  /** `new`, an audience id, or nothing for the list. */
  selected: string | undefined;
  onSelect: (selected: string | undefined) => void;
};

/** F19 §12.5 audiences: the saved ones, and the screen that edits one. */
export function AudiencesTab(props: Props) {
  const { selected, onSelect } = props;
  const t = useT();
  const context = {
    client: props.client,
    environmentId: props.environmentId,
    currencies: props.currencies,
    languages: props.languages,
    disabled: !props.permissions.write,
  };
  if (selected === undefined) return <AudienceList {...props} />;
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
      {selected === 'new' ? (
        <AudienceBuilder
          context={context}
          segment={null}
          technical={props.technical}
          onSaved={(segment) => {
            onSelect(segment.id);
          }}
        />
      ) : (
        <Saved {...props} id={selected} context={context} />
      )}
    </div>
  );
}

function Saved(
  props: Props & { id: string; context: Parameters<typeof AudienceBuilder>[0]['context'] },
) {
  const t = useT();
  const segment = useQuery(segmentQuery(props.client, props.environmentId, props.id));
  if (segment.isError) return <ErrorPanel error={segment.error} />;
  if (segment.data === undefined) {
    return (
      <p role="status" className="text-muted-fg text-sm">
        {t(m.counting)}
      </p>
    );
  }
  return (
    <AudienceBuilder
      key={segment.data.id}
      context={props.context}
      segment={segment.data}
      technical={props.technical}
      onSaved={() => undefined}
    />
  );
}

function AudienceList({ client, environmentId, permissions, onSelect }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const list = useQuery(segmentsQuery(client, environmentId));
  const [removing, setRemoving] = useState<Segment | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => callOperation({ ...client, environmentId }, segmentDelete, { id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });
  const add = permissions.write ? (
    <Button
      variant="primary"
      className="self-start"
      onClick={() => {
        onSelect('new');
      }}
    >
      {t(m.add)}
    </Button>
  ) : null;

  if (list.isError) return <ErrorPanel error={list.error} />;
  if (list.data === undefined) return null;
  return (
    <div className="flex flex-col gap-3">
      {add}
      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {list.data.items.length === 0 ? (
        <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} />
      ) : (
        <ul className="flex flex-col gap-2">
          {list.data.items.map((segment) => (
            <li
              key={segment.id}
              aria-label={segment.name}
              className="border-border bg-panel flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
            >
              <div className="flex flex-col">
                <span className="font-medium">{segment.name}</span>
                <span className="text-muted-fg text-xs">
                  {t(m.customers, { count: segment.member_count })}
                  {SEPARATOR}
                  {t(m.canReceive, { count: segment.member_count_reachable_email })}
                  {segment.counted_at ? `${SEPARATOR}${format.dateTime(segment.counted_at)}` : null}
                </span>
              </div>
              <span className="flex gap-2">
                <Button
                  onClick={() => {
                    onSelect(segment.id);
                  }}
                >
                  {t(m.open)}
                </Button>
                {permissions.delete ? (
                  <Button
                    onClick={() => {
                      setProblem(null);
                      setRemoving(segment);
                    }}
                  >
                    {t(m.remove)}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.removeTitle, { name: removing?.name ?? '' })}
        body={t(m.removeBody)}
        confirmLabel={t(m.remove)}
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
          setRemoving(null);
        }}
      />
    </div>
  );
}
