import { integrationDefinitionGet, integrationDefinitionList } from '@commerce/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const SECRET = 'tok_live_secret_value_f29a';

const summary = (key: string, name: string, category: string, region: string) => ({
  id: `idf_${key}`,
  key,
  name,
  vendor: name,
  category,
  secondary_categories: [],
  provider_type: 'builtin',
  short_description: `${name} short description`,
  logo_url: '',
  regions: [region],
  supported_countries: null,
  supported_currencies: null,
  capabilities: ['labels.purchase'],
  auth_type: 'api_key',
  supports_test_mode: false,
  allow_multiple_connections: true,
  is_channel_scoped: false,
  required_entitlement: null,
  release_stage: 'ga',
  catalog_priority: 'P0',
  definition_version: '1.0.0',
  installed_count: key === 'inpost' ? 2 : 0,
  entitled: true,
});

const DEFINITIONS = [
  summary('inpost', 'InPost', 'shipping', 'PL'),
  summary('bh_posta', 'BH Posta Express', 'shipping', 'BA'),
  summary('monri', 'Monri', 'payment', 'BA'),
];

const INPOST = integrationDefinitionGet.output.parse({
  ...DEFINITIONS[0],
  description: 'Parcel lockers',
  website_url: null,
  docs_url: null,
  support_url: null,
  pricing_url: null,
  app_identifier: null,
  auth_config: {},
  credentials_schema: {
    type: 'object',
    properties: {
      api_token: { type: 'string', title: 'API token' },
      organization_id: { type: 'string', title: 'Organization ID', 'x-secret': false },
    },
    required: ['api_token', 'organization_id'],
  },
  settings_schema: {
    type: 'object',
    properties: { default_service: { type: 'string', title: 'Default service' } },
  },
  streams: [],
  mapping_types: [],
  inbound_webhook: null,
  health_check: { interval_seconds: 300, method: 'health_check' },
  rate_limit: null,
  test_mode_strategy: 'none',
});

const connection = (overrides: Record<string, unknown> = {}) => ({
  id: 'ico_1',
  definition_key: 'inpost',
  definition_version: '1.0.0',
  name: 'InPost',
  category: 'shipping',
  status: 'active',
  status_reason: null,
  mode: 'live',
  channel_ids: null,
  app_id: null,
  credentials_hint: { api_token: '…f29a', organization_id: '123456' },
  credentials_updated_at: '2026-12-01T10:00:00.000Z',
  credentials_expire_at: null,
  external_account: { id: '123456', name: 'Sklep' },
  settings: {},
  enabled_capabilities: null,
  health: { status: 'healthy', message: null, checked_at: null },
  last_success_at: null,
  last_error: null,
  disabled_reason: null,
  connected_at: '2026-12-01T10:00:00.000Z',
  alert_muted_until: null,
  debug_logging_until: null,
  used_by: [],
  deleted_at: null,
  version: 1,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
  ...overrides,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PAGE = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

type Sent = { method: string; url: string; body: Record<string, unknown> };

function render(path: string, testResult: Record<string, unknown>, status = 'active') {
  const sent: Sent[] = [];
  const view = renderDashboard(path, {
    permissions: ['integrations:read', 'integrations:write', 'integrations:manage_credentials'],
    handle: (url, init) => {
      if (!url.startsWith('/env/api/integration-')) return undefined;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        sent.push({
          method,
          url,
          body: init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {},
        });
        if (url.endsWith('/integration-connection') || url.endsWith('/set-credentials')) {
          return json(200, { ...connection({ status }), test_result: testResult });
        }
        return json(200, connection({ settings: { default_service: 'standard' }, version: 2 }));
      }
      if (url.startsWith('/env/api/integration-definition/inpost')) return json(200, INPOST);
      if (url.startsWith('/env/api/integration-definition')) {
        const query = new URL(url, 'http://x').searchParams;
        const search = query.get('search')?.toLowerCase() ?? '';
        const category = query.get('category');
        const items = DEFINITIONS.filter(
          (item) =>
            item.name.toLowerCase().includes(search) && (!category || item.category === category),
        );
        return json(200, integrationDefinitionList.output.parse({ items, page_info: PAGE }));
      }
      return json(200, { items: [], page_info: PAGE });
    },
  });
  return { ...view, sent };
}

const OK = {
  ok: true,
  account: { id: '123456', name: 'Sklep' },
  warnings: [],
  latency_ms: 40,
  error: null,
};

async function fillCredentials(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('API token'), SECRET);
  await user.type(screen.getByLabelText('Organization ID'), '123456');
}

describe('integrations catalog (F24 §12.1)', () => {
  it('filters the catalog by search and category and shows the installed count', async () => {
    const user = userEvent.setup();
    const { urls } = render('/demo/webshop/production/extensions/integrations', OK);
    expect(await screen.findByText('InPost short description')).toBeInTheDocument();
    expect(screen.getByText('Monri short description')).toBeInTheDocument();
    expect(screen.getByText('Connected (2)')).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'Search integrations' }), 'posta');
    expect(await screen.findByText('BH Posta Express short description')).toBeInTheDocument();
    expect(screen.queryByText('Monri short description')).toBeNull();
    expect(screen.queryByText('InPost short description')).toBeNull();
    expect(urls.some((url) => url.includes('search=posta'))).toBe(true);
  });

  it('applies the category from the URL', async () => {
    const { urls } = render(
      '/demo/webshop/production/extensions/integrations?category=payment',
      OK,
    );
    expect(await screen.findByText('Monri short description')).toBeInTheDocument();
    expect(screen.queryByText('InPost short description')).toBeNull();
    expect(urls.some((url) => url.includes('category=payment'))).toBe(true);
  });
});

describe('connect wizard (F24 §12.2)', () => {
  const PATH = '/demo/webshop/production/extensions/integrations/connect/inpost';

  it('creates the connection, shows the account and the hint, never the secret', async () => {
    const user = userEvent.setup();
    const { sent, container } = render(PATH, OK);
    await fillCredentials(user);
    expect(screen.getByLabelText('API token')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Organization ID')).toHaveAttribute('type', 'text');

    await user.click(screen.getByRole('button', { name: 'Test and continue' }));
    expect(await screen.findByText('Connected to Sklep (123456).')).toBeInTheDocument();
    expect(screen.getByText('api_token: …f29a')).toBeInTheDocument();
    expect(container.textContent).not.toContain(SECRET);
    expect(sent[0]?.url).toBe('/env/api/integration-connection');
    expect(sent[0]?.body).toMatchObject({
      definition_key: 'inpost',
      credentials: { api_token: SECRET, organization_id: '123456' },
    });

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Default service'), 'standard');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('InPost is connected')).toBeInTheDocument();
    expect(sent[1]?.body).toMatchObject({
      expected_version: 1,
      settings: { default_service: 'standard' },
    });
    expect(screen.getByRole('link', { name: 'Go to connection' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('keeps the draft and the entries and shows the adapter error when the test fails', async () => {
    const user = userEvent.setup();
    const { sent } = render(
      PATH,
      {
        ok: false,
        account: null,
        warnings: [],
        latency_ms: 12,
        error: { code: 'AUTH_FAILED', message: 'InPost rejected the API token.', retryable: false },
      },
      'draft',
    );
    await fillCredentials(user);
    await user.click(screen.getByRole('button', { name: 'Test and continue' }));

    expect(await screen.findByText('InPost rejected the API token.')).toBeInTheDocument();
    expect(screen.getByLabelText('Organization ID')).toHaveValue('123456');
    expect(screen.getByLabelText('API token')).toHaveValue(SECRET);
    expect(screen.queryByText('Connected to Sklep (123456).')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Test and continue' }));
    await screen.findByText('InPost rejected the API token.');
    expect(sent).toHaveLength(2);
    expect(sent[1]?.url).toBe('/env/api/integration-connection/ico_1/set-credentials');
    expect(sent[1]?.body).toMatchObject({ credentials: { api_token: SECRET } });
  });
});
