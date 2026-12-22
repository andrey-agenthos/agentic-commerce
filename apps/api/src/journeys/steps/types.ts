// F19 §8.8 step handlers (EP-2): functions from a JSON input to a JSON result, keyed by
// `enrollment:node:visit`. They know nothing about waits, timers, queues or the loop that calls
// them. In Temporal terms these are the activities.
import type { JourneyNode } from '@commerce/contracts';

export type StepContext = {
  /** `{ type, subject, data, occurred_at }` of what started the enrollment. */
  trigger: {
    type: string;
    subject: { type: string | null; id: string | null };
    data: Record<string, unknown>;
    occurred_at: string;
  };
  /** Later events of a `merge` automation (at most 20). */
  events: { type: string; data: Record<string, unknown> }[];
  /** Outputs of earlier steps by step key (`journey.data.<key>`). */
  data: Record<string, unknown>;
  /** Codes issued by earlier steps by step key (`coupons.<key>`). */
  coupons: Record<string, CouponValue>;
  /** Step key of the code issued last (`coupon`); the order of `coupons` keys means nothing. */
  last_coupon?: string;
};

export type CouponValue = {
  code: string;
  voucher_code_id: string;
  voucher_id: string;
  expires_at: string | null;
  value_display: string | null;
};

export type StepInput = {
  /** `enrollment:node:visit`: what every external effect carries. */
  key: string;
  organization_id: string;
  environment_id: string;
  enrollment_id: string;
  journey: {
    id: string;
    version_id: string;
    message_class: 'marketing' | 'transactional';
    default_topic_id: string | null;
  };
  node: JourneyNode;
  /** The graph of the version the enrollment runs. */
  nodes: JourneyNode[];
  customer_id: string;
  is_test: boolean;
  context: StepContext;
  now: string;
};

export type StepResult = {
  port: string;
  /** Kept with the step's log; no secrets or personal data. */
  output?: Record<string, unknown>;
  skip_reason?: string;
  coupon?: CouponValue;
  messages_sent?: number;
  /** The enrollment ends here instead (the cart or order is gone). */
  exit?: { reason: 'exit_condition'; detail: Record<string, unknown> };
};

export type StepHandler = (input: StepInput) => Promise<StepResult>;
export type StepHandlers = Record<string, StepHandler>;
