import { callOperation } from '@commerce/api-client';
import {
  integrationConnectionCreate,
  integrationConnectionSetCredentials,
  integrationConnectionUpdate,
  type IntegrationConnection,
  type IntegrationDefinition,
  type IntegrationTestResult,
} from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, EmptyPanel, Input, RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { CONNECTION_LIST_KEY } from '../api/queries';
import { applyApiErrors } from '../lib/api-errors';
import {
  EMPTY_CERTIFICATE,
  certificatePayload,
  type ConnectionFormValues,
} from '../lib/form-values';
import { integrationsMessages as m } from '../lib/messages';
import { initialValues, schemaFields, toPayload, validateFields } from '../lib/schema-fields';
import { CertificateFields } from './certificate-fields';
import { SchemaFields } from './schema-fields';
import { SettingsForm } from './settings-form';
import { ConnectionStatusBadge } from './status-badges';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Step = 'credentials' | 'test' | 'settings' | 'done';
type Draft = IntegrationConnection;

/** What a connection shows of its credentials: `…last4` for secrets, the value for the rest. */
export function HintList({ hints }: { hints: Record<string, unknown> }) {
  const t = useT();
  const entries = Object.entries(hints).filter(([, value]) => typeof value === 'string');
  if (entries.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {entries.map(([field, value]) => (
        <li key={field} className="num">
          {t(m.wizard.hint, { field, hint: String(value) })}
        </li>
      ))}
    </ul>
  );
}

/**
 * The connect wizard (F24 §12.2): credentials, test result, settings, done. The first submit
 * creates the connection with its credentials; when the provider test fails the draft stays,
 * every entry stays in the form and the adapter message is shown; the next submit replaces the
 * credentials of that draft instead of creating a second connection.
 */
export function ConnectWizard({ definition }: { definition: IntegrationDefinition }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };

  const credentialFields = schemaFields(definition.credentials_schema, 'credentials');
  const settingFields = schemaFields(definition.settings_schema, 'settings');
  const needsCredentials = definition.auth_type !== 'none';
  const needsCertificate = definition.auth_type === 'certificate';

  const [step, setStep] = useState<Step>('credentials');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [result, setResult] = useState<IntegrationTestResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const form = useForm<ConnectionFormValues>({
    defaultValues: {
      name: definition.name,
      mode: definition.supports_test_mode ? 'test' : 'live',
      fields: initialValues(credentialFields),
      certificate: EMPTY_CERTIFICATE,
    },
  });

  const connect = useMutation({
    mutationFn: async (values: ConnectionFormValues) => {
      const credentials = toPayload(credentialFields, values.fields);
      const certificate = certificatePayload(values.certificate);
      return draft
        ? callOperation(client, integrationConnectionSetCredentials, {
            id: draft.id,
            expected_version: draft.version,
            ...(needsCredentials && credentialFields.length > 0 ? { credentials } : {}),
            ...(certificate ? { certificate } : {}),
          })
        : callOperation(client, integrationConnectionCreate, {
            definition_key: definition.key,
            name: values.name.trim(),
            mode: values.mode,
            ...(needsCredentials && credentialFields.length > 0 ? { credentials } : {}),
            ...(certificate ? { certificate } : {}),
          });
    },
    onSuccess: async ({ test_result: tested, ...connection }) => {
      setDraft(connection);
      setResult(tested);
      await queryClient.invalidateQueries({
        queryKey: CONNECTION_LIST_KEY,
      });
      // A failed test keeps the draft and this step; the next submit retries on the same draft.
      if (tested === null || tested.ok) setStep('test');
    },
    onError: (error) => {
      const rest = applyApiErrors(
        error,
        form,
        'credentials',
        new Set(credentialFields.map((f) => f.name)),
      );
      setProblem(rest === '' ? t(m.failed) : rest);
    },
  });

  const submit = form.handleSubmit((values) => {
    setProblem(null);
    form.clearErrors();
    const problems = needsCredentials ? validateFields(credentialFields, values.fields) : [];
    for (const item of problems) {
      const label = credentialFields.find((field) => field.name === item.name)?.label ?? item.name;
      form.setError(`fields.${item.name}`, {
        message: t(item.problem === 'required' ? m.form.required : m.form.invalidNumber, {
          field: label,
        }),
      });
    }
    if (needsCertificate && values.certificate.data_base64 === '' && draft === null) {
      setProblem(t(m.wizard.certificateRequired));
      return;
    }
    if (problems.length > 0) return;
    connect.mutate(values);
  });

  const saveSettings = useMutation({
    mutationFn: ({ settings }: { settings: Record<string, unknown> }) => {
      if (!draft) throw new Error('no draft');
      return callOperation(client, integrationConnectionUpdate, {
        id: draft.id,
        expected_version: draft.version,
        settings,
      });
    },
    onSuccess: async (updated) => {
      setDraft(updated);
      await queryClient.invalidateQueries({
        queryKey: CONNECTION_LIST_KEY,
      });
      setStep('done');
    },
  });

  const steps: { key: Step; label: typeof m.wizard.steps.credentials }[] = [
    { key: 'credentials', label: m.wizard.steps.credentials },
    { key: 'test', label: m.wizard.steps.test },
    ...(settingFields.length > 0
      ? [{ key: 'settings' as const, label: m.wizard.steps.settings }]
      : []),
    { key: 'done', label: m.wizard.steps.done },
  ];

  if (definition.auth_type === 'oauth2') {
    return (
      <EmptyPanel
        title={t(m.wizard.oauthTitle)}
        body={t(m.wizard.oauthBody, { name: definition.name })}
        actions={
          <Button variant="primary" disabled>
            {t(m.catalog.connect)}
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex max-w-xl flex-col gap-5 p-6">
      <ol className="text-muted-fg flex items-center gap-4 text-xs">
        {steps.map((item) => (
          <li
            key={item.key}
            {...(item.key === step ? { 'aria-current': 'step' as const } : {})}
            className={item.key === step ? 'text-fg font-semibold' : undefined}
          >
            {t(item.label)}
          </li>
        ))}
      </ol>

      {step === 'credentials' ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          {result && !result.ok ? (
            <div
              role="alert"
              className="border-bad-dot bg-bad-bg flex flex-col gap-1 rounded-md border p-3"
            >
              <p className="text-bad-fg text-sm font-medium">{t(m.testResult.failed)}</p>
              <p className="text-sm">{result.error?.message}</p>
              {result.error ? (
                <p className="text-muted-fg num text-xs">
                  {t(m.testResult.errorCode, { code: result.error.code })}
                </p>
              ) : null}
              <p className="text-muted-fg text-xs">{t(m.wizard.draftKept)}</p>
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <label htmlFor="connect-name" className="text-sm font-medium">
              {t(m.wizard.name)}
            </label>
            <Input
              id="connect-name"
              disabled={draft !== null}
              aria-invalid={form.formState.errors.name ? true : undefined}
              {...form.register('name', { required: true })}
            />
            {form.formState.errors.name?.message ? (
              <p role="alert" className="text-bad-fg text-xs">
                {form.formState.errors.name.message}
              </p>
            ) : null}
          </div>
          {definition.supports_test_mode ? (
            <fieldset className="flex flex-col gap-1">
              <legend className="text-sm font-medium">{t(m.wizard.mode)}</legend>
              <Controller
                control={form.control}
                name="mode"
                render={({ field }) => (
                  <RadioGroup
                    value={field.value}
                    disabled={draft !== null}
                    onValueChange={(value) => {
                      field.onChange(value === 'live' ? 'live' : 'test');
                    }}
                    className="flex-row gap-4"
                  >
                    {(['test', 'live'] as const).map((mode) => (
                      <label key={mode} className="flex items-center gap-1.5 text-sm">
                        <RadioGroupItem value={mode} />
                        {t(m.modes[mode])}
                      </label>
                    ))}
                  </RadioGroup>
                )}
              />
            </fieldset>
          ) : null}
          {needsCredentials ? (
            <>
              <SchemaFields fields={credentialFields} form={form} idPrefix="connect" />
              {needsCertificate ? <CertificateFields form={form} idPrefix="connect" /> : null}
            </>
          ) : (
            <p className="text-muted-fg text-sm">{t(m.wizard.noCredentials)}</p>
          )}
          <div>
            <Button type="submit" variant="primary" disabled={connect.isPending}>
              {connect.isPending
                ? t(m.wizard.testing)
                : t(needsCredentials ? m.actions.testAndContinue : m.actions.next)}
            </Button>
          </div>
        </form>
      ) : null}

      {step === 'test' && draft ? (
        <div className="flex flex-col gap-4">
          <div
            role="status"
            className="border-ok-dot bg-ok-bg flex flex-col gap-1 rounded-md border p-3"
          >
            <p className="text-ok-fg text-sm font-medium">
              {result?.account
                ? t(m.testResult.okAccount, { name: result.account.name, id: result.account.id })
                : t(m.testResult.ok)}
            </p>
            {result?.warnings.map((warning) => (
              <p key={warning} className="text-sm">
                {warning}
              </p>
            ))}
          </div>
          <HintList hints={draft.credentials_hint} />
          <div>
            <Button
              variant="primary"
              onClick={() => {
                setStep(settingFields.length > 0 ? 'settings' : 'done');
              }}
            >
              {t(m.actions.next)}
            </Button>
          </div>
        </div>
      ) : null}

      {step === 'settings' && draft ? (
        <div className="flex flex-col gap-3">
          <p className="text-muted-fg text-sm">{t(m.wizard.settingsIntro)}</p>
          <SettingsForm
            fields={settingFields}
            settings={draft.settings}
            idPrefix="wizard-setting"
            submitLabel={m.wizard.saveSettings}
            secondary={
              <Button
                onClick={() => {
                  setStep('done');
                }}
              >
                {t(m.wizard.skip)}
              </Button>
            }
            onSubmit={async ({ settings }) => {
              await saveSettings.mutateAsync({ settings });
            }}
          />
        </div>
      ) : null}

      {step === 'done' && draft ? (
        <div className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">
            {t(draft.status === 'active' ? m.wizard.doneTitle : m.wizard.doneDraft, {
              name: draft.name,
            })}
          </h2>
          <div className="flex items-center gap-2">
            <ConnectionStatusBadge status={draft.status} />
          </div>
          <HintList hints={draft.credentials_hint} />
          <div>
            <Button asChild variant="primary">
              <Link
                to="/$orgSlug/$storeSlug/$envSlug/extensions/integrations/$connectionId"
                params={{ ...params, connectionId: draft.id }}
              >
                {t(m.actions.goToConnection)}
              </Link>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
