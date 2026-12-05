import { ApiRequestError, callOperation } from '@commerce/api-client';
import { translationMarkUpToDate, translationUpsert } from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { languagesQuery } from '../../languages';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, StatusBadge, inputClass } from '../../../shared/ui';
import { translationGetQuery } from '../api/queries';
import { translationMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/translations/$entityType/$entityId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Details = {
  source: Record<string, string | null>;
  field_limits: Record<string, number>;
  display_name: string;
  translations: {
    locale: string;
    fields: Record<string, string | null>;
    status: 'draft' | 'published';
    outdated: boolean;
    updated_at: string;
  }[];
};

type FormProps = {
  entityType: string;
  entityId: string;
  locale: string;
  details: Details;
  canPublish: boolean;
};

function EditorForm({ entityType, entityId, locale, details, canPublish }: FormProps) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const row = details.translations.find((item) => item.locale === locale);
  const names = Object.keys(details.source);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(names.map((name) => [name, row?.fields[name] ?? ''])),
  );
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const key = translationGetQuery(api, environmentId, entityType, entityId).queryKey;

  const save = useMutation({
    mutationFn: (status: 'draft' | 'published') =>
      callOperation(client, translationUpsert, {
        entity_type: entityType,
        entity_id: entityId,
        locale,
        fields: values,
        status,
        ...(row ? { expected_updated_at: row.updated_at } : {}),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: key });
      setMessage({ kind: 'ok', text: t(m.editor.saved) });
    },
    onError: (error) => {
      const conflict = error instanceof ApiRequestError && error.code === 'CONFLICT';
      setMessage({
        kind: 'error',
        text: conflict
          ? t(m.editor.conflict)
          : error instanceof ApiRequestError
            ? error.message
            : t(m.failed),
      });
    },
  });
  const mark = useMutation({
    mutationFn: () =>
      callOperation(client, translationMarkUpToDate, {
        items: [{ entity_type: entityType, entity_id: entityId, locale }],
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  return (
    <div className="flex flex-col gap-4 p-6">
      {row?.outdated ? (
        <div role="status" className="flex items-center gap-3 text-sm">
          <StatusBadge tone="warn">{t(m.states.outdated)}</StatusBadge>
          <span>{t(m.editor.outdatedBanner)}</span>
          <Button
            disabled={mark.isPending}
            onClick={() => {
              mark.mutate();
            }}
          >
            {t(m.editor.markUpToDate)}
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-x-6 gap-y-4">
        <h2 className="text-muted-fg text-sm font-semibold">{t(m.editor.source)}</h2>
        <h2 className="text-muted-fg text-sm font-semibold">{t(m.editor.target)}</h2>
        {names.map((name) => {
          const label = m.fields[name] ? t(m.fields[name]) : name;
          const limit = details.field_limits[name] ?? 0;
          const value = values[name] ?? '';
          return (
            <div key={name} className="contents">
              <div>
                <p className="text-sm font-medium">{label}</p>
                <p className="text-sm whitespace-pre-wrap">
                  {details.source[name] ?? t(m.editor.noSource)}
                </p>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={`tr-${name}`} className="text-sm font-medium">
                  {t(m.editor.fieldLabel, { field: label })}
                </label>
                <textarea
                  id={`tr-${name}`}
                  className={inputClass}
                  rows={2}
                  value={value}
                  onChange={(event) => {
                    setMessage(null);
                    setValues((previous) => ({ ...previous, [name]: event.target.value }));
                  }}
                />
                <div className="flex items-center justify-between text-xs">
                  <span className={value.length > limit ? 'text-bad-fg num' : 'text-muted-fg num'}>
                    {t(m.editor.counter, { length: value.length, max: limit })}
                  </span>
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      setValues((previous) => ({
                        ...previous,
                        [name]: details.source[name] ?? '',
                      }));
                    }}
                  >
                    {t(m.editor.copySource)}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-3">
        <Button
          disabled={save.isPending}
          onClick={() => {
            setMessage(null);
            save.mutate('draft');
          }}
        >
          {t(m.editor.saveDraft)}
        </Button>
        {canPublish ? (
          <Button
            variant="primary"
            disabled={save.isPending}
            onClick={() => {
              setMessage(null);
              save.mutate('published');
            }}
          >
            {t(m.editor.saveAndPublish)}
          </Button>
        ) : null}
        {message ? (
          <span role={message.kind === 'error' ? 'alert' : 'status'} className="text-sm">
            {message.text}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** F05 §12.12 Translation editor: source on the left, the translation of each field on the right. */
export function TranslationEditorPage() {
  const t = useT();
  const router = useRouter();
  const params = route.useParams();
  const scope = { orgSlug: params.orgSlug, storeSlug: params.storeSlug, envSlug: params.envSlug };
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: languages } = useSuspenseQuery(languagesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data } = useSuspenseQuery(
    translationGetQuery(api, environmentId, params.entityType, params.entityId),
  );
  const targets = languages.items.filter((item) => item.is_active && !item.is_default);
  const locale = search.locale ?? targets[0]?.locale ?? '';
  const row = data.translations.find((item) => item.locale === locale);
  const canWrite = can(dashboard.permissions, 'translations:write');

  return (
    <>
      <PageHeader
        title={data.display_name}
        actions={
          <>
            {row ? (
              <StatusBadge tone={row.status === 'published' ? 'ok' : 'info'}>
                {t(m.states[row.status])}
              </StatusBadge>
            ) : (
              <StatusBadge tone="bad">{t(m.states.missing)}</StatusBadge>
            )}
            <select
              className={inputClass}
              aria-label={t(m.list.locale)}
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
          </>
        }
      />
      <div className="px-6 pt-4">
        <Link
          to="/$orgSlug/$storeSlug/$envSlug/translations/$entityType"
          params={{ ...scope, entityType: params.entityType }}
          search={{ locale }}
          className="text-sm underline"
        >
          {t(m.list.back)}
        </Link>
      </div>
      {canWrite ? (
        <EditorForm
          key={`${locale}:${row?.updated_at ?? 'new'}:${String(row?.outdated)}`}
          entityType={params.entityType}
          entityId={params.entityId}
          locale={locale}
          details={data}
          canPublish={can(dashboard.permissions, 'translations:publish')}
        />
      ) : null}
    </>
  );
}
