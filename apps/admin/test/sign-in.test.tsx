import { QueryClient } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import { createAppRouter } from '../src/app/router';
import { TARGETS } from './dashboard-fixture';

const error = (status: number, code: string) =>
  new Response(
    JSON.stringify({
      errors: [{ code, message: code, message_key: `errors.${code}` }],
      request_id: 'req_test',
      documentation_url: 'https://docs.test',
    }),
    { status },
  );

/** An API with one account; the session exists only after `auth.sign_in_password` succeeded. */
function renderSignedOut(initialPath: string) {
  let signedIn = false;
  const bodies: unknown[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('/org/api/auth/sign-in')) {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        password: string;
      };
      bodies.push(body);
      if (body.password !== 'correct horse battery')
        return Promise.resolve(error(401, 'UNAUTHENTICATED'));
      signedIn = true;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: 'signed_in',
            session_id: 'ses_1',
            session_expires_at: '2030-01-01T00:00:00.000Z',
            csrf_token: 'csrf',
          }),
        ),
      );
    }
    if (url.startsWith('/org/api/dashboard/switch-targets')) {
      return Promise.resolve(
        signedIn ? new Response(JSON.stringify(TARGETS)) : error(401, 'UNAUTHENTICATED'),
      );
    }
    return Promise.resolve(error(404, 'NOT_FOUND'));
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter({
    queryClient,
    api: { baseUrl: '', fetch: fetchFn },
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { router, bodies };
}

describe('sign-in', () => {
  it('sends a signed-out visitor to the sign-in page and back after signing in', async () => {
    const user = userEvent.setup();
    const { router } = renderSignedOut('/demo/webshop/production/orders');
    await screen.findByRole('heading', { name: 'Sign in' });
    expect(router.state.location.pathname).toBe('/sign-in');

    await user.type(screen.getByLabelText('Email'), 'ana@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(router.state.location.pathname).not.toBe('/sign-in');
    });
  });

  it('says the credentials are wrong without leaving the page', async () => {
    const user = userEvent.setup();
    const { router } = renderSignedOut('/sign-in');
    await user.type(await screen.findByLabelText('Email'), 'ana@example.com');
    await user.type(screen.getByLabelText('Password'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The email or password is not correct.',
    );
    expect(router.state.location.pathname).toBe('/sign-in');
  });

  it('does not send an empty form', async () => {
    const user = userEvent.setup();
    const { bodies } = renderSignedOut('/sign-in');
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findAllByText('Enter a value.')).toHaveLength(2);
    expect(bodies).toHaveLength(0);
  });

  it('ignores a redirect to another origin', async () => {
    renderSignedOut('/sign-in?redirect=//evil.example');
    await screen.findByRole('heading', { name: 'Sign in' });
  });
});
