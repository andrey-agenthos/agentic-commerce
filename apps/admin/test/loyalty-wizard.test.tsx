import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { BASE, PAGE_INFO, PROGRAM, TIER, json, renderLoyalty, type Call } from './loyalty-fixture';

type Body = Record<string, unknown>;
const bodyOf = (init?: RequestInit): Body =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as Body) : {};

/** A fake program store: created by step 1, changed by each later step (§12.1). */
function programApi() {
  let program: (typeof PROGRAM & Body) | null = null;
  const tiers: Body[] = [];
  return (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url.startsWith('/env/api/loyalty/program/activate')) {
      if (program === null) return undefined;
      program = { ...program, status: 'active' };
      return json(200, { ...program, enrolled_count: 3 });
    }
    if (url.startsWith('/env/api/loyalty/program/channels/')) {
      const row = {
        ...PROGRAM.channels[0],
        ...bodyOf(init),
        earn_points_per_unit: String(bodyOf(init)['earn_points_per_unit']),
      };
      if (program !== null) program = { ...program, channels: [row as never] };
      return json(200, row);
    }
    if (url.startsWith('/env/api/loyalty/program/simulate')) return undefined;
    if (url.startsWith('/env/api/loyalty/program') && method === 'POST') {
      program = { ...PROGRAM, ...bodyOf(init), channels: [] };
      return json(201, program);
    }
    if (url.startsWith('/env/api/loyalty/program') && method === 'PATCH') {
      if (program === null) return undefined;
      program = { ...program, ...bodyOf(init), version: program.version + 1 };
      return json(200, program);
    }
    if (url.startsWith('/env/api/loyalty/program')) {
      return program === null
        ? json(404, { errors: [{ code: 'NOT_FOUND', message: 'Not found' }] })
        : json(200, program);
    }
    if (url.startsWith('/env/api/loyalty/tiers') && method === 'POST') {
      const tier = {
        ...TIER,
        ...bodyOf(init),
        id: `ltr_${String(tiers.length + 1)}`,
        rank: tiers.length,
        retention_threshold_value: null,
        member_count: 0,
      };
      tiers.push(tier);
      return json(201, tier);
    }
    if (url.startsWith('/env/api/loyalty/tiers')) {
      return json(200, { items: tiers, page_info: PAGE_INFO });
    }
    return undefined;
  };
}

const posted = (calls: Call[], url: string) =>
  calls.filter((call) => call.url === url && call.body !== null).map((call) => call.body);
const next = () => userEvent.click(screen.getByRole('button', { name: 'Save and continue' }));

describe('loyalty setup wizard (F20 §12.1, F20.15)', () => {
  it('walks the tiered template through five steps to activation', async () => {
    const calls: Call[] = [];
    const { router } = renderLoyalty(null, ['loyalty:read', 'loyalty:write'], calls, {
      path: `${BASE}/loyalty/setup?template=tiered`,
      handle: programApi(),
    });
    const wizard = await screen.findByTestId('loyalty-wizard');
    expect(within(wizard).getByText('Step 1 of 5')).toBeTruthy();

    // Step 1: the name is required; the preview follows the points name.
    await next();
    expect((await screen.findByRole('alert')).textContent).toContain('Enter the program name.');
    expect(posted(calls, '/env/api/loyalty/program')).toEqual([]);
    await userEvent.type(within(wizard).getByLabelText('Program name'), 'Olymp Club');
    const plural = within(wizard).getByLabelText('Points name (plural)');
    await userEvent.clear(plural);
    await userEvent.type(plural, 'stars');
    expect(screen.getByTestId('loyalty-points-preview').textContent).toContain('120 stars');
    await userEvent.click(within(wizard).getByRole('radio', { name: /Opt-in/ }));
    await next();
    await waitFor(() => {
      expect(posted(calls, '/env/api/loyalty/program')[0]).toMatchObject({
        name: 'Olymp Club',
        points_name: 'stars',
        enrollment_mode: 'opt_in',
        liability_currency: 'PLN',
        liability_point_value_amount: '0.01',
        pending_mode: 'return_window',
        expiry_policy: 'fixed_lot',
      });
    });

    // Step 2: the channel table computes the return and flags a high cost.
    expect(await screen.findByRole('heading', { name: 'Earning and value' })).toBeTruthy();
    const economics = screen.getByTestId('loyalty-channel-economics');
    const earn = within(economics).getByLabelText('Points per 1.00 · Poland');
    await userEvent.clear(earn);
    await userEvent.type(earn, '12');
    expect(within(economics).getByText('High cost')).toBeTruthy();
    await userEvent.clear(earn);
    await userEvent.type(earn, '2');
    expect(within(economics).getByText('2 %')).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Shipping' }));
    await next();
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/program/channels/chn_pl_prod')?.body,
      ).toMatchObject({
        earn_points_per_unit: '2',
        point_value_amount: '0.01',
        is_enabled: true,
      });
    });
    expect(posted(calls, '/env/api/loyalty/program')).toContainEqual(
      expect.objectContaining({ earn_include_shipping: true, liability_currency: 'PLN' }),
    );

    // Step 3: expiry after inactivity with an extra reminder.
    expect(await screen.findByRole('heading', { name: 'Availability and expiry' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: /After months without a purchase/ }));
    const months = screen.getByLabelText('Months');
    await userEvent.clear(months);
    await userEvent.type(months, '24');
    await userEvent.click(screen.getByRole('button', { name: '14 days' }));
    await next();
    await waitFor(() => {
      expect(posted(calls, '/env/api/loyalty/program')).toContainEqual(
        expect.objectContaining({
          expiry_policy: 'inactivity',
          inactivity_months: 24,
          expiry_warning_days: [30, 14, 7],
        }),
      );
    });

    // Step 4: the template's ladder, base tier fixed at 0.
    expect(await screen.findByRole('heading', { name: 'Tiers' })).toBeTruthy();
    const ladder = screen.getByTestId('loyalty-wizard-tiers');
    expect(
      within(ladder)
        .getAllByLabelText('Tier name')
        .map((input) => (input as HTMLInputElement).value),
    ).toEqual(['Base', 'Silver', 'Gold']);
    await next();
    await waitFor(() => {
      expect(posted(calls, '/env/api/loyalty/tiers')).toEqual([
        expect.objectContaining({ name: 'Base', threshold_value: '0', earn_multiplier: '1' }),
        expect.objectContaining({
          name: 'Silver',
          threshold_value: '1000',
          earn_multiplier: '1.25',
        }),
        expect.objectContaining({ name: 'Gold', threshold_value: '3000', earn_multiplier: '1.5' }),
      ]);
    });
    expect(posted(calls, '/env/api/loyalty/program')).toContainEqual(
      expect.objectContaining({ tier_metric: 'points', tier_period: 'rolling_12_months' }),
    );

    // Step 5: suggested rewards and rules, then activation.
    expect(await screen.findByRole('heading', { name: 'Rewards and launch' })).toBeTruthy();
    const summary = screen.getByTestId('loyalty-launch-summary');
    expect(summary.textContent).toContain('Olymp Club');
    expect(await within(summary).findByText('Base, Silver, and Gold')).toBeTruthy();
    expect((await within(summary).findByText(/a month, if every customer/)).textContent).toMatch(
      /10\.00.*12 orders/,
    );
    expect(screen.getByRole('checkbox', { name: /500 stars/ })).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: /2,000 stars/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Review: 50 stars/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Activate' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith('/program/activate'))).toBe(true);
    });
    expect(posted(calls, '/env/api/loyalty/rewards')).toEqual([
      expect.objectContaining({
        reward_type: 'fixed_amount_off',
        points_cost: 1000,
        value_by_currency: { PLN: '10.00' },
      }),
    ]);
    expect(posted(calls, '/env/api/loyalty/earn-rules')).toEqual([
      expect.objectContaining({ rule_type: 'signup', award_mode: 'fixed', points_fixed: 100 }),
      expect.objectContaining({ rule_type: 'review', points_fixed: 50 }),
    ]);
    // Opt-in programs have nobody to backfill.
    expect(calls.find((call) => call.url.endsWith('/program/activate'))?.body).toEqual({
      backfill_existing_customers: false,
      backfill_historical_orders_days: 0,
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${BASE}/loyalty`);
    });
  });

  it('lists what blocks activation and keeps the draft', async () => {
    const calls: Call[] = [];
    renderLoyalty(PROGRAM, ['loyalty:read', 'loyalty:write'], calls, {
      path: `${BASE}/loyalty/setup?step=5`,
      handle: (url) =>
        url.endsWith('/program/activate')
          ? json(422, {
              errors: [
                {
                  code: 'INVALID',
                  message: 'Invalid',
                  details: { problems: ['no_enabled_channel'] },
                },
              ],
            })
          : undefined,
    });
    expect(await screen.findByRole('heading', { name: 'Rewards and launch' })).toBeTruthy();
    expect(
      screen.getByRole('checkbox', { name: 'Enroll existing registered customers now' }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Activate' }));
    const alert = await screen.findByText('Enable it in at least one channel (Settings).');
    expect(alert).toBeTruthy();
    expect(screen.getByTestId('loyalty-wizard')).toBeTruthy();
    // A retry does not create the suggested rewards a second time.
    const rewards = posted(calls, '/env/api/loyalty/rewards').length;
    await userEvent.click(screen.getByRole('button', { name: 'Activate' }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.endsWith('/program/activate'))).toHaveLength(2);
    });
    expect(posted(calls, '/env/api/loyalty/rewards')).toHaveLength(rewards);
  });

  it('continues a draft from the program page at step 2', async () => {
    const { router } = renderLoyalty(PROGRAM, ['loyalty:read', 'loyalty:write']);
    await userEvent.click(await screen.findByRole('button', { name: 'Continue setup' }));
    expect(await screen.findByRole('heading', { name: 'Earning and value' })).toBeTruthy();
    expect(router.state.location.search).toMatchObject({ step: '2' });
    // The saved channel economics come back into the table.
    expect(screen.getByLabelText<HTMLInputElement>('Points per 1.00 · Poland').value).toBe(
      '12.0000',
    );
  });
});
