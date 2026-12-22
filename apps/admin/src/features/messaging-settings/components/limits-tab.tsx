import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  automationSettingsUpdate,
  frequencyCapPolicyCreate,
  frequencyCapPolicyDelete,
  frequencyCapPolicyUpdate,
  type FrequencyCapPolicy,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Input, Select, Switch } from '../../../shared/ui';
import { automationSettingsQuery, frequencyCapsQuery } from '../api/queries';
import { messagingMessages as m } from '../lib/messages';

const DAY = 86_400;
/** Every half hour of the day; a stored value off the grid stays selectable. */
const TIMES = Array.from(
  { length: 48 },
  (_, index) => `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`,
);
const timeOptions = (current: string) =>
  [...new Set([...TIMES, current])].sort().map((value) => ({ value, label: value }));

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  adding: boolean;
  onAdding: (open: boolean) => void;
};

function problemOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

/** F19 §12.14 Frequency caps & quiet hours (slice F19.35), email only in the MVP. */
export function LimitsTab({ client, environmentId, writable, adding, onAdding }: Props) {
  const t = useT();
  const { data } = useSuspenseQuery(frequencyCapsQuery(client, environmentId));
  const caps = data.items.filter((cap) => cap.channel === 'email' || cap.channel === 'any');

  return (
    <div className="flex flex-col gap-4 overflow-auto p-4 md:p-6">
      <section
        aria-label={t(m.limits.howOften)}
        className="border-border bg-panel flex max-w-2xl flex-col gap-3 rounded-lg border p-4"
      >
        <h2 className="text-sm font-medium">{t(m.limits.howOften)}</h2>
        <p className="text-muted-fg text-xs">{t(m.limits.howOftenHint)}</p>
        {caps.length === 0 && !adding ? <p className="text-sm">{t(m.limits.none)}</p> : null}
        {caps.map((cap, index) => (
          <CapForm
            key={`${cap.id}-${String(cap.version)}`}
            client={client}
            environmentId={environmentId}
            writable={writable}
            cap={cap}
            number={index + 1}
          />
        ))}
        {adding ? (
          <CapForm
            client={client}
            environmentId={environmentId}
            writable={writable}
            cap={null}
            number={caps.length + 1}
            onDone={() => {
              onAdding(false);
            }}
          />
        ) : null}
      </section>
      <QuietHoursForm client={client} environmentId={environmentId} writable={writable} />
    </div>
  );
}

type CapValues = {
  is_active: boolean;
  max_messages: number;
  days: number;
  on_exceed: FrequencyCapPolicy['on_exceed'];
};

function CapForm(props: {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  cap: FrequencyCapPolicy | null;
  number: number;
  onDone?: () => void;
}) {
  const { client, environmentId, writable, cap, number, onDone } = props;
  const t = useT();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { control, register, handleSubmit } = useForm<CapValues>({
    defaultValues: {
      is_active: cap?.is_active ?? true,
      max_messages: cap?.max_messages ?? 4,
      days: cap ? Math.max(1, Math.round(cap.window_seconds / DAY)) : 7,
      on_exceed: cap?.on_exceed ?? 'drop',
    },
  });
  const failed = (error: unknown) => {
    setProblem(problemOf(error) ?? t(m.failed));
  };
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
      setSaved(true);
      onDone?.();
      await queryClient.invalidateQueries();
    },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (id: string) => callOperation(scoped, frequencyCapPolicyDelete, { id }),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: failed,
  });

  return (
    <form
      aria-label={t(m.limits.limit, { number: String(number) })}
      className="border-border flex flex-col gap-3 border-t pt-3"
      onSubmit={(event) => {
        setProblem(null);
        setSaved(false);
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
            <Switch checked={field.value} disabled={!writable} onCheckedChange={field.onChange} />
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
            disabled={!writable}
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
            disabled={!writable}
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
              disabled={!writable}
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
      {saved ? (
        <p role="status" className="text-ok-fg text-sm">
          {t(m.limits.saved)}
        </p>
      ) : null}
      {writable ? (
        <span className="flex gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {t(m.limits.save)}
          </Button>
          {cap ? (
            <Button
              disabled={remove.isPending}
              onClick={() => {
                setRemoving(true);
              }}
            >
              {t(m.limits.remove)}
            </Button>
          ) : null}
        </span>
      ) : null}
      {cap ? (
        <ConfirmDialog
          open={removing}
          onOpenChange={setRemoving}
          title={t(m.limits.removeTitle)}
          body={t(m.limits.removeBody)}
          confirmLabel={t(m.limits.remove)}
          onConfirm={() => {
            remove.mutate(cap.id);
            setRemoving(false);
          }}
        />
      ) : null}
    </form>
  );
}

type QuietValues = { enabled: boolean; start: string; end: string };

function QuietHoursForm(props: {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
}) {
  const { client, environmentId, writable } = props;
  const t = useT();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(automationSettingsQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const email = settings.quiet_hours.email;
  const { control, handleSubmit } = useForm<QuietValues>({
    defaultValues: {
      enabled: email?.enabled ?? false,
      start: email?.start ?? '21:00',
      end: email?.end ?? '08:00',
    },
  });
  const save = useMutation({
    mutationFn: (values: QuietValues) =>
      callOperation({ ...client, environmentId }, automationSettingsUpdate, {
        quiet_hours: { ...settings.quiet_hours, email: { ...email, ...values } },
      }),
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries();
    },
    onError: (error: unknown) => {
      setProblem(problemOf(error) ?? t(m.failed));
    },
  });

  return (
    <section
      aria-label={t(m.limits.quietTitle)}
      className="border-border bg-panel flex max-w-2xl flex-col gap-3 rounded-lg border p-4"
    >
      <h2 className="text-sm font-medium">{t(m.limits.quietTitle)}</h2>
      <p className="text-muted-fg text-xs">{t(m.limits.quietHint)}</p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          setProblem(null);
          setSaved(false);
          void handleSubmit((values) => {
            save.mutate(values);
          })(event);
        }}
      >
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="enabled"
            render={({ field }) => (
              <Switch checked={field.value} disabled={!writable} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.limits.quietOn)}
        </label>
        <div className="grid grid-cols-2 gap-3">
          {(['start', 'end'] as const).map((name) => {
            const label = t(name === 'start' ? m.limits.from : m.limits.to);
            return (
              <div key={name} className="flex flex-col gap-1 text-sm">
                <span>{label}</span>
                <Controller
                  control={control}
                  name={name}
                  render={({ field }) => (
                    <Select
                      aria-label={label}
                      value={field.value}
                      disabled={!writable}
                      onValueChange={field.onChange}
                      options={timeOptions(field.value)}
                    />
                  )}
                />
              </div>
            );
          })}
        </div>
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-ok-fg text-sm">
            {t(m.limits.saved)}
          </p>
        ) : null}
        {writable ? (
          <Button type="submit" variant="primary" className="self-start" disabled={save.isPending}>
            {t(m.limits.save)}
          </Button>
        ) : null}
      </form>
    </section>
  );
}
