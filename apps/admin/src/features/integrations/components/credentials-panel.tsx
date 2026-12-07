import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  integrationConnectionSetCredentials,
  type IntegrationConnection,
  type IntegrationDefinition,
  type IntegrationTestResult,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { CONNECTION_GET_KEY, CONNECTION_LIST_KEY } from '../api/queries';
import { applyApiErrors } from '../lib/api-errors';
import {
  EMPTY_CERTIFICATE,
  certificatePayload,
  type ConnectionFormValues,
} from '../lib/form-values';
import { integrationsMessages as m } from '../lib/messages';
import { initialValues, schemaFields, toPayload, validateFields } from '../lib/schema-fields';
import { CertificateFields } from './certificate-fields';
import { HintList } from './connect-wizard';
import { SchemaFields } from './schema-fields';

type Props = {
  connection: IntegrationConnection;
  definition: IntegrationDefinition;
  client: ApiClientOptions;
  canManage: boolean;
};

/** F24 §12.4 tab 3: the hints of the stored credentials and the form that replaces them. */
export function CredentialsPanel({ connection, definition, client, canManage }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const fields = schemaFields(definition.credentials_schema, 'credentials');
  const hasCredentials =
    definition.auth_type === 'api_key' ||
    definition.auth_type === 'basic' ||
    definition.auth_type === 'certificate';
  const form = useForm<ConnectionFormValues>({
    defaultValues: {
      name: connection.name,
      mode: connection.mode,
      fields: initialValues(fields),
      certificate: EMPTY_CERTIFICATE,
    },
  });
  const [result, setResult] = useState<IntegrationTestResult | null>(null);
  const [replaced, setReplaced] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = form.handleSubmit(async (values) => {
    setProblem(null);
    setReplaced(false);
    setResult(null);
    form.clearErrors();
    const problems = validateFields(fields, values.fields, { partial: true });
    for (const item of problems) {
      const label = fields.find((field) => field.name === item.name)?.label ?? item.name;
      form.setError(`fields.${item.name}`, {
        message: t(m.form.invalidNumber, { field: label }),
      });
    }
    if (problems.length > 0) return;
    const credentials = toPayload(fields, values.fields);
    const certificate = certificatePayload(values.certificate);
    try {
      const { test_result: tested } = await callOperation(
        client,
        integrationConnectionSetCredentials,
        {
          id: connection.id,
          expected_version: connection.version,
          ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
          ...(certificate ? { certificate } : {}),
        },
      );
      setResult(tested);
      setReplaced(true);
      form.reset({ ...values, fields: initialValues(fields), certificate: EMPTY_CERTIFICATE });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CONNECTION_GET_KEY }),
        queryClient.invalidateQueries({ queryKey: CONNECTION_LIST_KEY }),
      ]);
    } catch (error) {
      const rest = applyApiErrors(error, form, 'credentials', new Set(fields.map((f) => f.name)));
      setProblem(rest === '' ? t(m.failed) : rest);
    }
  });

  const certificate = connection.credentials_hint['certificate'];
  return (
    <div className="flex max-w-xl flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">{t(m.detail.credentials)}</h2>
        {Object.keys(connection.credentials_hint).length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.detail.hintsEmpty)}</p>
        ) : (
          <HintList hints={connection.credentials_hint} />
        )}
        {certificate !== null && typeof certificate === 'object' ? (
          <ul className="text-sm">
            {Object.entries(certificate as Record<string, unknown>)
              .filter(([, value]) => typeof value === 'string')
              .map(([key, value]) => (
                <li key={key} className="num">
                  {t(m.wizard.hint, { field: key, hint: String(value) })}
                </li>
              ))}
          </ul>
        ) : null}
        {connection.credentials_updated_at ? (
          <p className="text-muted-fg text-xs">
            {t(m.detail.credentialsUpdated, {
              time: format.dateTime(connection.credentials_updated_at),
            })}
          </p>
        ) : null}
      </section>
      {!hasCredentials ? null : canManage ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <h2 className="text-sm font-semibold">{t(m.actions.replaceCredentials)}</h2>
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          {result && !result.ok ? (
            <p role="alert" className="text-bad-fg text-sm">
              {result.error?.message ?? t(m.testResult.failed)}
            </p>
          ) : null}
          {replaced && (result === null || result.ok) ? (
            <p role="status" className="text-ok-fg text-sm">
              {t(m.detail.replaced)}
            </p>
          ) : null}
          <SchemaFields
            fields={fields}
            form={form}
            idPrefix="credential"
            hints={connection.credentials_hint}
          />
          {definition.auth_type === 'certificate' ? (
            <CertificateFields form={form} idPrefix="credential" />
          ) : null}
          <div>
            <Button type="submit" variant="primary" disabled={form.formState.isSubmitting}>
              {t(m.actions.replaceCredentials)}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-muted-fg text-sm">{t(m.detail.credentialsReadOnly)}</p>
      )}
    </div>
  );
}
