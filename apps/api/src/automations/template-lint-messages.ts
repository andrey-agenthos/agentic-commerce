import { defineMessage, type MessageDescriptor } from '@commerce/messages';

// F19 §5.18 / §12.13 lint findings of message templates. API responses carry the source text and
// the key; the dashboard renders its own messages per code.

export const TEMPLATE_LINT_MESSAGES = {
  liquid_syntax: defineMessage({
    key: 'automation.template_lint.liquid_syntax',
    source: 'The Liquid code has a syntax error.',
    description:
      'Lint finding of a message template shown in the template editor: a Liquid tag or output cannot be parsed.',
    ui_element: 'message',
  }),
  missing_unsubscribe: defineMessage({
    key: 'automation.template_lint.missing_unsubscribe',
    source: 'Marketing emails must contain the unsubscribe link (links.unsubscribe_url).',
    description:
      'Lint finding of a message template shown in the template editor: a marketing email has no unsubscribe link.',
    ui_element: 'message',
  }),
  missing_address: defineMessage({
    key: 'automation.template_lint.missing_address',
    source: 'Marketing emails must show the store postal address (store.address).',
    description:
      'Lint finding of a message template shown in the template editor: a marketing email does not show the store address.',
    ui_element: 'message',
  }),
  missing_subject: defineMessage({
    key: 'automation.template_lint.missing_subject',
    source: 'The email has no subject.',
    description:
      'Lint finding of a message template shown in the template editor: the subject is empty.',
    ui_element: 'message',
  }),
  missing_alt: defineMessage({
    key: 'automation.template_lint.missing_alt',
    source: 'An image has no alternative text.',
    description:
      'Lint finding of a message template shown in the template editor: an image tag has no alt attribute.',
    ui_element: 'message',
  }),
  layout_missing_content: defineMessage({
    key: 'automation.template_lint.layout_missing_content',
    source: 'A layout must place the message with the content variable.',
    description:
      'Lint finding of a message template shown in the template editor: a layout does not contain the content placeholder.',
    ui_element: 'message',
  }),
  default_locale_missing: defineMessage({
    key: 'automation.template_lint.default_locale_missing',
    source: 'The default language has no content.',
    description:
      'Lint finding of a message template shown in the template editor: the default locale of the template has no content.',
    ui_element: 'message',
  }),
  mjml_unsupported: defineMessage({
    key: 'automation.template_lint.mjml_unsupported',
    source: 'MJML is not supported in the code editor yet. Use HTML.',
    description:
      'Lint finding of a message template shown in the template editor: the code editor received MJML, which is compiled only by the visual builder.',
    ui_element: 'message',
  }),
  gmail_clipping: defineMessage({
    key: 'automation.template_lint.gmail_clipping',
    source: 'The email is larger than 102 KB; Gmail will clip it.',
    description:
      'Lint finding of a message template shown in the template editor: the rendered HTML is above the Gmail clipping size.',
    ui_element: 'message',
  }),
  insecure_link: defineMessage({
    key: 'automation.template_lint.insecure_link',
    source: 'A link does not use https.',
    description:
      'Lint finding of a message template shown in the template editor: a link or image URL starts with http:// instead of https://.',
    ui_element: 'message',
  }),
  sms_opt_out_missing: defineMessage({
    key: 'automation.template_lint.sms_opt_out_missing',
    source: 'Marketing SMS should tell recipients how to opt out (for example "Reply STOP").',
    description:
      'Lint finding of a message template shown in the template editor: a marketing SMS has no opt-out keyword.',
    ui_element: 'message',
  }),
  snippet_unknown: defineMessage({
    key: 'automation.template_lint.snippet_unknown',
    source: 'The snippet does not exist or is not published.',
    description:
      'Lint finding of a message template shown in the template editor: a snippet tag names a snippet that is not published.',
    ui_element: 'message',
  }),
} as const satisfies Record<string, MessageDescriptor>;

export type TemplateLintCode = keyof typeof TEMPLATE_LINT_MESSAGES;
