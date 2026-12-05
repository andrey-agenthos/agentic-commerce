import { ApiRequestError } from '@commerce/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useT } from '../../../shared/i18n';
import { createOrganization } from '../api/queries';
import { organizationMessages } from '../messages';

/** The onboarding form (F02 12.1): name, optional address, data region. */
export function CreateOrganizationForm() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const api = router.options.context.api;
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [region, setRegion] = useState('eu-central');
  const messages = organizationMessages.create;

  const mutation = useMutation({
    mutationFn: () =>
      createOrganization(api, queryClient, {
        name,
        default_region_code: region,
        ...(slug.trim() === '' ? {} : { slug: slug.trim() }),
      }),
    onSuccess: (organization) => {
      void router.navigate({ to: '/o/$orgSlug', params: { orgSlug: organization.slug } });
    },
  });

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    mutation.mutate();
  };
  const reason =
    mutation.error instanceof ApiRequestError
      ? (mutation.error.body?.errors[0]?.message ?? '')
      : '';

  return (
    <form onSubmit={submit} className="mx-auto flex max-w-md flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t(messages.title)}</h1>
      <p className="text-muted-fg text-sm">{t(messages.intro)}</p>
      <label className="flex flex-col gap-1 text-sm">
        {t(messages.name)}
        <input
          required
          minLength={2}
          maxLength={80}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
          className="border-border rounded-md border px-2 py-1"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(messages.slug)}
        <input
          maxLength={48}
          value={slug}
          onChange={(event) => {
            setSlug(event.target.value);
          }}
          className="border-border rounded-md border px-2 py-1"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(messages.region)}
        <select
          value={region}
          onChange={(event) => {
            setRegion(event.target.value);
          }}
          className="border-border rounded-md border px-2 py-1"
        >
          <option value="eu-central">{t(messages.regionEu)}</option>
          <option value="us-east">{t(messages.regionUs)}</option>
        </select>
      </label>
      {mutation.isError ? (
        <p role="alert" className="text-sm text-red-600">
          {t(messages.failed, { reason })}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={mutation.isPending}
        className="bg-accent text-accent-fg rounded-md px-3 py-2 text-sm font-medium"
      >
        {t(mutation.isPending ? messages.submitting : messages.submit)}
      </button>
    </form>
  );
}
