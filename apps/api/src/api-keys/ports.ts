import type { OperationRegistry } from '@commerce/contracts';

export const API_KEY_OPTIONS = Symbol('API_KEY_OPTIONS');
export const PERMISSION_CATALOG = Symbol('PERMISSION_CATALOG');
export const API_KEY_EVENTS = Symbol('API_KEY_EVENTS');

export type ApiKeyOptions = {
  /** Secret mixed into every token hash (BR-F04-03). `id` is stored as `hash_key_id`. */
  pepper: { id: string; secret: string };
  /** Origins of the dashboard; secret keys may be used from these (BR-F04-11). */
  dashboardOrigins: readonly string[];
};

/**
 * The environment permission codes (F02 §11.2). F02 owns and seeds the catalog; until then it is
 * read from the operations the registry declares, which is the set a `secret` key must cover
 * (BR-F04-05: new permissions reach secret keys automatically).
 */
export type PermissionCatalog = {
  environmentPermissions(): ReadonlySet<string>;
};

export function registryPermissionCatalog(registry: OperationRegistry): PermissionCatalog {
  return {
    environmentPermissions: () =>
      new Set(
        registry
          .list()
          .filter((operation) => operation.surface === 'admin')
          .flatMap((operation) => operation.permissions),
      ),
  };
}

export type ApiKeyEventName = 'api_key.created' | 'api_key.updated' | 'api_key.revoked';

/**
 * Domain events and audit entries of key operations (F04 §10). F04.8 provides the outbox and F02.10
 * the audit write path; until they are merged this port is a no-op, and the handlers already call
 * it inside the operation's transaction, which is where both must be written.
 */
export type ApiKeyEvents = {
  emit(name: ApiKeyEventName, payload: Readonly<Record<string, unknown>>): Promise<void>;
};

export class NoopApiKeyEvents implements ApiKeyEvents {
  emit(): Promise<void> {
    return Promise.resolve();
  }
}
