import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { automationSettingsUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { TimeSelect } from '../../../shared/inputs';
import {
  SettingsField,
  SettingsForm,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from '../../../shared/settings';
import { useToast } from '../../../shared/ui';
import { automationSettingsQuery } from '../api/queries';
import { messagingMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = messagingMessages.limits;

type Values = { enabled: boolean; start: string; end: string };

type Props = { client: ApiClientOptions; environmentId: string; writable: boolean };

/** F19.35: the hours in which marketing emails wait. */
export function QuietHoursTab({ client, environmentId, writable }: Props) {
  const t = useT();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(automationSettingsQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const email = settings.quiet_hours.email;
  const { control, handleSubmit, reset, formState } = useForm<Values>({
    defaultValues: {
      enabled: email?.enabled ?? false,
      start: email?.start ?? '21:00',
      end: email?.end ?? '08:00',
    },
  });
  const enabled = useWatch({ control, name: 'enabled' });
  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation({ ...client, environmentId }, automationSettingsUpdate, {
        quiet_hours: { ...settings.quiet_hours, email: { ...email, ...values } },
      });
      reset(values);
      show({ message: t(m.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemOf(error) ?? t(messagingMessages.failed));
    }
  });

  return (
    <SettingsForm
      dirty={formState.isDirty}
      saving={formState.isSubmitting}
      writable={writable}
      error={problem}
      onSubmit={() => void submit()}
      onDiscard={() => {
        reset();
        setProblem(null);
      }}
    >
      <SettingsSection title={t(m.quietTitle)} description={t(m.quietHint)}>
        <SettingsRow>
          <Controller
            control={control}
            name="enabled"
            render={({ field }) => (
              <SettingsSwitch
                id="quiet-on"
                label={t(m.quietOn)}
                checked={field.value}
                disabled={!writable}
                onCheckedChange={field.onChange}
              />
            )}
          />
        </SettingsRow>
        {enabled ? (
          <SettingsRow columns={2}>
            {(['start', 'end'] as const).map((name) => (
              <Controller
                key={name}
                control={control}
                name={name}
                render={({ field }) => (
                  <SettingsField id={`quiet-${name}`} label={t(name === 'start' ? m.from : m.to)}>
                    {(props) => (
                      <TimeSelect
                        {...props}
                        value={field.value}
                        disabled={!writable}
                        onValueChange={field.onChange}
                      />
                    )}
                  </SettingsField>
                )}
              />
            ))}
          </SettingsRow>
        ) : null}
      </SettingsSection>
    </SettingsForm>
  );
}
