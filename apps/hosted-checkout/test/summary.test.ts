import { describe, expect, it } from 'vitest';
import type { Call } from '../src/lib/payment';
import { changeQuantity, isEditable, tendersOf } from '../src/lib/summary';

// F30.6: the order summary's line steps and tender rows follow F15's own checkout.

function recorder() {
  const requests: { path: string; body: unknown }[] = [];
  const call: Call = <T>(_method: unknown, path: string, body: unknown) => {
    requests.push({ path, body });
    return Promise.resolve({} as T);
  };
  return { call, requests };
}

describe('order summary (F30.6)', () => {
  it('steps the quantity and removes the line at its last unit', async () => {
    const { call, requests } = recorder();
    await changeQuantity(call, 'chk_1', { id: 'cl_1', quantity: 2 }, 1);
    await changeQuantity(call, 'chk_1', { id: 'cl_1', quantity: 2 }, -1);
    await changeQuantity(call, 'chk_1', { id: 'cl_1', quantity: 1 }, -1);
    expect(requests).toEqual([
      { path: '/checkout/chk_1/lines/update', body: { lines: [{ line_id: 'cl_1', quantity: 3 }] } },
      { path: '/checkout/chk_1/lines/update', body: { lines: [{ line_id: 'cl_1', quantity: 1 }] } },
      { path: '/checkout/chk_1/lines/delete', body: { line_ids: ['cl_1'] } },
    ]);
  });

  it('offers no controls on gift and bundle component lines', () => {
    const line = { is_gift: false, bundle_parent_line_id: null };
    expect(isEditable(line)).toBe(true);
    expect(isEditable({ ...line, is_gift: true })).toBe(false);
    expect(isEditable({ ...line, bundle_parent_line_id: 'cl_parent' })).toBe(false);
  });

  it('shows the amount due once gift cards or store credit pay part of the total', () => {
    const none = { gift_card_applied: '0.00', store_credit_applied: '0.00' };
    expect(tendersOf(none).showAmountDue).toBe(false);
    expect(tendersOf({ ...none, gift_card_applied: '20.00' })).toEqual({
      giftCards: 20,
      storeCredit: 0,
      showAmountDue: true,
    });
  });
});
