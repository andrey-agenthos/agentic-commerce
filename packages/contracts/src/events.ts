import { z } from 'zod';
import { API_VERSIONS } from './api-version.js';
import { toJsonSchema, type JsonSchema } from './json-schema.js';

/**
 * Event declarations (F04 §5.19, 01 §9). Code is the source of truth: a module declares each
 * event it emits once, and the deploy seeds `event_type_definition` from the declarations. The
 * outbox (`@commerce/events`) refuses to emit an undeclared type or a payload that does not
 * match its schema.
 */

export const EVENT_TYPE_PATTERN = /^[a-z_]+(\.[a-z_]+){1,3}$/;
export const MAX_EVENT_PAYLOAD_BYTES = 1024 * 1024;
const PERMISSION_PATTERN = /^[a-z][a-z0-9_.]*:[a-z][a-z0-9_]*$/;
const MODULE_PATTERN = /^F\d{2}$/;

/** The consumer catalog of F04 §9.9.3. A consumer key outside it is a mistake. */
export const CONSUMER_KEYS = [
  'webhooks',
  'automation',
  'search_indexer',
  'analytics',
  'recommendations',
  'loyalty',
  'integrations',
  'cache_purge',
  'audit_projection',
  'catalog_membership',
  'collection_membership',
  'inventory_availability',
  'inventory_privacy',
  'search_privacy',
  'layout_cleanup',
  'discount_catalog',
  'channel_price_rules',
  'wishlist_alerts',
  'review_requests',
  'journeys',
  'attribution',
  'url_redirect_auto',
  'gift_card_purchase',
  'gift_card_delivery',
] as const;
export type ConsumerKey = (typeof CONSUMER_KEYS)[number];

export const EVENT_ACTOR_TYPES = [
  'user',
  'app',
  'api_key',
  'customer',
  'system',
  'automation',
  'agent',
] as const;
export type EventActorType = (typeof EVENT_ACTOR_TYPES)[number];

export type EventDefinitionInput<D extends z.ZodType = z.ZodType> = {
  /** `order.fulfillment.created`: `[a-z_]` segments, two to four. */
  type: string;
  schemaVersion?: number;
  /** `F01` … `F30`: the feature module that emits it. */
  emitterModule: string;
  /** What `subject.id` identifies, e.g. `order`. */
  subjectType: string;
  description: string;
  /** The payload `data` in the latest schema version. */
  data: D;
  /** Must validate against `data`; used by test sends and the simulator. */
  sample: z.input<D>;
  /** Needed to subscribe to or receive the event (`orders:read`). */
  requiredPermission: string;
  containsPii?: boolean;
  /** Internal events (`cache.purge_requested`) are not offered to webhooks. */
  webhookSubscribable?: boolean;
  /**
   * The payload carries a one-time secret (F14 §10.1 🔑, e.g. a password-reset token). A webhook
   * endpoint receives it only when it subscribes to the exact type, never through a wildcard.
   */
  sensitive?: boolean;
  /** `channel_id` is always set. */
  channelScoped?: boolean;
  introducedInApiVersion?: string;
};

export type EventDefinition<D extends z.ZodType = z.ZodType> = Readonly<
  Required<EventDefinitionInput<D>>
>;

export function defineEvent<D extends z.ZodType>(def: EventDefinitionInput<D>): EventDefinition<D> {
  const fail = (reason: string): never => {
    throw new TypeError(`Event "${def.type}": ${reason}`);
  };
  if (!EVENT_TYPE_PATTERN.test(def.type)) {
    fail('the type must match ^[a-z_]+(\\.[a-z_]+){1,3}$ (e.g. order.fulfillment.created).');
  }
  if (!MODULE_PATTERN.test(def.emitterModule)) fail('emitterModule must look like "F04".');
  if (!PERMISSION_PATTERN.test(def.requiredPermission)) {
    fail(`"${def.requiredPermission}" is not a <resource>:<action> permission code.`);
  }
  if (def.subjectType.trim() === '' || def.description.trim() === '') {
    fail('subjectType and description are required.');
  }
  const schemaVersion = def.schemaVersion ?? 1;
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) fail('schemaVersion must be ≥ 1.');
  const sample = def.data.safeParse(def.sample);
  if (!sample.success) fail(`the sample payload does not validate: ${sample.error.message}`);
  return {
    type: def.type,
    schemaVersion,
    emitterModule: def.emitterModule,
    subjectType: def.subjectType,
    description: def.description,
    data: def.data,
    sample: def.sample,
    requiredPermission: def.requiredPermission,
    containsPii: def.containsPii ?? false,
    webhookSubscribable: def.webhookSubscribable ?? true,
    sensitive: def.sensitive ?? false,
    channelScoped: def.channelScoped ?? false,
    introducedInApiVersion: def.introducedInApiVersion ?? API_VERSIONS.latest,
  };
}

export class EventRegistry {
  readonly #byType = new Map<string, EventDefinition>();

  register<D extends z.ZodType>(definition: EventDefinition<D>): EventDefinition<D> {
    if (this.#byType.has(definition.type)) {
      throw new Error(`Event "${definition.type}" is already declared.`);
    }
    this.#byType.set(definition.type, definition);
    return definition;
  }

  /** Shorthand for `register(defineEvent(def))`: how modules declare their events. */
  define<D extends z.ZodType>(def: EventDefinitionInput<D>): EventDefinition<D> {
    return this.register(defineEvent(def));
  }

  get(type: string): EventDefinition | undefined {
    return this.#byType.get(type);
  }

  list(): EventDefinition[] {
    return [...this.#byType.values()];
  }
}

export function createEventRegistry(): EventRegistry {
  return new EventRegistry();
}

/** The platform's event declarations. Modules add theirs in `events/index.ts` of this package. */
export const eventRegistry = createEventRegistry();

/** The `event_type_definition` row of a declaration (F04 §5.19). */
export type EventTypeRow = {
  type: string;
  schemaVersion: number;
  emitterModule: string;
  subjectType: string;
  description: string;
  jsonSchema: JsonSchema;
  samplePayload: unknown;
  requiredPermission: string;
  containsPii: boolean;
  isWebhookSubscribable: boolean;
  isChannelScoped: boolean;
  introducedInApiVersion: string;
};

export function toEventTypeRow(definition: EventDefinition): EventTypeRow {
  return {
    type: definition.type,
    schemaVersion: definition.schemaVersion,
    emitterModule: definition.emitterModule,
    subjectType: definition.subjectType,
    description: definition.description,
    jsonSchema: toJsonSchema(definition.data, 'output'),
    samplePayload: definition.sample,
    requiredPermission: definition.requiredPermission,
    containsPii: definition.containsPii,
    isWebhookSubscribable: definition.webhookSubscribable,
    isChannelScoped: definition.channelScoped,
    introducedInApiVersion: definition.introducedInApiVersion,
  };
}

/** The message on the bus (01 §9.1) plus the ordering fields the relay assigns. */
export const EventEnvelopeSchema = z.object({
  id: z.string(),
  type: z.string(),
  schema_version: z.number().int(),
  occurred_at: z.string(),
  organization_id: z.string(),
  environment_id: z.string(),
  actor: z.object({ type: z.enum(EVENT_ACTOR_TYPES), id: z.string().nullable() }),
  subject: z.object({ type: z.string(), id: z.string() }),
  /** Strictly increasing per environment in publication order (8.8). */
  sequence: z.number().int(),
  /** Strictly increasing per subject (BR-F04-81). */
  subject_sequence: z.number().int(),
  channel_id: z.string().nullable(),
  data: z.unknown(),
  changes: z.record(z.string(), z.unknown()).nullable(),
  correlation_id: z.string().nullable(),
  causation_id: z.string().nullable(),
  is_test: z.boolean(),
});
export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;
