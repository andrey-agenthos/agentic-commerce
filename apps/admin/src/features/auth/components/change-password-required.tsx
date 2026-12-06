import { accountApi, type ApiClientOptions } from '@commerce/api-client';
import { meChangePassword } from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useT } from '../../../shared/i18n';
import { Button, Input } from '../../../shared/ui';
import { authMessages } from '../messages';

const m = authMessages.changePassword;

// FE-60: the contract's fields; the 12-character floor of BR-F01-10 and the confirmation are the form's.
const schema = meChangePassword.input
  .extend({
    current_password: z.string().min(1),
    new_password: z.string().min(12),
    confirm: z.string(),
  })
  .refine((values) => values.new_password === values.confirm, { path: ['confirm'] });
type Values = z.input<typeof schema>;

/** `/change-password-required` (F01 §12.6): the session exists, the password was found in a breach. */
export function ChangePasswordRequired({
  api,
  onChanged,
}: {
  api: ApiClientOptions;
  onChanged: () => void;
}) {
  const t = useT();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { current_password: '', new_password: '', confirm: '' },
  });
  const mutation = useMutation({
    mutationFn: (values: Values) =>
      accountApi.changePassword(api, {
        current_password: values.current_password,
        new_password: values.new_password,
      }),
    onSuccess: onChanged,
  });
  const { errors } = form.formState;
  const fields = [
    { name: 'current_password', label: m.current, autoComplete: 'current-password' },
    { name: 'new_password', label: m.next, autoComplete: 'new-password' },
    { name: 'confirm', label: m.confirm, autoComplete: 'new-password' },
  ] as const;
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) =>
        void form.handleSubmit((values) => {
          mutation.mutate(values);
        })(event)
      }
    >
      <p className="text-muted-fg">{t(m.intro)}</p>
      {fields.map(({ name, label, autoComplete }) => (
        <div key={name} className="flex flex-col gap-1">
          <label htmlFor={name} className="text-sm font-medium">
            {t(label)}
          </label>
          <Input
            id={name}
            type="password"
            autoComplete={autoComplete}
            aria-invalid={errors[name] ? true : undefined}
            {...form.register(name)}
          />
          {errors[name] ? (
            <p role="alert" className="text-bad-fg text-xs">
              {t(
                name === 'confirm'
                  ? m.mismatch
                  : name === 'new_password'
                    ? m.tooShort
                    : authMessages.required,
              )}
            </p>
          ) : null}
        </div>
      ))}
      {mutation.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.failed)}
        </p>
      ) : null}
      <Button type="submit" variant="primary" disabled={mutation.isPending}>
        {t(m.submit)}
      </Button>
    </form>
  );
}
