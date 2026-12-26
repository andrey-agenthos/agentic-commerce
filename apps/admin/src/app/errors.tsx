import { ApiRequestError } from '@commerce/api-client';
import { Navigate, useRouter, useRouterState } from '@tanstack/react-router';
import { ForbiddenError } from '../features/dashboard';
import { shellMessages } from './messages';
import { useT } from '../shared/i18n';
import { ForbiddenPage } from './pages/forbidden-page';
import { MaintenancePage } from './pages/maintenance-page';
import { NotFoundPage } from './pages/not-found-page';
import { ServerErrorPage } from './pages/server-error-page';

type RouteErrorProps = { error: unknown };

/** The router's default error component: one place that maps a failure to its page (FE-47). */
export function RouteError({ error }: RouteErrorProps) {
  const router = useRouter();
  const t = useT();
  const { href, pathname } = useRouterState({
    select: (state) => ({ href: state.location.href, pathname: state.location.pathname }),
    structuralSharing: true,
  });
  // No session: sign in, then come back to this page.
  // The failed page stays mounted while the router moves to /sign-in; do not redirect from there.
  if (error instanceof ApiRequestError && error.status === 401 && pathname !== '/sign-in') {
    return <Navigate to="/sign-in" search={{ redirect: href }} replace />;
  }
  if (error instanceof ForbiddenError) {
    return <ForbiddenPage permission={error.permission} section={t(error.section)} />;
  }
  if (error instanceof ApiRequestError && error.code === 'PERMISSION_DENIED') {
    return <ForbiddenPage permission={null} section={t(shellMessages.organization)} />;
  }
  if (error instanceof ApiRequestError && error.code === 'ENVIRONMENT_UNAVAILABLE') {
    return <MaintenancePage status={statusOf(error)} />;
  }
  // A link to something deleted since, or an address with a mistyped id.
  if (error instanceof ApiRequestError && error.status === 404) return <NotFoundPage />;
  return (
    <ServerErrorPage
      requestId={error instanceof ApiRequestError ? error.requestId : null}
      onRetry={() => void router.invalidate()}
    />
  );
}

function statusOf(error: ApiRequestError): string {
  const details = error.body?.errors[0]?.details;
  const status =
    details && typeof details === 'object' ? (details as { status?: unknown }).status : null;
  return typeof status === 'string' ? status : 'unavailable';
}
