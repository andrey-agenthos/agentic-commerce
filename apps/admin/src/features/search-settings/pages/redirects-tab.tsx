import { callOperation } from '@commerce/api-client';
import {
  SEARCH_REDIRECT_MATCH_TYPE_VALUES,
  SEARCH_REDIRECT_TARGET_TYPE_VALUES,
  searchRedirectCreate,
  searchRedirectDelete,
  searchRedirectList,
  searchRedirectUpdate,
  type SearchRedirect,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { DateTimeInput } from '../../../shared/inputs';
import {
  Button,
  ConfirmDialog,
  Input,
  Select,
  Sheet,
  StatusBadge,
  Switch,
} from '../../../shared/ui';
import { redirectsQuery } from '../api/queries';
import { IdPicker } from '../components/id-picker';
import { CheckboxGroup, Labeled, TermsInput } from '../components/inputs';
import { useSearchApi, useSearchContext } from '../hooks/use-search-api';
import { errorText, firstError } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';
import type { ListTabProps } from '../lib/search-schema';

type Editing = { redirect: SearchRedirect | null } | null;

/** Settings › Search › Redirects (§12.12). */
export function RedirectsTab({ search, setSearch }: ListTabProps) {
  const t = useT();
  const format = useFormat();
  const api = useSearchApi();
  const { dashboard, canWrite } = useSearchContext();
  const queryClient = useQueryClient();
  const redirects = useQuery(redirectsQuery(api, search.q));
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<SearchRedirect | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [searchRedirectList.name] });
  const channelNames = (ids: readonly string[]) =>
    ids.length === 0
      ? t(m.common.allChannels)
      : ids.map((id) => dashboard.channels.find((item) => item.id === id)?.name ?? id).join(', ');

  const toggle = async (redirect: SearchRedirect, enabled: boolean) => {
    setMessage(null);
    try {
      await callOperation(api, searchRedirectUpdate, {
        id: redirect.id,
        expected_version: redirect.version,
        is_enabled: enabled,
      });
      await refresh();
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  };
  const remove = async (redirect: SearchRedirect) => {
    setMessage(null);
    try {
      await callOperation(api, searchRedirectDelete, { id: redirect.id });
      await refresh();
      setMessage({ ok: true, text: t(m.redirects.deleted) });
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  };

  return (
    <section
      aria-label={t(m.redirects.title)}
      className="mx-auto flex w-full max-w-[1120px] flex-col gap-3 p-4 lg:p-6"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold">{t(m.redirects.title)}</h2>
        <Input
          aria-label={t(m.common.search)}
          placeholder={t(m.common.search)}
          className="w-48"
          defaultValue={search.q ?? ''}
          onChange={(event) => {
            const q = event.target.value.trim();
            setSearch({ q: q === '' ? undefined : q });
          }}
        />
        {canWrite ? (
          <Button
            variant="primary"
            onClick={() => {
              setEditing({ redirect: null });
            }}
          >
            {t(m.redirects.create)}
          </Button>
        ) : null}
      </div>
      {message ? (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
        >
          {message.text}
        </p>
      ) : null}
      {redirects.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.common.loadFailed)}
        </p>
      ) : redirects.data && redirects.data.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.common.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.redirects.name)}</th>
              <th className="py-1 font-normal">{t(m.redirects.queries)}</th>
              <th className="py-1 font-normal">{t(m.redirects.target)}</th>
              <th className="py-1 font-normal">{t(m.redirects.channels)}</th>
              <th className="py-1 font-normal">{t(m.redirects.locales)}</th>
              <th className="py-1 font-normal">{t(m.redirects.schedule)}</th>
              <th className="py-1 font-normal">{t(m.redirects.hits)}</th>
              <th className="py-1 font-normal">{t(m.common.enabled)}</th>
              <th className="py-1 font-normal">
                <span className="sr-only">{t(m.common.actions)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(redirects.data?.items ?? []).map((redirect) => (
              <tr key={redirect.id} className="border-border border-t align-top">
                <td className="py-2">{redirect.name}</td>
                <td className="py-2">
                  <span className="flex flex-wrap gap-1">
                    {redirect.queries.map((query) => (
                      <StatusBadge key={query} tone="neutral">
                        {query}
                      </StatusBadge>
                    ))}
                  </span>
                </td>
                <td className="py-2">
                  {t(m.targetTypes[redirect.target_type])}
                  <span className="text-muted-fg num block text-xs">
                    {redirect.target_url ?? redirect.target_id ?? ''}
                  </span>
                </td>
                <td className="py-2">{channelNames(redirect.channel_ids)}</td>
                <td className="num py-2">
                  {redirect.locales.length === 0
                    ? t(m.common.allLocales)
                    : redirect.locales.join(', ')}
                </td>
                <td className="text-muted-fg py-2">
                  {redirect.starts_at === null && redirect.ends_at === null
                    ? t(m.redirects.always)
                    : t(m.common.range, {
                        from: redirect.starts_at ? format.dateTime(redirect.starts_at) : '',
                        to: redirect.ends_at ? format.dateTime(redirect.ends_at) : '',
                      })}
                </td>
                <td className="num py-2">{format.number(redirect.hit_count)}</td>
                <td className="py-2">
                  <Switch
                    aria-label={t(m.redirects.toggleLabel, { name: redirect.name })}
                    checked={redirect.is_enabled}
                    disabled={!canWrite}
                    onCheckedChange={(checked) => {
                      void toggle(redirect, checked);
                    }}
                  />
                </td>
                <td className="py-2 text-right">
                  {canWrite ? (
                    <span className="inline-flex gap-1">
                      <Button
                        size="sm"
                        aria-label={t(m.redirects.editLabel, { name: redirect.name })}
                        onClick={() => {
                          setEditing({ redirect });
                        }}
                      >
                        {t(m.common.edit)}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger-outline"
                        aria-label={t(m.redirects.deleteLabel, { name: redirect.name })}
                        onClick={() => {
                          setDeleting(redirect);
                        }}
                      >
                        {t(m.common.delete)}
                      </Button>
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing ? (
        <RedirectSheet
          key={editing.redirect?.id ?? 'new'}
          redirect={editing.redirect}
          onOpen={(redirect) => {
            setEditing({ redirect });
          }}
          onClose={(saved) => {
            setEditing(null);
            if (saved) {
              void refresh();
              setMessage({ ok: true, text: t(m.redirects.saved) });
            }
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.redirects.deleteTitle)}
        body={t(m.redirects.deleteBody)}
        confirmLabel={t(m.common.delete)}
        destructive
        onConfirm={() => {
          const redirect = deleting;
          setDeleting(null);
          if (redirect) void remove(redirect);
        }}
      />
    </section>
  );
}

type RedirectValues = {
  name: string;
  queries: string[];
  match_type: SearchRedirect['match_type'];
  target_type: SearchRedirect['target_type'];
  target_id: string;
  target_url: string;
  channel_ids: string[];
  locales: string[];
  is_enabled: boolean;
  starts_at: string;
  ends_at: string;
};

export function RedirectSheet({
  redirect,
  queries,
  onClose,
  onOpen,
}: {
  redirect: SearchRedirect | null;
  /** A new redirect of these queries (Search insights). */
  queries?: readonly string[];
  onClose: (saved: boolean) => void;
  onOpen: (redirect: SearchRedirect) => void;
}) {
  const t = useT();
  const api = useSearchApi();
  const { dashboard } = useSearchContext();
  const queryClient = useQueryClient();
  const ids = useId();
  const [error, setError] = useState<{ text: string; conflictId?: string } | null>(null);
  const { control, handleSubmit, register, formState } = useForm<RedirectValues>({
    defaultValues: {
      name: redirect?.name ?? queries?.[0] ?? '',
      queries: redirect?.queries ?? [...(queries ?? [])],
      match_type: redirect?.match_type ?? 'exact',
      target_type: redirect?.target_type ?? 'category',
      target_id: redirect?.target_id ?? '',
      target_url: redirect?.target_url ?? '',
      channel_ids: redirect?.channel_ids ?? [],
      locales: redirect?.locales ?? [],
      is_enabled: redirect?.is_enabled ?? true,
      starts_at: redirect?.starts_at ?? '',
      ends_at: redirect?.ends_at ?? '',
    },
  });
  const targetType = useWatch({ control, name: 'target_type' });
  const timeZone = dashboard.store_settings.timezone;

  const submit = handleSubmit(async (values) => {
    setError(null);
    const url = values.target_type === 'url';
    const body = {
      name: values.name.trim(),
      queries: values.queries,
      match_type: values.match_type,
      target_type: values.target_type,
      target_id: url ? null : values.target_id || null,
      target_url: url ? values.target_url.trim() || null : null,
      channel_ids: values.channel_ids,
      locales: values.locales,
      is_enabled: values.is_enabled,
      starts_at: values.starts_at === '' ? null : values.starts_at,
      ends_at: values.ends_at === '' ? null : values.ends_at,
    };
    try {
      if (redirect) {
        await callOperation(api, searchRedirectUpdate, {
          id: redirect.id,
          expected_version: redirect.version,
          ...body,
        });
      } else {
        await callOperation(api, searchRedirectCreate, body);
      }
      onClose(true);
    } catch (caught) {
      const first = firstError(caught);
      const conflictId = first?.details?.['redirect_id'];
      if (first?.code === 'UNIQUE' && typeof conflictId === 'string') {
        setError({ text: t(m.redirects.conflict), conflictId });
      } else {
        setError({ text: errorText(t, caught) });
      }
    }
  });

  const openConflict = async (id: string) => {
    const page = await queryClient.query(redirectsQuery(api));
    const found = page.items.find((item) => item.id === id);
    if (found) onOpen(found);
  };

  return (
    <Sheet
      open
      size="md"
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      title={t(m.redirects.editTitle)}
      footer={
        <>
          <Button
            onClick={() => {
              onClose(false);
            }}
          >
            {t(m.common.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={formState.isSubmitting}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.redirects.saveRedirect)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Labeled id={`${ids}-name`} label={t(m.redirects.name)}>
          <Input id={`${ids}-name`} {...register('name')} />
        </Labeled>
        <Labeled id={`${ids}-queries`} label={t(m.redirects.queries)} hint={t(m.common.termsHint)}>
          <Controller
            control={control}
            name="queries"
            render={({ field }) => (
              <TermsInput
                id={`${ids}-queries`}
                label={t(m.redirects.queries)}
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
        </Labeled>
        <div className="grid grid-cols-2 gap-3">
          <Labeled id={`${ids}-match`} label={t(m.redirects.matchType)}>
            <Controller
              control={control}
              name="match_type"
              render={({ field }) => (
                <Select
                  id={`${ids}-match`}
                  value={field.value}
                  onValueChange={field.onChange}
                  options={SEARCH_REDIRECT_MATCH_TYPE_VALUES.map((value) => ({
                    value,
                    label: t(m.matchTypes[value]),
                  }))}
                />
              )}
            />
          </Labeled>
          <Labeled id={`${ids}-target-type`} label={t(m.redirects.targetType)}>
            <Controller
              control={control}
              name="target_type"
              render={({ field }) => (
                <Select
                  id={`${ids}-target-type`}
                  value={field.value}
                  onValueChange={field.onChange}
                  options={SEARCH_REDIRECT_TARGET_TYPE_VALUES.map((value) => ({
                    value,
                    label: t(m.targetTypes[value]),
                  }))}
                />
              )}
            />
          </Labeled>
        </div>
        {targetType === 'url' ? (
          <Labeled id={`${ids}-url`} label={t(m.redirects.targetUrl)}>
            <Input id={`${ids}-url`} {...register('target_url')} />
          </Labeled>
        ) : (
          <Controller
            key={targetType}
            control={control}
            name="target_id"
            render={({ field }) => (
              <IdPicker
                api={api}
                entity={targetType}
                label={t(m.redirects.targetEntity)}
                value={field.value ? [field.value] : []}
                onChange={(next) => {
                  field.onChange(next[0] ?? '');
                }}
              />
            )}
          />
        )}
        <Controller
          control={control}
          name="channel_ids"
          render={({ field }) => (
            <CheckboxGroup
              label={t(m.redirects.channels)}
              options={dashboard.channels.map((item) => ({ value: item.id, label: item.name }))}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        <Controller
          control={control}
          name="locales"
          render={({ field }) => (
            <CheckboxGroup
              label={t(m.redirects.locales)}
              options={dashboard.content_locales.map((code) => ({ value: code, label: code }))}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        <p className="text-muted-fg text-xs">{t(m.redirects.scopeHint)}</p>
        <div className="grid grid-cols-2 gap-3">
          <Controller
            control={control}
            name="starts_at"
            render={({ field }) => (
              <DateTimeInput
                mode="datetime"
                label={t(m.redirects.startsAt)}
                timeZone={timeZone}
                presets
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
          <Controller
            control={control}
            name="ends_at"
            render={({ field }) => (
              <DateTimeInput
                mode="datetime"
                label={t(m.redirects.endsAt)}
                timeZone={timeZone}
                presets
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="is_enabled"
            render={({ field }) => (
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.common.enabled)}
        </label>
        {error ? (
          <div role="alert" className="text-bad-fg flex flex-col gap-1 text-sm">
            <p>{error.text}</p>
            {error.conflictId ? (
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => {
                  const id = error.conflictId;
                  if (id) void openConflict(id);
                }}
              >
                {t(m.redirects.openConflict)}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
