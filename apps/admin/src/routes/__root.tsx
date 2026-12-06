import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import type { RouterContext } from '../app/router-context';
import { StepUpHost } from '../features/security';

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Root,
});

function Root() {
  const { api } = Route.useRouteContext();
  return (
    <>
      <Outlet />
      <StepUpHost api={api} />
    </>
  );
}
