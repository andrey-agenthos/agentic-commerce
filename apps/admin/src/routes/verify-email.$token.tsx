import { createFileRoute } from '@tanstack/react-router';
import { VerifyEmailPage } from '../features/auth';

export const Route = createFileRoute('/verify-email/$token')({ component: VerifyRoute });

function VerifyRoute() {
  const { api } = Route.useRouteContext();
  const { token } = Route.useParams();
  return <VerifyEmailPage api={api} token={token} />;
}
