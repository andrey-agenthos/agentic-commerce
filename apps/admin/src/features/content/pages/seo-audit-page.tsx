import { callOperation, operationQueryOptions } from '@commerce/api-client';
import {
  seoAuditExport,
  seoAuditIssues,
  seoAuditRunOp,
  seoAuditRuns,
  type SeoAuditRun,
  type SeoAuditScope,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { downloadCsv } from '../../../shared/csv';
import { ListPage, encodeFilter, type ExportRequest, type ListSearch } from '../../../shared/list';
import { Button, useToast } from '../../../shared/ui';
import { seoSettingsQuery } from '../api/queries';
import { SeoAuditPartDialog } from '../components/seo-audit-part';
import { SeoAuditSettingsDialog } from '../components/seo-audit-settings';
import { contentMessages } from '../lib/messages';
import { seoAuditList } from '../lib/seo-audit-list';

const m = contentMessages.audit;
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/marketing/seo/audit');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `/marketing/seo/audit`: the latest run's score and counts, Run audit, and the issues (F21.10). */
export function SeoAuditPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const client = { ...api, environmentId };
  const runs = useQuery(operationQueryOptions(client, seoAuditRuns, { first: 30 }));
  const groups = useQuery(operationQueryOptions(client, seoAuditIssues, { group_by: 'code' }));
  const queryClient = useQueryClient();
  const toast = useToast();
  const [running, setRunning] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const settings = useQuery(seoSettingsQuery(api, environmentId));
  const canWrite = can(context.permissions, 'seo:write');
  // The score is that of the whole store.
  const last: SeoAuditRun | undefined = runs.data?.items.find((run) => run.scope === null);

  const runAudit = async (scope?: SeoAuditScope) => {
    setRunning(true);
    try {
      const run = await callOperation(client, seoAuditRunOp, scope === undefined ? {} : { scope });
      const summary = run.summary;
      toast.show({
        message: t(m.ran, {
          count: summary ? summary.error + summary.warning + summary.info : 0,
        }),
      });
      setChoosing(false);
      await queryClient.invalidateQueries();
    } catch {
      toast.show({ message: t(m.runFailed) });
    } finally {
      setRunning(false);
    }
  };

  const exportIssues = async ({ filter, search }: ExportRequest) => {
    try {
      const file = await callOperation(client, seoAuditExport, {
        ...(filter === undefined ? {} : { filter }),
        ...(search === undefined ? {} : { search }),
      });
      downloadCsv(file.filename, file.content);
      toast.show({ message: t(m.exported, { count: file.rows }) });
    } catch {
      toast.show({ message: t(m.exportFailed) });
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-4">
        {last?.summary ? (
          <dl className="flex flex-wrap gap-6 text-sm">
            <Stat label={t(m.score)} value={format.number(last.summary.score)} />
            <Stat label={t(m.errors)} value={format.number(last.summary.error)} />
            <Stat label={t(m.warnings)} value={format.number(last.summary.warning)} />
            <Stat label={t(m.notices)} value={format.number(last.summary.info)} />
            <Stat label={t(m.checked)} value={format.number(last.summary.entities_checked)} />
          </dl>
        ) : (
          <p className="text-muted-foreground text-sm">{t(m.never)}</p>
        )}
        <div className="ml-auto flex items-center gap-3">
          {last ? (
            <span className="text-muted-foreground text-sm">
              {t(m.lastRun, { date: format.dateTime(last.finished_at ?? last.created_at) })}
            </span>
          ) : null}
          {canWrite && settings.data ? (
            <Button
              onClick={() => {
                setConfiguring(true);
              }}
            >
              {t(m.settings.open)}
            </Button>
          ) : null}
          {canWrite ? (
            <Button
              onClick={() => {
                setChoosing(true);
              }}
            >
              {t(m.part.open)}
            </Button>
          ) : null}
          {canWrite ? (
            <Button
              type="button"
              variant="primary"
              disabled={running}
              onClick={() => {
                void runAudit();
              }}
            >
              {t(running ? m.running : m.run)}
            </Button>
          ) : null}
        </div>
      </div>
      {groups.data?.groups && groups.data.groups.length > 0 ? (
        <ul aria-label={t(m.groups)} className="flex flex-wrap gap-2">
          {groups.data.groups.map(({ code, severity, count }) => (
            <li key={`${code}:${severity}`}>
              <Button
                size="sm"
                onClick={() => {
                  void navigate({
                    search: (previous) => ({
                      ...previous,
                      after: undefined,
                      filter: encodeFilter([
                        { field: 'code', op: 'in', value: [code] },
                        { field: 'severity', op: 'in', value: [severity] },
                      ]),
                    }),
                  });
                }}
              >
                {t(m.codes[code])}
                <span className="text-muted-fg tabular-nums">{format.number(count)}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <ListPage
        definition={seoAuditList({
          channels: context.channels,
          language: context.i18n.language,
        })}
        onExport={(request) => void exportIssues(request)}
        search={search}
        onSearchChange={(patch: Partial<ListSearch>) => {
          void navigate({ search: (previous) => ({ ...previous, ...patch }) });
        }}
        environmentId={environmentId}
        environmentType={context.environment.type}
        base={`/${orgSlug}/${storeSlug}/${envSlug}`}
        formatting={{
          locale: context.i18n.formatting_locale,
          timeZone: context.store_settings.timezone,
        }}
        channels={context.channels}
        channelLocked={context.channel_scope.restricted}
        onOpen={(href) => {
          void router.navigate({ href });
        }}
      />
      {choosing ? (
        <SeoAuditPartDialog
          channels={context.channels}
          running={running}
          onRun={(scope) => void runAudit(scope)}
          onClose={() => {
            setChoosing(false);
          }}
        />
      ) : null}
      {configuring && settings.data ? (
        <SeoAuditSettingsDialog
          settings={settings.data}
          client={client}
          environmentId={environmentId}
          timeZone={context.store_settings.timezone}
          onClose={() => {
            setConfiguring(false);
          }}
        />
      ) : null}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
