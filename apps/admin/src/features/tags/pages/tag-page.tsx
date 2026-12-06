import { ApiRequestError, callOperation } from '@commerce/api-client';
import { tagDelete, tagUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, PageHeader, inputClass } from '../../../shared/ui';
import { tagQuery } from '../api/queries';
import { tagsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/tags/$tagId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = { name: string; slug: string; is_public: boolean };

export function TagPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { tagId } = route.useParams();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: tag } = useSuspenseQuery(tagQuery(api, environmentId, tagId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'tags:write');
  const canDelete = can(dashboard.permissions, 'tags:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: { name: tag.name, slug: tag.slug, is_public: tag.is_public },
  });

  const save = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation(client, tagUpdate, {
        id: tag.id,
        expected_version: tag.version,
        name: values.name.trim(),
        slug: values.slug.trim(),
        is_public: values.is_public,
      });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  });

  const remove = async () => {
    try {
      await callOperation(client, tagDelete, { id: tag.id });
      await queryClient.invalidateQueries();
      await router.navigate({ to: '/$orgSlug/$storeSlug/$envSlug/tags', params, search: {} });
    } catch {
      setConfirming(false);
      setProblem(t(m.detail.deleteFailed));
    }
  };

  return (
    <>
      <PageHeader
        title={tag.name}
        actions={
          canDelete ? (
            <Button
              variant="secondary"
              onClick={() => {
                setConfirming(true);
              }}
            >
              {t(m.detail.delete)}
            </Button>
          ) : null
        }
      />
      <form
        className="flex max-w-xl flex-col gap-4 p-6"
        onSubmit={(event) => {
          void save(event);
        }}
      >
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <div className="flex flex-col gap-1">
          <label htmlFor="tag-name" className="text-sm font-medium">
            {t(m.form.name)}
          </label>
          <input
            id="tag-name"
            type="text"
            className={inputClass}
            disabled={!canWrite}
            {...register('name', { required: true })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="tag-slug" className="text-sm font-medium">
            {t(m.form.slug)}
          </label>
          <input
            id="tag-slug"
            type="text"
            className={inputClass}
            disabled={!canWrite}
            {...register('slug', { required: true })}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" disabled={!canWrite} {...register('is_public')} />
          {t(m.form.public)}
        </label>
        <p className="text-muted-fg num text-xs">
          {t(m.detail.products, { count: format.number(tag.product_count) })}
        </p>
        {canWrite ? (
          <div>
            <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
              {t(formState.isSubmitting ? m.form.saving : m.form.save)}
            </Button>
          </div>
        ) : null}
      </form>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.detail.deleteTitle)}
        description={t(m.detail.deleteBody)}
      >
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setConfirming(false);
            }}
          >
            {t(m.detail.cancel)}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void remove();
            }}
          >
            {t(m.detail.confirmDelete)}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
