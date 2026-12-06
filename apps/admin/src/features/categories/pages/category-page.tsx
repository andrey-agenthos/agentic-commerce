import { ApiRequestError, callOperation } from '@commerce/api-client';
import { categoryDelete, categoryUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, PageHeader, inputClass } from '../../../shared/ui';
import { categoryQuery } from '../api/queries';
import { categoryMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/categories/$categoryId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = { name: string; slug: string; is_visible: boolean };

export function CategoryPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { categoryId } = route.useParams();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: category } = useSuspenseQuery(categoryQuery(api, environmentId, categoryId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'categories:write');
  const canDelete = can(dashboard.permissions, 'categories:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: { name: category.name, slug: category.slug, is_visible: category.is_visible },
  });

  const save = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation(client, categoryUpdate, {
        id: category.id,
        expected_version: category.version,
        name: values.name.trim(),
        slug: values.slug.trim(),
        is_visible: values.is_visible,
      });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  });

  const remove = async () => {
    try {
      await callOperation(client, categoryDelete, { id: category.id });
      await queryClient.invalidateQueries();
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/categories',
        params,
        search: {},
      });
    } catch {
      setConfirming(false);
      setProblem(t(m.detail.deleteFailed));
    }
  };

  return (
    <>
      <PageHeader
        title={category.name}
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
          <label htmlFor="category-name" className="text-sm font-medium">
            {t(m.form.name)}
          </label>
          <input
            id="category-name"
            type="text"
            className={inputClass}
            disabled={!canWrite}
            {...register('name', { required: true })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="category-slug" className="text-sm font-medium">
            {t(m.form.slug)}
          </label>
          <input
            id="category-slug"
            type="text"
            className={inputClass}
            disabled={!canWrite}
            {...register('slug', { required: true })}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" disabled={!canWrite} {...register('is_visible')} />
          {t(m.form.visible)}
        </label>
        <dl className="text-muted-fg grid grid-cols-[auto_1fr] gap-x-4 text-xs">
          <dt>{t(m.detail.path)}</dt>
          <dd className="num">{category.slug_path}</dd>
          <dt>{t(m.columns.products)}</dt>
          <dd className="num">
            {t(m.detail.products, {
              direct: format.number(category.product_count_direct),
              total: format.number(category.product_count_total),
            })}
          </dd>
        </dl>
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
