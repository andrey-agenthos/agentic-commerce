import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { automationSettingsUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import {
  SettingsField,
  SettingsForm,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from '../../../shared/settings';
import { Input, Select, useToast } from '../../../shared/ui';
import { automationSettingsQuery } from '../api/queries';
import { messagingMessages } from '../lib/messages';

const m = messagingMessages.topics.center;

type Values = {
  mode: 'hosted' | 'headless';
  headless_url: string;
  show_global_unsubscribe: boolean;
  one_click_unsubscribe_scope: 'topic' | 'all_marketing';
};

type Props = { client: ApiClientOptions; environmentId: string; writable: boolean };

/** Preference center mode and one-click unsubscribe scope (F19 §5.1 `automation_settings`). */
export function PreferencesTab({ client, environmentId, writable }: Props) {
  const t = useT();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(automationSettingsQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const center = settings.preference_center;
  const { control, handleSubmit, reset, formState } = useForm<Values>({
    defaultValues: {
      mode: center.mode,
      headless_url: center.headless_url ?? '',
      show_global_unsubscribe: center.show_global_unsubscribe,
      one_click_unsubscribe_scope: settings.one_click_unsubscribe_scope,
    },
  });
  const mode = useWatch({ control, name: 'mode' });
  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation({ ...client, environmentId }, automationSettingsUpdate, {
        preference_center: {
          ...center,
          mode: values.mode,
          headless_url: values.headless_url.trim() === '' ? null : values.headless_url.trim(),
          show_global_unsubscribe: values.show_global_unsubscribe,
        },
        one_click_unsubscribe_scope: values.one_click_unsubscribe_scope,
      });
      reset(values);
      show({ message: t(m.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(messagingMessages.failed));
    }
  });

  return (
    <SettingsForm
      dirty={formState.isDirty}
      saving={formState.isSubmitting}
      writable={writable}
      error={problem}
      errorCount={Object.keys(formState.errors).length}
      onSubmit={() => void submit()}
      onDiscard={() => {
        reset();
        setProblem(null);
      }}
    >
      <SettingsSection title={t(m.title)} description={t(m.help)}>
        <SettingsRow>
          <Controller
            control={control}
            name="mode"
            render={({ field }) => (
              <SettingsField id="center-mode" label={t(m.mode)}>
                {(props) => (
                  <Select
                    {...props}
                    value={field.value}
                    disabled={!writable}
                    onValueChange={field.onChange}
                    options={[
                      { value: 'hosted', label: t(m.hosted) },
                      { value: 'headless', label: t(m.headless) },
                    ]}
                  />
                )}
              </SettingsField>
            )}
          />
          {mode === 'headless' ? (
            <Controller
              control={control}
              name="headless_url"
              rules={{ validate: (value) => URL.canParse(value.trim()) }}
              render={({ field, fieldState }) => (
                <SettingsField
                  id="center-url"
                  label={t(m.headlessUrl)}
                  help={t(m.headlessHint)}
                  error={fieldState.invalid ? t(m.urlInvalid) : undefined}
                >
                  {(props) => (
                    <Input {...props} type="url" maxLength={2048} disabled={!writable} {...field} />
                  )}
                </SettingsField>
              )}
            />
          ) : null}
        </SettingsRow>
        <SettingsRow>
          <Controller
            control={control}
            name="show_global_unsubscribe"
            render={({ field }) => (
              <SettingsSwitch
                id="center-global"
                label={t(m.globalUnsubscribe)}
                checked={field.value}
                disabled={!writable}
                onCheckedChange={field.onChange}
              />
            )}
          />
        </SettingsRow>
        <SettingsRow>
          <Controller
            control={control}
            name="one_click_unsubscribe_scope"
            render={({ field }) => (
              <SettingsField id="center-scope" label={t(m.oneClick)}>
                {(props) => (
                  <Select
                    {...props}
                    value={field.value}
                    disabled={!writable}
                    onValueChange={field.onChange}
                    options={[
                      { value: 'topic', label: t(m.oneClickTopic) },
                      { value: 'all_marketing', label: t(m.oneClickAll) },
                    ]}
                  />
                )}
              </SettingsField>
            )}
          />
        </SettingsRow>
      </SettingsSection>
    </SettingsForm>
  );
}
