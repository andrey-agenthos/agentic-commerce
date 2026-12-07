import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import { Sheet, StatusBadge } from '../../../shared/ui';
import { integrationDefinitionQuery } from '../api/queries';
import { integrationCategoryMessages, integrationsMessages as m } from '../lib/messages';
import { ConnectButton, type ConnectTarget } from './catalog-view';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  definitionKey: string | undefined;
  onClose: () => void;
  canWrite: boolean;
  target: ConnectTarget;
};

/** The detail of one catalog entry, from `integration_definition.get` (F24 §12.1 listing page). */
export function DefinitionSheet({
  client,
  environmentId,
  definitionKey,
  onClose,
  canWrite,
  target,
}: Props) {
  const t = useT();
  const format = useFormat();
  const { data: definition } = useQuery({
    ...integrationDefinitionQuery(client, environmentId, definitionKey ?? ''),
    enabled: definitionKey !== undefined,
  });
  const row = (label: string, value: string) => (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-fg text-xs">{label}</dt>
      <dd className="text-sm">{value}</dd>
    </div>
  );
  return (
    <Sheet
      open={definitionKey !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={definition?.name ?? ''}
      {...(definition ? { description: definition.short_description } : {})}
      size="md"
      footer={
        definition ? (
          <ConnectButton definition={definition} canWrite={canWrite} target={target} />
        ) : undefined
      }
    >
      {definition ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-1">
            <StatusBadge tone={definition.provider_type === 'builtin' ? 'neutral' : 'info'}>
              {t(definition.provider_type === 'builtin' ? m.catalog.builtIn : m.catalog.app)}
            </StatusBadge>
            {definition.installed_count > 0 ? (
              <StatusBadge tone="ok">
                {t(m.catalog.installed, { count: definition.installed_count })}
              </StatusBadge>
            ) : null}
          </div>
          <p className="text-sm whitespace-pre-line">{definition.description}</p>
          <dl className="grid grid-cols-2 gap-3">
            {row(t(m.definition.vendor), definition.vendor)}
            {row(t(m.definition.category), t(integrationCategoryMessages[definition.category]))}
            {row(t(m.definition.regions), format.list(definition.regions))}
            {row(t(m.definition.auth), t(m.definition.auths[definition.auth_type]))}
            {row(
              t(m.definition.testMode),
              t(definition.supports_test_mode ? m.definition.testModeYes : m.definition.testModeNo),
            )}
            {row(
              t(m.definition.countries),
              definition.supported_countries
                ? format.list(definition.supported_countries)
                : t(m.definition.none),
            )}
            {row(
              t(m.definition.currencies),
              definition.supported_currencies
                ? format.list(definition.supported_currencies)
                : t(m.definition.none),
            )}
          </dl>
          <section className="flex flex-col gap-1.5">
            <h3 className="text-sm font-semibold">{t(m.definition.capabilities)}</h3>
            <ul className="flex flex-wrap gap-1.5">
              {definition.capabilities.map((capability) => (
                <li
                  key={capability}
                  className="bg-subtle text-muted-fg num rounded px-1.5 py-0.5 text-xs"
                >
                  {capability}
                </li>
              ))}
            </ul>
          </section>
          <div className="flex gap-4 text-sm">
            {definition.docs_url ? (
              <a
                href={definition.docs_url}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {t(m.definition.docs)}
              </a>
            ) : null}
            {definition.website_url ? (
              <a
                href={definition.website_url}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {t(m.definition.website)}
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
