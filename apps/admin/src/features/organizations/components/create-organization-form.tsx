import { ApiRequestError } from '@commerce/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Input, inputClass } from '../../../shared/ui';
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
      <h1 className="text-base font-semibold">{t(messages.title)}</h1>
      <p className="text-muted-fg text-sm">{t(messages.intro)}</p>
      <label className="flex flex-col gap-1 text-sm">
        {t(messages.name)}
        <Input
          required
          minLength={2}
          maxLength={80}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(messages.slug)}
        <Input
          maxLength={48}
          value={slug}
          onChange={(event) => {
            setSlug(event.target.value);
          }}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(messages.region)}
        <select
          value={region}
          onChange={(event) => {
            setRegion(event.target.value);
          }}
          className={inputClass}
        >
          <option value="eu-central">{t(messages.regionEu)}</option>
          <option value="us-east">{t(messages.regionUs)}</option>
        </select>
      </label>
      {mutation.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(messages.failed, { reason })}
        </p>
      ) : null}
      <Button type="submit" variant="primary" disabled={mutation.isPending}>
        {t(mutation.isPending ? messages.submitting : messages.submit)}
      </Button>
    </form>
  );
}
