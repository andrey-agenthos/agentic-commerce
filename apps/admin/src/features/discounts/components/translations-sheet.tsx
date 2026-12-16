import { ApiRequestError, callOperation } from '@commerce/api-client';
import { promotionTranslate, type Promotion } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select, Sheet, StatusBadge, Switch, useToast } from '../../../shared/ui';
import type { Client } from '../api/search';
import { builderMessages as m } from '../lib/builder-messages';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  promotion: Promotion;
  /** Content languages other than the default one. */
  locales: readonly string[];
  client: Client;
  readOnly: boolean;
};

type Values = {
  name: string;
  storefront_label: string;
  near_miss_template: string;
  published: boolean;
};

/** The translations drawer of the builder (F13 §12.2): shopper-facing texts per content language. */
export function TranslationsSheet({
  open,
  onOpenChange,
  promotion,
  locales,
  client,
  readOnly,
}: Props) {
  const t = useT();
  const [locale, setLocale] = useState(locales[0] ?? '');
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t(m.translations.title)} size="md">
      {locales.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.translations.noLocales)}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="translation-locale" className="text-sm font-medium">
              {t(m.translations.locale)}
            </label>
            <Select
              id="translation-locale"
              value={locale}
              onValueChange={setLocale}
              options={locales.map((code) => ({ value: code, label: code }))}
            />
          </div>
          <TranslationForm
            key={`${locale}:${String(promotion.version)}`}
            promotion={promotion}
            locale={locale}
            client={client}
            readOnly={readOnly}
          />
        </div>
      )}
    </Sheet>
  );
}

function TranslationForm({
  promotion,
  locale,
  client,
  readOnly,
}: {
  promotion: Promotion;
  locale: string;
  client: Client;
  readOnly: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const current = promotion.translations.find((item) => item.locale === locale);
  const { register, control, handleSubmit, formState } = useForm<Values>({
    defaultValues: {
      name: current?.name ?? '',
      storefront_label: current?.storefront_label ?? '',
      near_miss_template: current?.near_miss_template ?? '',
      published: current?.status === 'published',
    },
  });
  const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation(client, promotionTranslate, {
        id: promotion.id,
        locale,
        name: orNull(values.name),
        storefront_label: orNull(values.storefront_label),
        near_miss_template: orNull(values.near_miss_template),
        translated_by: 'human',
        status: values.published ? 'published' : 'draft',
      });
      await queryClient.invalidateQueries();
      toast.show({ message: t(m.translations.saved) });
    } catch (error) {
      setProblem(error instanceof ApiRequestError ? error.message : t(m.translations.save));
    }
  });
  const fields = [
    ['name', m.translations.name, promotion.name],
    ['storefront_label', m.translations.label, promotion.storefront_label ?? ''],
    ['near_miss_template', m.translations.hint, promotion.near_miss_template ?? ''],
  ] as const;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {current?.is_outdated ? (
        <StatusBadge tone="warn">{t(m.translations.outdated)}</StatusBadge>
      ) : null}
      {fields.map(([name, label, source]) => (
        <div key={name} className="flex flex-col gap-1">
          <label htmlFor={`translation-${name}`} className="text-sm font-medium">
            {t(label)}
          </label>
          <Input
            id={`translation-${name}`}
            placeholder={source}
            disabled={readOnly}
            {...register(name)}
          />
        </div>
      ))}
      <Controller
        control={control}
        name="published"
        render={({ field }) => (
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
            {t(m.translations.published)}
          </label>
        )}
      />
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {readOnly ? null : (
        <div>
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {t(m.translations.save)}
          </Button>
        </div>
      )}
    </form>
  );
}
