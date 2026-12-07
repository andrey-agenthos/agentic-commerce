import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const BRAND = {
  id: 'brd_1',
  name: 'Acme Sport',
  slug: 'acme-sport',
  description: null,
  logo_asset_id: null,
  logo_dark_asset_id: null,
  banner_asset_id: null,
  website_url: null,
  country_of_origin: 'BA',
  is_visible: true,
  is_featured: false,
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
  product_count: 3,
  external_reference: null,
  translations: [],
  warnings: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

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

function render(path: string, permissions: string[]) {
  const sent: { url: string; body: unknown }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/brand')) return undefined;
      if (init?.method === 'POST') {
        sent.push({ url, body: JSON.parse(init.body as string) });
        return json(200, { ...BRAND, id: 'brd_2', name: 'Kestrel' });
      }
      if (/\/brand\/brd_1/.test(url)) return json(200, BRAND);
      return json(200, { items: [BRAND], ...PAGE });
    },
  });
  return { ...view, sent };
}

const BASE = '/demo/webshop/production';
const WRITE = ['brands:read', 'brands:write', 'brands:delete'];

describe('brands', () => {
  it('opens the brand in a drawer when its row is clicked', async () => {
    const user = userEvent.setup();
    render(`${BASE}/brands`, WRITE);
    const cell = await screen.findByText('BA');
    await user.click(cell);
    const drawer = await screen.findByRole('dialog', { name: 'Acme Sport' });
    // Read-only: the details and an Edit button, no form fields.
    expect(within(drawer).getByText('acme-sport')).toBeTruthy();
    expect(within(drawer).queryByRole('textbox')).toBeNull();
    expect(within(drawer).getByRole('button', { name: 'Edit' })).toBeTruthy();
    // The list stays behind the drawer.
    expect(screen.getAllByText('BA').length).toBeGreaterThan(0);
  });

  it('opens the edit dialog from the sheet, with Delete bottom left in red', async () => {
    const user = userEvent.setup();
    render(`${BASE}/brands?item=brd_1`, WRITE);
    const sheet = await screen.findByRole('dialog', { name: 'Acme Sport' });
    // A side panel: anchored right, full height.
    expect(sheet.className).toContain('right-0');
    expect(sheet.className).toContain('h-full');
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }));
    const dialogs = await screen.findAllByRole('dialog');
    const form = dialogs.find((d) => within(d).queryByDisplayValue('acme-sport'));
    if (!form) throw new Error('edit dialog not found');
    expect(form.className).toContain('left-1/2');
    const remove = within(form).getByRole('button', { name: 'Delete' });
    expect(remove.className).toContain('border-bad-dot');
    expect(remove.className).toContain('text-bad-fg');
    const footerButtons = [...(remove.closest('div')?.querySelectorAll('button') ?? [])];
    expect(footerButtons[0]).toBe(remove);
  });

  it('opens a brand directly from its link', async () => {
    render(`${BASE}/brands?item=brd_1`, WRITE);
    expect(await screen.findByRole('dialog', { name: 'Acme Sport' })).toBeTruthy();
  });

  it('creates with every field in one form, returns to the list and offers a link to the brand', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/brands`, WRITE);
    await user.click(await screen.findByRole('link', { name: 'Create brand' }));
    const drawer = await screen.findByRole('dialog', { name: 'New brand' });
    // The same fields as editing, not a short first step.
    expect(within(drawer).getByLabelText('Website')).toBeTruthy();
    expect(within(drawer).getByLabelText(/Country of origin/)).toBeTruthy();
    expect(within(drawer).getByLabelText('Featured')).toBeTruthy();
    await user.type(within(drawer).getByLabelText('Name'), 'Kestrel');
    await user.click(within(drawer).getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New brand' })).toBeNull();
    });
    expect(view.sent[0]?.body).toMatchObject({ name: 'Kestrel', is_visible: true });
    expect(view.router.state.location.pathname).toBe(`${BASE}/brands`);
    expect(await screen.findByText('Brand ‘Kestrel’ created')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View Kestrel' })).toBeTruthy();
  });

  it('has no create form for a user without brands:write', async () => {
    render(`${BASE}/brands?item=new`, ['brands:read']);
    await screen.findByText('BA');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
