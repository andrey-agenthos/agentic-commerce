import { describe, expect, it } from 'vitest';
import { parseSearch, stringifySearch } from '../../src/app/search';

describe('list state in the URL (F25 8.2)', () => {
  it('keeps every value as the text it was written as', () => {
    expect(parseSearch('?q=1042&filter=eyJhIjoxfQ&channel=chn_pl')).toEqual({
      q: '1042',
      filter: 'eyJhIjoxfQ',
      channel: 'chn_pl',
    });
  });

  it('round-trips and drops empty values', () => {
    const search = { q: '1042', sort: '-created_at', view: '' };
    expect(stringifySearch(search)).toBe('?q=1042&sort=-created_at');
    expect(parseSearch(stringifySearch(search))).toEqual({ q: '1042', sort: '-created_at' });
  });

  it('is empty without state', () => {
    expect(stringifySearch({})).toBe('');
  });
});
