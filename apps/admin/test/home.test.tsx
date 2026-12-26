import { HOME_WIDGETS, type HomeWidgetKey } from '@commerce/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { homeGrid } from '../src/features/home';
import { renderDashboard } from './dashboard-fixture';
import { json, page } from './products-fixture';

const { add, compact, nudge, place, withHidden } = homeGrid;
type LayoutWidget = homeGrid.LayoutWidget;

const HOME = '/demo/webshop/production';

type Place = [key: HomeWidgetKey, x: number, y: number, w: number, h: number];
const card = ([widget_key, x, y, w, h]: Place, visible = true): LayoutWidget => ({
  instance_id: widget_key,
  widget_key,
  x,
  y,
  w,
  h,
  config: HOME_WIDGETS[widget_key].config.parse({}),
  visible,
});
const boxes = (widgets: readonly LayoutWidget[]) =>
  Object.fromEntries(widgets.map(({ instance_id, x, y, w, h }) => [instance_id, [x, y, w, h]]));

const FULFIL: Place = ['orders_to_fulfill', 0, 0, 4, 2];
const RETURNS: Place = ['returns_to_process', 4, 0, 4, 2];
const LOW: Place = ['low_stock', 0, 2, 8, 4];

describe('the grid of the home page', () => {
  it('lets the others make room for a moved card and closes the gaps', () => {
    const cards = [card(FULFIL), card(RETURNS), card(LOW)];
    expect(boxes(place(cards, 'low_stock', { x: 0, y: 0 }))).toEqual({
      low_stock: [0, 0, 8, 4],
      orders_to_fulfill: [0, 4, 4, 2],
      returns_to_process: [4, 4, 4, 2],
    });
    expect(boxes(compact([card(['low_stock', 0, 9, 8, 4])]))).toEqual({ low_stock: [0, 0, 8, 4] });
  });

  it('keeps a card inside the grid and the sizes of the catalog', () => {
    const cards = [card(FULFIL)];
    expect(boxes(place(cards, 'orders_to_fulfill', { x: 11 }))).toEqual({
      orders_to_fulfill: [8, 0, 4, 2],
    });
    expect(boxes(place(cards, 'orders_to_fulfill', { w: 12, h: 1 }))).toEqual({
      orders_to_fulfill: [0, 0, 6, 2],
    });
  });

  it('moves a card down past its neighbour with one key press', () => {
    const next = nudge([card(FULFIL), card(LOW)], 'orders_to_fulfill', { x: 0, y: 1 });
    expect(boxes(next)).toEqual({
      low_stock: [0, 0, 8, 4],
      orders_to_fulfill: [0, 4, 4, 2],
    });
  });

  it('adds a card in the first free place and keeps the cards the viewer may not see', () => {
    const cards = add([card(FULFIL)], 'quick_actions');
    expect(cards.at(-1)).toMatchObject({ widget_key: 'quick_actions', x: 4, y: 0, w: 4, h: 2 });
    const saved = withHidden([card(FULFIL)], [card(LOW, false)]);
    expect(saved.map(({ widget_key, y }) => [widget_key, y])).toEqual([
      ['orders_to_fulfill', 0],
      ['low_stock', 2],
    ]);
    expect(saved[0]).not.toHaveProperty('visible');
  });
});

const layout = (widgets: LayoutWidget[], resolved_from = 'system') => ({
  layout_key: 'home',
  resolved_from,
  role: null,
  widgets,
  version: resolved_from === 'system' ? null : 1,
});

function open(widgets: LayoutWidget[], permissions: string[], reviews = page([], 0)) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(HOME, {
    permissions,
    handle: (url, init) => {
      const { pathname } = new URL(url, 'http://x');
      if (pathname.startsWith('/env/api/dashboard-layout')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body as string) as Record<string, unknown>;
          sent.push({ path: pathname.replace('/env/api/dashboard-layout', ''), body });
          if (pathname.endsWith('/reset')) return json(200, layout(widgets));
          const saved = (body['widgets'] as LayoutWidget[]).map((item) => ({
            ...item,
            visible: widgets.find((old) => old.instance_id === item.instance_id)?.visible ?? true,
          }));
          return json(200, layout(saved, 'user'));
        }
        if (pathname.endsWith('/shared')) {
          return json(200, { items: [], roles: [{ id: 'rol_1', name: 'Order manager' }] });
        }
        return json(200, layout(widgets));
      }
      if (pathname === '/env/api/review') return json(200, reviews);
      if (pathname === '/env/api/return') return json(200, page([], 3));
      if (pathname === '/env/api/stock') return json(200, page([]));
      return undefined;
    },
  });
  return { ...view, sent };
}

const RETURN_CARD = card(['returns_to_process', 0, 0, 4, 2]);
const ACTIONS = card(['quick_actions', 4, 0, 4, 2]);

describe('home page (F25.10)', () => {
  it('shows the cards of the layout with their numbers and asks nothing for a hidden one (AC-F25-17)', async () => {
    const { urls } = open(
      [RETURN_CARD, ACTIONS, card(['low_stock', 0, 2, 8, 4], false)],
      ['returns:read', 'customers:write'],
    );
    const returns = await screen.findByRole('region', { name: 'Returns to process' });
    // 3 requested and 3 received.
    expect(await within(returns).findByText('6')).toBeTruthy();
    expect(within(returns).getByRole('link', { name: 'View all' }).getAttribute('href')).toContain(
      `${HOME}/returns?filter=`,
    );
    const actions = screen.getByRole('region', { name: 'Quick actions' });
    expect(within(actions).getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Low stock' })).toBeNull();
    expect(urls.some((url) => url.startsWith('/env/api/stock'))).toBe(false);
  });

  it('says so when a card could not load, without touching the others', async () => {
    open([card(FULFIL), card(RETURNS)], ['orders:read', 'returns:read']);
    const fulfil = await screen.findByRole('region', { name: 'Orders to fulfil' });
    expect(await within(fulfil).findByRole('button', { name: 'Retry' })).toBeTruthy();
    const returns = screen.getByRole('region', { name: 'Returns to process' });
    expect(await within(returns).findByText('6')).toBeTruthy();
  });

  it('moves and resizes a card with the keyboard and saves it with the hidden ones (AC-F25-23)', async () => {
    const user = userEvent.setup();
    const { sent } = open(
      [RETURN_CARD, ACTIONS, card(['low_stock', 0, 2, 8, 4], false)],
      ['returns:read'],
    );
    await user.click(await screen.findByRole('button', { name: 'Customize' }));
    const handle = screen.getByRole('button', { name: 'Move Returns to process' });
    handle.focus();
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(screen.getByText(/^Returns to process: column 1/)).toBeTruthy();
    // The focus stays on the card for the next key.
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Move Returns to process' }),
    );
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    const [saved] = sent;
    expect(saved?.path).toBe('/mine');
    const widgets = saved?.body['widgets'] as LayoutWidget[];
    expect(widgets.find((item) => item.widget_key === 'returns_to_process')).toMatchObject({
      w: 5,
    });
    expect(widgets.map((item) => item.widget_key)).toContain('low_stock');
    expect(await screen.findByRole('button', { name: 'Customize' })).toBeTruthy();
  });

  it('adds only cards the viewer has access to, sets one up and removes one', async () => {
    const user = userEvent.setup();
    const { sent } = open([ACTIONS], ['inventory:read']);
    await user.click(await screen.findByRole('button', { name: 'Customize' }));
    await user.click(screen.getByRole('button', { name: 'Add card' }));
    expect(screen.queryByRole('button', { name: 'Add card: Loyalty' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add card: Low stock' }));
    await user.keyboard('{Escape}');

    await user.click(await screen.findByRole('button', { name: 'Settings of Low stock' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Configure' }));
    const rows = await screen.findByLabelText('Rows');
    fireEvent.change(rows, { target: { value: '50' } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Apply' }).disabled).toBe(true);
    fireEvent.change(rows, { target: { value: '5' } });
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    await user.click(await screen.findByRole('button', { name: 'Settings of Quick actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(sent[0]?.body['widgets']).toEqual([
        expect.objectContaining({ widget_key: 'low_stock', config: { limit: 5 } }),
      ]);
    });
  });

  it('cancels without saving, and resets after a confirmation', async () => {
    const user = userEvent.setup();
    const { sent } = open([ACTIONS], []);
    await user.click(await screen.findByRole('button', { name: 'Customize' }));
    expect(screen.queryByRole('button', { name: 'Save as default…' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(sent).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Customize' }));
    await user.click(screen.getByRole('button', { name: 'Reset to default' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reset to default' }),
    );
    await waitFor(() => {
      expect(sent.map((call) => call.path)).toEqual(['/reset']);
    });
  });

  it('saves the arrangement as the default of the store (dashboard:manage_layouts)', async () => {
    const user = userEvent.setup();
    const { sent } = open([ACTIONS], ['dashboard:manage_layouts']);
    await user.click(await screen.findByRole('button', { name: 'Customize' }));
    await user.click(screen.getByRole('button', { name: 'Save as default…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save as default' });
    const save = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Save default' });
    await waitFor(() => {
      expect(save.disabled).toBe(false);
    });
    await user.click(save);
    await waitFor(() => {
      expect(sent[0]).toMatchObject({ path: '/shared', body: { scope: 'environment_default' } });
    });
  });
});
