import type { ApiClientOptions } from '@commerce/api-client';
import { COMPLEMENTS_TARGET, SMALL_STORE_ORDERS } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ErrorPanel } from '../../../shared/ui';
import { healthQuery } from '../api/overview-queries';
import { overviewMessages } from '../lib/overview-messages';

const m = overviewMessages.health;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** §12.9 health checklist: coverage, products without relations and category opportunities. */
export function MerchandisingHealth({
  client,
  environmentId,
  canWrite,
}: {
  client: ApiClientOptions;
  environmentId: string;
  canWrite: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const params = storeRoute.useParams();
  const health = useQuery(healthQuery(client, environmentId));
  if (health.isError) {
    return (
      <ErrorPanel
        error={health.error}
        onRetry={() => {
          void health.refetch();
        }}
      />
    );
  }
  const data = health.data;
  if (data === undefined) return null;
  return (
    <>
      <section className="flex flex-col gap-2" aria-label={t(m.title)}>
        <h2 className="text-sm font-semibold">{t(m.title)}</h2>
        <p className="text-sm">
          {data.products === 0
            ? t(m.none)
            : t(m.covered, {
                share: format.percent(data.with_complements / data.products),
                target: COMPLEMENTS_TARGET,
                count: format.number(data.with_complements),
                total: format.number(data.products),
              })}
        </p>
        {data.orders !== null && data.orders < SMALL_STORE_ORDERS ? (
          <p className="text-muted-fg text-sm">
            {t(m.smallStore, {
              count: format.number(data.orders),
              needed: format.number(SMALL_STORE_ORDERS),
            })}
          </p>
        ) : null}
      </section>

      {data.products === 0 ? null : (
        <section className="flex flex-col gap-2" aria-label={t(m.unrelated)}>
          <h2 className="text-sm font-semibold">{t(m.unrelated)}</h2>
          <p className="text-muted-fg text-sm">
            {t(m.unrelatedHint, { count: data.without_relations })}
          </p>
          <ul className="flex flex-col">
            {data.unrelated.map(({ product, units_30d }) => (
              <li
                key={product.id}
                className="border-border flex flex-wrap items-center gap-3 border-t py-1.5 text-sm"
              >
                <span>{product.name}</span>
                <span className="text-muted-fg ml-auto text-xs">
                  {t(m.sold, { count: units_30d })}
                </span>
                {canWrite ? (
                  <Button size="sm" asChild>
                    <Link
                      to="/$orgSlug/$storeSlug/$envSlug/merchandising/relations"
                      params={params}
                      search={{ product: product.id }}
                      aria-label={t(m.addFor, { name: product.name })}
                    >
                      {t(m.add)}
                    </Link>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2" aria-label={t(m.opportunities)}>
        <h2 className="text-sm font-semibold">{t(m.opportunities)}</h2>
        {data.opportunities.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.opportunitiesEmpty)}</p>
        ) : (
          <ul className="flex flex-col">
            {data.opportunities.map((row) => {
              const names = { source: row.source_category.name, target: row.target_category.name };
              return (
                <li
                  key={`${row.source_category.id}|${row.target_category.id}`}
                  className="border-border flex flex-wrap items-center gap-3 border-t py-1.5 text-sm"
                >
                  <span className="min-w-0 flex-1">
                    {t(m.opportunity, {
                      ...names,
                      lift: format.number(Math.round(Number(row.lift) * 10) / 10),
                      orders: row.orders,
                      covered: format.number(row.covered),
                      products: format.number(row.products),
                    })}
                  </span>
                  {canWrite ? (
                    <Button size="sm" asChild>
                      <Link
                        to="/$orgSlug/$storeSlug/$envSlug/merchandising/rules/new"
                        params={params}
                        search={{
                          template: 'category_map',
                          source_category: row.source_category.id,
                          target_category: row.target_category.id,
                        }}
                        aria-label={t(m.createRuleFor, names)}
                      >
                        {t(m.createRule)}
                      </Link>
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
