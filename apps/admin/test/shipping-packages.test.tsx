import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
};

const BOX = {
  id: 'pkg_1',
  name: 'Box S',
  type: 'box',
  inner: { length_mm: '300.00', width_mm: '200.00', height_mm: '100.00' },
  outer: null,
  tare_weight_grams: '120.000',
  max_weight_grams: '10000.000',
  carrier_package_codes: { inpost: 'A' },
  is_default: false,
  is_active: true,
  sort: 0,
  metadata: {},
  private_metadata: {},
  version: 2,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
};

type Sent = { method: string; url: string; body: Record<string, unknown> };

function render(permissions: string[], items: unknown[] = [BOX]) {
  const sent: Sent[] = [];
  const view = renderDashboard('/demo/webshop/production/settings/shipping/packages', {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/shipping-package')) return undefined;
      if (init?.method && init.method !== 'GET') {
        const body = JSON.parse((init.body as string | undefined) ?? '{}') as Record<
          string,
          unknown
        >;
        sent.push({ method: init.method, url, body });
        if (init.method === 'DELETE') return json(200, { deleted: true });
        return json(init.method === 'POST' && !url.includes('/set-default') ? 201 : 200, BOX);
      }
      return json(200, { items, ...PAGE });
    },
  });
  return { ...view, sent };
}

const WRITE = ['shipping:read', 'shipping:write'];

describe('packages (F17 §12.6)', () => {
  it('lists packages with dimensions, weights and carrier codes', async () => {
    render(WRITE);
    expect(await screen.findByText('Box S')).toBeTruthy();
    expect(screen.getByText('300 × 200 × 100')).toBeTruthy();
    expect(screen.getByText('inpost: A')).toBeTruthy();
    expect(screen.getByText('120 g')).toBeTruthy();
  });

  it('shows the empty state with the add actions', async () => {
    render(WRITE, []);
    expect(
      await screen.findByText(
        'Add the boxes you ship in to get accurate parcel counts and carrier rates.',
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add package' }).length).toBeGreaterThan(0);
  });

  it('adds a package, checking outer against inner dimensions first', async () => {
    const user = userEvent.setup();
    const { sent } = render(WRITE);
    await screen.findByText('Box S');
    await user.click(screen.getByRole('button', { name: 'Add package' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Box M');
    const inner = within(dialog).getByRole('group', { name: 'Inner dimensions (mm)' });
    await user.type(within(inner).getByLabelText('Length'), '400');
    await user.type(within(inner).getByLabelText('Width'), '300');
    await user.type(within(inner).getByLabelText('Height'), '200');
    const outer = within(dialog).getByRole('group', { name: 'Outer dimensions (mm)' });
    await user.type(within(outer).getByLabelText('Length'), '390');
    await user.type(within(outer).getByLabelText('Width'), '310');
    await user.type(within(outer).getByLabelText('Height'), '210');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText(
        'Outer dimensions must be greater than or equal to inner dimensions',
      ),
    ).toBeTruthy();
    expect(sent).toHaveLength(0);
    await user.clear(within(outer).getByLabelText('Length'));
    await user.type(within(outer).getByLabelText('Length'), '410');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toMatchObject({
      method: 'POST',
      body: {
        name: 'Box M',
        type: 'box',
        inner: { length_mm: '400', width_mm: '300', height_mm: '200' },
        outer: { length_mm: '410', width_mm: '310', height_mm: '210' },
        tare_weight_grams: '0',
        max_weight_grams: null,
      },
    });
  });

  it('prefills a quick-add preset (InPost B)', async () => {
    const user = userEvent.setup();
    const { sent } = render(WRITE);
    await screen.findByText('Box S');
    await user.click(screen.getByRole('button', { name: 'Quick add' }));
    await user.click(await screen.findByRole('menuitem', { name: 'InPost B (19 × 38 × 64 cm)' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).toMatchObject({
      inner: { length_mm: '640', width_mm: '380', height_mm: '190' },
      carrier_package_codes: { inpost: 'B' },
      max_weight_grams: '25000',
    });
  });

  it('makes a package the default', async () => {
    const user = userEvent.setup();
    const { sent } = render(WRITE);
    await screen.findByText('Box S');
    await user.click(screen.getByRole('radio', { name: 'Make Box S the default package' }));
    await waitFor(() => {
      expect(sent.some((item) => item.url.endsWith('/shipping-package/pkg_1/set-default'))).toBe(
        true,
      );
    });
  });

  it('is read-only without shipping:write', async () => {
    render(['shipping:read']);
    await screen.findByText('Box S');
    expect(screen.queryByRole('button', { name: 'Add package' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'Box S active' })).toBeDisabled();
  });
});
