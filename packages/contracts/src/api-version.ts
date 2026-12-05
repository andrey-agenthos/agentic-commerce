import { ApiError } from './errors.js';

/** What the platform knows about API versions (9.3.4, 8.15). Dates `YYYY-MM-DD`, one per quarter at most. */
export type ApiVersionCatalog = {
  /** The newest stable version; the default when nothing pins one. */
  latest: string;
  supported: readonly string[];
  /** Still served; responses carry Deprecation and Sunset headers. ISO dates. */
  deprecated: Readonly<Record<string, { deprecatedOn: string; sunsetOn: string }>>;
  /** Retired. Requests get API_VERSION_SUNSET. */
  sunset: readonly string[];
};

/** Single version until the first breaking change ships (F04.1 scope). */
export const API_VERSIONS: ApiVersionCatalog = {
  latest: '2026-12-01',
  supported: ['2026-12-01'],
  deprecated: {},
  sunset: [],
};

/** `unstable` is available in non-production environments only (9.3.4). */
export const UNSTABLE_API_VERSION = 'unstable';

const VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type ResolvedApiVersion = {
  version: string;
  /** Response headers: API-Version, and Deprecation/Sunset/Link for a deprecated version. */
  headers: Record<string, string>;
};

/**
 * `API-Version` header, else the version pinned on the credential or app, else the environment
 * default, else the latest (8.15).
 */
export function resolveApiVersion(
  input: {
    header: string | undefined;
    pinned?: string | undefined;
    environmentDefault?: string | undefined;
    allowUnstable: boolean;
    documentationBaseUrl: string;
  },
  catalog: ApiVersionCatalog = API_VERSIONS,
): ResolvedApiVersion {
  const requested = input.header ?? input.pinned ?? input.environmentDefault ?? catalog.latest;
  const fieldName = input.header === undefined ? undefined : 'API-Version';
  const field = fieldName === undefined ? {} : { field: fieldName };

  if (requested === UNSTABLE_API_VERSION) {
    if (!input.allowUnstable) {
      throw new ApiError({
        code: 'UNSUPPORTED_API_VERSION',
        ...field,
        details: { reason: 'unstable_not_available_in_production' },
      });
    }
    return { version: requested, headers: { 'API-Version': requested } };
  }
  if (catalog.sunset.includes(requested)) {
    throw new ApiError({ code: 'API_VERSION_SUNSET', ...field, details: { version: requested } });
  }
  if (!VERSION_PATTERN.test(requested) || !catalog.supported.includes(requested)) {
    throw new ApiError({
      code: 'UNSUPPORTED_API_VERSION',
      ...field,
      details: { supported: [...catalog.supported], latest: catalog.latest },
    });
  }

  const headers: Record<string, string> = { 'API-Version': requested };
  const deprecation = Object.hasOwn(catalog.deprecated, requested)
    ? catalog.deprecated[requested]
    : undefined;
  if (deprecation) {
    // RFC 9745 Deprecation (structured-field date), RFC 8594 Sunset (HTTP-date).
    headers['Deprecation'] = `@${Math.floor(Date.parse(deprecation.deprecatedOn) / 1000)}`;
    headers['Sunset'] = new Date(deprecation.sunsetOn).toUTCString();
    headers['Link'] = `<${input.documentationBaseUrl}/changelog#${requested}>; rel="deprecation"`;
  }
  return { version: requested, headers };
}
