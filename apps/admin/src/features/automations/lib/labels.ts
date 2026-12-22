import { TRIGGER_TEXTS, type TriggerConfig } from '@commerce/contracts';
import type { StatusTone } from '../../../shared/ui';

const EVENT_STARTS: Record<string, keyof typeof TRIGGER_TEXTS> = {
  'checkout.abandoned': 'checkout_abandoned',
  'messaging.consent.changed': 'consent_subscribed',
  'order.fulfillment.delivered': 'order_delivered',
  'order.created': 'order_created',
  'order.paid': 'order_paid',
};

/** The plain sentence for what starts an automation, or nothing for a start set through the API. */
export function startKey(trigger: TriggerConfig | undefined): keyof typeof TRIGGER_TEXTS | null {
  if (!trigger) return null;
  if (trigger.type === 'segment_entered') return 'segment_entered';
  return EVENT_STARTS[trigger.event] ?? null;
}

export function startText(trigger: TriggerConfig | undefined) {
  const key = startKey(trigger);
  return key ? TRIGGER_TEXTS[key] : null;
}

export const STATE_TONES: Record<string, StatusTone> = {
  active: 'ok',
  paused: 'warn',
  stopped: 'neutral',
  draft: 'neutral',
  archived: 'neutral',
  not_set_up: 'neutral',
};
