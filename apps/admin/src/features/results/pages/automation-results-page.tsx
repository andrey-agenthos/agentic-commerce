import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useT, useNamespaces } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import { buttonVariants, ErrorPanel, PageHeader } from '../../../shared/ui';
import { journeyNameQuery, journeyResultsQuery } from '../api/queries';
import { AttributionRule, ResultsSummary } from '../components/results-summary';
import { resultsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId/results');

/** F19 §12.10 (part 1): what one automation achieved, in total and per step. */
export function AutomationResultsPage() {
  useNamespaces(['campaigns']);
  const t = useT();
  const router = useRouter();
  const { environmentId } = route.useRouteContext();
  const { orgSlug, storeSlug, envSlug, journeyId } = route.useParams();
  const { api } = router.options.context;
  const [technical] = useTechnicalDetails(api, environmentId);
  const results = useQuery(journeyResultsQuery(api, environmentId, journeyId));
  const journey = useQuery(journeyNameQuery(api, environmentId, journeyId));

  return (
    <>
      <PageHeader title={journey.data?.name ?? t(m.title)} />
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 sm:p-6">
        <Link
          to="/$orgSlug/$storeSlug/$envSlug/campaigns"
          params={{ orgSlug, storeSlug, envSlug }}
          search={{ tab: 'automations' }}
          className={buttonVariants({ variant: 'ghost', className: 'self-start' })}
        >
          {t(m.back)}
        </Link>
        {results.isError ? <ErrorPanel error={results.error} /> : null}
        {results.isPending ? (
          <p role="status" className="text-muted-fg text-sm">
            {t(m.loading)}
          </p>
        ) : null}
        {results.data ? (
          <>
            <AttributionRule rule={results.data.attribution} />
            <section className="flex flex-col gap-3">
              <h2 className="text-base font-semibold">{t(m.total)}</h2>
              <ResultsSummary counts={results.data.total} audience="emails" />
            </section>
            <section className="flex flex-col gap-3">
              <h2 className="text-base font-semibold">{t(m.steps)}</h2>
              {results.data.steps.length === 0 ? (
                <p className="text-muted-fg text-sm">{t(m.noSteps)}</p>
              ) : (
                results.data.steps.map((step, index) => (
                  <article
                    key={step.node_id}
                    aria-label={t(m.step, { number: index + 1 })}
                    className="border-border flex flex-col gap-3 rounded-lg border p-3"
                  >
                    <h3 className="text-sm font-semibold">
                      {step.email_name === null
                        ? t(m.step, { number: index + 1 })
                        : t(m.namedStep, { number: index + 1, name: step.email_name })}
                    </h3>
                    {technical ? (
                      <p className="text-muted-fg num text-xs">
                        {t(m.stepId, { id: step.node_id })}
                      </p>
                    ) : null}
                    <ResultsSummary counts={step} audience="emails" />
                  </article>
                ))
              )}
            </section>
          </>
        ) : null}
      </div>
    </>
  );
}
