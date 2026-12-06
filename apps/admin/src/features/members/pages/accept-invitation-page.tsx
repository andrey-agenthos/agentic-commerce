import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, getRouteApi, useRouter } from '@tanstack/react-router';
import { useFormat, useT } from '../../../shared/i18n';
import { OrgError, errorCode } from '../../../shared/org-access';
import { Button, ErrorPanel } from '../../../shared/ui';
import { acceptInvitation, declineInvitation, invitationPreviewQuery } from '../api/queries';
import { PublicCard } from '../components/public-card';
import { memberMessages } from '../messages';

const route = getRouteApi('/invitations/accept');
const messages = memberMessages.accept;

/** `/invitations/accept?token=…` (F02 12.18): who invited you, to what, Accept or Decline. */
export function AcceptInvitationPage() {
  const { token } = route.useSearch();
  const t = useT();
  if (!token) {
    return (
      <PublicCard title={t(messages.title)}>
        <p role="alert" className="text-sm">
          {t(messages.noToken)}
        </p>
      </PublicCard>
    );
  }
  return <Invitation token={token} />;
}

function Invitation({ token }: { token: string }) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const api = router.options.context.api;
  const preview = useQuery(invitationPreviewQuery(api, token));
  const accept = useMutation({ mutationFn: () => acceptInvitation(api, token) });
  const decline = useMutation({ mutationFn: () => declineInvitation(api, token) });
  if (preview.isPending) {
    return (
      <PublicCard title={t(messages.title)}>
        <p role="status" className="text-muted-fg text-sm">
          {t(messages.loading)}
        </p>
      </PublicCard>
    );
  }
  if (preview.isError) {
    return (
      <PublicCard title={t(messages.title)}>
        {errorCode(preview.error) !== null ? (
          <OrgError error={preview.error} />
        ) : (
          <ErrorPanel error={preview.error} />
        )}
      </PublicCard>
    );
  }

  const info = preview.data;
  const inviter = info.inviter.name;
  const organization = info.organization.name;
  const headline = inviter
    ? t(messages.headline, { inviter, organization })
    : t(messages.headlineAnonymous, { organization });

  if (accept.isSuccess) {
    const done = accept.data;
    return (
      <PublicCard title={headline}>
        <p role="status" className="text-sm">
          {t(messages.accepted, { organization: done.organization.name })}
        </p>
        {done.dropped_assignments.length > 0 ? (
          <div className="text-sm">
            <p>{t(messages.dropped)}</p>
            <ul className="list-disc pl-5">
              {done.dropped_assignments.map((assignment, index) => (
                <li key={`${assignment.role_id}-${String(index)}`}>
                  {t(messages.droppedItem, {
                    role: assignment.role_id,
                    scope: assignment.scope_type,
                  })}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <Button asChild variant="primary">
          <Link to="/o/$orgSlug" params={{ orgSlug: done.organization.slug }}>
            {t(messages.open, { organization: done.organization.name })}
          </Link>
        </Button>
      </PublicCard>
    );
  }
  if (decline.isSuccess) {
    return (
      <PublicCard title={headline}>
        <p role="status" className="text-sm">
          {t(messages.declined)}
        </p>
      </PublicCard>
    );
  }

  const usable = info.status === 'pending';
  const unauthenticated = errorCode(accept.error) === 'UNAUTHENTICATED';
  return (
    <PublicCard title={headline}>
      <dl className="text-muted-fg flex flex-col gap-0.5 text-sm">
        <dd>{t(messages.sentTo, { email: info.email_masked })}</dd>
        {info.assignments_summary.org_role_name ? (
          <dd>{t(messages.role, { role: info.assignments_summary.org_role_name })}</dd>
        ) : null}
        {info.assignments_summary.store_access_count > 0 ? (
          <dd>{t(messages.storeAccess, { count: info.assignments_summary.store_access_count })}</dd>
        ) : null}
        <dd>{t(messages.expires, { date: format.date(info.expires_at) })}</dd>
      </dl>
      {!usable ? (
        <p role="alert" className="text-sm">
          {inviter ? t(messages.statusNote, { inviter }) : t(messages.statusNoteAnonymous)}
        </p>
      ) : info.requires_sso ? (
        <p role="alert" className="text-sm">
          {t(messages.ssoRequired)}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {accept.isError && !unauthenticated ? <OrgError error={accept.error} /> : null}
          {unauthenticated ? (
            <Button asChild variant="primary">
              <Link
                to="/sign-in"
                search={{ redirect: `/invitations/accept?token=${encodeURIComponent(token)}` }}
              >
                {t(info.user_exists ? messages.signInToAccept : messages.createAccount)}
              </Link>
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={accept.isPending}
              onClick={() => {
                accept.mutate();
              }}
            >
              {t(messages.accept)}
            </Button>
          )}
          <Button
            variant="ghost"
            disabled={decline.isPending}
            onClick={() => {
              decline.mutate();
            }}
          >
            {t(messages.decline)}
          </Button>
          {decline.isError ? <OrgError error={decline.error} /> : null}
        </div>
      )}
    </PublicCard>
  );
}
