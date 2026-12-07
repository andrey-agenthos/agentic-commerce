import { ApiRequestError } from '@commerce/api-client';
import type { ImpactReport } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import { attributesMessages as m } from '../lib/messages';

/** The first API error as text (its message), or the fallback. */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof ApiRequestError) {
    const first = error.body?.errors[0];
    if (first) return first.field ? `${first.field}: ${first.message}` : first.message;
  }
  return fallback;
}

/**
 * Runs a `dry_run` call while a dialog is open (F06 §12.8): a query, so there is no effect, and it
 * is never cached (`gcTime: 0`), because an impact is only true now.
 */
export function useImpact<T>(open: boolean, key: readonly unknown[], dryRun: () => Promise<T>) {
  return useQuery({
    queryKey: ['attribute-impact', ...key],
    queryFn: dryRun,
    enabled: open,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
}

/** Counts, references, blocking reasons and warnings of an ImpactReport. */
export function ImpactSummary({ report }: { report: ImpactReport | undefined }) {
  const t = useT();
  if (!report) return null;
  const { affected, references } = report;
  const referenced = Object.values(references).reduce<number>(
    (sum, entry) => sum + (Array.isArray(entry) ? entry.length : entry === true ? 1 : 0),
    0,
  );
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="impact-summary">
      {affected.product_types > 0 ? (
        <p>{t(m.impact.productTypes, { count: affected.product_types })}</p>
      ) : null}
      <p className="num">
        {t(m.impact.willLose, {
          products: affected.products,
          variants: affected.variants,
          pages: affected.pages,
        })}
      </p>
      {referenced > 0 ? <p>{t(m.impact.referencedBy, { count: referenced })}</p> : null}
      {report.blocked ? (
        <div role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2">
          <p>{t(m.impact.blocked)}</p>
          <ul>
            {report.blocking_reasons.map((reason) => (
              <li key={reason.code}>{t(m.impact.reason, { code: reason.code })}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {report.warnings.map((warning) => (
        <p key={warning.code} className="text-warn-fg">
          {t(m.impact.warning, { code: warning.code })}
        </p>
      ))}
    </div>
  );
}

/** The loading line and the error of a dry run, then the children once the report is in. */
export function ImpactBody({
  loading,
  error,
  children,
}: {
  loading: boolean;
  error: unknown;
  children: React.ReactNode;
}) {
  const t = useT();
  if (loading) {
    return (
      <p role="status" className="text-muted-fg text-sm">
        {t(m.impact.calculating)}
      </p>
    );
  }
  if (error) {
    return (
      <p role="alert" className="text-bad-fg text-sm">
        {errorText(error, t(m.impact.failed))}
      </p>
    );
  }
  return children;
}
