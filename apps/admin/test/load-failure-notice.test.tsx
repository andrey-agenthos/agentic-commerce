import { ApiRequestError } from '@commerce/api-client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../src/app/providers';
import { createQueryClient } from '../src/app/query-client';

const NOTICE = "Part of this page didn't load.";

function refusal(status: number, code: string) {
  return new ApiRequestError(status, { errors: [{ code, message: code }] } as never, 'req_1');
}

function List({ load }: { load: () => Promise<string[]> }) {
  const items = useQuery({ queryKey: ['items'], queryFn: load, retry: false });
  return <p>{items.data ? items.data.join(', ') : 'nothing here'}</p>;
}

function show(load: () => Promise<string[]>) {
  render(
    <Providers queryClient={createQueryClient()}>
      <List load={load} />
    </Providers>,
  );
}

describe('load failure notice', () => {
  it('says that a part is missing and loads it again on request', async () => {
    const load = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(refusal(500, 'INTERNAL'))
      .mockResolvedValue(['Shirt']);
    show(load);
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Shirt')).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('leaves a refusal to the screen that asked', async () => {
    const load = vi.fn(() => Promise.reject(refusal(404, 'NOT_FOUND')));
    show(load);
    await waitFor(() => {
      expect(load).toHaveBeenCalled();
    });
    await Promise.resolve();
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('offers the sign-in page when the session has ended', async () => {
    function Save() {
      const save = useMutation({
        mutationFn: () => Promise.reject(refusal(401, 'UNAUTHENTICATED')),
      });
      return (
        <button
          type="button"
          onClick={() => {
            save.mutate();
          }}
        >
          Save
        </button>
      );
    }
    render(
      <Providers queryClient={createQueryClient()}>
        <Save />
      </Providers>,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Your session has ended/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('query client', () => {
  it('tries again only after a failure that can pass', () => {
    const retry = createQueryClient().getDefaultOptions().queries?.retry as (
      count: number,
      error: unknown,
    ) => boolean;
    expect(retry(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(retry(0, refusal(503, 'UNAVAILABLE'))).toBe(true);
    expect(retry(2, refusal(503, 'UNAVAILABLE'))).toBe(false);
    expect(retry(0, refusal(422, 'INVALID'))).toBe(false);
  });
});
