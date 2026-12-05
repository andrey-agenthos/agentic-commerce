import { ApiRequestError } from '@commerce/api-client';
import { QueryClient } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { z } from 'zod';
import { Providers } from '../src/app/providers';
import { AccessProvider } from '../src/shared/access';

export type Product = {
  id: string;
  name: string;
  description: string;
  version: number;
  updated_by: string;
  updated_at: string;
  metadata: Record<string, unknown>;
  private_metadata: Record<string, unknown>;
};

export const ProductUpdate = z.object({
  name: z.string().min(1, 'Name is required'),
  description: z.string().max(200),
});

export function conflictError(): ApiRequestError {
  return new ApiRequestError(
    409,
    {
      errors: [{ code: 'CONFLICT', message: 'Changed elsewhere', message_key: 'errors.CONFLICT' }],
      request_id: 'req_c',
      documentation_url: 'd',
    },
    'req_c',
  );
}

export function apiError(
  status: number,
  errors: { code: string; message: string; field?: string }[],
  requestId = 'req_9',
): ApiRequestError {
  return new ApiRequestError(
    status,
    {
      errors: errors.map((error) => ({ ...error, message_key: `errors.${error.code}` })),
      request_id: requestId,
      documentation_url: 'd',
    },
    requestId,
  );
}

/** An in-memory API for one product with optimistic locking (BR-F04-41). */
export class FakeProductServer {
  product: Product = {
    id: 'prd_1',
    name: 'Shirt',
    description: 'Linen',
    version: 5,
    updated_by: 'Ana',
    updated_at: '2026-01-01T10:00:00.000Z',
    metadata: {},
    private_metadata: {},
  };
  readonly saves: { changes: Record<string, unknown>; expected: number }[] = [];
  failWith: ApiRequestError | null = null;

  /** Someone else saves first. */
  external(changes: Partial<Product>, by = 'Ana'): void {
    this.product = {
      ...this.product,
      ...changes,
      version: this.product.version + 1,
      updated_by: by,
    };
  }

  update(changes: Record<string, unknown>, expected: number): Promise<Product> {
    this.saves.push({ changes, expected });
    if (this.failWith) return Promise.reject(this.failWith);
    if (expected !== this.product.version) return Promise.reject(conflictError());
    this.product = { ...this.product, ...changes, version: this.product.version + 1 };
    return Promise.resolve(this.product);
  }

  get(): Promise<Product> {
    return Promise.resolve(this.product);
  }
}

export async function renderRoutes(page: ReactNode, permissions: string[] = ['products:write']) {
  const queryClient = new QueryClient();
  const root = createRootRoute({
    component: () => (
      <AccessProvider permissions={permissions}>
        <Outlet />
      </AccessProvider>
    ),
  });
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => (
      <>
        <a
          href="/other"
          onClick={(event) => {
            event.preventDefault();
            void router.navigate({ to: '/other' as never });
          }}
        >
          Other page
        </a>
        {page}
      </>
    ),
  });
  const other = createRoute({
    getParentRoute: () => root,
    path: '/other',
    component: () => <p>Elsewhere</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([index, other]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const view = render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  await screen.findByRole('link', { name: 'Other page' });
  return { ...view, router };
}
