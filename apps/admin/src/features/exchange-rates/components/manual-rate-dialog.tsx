import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { exchangeRateCreate } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { CurrencySelect, DateTimeInput } from '../../../shared/inputs';
import { SettingsField } from '../../../shared/settings';
import { Button, Dialog, Input } from '../../../shared/ui';
import { exchangeRateMessages as m } from '../lib/messages';

type ManualRateDialogProps = {
  client: ApiClientOptions;
  /** The store's zone; "valid from" is read on its clock. */
  timeZone: string;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
};

/** "Add manual rate" (F05 §12.9): a pair, its rate, and from when it counts. */
export function ManualRateDialog({ client, timeZone, onClose, onSaved }: ManualRateDialogProps) {
  const t = useT();
  const [values, setValues] = useState({ base: '', quote: '', rate: '', from: '', note: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<typeof values>) => {
    setValues((current) => ({ ...current, ...patch }));
  };
  const create = useMutation({
    mutationFn: () =>
      callOperation(client, exchangeRateCreate, {
        base: values.base,
        quote: values.quote,
        rate: values.rate.trim(),
        ...(values.from === '' ? {} : { effective_from: values.from }),
        ...(values.note.trim() === '' ? {} : { note: values.note.trim() }),
      }),
    onSuccess: async () => {
      await onSaved();
      onClose();
    },
    onError: (error) => {
      setProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.form.title)}
      footer={
        <Button
          variant="primary"
          disabled={
            create.isPending ||
            values.base === '' ||
            values.quote === '' ||
            values.rate.trim() === ''
          }
          onClick={() => {
            setProblem(null);
            create.mutate();
          }}
        >
          {t(m.actions.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          {(['base', 'quote'] as const).map((name) => (
            <SettingsField key={name} id={`xr-new-${name}`} label={t(m.form[name])}>
              {(control) => (
                <CurrencySelect
                  {...control}
                  api={client}
                  label={t(m.form[name])}
                  value={values[name]}
                  onChange={(next) => {
                    set({ [name]: next });
                  }}
                />
              )}
            </SettingsField>
          ))}
        </div>
        <SettingsField id="xr-new-rate" label={t(m.form.rate)} help={t(m.form.rateHelp)}>
          {(control) => (
            <Input
              {...control}
              inputMode="decimal"
              className="num"
              value={values.rate}
              onChange={(event) => {
                set({ rate: event.target.value });
              }}
            />
          )}
        </SettingsField>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{t(m.form.from)}</span>
          <DateTimeInput
            mode="datetime"
            label={t(m.form.from)}
            timeZone={timeZone}
            value={values.from}
            onChange={(next) => {
              set({ from: next });
            }}
          />
          <p className="text-muted-fg text-xs">{t(m.form.fromHelp)}</p>
        </div>
        <SettingsField id="xr-new-note" label={t(m.form.note)}>
          {(control) => (
            <Input
              {...control}
              maxLength={500}
              value={values.note}
              onChange={(event) => {
                set({ note: event.target.value });
              }}
            />
          )}
        </SettingsField>
        {problem ? (
          <p role="alert" className="text-bad-fg text-xs">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
