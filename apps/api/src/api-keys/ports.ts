import { decodePublicId, type EventActorType, type OperationRegistry } from '@commerce/contracts';
import { emitEvent } from '@commerce/events';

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

export type ApiKeyEventName =
  | 'api_key.created'
  | 'api_key.updated'
  | 'api_key.rotated'
  | 'api_key.revoked'
  | 'api_key.expiring'
  | 'api_key.expired';

export type ApiKeyEventPayload = Readonly<Record<string, unknown>> & {
  api_key: { id: string; [field: string]: unknown };
  actor?: { type: string; id: string | null };
  request_id?: string;
};

/**
 * Domain events of key operations (F04 §10): written to the outbox inside the operation's
 * transaction (`OutboxApiKeyEvents`); the sweeper writes its own inside the key's environment scope.
 */
export type ApiKeyEvents = {
  emit(name: ApiKeyEventName, payload: ApiKeyEventPayload): Promise<void>;
};

export class NoopApiKeyEvents implements ApiKeyEvents {
  emit(): Promise<void> {
    return Promise.resolve();
  }
}

export class OutboxApiKeyEvents implements ApiKeyEvents {
  async emit(name: ApiKeyEventName, payload: ApiKeyEventPayload): Promise<void> {
    const subject = decodePublicId('key', payload.api_key.id);
    if (!subject) throw new Error(`Not a key id: ${payload.api_key.id}`);
    const { actor, request_id: requestId, ...data } = payload;
    await emitEvent({
      type: name,
      subject: { id: subject },
      data,
      actor: (actor ?? { type: 'system', id: null }) as { type: EventActorType; id: string | null },
      ...(requestId ? { correlationId: requestId } : {}),
    });
  }
}

/** Warnings to staff and developer contacts (F04 §8.8 BR-F04-08); F25 supplies the real sender. */
export const API_KEY_NOTIFIER = Symbol('API_KEY_NOTIFIER');
export type ApiKeyNotifier = {
  expiring(notice: {
    environmentId: string;
    keyId: string;
    name: string;
    endsAt: Date;
    stage: 14 | 1;
  }): Promise<void>;
};
export class NoopApiKeyNotifier implements ApiKeyNotifier {
  expiring(): Promise<void> {
    return Promise.resolve();
  }
}
