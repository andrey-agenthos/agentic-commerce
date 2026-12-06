import { ApiRequestError, callOperation } from '@commerce/api-client';
import { tagCreate } from '@commerce/contracts';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, inputClass } from '../../../shared/ui';
import { tagsMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = { name: string; slug: string; is_public: boolean };

export function TagCreatePage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: { name: '', slug: '', is_public: false },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const created = await callOperation({ ...api, environmentId }, tagCreate, {
        name: values.name.trim(),
        is_public: values.is_public,
        ...(values.slug.trim() === '' ? {} : { slug: values.slug.trim() }),
      });
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/tags/$tagId',
        params: { ...params, tagId: created.id },
      });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  });

  return (
    <>
      <PageHeader title={t(m.createTitle)} />
      <form
        className="flex max-w-xl flex-col gap-4 p-6"
        onSubmit={(event) => {
          void submit(event);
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
            {...register('name', { required: t(m.form.required) })}
          />
          {formState.errors.name ? (
            <p role="alert" className="text-bad-fg text-xs">
              {formState.errors.name.message}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="tag-slug" className="text-sm font-medium">
            {t(m.form.slug)}
          </label>
          <input id="tag-slug" type="text" className={inputClass} {...register('slug')} />
          <p className="text-muted-fg text-xs">{t(m.form.slugHint)}</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" {...register('is_public')} />
          {t(m.form.public)}
        </label>
        <div>
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {t(formState.isSubmitting ? m.form.saving : m.form.save)}
          </Button>
        </div>
      </form>
    </>
  );
}
