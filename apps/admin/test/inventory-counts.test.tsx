import {
  parsePredicate,
  StocktakeDetailSchema,
  StockTransferSchema,
  WarehouseSchema,
} from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { json, page, variant as product } from './products-fixture';

const AT = '2026-12-10T09:00:00.000Z';
const refused = (status: number, code: string, message: string, details: unknown = null) =>
  json(status, {
    errors: [{ code, field: null, message, message_key: code, details }],
    request_id: 'req_1',
  });

const warehouse = (id: string, name: string) =>
  WarehouseSchema.parse({
    id,
    name,
    slug: id,
    description: null,
    address: {},
    country: 'BA',
    country_area: null,
    postal_code: null,
    latitude: null,
    longitude: null,
    email: null,
    phone: null,
    is_active: true,
    is_private: false,
    is_shipping_enabled: true,
    click_and_collect_option: 'disabled',
    pickup_instructions: null,
    pickup_ready_minutes: null,
    pickup_hold_days: null,
    opening_hours: {},
    timezone: 'Europe/Sarajevo',
    fulfillment_cutoff_time: null,
    processing_days: 0,
    business_days: [1, 2, 3, 4, 5],
    holidays: [],
    external_reference: null,
    translations: [],
    channels: [],
    readiness: { warnings: [] },
    stock_summary: { sku_count: 0, units_on_hand: 0, units_allocated: 0 },
    metadata: {},
    private_metadata: {},
    version: 1,
    deleted_at: null,
    created_at: AT,
    updated_at: AT,
  });
const VARIANTS = [
  product(1, { sku: 'HEX-5', display_name: 'Dumbbell 5 kg' }),
  product(2, { sku: 'HEX-10', display_name: 'Dumbbell 10 kg' }),
  product(3, { sku: 'MAT-1', display_name: 'Mat' }),
];

const stock = (id: string, at: { id: string; name: string }) => ({
  id,
  variant: {
    id: 'var_1',
    sku: 'HEX-5',
    name: '5 kg',
    product_id: 'prd_1',
    product_name: 'Dumbbell',
  },
  warehouse: at,
  quantity_on_hand: 3,
  quantity_allocated: 0,
  quantity_reserved: 0,
  quantity_incoming: 0,
  quantity_available: 3,
  quantity_sellable: 3,
  safety_stock: 0,
  low_stock_threshold: null,
  reorder_point: null,
  reorder_quantity: null,
  allow_backorder: null,
  backorder_limit: null,
  quantity_backordered: 0,
  bin_location: 'A-01',
  low_stock_alert_state: 'ok',
  last_counted_at: null,
  last_movement_at: null,
  last_synced_at: null,
  metadata: {},
  version: 1,
  created_at: AT,
  updated_at: AT,
});

const transferLine = (n: number, over: object = {}) => ({
  id: `stl_${String(n)}`,
  variant_id: `var_${String(n)}`,
  sku: VARIANTS[n - 1]?.sku ?? null,
  name: VARIANTS[n - 1]?.display_name ?? '',
  quantity: 5,
  quantity_received: 0,
  quantity_damaged: 0,
  quantity_lost: 0,
  quantity_remaining: 5,
  note: null,
  sort: n,
  ...over,
});
const TRANSFER = StockTransferSchema.parse({
  id: 'stt_1',
  number: 'TR-00001',
  status: 'in_transit',
  source_warehouse_id: 'wh_1',
  destination_warehouse_id: 'wh_2',
  expected_arrival_on: '2020-01-02',
  shipped_at: AT,
  received_at: null,
  cancelled_at: null,
  carrier: 'BH Pošta',
  tracking_number: 'BH1',
  tracking_url: null,
  note: null,
  total_quantity: 10,
  total_received: 0,
  total_damaged: 0,
  total_lost: 0,
  external_reference: null,
  version: 3,
  created_at: AT,
  updated_at: AT,
  lines: [transferLine(1), transferLine(2)],
});

const countLine = (n: number, over: object = {}) => ({
  id: `scl_${String(n)}`,
  variant_id: `var_${String(n)}`,
  sku: VARIANTS[n - 1]?.sku ?? null,
  name: VARIANTS[n - 1]?.display_name ?? '',
  bin_location: 'A-01',
  expected_quantity: null,
  counted_quantity: null,
  counted_at: null,
  system_quantity_at_count: null,
  adjustment_quantity: null,
  status: 'pending',
  is_added: false,
  note: null,
  ...over,
});
const TAKE = StocktakeDetailSchema.parse({
  id: 'stc_1',
  number: 'ST-00001',
  name: 'Weekly count',
  warehouse_id: 'wh_1',
  status: 'counting',
  scope: { type: 'full' },
  is_blind: true,
  include_zero_stock: false,
  snapshot_at: AT,
  started_at: AT,
  submitted_at: null,
  completed_at: null,
  cancelled_at: null,
  note: null,
  line_count: 2,
  counted_line_count: 0,
  variance_units_net: null,
  variance_units_abs: null,
  version: 2,
  created_at: AT,
  updated_at: AT,
  lines: [countLine(1), countLine(2)],
});

type Call = { url: string; body: Record<string, unknown> };
type Answers = Partial<Record<string, (body: Record<string, unknown>) => Response>>;

const PERMISSIONS = [
  'inventory:read',
  'inventory:transfer',
  'inventory:stocktake',
  'warehouses:read',
  'products:read',
];

function render(path: string, answers: Answers = {}, permissions = PERMISSIONS) {
  const calls: Call[] = [];
  renderDashboard(`/demo/webshop/production/inventory/${path}`, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const parsed = new URL(url, 'http://x.test');
      const route = parsed.pathname.replace('/env/api', '');
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Call['body']) : {};
      // As the API does: a filter it would refuse fails the test.
      const filter = parsed.searchParams.get('filter');
      if (filter) parsePredicate(JSON.parse(filter));
      if (method !== 'GET') calls.push({ url: route, body });
      else calls.push({ url: `${route}?${decodeURIComponent(parsed.search)}`, body });
      const answer = answers[`${method} ${route}`];
      if (answer) return answer(body);
      if (route === '/warehouse')
        return json(200, page([warehouse('wh_1', 'Main'), warehouse('wh_2', 'Shop')]));
      if (route === '/variant')
        return json(
          200,
          page(VARIANTS.filter((item) => !filter || filter.includes(`"${item.sku}"`))),
        );
      if (route === '/stock')
        return json(
          200,
          page([
            stock('stk_1', { id: 'wh_1', name: 'Main' }),
            ...(filter ? [] : [stock('stk_2', { id: 'wh_2', name: 'Shop' })]),
          ]),
        );
      if (route === '/stock-transfer') return json(200, page([TRANSFER]));
      if (route === '/stock-transfer/stt_1') return json(200, TRANSFER);
      if (route === '/stocktake') return json(200, page([TAKE]));
      if (route === '/stocktake/stc_1') return json(200, TAKE);
      return undefined;
    },
  });
  return calls;
}
const bodyOf = (calls: readonly Call[], url: string) =>
  calls.find((call) => call.url === url)?.body;

describe('transfers (F10 §12.7–12.8)', () => {
  it('lists transfers with their warehouses, units and overdue arrival', async () => {
    const calls = render('transfers');
    expect(await screen.findByText('Main → Shop')).toBeTruthy();
    expect(screen.getByText('0 / 10')).toBeTruthy();
    expect(screen.getByText('Overdue')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: /^Received/ }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('{"status":{"in":["received"]}}'))).toBe(true);
    });
  });

  it('creates from pasted SKUs, warns about short stock and blocks shipping it', async () => {
    const calls = render('transfers?item=new', {
      'POST /stock-transfer': () => json(201, { ...TRANSFER, status: 'draft' }),
    });
    const user = userEvent.setup();
    const dialog = await screen.findByRole('dialog', { name: 'New transfer' });
    const choose = async (field: string, name: string) => {
      await user.click(within(dialog).getByRole('combobox', { name: field }));
      await user.click(await screen.findByRole('option', { name }));
    };
    await choose('From warehouse', 'Main');
    await choose('To warehouse', 'Main');
    expect(within(dialog).getByText('Choose a different destination warehouse.')).toBeTruthy();
    await choose('To warehouse', 'Shop');
    await user.click(within(dialog).getByRole('button', { name: 'Paste SKUs and quantities' }));
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Paste SKUs and quantities' }),
      'HEX-5;4\nNOPE,1\nwhat',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add these items' }));
    expect(await within(dialog).findByText('Unknown SKU: NOPE')).toBeTruthy();
    expect(within(dialog).getByText('Lines that could not be read: what')).toBeTruthy();
    expect(await within(dialog).findByText('Only 3 available at Main')).toBeTruthy();
    const ship = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Ship transfer' });
    expect(ship.disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));
    await waitFor(() => {
      expect(bodyOf(calls, '/stock-transfer')).toMatchObject({
        source_warehouse_id: 'wh_1',
        destination_warehouse_id: 'wh_2',
        ship_now: false,
        lines: [{ variant_id: 'var_1', quantity: 4 }],
      });
    });
    expect(await screen.findByRole('dialog', { name: 'Transfer TR-00001' })).toBeTruthy();
  });

  it('receives scanned and damaged units, and never more than what remains', async () => {
    const calls = render('transfers?item=stt_1', {
      'POST /stock-transfer/stt_1/receive': () => json(200, TRANSFER),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Receive' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TR-00001' });
    const scan = within(dialog).getByLabelText('Scan or type a SKU');
    await user.type(scan, 'hex-5{Enter}hex-5{Enter}');
    await user.type(scan, 'MAT-1{Enter}');
    expect(await within(dialog).findByText('MAT-1 is not in this transfer.')).toBeTruthy();
    const damaged = within(dialog).getByLabelText('Damaged now of Dumbbell 5 kg');
    await user.clear(damaged);
    await user.type(damaged, '4');
    expect(within(dialog).getByText('At most 5 can still arrive.')).toBeTruthy();
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Receive units' });
    expect(submit.disabled).toBe(true);
    await user.clear(damaged);
    await user.type(damaged, '1');
    await user.click(submit);
    await waitFor(() => {
      expect(bodyOf(calls, '/stock-transfer/stt_1/receive')).toMatchObject({
        items: [{ line_id: 'stl_1', received: 2, damaged: 1 }],
      });
    });
  });

  it('names the SKUs that are short when shipping is refused (AC-F10-21)', async () => {
    render('transfers?item=stt_1', {
      'GET /stock-transfer/stt_1': () =>
        json(200, { ...TRANSFER, status: 'draft', shipped_at: null }),
      'POST /stock-transfer/stt_1/ship': () =>
        refused(409, 'TRANSFER_INSUFFICIENT_STOCK', 'x', {
          lines: [{ line_id: 'stl_1', sku: 'HEX-5', requested: 5, available: 3 }],
        }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Ship transfer' }));
    const confirm = await screen.findByRole('dialog', { name: 'Ship transfer' });
    expect(
      within(confirm).getByText(
        '10 units will be removed from Main and shown as incoming at Shop.',
      ),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Ship transfer' }));
    expect(await screen.findByText('Not enough stock at the source: HEX-5 (3 of 5).')).toBeTruthy();
  });

  it('closes a partly received transfer with a note and offers no cancel (AC-F10-22)', async () => {
    const calls = render('transfers?item=stt_1', {
      'GET /stock-transfer/stt_1': () =>
        json(200, { ...TRANSFER, status: 'partially_received', total_received: 1 }),
      'POST /stock-transfer/stt_1/close': () => json(200, { ...TRANSFER, status: 'received' }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Close transfer' }));
    expect(screen.queryByRole('button', { name: 'Cancel transfer' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'Close transfer' });
    await user.type(within(dialog).getByLabelText('What happened to the missing units'), 'Lost');
    await user.click(within(dialog).getByRole('button', { name: 'Close transfer' }));
    await waitFor(() => {
      expect(bodyOf(calls, '/stock-transfer/stt_1/close')).toEqual({ note: 'Lost' });
    });
  });

  it('starts a transfer from selected stock of one warehouse only', async () => {
    render('');
    const user = userEvent.setup();
    const boxes = await screen.findAllByRole('checkbox', { name: 'Select HEX-5' });
    for (const box of boxes) await user.click(box);
    await user.click(screen.getByRole('button', { name: 'Transfer selected' }));
    const mixed = await screen.findByRole('dialog', { name: 'Transfer selected' });
    expect(within(mixed).getByText(/^The selected rows are in different warehouses/)).toBeTruthy();
    await user.click(within(mixed).getByRole('button', { name: 'Close' }));
    const [, second] = boxes;
    if (!second) throw new Error('two rows expected');
    await user.click(second);
    await user.click(screen.getByRole('button', { name: 'Transfer selected' }));
    const dialog = await screen.findByRole('dialog', { name: 'New transfer' });
    expect(within(dialog).getByRole('combobox', { name: 'From warehouse' }).textContent).toBe(
      'Main',
    );
    expect(within(dialog).getByText('Dumbbell · 5 kg')).toBeTruthy();
  });

  it('shows a reader no actions', async () => {
    render('transfers?item=stt_1', {}, ['inventory:read']);
    const sheet = await screen.findByRole('dialog', { name: 'Transfer TR-00001' });
    expect(within(sheet).queryByRole('button', { name: 'Receive' })).toBeNull();
    expect(screen.queryByText('New transfer')).toBeNull();
  });
});

describe('stocktakes (F10 §12.9)', () => {
  it('needs a scope for a partial count, then creates and starts', async () => {
    const calls = render('stocktakes?item=new', {
      'POST /stocktake': () => json(201, { ...TAKE, status: 'draft', estimated_line_count: 2 }),
      'POST /stocktake/stc_1/start': () => json(200, TAKE),
    });
    const user = userEvent.setup();
    const dialog = await screen.findByRole('dialog', { name: 'New stocktake' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Warehouse' }));
    await user.click(await screen.findByRole('option', { name: 'Main' }));
    await user.type(within(dialog).getByLabelText('Name'), 'Weekly count');
    await user.click(within(dialog).getByRole('radio', { name: 'Part of the warehouse' }));
    const start = within(dialog).getByRole('button', { name: 'Save and start counting' });
    await user.click(start);
    expect(
      within(dialog).getByText('Choose at least one bin, product type or product to count.'),
    ).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Bins that start with'), 'A-01, B');
    await user.click(start);
    expect(await screen.findByRole('heading', { name: 'ST-00001 · Weekly count' })).toBeTruthy();
    expect(bodyOf(calls, '/stocktake')).toMatchObject({
      warehouse_id: 'wh_1',
      is_blind: true,
      scope: { type: 'partial', bin_prefixes: ['A-01', 'B'] },
    });
    expect(calls.some((call) => call.url === '/stocktake/stc_1/start')).toBe(true);
  });

  it('saves counts by itself, adds up scans and hides expected quantities (AC-F10-23)', async () => {
    let take = TAKE;
    const calls = render('stocktakes/stc_1', {
      'POST /stocktake/stc_1/record-counts': (body) => {
        const counts = body['counts'] as {
          variant_id: string;
          counted_quantity: number;
          mode: string;
        }[];
        const lines = take.lines.map((line) => {
          const found = counts.find((count) => count.variant_id === line.variant_id);
          if (!found) return line;
          const before = found.mode === 'add' ? (line.counted_quantity ?? 0) : 0;
          return {
            ...line,
            status: 'counted' as const,
            counted_quantity: before + found.counted_quantity,
          };
        });
        take = {
          ...take,
          lines,
          counted_line_count: lines.filter((line) => line.status === 'counted').length,
        };
        return json(200, take);
      },
    });
    const user = userEvent.setup();
    const input = await screen.findByLabelText<HTMLInputElement>('Count of Dumbbell 5 kg');
    expect(screen.queryByText(/Expected/)).toBeNull();
    await user.type(input, '1');
    expect(await screen.findByText('1 of 2 counted', {}, { timeout: 3000 })).toBeTruthy();
    // The line stays under "To count" while it is typed in.
    await user.type(input, '2');
    expect(input.value).toBe('12');
    await user.click(screen.getByRole('tab', { name: 'Add one' }));
    await user.type(screen.getByLabelText('Scan or type a SKU'), 'hex-10{Enter}hex-10{Enter}');
    expect(await screen.findByText('2 of 2 counted', {}, { timeout: 3000 })).toBeTruthy();
    const sent = calls
      .filter((call) => call.url.endsWith('/record-counts'))
      .flatMap((call) => call.body['counts']);
    expect(sent).toContainEqual({ variant_id: 'var_1', counted_quantity: 12, mode: 'set' });
    expect(take.lines.map((line) => line.counted_quantity)).toEqual([12, 2]);
  });

  it('keeps counts while there is no connection and does not submit without them', async () => {
    render('stocktakes/stc_1', {
      'POST /stocktake/stc_1/record-counts': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'One more of Dumbbell 5 kg' }));
    expect(
      await screen.findByText(
        'No connection. 1 count is kept here and saved when it returns.',
        {},
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Count of Dumbbell 5 kg').value).toBe('1');
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Submit for review' }).disabled,
    ).toBe(true);
  });

  it('offers to add a scanned product that is not on the list', async () => {
    const calls = render('stocktakes/stc_1', {
      'POST /stocktake/stc_1/record-counts': () => json(200, TAKE),
    });
    const user = userEvent.setup();
    const scan = await screen.findByLabelText('Scan or type a SKU');
    await user.type(scan, 'NOPE{Enter}');
    expect(await screen.findByText('No product has the code NOPE.')).toBeTruthy();
    await user.type(scan, 'MAT-1{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Add an item not on the list' });
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(bodyOf(calls, '/stocktake/stc_1/record-counts')).toEqual({
        counts: [{ variant_id: 'var_3', counted_quantity: 1 }],
        add_if_missing: true,
      });
    });
  });

  it('reviews the differences and completes with a policy for uncounted lines', async () => {
    const review = {
      ...TAKE,
      status: 'review',
      counted_line_count: 1,
      lines: [
        countLine(1, {
          status: 'counted',
          expected_quantity: 50,
          system_quantity_at_count: 47,
          counted_quantity: 45,
          adjustment_quantity: -2,
        }),
        countLine(2, { expected_quantity: 7 }),
      ],
    };
    const calls = render(
      'stocktakes/stc_1',
      {
        'GET /stocktake/stc_1': () => json(200, review),
        'GET /stocktake/stc_1/preview-variances': () => json(200, review),
        'POST /stocktake/stc_1/preview-variances': () => json(200, review),
        'POST /stocktake/stc_1/complete': () =>
          json(200, { ...review, status: 'completed', batch_id: 'b_1' }),
      },
      [...PERMISSIONS, 'inventory:stocktake_approve'],
    );
    const user = userEvent.setup();
    const row = await screen.findByRole('row', { name: /Dumbbell 5 kg/ });
    expect(
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['', 'Dumbbell 5 kgHEX-5', 'A-01', '50', '-3', '47', '45', '-2', 'Counted']);
    const complete = screen.getByRole<HTMLButtonElement>('button', { name: 'Complete stocktake' });
    expect(complete.disabled).toBe(true);
    await user.click(screen.getByRole('radio', { name: 'Count them as zero' }));
    await user.click(complete);
    const confirm = await screen.findByRole('dialog', { name: 'Complete stocktake' });
    expect(
      within(confirm).getByText(
        'The stock of 1 counted item is corrected. 1 uncounted item is set to zero. This cannot be undone.',
      ),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Complete stocktake' }));
    await waitFor(() => {
      expect(bodyOf(calls, '/stocktake/stc_1/complete')).toEqual({ uncounted_policy: 'zero' });
    });
  });

  it('exports the differences of a completed count', async () => {
    let exported: Blob | undefined;
    const create: unknown = Reflect.get(URL, 'createObjectURL');
    const revoke: unknown = Reflect.get(URL, 'revokeObjectURL');
    URL.createObjectURL = (blob: Blob) => {
      exported = blob;
      return 'blob:report';
    };
    URL.revokeObjectURL = () => undefined;
    try {
      render('stocktakes/stc_1', {
        'GET /stocktake/stc_1': () =>
          json(200, {
            ...TAKE,
            status: 'completed',
            completed_at: AT,
            variance_units_net: -2,
            variance_units_abs: 2,
            lines: [
              countLine(1, {
                sku: '=HEX',
                status: 'counted',
                expected_quantity: 50,
                system_quantity_at_count: 47,
                counted_quantity: 45,
                adjustment_quantity: -2,
              }),
            ],
          }),
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Export differences' }));
      const rows = (await exported?.text())?.trim().split(/\r?\n/) ?? [];
      expect(rows).toHaveLength(2);
      // A code that starts like a formula is kept as text.
      expect(rows[1]).toContain("'=HEX");
      expect(rows[1]).toContain('A-01,50,47,45,-2,Counted');
    } finally {
      Reflect.set(URL, 'createObjectURL', create);
      Reflect.set(URL, 'revokeObjectURL', revoke);
    }
  });

  it('tells a counter that the review waits for approval', async () => {
    render('stocktakes/stc_1', {
      'GET /stocktake/stc_1': () => json(200, { ...TAKE, status: 'review' }),
    });
    expect(
      await screen.findByText('Counting is finished. The stocktake waits for approval.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reopen counting' })).toBeNull();
  });
});
