import { ApiRequestError, callOperation } from '@commerce/api-client';
import { brandDelete, brandUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, PageHeader, inputClass } from '../../../shared/ui';
import { brandQuery } from '../api/queries';
import { brandsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/brands/$brandId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = {
  name: string;
  slug: string;
  website_url: string;
  country_of_origin: string;
  is_visible: boolean;
  is_featured: boolean;
};

export function BrandPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { brandId } = route.useParams();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: brand } = useSuspenseQuery(brandQuery(api, environmentId, brandId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'brands:write');
  const canDelete = can(dashboard.permissions, 'brands:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [inUse, setInUse] = useState(false);
  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: {
      name: brand.name,
      slug: brand.slug,
      website_url: brand.website_url ?? '',
      country_of_origin: brand.country_of_origin ?? '',
      is_visible: brand.is_visible,
      is_featured: brand.is_featured,
    },
  });

  const save = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation(client, brandUpdate, {
        id: brand.id,
        expected_version: brand.version,
        name: values.name.trim(),
        slug: values.slug.trim(),
        website_url: values.website_url.trim() === '' ? null : values.website_url.trim(),
        country_of_origin:
          values.country_of_origin.trim() === '' ? null : values.country_of_origin.trim(),
        is_visible: values.is_visible,
        is_featured: values.is_featured,
      });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  });

  const remove = async (force: boolean) => {
    try {
      await callOperation(client, brandDelete, { id: brand.id, ...(force ? { force: true } : {}) });
      await queryClient.invalidateQueries();
      await router.navigate({ to: '/$orgSlug/$storeSlug/$envSlug/brands', params, search: {} });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'DEPENDENCY') setInUse(true);
      else {
        setConfirming(false);
        setProblem(t(m.detail.deleteFailed));
      }
    }
  };

  return (
    <>
      <PageHeader
        title={brand.name}
        actions={
          canDelete ? (
            <Button
              variant="secondary"
              onClick={() => {
                setInUse(false);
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
        {brand.warnings.length > 0 ? (
          <p role="status" className="text-warn-fg text-sm">
            {t(m.detail.warningGpsr)}
          </p>
        ) : null}
        <div className="flex flex-col gap-1">
          <label htmlFor="brand-name" className="text-sm font-medium">
            {t(m.form.name)}
          </label>
          <input
            id="brand-name"
            type="text"
            className={inputClass}
            disabled={!canWrite}
            {...register('name', { required: true })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="brand-slug" className="text-sm font-medium">
            {t(m.form.slug)}
          </label>
          <input
            id="brand-slug"
            type="text"
            className={inputClass}
            disabled={!canWrite}
            {...register('slug', { required: true })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="brand-website" className="text-sm font-medium">
            {t(m.form.website)}
          </label>
          <input
            id="brand-website"
            type="url"
            className={inputClass}
            disabled={!canWrite}
            {...register('website_url')}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="brand-country" className="text-sm font-medium">
            {t(m.form.country)}
          </label>
          <input
            id="brand-country"
            type="text"
            maxLength={2}
            className={inputClass}
            disabled={!canWrite}
            {...register('country_of_origin')}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" disabled={!canWrite} {...register('is_visible')} />
          {t(m.form.visible)}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" disabled={!canWrite} {...register('is_featured')} />
          {t(m.form.featured)}
        </label>
        <p className="text-muted-fg num text-xs">
          {t(m.detail.products, { count: format.number(brand.product_count) })}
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
        description={inUse ? t(m.detail.inUse) : t(m.detail.deleteBody)}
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
              void remove(inUse);
            }}
          >
            {t(inUse ? m.detail.forceDelete : m.detail.confirmDelete)}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
