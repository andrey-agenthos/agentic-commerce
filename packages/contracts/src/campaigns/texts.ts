// F19 §8.20.3–8.20.5 merchant texts for drop reasons, publishing problems, starts, steps and
// automation settings (slice F19.34). Every text is a literal message of the `campaigns` namespace. Codes stay technical; the words are plain.
import { defineMessage } from '@commerce/messages';

export const DROP_REASON_TEXTS = {
  no_consent: defineMessage({
    key: 'campaigns.drop.no_consent',
    source: "This customer hasn't agreed to marketing emails.",
    description: 'Why an email was not sent to a customer (reason code no_consent).',
    ui_element: 'message',
  }),
  suppressed: defineMessage({
    key: 'campaigns.drop.suppressed',
    source: 'This address is blocked because earlier emails bounced or were marked as spam.',
    description: 'Why an email was not sent to a customer (reason code suppressed).',
    ui_element: 'message',
  }),
  no_address: defineMessage({
    key: 'campaigns.drop.no_address',
    source: "We don't have an email address for this customer.",
    description: 'Why an email was not sent to a customer (reason code no_address).',
    ui_element: 'message',
  }),
  frequency_cap: defineMessage({
    key: 'campaigns.drop.frequency_cap',
    source: 'This customer already got as many marketing emails as your limit allows.',
    description: 'Why an email was not sent to a customer (reason code frequency_cap).',
    ui_element: 'message',
  }),
  quiet_hours_expired: defineMessage({
    key: 'campaigns.drop.quiet_hours_expired',
    source: 'It stayed outside the sending hours for too long.',
    description: 'Why an email was not sent to a customer (reason code quiet_hours_expired).',
    ui_element: 'message',
  }),
  sandbox_blocked: defineMessage({
    key: 'campaigns.drop.sandbox_blocked',
    source: 'This is a test store, and the address is not on the list of test addresses.',
    description: 'Why an email was not sent to a customer (reason code sandbox_blocked).',
    ui_element: 'message',
  }),
  marketing_paused: defineMessage({
    key: 'campaigns.drop.marketing_paused',
    source: 'Marketing emails are paused for this store.',
    description: 'Why an email was not sent to a customer (reason code marketing_paused).',
    ui_element: 'message',
  }),
  sunset: defineMessage({
    key: 'campaigns.drop.sunset',
    source: "This customer hasn't opened an email in a long time, so we stopped sending.",
    description: 'Why an email was not sent to a customer (reason code sunset).',
    ui_element: 'message',
  }),
  invalid_address: defineMessage({
    key: 'campaigns.drop.invalid_address',
    source: "The email address doesn't work.",
    description: 'Why an email was not sent to a customer (reason code invalid_address).',
    ui_element: 'message',
  }),
  render_error: defineMessage({
    key: 'campaigns.drop.render_error',
    source: "Something in this email couldn't be filled in.",
    description: 'Why an email was not sent to a customer (reason code render_error).',
    ui_element: 'message',
  }),
  aborted_by_template: defineMessage({
    key: 'campaigns.drop.aborted_by_template',
    source: 'The email stopped itself because something it needs was missing.',
    description: 'Why an email was not sent to a customer (reason code aborted_by_template).',
    ui_element: 'message',
  }),
  skip_condition: defineMessage({
    key: 'campaigns.drop.skip_condition',
    source: 'The email no longer made sense, for example the code was already used.',
    description: 'Why an email was not sent to a customer (reason code skip_condition).',
    ui_element: 'message',
  }),
  duplicate: defineMessage({
    key: 'campaigns.drop.duplicate',
    source: 'This customer already got this email.',
    description: 'Why an email was not sent to a customer (reason code duplicate).',
    ui_element: 'message',
  }),
  holdout: defineMessage({
    key: 'campaigns.drop.holdout',
    source: 'This customer is in the comparison group that gets nothing.',
    description: 'Why an email was not sent to a customer (reason code holdout).',
    ui_element: 'message',
  }),
  plan_limit: defineMessage({
    key: 'campaigns.drop.plan_limit',
    source: "Your plan's sending limit is used up.",
    description: 'Why an email was not sent to a customer (reason code plan_limit).',
    ui_element: 'message',
  }),
  channel_not_configured: defineMessage({
    key: 'campaigns.drop.channel_not_configured',
    source: "Email sending isn't set up yet.",
    description: 'Why an email was not sent to a customer (reason code channel_not_configured).',
    ui_element: 'message',
  }),
  sender_unverified: defineMessage({
    key: 'campaigns.drop.sender_unverified',
    source: "Your sending address isn't confirmed yet.",
    description: 'Why an email was not sent to a customer (reason code sender_unverified).',
    ui_element: 'message',
  }),
  person_deleted: defineMessage({
    key: 'campaigns.drop.person_deleted',
    source: 'This customer was deleted.',
    description: 'Why an email was not sent to a customer (reason code person_deleted).',
    ui_element: 'message',
  }),
  broadcast_cancelled: defineMessage({
    key: 'campaigns.drop.broadcast_cancelled',
    source: 'The email was cancelled before it was sent.',
    description: 'Why an email was not sent to a customer (reason code broadcast_cancelled).',
    ui_element: 'message',
  }),
} as const;

export const PROBLEM_TEXTS = {
  JRN_NO_TRIGGER: defineMessage({
    key: 'campaigns.problem.jrn_no_trigger',
    source: 'Choose what starts this automation.',
    description: 'What to fix before an automation can be turned on (code JRN_NO_TRIGGER).',
    ui_element: 'message',
  }),
  JRN_TRIGGER_EVENT_UNKNOWN: defineMessage({
    key: 'campaigns.problem.jrn_trigger_event_unknown',
    source: "The thing that starts this automation hasn't happened in your store yet.",
    description:
      'What to fix before an automation can be turned on (code JRN_TRIGGER_EVENT_UNKNOWN).',
    ui_element: 'message',
  }),
  JRN_UNREACHABLE_NODE: defineMessage({
    key: 'campaigns.problem.jrn_unreachable_node',
    source: 'Connect this step, or remove it.',
    description: 'What to fix before an automation can be turned on (code JRN_UNREACHABLE_NODE).',
    ui_element: 'message',
  }),
  JRN_CYCLE: defineMessage({
    key: 'campaigns.problem.jrn_cycle',
    source: "Steps can't lead back to an earlier step.",
    description: 'What to fix before an automation can be turned on (code JRN_CYCLE).',
    ui_element: 'message',
  }),
  JRN_PORT_REQUIRED: defineMessage({
    key: 'campaigns.problem.jrn_port_required',
    source: 'Choose what happens when the answer is No.',
    description: 'What to fix before an automation can be turned on (code JRN_PORT_REQUIRED).',
    ui_element: 'message',
  }),
  JRN_DANGLING_PORT: defineMessage({
    key: 'campaigns.problem.jrn_dangling_port',
    source: 'This path ends here.',
    description: 'What to fix before an automation can be turned on (code JRN_DANGLING_PORT).',
    ui_element: 'message',
  }),
  JRN_NODE_LIMIT: defineMessage({
    key: 'campaigns.problem.jrn_node_limit',
    source: 'This automation has too many steps. Remove a few.',
    description: 'What to fix before an automation can be turned on (code JRN_NODE_LIMIT).',
    ui_element: 'message',
  }),
  JRN_INVALID_CONFIG: defineMessage({
    key: 'campaigns.problem.jrn_invalid_config',
    source: 'Fill in what this step is missing.',
    description: 'What to fix before an automation can be turned on (code JRN_INVALID_CONFIG).',
    ui_element: 'message',
  }),
  JRN_MISSING_TEMPLATE: defineMessage({
    key: 'campaigns.problem.jrn_missing_template',
    source: 'This step has no email yet.',
    description: 'What to fix before an automation can be turned on (code JRN_MISSING_TEMPLATE).',
    ui_element: 'message',
  }),
  JRN_TEMPLATE_NOT_PUBLISHED: defineMessage({
    key: 'campaigns.problem.jrn_template_not_published',
    source: 'Save and finish the email of this step first.',
    description:
      'What to fix before an automation can be turned on (code JRN_TEMPLATE_NOT_PUBLISHED).',
    ui_element: 'message',
  }),
  JRN_TEMPLATE_CHANNEL_MISMATCH: defineMessage({
    key: 'campaigns.problem.jrn_template_channel_mismatch',
    source: 'Choose an email for this step.',
    description:
      'What to fix before an automation can be turned on (code JRN_TEMPLATE_CHANNEL_MISMATCH).',
    ui_element: 'message',
  }),
  JRN_TEMPLATE_CONTEXT_MISSING: defineMessage({
    key: 'campaigns.problem.jrn_template_context_missing',
    source: "This email shows cart items, but the automation doesn't start from a cart.",
    description:
      'What to fix before an automation can be turned on (code JRN_TEMPLATE_CONTEXT_MISSING).',
    ui_element: 'message',
  }),
  JRN_TOPIC_REQUIRED: defineMessage({
    key: 'campaigns.problem.jrn_topic_required',
    source: 'Choose the type of email.',
    description: 'What to fix before an automation can be turned on (code JRN_TOPIC_REQUIRED).',
    ui_element: 'message',
  }),
  JRN_SENDER_UNVERIFIED: defineMessage({
    key: 'campaigns.problem.jrn_sender_unverified',
    source: 'Confirm your sending address first.',
    description: 'What to fix before an automation can be turned on (code JRN_SENDER_UNVERIFIED).',
    ui_element: 'message',
  }),
  JRN_CHANNEL_NOT_CONFIGURED: defineMessage({
    key: 'campaigns.problem.jrn_channel_not_configured',
    source: 'Set up email sending first.',
    description:
      'What to fix before an automation can be turned on (code JRN_CHANNEL_NOT_CONFIGURED).',
    ui_element: 'message',
  }),
  JRN_SPLIT_PERCENT_SUM: defineMessage({
    key: 'campaigns.problem.jrn_split_percent_sum',
    source: 'The shares must add up to 100 %.',
    description: 'What to fix before an automation can be turned on (code JRN_SPLIT_PERCENT_SUM).',
    ui_element: 'message',
  }),
  JRN_WAIT_TOO_LONG: defineMessage({
    key: 'campaigns.problem.jrn_wait_too_long',
    source: 'A wait can be at most 365 days.',
    description: 'What to fix before an automation can be turned on (code JRN_WAIT_TOO_LONG).',
    ui_element: 'message',
  }),
  JRN_GOAL_WINDOW: defineMessage({
    key: 'campaigns.problem.jrn_goal_window',
    source: 'Results can be counted for at most 90 days.',
    description: 'What to fix before an automation can be turned on (code JRN_GOAL_WINDOW).',
    ui_element: 'message',
  }),
  JRN_SEGMENT_INVALID: defineMessage({
    key: 'campaigns.problem.jrn_segment_invalid',
    source: 'This audience was removed. Choose another.',
    description: 'What to fix before an automation can be turned on (code JRN_SEGMENT_INVALID).',
    ui_element: 'message',
  }),
  JRN_COUPON_TEMPLATE_INVALID: defineMessage({
    key: 'campaigns.problem.jrn_coupon_template_invalid',
    source: 'This discount is no longer active. Choose another.',
    description:
      'What to fix before an automation can be turned on (code JRN_COUPON_TEMPLATE_INVALID).',
    ui_element: 'message',
  }),
  JRN_COUPON_MISSING: defineMessage({
    key: 'campaigns.problem.jrn_coupon_missing',
    source:
      "This email shows a discount code, but not every customer gets one before it. Add 'Give a discount code' earlier, or remove the code from the email.",
    description: 'What to fix before an automation can be turned on (code JRN_COUPON_MISSING).',
    ui_element: 'message',
  }),
  JRN_COUPON_EXPIRES_EARLY: defineMessage({
    key: 'campaigns.problem.jrn_coupon_expires_early',
    source:
      'The code expires before this email is sent. Make the code valid for longer, or wait less.',
    description:
      'What to fix before an automation can be turned on (code JRN_COUPON_EXPIRES_EARLY).',
    ui_element: 'message',
  }),
  JRN_LOYALTY_PROGRAM_INACTIVE: defineMessage({
    key: 'campaigns.problem.jrn_loyalty_program_inactive',
    source: 'Turn on your loyalty programme first.',
    description:
      'What to fix before an automation can be turned on (code JRN_LOYALTY_PROGRAM_INACTIVE).',
    ui_element: 'message',
  }),
  JRN_WEBHOOK_URL_INVALID: defineMessage({
    key: 'campaigns.problem.jrn_webhook_url_invalid',
    source: 'Enter a web address that starts with https.',
    description:
      'What to fix before an automation can be turned on (code JRN_WEBHOOK_URL_INVALID).',
    ui_element: 'message',
  }),
  JRN_ORDER_ACTION_UNTRUSTED: defineMessage({
    key: 'campaigns.problem.jrn_order_action_untrusted',
    source: "This start can't change orders. Choose another start.",
    description:
      'What to fix before an automation can be turned on (code JRN_ORDER_ACTION_UNTRUSTED).',
    ui_element: 'message',
  }),
  JRN_PERMISSION_MISSING: defineMessage({
    key: 'campaigns.problem.jrn_permission_missing',
    source: "You aren't allowed to publish this step. Ask a colleague who is.",
    description: 'What to fix before an automation can be turned on (code JRN_PERMISSION_MISSING).',
    ui_element: 'message',
  }),
  JRN_ANONYMOUS_EMAIL_NODE: defineMessage({
    key: 'campaigns.problem.jrn_anonymous_email_node',
    source: "Visitors without an email address won't get the email.",
    description:
      'What to fix before an automation can be turned on (code JRN_ANONYMOUS_EMAIL_NODE).',
    ui_element: 'message',
  }),
  JRN_NO_EXIT_ON_ORDER: defineMessage({
    key: 'campaigns.problem.jrn_no_exit_on_order',
    source: 'Customers who order will keep getting these emails. Turn on stopping when they order.',
    description: 'What to fix before an automation can be turned on (code JRN_NO_EXIT_ON_ORDER).',
    ui_element: 'message',
  }),
  JRN_NO_MESSAGE: defineMessage({
    key: 'campaigns.problem.jrn_no_message',
    source: 'This automation sends nothing yet.',
    description: 'What to fix before an automation can be turned on (code JRN_NO_MESSAGE).',
    ui_element: 'message',
  }),
  JRN_TRANSACTIONAL_PROMO: defineMessage({
    key: 'campaigns.problem.jrn_transactional_promo',
    source: "Order emails shouldn't carry discounts or offers.",
    description:
      'What to fix before an automation can be turned on (code JRN_TRANSACTIONAL_PROMO).',
    ui_element: 'message',
  }),
  JRN_ENTRY_FILTER_EXPENSIVE: defineMessage({
    key: 'campaigns.problem.jrn_entry_filter_expensive',
    source: 'The rules for who gets in are complex and may be slow.',
    description:
      'What to fix before an automation can be turned on (code JRN_ENTRY_FILTER_EXPENSIVE).',
    ui_element: 'message',
  }),
} as const;

export const TRIGGER_TEXTS = {
  checkout_abandoned: defineMessage({
    key: 'campaigns.start.checkout_abandoned',
    source: 'A customer leaves items in their cart',
    description: "What starts an automation (checkout_abandoned), read after 'Starts when'.",
    ui_element: 'message',
  }),
  consent_subscribed: defineMessage({
    key: 'campaigns.start.consent_subscribed',
    source: 'A customer subscribes to your emails',
    description: "What starts an automation (consent_subscribed), read after 'Starts when'.",
    ui_element: 'message',
  }),
  order_delivered: defineMessage({
    key: 'campaigns.start.order_delivered',
    source: 'An order is delivered',
    description: "What starts an automation (order_delivered), read after 'Starts when'.",
    ui_element: 'message',
  }),
  order_created: defineMessage({
    key: 'campaigns.start.order_created',
    source: 'A customer places an order',
    description: "What starts an automation (order_created), read after 'Starts when'.",
    ui_element: 'message',
  }),
  order_paid: defineMessage({
    key: 'campaigns.start.order_paid',
    source: 'An order is paid',
    description: "What starts an automation (order_paid), read after 'Starts when'.",
    ui_element: 'message',
  }),
  segment_entered: defineMessage({
    key: 'campaigns.start.segment_entered',
    source: 'A customer joins an audience',
    description: "What starts an automation (segment_entered), read after 'Starts when'.",
    ui_element: 'message',
  }),
} as const;

export const STEP_TEXTS = {
  send_email: defineMessage({
    key: 'campaigns.step.send_email',
    source: 'Send an email',
    description: 'Name of an automation step (send_email).',
    ui_element: 'message',
  }),
  delay: defineMessage({
    key: 'campaigns.step.delay',
    source: 'Wait',
    description: 'Name of an automation step (delay).',
    ui_element: 'message',
  }),
  condition: defineMessage({
    key: 'campaigns.step.condition',
    source: 'Check',
    description: 'Name of an automation step (condition).',
    ui_element: 'message',
  }),
  issue_coupon: defineMessage({
    key: 'campaigns.step.issue_coupon',
    source: 'Give a discount code',
    description: 'Name of an automation step (issue_coupon).',
    ui_element: 'message',
  }),
} as const;

export const SETTING_TEXTS = {
  starts_when: defineMessage({
    key: 'campaigns.setting.starts_when',
    source: 'Starts when',
    description: 'Label or option of an automation setting (starts_when).',
    ui_element: 'message',
  }),
  stop_early_when: defineMessage({
    key: 'campaigns.setting.stop_early_when',
    source: 'Stop early when',
    description: 'Label or option of an automation setting (stop_early_when).',
    ui_element: 'message',
  }),
  result_order: defineMessage({
    key: 'campaigns.setting.result_order',
    source: 'Result: placed an order',
    description: 'Label or option of an automation setting (result_order).',
    ui_element: 'message',
  }),
  how_often: defineMessage({
    key: 'campaigns.setting.how_often',
    source: 'How often can the same customer get this?',
    description: 'Label or option of an automation setting (how_often).',
    ui_element: 'message',
  }),
  how_often_once: defineMessage({
    key: 'campaigns.setting.how_often_once',
    source: 'Only once',
    description: 'Label or option of an automation setting (how_often_once).',
    ui_element: 'message',
  }),
  how_often_after: defineMessage({
    key: 'campaigns.setting.how_often_after',
    source: 'Each time, with some days between',
    description: 'Label or option of an automation setting (how_often_after).',
    ui_element: 'message',
  }),
  how_often_always: defineMessage({
    key: 'campaigns.setting.how_often_always',
    source: 'Every time',
    description: 'Label or option of an automation setting (how_often_always).',
    ui_element: 'message',
  }),
  include_current: defineMessage({
    key: 'campaigns.setting.include_current',
    source: 'Include customers who already qualify',
    description: 'Label or option of an automation setting (include_current).',
    ui_element: 'message',
  }),
  sending_hours: defineMessage({
    key: 'campaigns.setting.sending_hours',
    source: 'Sending hours',
    description: 'Label or option of an automation setting (sending_hours).',
    ui_element: 'message',
  }),
  max_per_customer: defineMessage({
    key: 'campaigns.setting.max_per_customer',
    source: 'Most marketing emails per customer',
    description: 'Label or option of an automation setting (max_per_customer).',
    ui_element: 'message',
  }),
  type_of_email: defineMessage({
    key: 'campaigns.setting.type_of_email',
    source: 'Type of email',
    description: 'Label or option of an automation setting (type_of_email).',
    ui_element: 'message',
  }),
  answer_yes: defineMessage({
    key: 'campaigns.setting.answer_yes',
    source: 'Yes',
    description: 'Label or option of an automation setting (answer_yes).',
    ui_element: 'message',
  }),
  answer_no: defineMessage({
    key: 'campaigns.setting.answer_no',
    source: 'No',
    description: 'Label or option of an automation setting (answer_no).',
    ui_element: 'message',
  }),
} as const;

/** The skip reason `expired` (§8.20.4): not a drop reason, the message waited too long. */
export const EXPIRED_SKIP_TEXT = defineMessage({
  key: 'campaigns.drop.expired',
  source: 'It waited more than a day to be sent, so it was left out.',
  description: 'Why an email was not sent to a customer (it expired while waiting).',
  ui_element: 'message',
});
