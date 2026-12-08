import { describe, expect, it } from 'vitest';
import { checkDefinitions, pushDefinitions } from '../src/cli/layouts.js';
import { createLayoutClient, layoutQuery, type DefinitionSet } from '../src/index.js';
import { createDraftModeRoute, previewTokenOf } from '../src/next.js';
import { definitions } from './fixture.js';

// F27.7: `layouts check|push` (BR-F27-43), the layout read client and the draft-mode route.

type Call = { url: string; init: RequestInit | undefined };

function fakeFetch(status: number, body: unknown, calls: Call[] = []): typeof fetch {
  return (input, init) => {
    calls.push({ url: input as string, init });
    return Promise.resolve(Response.json(body, { status }));
  };
}

const api = (send: typeof fetch) => ({
  apiUrl: 'https://env.example.test/',
  apiKey: 'sk_test',
  client: 'web',
  fetch: send,
});

const report = (breaking: boolean) => ({
  from_version: 1,
  to_version: 2,
  changes: [
    {
      kind: 'section_removed',
      path: 'sections.hero',
      class: breaking ? 'breaking' : 'non_breaking',
    },
  ],
  affected: breaking ? [{ layout_id: 'lay_1', reasons: [] }] : [],
});

describe('layouts check', () => {
  it('validates locally with the server library', async () => {
    expect((await checkDefinitions(definitions)).ok).toBe(true);
    const broken = {
      ...definitions,
      templates: { home: { targets: ['home'], zones: [{ key: 'top', accepts: ['nope'] }] } },
    } as unknown as DefinitionSet;
    const checked = await checkDefinitions(broken);
    expect(checked.ok).toBe(false);
    expect(checked.messages.join('\n')).toContain('definitions.templates.home.zones');
  });

  it('fails on breaking changes that affect layouts unless allowed', async () => {
    const calls: Call[] = [];
    const send = fakeFetch(
      200,
      { version: null, unchanged: false, dry_run: true, report: report(true) },
      calls,
    );
    const failed = await checkDefinitions(definitions, { api: api(send) });
    expect(failed).toMatchObject({ ok: false, breaking: true });
    expect(calls[0]?.url).toBe('https://env.example.test/admin/api/layout-definition/push');
    expect(JSON.parse(calls[0]?.init?.body as string)).toMatchObject({
      client_key: 'web',
      dry_run: true,
      sdk_name: '@commerce/sdk-storefront',
    });
    const allowed = await checkDefinitions(definitions, { api: api(send), allowBreaking: true });
    expect(allowed.ok).toBe(true);
  });

  it('pushes and reports the version', async () => {
    const send = fakeFetch(200, {
      version: { id: 'ldv_1', number: 2 },
      unchanged: false,
      dry_run: false,
      report: report(false),
    });
    const pushed = await pushDefinitions(definitions, api(send));
    expect(pushed).toMatchObject({ ok: true, version: { number: 2 }, unchanged: false });
    const refused = await pushDefinitions(
      definitions,
      api(fakeFetch(409, { errors: [{ code: 'LAYOUT_DEFINITIONS_BREAKING' }] })),
    );
    expect(refused).toMatchObject({ ok: false, breaking: true });
  });
});

describe('layout client', () => {
  it('sends the target flat and answers null when the API fails (BR-F27-41)', async () => {
    expect(
      layoutQuery('web', {
        target: { type: 'product', slug: 'tee' },
        channel: 'pl',
        expand: ['products', 'assets'],
      }).toString(),
    ).toBe('client=web&target_type=product&target_slug=tee&channel=pl&expand=products%2Cassets');
    const calls: Call[] = [];
    const client = createLayoutClient({
      apiUrl: 'https://env.example.test',
      publishableKey: 'pk_test',
      client: 'web',
      fetch: fakeFetch(200, { layout: null }, calls),
    });
    expect(await client.getLayout({ target: { type: 'home' } })).toBeNull();
    expect(calls[0]?.url).toBe(
      'https://env.example.test/storefront/api/layout?client=web&target_type=home',
    );
    const errors: unknown[] = [];
    const failing = createLayoutClient({
      apiUrl: 'https://env.example.test',
      publishableKey: 'pk_test',
      client: 'web',
      fetch: () => Promise.reject(new Error('offline')),
      onError: (error) => errors.push(error),
    });
    expect(await failing.getLayout({ target: { type: 'home' } })).toBeNull();
    expect(errors).toHaveLength(1);
  });
});

describe('draft-mode route', () => {
  it('enables draft mode, keeps the token and redirects to a same-site path only', async () => {
    let enabled = false;
    const GET = createDraftModeRoute({
      draftMode: () =>
        Promise.resolve({
          isEnabled: enabled,
          enable: () => {
            enabled = true;
          },
          disable: () => {
            enabled = false;
          },
        }),
    });
    const response = await GET(new Request('https://shop.example/api/draft?path=/sale&token=abc'));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('/sale');
    expect(response.headers.get('set-cookie')).toContain('commerce_layout_preview=abc');
    expect(enabled).toBe(true);
    const evil = await GET(
      new Request('https://shop.example/api/draft?path=//evil.example&token=abc'),
    );
    expect(evil.headers.get('location')).toBe('/');
    expect((await GET(new Request('https://shop.example/api/draft'))).status).toBe(400);
    expect(previewTokenOf({ get: () => ({ value: 'abc' }) }, true)).toBe('abc');
    expect(previewTokenOf({ get: () => ({ value: 'abc' }) }, false)).toBeUndefined();
  });
});
