import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  hostedCheckoutSettingsTranslationUpdate,
  type HostedCheckoutSettings,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Textarea } from '../../../shared/ui';
import { languagesQuery } from '../../languages';
import { hostedCheckoutSettingsQuery } from '../api/queries';
import { hostedCheckoutMessages as m } from '../lib/messages';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  settings: HostedCheckoutSettings;
  disabled: boolean;
};

/**
 * §12.1 the notice's Translations button (§5.2): one field per other language of the
 * environment, each saved with `hosted_checkout_settings.translation_update`; an empty field
 * removes the translation, so the base notice applies there again.
 */
export function NoticeTranslations({ client, environmentId, settings, disabled }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const languages = useQuery({ ...languagesQuery(client, environmentId), enabled: open });
  const saved = new Map(settings.translations.map((row) => [row.locale, row.notice ?? '']));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const others = (languages.data?.items ?? []).filter((item) => !item.is_default && item.is_active);

  const save = async (locale: string) => {
    const text = (drafts[locale] ?? saved.get(locale) ?? '').trim();
    setBusy(locale);
    setProblem(null);
    try {
      await callOperation({ ...client, environmentId }, hostedCheckoutSettingsTranslationUpdate, {
        locale,
        notice: text === '' ? null : text,
      });
      await queryClient.invalidateQueries({
        queryKey: hostedCheckoutSettingsQuery(client, environmentId).queryKey,
      });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={disabled}
        onClick={() => {
          setDrafts({});
          setOpen(true);
        }}
      >
        {t(m.translations.open, { count: settings.translations.length })}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t(m.translations.title)}
        description={t(m.translations.description)}
      >
        <div className="flex flex-col gap-4 text-sm">
          {languages.isSuccess && others.length === 0 ? <p>{t(m.translations.none)}</p> : null}
          {others.map((language) => {
            const value = drafts[language.locale] ?? saved.get(language.locale) ?? '';
            return (
              <div key={language.locale} className="flex flex-col gap-1">
                <label htmlFor={`notice-${language.locale}`} className="font-medium">
                  {language.effective_name}
                </label>
                <Textarea
                  id={`notice-${language.locale}`}
                  rows={2}
                  maxLength={280}
                  placeholder={settings.notice ?? ''}
                  value={value}
                  onChange={(event) => {
                    setDrafts({ ...drafts, [language.locale]: event.target.value });
                  }}
                />
                <div>
                  <Button
                    size="sm"
                    disabled={busy !== null || value === (saved.get(language.locale) ?? '')}
                    onClick={() => {
                      void save(language.locale);
                    }}
                  >
                    {t(m.translations.save)}
                  </Button>
                </div>
              </div>
            );
          })}
          {problem ? (
            <p role="alert" className="text-bad-fg">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}
