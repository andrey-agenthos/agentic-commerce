import { attributeValueList, dashboardContext, dashboardSwitchTargets } from '@commerce/contracts';
import { describe, expect, it } from 'vitest';
import { ApiRequestError, callOperation } from '../src/index.js';

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: url instanceof Request ? url.url : String(url), init: init ?? {} });
    return Promise.resolve(
      new Response(JSON.stringify(body), { status, headers: { 'x-request-id': 'req_1' } }),
    );
  };
  return { fetchFn, calls };
}

describe('callOperation', () => {
  it('sends Admin operations to the environment path with X-Environment', async () => {
    const { fetchFn, calls } = fakeFetch(500, { errors: [] });
    await callOperation(
      { baseUrl: 'https://org.test', environmentId: 'env_1', fetch: fetchFn },
      dashboardContext,
      {},
    ).catch(() => undefined);
    expect(calls[0]?.url).toBe('https://org.test/env/api/dashboard/context');
    expect(new Headers(calls[0]?.init.headers).get('X-Environment')).toBe('env_1');
  });

  it('sends Org operations to the org path without an environment', async () => {
    const { fetchFn, calls } = fakeFetch(500, null);
    await callOperation(
      { baseUrl: '', environmentId: 'env_1', fetch: fetchFn },
      dashboardSwitchTargets,
      {},
    ).catch(() => undefined);
    expect(calls[0]?.url).toBe('/org/api/dashboard/switch-targets');
    expect(new Headers(calls[0]?.init.headers).has('X-Environment')).toBe(false);
  });

  it('sends the filter and sort of a list as JSON text', async () => {
    const { fetchFn, calls } = fakeFetch(500, { errors: [] });
    const filter = { is_archived: { eq: false } };
    const sort = [{ field: 'name', direction: 'desc' as const, nulls: 'last' as const }];
    await callOperation({ baseUrl: '', fetch: fetchFn }, attributeValueList, {
      attribute: 'color',
      filter,
      sort,
    }).catch(() => undefined);
    const query = new URL(calls[0]?.url ?? '', 'https://org.test').searchParams;
    expect(JSON.parse(query.get('filter') ?? '')).toEqual(filter);
    expect(JSON.parse(query.get('sort') ?? '')).toEqual(sort);
    expect(query.get('attribute')).toBe('color');
  });

  it('raises the error envelope with the request id', async () => {
    const body = { errors: [{ code: 'PERMISSION_DENIED', message: 'No.' }] };
    const { fetchFn } = fakeFetch(403, body);
    const failure = await callOperation({ baseUrl: '', fetch: fetchFn }, dashboardSwitchTargets, {})
      .then(() => null)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiRequestError);
    expect((failure as ApiRequestError).code).toBe('PERMISSION_DENIED');
    expect((failure as ApiRequestError).requestId).toBe('req_1');
  });

  it('rejects an answer that does not match the output schema', async () => {
    const { fetchFn } = fakeFetch(200, { organizations: 1 });
    await expect(
      callOperation({ baseUrl: '', fetch: fetchFn }, dashboardSwitchTargets, {}),
    ).rejects.toThrow();
  });
});
