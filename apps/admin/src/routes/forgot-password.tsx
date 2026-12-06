import { createFileRoute } from '@tanstack/react-router';
import { ForgotPasswordPage } from '../features/auth';

export const Route = createFileRoute('/forgot-password')({ component: ForgotRoute });

function ForgotRoute() {
  const { api } = Route.useRouteContext();
  return <ForgotPasswordPage api={api} />;
}
