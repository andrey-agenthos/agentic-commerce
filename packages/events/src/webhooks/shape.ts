import { encodePublicId, API_VERSIONS, type EventEnvelope } from '@commerce/contracts';

/** F04 §8.11 payload shaping. */

export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

export type ShapeConfig = {
  api_version: string | null;
  payload_mode: 'full' | 'thin';
  fields: readonly string[] | null;
};

const SUBJECT_PREFIX: Record<string, string> = {
  order: 'ord',
  product: 'prd',
  variant: 'var',
  customer: 'cus',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  warehouse: 'whs',
  channel: 'chn',
  api_key: 'key',
  webhook_endpoint: 'whe',
  organization: 'org',
  member: 'mem',
  invitation: 'inv',
  role: 'rol',
};

/** The public id of an event's subject; unknown subject types fall back to their first three letters. */
export function publicSubjectId(type: string, uuid: string): string {
  return encodePublicId(SUBJECT_PREFIX[type] ?? type.replaceAll('_', '').slice(0, 3), uuid);
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pick(value: unknown, path: string[]): unknown {
  if (Array.isArray(value)) return value.map((item) => pick(item, path));
  if (!isRecord(value) || path.length === 0) return value;
  const [head, ...rest] = path as [string, ...string[]];
  if (!(head in value)) return undefined;
  return { [head]: pick(value[head], rest) };
}

function merge(target: unknown, source: unknown): unknown {
  if (Array.isArray(target) && Array.isArray(source)) {
    return source.map((item, i) => merge(target[i], item));
  }
  if (isRecord(target) && isRecord(source)) {
    const out: Json = { ...target };
    for (const [key, value] of Object.entries(source)) out[key] = merge(out[key], value);
    return out;
  }
  return source ?? target;
}

/** Keeps only the listed dotted paths of `data` (arrays are traversed); `id` is always kept. */
export function selectFields(data: unknown, fields: readonly string[]): unknown {
  if (!isRecord(data)) return data;
  let out: unknown;
  for (const path of ['id', ...fields]) {
    const part = pick(data, path.split('.'));
    if (part !== undefined) out = merge(out, part);
  }
  return out ?? {};
}

/** `changes` keeps the entries whose top-level field is selected. */
function filterChanges(
  changes: Record<string, unknown> | null,
  fields: readonly string[],
): Record<string, unknown> | null {
  if (!changes) return changes;
  const tops = new Set(fields.map((f) => f.split('.')[0]));
  return Object.fromEntries(Object.entries(changes).filter(([key]) => tops.has(key)));
}

/** The envelope as a webhook sends it (01 §9.1 plus the additions of §8.11), before shaping. */
export function webhookEnvelope(event: EventEnvelope, apiVersion: string | null): Json {
  return {
    id: encodePublicId('evt', event.id),
    type: event.type,
    schema_version: event.schema_version,
    api_version: apiVersion ?? API_VERSIONS.latest,
    occurred_at: event.occurred_at,
    organization_id: encodePublicId('org', event.organization_id),
    environment_id: encodePublicId('env', event.environment_id),
    actor: event.actor,
    subject: {
      type: event.subject.type,
      id: publicSubjectId(event.subject.type, event.subject.id),
    },
    subject_sequence: event.subject_sequence,
    test: event.is_test,
    data: event.data,
    changes: event.changes,
    correlation_id: event.correlation_id,
    causation_id: event.causation_id,
  };
}

/** The body of a delivery and its size. The filter of a subscription sees the envelope *before* this. */
export function shape(
  event: EventEnvelope,
  config: ShapeConfig,
): { payload: Json; body: string; bytes: number } {
  const envelope = webhookEnvelope(event, config.api_version);
  if (config.payload_mode === 'thin') {
    envelope['data'] = { id: publicSubjectId(event.subject.type, event.subject.id) };
    envelope['changes'] = null;
  } else if (config.fields && config.fields.length > 0) {
    envelope['data'] = selectFields(event.data, config.fields);
    envelope['changes'] = filterChanges(event.changes, config.fields);
  }
  let body = JSON.stringify(envelope);
  if (Buffer.byteLength(body) > MAX_WEBHOOK_BODY_BYTES) {
    const id = publicSubjectId(event.subject.type, event.subject.id);
    envelope['data'] = {
      id,
      truncated: true,
      fetch: { operation: `${event.subject.type}.get`, id },
    };
    envelope['changes'] = null;
    body = JSON.stringify(envelope);
  }
  return { payload: envelope, body, bytes: Buffer.byteLength(body) };
}

/**
 * Does a subscription's event type (`order.paid`, `order.*`, `order.fulfillment.*`, `*`) match? A
 * sensitive event (F14 §10.1 🔑) matches only its exact type, never a wildcard.
 */
export function subscriptionMatches(
  pattern: string,
  type: string,
  options: { sensitive?: boolean } = {},
): boolean {
  if (pattern === type) return true;
  if (options.sensitive === true) return false;
  if (pattern === '*') return true;
  return pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1));
}
