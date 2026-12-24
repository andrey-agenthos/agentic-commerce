import { callOperation } from '@commerce/api-client';
import {
  searchSettingsGet,
  searchSettingsUpdate,
  type SearchSettings,
  type SearchSettingsSection,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { createContext, use, useState, type ReactNode } from 'react';
import { FormProvider, useForm, useFormContext, useWatch } from 'react-hook-form';
import { WriteScope, useReadOnly } from '../../../shared/access';
import { deepEqual } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Switch } from '../../../shared/ui';
import { searchSettingsQuery } from '../api/queries';
import { useSearchApi, useSearchContext } from '../hooks/use-search-api';
import { errorText } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';
import { cleanSection, type SettingsValues } from '../lib/settings';

type Message = { ok: boolean; text: string } | null;
type Scope = { channel: string | null; channelLabel: string };
const ScopeContext = createContext<Scope>({ channel: null, channelLabel: '' });

/** The channel whose overrides are edited (null: the environment default). */
export function useSettingsScope(): Scope {
  return use(ScopeContext);
}

type SettingsFormProps = {
  channel: string | null;
  sections: readonly SearchSettingsSection[];
  children: ReactNode;
  /** Beside the form (the live preview). */
  aside?: ReactNode;
  /** Above and below the form, outside it (lists, a second form). */
  before?: ReactNode;
  after?: ReactNode;
};

/**
 * One form over some sections of `search_settings` (default or channel row). Saving sends only the
 * sections that changed, `null` for a channel section that inherits again, with the version read.
 */
export function SettingsForm({
  channel,
  sections,
  children,
  aside,
  before,
  after,
}: SettingsFormProps) {
  const api = useSearchApi();
  const { data: settings } = useSuspenseQuery(searchSettingsQuery(api, channel));
  // Kept here: the body remounts with the saved version, the message stays.
  const [message, setMessage] = useState<Message>(null);
  return (
    <SettingsFormBody
      key={`${channel ?? ''}:${String(settings.version)}:${settings.updated_at ?? ''}`}
      channel={channel}
      sections={sections}
      settings={settings}
      aside={aside}
      before={before}
      after={after}
      message={message}
      setMessage={setMessage}
    >
      {children}
    </SettingsFormBody>
  );
}

function valuesOf(settings: SearchSettings, sections: readonly SearchSettingsSection[]) {
  const values: Record<string, unknown> = { overrides: {} };
  const overrides: Record<string, boolean> = {};
  for (const section of sections) {
    values[section] = structuredClone(settings.settings[section]);
    overrides[section] = settings.overrides[section];
  }
  values['overrides'] = overrides;
  return values as SettingsValues;
}

function SettingsFormBody({
  channel,
  sections,
  settings,
  aside,
  before,
  after,
  children,
  message,
  setMessage,
}: SettingsFormProps & {
  settings: SearchSettings;
  message: Message;
  setMessage: (message: Message) => void;
}) {
  const t = useT();
  const api = useSearchApi();
  const { dashboard, canWrite } = useSearchContext();
  const queryClient = useQueryClient();
  const form = useForm<SettingsValues>({ defaultValues: valuesOf(settings, sections) });
  const target = dashboard.channels.find((item) => item.id === channel);
  const scope: Scope = { channel, channelLabel: target?.name ?? channel ?? '' };

  const submit = form.handleSubmit(async (values) => {
    setMessage(null);
    const patch: Record<string, unknown> = {};
    for (const section of sections) {
      if (channel !== null && section === 'query_log') continue;
      const inherits = channel !== null && values.overrides[section] !== true;
      if (inherits) {
        if (settings.overrides[section]) patch[section] = null;
        continue;
      }
      const next = cleanSection(section, values[section]);
      const newlyOverridden = channel !== null && !settings.overrides[section];
      if (newlyOverridden || !deepEqual(next, settings.settings[section])) patch[section] = next;
    }
    if (Object.keys(patch).length === 0) {
      setMessage({ ok: true, text: t(m.common.saved) });
      return;
    }
    try {
      const saved = await callOperation(api, searchSettingsUpdate, {
        ...(channel === null ? {} : { channel }),
        ...(settings.version > 0 ? { expected_version: settings.version } : {}),
        ...patch,
      });
      await queryClient.invalidateQueries({
        queryKey: [searchSettingsGet.name],
        refetchType: 'none',
      });
      queryClient.setQueryData(searchSettingsQuery(api, channel).queryKey, saved);
      setMessage({
        ok: true,
        text: t(saved.reindex_required ? m.scope.savedReindex : m.common.saved),
      });
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  });

  return (
    <ScopeContext value={scope}>
      <WriteScope writePermission="search_settings:write">
        <FormProvider {...form}>
          <div className="flex min-h-0 flex-1 gap-6 overflow-hidden">
            <div className="min-w-0 flex-1 overflow-y-auto">
              {before}
              <form
                aria-label={t(m.title)}
                className="flex flex-col gap-6 p-6"
                onSubmit={(event) => {
                  void submit(event);
                }}
              >
                {settings.reindex_required ? (
                  <p className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-sm">
                    {t(m.scope.reindexRequired)}
                  </p>
                ) : null}
                {children}
                {message ? (
                  <p
                    role={message.ok ? 'status' : 'alert'}
                    className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
                  >
                    {message.text}
                  </p>
                ) : null}
                {canWrite ? (
                  <div>
                    <Button type="submit" variant="primary" disabled={form.formState.isSubmitting}>
                      {t(form.formState.isSubmitting ? m.common.saving : m.common.save)}
                    </Button>
                  </div>
                ) : null}
              </form>
              {after}
            </div>
            {aside ? (
              <aside className="border-border w-[26rem] shrink-0 overflow-y-auto border-l p-4">
                {aside}
              </aside>
            ) : null}
          </div>
        </FormProvider>
      </WriteScope>
    </ScopeContext>
  );
}

type SettingsSectionProps = {
  section: SearchSettingsSection;
  title: string;
  children: ReactNode;
  /** Only on the environment default (the query log, the engine). */
  defaultOnly?: boolean;
};

/** A section of the form; on a channel it inherits until "Customize for …" is switched on. */
export function SettingsSection({ section, title, children, defaultOnly }: SettingsSectionProps) {
  const t = useT();
  const readOnly = useReadOnly();
  const { channel, channelLabel } = useSettingsScope();
  const { control, setValue } = useFormContext<SettingsValues>();
  const override = useWatch({ control, name: `overrides.${section}` });
  if (defaultOnly && channel !== null) return null;
  const inherits = channel !== null && override !== true;
  return (
    <section aria-label={title} className="border-border flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {channel === null ? null : (
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={override === true}
              disabled={readOnly}
              onCheckedChange={(checked) => {
                setValue(`overrides.${section}`, checked, { shouldDirty: true });
              }}
            />
            {t(m.scope.customize, { channel: channelLabel })}
          </label>
        )}
      </div>
      {inherits ? <p className="text-muted-fg text-xs">{t(m.scope.inherits)}</p> : null}
      <fieldset disabled={inherits} className="flex min-w-0 flex-col gap-3">
        {children}
      </fieldset>
    </section>
  );
}
