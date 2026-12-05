// F26 BR-F26-22/23: what is stored in place of rendered text, and the typed params it carries.
// The TypeScript types are the ones of `@commerce/messages/runtime`, which renders them.
import type { DeferredMessage, DeferredParam, DeferredParams } from '@commerce/messages/runtime';
import { z } from 'zod';

export const MESSAGE_KEY_PATTERN_SOURCE =
  '^[a-z][a-z0-9_]{1,31}(\\.[a-z0-9_]+){0,4}\\.([a-z0-9_]+|[A-Z][A-Z0-9_]*)$';
const MessageKeySchema = z.string().regex(new RegExp(MESSAGE_KEY_PATTERN_SOURCE)).max(160);

/** The item cap keeps a stored list from growing without bound. */
const MAX_LIST_ITEMS = 50;

export const DeferredParamSchema: z.ZodType<DeferredParam> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('string'), value: z.string().max(2000) }),
    z.object({ kind: z.literal('number'), value: z.number() }),
    z.object({
      kind: z.literal('money'),
      amount: z.string().regex(/^-?\d+(\.\d+)?$/),
      currency: z.string().regex(/^[A-Z]{3}$/),
    }),
    z.object({ kind: z.literal('date'), value: z.iso.date() }),
    z.object({ kind: z.literal('datetime'), value: z.iso.datetime() }),
    z.object({
      kind: z.literal('enum_ref'),
      enum: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/),
      value: z.string().max(64),
    }),
    z.object({
      kind: z.literal('entity_ref'),
      entity_type: z.string().max(64),
      id: z.string().max(64),
      label: z.string().max(2000),
    }),
    z.object({
      kind: z.literal('message_ref'),
      key: MessageKeySchema,
      params: DeferredParamsSchema.optional(),
    }),
    z.object({ kind: z.literal('list'), items: z.array(DeferredParamSchema).max(MAX_LIST_ITEMS) }),
  ]),
);

export const DeferredParamsSchema: z.ZodType<DeferredParams> = z.lazy(() =>
  z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), DeferredParamSchema),
);

/** The column/field shape of anything stored now and shown later (activity, notifications, job results). */
export const DeferredMessageSchema: z.ZodType<DeferredMessage> = z.object({
  message_key: MessageKeySchema,
  params: DeferredParamsSchema.optional(),
});

/** Builds a stored message with typed params; the one helper modules use instead of rendering text. */
export function deferred<const K extends string>(
  key: K,
  params?: DeferredParams,
): { message_key: K; params?: DeferredParams } {
  return params === undefined ? { message_key: key } : { message_key: key, params };
}

export const param = {
  string: (value: string): DeferredParam => ({ kind: 'string', value }),
  number: (value: number): DeferredParam => ({ kind: 'number', value }),
  money: (amount: string, currency: string): DeferredParam => ({ kind: 'money', amount, currency }),
  date: (value: string): DeferredParam => ({ kind: 'date', value }),
  datetime: (value: string): DeferredParam => ({ kind: 'datetime', value }),
  enumRef: (enumName: string, value: string): DeferredParam => ({
    kind: 'enum_ref',
    enum: enumName,
    value,
  }),
  entityRef: (entityType: string, id: string, label: string): DeferredParam => ({
    kind: 'entity_ref',
    entity_type: entityType,
    id,
    label,
  }),
  message: (key: string, params?: DeferredParams): DeferredParam =>
    params === undefined ? { kind: 'message_ref', key } : { kind: 'message_ref', key, params },
  list: (items: readonly DeferredParam[]): DeferredParam => ({ kind: 'list', items }),
} as const;
