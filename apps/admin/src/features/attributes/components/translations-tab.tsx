import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { attributeTranslate, type Attribute } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Input, StatusBadge } from '../../../shared/ui';
import { attributesMessages as m } from '../lib/messages';
import { errorText } from './impact';

type Fields = { name: string; help_text: string; placeholder: string };

function LocaleRow({
  client,
  attribute,
  locale,
  canWrite,
}: {
  client: ApiClientOptions;
  attribute: Attribute;
  locale: string;
  canWrite: boolean;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const current = attribute.translations.find((entry) => entry.locale === locale);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const { register, handleSubmit } = useForm<Fields>({
    defaultValues: {
      name: current?.name ?? '',
      help_text: current?.help_text ?? '',
      placeholder: current?.placeholder ?? '',
    },
  });
  const orNull = (text: string) => (text.trim() === '' ? null : text.trim());
  const save = handleSubmit(async (values) => {
    setMessage(null);
    try {
      await callOperation(client, attributeTranslate, {
        id: attribute.id,
        locale,
        name: orNull(values.name),
        help_text: orNull(values.help_text),
        placeholder: orNull(values.placeholder),
        status: 'published',
        translated_by: 'human',
      });
      setMessage({ ok: true, text: t(m.translations.saved) });
      await queryClient.invalidateQueries({ queryKey: ['attribute.get'] });
    } catch (error) {
      setMessage({ ok: false, text: errorText(error, t(m.translations.failed)) });
    }
  });
  const status = current
    ? current.is_outdated
      ? m.translations.outdated
      : current.status === 'published'
        ? m.translations.published
        : m.translations.draft
    : m.translations.missing;
  return (
    <form
      noValidate
      aria-label={locale}
      className="bg-panel border-border flex flex-col gap-3 rounded-lg border p-4"
      onSubmit={(event) => {
        void save(event);
      }}
    >
      <div className="flex items-center gap-2">
        <h3 className="font-mono text-sm font-semibold">{locale}</h3>
        <StatusBadge tone={current ? (current.is_outdated ? 'warn' : 'ok') : 'neutral'}>
          {t(status)}
        </StatusBadge>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t(m.fields.name)}</span>
        <Input placeholder={attribute.name} disabled={!canWrite} {...register('name')} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t(m.fields.helpText)}</span>
        <Input
          placeholder={attribute.help_text ?? ''}
          disabled={!canWrite}
          {...register('help_text')}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t(m.fields.placeholder)}</span>
        <Input
          placeholder={attribute.placeholder ?? ''}
          disabled={!canWrite}
          {...register('placeholder')}
        />
      </label>
      <div className="flex items-center gap-3">
        {canWrite ? <Button type="submit">{t(m.translations.save)}</Button> : null}
        {message ? (
          <p
            role={message.ok ? 'status' : 'alert'}
            className={message.ok ? 'text-ok-fg text-sm' : 'text-bad-fg text-sm'}
          >
            {message.text}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** The Translations tab (§12.3.5): the attribute's texts in each other content locale. */
export function TranslationsTab({
  client,
  attribute,
  locales,
  canWrite,
}: {
  client: ApiClientOptions;
  attribute: Attribute;
  locales: readonly string[];
  canWrite: boolean;
}) {
  const t = useT();
  if (locales.length === 0) {
    return <p className="text-muted-fg text-sm">{t(m.translations.none)}</p>;
  }
  return (
    <div className="flex max-w-xl flex-col gap-4">
      {locales.map((locale) => (
        <LocaleRow
          key={`${locale}:${String(attribute.version)}`}
          client={client}
          attribute={attribute}
          locale={locale}
          canWrite={canWrite}
        />
      ))}
    </div>
  );
}
