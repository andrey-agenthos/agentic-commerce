import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  translationMarkUpToDate,
  translationPublish,
  translationUnpublish,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { languagesQuery } from '../../languages';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  PageHeader,
  StatusBadge,
  inputClass,
  type StatusTone,
} from '../../../shared/ui';
import { translationListQuery } from '../api/queries';
import { translationMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/translations/$entityType/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const STATES = ['missing', 'outdated', 'draft', 'published', 'machine'] as const;
const TONES: Record<string, StatusTone> = {
  missing: 'bad',
  outdated: 'warn',
  draft: 'info',
  published: 'ok',
};

const filled = (values: Record<string, string | null>) =>
  Object.values(values).filter((value) => value !== null && value.trim() !== '').length;

/** F05 §12.12 Entity translation list: one row per entity with its state in one language. */
export function TranslationListPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const search = route.useSearch();
  const scope = { orgSlug: params.orgSlug, storeSlug: params.storeSlug, envSlug: params.envSlug };
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: languages } = useSuspenseQuery(languagesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const targets = languages.items.filter((item) => item.is_active && !item.is_default);
  const locale = search.locale ?? targets[0]?.locale ?? '';
  const query = translationListQuery(api, environmentId, {
    entityType: params.entityType,
    locale,
    state: search.state,
    search: search.q,
    after: search.after,
  });
  const { data } = useSuspenseQuery(query);
  const canWrite = can(dashboard.permissions, 'translations:write');
  const canPublish = can(dashboard.permissions, 'translations:publish');

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const bulk = useMutation({
    mutationFn: (kind: 'publish' | 'unpublish' | 'mark') => {
      const items = [...selected].map((entity_id) => ({
        entity_type: params.entityType,
        entity_id,
        locale,
      }));
      if (kind === 'publish') return callOperation(client, translationPublish, { items });
      if (kind === 'unpublish') return callOperation(client, translationUnpublish, { items });
      return callOperation(client, translationMarkUpToDate, { items });
    },
    onSuccess: async (result) => {
      const ok = result.results.filter((item) => item.ok).length;
      setNotice(t(m.list.done, { ok, failed: result.results.length - ok }));
      setSelected(new Set());
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
    },
    onError: (error) => {
      setProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
    },
  });

  const run = (kind: 'publish' | 'unpublish' | 'mark') => {
    setProblem(null);
    setNotice(null);
    bulk.mutate(kind);
  };
  const toggle = (id: string, on: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const title = m.entityTypes[params.entityType]
    ? t(m.entityTypes[params.entityType] ?? m.title)
    : params.entityType;

  return (
    <>
      <PageHeader title={title} />
      <div className="flex flex-wrap items-center gap-3 px-6 pt-4">
        <Link
          to="/$orgSlug/$storeSlug/$envSlug/translations"
          params={scope}
          className="text-sm underline"
        >
          {t(m.list.back)}
        </Link>
        <label className="flex items-center gap-2 text-sm">
          {t(m.list.locale)}
          <select
            className={inputClass}
            value={locale}
            onChange={(event) => {
              void navigate({ search: { locale: event.target.value } });
            }}
          >
            {targets.map((item) => (
              <option key={item.locale} value={item.locale}>
                {item.effective_name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t(m.list.state)}
          <select
            className={inputClass}
            value={search.state ?? ''}
            onChange={(event) => {
              void navigate({
                search: (previous) => ({
                  ...previous,
                  state: event.target.value === '' ? undefined : event.target.value,
                  after: undefined,
                }),
              });
            }}
          >
            <option value="">{t(m.list.allStates)}</option>
            {STATES.map((state) => (
              <option key={state} value={state}>
                {t(m.states[state])}
              </option>
            ))}
          </select>
        </label>
        <input
          className={inputClass}
          aria-label={t(m.list.search)}
          placeholder={t(m.list.search)}
          defaultValue={search.q ?? ''}
          onChange={(event) => {
            void navigate({
              search: (previous) => ({
                ...previous,
                q: event.target.value === '' ? undefined : event.target.value,
                after: undefined,
              }),
            });
          }}
        />
        {canWrite && selected.size > 0 ? (
          <>
            {canPublish ? (
              <>
                <Button
                  disabled={bulk.isPending}
                  onClick={() => {
                    run('publish');
                  }}
                >
                  {t(m.list.publish)}
                </Button>
                <Button
                  disabled={bulk.isPending}
                  onClick={() => {
                    run('unpublish');
                  }}
                >
                  {t(m.list.unpublish)}
                </Button>
              </>
            ) : null}
            <Button
              disabled={bulk.isPending}
              onClick={() => {
                run('mark');
              }}
            >
              {t(m.list.markUpToDate)}
            </Button>
          </>
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className="text-bad-fg px-6 pt-3 text-sm">
          {problem}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="px-6 pt-3 text-sm">
          {notice}
        </p>
      ) : null}
      <div className="p-6">
        {data.items.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.list.empty)}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th scope="col" />
                <th scope="col">{t(m.list.name)}</th>
                <th scope="col">{t(m.list.state)}</th>
                <th scope="col">{t(m.list.fields)}</th>
                <th scope="col">{t(m.list.updated)}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((row) => {
                const state =
                  row.translation?.translated_by === 'machine' && row.state === 'draft'
                    ? 'machine'
                    : row.state;
                return (
                  <tr key={row.entity_id} className="border-border border-t">
                    <td className="py-2">
                      {canWrite ? (
                        <Checkbox
                          aria-label={t(m.list.selectRow, { name: row.display_name })}
                          checked={selected.has(row.entity_id)}
                          onCheckedChange={(on) => {
                            toggle(row.entity_id, on);
                          }}
                        />
                      ) : null}
                    </td>
                    <td>
                      <Link
                        to="/$orgSlug/$storeSlug/$envSlug/translations/$entityType/$entityId"
                        params={{
                          ...scope,
                          entityType: params.entityType,
                          entityId: row.entity_id,
                        }}
                        search={{ locale }}
                        className="font-medium underline"
                      >
                        {row.display_name}
                      </Link>
                    </td>
                    <td>
                      <StatusBadge tone={TONES[row.state] ?? 'neutral'}>
                        {t(m.states[state])}
                      </StatusBadge>
                    </td>
                    <td className="num">
                      {t(m.list.fieldsOf, {
                        done: row.translation ? filled(row.translation.fields) : 0,
                        total: filled(row.source),
                      })}
                    </td>
                    <td className="num">{row.translation?.updated_at.slice(0, 10) ?? ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {data.next_cursor ? (
          <Button
            className="mt-3"
            onClick={() => {
              void navigate({
                search: (previous) => ({ ...previous, after: data.next_cursor ?? undefined }),
              });
            }}
          >
            {t(m.list.next)}
          </Button>
        ) : null}
      </div>
    </>
  );
}
