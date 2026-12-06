import { ApiRequestError, callOperation } from '@commerce/api-client';
import { collectionCreate } from '@commerce/contracts';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, inputClass } from '../../../shared/ui';
import { collectionsMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = { name: string; kind: 'manual' | 'smart' };

export function CollectionCreatePage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: { name: '', kind: 'manual' },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const created = await callOperation({ ...api, environmentId }, collectionCreate, {
        name: values.name.trim(),
        kind: values.kind,
        ...(values.kind === 'smart'
          ? {
              rule_match: 'all' as const,
              evaluation_scope: 'global' as const,
              rules: [
                {
                  field: 'on_sale' as const,
                  operator: 'eq' as const,
                  value: { bool: true },
                },
              ],
            }
          : {}),
      });
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/collections/$collectionId',
        params: { ...params, collectionId: created.id },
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
          <label htmlFor="collection-name" className="text-sm font-medium">
            {t(m.form.name)}
          </label>
          <input
            id="collection-name"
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
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t(m.form.kind)}</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" value="manual" {...register('kind')} />
            {t(m.form.kindManual)}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" value="smart" {...register('kind')} />
            {t(m.form.kindSmart)}
          </label>
        </fieldset>
        <div>
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {t(formState.isSubmitting ? m.form.saving : m.form.save)}
          </Button>
        </div>
      </form>
    </>
  );
}
