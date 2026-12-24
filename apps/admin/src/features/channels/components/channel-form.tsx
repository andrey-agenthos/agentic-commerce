import { ApiRequestError } from '@commerce/api-client';
import { useState, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Button, Input, Select, Textarea } from '../../../shared/ui';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { channelMessages as m } from '../lib/messages';

export type ChannelField = {
  name: string;
  label: MessageDescriptor;
  kind: 'text' | 'textarea' | 'select';
  options?: readonly { value: string; label: MessageDescriptor }[];
  hint?: MessageDescriptor;
  /** Shown instead of an input; the value cannot change here. */
  locked?: MessageDescriptor;
  placeholder?: string;
};

type Props = {
  fields: readonly ChannelField[];
  values: Record<string, string>;
  canWrite: boolean;
  /** Sends the changed values; throws `ApiRequestError` for a refusal. */
  save: (values: Record<string, string>, changed: string[]) => Promise<unknown>;
  extra?: ReactNode;
};

/** A form of the channel detail tabs: text-like fields, one save, API errors on the fields. */
export function ChannelForm({ fields, values, canWrite, save, extra }: Props) {
  const t = useT();
  const [saved, setSaved] = useState(false);
  const [rootError, setRootError] = useState<MessageDescriptor | null>(null);
  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isDirty, dirtyFields, isSubmitting },
  } = useForm({ values });

  const onSubmit = handleSubmit(async (next) => {
    setSaved(false);
    setRootError(null);
    const changed = Object.keys(dirtyFields);
    try {
      await save(next, changed);
      reset(next);
      setSaved(true);
    } catch (error) {
      if (!(error instanceof ApiRequestError)) {
        setRootError(m.actions.failed);
        return;
      }
      if (error.code === 'CONFLICT') {
        setRootError(m.actions.conflict);
        return;
      }
      let placed = false;
      for (const item of error.body?.errors ?? []) {
        if (item.field && fields.some((field) => field.name === item.field)) {
          setError(item.field, { type: 'server', message: item.message });
          placed = true;
        }
      }
      if (!placed) setRootError(m.actions.failed);
    }
  });

  return (
    <form
      className="surface-card m-6 flex max-w-xl flex-col gap-4 p-5"
      noValidate
      onSubmit={(event) => {
        void onSubmit(event);
      }}
    >
      {fields.map((field) => {
        const id = `channel-${field.name}`;
        const error = errors[field.name]?.message;
        const message = typeof error === 'string' ? error : undefined;
        const disabled = !canWrite || field.locked !== undefined;
        const common = {
          id,
          disabled,
          'aria-invalid': message ? true : undefined,
          'aria-describedby': message ? `${id}-error` : undefined,
          placeholder: field.placeholder,
        };
        return (
          <div key={field.name} className="flex flex-col gap-1">
            <label htmlFor={id} className="text-sm font-medium">
              {t(field.label)}
            </label>
            {field.kind === 'textarea' ? (
              <Textarea rows={3} {...common} {...register(field.name)} />
            ) : field.kind === 'select' ? (
              <Controller
                control={control}
                name={field.name}
                render={({ field: controlled }) => (
                  <Select
                    id={id}
                    disabled={disabled}
                    invalid={message !== undefined}
                    value={controlled.value}
                    onValueChange={controlled.onChange}
                    options={(field.options ?? []).map((option) => ({
                      value: option.value,
                      label: t(option.label),
                    }))}
                  />
                )}
              />
            ) : (
              <Input type="text" {...common} {...register(field.name)} />
            )}
            {field.locked ? <p className="text-muted-fg text-xs">{t(field.locked)}</p> : null}
            {field.hint ? <p className="text-muted-fg text-xs">{t(field.hint)}</p> : null}
            {message ? (
              <p id={`${id}-error`} role="alert" className="text-bad-fg text-xs">
                {message}
              </p>
            ) : null}
          </div>
        );
      })}
      {extra}
      {!canWrite ? <p className="text-muted-fg text-sm">{t(m.actions.readOnly)}</p> : null}
      {rootError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(rootError)}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="text-ok-fg text-sm">
          {t(m.actions.saved)}
        </p>
      ) : null}
      {canWrite ? (
        <div>
          <Button type="submit" variant="primary" disabled={isSubmitting || !isDirty}>
            {t(isSubmitting ? m.actions.saving : m.actions.save)}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
