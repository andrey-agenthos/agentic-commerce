import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { meRemovePassword } from '@commerce/contracts';
import { QueryClient } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import { StepUpHost, withStepUp } from '../src/features/security';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const stepUpRequired = () =>
  json(403, {
    errors: [{ code: 'STEP_UP_REQUIRED', message: 'Confirm.', details: { methods: ['password'] } }],
    request_id: 'req_1',
  });

/** An API where the protected operation succeeds only after `me.step_up` did. */
function setup() {
  let confirmed = false;
  const calls: { url: string; body: unknown }[] = [];
  const stub = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (url.endsWith('/me/step-up-options'))
      return Promise.resolve(json(200, { methods: ['password'] }));
    if (url.endsWith('/me/step-up')) {
      confirmed = true;
      return Promise.resolve(json(200, { reauthenticated_at: '2030-01-01T00:00:00.000Z', aal: 1 }));
    }
    return Promise.resolve(confirmed ? json(200, { ok: true }) : stepUpRequired());
  };
  const api: ApiClientOptions = { baseUrl: '', fetch: withStepUp(stub) };
  render(
    <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StepUpHost api={api} />
    </Providers>,
  );
  return { api, calls };
}

describe('step-up dialog', () => {
  it('asks the user to confirm, then sends the original request again', async () => {
    const user = userEvent.setup();
    const { api, calls } = setup();
    const result = callOperation(api, meRemovePassword, {});

    expect(await screen.findByRole('dialog', { name: "Confirm it's you" })).toBeInTheDocument();
    await user.type(await screen.findByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await expect(result).resolves.toEqual({ ok: true });
    const stepUp = calls.find((call) => call.url.endsWith('/me/step-up'));
    expect(stepUp?.body).toEqual({ method: 'password', password: 'correct horse battery' });
    const protectedCalls = calls.filter((call) => !call.url.includes('/me/step-up'));
    expect(protectedCalls).toHaveLength(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('returns the original refusal when the dialog is dismissed', async () => {
    const user = userEvent.setup();
    const { api, calls } = setup();
    // Observe the outcome from the start: the refusal arrives while the test is still clicking.
    const outcome = callOperation(api, meRemovePassword, {}).then(
      () => null,
      (error: unknown) => error,
    );
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Close' }));

    const error = await outcome;
    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).code).toBe('STEP_UP_REQUIRED');
    expect(calls.filter((call) => !call.url.includes('/me/step-up'))).toHaveLength(1);
  });

  it('keeps the dialog open and says so when the proof is wrong', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    const stub = (input: string | URL | Request): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push(url);
      if (url.endsWith('/me/step-up-options'))
        return Promise.resolve(json(200, { methods: ['password'] }));
      if (url.endsWith('/me/step-up'))
        return Promise.resolve(
          json(401, { errors: [{ code: 'INVALID_CREDENTIALS', message: 'x' }], request_id: 'r' }),
        );
      return Promise.resolve(stepUpRequired());
    };
    const api: ApiClientOptions = { baseUrl: '', fetch: withStepUp(stub) };
    render(
      <Providers queryClient={new QueryClient()}>
        <StepUpHost api={api} />
      </Providers>,
    );
    void callOperation(api, meRemovePassword, {}).catch(() => undefined);
    await user.type(await screen.findByLabelText('Password'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("That didn't work");
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
