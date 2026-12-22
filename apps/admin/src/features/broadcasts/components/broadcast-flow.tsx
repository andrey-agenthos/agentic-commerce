import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  broadcastCreate,
  broadcastSchedule,
  broadcastSendNow,
  broadcastUpdate,
  type Broadcast,
} from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { segmentsQuery } from '../../audiences';
import { templatesQuery } from '../../message-templates';
import { SkipReasons } from '../../results';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  cn,
  ConfirmDialog,
  DatePicker,
  ErrorPanel,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
} from '../../../shared/ui';
import { audienceCheckQuery, broadcastQuery } from '../api/queries';
import { broadcastMessages as m } from '../lib/messages';
import { fromStoreTime, QUARTER_HOURS, toStoreTime, type Wall } from '../lib/time';
import { useProblem } from './use-problem';

const STEPS = ['audience', 'email', 'time', 'check'] as const;
const LEAD_MS = 5 * 60 * 1000;

type Values = {
  name: string;
  audiences: string[];
  template: string;
  when: 'now' | 'later';
  date: string;
  time: string;
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  timeZone: string;
  /** The draft being changed, or nothing for a new one. */
  broadcast: Broadcast | null;
  /** The draft now exists (first step saved) or was sent. */
  onSaved: (id: string) => void;
};

function initial(broadcast: Broadcast | null, timeZone: string): Values {
  const at: Wall | null = broadcast?.send_at
    ? toStoreTime(new Date(broadcast.send_at), timeZone)
    : null;
  return {
    name: broadcast?.name ?? '',
    audiences: broadcast?.audience.include_segment_ids ?? [],
    template: broadcast?.template_id ?? '',
    when: broadcast?.send_mode === 'scheduled' ? 'later' : 'now',
    date: at?.date ?? '',
    time: at?.time ?? '10:00',
  };
}

/** F19 §12.9 (part 1): Audience → Email → Time → Check and send. */
export function BroadcastFlow({ client, environmentId, timeZone, broadcast, onSaved }: Props) {
  const t = useT();
  const id = useId();
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [late, setLate] = useState(false);
  const { problem, report, clear } = useProblem();
  const form = useForm<Values>({ defaultValues: initial(broadcast, timeZone) });
  const values = useWatch({ control: form.control }) as Values;
  const scope = { ...client, environmentId };

  const audiences = useQuery(segmentsQuery(client, environmentId));
  const templates = useQuery(templatesQuery(client, environmentId, 'email'));
  const check = useQuery({
    ...audienceCheckQuery(client, environmentId, values.audiences),
    enabled: step === 3 && values.audiences.length > 0,
    staleTime: 0,
  });

  const sendAt = () => fromStoreTime({ date: values.date, time: values.time }, timeZone);
  const fields = () => ({
    name: values.name.trim(),
    audience: { include_segment_ids: values.audiences },
    template_id: values.template === '' ? null : values.template,
    send_mode: values.when === 'now' ? ('immediate' as const) : ('scheduled' as const),
    send_at: values.when === 'later' && values.date !== '' ? sendAt().toISOString() : null,
  });

  const keep = (saved: Broadcast) => {
    queryClient.setQueryData(broadcastQuery(client, environmentId, saved.id).queryKey, saved);
  };
  const save = useMutation({
    mutationFn: () =>
      broadcast === null
        ? callOperation(scope, broadcastCreate, fields())
        : callOperation(scope, broadcastUpdate, { id: broadcast.id, ...fields() }),
    onSuccess: (saved) => {
      keep(saved);
      if (broadcast === null) onSaved(saved.id);
      setStep((current) => Math.min(current + 1, STEPS.length - 1));
    },
    onError: report,
  });
  const send = useMutation({
    mutationFn: (draft: Broadcast) =>
      values.when === 'now'
        ? callOperation(scope, broadcastSendNow, { id: draft.id })
        : callOperation(scope, broadcastSchedule, {
            id: draft.id,
            send_at: sendAt().toISOString(),
          }),
    onSuccess: async (saved) => {
      keep(saved);
      await queryClient.invalidateQueries();
      onSaved(saved.id);
    },
    onError: report,
  });

  const complete = [
    values.name.trim() !== '' && values.audiences.length > 0,
    values.template !== '',
    values.when === 'now' || values.date !== '',
  ];
  const next = () => {
    clear();
    if (step === 2 && values.when === 'later' && sendAt().getTime() < Date.now() + LEAD_MS) {
      setLate(true);
      return;
    }
    setLate(false);
    save.mutate();
  };

  const published = (templates.data?.items ?? []).filter(
    (item) => item.category === 'marketing' && item.published !== null,
  );

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <ol aria-label={t(m.stepsLabel)} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {STEPS.map((name, index) => (
          <li
            key={name}
            aria-current={index === step ? 'step' : undefined}
            className={cn(
              'flex items-center gap-1.5',
              index === step ? 'font-semibold' : 'text-muted-fg',
            )}
          >
            <span className="num">{index + 1}</span>
            {t(m.steps[name])}
          </li>
        ))}
      </ol>

      {step === 0 ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-name`} className="text-sm font-medium">
              {t(m.name)}
            </label>
            <Input id={`${id}-name`} maxLength={120} {...form.register('name')} />
            <p className="text-muted-fg text-xs">{t(m.nameHint)}</p>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t(m.audienceLabel)}</legend>
            {audiences.isError ? <ErrorPanel error={audiences.error} /> : null}
            {audiences.data?.items.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.noAudiences)}</p>
            ) : null}
            {audiences.data?.items.map((segment) => (
              <label
                key={segment.id}
                className="border-border flex items-center gap-3 rounded-lg border p-3 text-sm"
              >
                <Checkbox
                  checked={values.audiences.includes(segment.id)}
                  onCheckedChange={(checked) => {
                    form.setValue(
                      'audiences',
                      checked
                        ? [...values.audiences, segment.id]
                        : values.audiences.filter((item) => item !== segment.id),
                    );
                  }}
                />
                <span className="flex-1 break-words">{segment.name}</span>
                <span className="text-muted-fg text-xs">
                  {t(m.customers, { count: segment.member_count })}
                </span>
              </label>
            ))}
            <p className="text-muted-fg text-xs">{t(m.audienceHint)}</p>
          </fieldset>
        </div>
      ) : null}

      {step === 1 ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-template`} className="text-sm font-medium">
            {t(m.template)}
          </label>
          <Select
            id={`${id}-template`}
            value={values.template}
            placeholder={t(m.templatePlaceholder)}
            options={[
              // The empty choice carries the placeholder; `Select` shows no text for '' otherwise.
              { value: '', label: t(m.templatePlaceholder) },
              ...published.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onValueChange={(value) => {
              form.setValue('template', value);
            }}
          />
          <p className="text-muted-fg text-xs">{t(m.templateHint)}</p>
          {templates.isError ? <ErrorPanel error={templates.error} /> : null}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="flex flex-col gap-3">
          <span id={`${id}-when`} className="text-sm font-medium">
            {t(m.when)}
          </span>
          <RadioGroup
            aria-labelledby={`${id}-when`}
            value={values.when}
            onValueChange={(value) => {
              form.setValue('when', value === 'later' ? 'later' : 'now');
              setLate(false);
            }}
          >
            {(['now', 'later'] as const).map((option) => (
              <label key={option} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={option} />
                {t(option === 'now' ? m.now : m.later)}
              </label>
            ))}
          </RadioGroup>
          {values.when === 'later' ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-3">
                <div className="flex w-48 flex-col gap-1">
                  <label htmlFor={`${id}-date`} className="text-sm">
                    {t(m.date)}
                  </label>
                  <DatePicker
                    id={`${id}-date`}
                    value={values.date}
                    onChange={(value) => {
                      form.setValue('date', value);
                    }}
                  />
                </div>
                <div className="flex w-32 flex-col gap-1">
                  <label htmlFor={`${id}-time`} className="text-sm">
                    {t(m.hour)}
                  </label>
                  <Select
                    id={`${id}-time`}
                    value={values.time}
                    options={[...new Set([...QUARTER_HOURS, values.time])]
                      .sort()
                      .map((value) => ({ value, label: value }))}
                    onValueChange={(value) => {
                      form.setValue('time', value);
                    }}
                  />
                </div>
              </div>
              <p className="text-muted-fg text-xs">{t(m.storeTime, { zone: timeZone })}</p>
              {late ? (
                <p role="alert" className="text-bad-fg text-sm">
                  {t(m.tooSoon)}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {step === 3 ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium break-words">{values.name}</p>
          {check.isError ? <ErrorPanel error={check.error} /> : null}
          {check.isFetching ? (
            <p role="status" className="text-muted-fg text-sm">
              {t(m.checking)}
            </p>
          ) : check.data ? (
            <>
              <p className="text-base font-semibold">
                {t(m.willReceive, { count: check.data.will_receive })}
              </p>
              <p className="text-sm">{t(m.willSkip, { count: check.data.skipped })}</p>
              {check.data.skipped > 0 ? (
                <SkipReasons reasons={check.data.skipped_by_reason} />
              ) : null}
              <p className="text-muted-fg text-xs">{t(m.checkNote)}</p>
            </>
          ) : null}
          <p className="text-sm">
            {values.when === 'now'
              ? t(m.sendsNow)
              : t(m.sendTime, { date: values.date, time: values.time })}
          </p>
        </div>
      ) : null}

      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {step > 0 ? (
          <Button
            onClick={() => {
              clear();
              setStep(step - 1);
            }}
          >
            {t(m.previous)}
          </Button>
        ) : null}
        {step < 3 ? (
          <Button variant="primary" disabled={!complete[step] || save.isPending} onClick={next}>
            {t(m.next)}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={broadcast === null || !check.data?.will_receive || send.isPending}
            onClick={() => {
              clear();
              if (values.when === 'now') setConfirming(true);
              else if (broadcast) send.mutate(broadcast);
            }}
          >
            {t(values.when === 'now' ? m.send : m.schedule)}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.sendTitle, { name: values.name })}
        body={t(m.sendBody, { count: check.data?.will_receive ?? 0 })}
        confirmLabel={t(m.send)}
        onConfirm={() => {
          if (broadcast) send.mutate(broadcast);
        }}
      />
    </div>
  );
}
