import { ApiRequestError, callOperation } from '@commerce/api-client';
import { customerCreate } from '@commerce/contracts';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, inputClass } from '../../../shared/ui';
import { customersMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = {
  email: string;
  first_name: string;
  last_name: string;
  phone: string;
  company_name: string;
  vat_id: string;
  tags: string;
  note: string;
};

const optional = (value: string) => (value.trim() === '' ? undefined : value.trim());

export function CustomerCreatePage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: {
      email: '',
      first_name: '',
      last_name: '',
      phone: '',
      company_name: '',
      vat_id: '',
      tags: '',
      note: '',
    },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const tags = values.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag !== '');
      const created = await callOperation({ ...api, environmentId }, customerCreate, {
        email: values.email.trim(),
        first_name: optional(values.first_name),
        last_name: optional(values.last_name),
        phone: optional(values.phone),
        company_name: optional(values.company_name),
        vat_id: optional(values.vat_id),
        note: optional(values.note),
        ...(tags.length > 0 ? { tags } : {}),
      });
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/customers/$customerId',
        params: { ...params, customerId: created.id },
        search: {},
      });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  });

  const field = (id: keyof Values, label: string, type = 'text') => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`customer-${id}`} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={`customer-${id}`}
        type={type}
        className={inputClass}
        {...register(id, id === 'email' ? { required: t(m.form.emailRequired) } : {})}
      />
      {formState.errors[id] ? (
        <p role="alert" className="text-bad-fg text-xs">
          {formState.errors[id].message}
        </p>
      ) : null}
    </div>
  );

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
        {field('email', t(m.form.email), 'email')}
        <div className="grid grid-cols-2 gap-4">
          {field('first_name', t(m.form.firstName))}
          {field('last_name', t(m.form.lastName))}
        </div>
        {field('phone', t(m.form.phone), 'tel')}
        <div className="grid grid-cols-2 gap-4">
          {field('company_name', t(m.form.company))}
          {field('vat_id', t(m.form.vatId))}
        </div>
        {field('tags', t(m.form.tags))}
        <div className="flex flex-col gap-1">
          <label htmlFor="customer-note" className="text-sm font-medium">
            {t(m.form.note)}
          </label>
          <textarea id="customer-note" rows={3} className={inputClass} {...register('note')} />
        </div>
        <div>
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {t(formState.isSubmitting ? m.form.saving : m.form.save)}
          </Button>
        </div>
      </form>
    </>
  );
}
