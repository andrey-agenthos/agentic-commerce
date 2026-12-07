import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const PAGE = {
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 1,
  total_count_is_estimate: false,
};

const COLLECTION = {
  id: 'col_1',
  name: 'Summer sale',
  slug: 'summer-sale',
  description: null,
  kind: 'smart',
  rule_match: 'all',
  evaluation_scope: 'global',
  rules: [
    {
      rule_id: 'r1',
      position: 1,
      field: 'name',
      operator: 'contains',
      attribute: null,
      channel_id: null,
      value: { text: 'shirt' },
      is_negated: false,
    },
  ],
  sort_strategy: 'newest',
  best_selling_window_days: 30,
  materialization: {
    status: 'idle',
    materialized_at: null,
    rules_version: 1,
    materialized_rules_version: 1,
    error: null,
  },
  product_count: 3,
  pins_count: 0,
  exclusions_count: 0,
  channel_listings: [],
  background_image: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  external_reference: null,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const BRAND = {
  id: 'brd_1',
  name: 'Acme',
  slug: 'acme',
  description: null,
  logo_asset_id: null,
  logo_dark_asset_id: null,
  banner_asset_id: null,
  sort_order: 0,
  manufacturer_legal_name: null,
  manufacturer_address: null,
  manufacturer_email: null,
  manufacturer_contact_url: null,
  eu_responsible_person: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  external_reference: null,
  translations: [],
  metadata: {},
  private_metadata: {},
  website_url: null,
  country_of_origin: 'US',
  is_visible: true,
  is_featured: false,
  product_count: 2,
  warnings: [{ code: 'GPSR_EU_RESPONSIBLE_PERSON_MISSING' }],
  version: 1,
  updated_at: '2026-01-01T00:00:00.000Z',
  created_at: '2026-01-01T00:00:00.000Z',
};

const BASE = '/demo/webshop/production';

function render(path: string, permissions: string[]) {
  return renderDashboard(path, {
    permissions,
    handle: (url) => {
      if (url.startsWith('/env/api/collection/col_1')) return json(200, COLLECTION);
      if (url.startsWith('/env/api/collection')) return json(200, { items: [COLLECTION], ...PAGE });
      if (url.startsWith('/env/api/brand/brd_1')) return json(200, BRAND);
      if (url.startsWith('/env/api/brand')) return json(200, { items: [BRAND], ...PAGE });
      return undefined;
    },
  });
}

describe('collections, brands', () => {
  it('lists collections', async () => {
    render(`${BASE}/collections`, ['collections:read', 'collections:write']);
    expect(await screen.findByText('Summer sale')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create collection' })).toBeTruthy();
  });

  it('shows the rules of a smart collection', async () => {
    render(`${BASE}/collections?item=col_1`, ['collections:read', 'collections:write']);
    const sheet = await screen.findByRole('dialog', { name: /Summer sale/ });
    expect(within(sheet).getByText(/shirt/)).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Edit' })).toBeTruthy();
  });

  it('warns on a brand without an EU responsible person', async () => {
    render(`${BASE}/brands?item=brd_1`, ['brands:read', 'brands:write']);
    expect(await screen.findByRole('dialog', { name: 'Acme' })).toBeTruthy();
    expect(await screen.findByText(/no EU responsible person/)).toBeTruthy();
  });
});
