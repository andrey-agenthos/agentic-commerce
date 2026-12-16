import { describe, expect, it } from 'vitest';
import {
  chipsToFilterText,
  decodeFilter,
  decodeSort,
  encodeFilter,
  encodeSort,
  listInputFor,
  parseListState,
} from '../src/shared/list/list-state';
import { sampleOrdersList as ordersList } from './sample-orders-list';

describe('list state in the URL (F25 8.2)', () => {
  it('round-trips filter chips through base64url, including non-ASCII values', () => {
    const chips = [
      { field: 'charge_status', op: 'in' as const, value: ['paid', 'unpaid'] },
      { field: 'tags', op: 'eq' as const, value: 'żółć' },
    ];
    const text = encodeFilter(chips);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeFilter(text)).toEqual(chips);
  });

  it('treats a damaged filter as no filter', () => {
    expect(decodeFilter('%%%')).toEqual([]);
    expect(decodeFilter(encodeFilter([]))).toEqual([]);
  });

  it('reads and writes sort as -field,field', () => {
    expect(decodeSort('-created_at,number')).toEqual([
      { field: 'created_at', direction: 'desc' },
      { field: 'number', direction: 'asc' },
    ]);
    expect(encodeSort(decodeSort('-created_at,number'))).toBe('-created_at,number');
  });

  it('builds the list operation input: JSON text for filter and sort (F04 9.3.3)', () => {
    const state = parseListState(
      {
        q: 'anna',
        size: '20',
        channel: 'pl',
        sort: '-total',
        filter: encodeFilter([
          { field: 'charge_status', op: 'in', value: ['paid'] },
          { field: 'tags', op: 'eq', value: 'vip' },
        ]),
      },
      ordersList,
    );
    expect(listInputFor(state)).toEqual({
      first: 20,
      include_total: true,
      search: 'anna',
      channel: 'pl',
      sort: '[{"field":"total","direction":"desc"}]',
      filter: chipsToFilterText(state.chips),
    });
    expect(JSON.parse(chipsToFilterText(state.chips) ?? '')).toEqual({
      and: [{ charge_status: { in: ['paid'] } }, { tags: { eq: 'vip' } }],
    });
  });

  it('ignores a page size the list does not offer', () => {
    expect(parseListState({ size: '7' }, ordersList).size).toBe(50);
  });
});
