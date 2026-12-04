import { describe, expect, it } from 'vitest';
import { API_VERSIONS, ApiError, resolveApiVersion, type ApiVersionCatalog } from '../src/index.js';

const docs = 'https://docs.example.test';
const base = { header: undefined, allowUnstable: false, documentationBaseUrl: docs };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof ApiError ? error.items[0]?.code : 'other';
  }
  return undefined;
}

describe('resolve_api_version (8.15)', () => {
  it('defaults to the latest version', () => {
    expect(resolveApiVersion(base)).toEqual({
      version: API_VERSIONS.latest,
      headers: { 'API-Version': API_VERSIONS.latest },
    });
  });

  it('prefers header over pinned over environment default', () => {
    const catalog: ApiVersionCatalog = {
      latest: '2026-12-01',
      supported: ['2026-03-01', '2026-06-01', '2026-12-01'],
      deprecated: {},
      sunset: [],
    };
    const pick = (extra: object) => resolveApiVersion({ ...base, ...extra }, catalog).version;
    expect(pick({ environmentDefault: '2026-03-01' })).toBe('2026-03-01');
    expect(pick({ environmentDefault: '2026-03-01', pinned: '2026-06-01' })).toBe('2026-06-01');
    expect(
      pick({ environmentDefault: '2026-03-01', pinned: '2026-06-01', header: '2026-12-01' }),
    ).toBe('2026-12-01');
  });

  it('rejects unknown and malformed versions', () => {
    expect(codeOf(() => resolveApiVersion({ ...base, header: '2020-01-01' }))).toBe(
      'UNSUPPORTED_API_VERSION',
    );
    expect(codeOf(() => resolveApiVersion({ ...base, header: 'latest' }))).toBe(
      'UNSUPPORTED_API_VERSION',
    );
  });

  it('answers a retired version with API_VERSION_SUNSET', () => {
    const catalog = { ...API_VERSIONS, sunset: ['2025-01-01'] };
    expect(codeOf(() => resolveApiVersion({ ...base, header: '2025-01-01' }, catalog))).toBe(
      'API_VERSION_SUNSET',
    );
  });

  it('allows unstable outside production only', () => {
    expect(resolveApiVersion({ ...base, header: 'unstable', allowUnstable: true }).version).toBe(
      'unstable',
    );
    expect(codeOf(() => resolveApiVersion({ ...base, header: 'unstable' }))).toBe(
      'UNSUPPORTED_API_VERSION',
    );
  });

  it('adds Deprecation, Sunset and Link for a deprecated version', () => {
    const catalog: ApiVersionCatalog = {
      latest: '2026-12-01',
      supported: ['2026-06-01', '2026-12-01'],
      deprecated: { '2026-06-01': { deprecatedOn: '2026-12-01', sunsetOn: '2027-06-01' } },
      sunset: [],
    };
    const { headers } = resolveApiVersion({ ...base, header: '2026-06-01' }, catalog);
    expect(headers['Deprecation']).toBe(`@${String(Date.UTC(2026, 11, 1) / 1000)}`);
    expect(headers['Sunset']).toBe('Tue, 01 Jun 2027 00:00:00 GMT');
    expect(headers['Link']).toBe(`<${docs}/changelog#2026-06-01>; rel="deprecation"`);
    expect(
      resolveApiVersion({ ...base, header: '2026-12-01' }, catalog).headers['Deprecation'],
    ).toBeUndefined();
  });
});
