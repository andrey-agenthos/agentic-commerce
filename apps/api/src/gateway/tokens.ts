export const GATEWAY_CONFIG = Symbol('GATEWAY_CONFIG');
export const OPERATION_REGISTRY = Symbol('OPERATION_REGISTRY');
export const ENVIRONMENT_RESOLVER = Symbol('ENVIRONMENT_RESOLVER');
export const AUTHENTICATOR = Symbol('AUTHENTICATOR');
export const ENTITLEMENT_READER = Symbol('ENTITLEMENT_READER');
export const RATE_LIMIT_STORE = Symbol('RATE_LIMIT_STORE');
/** The per-process `DeveloperSettingsReader` (F04.15): Storefront traffic switch, cache, request logs. */
export const DEVELOPER_SETTINGS_READER = Symbol('DEVELOPER_SETTINGS_READER');
/** Renders envelope messages in the request language (F26.4); absent means English. */
export const ERROR_LOCALIZER = Symbol('ERROR_LOCALIZER');

export type GatewayConfig = {
  /** `{platform}` of 9.1: the organization host is `api.{platform}`. */
  platformDomain: string;
  /** `https://docs.{platform}`, the base of `documentation_url`. */
  documentationBaseUrl: string;
  /** Signs pagination cursors (8.7). */
  cursorSigningKey: string;
};
