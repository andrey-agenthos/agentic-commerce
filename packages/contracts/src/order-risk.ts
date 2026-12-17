import { defineMessage, type MessageDescriptor } from '@commerce/messages';

// F18 §8.15 the built-in risk signals (slice F18.15): code, weight of the fixed v1 score, severity
// and the F26 message of the label (`orders.risk_signal.<code>`). Apps send their own labels.

export type RiskSignalSeverity = 'info' | 'low' | 'medium' | 'high';

export const RISK_SIGNALS = {
  velocity_email: {
    weight: 35,
    severity: 'high',
    message: defineMessage({
      key: 'orders.risk_signal.velocity_email',
      source: 'More than 3 orders from this email address in the last hour.',
      description: 'Label of the built-in order risk signal velocity_email (order detail, API).',
      ui_element: 'message',
    }),
  },
  velocity_ip: {
    weight: 30,
    severity: 'high',
    message: defineMessage({
      key: 'orders.risk_signal.velocity_ip',
      source: 'More than 3 orders from this IP address in the last hour.',
      description: 'Label of the built-in order risk signal velocity_ip (order detail, API).',
      ui_element: 'message',
    }),
  },
  disposable_email: {
    weight: 25,
    severity: 'medium',
    message: defineMessage({
      key: 'orders.risk_signal.disposable_email',
      source: 'The email address uses a disposable email domain.',
      description: 'Label of the built-in order risk signal disposable_email (order detail, API).',
      ui_element: 'message',
    }),
  },
  first_order_high_value: {
    weight: 25,
    severity: 'medium',
    message: defineMessage({
      key: 'orders.risk_signal.first_order_high_value',
      source: 'First order of this customer, above the usual order value of the channel.',
      description:
        'Label of the built-in order risk signal first_order_high_value (order detail, API).',
      ui_element: 'message',
    }),
  },
  freight_forwarder: {
    weight: 25,
    severity: 'medium',
    message: defineMessage({
      key: 'orders.risk_signal.freight_forwarder',
      source: 'The shipping address belongs to a known freight forwarder.',
      description: 'Label of the built-in order risk signal freight_forwarder (order detail, API).',
      ui_element: 'message',
    }),
  },
  po_box_high_value: {
    weight: 20,
    severity: 'low',
    message: defineMessage({
      key: 'orders.risk_signal.po_box_high_value',
      source: 'A high-value order ships to a post office box.',
      description: 'Label of the built-in order risk signal po_box_high_value (order detail, API).',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<
  string,
  { weight: number; severity: RiskSignalSeverity; message: MessageDescriptor }
>;

export type RiskSignalCode = keyof typeof RISK_SIGNALS;

/** §8.15 level of a score: < 30 low, 30–69 medium, ≥ 70 high. */
export function riskLevelOf(score: number): 'low' | 'medium' | 'high' {
  if (score >= 70) return 'high';
  return score >= 30 ? 'medium' : 'low';
}
