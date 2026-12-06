import { useMutation } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { OrgError, errorCode } from '../../../shared/org-access';
import { Button } from '../../../shared/ui';
import { acceptOwnership } from '../api/queries';
import { PublicCard } from '../components/public-card';
import { memberMessages } from '../messages';

const route = getRouteApi('/ownership/accept');
const messages = memberMessages.ownership;

/** `/ownership/accept?token=…` (F02 12.19): the target of an ownership transfer accepts it. */
export function AcceptOwnershipPage() {
  const t = useT();
  const { token } = route.useSearch();
  const api = useRouter().options.context.api;
  const mutation = useMutation({ mutationFn: () => acceptOwnership(api, token ?? '') });
  const unauthenticated = errorCode(mutation.error) === 'UNAUTHENTICATED';

  if (!token) {
    return (
      <PublicCard title={t(messages.title)}>
        <p role="alert" className="text-sm">
          {t(messages.noToken)}
        </p>
      </PublicCard>
    );
  }
  if (mutation.isSuccess) {
    return (
      <PublicCard title={t(messages.title)}>
        <p role="status" className="text-sm">
          {t(messages.done, { organization: mutation.data.name })}
        </p>
        <Button asChild variant="primary">
          <Link to="/o/$orgSlug" params={{ orgSlug: mutation.data.slug }}>
            {t(messages.open, { organization: mutation.data.name })}
          </Link>
        </Button>
      </PublicCard>
    );
  }
  return (
    <PublicCard title={t(messages.title)}>
      <p className="text-sm">{t(messages.body)}</p>
      {mutation.isError && !unauthenticated ? <OrgError error={mutation.error} /> : null}
      {unauthenticated ? (
        <Button asChild variant="primary">
          <Link
            to="/sign-in"
            search={{ redirect: `/ownership/accept?token=${encodeURIComponent(token)}` }}
          >
            {t(messages.signIn)}
          </Link>
        </Button>
      ) : (
        <Button
          variant="primary"
          disabled={mutation.isPending}
          onClick={() => {
            mutation.mutate();
          }}
        >
          {t(messages.accept)}
        </Button>
      )}
    </PublicCard>
  );
}
