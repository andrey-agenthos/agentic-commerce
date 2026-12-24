import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  frequencyCapPolicyCreate,
  frequencyCapPolicyDelete,
  frequencyCapPolicyUpdate,
  type FrequencyCapPolicy,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { DataTable, DataTableBar, RowActions } from '../../../shared/list';
import {
  Button,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  Input,
  Select,
  StatusBadge,
  Switch,
} from '../../../shared/ui';
import { frequencyCapsQuery } from '../api/queries';
import { messagingMessages as m } from '../lib/messages';
import { problemOf } from '../lib/problem';

const DAY = 86_400;
const daysOf = (cap: FrequencyCapPolicy) => Math.max(1, Math.round(cap.window_seconds / DAY));

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  adding: boolean;
  onAdding: (open: boolean) => void;
};

/** F19 §12.14 Frequency caps (slice F19.35), email only in the MVP. */
export function LimitsTab({ client, environmentId, writable, adding, onAdding }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const { data } = useSuspenseQuery(frequencyCapsQuery(client, environmentId));
  const caps = data.items.filter((cap) => cap.channel === 'email' || cap.channel === 'any');
  const [editing, setEditing] = useState<FrequencyCapPolicy | null>(null);
  const [removing, setRemoving] = useState<FrequencyCapPolicy | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) =>
      callOperation({ ...client, environmentId }, frequencyCapPolicyDelete, { id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (error: unknown) => {
      setProblem(problemOf(error) ?? t(m.failed));
    },
  });

  return (
    <>
      <DataTableBar>
        <p>{t(m.limits.howOftenHint)}</p>
      </DataTableBar>
      {problem !== null ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      ) : null}
      <DataTable
        label={t(m.tabs.limits)}
        count={caps.length}
        empty={<EmptyPanel title={t(m.limits.none)} />}
      >
        <thead>
          <tr>
            <th scope="col">{t(m.limits.maximum)}</th>
            <th scope="col">{t(m.limits.window)}</th>
            <th scope="col">{t(m.limits.overShort)}</th>
            <th scope="col">{t(m.limits.status)}</th>
            <th scope="col" />
          </tr>
        </thead>
        <tbody>
          {caps.map((cap) => (
            <tr key={cap.id}>
              <td className="num">{format.number(cap.max_messages)}</td>
              <td className="num">{t(m.limits.perDays, { days: daysOf(cap) })}</td>
              <td>{t(cap.on_exceed === 'delay' ? m.limits.delay : m.limits.drop)}</td>
              <td>
                <StatusBadge tone={cap.is_active ? 'ok' : 'neutral'}>
                  {t(cap.is_active ? m.limits.isOn : m.limits.isOff)}
                </StatusBadge>
              </td>
              <td>
                {writable ? (
                  <RowActions>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditing(cap);
                      }}
                    >
                      {t(m.limits.edit)}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={remove.isPending}
                      onClick={() => {
                        setProblem(null);
                        setRemoving(cap);
                      }}
                    >
                      {t(m.limits.remove)}
                    </Button>
                  </RowActions>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </DataTable>
      {adding || editing ? (
        <CapDialog
          key={editing?.id ?? 'new'}
          client={client}
          environmentId={environmentId}
          cap={editing}
          onClose={() => {
            setEditing(null);
            onAdding(false);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.limits.removeTitle)}
        body={t(m.limits.removeBody)}
        confirmLabel={t(m.limits.remove)}
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
          setRemoving(null);
        }}
      />
    </>
  );
}

type CapValues = {
  is_active: boolean;
  max_messages: number;
  days: number;
  on_exceed: FrequencyCapPolicy['on_exceed'];
};

type CapDialogProps = {
  client: ApiClientOptions;
  environmentId: string;
  cap: FrequencyCapPolicy | null;
  onClose: () => void;
};

function CapDialog({ client, environmentId, cap, onClose }: CapDialogProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const [problem, setProblem] = useState<string | null>(null);
  const { control, register, handleSubmit } = useForm<CapValues>({
    defaultValues: {
      is_active: cap?.is_active ?? true,
      max_messages: cap?.max_messages ?? 4,
      days: cap ? daysOf(cap) : 7,
      on_exceed: cap?.on_exceed ?? 'drop',
    },
  });
  const save = useMutation({
    mutationFn: async (values: CapValues) => {
      const fields = {
        // The name is for API users only; the screen describes a limit by its numbers.
        name: `Email: max ${String(values.max_messages)} / ${String(values.days)} days`,
        max_messages: values.max_messages,
        window_seconds: values.days * DAY,
        on_exceed: values.on_exceed,
        is_active: values.is_active,
      };
      if (cap) await callOperation(scoped, frequencyCapPolicyUpdate, { id: cap.id, ...fields });
      else await callOperation(scoped, frequencyCapPolicyCreate, { channel: 'email', ...fields });
    },
    onSuccess: async () => {
      onClose();
      await queryClient.invalidateQueries();
    },
    onError: (error: unknown) => {
      setProblem(problemOf(error) ?? t(m.failed));
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(cap ? m.limits.edit : m.limits.add)}
      footer={
        <Button type="submit" form="limit-form" variant="primary" disabled={save.isPending}>
          {t(m.limits.save)}
        </Button>
      }
    >
      <form
        id="limit-form"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          setProblem(null);
          void handleSubmit((values) => {
            save.mutate(values);
          })(event);
        }}
      >
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="is_active"
            render={({ field }) => (
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.limits.on)}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.limits.maximum)}
            <Input
              type="number"
              min={1}
              max={1000}
              required

              {...register('max_messages', { valueAsNumber: true })}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.limits.days)}
            <Input
              type="number"
              min={1}
              max={30}
              required

              {...register('days', { valueAsNumber: true })}
            />
          </label>
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.limits.over)}</span>
          <Controller
            control={control}
            name="on_exceed"
            render={({ field }) => (
              <Select
                aria-label={t(m.limits.over)}
                value={field.value}

                onValueChange={field.onChange}
                options={[
                  { value: 'drop', label: t(m.limits.drop) },
                  { value: 'delay', label: t(m.limits.delay) },
                ]}
              />
            )}
          />
        </div>
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
