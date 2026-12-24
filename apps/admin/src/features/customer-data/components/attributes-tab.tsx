import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  attributeDefinitionArchive,
  attributeDefinitionCreate,
  attributeDefinitionUpdate,
  type AttributeDefinition,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, StatusBadge, type StatusTone } from '../../../shared/ui';
import { attributeDefinitionsQuery } from '../api/queries';
import { customerDataMessages as m } from '../lib/messages';
import { AttributeForm, type AttributePayload } from './attribute-form';

const TONE: Record<AttributeDefinition['status'], StatusTone> = {
  active: 'ok',
  inferred: 'warn',
  archived: 'neutral',
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  /** `null`: closed; `'new'`: create; otherwise the key being edited. */
  editing: string | null;
  onEdit: (key: string | null) => void;
};

/** F19 §12.19 Attributes: the profile attribute definitions of the environment. */
export function AttributesTab({ client, environmentId, writable, editing, onEdit }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const { data } = useSuspenseQuery(attributeDefinitionsQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const inferred = data.items.filter((item) => item.status === 'inferred').length;
  const current =
    editing === null || editing === 'new'
      ? undefined
      : data.items.find((item) => item.key === editing);

  const failed = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.message ?? t(m.failed));
  };
  const save = useMutation({
    mutationFn: ({ key, payload }: { key: string; payload: AttributePayload }) =>
      current
        ? callOperation(scoped, attributeDefinitionUpdate, {
            key: current.key,
            ...payload,
            expected_version: current.version,
          })
        : callOperation(scoped, attributeDefinitionCreate, { key, ...payload }),
    onSuccess: async () => {
      onEdit(null);
      await queryClient.invalidateQueries();
    },
    onError: failed,
  });
  const setStatus = useMutation({
    mutationFn: (item: AttributeDefinition) =>
      item.status === 'archived' || item.status === 'inferred'
        ? callOperation(scoped, attributeDefinitionUpdate, { key: item.key, status: 'active' })
        : callOperation(scoped, attributeDefinitionArchive, { key: item.key }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: failed,
  });

  return (
    <div className="surface-card m-6 flex flex-col gap-4 overflow-x-auto p-5">
      {inferred > 0 ? (
        <p role="status" className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-sm">
          {t(m.attributes.inferredBanner, { count: inferred })}
        </p>
      ) : null}
      {problem !== null && editing === null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {data.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.attributes.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-2 font-normal">{t(m.attributes.column.key)}</th>
              <th className="py-2 font-normal">{t(m.attributes.column.label)}</th>
              <th className="py-2 font-normal">{t(m.attributes.column.type)}</th>
              <th className="py-2 font-normal">{t(m.attributes.column.pii)}</th>
              <th className="py-2 font-normal">{t(m.attributes.column.writable)}</th>
              <th className="py-2 font-normal">{t(m.attributes.column.status)}</th>
              <th className="py-2 text-right font-normal">{t(m.attributes.column.usage)}</th>
              <th className="py-2 font-normal" />
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.key} className="border-border h-11 border-t">
                <td className="num">{item.key}</td>
                <td>{item.label}</td>
                <td>{t(m.attributes.type[item.data_type])}</td>
                <td>{item.is_pii ? t(m.attributes.column.pii) : null}</td>
                <td className="text-muted-fg">
                  {format.list([
                    ...(item.is_writable_from_storefront
                      ? [t(m.attributes.writableStorefront)]
                      : []),
                    ...(item.is_writable_by_customer ? [t(m.attributes.writableCustomer)] : []),
                  ])}
                </td>
                <td>
                  <StatusBadge tone={TONE[item.status]}>
                    {t(m.attributes.status[item.status])}
                  </StatusBadge>
                </td>
                <td className="num text-right">{format.number(item.usage_count)}</td>
                <td className="text-right">
                  {writable ? (
                    <span className="inline-flex gap-2">
                      <Button
                        onClick={() => {
                          setProblem(null);
                          onEdit(item.key);
                        }}
                      >
                        {t(m.attributes.edit)}
                      </Button>
                      <Button
                        disabled={setStatus.isPending}
                        onClick={() => {
                          setProblem(null);
                          setStatus.mutate(item);
                        }}
                      >
                        {t(
                          item.status === 'archived'
                            ? m.attributes.restore
                            : item.status === 'inferred'
                              ? m.attributes.approve
                              : m.attributes.archive,
                        )}
                      </Button>
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) onEdit(null);
        }}
        title={
          current
            ? t(m.attributes.form.editTitle, { key: current.key })
            : t(m.attributes.form.createTitle)
        }
      >
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <AttributeForm
          key={editing ?? 'closed'}
          {...(current ? { attribute: current } : {})}
          pending={save.isPending}
          onSubmit={(key, payload) => {
            setProblem(null);
            save.mutate({ key, payload });
          }}
        />
      </Dialog>
    </div>
  );
}
