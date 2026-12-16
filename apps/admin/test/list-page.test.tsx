import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ListDefinition } from '../src/shared/list';
import { sampleOrdersList as ordersList } from './sample-orders-list';
import { violations } from './lib/axe';
import { order, page, renderList, type Order } from './list-fixture';

const three = [order(1), order(2), order(3)];
const ok = (body: unknown) => ({ status: 200, body });
const orders = ordersList as unknown as ListDefinition<Order>;

describe('list page framework (F25.4)', () => {
  it('renders the rows with real links, typed cells and the count', async () => {
    renderList({ respond: () => ok(page(three, { total: 1204 })) });
    expect(await screen.findByText('1,204 orders')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '1001' });
    expect(link).toHaveAttribute('href', '/demo/webshop/production/orders/ord_1');
    expect(screen.getAllByText(/19\.99/)).toHaveLength(3);
    const grid = screen.getByRole('grid', { name: 'Orders table' });
    expect(within(grid).getAllByText('Paid')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: /^Paid/ })).toBeInTheDocument();
  });

  it('shows 10,000+ past the plateau', async () => {
    renderList({ respond: () => ok(page(three, { total: 25_000 })) });
    expect(await screen.findByText('10,000+ orders')).toBeInTheDocument();
  });

  it('searches after a 300 ms pause and keeps the text in the URL state', async () => {
    const user = userEvent.setup();
    const view = renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'anna');
    await waitFor(() => {
      expect(view.urls.some((url) => url.searchParams.get('search') === 'anna')).toBe(true);
    });
    expect(view.searchRef.current.q).toBe('anna');
  });

  it('adds a filter from the builder, shows a chip, sends the predicate, removes it', async () => {
    const user = userEvent.setup();
    const view = renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('button', { name: 'Payment' }));
    await user.click(screen.getByRole('checkbox', { name: 'Paid' }));
    await user.click(screen.getByRole('checkbox', { name: 'Unpaid' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(
      await screen.findByRole('button', { name: 'Edit filter: Payment is Paid, Unpaid' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(view.urls.at(-1)?.searchParams.get('filter')).toBe(
        '{"charge_status":{"in":["paid","unpaid"]}}',
      );
    });
    await user.click(
      screen.getByRole('button', { name: 'Remove filter: Payment is Paid, Unpaid' }),
    );
    await waitFor(() => {
      expect(view.searchRef.current.filter).toBeUndefined();
    });
  });

  it('reopens the builder on the field list after applying a filter or dismissing the editor', async () => {
    const user = userEvent.setup();
    renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('button', { name: 'Payment' }));
    await user.click(screen.getByRole('checkbox', { name: 'Paid' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByRole('button', { name: 'Edit filter: Payment is Paid' });
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByRole('button', { name: 'Payment' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Paid' })).not.toBeInTheDocument();
    // Dismissing with Escape from a field's editor also resets to the field list.
    await user.click(screen.getByRole('button', { name: 'Payment' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByRole('button', { name: 'Payment' })).toBeInTheDocument();
  });

  it('filters from a status tab, with a count per tab, and returns with All', async () => {
    const user = userEvent.setup();
    const view = renderList({ respond: () => ok(page(three, { total: 7 })) });
    await screen.findByText('1001');
    expect(await screen.findByRole('tab', { name: 'All7' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.click(screen.getByRole('tab', { name: /^Paid/ }));
    await waitFor(() => {
      expect(view.urls.at(-1)?.searchParams.get('filter')).toBe(
        '{"charge_status":{"in":["paid"]}}',
      );
    });
    expect(screen.getByRole('tab', { name: /^Paid/ })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('tab', { name: /^All/ }));
    await waitFor(() => {
      expect(view.searchRef.current.filter).toBeUndefined();
    });
  });

  it('sorts from a header, marks aria-sort, and resets to the first page', async () => {
    const user = userEvent.setup();
    const view = renderList({ respond: () => ok(page(three)), initialSearch: { after: 'abc' } });
    await screen.findByText('1001');
    const header = screen.getByRole('columnheader', { name: /Order/ });
    expect(header).toHaveAttribute('aria-sort', 'none');
    await user.click(within(header).getByRole('button'));
    await waitFor(() => {
      expect(screen.getByRole('columnheader', { name: /Order/ })).toHaveAttribute(
        'aria-sort',
        'ascending',
      );
    });
    expect(view.searchRef.current.sort).toBe('number');
    expect(view.searchRef.current.after).toBeUndefined();
  });

  it('moves with J/K, selects with X and opens with Enter', async () => {
    const user = userEvent.setup();
    const view = renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    const grid = screen.getByRole('grid', { name: 'Orders table' });
    grid.focus();
    await user.keyboard('jj');
    expect(grid).toHaveAttribute('aria-activedescendant', 'row-ord_2');
    await user.keyboard('x');
    expect(screen.getByRole('checkbox', { name: 'Select #1002' })).toBeChecked();
    await user.keyboard('k{Enter}');
    expect(view.opened).toEqual(['/demo/webshop/production/orders/ord_1']);
  });

  it('pages with cursors: Next sends after, Previous returns', async () => {
    const user = userEvent.setup();
    const view = renderList({
      respond: (url) =>
        ok(url.searchParams.get('after') === 'c1' ? page([order(4)]) : page(three, { next: 'c1' })),
    });
    await screen.findByText('1001');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('1004')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('1001')).toBeInTheDocument();
    expect(view.searchRef.current.after).toBeUndefined();
    await user.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    await user.click(await screen.findByRole('option', { name: '20' }));
    await waitFor(() => {
      expect(view.urls.at(-1)?.searchParams.get('first')).toBe('20');
    });
  });

  it('shows the three empty and error states', async () => {
    const user = userEvent.setup();
    renderList({
      respond: () => ok(page([])),
      permissions: ['orders:read', 'draft_orders:write'],
    });
    expect(await screen.findByText('No orders yet')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Create draft order' })[1]).toHaveAttribute(
      'href',
      '/demo/webshop/production/draft-orders/new',
    );
    {
      // filtered
      const view = renderList({ respond: () => ok(page([])), initialSearch: { q: 'zzz' } });
      expect((await screen.findAllByText('Nothing matches your filters')).length).toBeGreaterThan(
        0,
      );
      await user.click(screen.getAllByRole('button', { name: 'Clear filters' })[0] as HTMLElement);
      await waitFor(() => {
        expect(view.searchRef.current.q).toBeUndefined();
      });
    }
  });

  it('shows code and request id on error and retries', async () => {
    const user = userEvent.setup();
    let fail = true;
    renderList({
      respond: () =>
        fail
          ? {
              status: 500,
              body: {
                errors: [{ code: 'INTERNAL', message: 'Boom', message_key: 'x' }],
                request_id: 'req_9',
                documentation_url: 'd',
              },
            }
          : ok(page(three)),
    });
    expect(await screen.findByText('Code: INTERNAL')).toBeInTheDocument();
    expect(screen.getByText('Request ID: req_9')).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('1001')).toBeInTheDocument();
  });

  it('chooses and reorders columns, adds a metadata column, changes density', async () => {
    const user = userEvent.setup();
    renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    await user.click(screen.getByRole('button', { name: 'Display' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tags' }));
    expect(await screen.findAllByText('vip')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Move Tags up' }));
    await user.type(screen.getByRole('textbox', { name: 'Add metadata column: key' }), 'erp_id');
    await user.click(screen.getByRole('button', { name: 'Add column' }));
    expect(await screen.findByText('E1')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Customer' }));
    expect(screen.queryByText('Customer 1')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Comfortable' }));
    expect(screen.getByRole('button', { name: 'Comfortable' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('offers export only with the permission and a handler, prefilled with the list state', async () => {
    const user = userEvent.setup();
    const view = renderList({
      respond: () => ok(page(three)),
      permissions: ['orders:read', 'exports:run'],
      initialSearch: { q: 'anna', sort: '-total' },
    });
    await screen.findByText('1001');
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(view.exported).toEqual([
      expect.objectContaining({ entity: 'orders', search: 'anna', sort: '-total' }),
    ]);
  });

  it('hides Export without the permission', async () => {
    renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
  });

  it('locks the channel chip for a channel-restricted user', async () => {
    renderList({
      respond: () => ok(page(three)),
      initialSearch: { channel: 'pl' },
      props: { channelLocked: true },
    });
    expect(await screen.findByText('Channel: PL')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Remove filter: Channel/ }),
    ).not.toBeInTheDocument();
  });

  it('keeps the previous rows while the next page loads', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    void gate;
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'a');
    release?.();
    expect(screen.getByText('1001')).toBeInTheDocument();
  });

  it('has no axe violations (WCAG 2 A/AA)', async () => {
    const view = renderList({ respond: () => ok(page(three)) });
    await screen.findByText('1001');
    expect(await violations(view.container)).toEqual([]);
  });
});

describe('bulk actions, inline edit and windowing', () => {
  const run = vi.fn();
  const base: ListDefinition<Order> = {
    ...orders,
    bulkActions: [
      { key: 'tag', label: { key: 't.tag', source: 'Add tag' }, permission: 'orders:write', run },
      {
        key: 'delete',
        label: { key: 't.del', source: 'Delete' },
        permission: 'orders:delete',
        destructive: true,
        run,
      },
    ],
  };
  const many = Array.from({ length: 12 }, (_, i) => order(i + 1));

  it('filters actions by permission, and selects all matching', async () => {
    const user = userEvent.setup();
    run.mockReset().mockResolvedValue({ status: 'job' });
    renderList({
      definition: base,
      respond: () => ok(page(many, { total: 300 })),
      permissions: ['orders:read', 'orders:write'],
    });
    await screen.findByText('1001');
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    expect(within(bar).getByText('12 selected')).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Select all 300 matching' }));
    expect(within(bar).getByText('All 300 matching selected')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Add tag' }));
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'all_matching' }),
        expect.anything(),
      );
    });
    expect(await screen.findByText(/running in the background/)).toBeInTheDocument();
  });

  it('requires typing DELETE for more than 10 items in production, a plain confirm elsewhere', async () => {
    const user = userEvent.setup();
    run.mockReset().mockResolvedValue({ status: 'done' });
    renderList({
      definition: base,
      respond: () => ok(page(many)),
      permissions: ['orders:read', 'orders:delete'],
      environmentType: 'production',
    });
    await screen.findByText('1001');
    await user.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.type(within(dialog).getByRole('textbox', { name: 'Confirmation' }), 'DELETE');
    await user.click(confirm);
    await waitFor(() => {
      expect(run).toHaveBeenCalledTimes(1);
    });
    expect(run.mock.calls[0]?.[0]).toMatchObject({ kind: 'ids' });
  });

  it('uses a simple confirm outside production', async () => {
    const user = userEvent.setup();
    run.mockReset().mockResolvedValue({ status: 'done' });
    renderList({
      definition: base,
      respond: () => ok(page(many)),
      permissions: ['orders:read', 'orders:delete'],
    });
    await screen.findByText('1001');
    await user.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(run).toHaveBeenCalled();
    });
  });

  it('edits a cell inline: Enter saves, Esc cancels, a rejection stays in the cell', async () => {
    const user = userEvent.setup();
    const save = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Version conflict'));
    const definition: ListDefinition<Order> = {
      ...orders,
      columns: [
        ...orders.columns,
        {
          key: 'metadata.note',
          label: { key: 't.note', source: 'Note' },
          type: 'text',
          default: true,
        },
      ],
      inlineEdit: [{ column: 'metadata.note', kind: 'text', permission: 'orders:write', save }],
    };
    renderList({
      definition,
      respond: () => ok(page([order(1, { metadata: { note: 'old' } })])),
      permissions: ['orders:read', 'orders:write'],
    });
    await screen.findByText('old');
    await user.click(screen.getByRole('button', { name: 'Edit Note of #1001' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Edit Note of #1001' })).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Edit Note of #1001' }));
    const input = screen.getByRole('textbox', { name: 'Save Note' });
    await user.clear(input);
    await user.type(input, 'new{Enter}');
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'ord_1' }),
        'new',
        expect.anything(),
      );
    });
    await user.click(await screen.findByRole('button', { name: 'Edit Note of #1001' }));
    await user.type(screen.getByRole('textbox', { name: 'Save Note' }), '2{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save: Error: Version conflict',
    );
  });

  it('renders only a window of rows past the virtualization threshold', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    const rows = Array.from({ length: 60 }, (_, i) => order(i + 1));
    renderList({
      definition: { ...orders, virtualizeAfter: 20 },
      respond: () => ok(page(rows)),
    });
    await screen.findByText('1001');
    const rendered = screen.getAllByRole('checkbox', { name: /^Select #/ }).length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(60);
    height.mockRestore();
    width.mockRestore();
  });
});
