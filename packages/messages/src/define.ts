import type { MessageDefinition, MessageDescriptor } from './types.js';

/**
 * Declares one UI message (F26 §8.8 item 1). The call is read statically by the extractor
 * (`commerce-messages extract`), so every argument must be a literal: no variables, no spreads,
 * no computed keys. At runtime it only returns the descriptor the F26 runtimes render.
 *
 * ```ts
 * export const refundButton = defineMessage({
 *   key: 'orders.detail.refund_button',
 *   source: 'Refund',
 *   description: 'Button on the order page that opens the refund dialog.',
 *   ui_element: 'button',
 *   max_length: 20,
 * });
 * ```
 */
export function defineMessage<const K extends string>(
  definition: MessageDefinition<K>,
): MessageDescriptor<K> {
  return { key: definition.key, source: definition.source };
}

/**
 * References a declared key by its literal, for code that stores or returns a key without
 * rendering it (error envelopes, deferred messages, BR-F26-22). The check step fails when the key
 * is not declared anywhere.
 */
export function messageKey<const K extends string>(key: K): K {
  return key;
}
