import { useSuspenseQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { PageHeader, StatusBadge, type StatusTone } from '../../../shared/ui';
import { translationCoverageQuery } from '../api/queries';
import { translationMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const toneOf = (percent: number): StatusTone => {
  if (percent >= 95) return 'ok';
  if (percent >= 50) return 'warn';
  return 'bad';
};

/** F05 §12.12 Translations overview: entity types by languages, each cell a coverage percentage. */
export function TranslationsOverviewPage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(translationCoverageQuery(api, environmentId));

  const locales = [...new Set(data.items.map((item) => item.locale))];
  const types = [...new Set(data.items.map((item) => item.entity_type))];
  const cell = (type: string, locale: string) =>
    data.items.find((item) => item.entity_type === type && item.locale === locale);

  return (
    <>
      <PageHeader title={t(m.title)} />
      <div className="p-6">
        {locales.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.noLanguages)}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th scope="col">{t(m.overview.entityType)}</th>
                {locales.map((locale) => (
                  <th key={locale} scope="col" className="num">
                    {locale}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {types.map((type) => (
                <tr key={type} className="border-border border-t">
                  <th scope="row" className="py-2 text-left font-medium">
                    {m.entityTypes[type] ? t(m.entityTypes[type]) : type}
                  </th>
                  {locales.map((locale) => {
                    const item = cell(type, locale);
                    if (!item) return <td key={locale} />;
                    return (
                      <td key={locale} className="py-2">
                        <Link
                          to="/$orgSlug/$storeSlug/$envSlug/translations/$entityType"
                          params={{ ...params, entityType: type }}
                          search={{ locale }}
                          className="flex flex-wrap items-center gap-1"
                        >
                          <StatusBadge tone={toneOf(item.percent)}>
                            {t(m.overview.percent, { percent: item.percent })}
                          </StatusBadge>
                          {item.outdated_fields > 0 ? (
                            <StatusBadge tone="warn">
                              {t(m.overview.outdated, { count: item.outdated_fields })}
                            </StatusBadge>
                          ) : null}
                          {item.draft_fields > 0 ? (
                            <StatusBadge tone="info">
                              {t(m.overview.draft, { count: item.draft_fields })}
                            </StatusBadge>
                          ) : null}
                        </Link>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
