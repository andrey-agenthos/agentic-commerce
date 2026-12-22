// F19 message templates and Liquid rendering (slice F19.9): §5.17, §5.18, §8.12.1, §9.7.
// Handlers: apps/api/src/automations/template*.
import { z } from 'zod';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';
import { VisualBodySchema } from '../campaigns/email-blocks.js';

export const TEMPLATE_KIND_VALUES = ['message', 'layout', 'snippet'] as const;
export const TEMPLATE_CHANNEL_VALUES = [
  'email',
  'sms',
  'push',
  'in_app',
  'whatsapp',
  'viber',
  'webhook',
] as const;
export const TEMPLATE_CATEGORY_VALUES = ['marketing', 'transactional'] as const;
export const TEMPLATE_EDITOR_VALUES = ['visual', 'code', 'plain'] as const;
export const TEMPLATE_VERSION_STATUS_VALUES = ['draft', 'published', 'archived'] as const;
/** §9.7 `template.preview` sample data sets (§8.12.1 objects filled with example values). */
export const TEMPLATE_FIXTURE_VALUES = [
  'generic',
  'sample_order',
  'sample_checkout',
  'sample_fulfillment',
  'sample_product',
  'sample_gift_card',
] as const;
/** The Liquid objects a template can need beyond the always-available ones (§8.12.1). */
export const TEMPLATE_CONTEXT_OBJECTS = [
  'customer',
  'visitor',
  'event',
  'trigger',
  'journey',
  'coupon',
  'coupons',
  'checkout',
  'order',
  'fulfillment',
  'return',
  'refund',
  'product',
  'variant',
  'products',
  'gift_card',
  'loyalty',
  'promotion',
] as const;

const Timestamp = z.iso.datetime();
const Ref = z.string().min(1).max(128);
const TemplateKey = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/);
const Locale = z.string().min(2).max(35);
const Liquid = z.string().max(1_000_000);
const ShortLiquid = z.string().max(2000);

// ---------------------------------------------------------------------------------------------
// §5.18.1 Content per channel. An email body is the code editor's HTML (F19.9) or the visual
// block list (F19.10), matching the template's `editor`.

export const EmailContentSchema = z.object({
  /** Required on a published `message` template; layouts and snippets have none. */
  subject: ShortLiquid.optional(),
  preheader: ShortLiquid.nullable().optional(),
  from_name: z.string().max(200).nullable().optional(),
  reply_to: z.string().max(254).nullable().optional(),
  body: z.discriminatedUnion('type', [
    z.object({ type: z.literal('code'), html: Liquid }),
    VisualBodySchema,
  ]),
  /** Plain-text part; generated from the HTML when null. */
  text: Liquid.nullable().optional(),
  headers: z.record(z.string().max(100), ShortLiquid).optional(),
});
export const SmsContentSchema = z.object({ body: z.string().max(5000) });
export const PushContentSchema = z.object({
  title: ShortLiquid,
  body: ShortLiquid,
  image_url: ShortLiquid.nullable().optional(),
  deep_link: ShortLiquid.nullable().optional(),
  data: z.record(z.string().max(100), ShortLiquid).optional(),
  ttl_seconds: z.number().int().min(0).max(2_419_200).optional(),
  badge: z.number().int().min(0).nullable().optional(),
  sound: z.string().max(100).nullable().optional(),
});
export const InAppContentSchema = z.object({
  layout: z.enum(['modal', 'banner_top', 'banner_bottom', 'slide_in', 'inline']),
  inline_slot: z.string().max(100).nullable().optional(),
  title: ShortLiquid.nullable().optional(),
  body_html: Liquid,
  image_url: ShortLiquid.nullable().optional(),
  buttons: z
    .array(
      z.object({
        label: z.string().max(100),
        url: ShortLiquid.nullable().optional(),
        action: z.enum(['open_url', 'dismiss']),
      }),
    )
    .max(3)
    .optional(),
  display: z
    .object({
      url_patterns: z.array(z.string().max(500)).max(20).optional(),
      max_impressions: z.number().int().min(1).max(100).optional(),
      expires_after_hours: z.number().int().min(1).max(8760).optional(),
      delay_seconds: z.number().int().min(0).max(3600).optional(),
    })
    .optional(),
});
export const WhatsappContentSchema = z.object({
  provider_template_name: z.string().min(1).max(512),
  language: z.string().min(2).max(15),
  parameters: z.array(ShortLiquid).max(20),
  button_url_suffix: ShortLiquid.nullable().optional(),
});
export const ViberContentSchema = z.object({
  type: z.enum(['text', 'image', 'text_button', 'text_image_button']),
  text: z.string().max(5000).nullable().optional(),
  image_url: ShortLiquid.nullable().optional(),
  button: z
    .object({ label: z.string().max(100), url: ShortLiquid })
    .nullable()
    .optional(),
  ttl_seconds: z.number().int().min(60).max(1_209_600).optional(),
});
export const WebhookContentSchema = z.object({
  method: z.enum(['POST', 'PUT', 'PATCH', 'GET', 'DELETE']),
  url: ShortLiquid,
  headers: z.record(z.string().max(100), ShortLiquid).optional(),
  body: Liquid.nullable().optional(),
});

/** The Content schema of each channel (§5.18.1). */
export const TEMPLATE_CONTENT_SCHEMAS = {
  email: EmailContentSchema,
  sms: SmsContentSchema,
  push: PushContentSchema,
  in_app: InAppContentSchema,
  whatsapp: WhatsappContentSchema,
  viber: ViberContentSchema,
  webhook: WebhookContentSchema,
} as const;

const Contents = z.record(Locale, z.record(z.string(), z.unknown()));

// ---------------------------------------------------------------------------------------------
// Presentation

export const TemplateLintFindingSchema = z.object({
  code: z.string(),
  locale: z.string().nullable(),
  field: z.string().nullable(),
  message: z.string(),
  /** F26 key of `message` (`automation.template_lint.<code>`). */
  message_key: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export const TemplateLintSchema = z.object({
  errors: z.array(TemplateLintFindingSchema),
  warnings: z.array(TemplateLintFindingSchema),
});
export type TemplateLint = z.infer<typeof TemplateLintSchema>;

export const TemplateVersionSchema = z.object({
  template_id: z.string(),
  version_number: z.number().int(),
  status: z.enum(TEMPLATE_VERSION_STATUS_VALUES),
  default_locale: z.string(),
  contents: z.record(z.string(), z.record(z.string(), z.unknown())),
  required_objects: z.array(z.string()),
  variables_used: z.array(z.string()),
  lint: TemplateLintSchema,
  change_note: z.string().nullable(),
  published_at: Timestamp.nullable(),
  published_by: z.object({ type: z.string(), id: z.string().nullable() }).nullable(),
  /** Optimistic lock of `template.draft_save` (`expected_version`). */
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type TemplateVersion = z.infer<typeof TemplateVersionSchema>;

const VersionSummarySchema = z.object({
  version_number: z.number().int(),
  status: z.enum(TEMPLATE_VERSION_STATUS_VALUES),
  locales: z.array(z.string()),
  published_at: Timestamp.nullable(),
  updated_at: Timestamp,
});

export const TemplateSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(TEMPLATE_KIND_VALUES),
  channel: z.enum(TEMPLATE_CHANNEL_VALUES),
  category: z.enum(TEMPLATE_CATEGORY_VALUES),
  editor: z.enum(TEMPLATE_EDITOR_VALUES),
  layout_template_id: z.string().nullable(),
  is_system: z.boolean(),
  system_key: z.string().nullable(),
  description: z.string().nullable(),
  folder: z.string().nullable(),
  tags: z.array(z.string()),
  usage: z.object({
    journeys: z.array(z.object({ id: z.string(), node_id: z.string() })),
    broadcasts: z.array(z.string()),
    notifications: z.array(z.string()),
  }),
  status: z.enum(['active', 'archived']),
  published: VersionSummarySchema.nullable(),
  draft: VersionSummarySchema.nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Template = z.infer<typeof TemplateSchema>;

const TemplateDetailSchema = TemplateSchema.extend({
  draft_version: TemplateVersionSchema.nullable(),
  published_version: TemplateVersionSchema.nullable(),
});
export type TemplateDetail = z.infer<typeof TemplateDetailSchema>;

const templateWritable = {
  name: z.string().min(1).max(120),
  category: z.enum(TEMPLATE_CATEGORY_VALUES).optional(),
  layout_template_id: Ref.nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  folder: z.string().max(120).nullable().optional(),
  tags: z.array(z.string().min(1).max(50)).max(20).optional(),
};

// ---------------------------------------------------------------------------------------------
// §9.7 operations

export const templateList = registry.define({
  name: 'template.list',
  surface: 'admin',
  kind: 'list',
  title: 'List message templates',
  summary:
    'Message templates, layouts and snippets of the environment (F19 §5.17), with their published and draft version. Filter by `channel`, `kind`, `category` or `folder`; `status` narrows to active (default), archived or all.',
  input: listInput({
    channel: z.enum(TEMPLATE_CHANNEL_VALUES).optional(),
    kind: z.enum(TEMPLATE_KIND_VALUES).optional(),
    category: z.enum(TEMPLATE_CATEGORY_VALUES).optional(),
    folder: z.string().max(120).optional(),
    status: z.enum(['active', 'archived', 'all']).optional(),
  }),
  output: listOutput(TemplateSchema),
  permissions: ['templates:read'],
});

export const templateGet = registry.define({
  name: 'template.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a message template',
  summary:
    'One template (`tpl_…` or `key:<key>`) with its current draft and published version, including per-locale contents and lint results.',
  input: z.object({ id: Ref }),
  output: TemplateDetailSchema,
  permissions: ['templates:read'],
});

export const templateVersions = registry.define({
  name: 'template.versions',
  surface: 'admin',
  kind: 'list',
  title: 'List the versions of a template',
  summary:
    'Every version of one template, newest first (BR-F19-84: published versions never change).',
  input: listInput({ id: Ref }),
  output: listOutput(TemplateVersionSchema),
  permissions: ['templates:read'],
  http: { path: '/template/{id}/versions' },
});

export const templateCreate = registry.define({
  name: 'template.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a message template',
  summary:
    "Creates a message template, an email layout (wraps messages through `{{ content }}`) or an email snippet (`{% snippet 'key' %}`) with draft version 1. Email messages use the `visual` block builder or the `code` editor, layouts and snippets `code`; other channels use `plain`. `contents` defaults to an empty content in `default_locale` (default: the environment default locale).",
  input: z.object({
    key: TemplateKey,
    kind: z.enum(TEMPLATE_KIND_VALUES).optional(),
    channel: z.enum(TEMPLATE_CHANNEL_VALUES),
    editor: z.enum(TEMPLATE_EDITOR_VALUES).optional(),
    default_locale: Locale.optional(),
    contents: Contents.optional(),
    ...templateWritable,
  }),
  output: TemplateDetailSchema,
  permissions: ['templates:write'],
});

export const templateUpdate = registry.define({
  name: 'template.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a message template',
  summary:
    'Changes the name, category, layout, description, folder or tags. Contents change through `template.draft_save`; the key, kind and channel never change.',
  input: z.object({
    id: Ref,
    ...templateWritable,
    name: templateWritable.name.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: TemplateDetailSchema,
  permissions: ['templates:write'],
  supportsExpectedVersion: true,
});

export const templateDraftSave = registry.define({
  name: 'template.draft_save',
  surface: 'admin',
  kind: 'action',
  title: 'Save the draft of a template',
  summary:
    "Replaces the draft contents (one Content per locale, §5.18.1) and lints them. A Liquid syntax error is reported in `lint.errors` (`TEMPLATE_LIQUID_SYNTAX`) and the draft is saved anyway. Creates a new draft version when the template has none. `expected_version` is the draft version's `version`.",
  input: z.object({
    id: Ref,
    expected_version: ExpectedVersionSchema.optional(),
    default_locale: Locale,
    contents: Contents,
  }),
  output: TemplateVersionSchema,
  permissions: ['templates:write'],
});

export const templatePublish = registry.define({
  name: 'template.publish',
  surface: 'admin',
  kind: 'action',
  title: 'Publish a template',
  summary:
    'Publishes the draft as the latest published version, used at once by journeys and notifications that do not pin a version (BR-F19-84). Fails with `TEMPLATE_LIQUID_SYNTAX` or any other lint error, and with `TEMPLATE_MISSING_UNSUBSCRIBE` for a marketing email without `{{ links.unsubscribe_url }}` and the store address (BR-F19-77).',
  input: z.object({ id: Ref, change_note: z.string().max(500).optional() }),
  output: TemplateVersionSchema,
  permissions: ['templates:write'],
});

const PreviewSource = {
  version: z.number().int().min(1).optional(),
  locale: Locale.optional(),
  customer_id: Ref.optional(),
  fixture_key: z.enum(TEMPLATE_FIXTURE_VALUES).optional(),
  /** Overrides or adds objects of the render context (`trigger`, `event`, `order`, …). */
  trigger_payload: z.record(z.string(), z.unknown()).optional(),
};

export const TemplateRenderSchema = z.object({
  locale: z.string(),
  subject: z.string().nullable(),
  preheader: z.string().nullable(),
  html: z.string().nullable(),
  text: z.string().nullable(),
  /** Rendered Content of a non-email channel (SMS body, push title/body, …). */
  content: z.record(z.string(), z.unknown()).nullable(),
  sms_segments: z
    .object({
      encoding: z.enum(['gsm7', 'ucs2']),
      characters: z.number().int(),
      segments: z.number().int(),
    })
    .nullable(),
  size_bytes: z.number().int(),
  warnings: z.array(TemplateLintFindingSchema),
});
export type TemplateRender = z.infer<typeof TemplateRenderSchema>;

export const templatePreview = registry.define({
  name: 'template.preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a template',
  summary:
    'Renders a version (default: the draft, else the published one) in a locale with a real customer (`customer_id`, needs `customers:read`) or a sample data set (`fixture_key`, default `generic`). Liquid runtime errors fail with `TEMPLATE_RENDER_ERROR` (`details.reason`, `details.locale`).',
  input: z.object({
    id: Ref,
    ...PreviewSource,
    device: z.enum(['desktop', 'mobile', 'dark']).optional(),
  }),
  output: TemplateRenderSchema,
  permissions: ['templates:read'],
  // The trigger payload is an object: served with POST.
  http: { method: 'POST' },
});

export const templateTestSend = registry.define({
  name: 'template.test_send',
  surface: 'admin',
  kind: 'action',
  title: 'Send a test message',
  summary:
    "Renders the template like `template.preview` and sends it to up to 10 test recipients through the channel's default provider, subject prefixed `[TEST]`. Recipients must be staff members of the organization or on the sandbox allow-list (`TEST_RECIPIENT_NOT_ALLOWED`). No caps or consent apply. Email and SMS only until the send pipeline (F19.11) adds the other channels.",
  input: z.object({
    id: Ref,
    ...PreviewSource,
    recipients: z.array(z.string().min(3).max(254)).min(1).max(10),
  }),
  output: z.object({
    items: z.array(
      z.object({
        recipient: z.string(),
        status: z.enum(['sent', 'failed']),
        provider_message_id: z.string().nullable(),
        error: z.object({ code: z.string(), message: z.string() }).nullable(),
      }),
    ),
  }),
  permissions: ['templates:write'],
  externalEffects: true,
});

export const templateDuplicate = registry.define({
  name: 'template.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a template',
  summary:
    'Copies a template under a new key with the draft (else the published) contents as draft version 1. The copy is never a system template.',
  input: z.object({ id: Ref, key: TemplateKey, name: z.string().min(1).max(120).optional() }),
  output: TemplateDetailSchema,
  permissions: ['templates:write'],
});

export const templateArchive = registry.define({
  name: 'template.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive or restore a template',
  summary:
    'An archived template leaves the lists and cannot be chosen for new journeys or broadcasts; messages already scheduled still render. `archived: false` restores it. Fails with `TEMPLATE_IN_USE` while it is used, `TEMPLATE_SYSTEM_PROTECTED` for a default template.',
  input: z.object({ id: Ref, archived: z.boolean().optional() }),
  output: TemplateDetailSchema,
  permissions: ['templates:write'],
  idempotent: true,
});

export const templateDelete = registry.define({
  name: 'template.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a template',
  summary:
    'Deletes a template with all its versions. Fails with `TEMPLATE_IN_USE` while a journey, broadcast, notification or message template (as layout) uses it, and `TEMPLATE_SYSTEM_PROTECTED` for a default template.',
  input: z.object({ id: Ref }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ['templates:delete'],
  destructive: true,
});

export const templateRenderHtmlImport = registry.define({
  name: 'template.render_html_import',
  surface: 'admin',
  kind: 'read_action',
  title: 'Import HTML into the code editor',
  summary:
    'Turns pasted HTML into an email Content for the code editor: scripts, forms and event handler attributes are removed, the `<title>` becomes the subject when present, and the result is linted. Nothing is saved.',
  input: z.object({ html: z.string().min(1).max(1_000_000) }),
  output: z.object({ content: EmailContentSchema, lint: TemplateLintSchema }),
  permissions: ['templates:write'],
});
