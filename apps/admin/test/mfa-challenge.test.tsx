import { QueryClient } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import { createAppRouter } from '../src/app/router';
import { csrfStore } from '../src/shared/session/csrf';
import { TARGETS } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const CHALLENGE = {
  status: 'mfa_required',
  mfa_token: 'mfa_tok',
  mfa_token_expires_at: '2030-01-01T00:00:00.000Z',
  factors: [{ id: 'fac_1', type: 'totp', name: 'Phone' }],
  default_factor_id: 'fac_1',
  recovery_code_available: true,
};
const SIGNED_IN = {
  status: 'signed_in',
  session_id: 'ses_1',
  session_expires_at: '2030-01-01T00:00:00.000Z',
  csrf_token: 'csrf_from_mfa',
};

// A finished sign-in navigates on to the dashboard. Each test waits until its router has settled,
// or the router's last update lands after the test environment is gone ("window is not defined").
const routers: ReturnType<typeof createAppRouter>[] = [];
afterEach(async () => {
  await waitFor(() => {
    for (const router of routers) {
      expect(router.state.status).toBe('idle');
      expect(router.state.isLoading).toBe(false);
    }
  });
  routers.length = 0;
});

/** An API whose password sign-in asks for a second factor; `verify` decides each attempt. */
function renderChallenge(verify: (body: Record<string, unknown>) => Response) {
  let signedIn = false;
  const verifyBodies: Record<string, unknown>[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const body = (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as Record<
      string,
      unknown
    >;
    if (url.includes('/auth/sign-in')) return Promise.resolve(json(200, CHALLENGE));
    if (url.includes('/auth/mfa')) {
      verifyBodies.push(body);
      const response = verify(body);
      if (response.ok) signedIn = true;
      return Promise.resolve(response);
    }
    if (url.startsWith('/org/api/dashboard/switch-targets'))
      return Promise.resolve(
        signedIn
          ? json(200, TARGETS)
          : json(401, { errors: [{ code: 'UNAUTHENTICATED', message: 'x' }], request_id: 'r' }),
      );
    return Promise.resolve(
      json(404, { errors: [{ code: 'NOT_FOUND', message: 'x' }], request_id: 'r' }),
    );
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter({
    queryClient,
    api: { baseUrl: '', fetch: fetchFn },
    history: createMemoryHistory({ initialEntries: ['/sign-in'] }),
  });
  routers.push(router);
  render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { router, verifyBodies };
}

async function signInToChallenge(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Email'), 'ana@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse battery');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Two-step verification' });
}

describe('sign-in second factor', () => {
  it('asks for the authenticator code and finishes the sign-in with it', async () => {
    const user = userEvent.setup();
    csrfStore.set(undefined);
    const { router, verifyBodies } = renderChallenge(() => json(200, SIGNED_IN));
    await signInToChallenge(user);

    await user.type(screen.getByLabelText('Verification code'), '123456');
    // The sixth digit submits; no button press needed.
    await waitFor(() => {
      expect(router.state.location.pathname).not.toBe('/sign-in');
    });
    expect(verifyBodies).toEqual([{ mfa_token: 'mfa_tok', method: 'totp', code: '123456' }]);
    expect(csrfStore.get()).toBe('csrf_from_mfa');
  });

  it('says how many attempts are left after a wrong code', async () => {
    const user = userEvent.setup();
    renderChallenge(() =>
      json(401, {
        errors: [{ code: 'MFA_INVALID_CODE', message: 'x', details: { attempts_left: 3 } }],
        request_id: 'r',
      }),
    );
    await signInToChallenge(user);
    await user.type(screen.getByLabelText('Verification code'), '000000');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "That code didn't work. 3 attempts left.",
    );
  });

  it('switches to a recovery code and sends it as one', async () => {
    const user = userEvent.setup();
    const { verifyBodies } = renderChallenge(() =>
      json(200, { ...SIGNED_IN, recovery_codes_remaining: 4 }),
    );
    await signInToChallenge(user);
    await user.click(screen.getByRole('button', { name: 'Try another method' }));
    await user.click(screen.getByRole('button', { name: 'Use a recovery code' }));
    await user.type(screen.getByLabelText('Recovery code'), 'abcde-12345');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByRole('status')).toHaveTextContent('You have 4 recovery codes left');
    expect(verifyBodies[0]).toEqual({
      mfa_token: 'mfa_tok',
      method: 'recovery_code',
      code: 'abcde-12345',
    });
  });

  it('offers a way back when the sign-in attempt expired', async () => {
    const user = userEvent.setup();
    renderChallenge(() =>
      json(410, { errors: [{ code: 'TOKEN_EXPIRED', message: 'x' }], request_id: 'r' }),
    );
    await signInToChallenge(user);
    await user.type(screen.getByLabelText('Verification code'), '123456');
    expect(
      await screen.findByText('This sign-in attempt expired. Start again.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
