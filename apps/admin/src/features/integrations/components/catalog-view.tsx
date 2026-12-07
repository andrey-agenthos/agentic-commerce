import type { IntegrationDefinitionSummary } from '@commerce/contracts';
import { INTEGRATION_CATEGORIES } from '@commerce/contracts';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { Button, EmptyPanel, Input, Select, StatusBadge, Tooltip } from '../../../shared/ui';
import { integrationDefinitionsQuery, type CatalogFilters } from '../api/queries';
import { REGIONS, integrationCategoryMessages, integrationsMessages as m } from '../lib/messages';
import type { ApiClientOptions } from '@commerce/api-client';

export type ConnectTarget = { orgSlug: string; storeSlug: string; envSlug: string };

/** Why Connect is off for a definition, or null when it can be used. */
export function connectBlock(
  definition: IntegrationDefinitionSummary,
  canWrite: boolean,
): typeof m.catalog.notEntitled | null {
  if (!canWrite) return m.catalog.readOnly;
  if (!definition.entitled) return m.catalog.notEntitled;
  if (!definition.allow_multiple_connections && definition.installed_count > 0) {
    return m.catalog.alreadyConnected;
  }
  if (definition.auth_type === 'oauth2') return m.catalog.oauthSoon;
  return null;
}

export function ConnectButton({
  definition,
  canWrite,
  target,
}: {
  definition: IntegrationDefinitionSummary;
  canWrite: boolean;
  target: ConnectTarget;
}) {
  const t = useT();
  const block = connectBlock(definition, canWrite);
  if (block) {
    return (
      <Tooltip content={t(block)}>
        <span>
          <Button
            variant="primary"
            size="sm"
            disabled
            aria-label={`${t(m.catalog.connect)} ${definition.name}`}
          >
            {t(m.catalog.connect)}
          </Button>
        </span>
      </Tooltip>
    );
  }
  return (
    <Button asChild variant="primary" size="sm">
      <Link
        to="/$orgSlug/$storeSlug/$envSlug/extensions/integrations/connect/$definitionKey"
        params={{ ...target, definitionKey: definition.key }}
        aria-label={`${t(m.catalog.connect)} ${definition.name}`}
      >
        {t(m.catalog.connect)}
      </Link>
    </Button>
  );
}

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  filters: CatalogFilters;
  onFiltersChange: (patch: Partial<CatalogFilters>) => void;
  onOpen: (key: string) => void;
  canWrite: boolean;
  target: ConnectTarget;
};

/** F24 §12.1: search, category and region filters over a grid of catalog cards. */
export function CatalogView({
  client,
  environmentId,
  filters,
  onFiltersChange,
  onOpen,
  canWrite,
  target,
}: Props) {
  const t = useT();
  const { data } = useQuery({
    ...integrationDefinitionsQuery(client, environmentId, filters),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="flex flex-col">
      <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <Input
          type="search"
          className="w-64"
          aria-label={t(m.catalog.search)}
          placeholder={t(m.catalog.search)}
          value={filters.search ?? ''}
          onChange={(event) => {
            onFiltersChange({ search: event.target.value });
          }}
        />
        <div className="w-48">
          <Select
            aria-label={t(m.catalog.category)}
            value={filters.category ?? ''}
            onValueChange={(value) => {
              const category = INTEGRATION_CATEGORIES.find((item) => item === value);
              onFiltersChange({ category });
            }}
            options={[
              { value: '', label: t(m.catalog.allCategories) },
              ...INTEGRATION_CATEGORIES.map((category) => ({
                value: category,
                label: t(integrationCategoryMessages[category]),
              })),
            ]}
          />
        </div>
        <div className="w-40">
          <Select
            aria-label={t(m.catalog.region)}
            value={filters.region ?? ''}
            onValueChange={(value) => {
              onFiltersChange({ region: value === '' ? undefined : value });
            }}
            options={[
              { value: '', label: t(m.catalog.allRegions) },
              ...REGIONS.map((region) => ({ value: region, label: region })),
            ]}
          />
        </div>
      </div>
      {data === undefined ? (
        <p className="text-muted-fg p-6 text-sm">{t(m.catalog.loading)}</p>
      ) : data.items.length === 0 ? (
        <EmptyPanel title={t(m.catalog.empty)} body={t(m.catalog.emptyBody)} />
      ) : (
        <ul className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
          {data.items.map((definition) => (
            <li
              key={definition.key}
              className="border-border bg-panel flex flex-col gap-2 rounded-lg border p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold">{definition.name}</h3>
                  <p className="text-muted-fg text-xs">{definition.vendor}</p>
                </div>
                <div className="flex flex-wrap justify-end gap-1">
                  {definition.provider_type === 'builtin' ? (
                    <StatusBadge tone="neutral">{t(m.catalog.builtIn)}</StatusBadge>
                  ) : (
                    <StatusBadge tone="info">{t(m.catalog.app)}</StatusBadge>
                  )}
                  {definition.release_stage === 'beta' ? (
                    <StatusBadge tone="warn">{t(m.catalog.beta)}</StatusBadge>
                  ) : null}
                  {definition.release_stage === 'alpha' ? (
                    <StatusBadge tone="warn">{t(m.catalog.alpha)}</StatusBadge>
                  ) : null}
                  {definition.release_stage === 'deprecated' ? (
                    <StatusBadge tone="bad">{t(m.catalog.deprecated)}</StatusBadge>
                  ) : null}
                </div>
              </div>
              <p className="text-muted-fg line-clamp-2 text-sm">{definition.short_description}</p>
              <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                {definition.installed_count > 0 ? (
                  <StatusBadge tone="ok">
                    {t(m.catalog.installed, { count: definition.installed_count })}
                  </StatusBadge>
                ) : (
                  <span className="text-muted-fg num text-xs">
                    {definition.regions.join(' · ')}
                  </span>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    aria-label={`${t(m.catalog.details)} ${definition.name}`}
                    onClick={() => {
                      onOpen(definition.key);
                    }}
                  >
                    {t(m.catalog.details)}
                  </Button>
                  <ConnectButton definition={definition} canWrite={canWrite} target={target} />
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
