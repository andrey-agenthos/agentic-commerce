import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  environmentLocaleAdd,
  environmentLocaleChangeDefault,
  environmentLocaleRemove,
  environmentLocaleUpdate,
  type EnvironmentLocale,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { DataTable, DataTableBar, DataTablePage } from '../../../shared/list';
import { SettingsField } from '../../../shared/settings';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  Input,
  PageHeader,
  Select,
  StatusBadge,
} from '../../../shared/ui';
import { languagesQuery } from '../api/queries';
import { languageMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** Radix needs a value for the empty choice. */
const NONE = 'none';

type Editing = { mode: 'add' } | { mode: 'edit'; language: EnvironmentLocale } | null;

/** F05 §12.12 Languages: the environment locales, with add, edit, activate and remove. */
export function LanguagesPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data } = useSuspenseQuery(languagesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'settings:write');
  const key = languagesQuery(api, environmentId).queryKey;

  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<EnvironmentLocale | null>(null);
  const [fields, setFields] = useState({ locale: '', display_name: '', fallback_locale: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const [promoting, setPromoting] = useState<EnvironmentLocale | null>(null);
  const [tooLow, setTooLow] = useState(false);
  const [keepCurrent, setKeepCurrent] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const failure = (error: unknown) => {
    setProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
  };

  const save = useMutation({
    mutationFn: () => {
      const display = fields.display_name.trim() === '' ? null : fields.display_name.trim();
      const fallback = fields.fallback_locale.trim() === '' ? null : fields.fallback_locale.trim();
      if (editing?.mode === 'edit') {
        return callOperation(client, environmentLocaleUpdate, {
          locale: editing.language.locale,
          display_name: display,
          fallback_locale: fallback,
        });
      }
      return callOperation(client, environmentLocaleAdd, {
        locale: fields.locale.trim(),
        ...(display ? { display_name: display } : {}),
        ...(fallback ? { fallback_locale: fallback } : {}),
      });
    },
    onSuccess: async () => {
      await refresh();
      setEditing(null);
    },
    onError: failure,
  });
  const toggle = useMutation({
    mutationFn: (language: EnvironmentLocale) =>
      callOperation(client, environmentLocaleUpdate, {
        locale: language.locale,
        is_active: !language.is_active,
      }),
    onSuccess: refresh,
    onError: failure,
  });
  const remove = useMutation({
    mutationFn: (language: EnvironmentLocale) =>
      callOperation(client, environmentLocaleRemove, { locale: language.locale }),
    onSuccess: async () => {
      await refresh();
      setRemoving(null);
    },
    onError: failure,
  });

  const promote = useMutation({
    mutationFn: (force: boolean) =>
      callOperation(client, environmentLocaleChangeDefault, {
        locale: promoting?.locale ?? '',
        ...(force ? { force: true } : {}),
        ...(keepCurrent ? { mark_existing_up_to_date: true } : {}),
      }),
    onSuccess: async () => {
      await refresh();
      setPromoting(null);
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'DEFAULT_LOCALE_COVERAGE_TOO_LOW') {
        setTooLow(true);
      } else failure(error);
    },
  });

  const open = (next: Editing) => {
    setProblem(null);
    setFields(
      next?.mode === 'edit'
        ? {
            locale: next.language.locale,
            display_name: next.language.display_name ?? '',
            fallback_locale: next.language.fallback_locale ?? '',
          }
        : { locale: '', display_name: '', fallback_locale: '' },
    );
    setEditing(next);
  };

  const input = (
    name: keyof typeof fields,
    label: typeof m.form.locale,
    hint?: typeof m.form.localeHint,
  ) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`language-${name}`} className="text-sm font-medium">
        {t(label)}
      </label>
      <Input
        id={`language-${name}`}
        value={fields[name]}
        disabled={name === 'locale' && editing?.mode === 'edit'}
        onChange={(event) => {
          setFields((previous) => ({ ...previous, [name]: event.target.value }));
        }}
      />
      {hint ? <p className="text-muted-fg text-xs">{t(hint)}</p> : null}
    </div>
  );

  return (
    <DataTablePage>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            <Button
              variant="primary"
              onClick={() => {
                open({ mode: 'add' });
              }}
            >
              {t(m.add)}
            </Button>
          ) : null
        }
      />
      {problem && editing === null ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      ) : null}
      <DataTableBar>
        <p>{t(m.intro)}</p>
        {canWrite ? null : <p>{t(m.readOnly)}</p>}
      </DataTableBar>
      <DataTable
        label={t(m.title)}
        count={data.items.length}
        empty={
          <EmptyPanel
            title={t(m.emptyTitle)}
            body={t(m.emptyBody)}
            actions={
              canWrite ? (
                <Button
                  onClick={() => {
                    open({ mode: 'add' });
                  }}
                >
                  {t(m.add)}
                </Button>
              ) : null
            }
          />
        }
      >
        <thead>
          <tr>
            <th scope="col">{t(m.columns.language)}</th>
            <th scope="col">{t(m.columns.fallback)}</th>
            <th scope="col">{t(m.columns.active)}</th>
            <th scope="col">{t(m.columns.channels)}</th>
            <th scope="col">{t(m.columns.coverage)}</th>
            {canWrite ? <th scope="col">{t(m.columns.actions)}</th> : null}
          </tr>
        </thead>
        <tbody>
          {data.items.map((language) => (
            <tr key={language.locale}>
              <td>
                <span className="font-medium">{language.effective_name}</span>
                <span className="num text-muted-fg mx-2">{language.locale}</span>
                {language.is_default ? (
                  <StatusBadge tone="info">{t(m.defaultBadge)}</StatusBadge>
                ) : null}
              </td>
              <td className="num">{language.fallback_locale ?? t(m.noFallback)}</td>
              <td>
                <StatusBadge tone={language.is_active ? 'ok' : 'neutral'}>
                  {t(language.is_active ? m.yes : m.no)}
                </StatusBadge>
              </td>
              <td>{language.used_by_channels.map((channel) => channel.name).join(', ')}</td>
              <td className="num">
                {language.coverage === null ? t(m.noCoverage) : `${String(language.coverage)}%`}
              </td>
              {canWrite ? (
                <td>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      open({ mode: 'edit', language });
                    }}
                  >
                    {t(m.actions.edit)}
                  </Button>
                  {language.is_default ? null : (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={toggle.isPending}
                        onClick={() => {
                          setProblem(null);
                          toggle.mutate(language);
                        }}
                      >
                        {t(language.is_active ? m.actions.deactivate : m.actions.activate)}
                      </Button>
                      {language.is_active && can(dashboard.permissions, 'translations:write') ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setProblem(null);
                            setTooLow(false);
                            setKeepCurrent(false);
                            setPromoting(language);
                          }}
                        >
                          {t(m.makeDefault.action)}
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setProblem(null);
                          setRemoving(language);
                        }}
                      >
                        {t(m.actions.remove)}
                      </Button>
                    </>
                  )}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </DataTable>
      <Dialog
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
        }}
        title={t(editing?.mode === 'edit' ? m.form.editTitle : m.form.addTitle)}
        footer={
          <Button
            variant="primary"
            disabled={save.isPending || (editing?.mode === 'add' && fields.locale.trim() === '')}
            onClick={() => {
              setProblem(null);
              save.mutate();
            }}
          >
            {t(m.actions.save)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          {input('locale', m.form.locale, m.form.localeHint)}
          {input('display_name', m.form.displayName, m.form.displayNameHint)}
          {editing?.mode === 'edit' && editing.language.is_default ? null : (
            <SettingsField
              id="language-fallback_locale"
              label={t(m.form.fallback)}
              help={t(m.form.fallbackHint)}
            >
              {(control) => (
                <Select
                  {...control}
                  value={fields.fallback_locale === '' ? NONE : fields.fallback_locale}
                  onValueChange={(next) => {
                    setFields((previous) => ({
                      ...previous,
                      fallback_locale: next === NONE ? '' : next,
                    }));
                  }}
                  options={[
                    { value: NONE, label: t(m.noFallback) },
                    ...data.items
                      .filter((language) => language.locale !== fields.locale)
                      .map((language) => ({
                        value: language.locale,
                        label: `${language.effective_name} (${language.locale})`,
                      })),
                  ]}
                />
              )}
            </SettingsField>
          )}
          {problem ? (
            <p role="alert" className="text-bad-fg text-xs">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
      <Dialog
        open={promoting !== null}
        onOpenChange={(next) => {
          if (!next) setPromoting(null);
        }}
        title={t(m.makeDefault.title, { name: promoting?.effective_name ?? '' })}
        footer={
          <Button
            variant="primary"
            disabled={promote.isPending}
            onClick={() => {
              setProblem(null);
              promote.mutate(tooLow);
            }}
          >
            {t(tooLow ? m.makeDefault.force : m.makeDefault.confirm)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>{t(m.makeDefault.body)}</p>
          <label className="flex items-center gap-2">
            <Checkbox checked={keepCurrent} onCheckedChange={setKeepCurrent} />
            {t(m.makeDefault.markUpToDate)}
          </label>
          {tooLow ? (
            <p role="alert" className="text-bad-fg">
              {t(m.makeDefault.tooLow)}
            </p>
          ) : null}
          {problem ? (
            <p role="alert" className="text-bad-fg">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) setRemoving(null);
        }}
        title={t(m.remove.title, { name: removing?.effective_name ?? '' })}
        body={t(m.remove.body)}
        confirmLabel={t(m.actions.remove)}
        destructive
        onConfirm={() => {
          if (removing) remove.mutate(removing);
        }}
      />
    </DataTablePage>
  );
}
