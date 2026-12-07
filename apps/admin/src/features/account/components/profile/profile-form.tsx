import { ApiRequestError, accountApi, meQueryOptions } from '@commerce/api-client';
import { meUpdateProfile, type User } from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { useT, type MessageDescriptor } from '../../../../shared/i18n';
import { Button, Checkbox, Input, RadioGroup, RadioGroupItem, Select } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { securityMessages } from '../../security-messages';
import { ErrorLine } from '../error-line';

const m = securityMessages;

// FE-60: the contract's rules per field; the form edits strings, so an empty phone means "none".
const schema = z.object({
  full_name: meUpdateProfile.input.shape.full_name.unwrap(),
  phone: z.union([z.literal(''), z.string().regex(/^\+[1-9]\d{6,14}$/)]),
  dashboard_language: z.string().min(2),
  locale: z.string().min(2),
  timezone: z.string().min(1),
  date_format: meUpdateProfile.input.shape.date_format.unwrap(),
  marketing_opt_in: z.boolean(),
});
type Values = z.infer<typeof schema>;

const LANGUAGES = ['en', 'bs', 'hr', 'sr'] as const;
const LOCALES = ['en-US', 'en-GB', 'bs-BA', 'hr-HR', 'sr-Latn-BA', 'sr-Cyrl-BA', 'de-DE'] as const;
const DATE_FORMATS: readonly { value: Values['date_format']; label: MessageDescriptor }[] = [
  { value: 'locale', label: m.profile.dateLocale },
  { value: 'iso', label: m.profile.dateIso },
  { value: 'us', label: m.profile.dateUs },
  { value: 'eu', label: m.profile.dateEu },
];

function toValues(user: User): Values {
  return {
    full_name: user.full_name ?? '',
    phone: user.phone ?? '',
    dashboard_language: user.dashboard_language,
    locale: user.locale,
    timezone: user.timezone,
    date_format: user.date_format,
    marketing_opt_in: user.marketing_opt_in,
  };
}

/** Option list that always contains the saved value, each shown by its own (native) name. */
function options(known: readonly string[], current: string): { value: string; label: string }[] {
  const values = known.includes(current) ? [...known] : [current, ...known];
  return values.map((value) => ({
    value,
    label: new Intl.DisplayNames([value], { type: 'language' }).of(value) ?? value,
  }));
}

type Props = { user: User; onReloaded: () => void };

/** The Profile tab (F01 §12.8): saved with `expected_version`; a stale save asks to reload. */
export function ProfileForm({ user, onReloaded }: Props) {
  const t = useT();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const defaults = toValues(user);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: defaults });
  const { errors, isDirty, dirtyFields } = form.formState;
  const save = useMutation({
    mutationFn: (values: Values) => {
      const changed = Object.keys(dirtyFields) as (keyof Values)[];
      const patch: Record<string, unknown> = {};
      for (const key of changed)
        patch[key] = key === 'phone' && values.phone === '' ? null : values[key];
      const input = { ...patch, expected_version: user.version } as z.input<
        typeof meUpdateProfile.input
      >;
      return accountApi.updateProfile(api, input);
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(meQueryOptions(api).queryKey, (current) => ({
        ...saved,
        csrf_token: current?.csrf_token ?? null,
      }));
      form.reset(toValues(saved));
    },
  });
  const conflict = save.error instanceof ApiRequestError && save.error.code === 'CONFLICT';
  const zones = Intl.supportedValuesOf('timeZone');
  const timezones = zones.includes(user.timezone) ? zones : [user.timezone, ...zones];

  const select = (
    name: 'dashboard_language' | 'locale' | 'timezone',
    label: MessageDescriptor,
    list: { value: string; label: string }[],
  ) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`profile-${name}`} className="text-sm font-medium">
        {t(label)}
      </label>
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => (
          <Select
            id={`profile-${name}`}
            value={field.value}
            onValueChange={field.onChange}
            options={list}
          />
        )}
      />
    </div>
  );

  return (
    <form
      noValidate
      className="flex max-w-xl flex-col gap-4 p-4"
      onSubmit={(event) =>
        void form.handleSubmit((values) => {
          save.mutate(values);
        })(event)
      }
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="profile-full_name" className="text-sm font-medium">
          {t(m.profile.fullName)}
        </label>
        <Input
          id="profile-full_name"
          disabled={user.managed_by_scim}
          aria-invalid={errors.full_name ? true : undefined}
          {...form.register('full_name')}
        />
        {user.managed_by_scim ? <p className="text-muted-fg text-xs">{t(m.profile.scim)}</p> : null}
        {errors.full_name ? (
          <p role="alert" className="text-bad-fg text-xs">
            {t(m.common.required)}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="profile-email" className="text-sm font-medium">
          {t(m.profile.email)}
        </label>
        <Input id="profile-email" readOnly value={user.email} />
        {user.email_verified ? null : (
          <p className="text-warn-fg text-xs">{t(m.profile.unverified)}</p>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="profile-phone" className="text-sm font-medium">
          {t(m.profile.phone)}
        </label>
        <Input
          id="profile-phone"
          type="tel"
          autoComplete="tel"
          aria-invalid={errors.phone ? true : undefined}
          {...form.register('phone')}
        />
        {errors.phone ? (
          <p role="alert" className="text-bad-fg text-xs">
            {t(m.profile.phoneInvalid)}
          </p>
        ) : null}
      </div>
      {select(
        'dashboard_language',
        m.profile.language,
        options(LANGUAGES, user.dashboard_language),
      )}
      {select('locale', m.profile.locale, options(LOCALES, user.locale))}
      {select(
        'timezone',
        m.profile.timezone,
        timezones.map((zone) => ({ value: zone, label: zone })),
      )}
      <fieldset className="flex flex-col gap-1.5 text-sm">
        <legend className="mb-1 font-medium">{t(m.profile.dateFormat)}</legend>
        <Controller
          control={form.control}
          name="date_format"
          render={({ field }) => (
            <RadioGroup value={field.value} onValueChange={field.onChange}>
              {DATE_FORMATS.map(({ value, label }) => (
                <label key={value} className="flex items-center gap-2">
                  <RadioGroupItem value={value} />
                  {t(label)}
                </label>
              ))}
            </RadioGroup>
          )}
        />
      </fieldset>
      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={form.control}
          name="marketing_opt_in"
          render={({ field }) => (
            <Checkbox
              checked={field.value}
              onCheckedChange={(checked) => {
                field.onChange(checked);
              }}
            />
          )}
        />
        {t(m.profile.marketing)}
      </label>

      {conflict ? (
        <div
          role="alert"
          className="bg-warn-bg text-warn-fg flex items-center gap-3 rounded-md px-3 py-2 text-sm"
        >
          <span>{t(m.profile.conflict)}</span>
          <Button
            size="sm"
            onClick={() => {
              void queryClient
                .invalidateQueries({ queryKey: meQueryOptions(api).queryKey })
                .then(onReloaded);
            }}
          >
            {t(m.profile.reload)}
          </Button>
        </div>
      ) : save.isError ? (
        <ErrorLine error={save.error} />
      ) : null}
      {save.isSuccess && !isDirty ? (
        <p role="status" className="text-ok-fg text-sm">
          {t(m.profile.saved)}
        </p>
      ) : null}
      {isDirty ? (
        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {t(save.isPending ? m.common.saving : m.common.save)}
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => {
              form.reset(defaults);
              save.reset();
            }}
          >
            {t(m.profile.discard)}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
