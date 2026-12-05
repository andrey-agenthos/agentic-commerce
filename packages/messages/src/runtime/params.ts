// F26 BR-F26-23: typed parameters of deferred messages. A message stored now and shown later is
// `{message_key, params}`; the viewer's runtime renders it in their language and formatting locale.

/** A parameter value as it is stored: plain JSON, never rendered text (except `string`). */
export type DeferredParam =
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'number'; readonly value: number }
  /** `amount` is the canonical decimal string; the currency's own minor units apply when shown. */
  | { readonly kind: 'money'; readonly amount: string; readonly currency: string }
  /** ISO 8601, UTC. Shown in the viewer's time zone. */
  | { readonly kind: 'date'; readonly value: string }
  | { readonly kind: 'datetime'; readonly value: string }
  /** `enum` is `<namespace>.<enum_name>` (e.g. `orders.payment_status`); shown as its label (BR-F26-05). */
  | { readonly kind: 'enum_ref'; readonly enum: string; readonly value: string }
  /** Shown as the stored label snapshot; a client may turn it into a link. */
  | {
      readonly kind: 'entity_ref';
      readonly entity_type: string;
      readonly id: string;
      readonly label: string;
    }
  /** Nested message, at most {@link MAX_MESSAGE_REF_DEPTH} levels deep. */
  | {
      readonly kind: 'message_ref';
      readonly key: string;
      readonly params?: DeferredParams | undefined;
    }
  | { readonly kind: 'list'; readonly items: readonly DeferredParam[] };

export type DeferredParams = Readonly<Record<string, DeferredParam>>;

/** What is stored in place of rendered text (BR-F26-22). */
export interface DeferredMessage {
  readonly message_key: string;
  readonly params?: DeferredParams | undefined;
}

export const MAX_MESSAGE_REF_DEPTH = 2;

/** A value a message can be formatted with directly. */
export type PlainParam = string | number | Date;

/** Values accepted by the translators: plain values or typed deferred params. */
export type MessageParams = Readonly<Record<string, PlainParam | DeferredParam>>;

export function isDeferredParam(value: unknown): value is DeferredParam {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Date) &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

/** The key of an enum value's label (BR-F26-05): `orders.payment_status` + `paid` → `orders.enum.payment_status.paid`. */
export function enumLabelKey(enumName: string, value: string): string {
  const dot = enumName.indexOf('.');
  const namespace = dot === -1 ? enumName : enumName.slice(0, dot);
  const name = dot === -1 ? '' : enumName.slice(dot + 1).replaceAll('.', '_');
  return `${namespace}.enum.${name}.${value}`;
}
