import { defineMessage } from '@commerce/messages';

// F19 §8.11 texts of the pages the tracking host serves (unsubscribe, double opt-in confirmation,
// hosted preference center). Rendered in the request language by the F26 server runtime.

export const CONSENT_PAGE = {
  unsubscribedTitle: defineMessage({
    key: 'automation.consent_page.unsubscribed_title',
    source: 'You have been unsubscribed',
    description:
      'Heading of the page a shopper sees after clicking the unsubscribe link of a marketing message.',
    ui_element: 'message',
  }),
  unsubscribedTopic: defineMessage({
    key: 'automation.consent_page.unsubscribed_topic',
    source: 'You will no longer receive {topic} messages.',
    description:
      'Body of the unsubscribe page when the link unsubscribed from one topic; {topic} is the topic name, e.g. Promotions.',
    ui_element: 'message',
    placeholders: [{ name: 'topic', type: 'string', example: 'Promotions' }],
  }),
  unsubscribedAll: defineMessage({
    key: 'automation.consent_page.unsubscribed_all',
    source: 'You will no longer receive marketing messages from us on this channel.',
    description:
      'Body of the unsubscribe page when the link unsubscribed from all marketing of the channel.',
    ui_element: 'message',
  }),
  managePreferences: defineMessage({
    key: 'automation.consent_page.manage_preferences',
    source: 'Manage preferences',
    description: 'Link from the unsubscribe page to the hosted preference center.',
    ui_element: 'message',
  }),
  confirmedTitle: defineMessage({
    key: 'automation.consent_page.confirmed_title',
    source: 'Your subscription is confirmed',
    description:
      'Heading of the page shown after the shopper clicks the double opt-in confirmation link.',
    ui_element: 'message',
  }),
  confirmedBody: defineMessage({
    key: 'automation.consent_page.confirmed_body',
    source: 'Thank you. You will now receive the messages you signed up for.',
    description: 'Body of the double opt-in confirmation page.',
    ui_element: 'message',
  }),
  invalidTitle: defineMessage({
    key: 'automation.consent_page.invalid_title',
    source: 'This link is not valid',
    description:
      'Heading of the page shown when an unsubscribe, confirmation or preferences link is invalid or expired.',
    ui_element: 'message',
  }),
  invalidBody: defineMessage({
    key: 'automation.consent_page.invalid_body',
    source: 'The link may have expired. Use the link in a more recent message.',
    description: 'Body of the invalid link page on the tracking host.',
    ui_element: 'message',
  }),
  preferencesTitle: defineMessage({
    key: 'automation.consent_page.preferences_title',
    source: 'Your communication preferences',
    description: 'Heading of the hosted preference center page.',
    ui_element: 'message',
  }),
  channelEmail: defineMessage({
    key: 'automation.consent_page.channel_email',
    source: 'Email',
    description: 'Section heading for email preferences on the hosted preference center.',
    ui_element: 'message',
  }),
  channelSms: defineMessage({
    key: 'automation.consent_page.channel_sms',
    source: 'SMS',
    description: 'Section heading for SMS preferences on the hosted preference center.',
    ui_element: 'message',
  }),
  channelWhatsapp: defineMessage({
    key: 'automation.consent_page.channel_whatsapp',
    source: 'WhatsApp',
    description: 'Section heading for WhatsApp preferences on the hosted preference center.',
    ui_element: 'message',
  }),
  channelViber: defineMessage({
    key: 'automation.consent_page.channel_viber',
    source: 'Viber',
    description: 'Section heading for Viber preferences on the hosted preference center.',
    ui_element: 'message',
  }),
  statusSubscribed: defineMessage({
    key: 'automation.consent_page.status_subscribed',
    source: 'Subscribed',
    description:
      'Status of a topic on the hosted preference center: the shopper receives these messages.',
    ui_element: 'message',
  }),
  statusNotSubscribed: defineMessage({
    key: 'automation.consent_page.status_not_subscribed',
    source: 'Not subscribed',
    description:
      'Status of a topic on the hosted preference center: the shopper does not receive these messages.',
    ui_element: 'message',
  }),
  statusPending: defineMessage({
    key: 'automation.consent_page.status_pending',
    source: 'Waiting for confirmation',
    description:
      'Status of a topic on the hosted preference center: the shopper still has to click the confirmation link.',
    ui_element: 'message',
  }),
  unsubscribeAll: defineMessage({
    key: 'automation.consent_page.unsubscribe_all',
    source: 'Unsubscribe from all marketing',
    description:
      'Link on the hosted preference center that unsubscribes the shopper from all marketing of one channel.',
    ui_element: 'message',
  }),
  subscribeTopic: defineMessage({
    key: 'automation.consent_page.subscribe',
    source: 'Subscribe',
    description: 'Button next to a type of email on the hosted preference page; starts sending it.',
    ui_element: 'button',
    max_length: 24,
  }),
  unsubscribeTopic: defineMessage({
    key: 'automation.consent_page.unsubscribe',
    source: 'Unsubscribe',
    description: 'Button next to a type of email on the hosted preference page; stops sending it.',
    ui_element: 'button',
    max_length: 24,
  }),
  saved: defineMessage({
    key: 'automation.consent_page.saved',
    source: 'Your choice has been saved.',
    description: 'Confirmation shown on the hosted preference page after a change.',
    ui_element: 'message',
  }),
} as const;
