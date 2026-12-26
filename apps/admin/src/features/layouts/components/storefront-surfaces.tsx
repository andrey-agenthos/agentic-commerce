import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  storefrontClientCreate,
  storefrontClientDelete,
  storefrontClientUpdate,
  type DashboardContext,
  type StorefrontClient,
  type StorefrontLayoutSummary,
} from '@commerce/contracts';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { DetailList, DetailSheet, EntitySurface, Field } from '../../../shared/form';
import { useRetained } from '../../../shared/hooks/use-retained';
import { useFormat, useI18n, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  ErrorPanel,
  Input,
  StatusBadge,
  useToast,
} from '../../../shared/ui';
import {
  definitionVersionsQuery,
  layoutTargetsQuery,
  refreshLayouts,
  type Client,
} from '../api/queries';
import { useEntityNames } from '../lib/entities';
import { storefrontsMessages as m } from '../lib/messages';
import { targetName, targetRef } from '../lib/target';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Shared = {
  /** The layouts that need attention. */
  needing: readonly StorefrontLayoutSummary[];
  context: DashboardContext;
  client: Client;
  canWrite: boolean;
  channelsOf: (row: StorefrontClient) => string;
  onClose: () => void;
  onEdit: (id: string) => void;
  onCloseForm: () => void;
};

/** What a storefront row opens: the read-only sheet, and the create and edit dialog (F25 §12.8.1). */
export function StorefrontSurfaces({
  item,
  edit,
  storefronts,
  ...shared
}: Shared & {
  item: string | undefined;
  edit: string | undefined;
  storefronts: readonly StorefrontClient[];
}) {
  const viewed = item === 'new' ? undefined : item;
  const sheet = useRetained(viewed);
  const form = useRetained(
    !shared.canWrite ? undefined : item === 'new' ? 'new' : edit === '1' ? viewed : undefined,
  );
  const shown = storefronts.find((row) => row.id === sheet.value);
  const edited = storefronts.find((row) => row.id === form.value);
  return (
    <>
      {shown ? (
        <StorefrontSheet key={sheet.gen} storefront={shown} open={sheet.open} {...shared} />
      ) : null}
      {form.value === 'new' || edited ? (
        <StorefrontForm
          key={`form-${String(form.gen)}`}
          storefront={edited ?? null}
          open={form.open}
          {...shared}
        />
      ) : null}
    </>
  );
}

function StorefrontSheet({
  storefront,
  open,
  needing,
  context,
  client,
  canWrite,
  channelsOf,
  onClose,
  onEdit,
}: Shared & { storefront: StorefrontClient; open: boolean }) {
  const t = useT();
  const format = useFormat();
  const { language } = useI18n();
  const params = storeRoute.useParams();
  const active = storefront.active_definition_version;
  const layouts = needing.filter((layout) => layout.client_key === storefront.key);
  const { data: targets } = useQuery({
    ...layoutTargetsQuery(client),
    enabled: context.permissions.length > 0 && layouts.length > 0,
  });
  const names = useEntityNames(
    client,
    layouts.flatMap((layout) => targetRef(layout.target)),
  );
  return (
    <DetailSheet
      open={open}
      title={storefront.name}
      size="md"
      onClose={onClose}
      onEdit={
        canWrite
          ? () => {
              onEdit(storefront.id);
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-6">
        <DetailList
          rows={[
            { label: t(m.form.key), value: <span className="num">{storefront.key}</span> },
            { label: t(m.form.channels), value: channelsOf(storefront) },
            {
              label: t(m.form.preview),
              value: (
                <span className="num text-xs">
                  {storefront.preview_url_template ?? t(m.detail.noPreview)}
                </span>
              ),
            },
            {
              label: t(m.columns.definitions),
              value:
                active === null
                  ? t(m.notPushed)
                  : [
                      t(m.version, { number: active.number }),
                      t(m.detail.sdk, { name: active.sdk_name, version: active.sdk_version }),
                    ].join(' · '),
            },
            {
              label: t(m.columns.pushed),
              value:
                storefront.last_pushed_at === null
                  ? t(m.never)
                  : format.dateTime(storefront.last_pushed_at),
            },
          ]}
        />
        <section aria-label={t(m.detail.attention)} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t(m.detail.attention)}</h3>
          {layouts.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.detail.noAttention)}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {layouts.map((layout) => (
                <li key={layout.id}>
                  <Link
                    to="/$orgSlug/$storeSlug/$envSlug/layouts/$layoutId"
                    params={{ ...params, layoutId: layout.id }}
                    className="underline underline-offset-2"
                  >
                    {targetName(layout.target, {
                      t,
                      language,
                      client: targets?.clients.find((entry) => entry.key === storefront.key),
                      names,
                    })}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <PushHistory storefront={storefront} client={client} />
      </div>
    </DetailSheet>
  );
}

const CLASS_TONE = { non_breaking: 'ok', warning: 'warn', breaking: 'bad' } as const;

/** The definition versions a storefront sent; a version opens the changes of its report (§8.6). */
function PushHistory({ storefront, client }: { storefront: StorefrontClient; client: Client }) {
  const t = useT();
  const format = useFormat();
  const versions = useInfiniteQuery(definitionVersionsQuery(client, storefront.key));
  const rows = versions.data?.pages.flatMap((page) => page.items) ?? [];
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <section aria-label={t(m.detail.history)} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t(m.detail.history)}</h3>
      {versions.isError ? (
        <ErrorPanel error={versions.error} onRetry={() => void versions.refetch()} />
      ) : null}
      {versions.isSuccess && rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.detail.noHistory)}</p>
      ) : null}
      <ul className="flex flex-col">
        {rows.map((row) => {
          const sha = row.source['git_sha'];
          const { counts, changes } = row.report;
          return (
            <li key={row.id} className="border-border flex flex-col gap-1 border-t py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t(m.version, { number: row.number })}</span>
                {row.is_active ? <StatusBadge tone="ok">{t(m.detail.active)}</StatusBadge> : null}
                <span className="text-muted-fg ml-auto text-xs">
                  {format.dateTime(row.created_at)}
                </span>
              </div>
              <span className="text-muted-fg text-xs">
                {[
                  t(m.detail.sdk, { name: row.sdk_name, version: row.sdk_version }),
                  ...(typeof sha === 'string' ? [t(m.detail.git, { sha: sha.slice(0, 7) })] : []),
                  t(m.detail.counts, {
                    changes: counts.changes,
                    affected: counts.affected_layouts,
                  }),
                ].join(' · ')}
              </span>
              {changes.length === 0 ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="self-start"
                  aria-expanded={opened === row.id}
                  aria-label={t(m.detail.details, { number: row.number })}
                  onClick={() => {
                    setOpened(opened === row.id ? null : row.id);
                  }}
                >
                  {t(m.detail.changes)}
                </Button>
              )}
              {opened === row.id ? (
                <ul className="flex flex-col gap-1">
                  {changes.map((change) => (
                    <li
                      key={`${change.kind}:${change.path}`}
                      className="flex items-center gap-2 text-xs"
                    >
                      <StatusBadge tone={CLASS_TONE[change.class]}>
                        {t(m.detail.changeClass[change.class])}
                      </StatusBadge>
                      <span className="num min-w-0 break-all">{change.path}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      {versions.hasNextPage ? (
        <Button
          size="sm"
          className="self-start"
          disabled={versions.isFetchingNextPage}
          onClick={() => void versions.fetchNextPage()}
        >
          {t(m.detail.more)}
        </Button>
      ) : null}
    </section>
  );
}

type Values = { name: string; key: string; preview: string; channels: string[] };
type Confirm = { kind: 'channels' | 'delete'; layouts: number };

/** The number of layouts a `CONFIRMATION_REQUIRED` answer names; null for any other error. */
function layoutsToConfirm(error: unknown): number | null {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFIRMATION_REQUIRED') return null;
  const count = error.details?.['layouts'];
  return typeof count === 'number' ? count : 0;
}

const EXAMPLE = 'https://shop.example.com/api/draft?token={token}&path={path}';

function StorefrontForm({
  storefront,
  open,
  context,
  client,
  canWrite,
  onClose,
  onCloseForm,
}: Shared & { storefront: StorefrontClient | null; open: boolean }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const { register, handleSubmit, reset, formState, control, setValue } = useForm<Values>({
    defaultValues: {
      name: storefront?.name ?? '',
      key: storefront?.key ?? '',
      preview: storefront?.preview_url_template ?? '',
      channels: storefront?.channel_ids ?? [],
    },
  });
  const channels = useWatch({ control, name: 'channels' });

  const failure = (error: unknown) => {
    setProblem(
      error instanceof ApiRequestError && error.body !== null ? error.message : t(m.form.failed),
    );
  };
  const done = async (message: string, close: () => void) => {
    await refreshLayouts(queryClient);
    close();
    toast.show({ message });
  };

  const write = async (values: Values, confirmed: boolean) => {
    setProblem(null);
    const fields = {
      name: values.name.trim(),
      channel_ids: values.channels,
      preview_url_template: values.preview.trim() === '' ? null : values.preview.trim(),
    };
    try {
      if (storefront === null) {
        await callOperation(client, storefrontClientCreate, { ...fields, key: values.key.trim() });
        await done(t(m.form.created, { name: fields.name }), onCloseForm);
      } else {
        await callOperation(client, storefrontClientUpdate, {
          id: storefront.id,
          expected_version: storefront.version,
          ...fields,
          ...(confirmed ? { confirm: true } : {}),
        });
        await done(t(m.form.saved, { name: fields.name }), onCloseForm);
      }
    } catch (error) {
      const layouts = layoutsToConfirm(error);
      if (layouts === null) failure(error);
      else setConfirm({ kind: 'channels', layouts });
    }
  };
  /** Asks the API first: without `confirm` it only answers how many layouts would go. */
  const remove = async (confirmed: boolean) => {
    if (!storefront) return;
    try {
      await callOperation(client, storefrontClientDelete, {
        id: storefront.id,
        ...(confirmed ? { confirm: true } : {}),
      });
      await done(t(m.form.deleted, { name: storefront.name }), onClose);
    } catch (error) {
      const layouts = layoutsToConfirm(error);
      if (layouts === null) failure(error);
      else setConfirm({ kind: 'delete', layouts });
    }
  };
  const deleting = confirm?.kind === 'delete';

  return (
    <>
      <EntitySurface
        open={open}
        title={storefront?.name ?? t(m.form.createTitle)}
        mode={storefront === null ? 'create' : 'edit'}
        formId="storefront-form"
        canWrite={canWrite}
        dirty={formState.isDirty}
        submitting={formState.isSubmitting}
        onClose={onCloseForm}
        onReset={() => {
          reset();
        }}
        deleteAction={
          storefront ? { label: t(m.form.delete), onSelect: () => void remove(false) } : undefined
        }
      >
        <form
          id="storefront-form"
          className="flex flex-col gap-4"
          onSubmit={(event) => void handleSubmit((values) => write(values, false))(event)}
        >
          {problem === null ? null : (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          )}
          <Field id="storefront-name" label={t(m.form.name)}>
            <Input id="storefront-name" maxLength={128} {...register('name', { required: true })} />
          </Field>
          {storefront === null ? (
            <Field id="storefront-key" label={t(m.form.key)} hint={t(m.form.keyHint)}>
              <Input
                id="storefront-key"
                className="num"
                maxLength={48}
                {...register('key', { required: true, pattern: /^\s*[a-z][a-z0-9_-]{1,47}\s*$/ })}
                aria-invalid={formState.errors.key ? true : undefined}
              />
            </Field>
          ) : null}
          <div role="group" aria-label={t(m.form.channels)} className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t(m.form.channels)}</span>
            {context.channels.map((channel) => (
              <span key={channel.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  id={`storefront-channel-${channel.id}`}
                  checked={channels.includes(channel.id)}
                  onCheckedChange={(checked) => {
                    setValue(
                      'channels',
                      checked
                        ? [...channels, channel.id]
                        : channels.filter((id) => id !== channel.id),
                      { shouldDirty: true },
                    );
                  }}
                />
                <label htmlFor={`storefront-channel-${channel.id}`}>{channel.name}</label>
              </span>
            ))}
            <p className="text-muted-fg text-xs">{t(m.form.channelsHint)}</p>
          </div>
          <Field
            id="storefront-preview"
            label={t(m.form.preview)}
            hint={t(m.form.previewHint, {
              token: '{token}',
              path: '{path}',
              example: EXAMPLE,
            })}
          >
            <Input id="storefront-preview" className="num" {...register('preview')} />
          </Field>
        </form>
      </EntitySurface>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(next) => {
          if (!next) setConfirm(null);
        }}
        title={
          deleting
            ? t(m.form.deleteTitle, { name: storefront?.name ?? '' })
            : t(m.form.channelsTitle)
        }
        body={t(deleting ? m.form.deleteBody : m.form.channelsBody, {
          count: confirm?.layouts ?? 0,
        })}
        confirmLabel={t(deleting ? m.form.delete : m.form.channelsConfirm)}
        destructive
        onConfirm={() => {
          if (deleting) void remove(true);
          else void handleSubmit((values) => write(values, true))();
        }}
      />
    </>
  );
}
