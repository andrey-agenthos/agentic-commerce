import { SETTING_TEXTS, type ExitCondition } from '@commerce/contracts';
import { editorMessages as m } from './editor-messages';

const EMAIL = { property: 'channel', operator: 'eq', value: 'email' } as const;

/** The stops the editor can switch on and off; anything else is kept as it is. */
export const STOPS = [
  { event: 'order.created', where: [], label: m.stopOrder },
  { event: 'order.cancelled', where: [], label: m.stopCancelled },
  { event: 'order.return.received', where: [], label: m.stopReturned },
  {
    event: 'messaging.consent.changed',
    where: [EMAIL, { property: 'new_status', operator: 'eq', value: 'unsubscribed' }],
    label: m.stopUnsubscribed,
  },
] as const;

export const same = (a: ExitCondition, stop: (typeof STOPS)[number]) =>
  a.event === stop.event &&
  JSON.stringify(a.where.map((w) => [w.property, w.operator, w.value]).sort()) ===
    JSON.stringify(stop.where.map((w) => [w.property, w.operator, w.value]).sort());

export const POLICIES = ['never', 'after_cooldown', 'always'] as const;
export const POLICY_TEXT = {
  never: SETTING_TEXTS.how_often_once,
  after_cooldown: SETTING_TEXTS.how_often_after,
  always: SETTING_TEXTS.how_often_always,
};
