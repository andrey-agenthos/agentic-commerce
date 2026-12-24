import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  EVENT_ENFORCEMENT_VALUES,
  eventDefinitionBlock,
  eventDefinitionCreate,
  eventDefinitionUnblock,
  type TrackedEventDefinition,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select, StatusBadge, type StatusTone } from '../../../shared/ui';
import { eventDefinitionsQuery, type EventFilter } from '../api/queries';
import { customerDataMessages as m } from '../lib/messages';

const TONE: Record<TrackedEventDefinition['status'], StatusTone> = {
  active: 'ok',
  inferred: 'warn',
  blocked: 'bad',
};
const KINDS = ['behavioural', 'page', 'domain_projection', 'custom'] as const;
const ALL = 'all';

type Enforcement = TrackedEventDefinition['enforcement'];
type EventValues = { name: string; display_name: string; enforcement: Enforcement };

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  filter: EventFilter;
  onFilter: (filter: EventFilter) => void;
  creating: boolean;
  onCreating: (open: boolean) => void;
};

function CreateEventForm({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (values: EventValues) => void;
}) {
  const t = useT();
  const { control, register, handleSubmit } = useForm<EventValues>({
    defaultValues: { name: '', display_name: '', enforcement: 'warn' },
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        void handleSubmit(onSubmit)(event);
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        {t(m.events.form.name)}
        <Input className="num" required pattern="[a-z][a-z0-9_]{0,63}" {...register('name')} />
        <span className="text-muted-fg text-xs">{t(m.events.form.nameHint)}</span>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(m.events.form.displayName)}
        <Input required maxLength={120} {...register('display_name')} />
      </label>
      <div className="flex flex-col gap-1 text-sm">
        {t(m.events.form.enforcement)}
        <Controller
          control={control}
          name="enforcement"
          render={({ field }) => (
            <Select
              aria-label={t(m.events.form.enforcement)}
              value={field.value}
              onValueChange={field.onChange}
              options={EVENT_ENFORCEMENT_VALUES.map((value) => ({
                value,
                label: t(m.events.enforcement[value]),
              }))}
            />
          )}
        />
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={pending}>
          {t(m.events.form.save)}
        </Button>
      </div>
    </form>
  );
}

/** F19 §12.19 Events: the event schema registry with block/unblock and its property schemas. */
export function EventsTab({
  client,
  environmentId,
  writable,
  filter,
  onFilter,
  creating,
  onCreating,
}: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const { data } = useSuspenseQuery(eventDefinitionsQuery(client, environmentId, filter));
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<TrackedEventDefinition | null>(null);

  const failed = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.message ?? t(m.failed));
  };
  const toggle = useMutation({
    mutationFn: (item: TrackedEventDefinition) =>
      callOperation(
        scoped,
        item.status === 'blocked' ? eventDefinitionUnblock : eventDefinitionBlock,
        {
          id: item.id,
        },
      ),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: failed,
  });
  const create = useMutation({
    mutationFn: (values: EventValues) =>
      callOperation(scoped, eventDefinitionCreate, {
        name: values.name.trim(),
        display_name: values.display_name.trim(),
        enforcement: values.enforcement,
      }),
    onSuccess: async () => {
      onCreating(false);
      await queryClient.invalidateQueries();
    },
    onError: failed,
  });

  return (
    <div className="surface-card m-6 flex flex-col gap-4 overflow-x-auto p-5">
      <div className="flex items-center gap-3">
        <Input
          aria-label={t(m.events.search)}
          placeholder={t(m.events.search)}
          className="max-w-xs"
          defaultValue={filter.search ?? ''}
          onChange={(event) => {
            onFilter({ ...filter, search: event.target.value || undefined });
          }}
        />
        <Select
          aria-label={t(m.events.column.kind)}
          value={filter.kind ?? ALL}
          onValueChange={(value) => {
            const kind = KINDS.find((candidate) => candidate === value);
            onFilter({ ...filter, kind });
          }}
          options={[
            { value: ALL, label: t(m.events.kind.all) },
            ...KINDS.map((kind) => ({ value: kind, label: t(m.events.kind[kind]) })),
          ]}
        />
      </div>
      {problem !== null && !creating ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {data.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.events.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-2 font-normal">{t(m.events.column.name)}</th>
              <th className="py-2 font-normal">{t(m.events.column.kind)}</th>
              <th className="py-2 font-normal">{t(m.events.column.status)}</th>
              <th className="py-2 font-normal">{t(m.events.column.enforcement)}</th>
              <th className="py-2 text-right font-normal">{t(m.events.column.volume)}</th>
              <th className="py-2 font-normal">{t(m.events.column.lastSeen)}</th>
              <th className="py-2 font-normal" />
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.id} className="border-border h-11 border-t">
                <td>
                  <span className="num">{item.name}</span>
                  <span className="text-muted-fg ml-2">{item.display_name}</span>
                </td>
                <td>
                  {t(m.events.kind[item.kind])}
                  {item.is_system ? (
                    <span className="text-muted-fg ml-2 text-xs">{t(m.events.builtIn)}</span>
                  ) : null}
                </td>
                <td>
                  <StatusBadge tone={TONE[item.status]}>
                    {t(m.events.status[item.status])}
                  </StatusBadge>
                </td>
                <td>{t(m.events.enforcement[item.enforcement])}</td>
                <td className="num text-right">{format.number(item.volume_30d)}</td>
                <td className="text-muted-fg">
                  {item.last_seen_at ? format.relative(item.last_seen_at) : t(m.events.never)}
                </td>
                <td className="text-right">
                  <span className="inline-flex gap-2">
                    <Button
                      onClick={() => {
                        setOpen(item);
                      }}
                    >
                      {t(m.events.properties)}
                    </Button>
                    {writable ? (
                      <Button
                        disabled={toggle.isPending}
                        onClick={() => {
                          setProblem(null);
                          toggle.mutate(item);
                        }}
                      >
                        {t(item.status === 'blocked' ? m.events.unblock : m.events.block)}
                      </Button>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        title={t(m.events.schema.title, { name: open?.name ?? '' })}
      >
        {open && Object.keys(open.properties_schema.properties).length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.events.schema.property)}</th>
                <th className="py-1 font-normal">{t(m.events.schema.type)}</th>
                <th className="py-1 font-normal">{t(m.events.schema.required)}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(open.properties_schema.properties).map(([name, spec]) => (
                <tr key={name} className="border-border border-t">
                  <td className="num py-1.5">{name}</td>
                  <td className="num py-1.5">{spec.type}</td>
                  <td className="py-1.5">{spec.required ? t(m.events.schema.required) : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-muted-fg text-sm">{t(m.events.schema.none)}</p>
        )}
        {open ? (
          <p className="text-muted-fg text-xs">
            {t(
              open.properties_schema.additional_properties
                ? m.events.schema.additional
                : m.events.schema.closed,
            )}
          </p>
        ) : null}
      </Dialog>
      <Dialog
        open={creating}
        onOpenChange={(next) => {
          if (!next) onCreating(false);
        }}
        title={t(m.events.form.createTitle)}
      >
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <CreateEventForm
          pending={create.isPending}
          onSubmit={(values) => {
            setProblem(null);
            create.mutate(values);
          }}
        />
      </Dialog>
    </div>
  );
}
