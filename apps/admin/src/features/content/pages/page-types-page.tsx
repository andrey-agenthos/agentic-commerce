import { ApiRequestError, callOperation, operationQueryOptions } from '@commerce/api-client';
import { pageTypeCreate, pageTypeGet, pageTypeUpdate, type PageType } from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { CheckboxField, Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { ListPage, type ListSearch } from '../../../shared/list';
import { Button, Dialog, Input } from '../../../shared/ui';
import { PageTypeAttributesDialog } from '../components/page-type-attributes';
import { contentMessages as m } from '../lib/messages';
import { pageTypesList } from '../lib/pages-list';
import { StarterDialog } from './starter-dialog';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/page-types/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = {
  name: string;
  slug: string;
  is_routable: boolean;
  url_prefix: string;
  is_hierarchical: boolean;
};

/** `/page-types`: content models (F21 §12.1), edited in a dialog. */
export function PageTypesPage() {
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const t = useT();
  const [starter, setStarter] = useState(false);
  const canInstall =
    can(context.permissions, 'page_types:write') && can(context.permissions, 'attributes:write');
  const openStarter = canInstall ? (
    <Button
      onClick={() => {
        setStarter(true);
      }}
    >
      {t(m.types.starter.open)}
    </Button>
  ) : null;
  const close = () => {
    void navigate({ search: (previous) => ({ ...previous, item: undefined }) });
  };
  return (
    <>
      <ListPage
        definition={pageTypesList}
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
        headerActions={openStarter}
        emptyActions={openStarter}
      />
      {starter ? (
        <StarterDialog
          onClose={() => {
            setStarter(false);
          }}
        />
      ) : null}
      {search.item === undefined ? null : (
        <PageTypeDialog
          key={search.item}
          target={search.item}
          canWrite={can(context.permissions, 'page_types:write')}
          canCreateAttributes={can(context.permissions, 'attributes:write')}
          onClose={close}
        />
      )}
    </>
  );
}

function PageTypeDialog({
  target,
  canWrite,
  canCreateAttributes,
  onClose,
}: {
  target: string;
  canWrite: boolean;
  canCreateAttributes: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const creating = target === 'new';
  const { data: type } = useQuery({
    ...operationQueryOptions({ ...api, environmentId }, pageTypeGet, { id: target }),
    enabled: !creating,
  });
  if (!creating && !type) return null;
  return (
    <PageTypeForm
      type={creating ? null : (type ?? null)}
      canWrite={canWrite}
      canCreateAttributes={canCreateAttributes}
      onClose={onClose}
    />
  );
}

function PageTypeForm({
  type,
  canWrite,
  canCreateAttributes,
  onClose,
}: {
  type: PageType | null;
  canWrite: boolean;
  canCreateAttributes: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [problem, setProblem] = useState<string | null>(null);
  const [attributes, setAttributes] = useState(false);
  const { register, handleSubmit, control, formState } = useForm<Values>({
    defaultValues: {
      name: type?.name ?? '',
      slug: type?.slug ?? '',
      is_routable: type?.is_routable ?? true,
      url_prefix: type?.url_prefix ?? '',
      is_hierarchical: type?.is_hierarchical ?? false,
    },
  });
  const routable = useWatch({ control, name: 'is_routable' });

  const save = handleSubmit(async (values) => {
    setProblem(null);
    const body = {
      name: values.name.trim(),
      is_routable: values.is_routable,
      ...(values.is_routable ? { url_prefix: values.url_prefix.trim() } : {}),
      is_hierarchical: values.is_hierarchical,
      nested_urls: values.is_hierarchical,
    };
    try {
      if (type === null) {
        await callOperation(client, pageTypeCreate, {
          ...body,
          ...(values.slug.trim() === '' ? {} : { slug: values.slug.trim() }),
        });
      } else {
        await callOperation(client, pageTypeUpdate, {
          id: type.id,
          expected_version: type.version,
          ...body,
          slug: values.slug.trim(),
        });
      }
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.types.form.failed));
    }
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={type === null ? t(m.types.create) : t(m.types.edit)}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          void save(event);
        }}
      >
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <Field id="page-type-name" label={t(m.types.form.name)}>
          <Input
            id="page-type-name"
            disabled={!canWrite}
            {...register('name', { required: true })}
          />
        </Field>
        <Field id="page-type-slug" label={t(m.types.form.slug)}>
          <Input id="page-type-slug" disabled={!canWrite} {...register('slug')} />
        </Field>
        <CheckboxField
          control={control}
          name="is_routable"
          label={t(m.types.form.routable)}
          disabled={!canWrite}
        />
        {routable ? (
          <Field
            id="page-type-prefix"
            label={t(m.types.form.prefix)}
            hint={t(m.types.form.prefixHint)}
          >
            <Input id="page-type-prefix" disabled={!canWrite} {...register('url_prefix')} />
          </Field>
        ) : null}
        <CheckboxField
          control={control}
          name="is_hierarchical"
          label={t(m.types.form.hierarchical)}
          disabled={!canWrite}
        />
        <div className="flex justify-end gap-2">
          {type ? (
            <Button
              type="button"
              className="mr-auto"
              onClick={() => {
                setAttributes(true);
              }}
            >
              {t(m.types.attributes.open, { count: type.attributes.length })}
            </Button>
          ) : null}
          <Button type="button" onClick={onClose}>
            {t(m.types.form.cancel)}
          </Button>
          {canWrite ? (
            <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
              {t(m.types.form.save)}
            </Button>
          ) : null}
        </div>
      </form>
      {type && attributes ? (
        <PageTypeAttributesDialog
          typeId={type.id}
          client={client}
          canWrite={canWrite}
          canCreate={canCreateAttributes}
          onClose={() => {
            setAttributes(false);
          }}
        />
      ) : null}
    </Dialog>
  );
}
