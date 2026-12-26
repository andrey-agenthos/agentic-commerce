// F27 §9.1 storefront clients and definition push (slice F27.2), layouts (F27.3), publish,
// revisions and preview (F27.4), translations (F27.5), §10.1 events, and the Storefront read
// `storefront_layout.resolve` (F27.6, §9.2).
// Handlers: apps/api/src/layouts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { PublicAssetSchema } from './media-delivery.js';
import { registry } from './registry.js';
import { StorefrontCategorySchema } from './storefront-category.js';
import { StorefrontBrandSchema, StorefrontCollectionSchema } from './storefront-collection.js';
import { StorefrontProductSummarySchema } from './storefront-product.js';

const Key = z.string().regex(/^[a-z][a-z0-9_-]{1,47}$/);
const ChannelId = z.string().min(1).max(100);

export const StorefrontClientSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  /** Public channel ids (`chn_…`); empty = all channels. */
  channel_ids: z.array(z.string()),
  preview_url_template: z.string().nullable(),
  /** The active definition version, null until the first push. */
  active_definition_version: z
    .object({
      id: z.string(),
      number: z.number().int(),
      definitions_hash: z.string(),
      sdk_name: z.string(),
      sdk_version: z.string(),
      pushed_at: z.iso.datetime(),
    })
    .nullable(),
  last_pushed_at: z.iso.datetime().nullable(),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type StorefrontClient = z.infer<typeof StorefrontClientSchema>;

const TargetSchema = z.object({
  type: z.string(),
  id: z.string().nullish(),
  key: z.string().nullish(),
});

/** §8.6 report. */
export const CompatibilityReportSchema = z.object({
  from_version: z.number().int().nullable(),
  to_version: z.number().int().nullable(),
  changes: z.array(
    z.object({
      kind: z.string(),
      path: z.string(),
      class: z.enum(['non_breaking', 'warning', 'breaking']),
    }),
  ),
  affected: z.array(
    z.object({
      layout_id: z.string(),
      target: TargetSchema,
      channel_id: z.string().nullable(),
      reasons: z.array(
        z.object({
          code: z.string(),
          path: z.string(),
          message_key: z.string(),
          params: z.record(z.string(), z.unknown()),
        }),
      ),
    }),
  ),
  counts: z.object({
    changes: z.number().int(),
    non_breaking: z.number().int(),
    warnings: z.number().int(),
    breaking: z.number().int(),
    affected_layouts: z.number().int(),
  }),
});
export type CompatibilityReportOutput = z.infer<typeof CompatibilityReportSchema>;

export const LayoutDefinitionVersionSummarySchema = z.object({
  id: z.string(),
  client_key: z.string(),
  number: z.number().int(),
  definitions_hash: z.string(),
  sdk_name: z.string(),
  sdk_version: z.string(),
  source: z.record(z.string(), z.unknown()),
  applied_with_breaking: z.boolean(),
  is_active: z.boolean(),
  report: CompatibilityReportSchema,
  created_at: z.iso.datetime(),
  created_by: z.object({ type: z.string().nullable(), id: z.string().nullable() }),
});
export type LayoutDefinitionVersionSummary = z.infer<typeof LayoutDefinitionVersionSummarySchema>;

export const LayoutDefinitionVersionSchema = LayoutDefinitionVersionSummarySchema.extend({
  definitions: z.record(z.string(), z.unknown()),
});

export const storefrontClientList = registry.define({
  name: 'storefront_client.list',
  surface: 'admin',
  kind: 'list',
  title: 'List storefront clients',
  summary:
    'Lists the rendering clients (storefronts, apps) of the environment with their active definition version. Sort by `key`, `name`, `created_at`.',
  input: listInput(),
  output: listOutput(StorefrontClientSchema),
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/storefront-client' },
});

export const storefrontClientGet = registry.define({
  name: 'storefront_client.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a storefront client',
  summary: 'One storefront client by id (`sfc_…`) or key.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: StorefrontClientSchema,
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/storefront-client/{id}' },
});

export const storefrontClientCreate = registry.define({
  name: 'storefront_client.create',
  surface: 'admin',
  kind: 'create',
  title: 'Register a storefront client',
  summary:
    'Registers a rendering client (a Next.js site, a mobile app) that pushes layout definitions from CI. `channel_ids` limits the channels it serves; empty means all.',
  input: z.object({
    key: Key,
    name: z.string().min(1).max(128),
    channel_ids: z.array(ChannelId).max(100).optional(),
    preview_url_template: z.string().max(2048).nullish(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  output: StorefrontClientSchema,
  permissions: ['layout_definitions:write'],
  http: { path: '/storefront-client' },
});

export const storefrontClientUpdate = registry.define({
  name: 'storefront_client.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a storefront client',
  summary:
    'Changes the name, served channels or preview URL template of a client. The key never changes. Removing a channel that layouts use needs `confirm`.',
  input: z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(128).optional(),
    channel_ids: z.array(ChannelId).max(100).optional(),
    preview_url_template: z.string().max(2048).nullish(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    confirm: z.boolean().optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: StorefrontClientSchema,
  permissions: ['layout_definitions:write'],
  http: { path: '/storefront-client/{id}' },
});

export const storefrontClientDelete = registry.define({
  name: 'storefront_client.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a storefront client',
  summary:
    'Deletes a client with its definition versions and layouts. Without `confirm: true` the call fails with `CONFIRMATION_REQUIRED` and the number of layouts that would go. Needs step-up in production.',
  input: z.object({ id: z.string().min(1).max(100), confirm: z.boolean().optional() }),
  output: z.object({ id: z.string(), deleted_layouts: z.number().int() }),
  permissions: ['layout_definitions:write'],
  destructive: true,
  http: { path: '/storefront-client/{id}' },
});

export const layoutDefinitionPush = registry.define({
  name: 'layout_definition.push',
  surface: 'admin',
  kind: 'action',
  title: 'Push layout definitions',
  summary:
    'Validates a definition set (blocks, sections, templates; F27 §8.1), compares it with the client’s active version and stores it as the next version. Idempotent: the same set again returns `unchanged: true`. A breaking change that affects layouts is rejected with `LAYOUT_DEFINITIONS_BREAKING` unless `allow_breaking`; `dry_run` returns the report without applying. Definitions come from CI, so this tool is not in the `essentials` toolset.',
  input: z.object({
    client_key: Key,
    definitions: z.record(z.string(), z.unknown()),
    sdk_name: z.string().min(1).max(64),
    sdk_version: z.string().min(1).max(64),
    source: z
      .object({
        git_sha: z.string().max(64).optional(),
        branch: z.string().max(200).optional(),
        ci_run_url: z.string().max(1000).optional(),
      })
      .optional(),
    dry_run: z.boolean().optional(),
    allow_breaking: z.boolean().optional(),
  }),
  output: z.object({
    /** The stored version; null for a dry run (and for a rejected one, which throws). */
    version: z.object({ id: z.string(), number: z.number().int() }).nullable(),
    unchanged: z.boolean(),
    dry_run: z.boolean(),
    report: CompatibilityReportSchema,
  }),
  permissions: ['layout_definitions:write'],
  http: { path: '/layout-definition/push' },
  idempotent: true,
});

export const layoutDefinitionList = registry.define({
  name: 'layout_definition.list',
  surface: 'admin',
  kind: 'list',
  title: 'List definition versions',
  summary:
    'The pushed definition versions of a client, newest first, with their compatibility reports (no definitions; use `layout_definition.get`).',
  input: listInput({ client_key: Key }),
  output: listOutput(LayoutDefinitionVersionSummarySchema),
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/layout-definition' },
});

export const layoutDefinitionGet = registry.define({
  name: 'layout_definition.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a definition version',
  summary: 'One definition version (`ldv_…`) with its full definitions and report.',
  input: z.object({ id: z.string().min(1).max(100) }),
  output: LayoutDefinitionVersionSchema,
  permissions: ['layout_definitions:read'],
  http: { method: 'GET', path: '/layout-definition/{id}' },
});

// ---- events (§10.1) ----

const EVENT = {
  emitterModule: 'F27',
  subjectType: 'storefront_client',
  requiredPermission: 'layout_definitions:read',
};

const CLIENT_SAMPLE = {
  id: 'sfc_0000000000000000000001',
  key: 'web',
  name: 'Web storefront',
  channel_ids: [],
  preview_url_template: 'https://shop.example.com/api/draft?token={token}&path={path}',
  active_definition_version: null,
  last_pushed_at: null,
  version: 1,
  metadata: {},
  created_at: '2026-12-07T09:00:00.000Z',
  updated_at: '2026-12-07T09:00:00.000Z',
};

export const storefrontClientCreated = eventRegistry.define({
  type: 'storefront_client.created',
  ...EVENT,
  description: 'A storefront client was registered.',
  data: StorefrontClientSchema,
  sample: CLIENT_SAMPLE,
});

export const storefrontClientUpdated = eventRegistry.define({
  type: 'storefront_client.updated',
  ...EVENT,
  description: 'A storefront client changed. `changes` carries `{ field: [old, new] }`.',
  data: StorefrontClientSchema,
  sample: CLIENT_SAMPLE,
});

export const storefrontClientDeleted = eventRegistry.define({
  type: 'storefront_client.deleted',
  ...EVENT,
  description: 'A storefront client was deleted with its definition versions and layouts.',
  data: StorefrontClientSchema,
  sample: CLIENT_SAMPLE,
});

export const layoutDefinitionPushed = eventRegistry.define({
  type: 'layout_definition.pushed',
  ...EVENT,
  description:
    'A definition set was applied as a new version. Dry runs and unchanged pushes do not emit it.',
  data: z.object({
    client_key: z.string(),
    version_number: z.number().int(),
    version_id: z.string(),
    applied_with_breaking: z.boolean(),
    counts: CompatibilityReportSchema.shape.counts,
  }),
  sample: {
    client_key: 'web',
    version_number: 2,
    version_id: 'ldv_0000000000000000000002',
    applied_with_breaking: false,
    counts: { changes: 3, non_breaking: 3, warnings: 0, breaking: 0, affected_layouts: 0 },
  },
});

export const storefrontLayoutAttentionChanged = eventRegistry.define({
  type: 'storefront_layout.attention_changed',
  ...EVENT,
  subjectType: 'storefront_layout',
  requiredPermission: 'layouts:read',
  description:
    'A push or an edit changed whether a layout needs attention (its draft no longer fits the active definitions). The published revision keeps being served.',
  data: z.object({
    layout_id: z.string(),
    state: z.enum(['ok', 'needs_attention']),
    reasons: z.array(
      z.object({
        code: z.string(),
        path: z.string(),
        message_key: z.string(),
        params: z.record(z.string(), z.unknown()),
      }),
    ),
  }),
  sample: {
    layout_id: 'lay_0000000000000000000001',
    state: 'needs_attention' as const,
    reasons: [
      {
        code: 'SECTION_TYPE_REMOVED',
        path: 'zones.top[0]',
        message_key: 'layouts.attention.SECTION_TYPE_REMOVED',
        params: { type: 'hero' },
      },
    ],
  },
});

// ---- layouts (§9.1, slice F27.3) ----

export const LAYOUT_TARGET_TYPES = [
  'home',
  'custom',
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;
const LayoutId = z.string().min(1).max(100);
const NodeId = z.string().min(1).max(32);
const SlotKey = z.string().min(1).max(48);
const TemplateKey = z.string().min(1).max(48);
const JsonRecord = z.record(z.string(), z.unknown());

/** Public target: `id` is the entity's prefixed id (`prd_…`, `cat_…`, `col_…`, `brd_…`, `pag_…`). */
export const LayoutTargetSchema = z.object({
  type: z.enum(LAYOUT_TARGET_TYPES),
  id: z.string().nullable(),
  key: z.string().nullable(),
});

const LayoutTargetInput = z.object({
  type: z.enum(LAYOUT_TARGET_TYPES),
  id: z.string().min(1).max(100).nullish(),
  key: z.string().min(1).max(64).nullish(),
});

export const LayoutAttentionReasonSchema = z.object({
  code: z.string(),
  path: z.string(),
  message_key: z.string(),
  params: JsonRecord,
});

/** A problem or warning of a draft write: the code of F27 §9 and the document path. */
export const LayoutIssueSchema = z.object({
  code: z.string(),
  field: z.string(),
  message_key: z.string(),
  details: JsonRecord.optional(),
});
export type LayoutIssue = z.infer<typeof LayoutIssueSchema>;

/** §7.1 computed state: never published, published without pending changes, or changed since. */
export const LAYOUT_STATES = ['draft', 'published', 'changed'] as const;
export const CHANGE_CLASSES = ['none', 'content', 'structure'] as const;

export const StorefrontLayoutSummarySchema = z.object({
  id: z.string(),
  client_key: z.string(),
  target: LayoutTargetSchema,
  /** `chn_…`; null = every channel the client serves. */
  channel_id: z.string().nullable(),
  template_key: z.string(),
  state: z.enum(LAYOUT_STATES),
  has_unpublished_changes: z.boolean(),
  /** The current revision (F27.4); null = never published. */
  published_revision: z
    .object({ id: z.string(), number: z.number().int(), published_at: z.iso.datetime() })
    .nullable(),
  attention_state: z.enum(['ok', 'needs_attention']),
  attention_reasons: z.array(LayoutAttentionReasonSchema),
  draft_definition_version: z.object({ id: z.string(), number: z.number().int() }),
  version: z.number().int(),
  metadata: JsonRecord,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type StorefrontLayoutSummary = z.infer<typeof StorefrontLayoutSummarySchema>;

export const StorefrontLayoutSchema = StorefrontLayoutSummarySchema.extend({
  /** The default-locale draft (§8.3), including `unplaced` blocks. */
  draft_document: JsonRecord,
});
export type StorefrontLayout = z.infer<typeof StorefrontLayoutSchema>;

/** What every draft write returns: the layout, how the write was classified (§8.5) and warnings. */
export const LayoutWriteResultSchema = z.object({
  layout: StorefrontLayoutSchema,
  change_class: z.enum(CHANGE_CLASSES),
  warnings: z.array(LayoutIssueSchema),
  /** The node the operation created (`add_section`, `set_slot_block`). */
  node_id: z.string().nullable().optional(),
  /** Blocks a layout switch moved to the section's `unplaced` list (BR-F27-14). */
  moved_to_unplaced: z.array(z.string()).optional(),
});
export type LayoutWriteResult = z.infer<typeof LayoutWriteResultSchema>;

/** A query-string boolean: GET parameters arrive as the strings `true` and `false`. */
const QueryBoolean = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
);

const STRUCTURE = ['layouts:write', 'layouts:structure'];

export const storefrontLayoutList = registry.define({
  name: 'storefront_layout.list',
  surface: 'admin',
  kind: 'list',
  title: 'List layouts',
  summary:
    'Lists layouts (without their documents) with their computed state and attention flag. Filter by `client_key`, `target_type`, `target_id`, `target_key`, `channel_id`, `attention_state`, `has_unpublished_changes`, `template_key`; this is also how a layout is found by its target. Sort by `created_at`, `updated_at`.',
  input: listInput({
    client_key: z.string().min(1).max(48).optional(),
    target_type: z.enum(LAYOUT_TARGET_TYPES).optional(),
    target_id: z.string().min(1).max(100).optional(),
    target_key: z.string().min(1).max(64).optional(),
    channel_id: z.string().min(1).max(100).optional(),
    attention_state: z.enum(['ok', 'needs_attention']).optional(),
    has_unpublished_changes: QueryBoolean.optional(),
    template_key: TemplateKey.optional(),
  }),
  output: listOutput(StorefrontLayoutSummarySchema),
  permissions: ['layouts:read'],
  http: { method: 'GET', path: '/storefront-layout' },
});

// ---- translations (F27.5, §5.5) ----

export const LAYOUT_TRANSLATION_STATUSES = ['draft', 'published'] as const;

/** One locale's translations of a layout, keyed by node id and field path (BR-F27-17). */
export const LayoutTranslationSchema = z.object({
  layout_id: z.string(),
  locale: z.string(),
  /** `published` translations are snapshotted into the next revision. */
  status: z.enum(LAYOUT_TRANSLATION_STATUSES),
  values: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({
        value: z.unknown(),
        translated_by: z.enum(['human', 'machine']),
        /** The default-locale value changed since this was translated; it is still served. */
        outdated: z.boolean(),
      }),
    ),
  ),
  outdated: z.array(z.object({ node_id: z.string(), path: z.string() })),
  updated_at: z.iso.datetime(),
});
export type LayoutTranslation = z.infer<typeof LayoutTranslationSchema>;

const Locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);

export const storefrontLayoutGet = registry.define({
  name: 'storefront_layout.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a layout',
  summary:
    'One layout (`lay_…`) with its draft document, computed state, current revision and attention reasons. With `locale`, also that locale’s translations (with the outdated ones). To find the layout of a target, use `storefront_layout.list` with the target filters.',
  input: z.object({ id: LayoutId, locale: Locale.optional() }),
  output: StorefrontLayoutSchema.extend({
    /** With `locale`: that locale's translations; null when it has none. */
    translation: LayoutTranslationSchema.nullable().optional(),
  }),
  permissions: ['layouts:read'],
  http: { method: 'GET', path: '/storefront-layout/{id}' },
});

export const storefrontLayoutCreate = registry.define({
  name: 'storefront_layout.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a layout',
  summary:
    'Creates the layout of a target (home, a custom placement, a product/category/collection/brand/page, or a product or page type) for one channel or all channels of a client. The draft is seeded with the template’s default sections. One layout per client, target and channel.',
  input: z.object({
    client_key: z.string().min(1).max(48),
    target: LayoutTargetInput,
    channel_id: z.string().min(1).max(100).nullish(),
    template_key: TemplateKey,
    metadata: JsonRecord.optional(),
  }),
  output: StorefrontLayoutSchema,
  permissions: STRUCTURE,
  http: { path: '/storefront-layout' },
});

export const storefrontLayoutUpdate = registry.define({
  name: 'storefront_layout.update',
  surface: 'admin',
  kind: 'update',
  title: 'Replace a layout draft',
  summary:
    'Replaces the whole draft document. It is validated against the client’s active definitions (unknown keys are rejected with their path) and classified: changing only field values is a content change (`layouts:write`); changing which sections or blocks exist, their order, types, layout options or variants is a structure change and also needs `layouts:structure`. New nodes get server ids. Prefer the granular operations and `storefront_layout_allowed_actions`.',
  input: z.object({ id: LayoutId, draft_document: JsonRecord }),
  output: LayoutWriteResultSchema,
  permissions: ['layouts:write'],
  http: { path: '/storefront-layout/{id}' },
});

export const storefrontLayoutAddSection = registry.define({
  name: 'storefront_layout.add_section',
  surface: 'admin',
  kind: 'action',
  title: 'Add a section',
  summary:
    'Adds a section of an allowed type to an `open` zone at `position` (default: the end), with the section’s default layout option unless `layout` is given. Returns the new node id.',
  input: z.object({
    id: LayoutId,
    zone: z.string().min(1).max(48),
    type: z.string().min(1).max(48),
    layout: z.string().min(1).max(48).optional(),
    variant: z.string().min(1).max(48).nullish(),
    fields: JsonRecord.optional(),
    position: z.number().int().min(0).optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: LayoutWriteResultSchema,
  permissions: STRUCTURE,
});

export const storefrontLayoutMoveSection = registry.define({
  name: 'storefront_layout.move_section',
  surface: 'admin',
  kind: 'action',
  title: 'Move a section',
  summary:
    'Moves a section to `position` in a zone (the same or another zone that accepts its type). The node keeps its id.',
  input: z.object({
    id: LayoutId,
    node_id: NodeId,
    zone: z.string().min(1).max(48),
    position: z.number().int().min(0),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: LayoutWriteResultSchema,
  permissions: STRUCTURE,
});

export const storefrontLayoutRemoveSection = registry.define({
  name: 'storefront_layout.remove_section',
  surface: 'admin',
  kind: 'action',
  title: 'Remove a section',
  summary:
    'Removes a section with its blocks from the draft. Also deletes an unplaced block when `node_id` names one.',
  input: z.object({
    id: LayoutId,
    node_id: NodeId,
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: LayoutWriteResultSchema,
  permissions: STRUCTURE,
});

export const storefrontLayoutSetSectionLayout = registry.define({
  name: 'storefront_layout.set_section_layout',
  surface: 'admin',
  kind: 'action',
  title: 'Switch a section’s layout option',
  summary:
    'Switches a section to another allowed layout option and optionally sets its variant (null clears it). Blocks whose slot exists in the new option and accepts their type stay; the others move to the section’s `unplaced` list (kept in the draft, never published).',
  input: z.object({
    id: LayoutId,
    node_id: NodeId,
    layout: z.string().min(1).max(48),
    variant: z.string().min(1).max(48).nullish(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: LayoutWriteResultSchema,
  permissions: STRUCTURE,
});

export const storefrontLayoutSetSlotBlock = registry.define({
  name: 'storefront_layout.set_slot_block',
  surface: 'admin',
  kind: 'action',
  title: 'Set the block of a slot',
  summary:
    'Puts a block into a slot of a section: a new block of `type` (with `fields`), an unplaced block (`unplaced_node_id`), or nothing (`type: null` clears the slot). A block of the same type keeps its node and takes the new `fields`; another type creates a new node. When an unplaced block takes an occupied slot, the previous block moves to `unplaced`.',
  input: z.object({
    id: LayoutId,
    section_node_id: NodeId,
    slot: SlotKey,
    type: z.string().min(1).max(48).nullish(),
    unplaced_node_id: NodeId.optional(),
    fields: JsonRecord.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: LayoutWriteResultSchema,
  permissions: STRUCTURE,
});

export const storefrontLayoutSetFields = registry.define({
  name: 'storefront_layout.set_fields',
  surface: 'admin',
  kind: 'action',
  title: 'Set field values',
  summary:
    'Sets field values of one section or block, merged into the current ones (`null` removes a value). A content change: `layouts:write` is enough, also in `content_only` zones.',
  input: z.object({
    id: LayoutId,
    node_id: NodeId,
    fields: JsonRecord,
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: LayoutWriteResultSchema,
  permissions: ['layouts:write'],
});

const FieldSchemas = z.record(z.string(), JsonRecord);
const LabelSchema = z.record(z.string(), z.string());

export const LayoutAllowedActionsSchema = z.object({
  layout_id: z.string(),
  version: z.number().int(),
  /** What the caller may do on this layout. */
  can: z.object({
    write: z.boolean(),
    structure: z.boolean(),
    publish: z.boolean(),
    delete: z.boolean(),
  }),
  zones: z.array(
    z.object({
      key: z.string(),
      mode: z.enum(['open', 'content_only', 'fixed']),
      label: LabelSchema.optional(),
      count: z.number().int(),
      min: z.number().int(),
      max: z.number().int(),
      /** Section types the caller may add here now; empty without `layouts:structure`, when full or not `open`. */
      can_add: z.array(z.object({ type: z.string(), label: LabelSchema.optional() })),
    }),
  ),
  sections: z.array(
    z.object({
      node_id: z.string(),
      zone: z.string(),
      position: z.number().int(),
      type: z.string(),
      label: LabelSchema.optional(),
      help: LabelSchema.optional(),
      layout: z.string(),
      variant: z.string().nullable(),
      deprecated: z.boolean(),
      fields: FieldSchemas,
      /** Options the caller may switch to, with `areas` and an ASCII thumbnail (structure only). */
      layout_options: z.array(
        z.object({
          key: z.string(),
          label: LabelSchema.optional(),
          areas: z.record(z.string(), z.array(z.string())),
          thumbnail: z.string(),
        }),
      ),
      variants: z.array(z.string()),
      can_move: z.boolean(),
      can_remove: z.boolean(),
      slots: z.array(
        z.object({
          key: z.string(),
          required: z.boolean(),
          block: z
            .object({ node_id: z.string(), type: z.string(), deprecated: z.boolean() })
            .nullable(),
          /** Block types the caller may put here (structure only). */
          accepts: z.array(z.string()),
        }),
      ),
      unplaced: z.array(z.object({ node_id: z.string(), type: z.string() })),
    }),
  ),
  /** Field schemas of the block types in the draft or accepted by its slots. */
  block_types: z.record(
    z.string(),
    z.object({
      label: LabelSchema.optional(),
      help: LabelSchema.optional(),
      fields: FieldSchemas,
      deprecated: z.boolean(),
    }),
  ),
  /** Paths of translatable values, per node. */
  translatable_paths: z.array(z.object({ node_id: z.string(), path: z.string() })),
  /** Translations whose default-locale source changed (F27.5). */
  outdated_translations: z.array(
    z.object({ locale: z.string(), node_id: z.string(), path: z.string() }),
  ),
});
export type LayoutAllowedActions = z.infer<typeof LayoutAllowedActionsSchema>;

export const storefrontLayoutAllowedActions = registry.define({
  name: 'storefront_layout.allowed_actions',
  surface: 'admin',
  kind: 'read_action',
  title: 'What can I change in this layout?',
  summary:
    'The entry point for agents: for the caller’s permissions, the section types each zone accepts with its remaining capacity, the layout options (with an ASCII thumbnail) and variants of each section, the block types each slot accepts, the field schemas and the translatable paths. Structure choices are absent without `layouts:structure`. Pass `node_id` to get only the section that contains that node.',
  input: z.object({ id: LayoutId, node_id: NodeId.optional() }),
  output: LayoutAllowedActionsSchema,
  permissions: ['layouts:read'],
});

/** What a layout can be made for (F27.9): the clients with the templates of their active definitions. */
export const LayoutTargetsSchema = z.object({
  clients: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      /** Public channel ids the client serves; empty = all channels. */
      channel_ids: z.array(z.string()),
      /** Whether the client has a preview URL template, so `preview_token` can answer a link. */
      can_preview: z.boolean(),
      templates: z.array(
        z.object({
          key: z.string(),
          label: LabelSchema.optional(),
          help: LabelSchema.optional(),
          targets: z.array(z.enum(LAYOUT_TARGET_TYPES)),
          /** The placement keys of a `custom` target. */
          custom_keys: z.array(z.string()),
        }),
      ),
    }),
  ),
});
export type LayoutTargets = z.infer<typeof LayoutTargetsSchema>;

export const storefrontLayoutTargets = registry.define({
  name: 'storefront_layout.targets',
  surface: 'admin',
  kind: 'read_action',
  title: 'What can have a layout?',
  summary:
    'The storefront clients with the templates of their active definitions: which targets each template fits and the placement keys of custom targets. Use it before `storefront_layout_create`. Deprecated templates are left out; a client without definitions has no templates.',
  input: z.object({}),
  output: LayoutTargetsSchema,
  permissions: ['layouts:read'],
  http: { method: 'GET', path: '/storefront-layout-target' },
});

export const storefrontLayoutValidate = registry.define({
  name: 'storefront_layout.validate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate a layout draft',
  summary:
    'Validates the stored draft, or the given `draft_document`, against the active definitions without saving. `for_publish` adds the publish checks (required fields and slots, zone minimums). Returns the errors with their paths, the warnings and how a save would be classified.',
  input: z.object({
    id: LayoutId,
    draft_document: JsonRecord.optional(),
    for_publish: z.boolean().optional(),
  }),
  output: z.object({
    valid: z.boolean(),
    errors: z.array(LayoutIssueSchema),
    warnings: z.array(LayoutIssueSchema),
    change_class: z.enum(CHANGE_CLASSES),
  }),
  permissions: ['layouts:read'],
  http: { method: 'POST', path: '/storefront-layout/{id}/validate' },
});

export const storefrontLayoutDelete = registry.define({
  name: 'storefront_layout.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a layout',
  summary:
    'Deletes a layout with its revisions and translations. The storefront falls back to the next layout in the resolution order (a type default, then the all-channels layout) or to the template defaults in code.',
  input: z.object({ id: LayoutId }),
  output: z.object({ id: z.string() }),
  permissions: ['layouts:delete'],
  destructive: true,
});

// ---- layout events (§10.1) ----

const LAYOUT_EVENT = {
  emitterModule: 'F27',
  subjectType: 'storefront_layout',
  requiredPermission: 'layouts:read',
};

/** The layout; without its document when that is over 256 KB (§10.1). */
const LayoutEventSchema = StorefrontLayoutSummarySchema.extend({
  draft_document: JsonRecord.optional(),
});

const LAYOUT_SAMPLE = {
  id: 'lay_0000000000000000000001',
  client_key: 'web',
  target: { type: 'home' as const, id: null, key: null },
  channel_id: null,
  template_key: 'home',
  state: 'draft' as const,
  has_unpublished_changes: true,
  published_revision: null,
  attention_state: 'ok' as const,
  attention_reasons: [],
  draft_definition_version: { id: 'ldv_0000000000000000000001', number: 1 },
  version: 1,
  metadata: {},
  created_at: '2026-12-07T09:00:00.000Z',
  updated_at: '2026-12-07T09:00:00.000Z',
  draft_document: { format: 1, zones: { top: [] } },
};

export const storefrontLayoutCreated = eventRegistry.define({
  type: 'storefront_layout.created',
  ...LAYOUT_EVENT,
  description: 'A layout was created with its seeded draft.',
  data: LayoutEventSchema,
  sample: LAYOUT_SAMPLE,
});

export const storefrontLayoutUpdated = eventRegistry.define({
  type: 'storefront_layout.updated',
  ...LAYOUT_EVENT,
  description:
    'A layout draft changed. `change_class` says whether the structure or only content changed. Draft writes are coalesced to at most one event per layout per 10 seconds.',
  data: LayoutEventSchema.extend({ change_class: z.enum(CHANGE_CLASSES) }),
  sample: { ...LAYOUT_SAMPLE, change_class: 'content' as const },
});

export const storefrontLayoutDeleted = eventRegistry.define({
  type: 'storefront_layout.deleted',
  ...LAYOUT_EVENT,
  description:
    'A layout was deleted, by an operation or because its target entity is gone. Storefronts purge tag `lay_<id>`.',
  data: StorefrontLayoutSummarySchema,
  sample: LAYOUT_SAMPLE,
});

// ---- publish, revisions and preview (F27.4, §9.1) ----

/** A published revision (§5.4), without its document. */
export const LayoutRevisionSummarySchema = z.object({
  id: z.string(),
  layout_id: z.string(),
  number: z.number().int(),
  definition_version: z.object({ id: z.string(), number: z.number().int() }),
  /** The revision a restored draft came from (`lrv_…`). */
  restored_from_revision_id: z.string().nullable(),
  /** Whether this is the revision the storefront serves. */
  current: z.boolean(),
  published_at: z.iso.datetime(),
  published_by: z.object({ type: z.string(), id: z.string().nullable() }),
});
export type LayoutRevisionSummary = z.infer<typeof LayoutRevisionSummarySchema>;

const RevisionId = z.string().min(1).max(100);

export const storefrontLayoutPublish = registry.define({
  name: 'storefront_layout.publish',
  surface: 'admin',
  kind: 'action',
  title: 'Publish a layout',
  summary:
    'Publishes the draft as the next revision, which the storefront then serves. The draft must validate against the active definitions with every required field and slot filled and every zone minimum met; a layout that needs attention cannot be published. Unpublished references are returned as warnings.',
  input: z.object({ id: LayoutId, expected_version: ExpectedVersionSchema.optional() }),
  output: z.object({
    layout: StorefrontLayoutSchema,
    revision: LayoutRevisionSummarySchema,
    warnings: z.array(LayoutIssueSchema),
  }),
  permissions: ['layouts:publish'],
});

export const storefrontLayoutDiscardDraft = registry.define({
  name: 'storefront_layout.discard_draft',
  surface: 'admin',
  kind: 'action',
  title: 'Discard draft changes',
  summary:
    'Replaces the draft with the current published revision, dropping every unpublished change (unplaced blocks included). Only for layouts that were published.',
  input: z.object({ id: LayoutId, expected_version: ExpectedVersionSchema.optional() }),
  output: StorefrontLayoutSchema,
  permissions: ['layouts:write'],
});

export const storefrontLayoutRevisions = registry.define({
  name: 'storefront_layout.revisions',
  surface: 'admin',
  kind: 'list',
  title: 'List the revisions of a layout',
  summary:
    'The published revisions of a layout, newest first. Revisions of the last 365 days, and always the last 20, are kept.',
  input: listInput({ id: LayoutId }),
  output: listOutput(LayoutRevisionSummarySchema),
  permissions: ['layouts:read'],
  http: { method: 'GET', path: '/storefront-layout/{id}/revisions' },
});

export const storefrontLayoutRestoreRevision = registry.define({
  name: 'storefront_layout.restore_revision',
  surface: 'admin',
  kind: 'action',
  title: 'Restore a revision into the draft',
  summary:
    'Copies a revision’s document into the draft (a structure change). The storefront keeps serving the current revision until the draft is published; that publish records which revision was restored.',
  input: z.object({
    id: LayoutId,
    revision_id: RevisionId,
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: LayoutWriteResultSchema,
  permissions: STRUCTURE,
});

export const storefrontLayoutPreviewToken = registry.define({
  name: 'storefront_layout.preview_token',
  surface: 'admin',
  kind: 'action',
  title: 'Create a preview link',
  summary:
    'A signed token that lets the storefront render the latest draft of this layout for one channel and locale, valid for `ttl_s` seconds (60 to 86 400, default 3 600). `preview_url` fills the client’s preview URL template when the target’s storefront path is known. Rotating the layout’s preview secret revokes every token.',
  input: z.object({
    id: LayoutId,
    channel_id: z.string().min(1).max(100),
    locale: Locale.optional(),
    ttl_s: z.number().int().min(60).max(86_400).optional(),
  }),
  output: z.object({
    token: z.string(),
    preview_url: z.string().nullable(),
    expires_at: z.iso.datetime(),
  }),
  permissions: ['layouts:read'],
});

export const storefrontLayoutRotatePreviewSecret = registry.define({
  name: 'storefront_layout.rotate_preview_secret',
  surface: 'admin',
  kind: 'action',
  title: 'Revoke preview links',
  summary:
    'Rotates the layout’s preview secret, so every preview token issued so far stops working.',
  input: z.object({ id: LayoutId }),
  output: z.object({ id: z.string(), rotated: z.boolean() }),
  permissions: ['layouts:write'],
});

export const storefrontLayoutPublished = eventRegistry.define({
  type: 'storefront_layout.published',
  ...LAYOUT_EVENT,
  description:
    'A layout draft was published as a new revision. Storefronts use it to revalidate the layout’s cache tag `lay_<id>`.',
  data: z.object({
    layout_id: z.string(),
    revision_id: z.string(),
    revision_number: z.number().int(),
    client_key: z.string(),
    target: LayoutTargetSchema,
    channel_id: z.string().nullable(),
  }),
  sample: {
    layout_id: 'lay_0000000000000000000001',
    revision_id: 'lrv_0000000000000000000001',
    revision_number: 1,
    client_key: 'web',
    target: { type: 'home' as const, id: null, key: null },
    channel_id: null,
  },
});

export const storefrontLayoutTranslate = registry.define({
  name: 'storefront_layout.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate layout values',
  summary:
    'Sets translations of a layout’s translatable values for one enabled locale other than the default: `values` is `{node_id: {path: value}}` with the paths `storefront_layout_allowed_actions` lists as translatable (`null` removes one). The layout structure is shared by every locale. `status: published` makes the locale part of the next publish. Returns the locale’s translations with the outdated ones (their default-locale value changed since).',
  input: z.object({
    id: LayoutId,
    locale: Locale,
    values: z.record(NodeId, z.record(z.string().min(1).max(200), z.unknown())),
    status: z.enum(LAYOUT_TRANSLATION_STATUSES).optional(),
    translated_by: z.enum(['human', 'machine']).optional(),
  }),
  output: LayoutTranslationSchema,
  permissions: ['layouts:write', 'translations:write'],
});

export const storefrontLayoutTranslationUpdated = eventRegistry.define({
  type: 'storefront_layout.translation.updated',
  ...LAYOUT_EVENT,
  description: 'Translations of a layout changed for one locale.',
  data: z.object({
    layout_id: z.string(),
    locale: z.string(),
    paths: z.array(z.object({ node_id: z.string(), path: z.string() })),
  }),
  sample: {
    layout_id: 'lay_0000000000000000000001',
    locale: 'pl',
    paths: [{ node_id: 'a1B2c3D4e5', path: 'headline' }],
  },
});

// ---------------------------------------------------------------------------------------------
// §9.2 Storefront read (slice F27.6). Named `storefront_layout.resolve` because operation names
// are unique across surfaces and the Admin read is `storefront_layout.get`.

/** What `expand` can attach to references (§8.7). */
export const LAYOUT_EXPANSIONS = [
  'products',
  'categories',
  'collections',
  'brands',
  'pages',
  'assets',
] as const;
export type LayoutExpansion = (typeof LAYOUT_EXPANSIONS)[number];

export const LAYOUT_REFERENCE_TYPES = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;

/**
 * A referenced entity as the storefront reads it (§9.2): `available` is false when it is not
 * visible in the request channel. `href` stays null for entities until F21.4 URL patterns exist
 * (C-24 e). The summary of its type is present when `expand` names it.
 */
export const LayoutReferenceSchema = z.object({
  type: z.enum(LAYOUT_REFERENCE_TYPES),
  id: z.string(),
  slug: z.string().nullable(),
  available: z.boolean(),
  href: z.string().nullable(),
  variant_id: z.string().optional(),
  product: StorefrontProductSummarySchema.optional(),
  category: StorefrontCategorySchema.optional(),
  collection: StorefrontCollectionSchema.optional(),
  brand: StorefrontBrandSchema.optional(),
});
export type LayoutReference = z.infer<typeof LayoutReferenceSchema>;

/** An `asset` field value: the asset, the alt text to show, and the public asset with `expand=assets`. */
export const LayoutAssetValueSchema = z.object({
  asset_id: z.string(),
  alt: z.string().nullable(),
  asset: PublicAssetSchema.nullable().optional(),
});
export type LayoutAssetValue = z.infer<typeof LayoutAssetValueSchema>;

/** A `link` field value: `href` is the path or URL (null for an entity link until F21.4). */
export const LayoutLinkValueSchema = z.object({
  href: z.string().nullable(),
  label: z.string().nullable(),
  open_in_new_tab: z.boolean(),
  target: LayoutReferenceSchema.nullable(),
});
export type LayoutLinkValue = z.infer<typeof LayoutLinkValueSchema>;

/** A `product_list` field value, evaluated at read time (§8.7): only products visible in the channel. */
export const LayoutProductListValueSchema = z.object({
  source: z.enum(['manual', 'collection', 'category']),
  sort: z.string().nullable(),
  products: z.array(LayoutReferenceSchema),
});
export type LayoutProductListValue = z.infer<typeof LayoutProductListValueSchema>;

const ResolvedFields = z.record(z.string(), z.unknown());

export const ResolvedLayoutBlockSchema = z.object({
  id: z.string(),
  type: z.string(),
  fields: ResolvedFields,
  /** False only for a block with `on_unavailable: keep_empty` whose reference is not visible. */
  available: z.boolean(),
});
export type ResolvedLayoutBlock = z.infer<typeof ResolvedLayoutBlockSchema>;

export const LayoutAreasSchema = z.object({
  desktop: z.array(z.string()),
  tablet: z.array(z.string()).optional(),
  mobile: z.array(z.string()).optional(),
});

export const ResolvedLayoutSectionSchema = z.object({
  id: z.string(),
  type: z.string(),
  layout: z.string().nullable(),
  /** `grid-template-areas` of the layout option; null when the definitions no longer have it. */
  areas: LayoutAreasSchema.nullable(),
  variant: z.string().nullable(),
  fields: ResolvedFields,
  slots: z.record(z.string(), ResolvedLayoutBlockSchema),
});
export type ResolvedLayoutSection = z.infer<typeof ResolvedLayoutSectionSchema>;

export const ResolvedLayoutSchema = z.object({
  layout_id: z.string(),
  /** The published revision number, or `draft` with a preview token. */
  revision: z.union([z.number().int(), z.literal('draft')]),
  /** The layout that matched (BR-F27-30): entity, group or type default, channel or all channels. */
  resolved_from: z.object({ target: LayoutTargetSchema, channel_id: z.string().nullable() }),
  template: z.string(),
  /** The locale the texts are in; untranslated values are the default locale's (BR-F27-17). */
  locale: z.string(),
  zones: z.record(z.string(), z.array(ResolvedLayoutSectionSchema)),
});
export type ResolvedLayout = z.infer<typeof ResolvedLayoutSchema>;

const ExpandList = z.preprocess(
  (value) => (typeof value === 'string' ? value.split(',').filter((part) => part !== '') : value),
  z.array(z.enum(LAYOUT_EXPANSIONS)).max(LAYOUT_EXPANSIONS.length),
);

export const storefrontLayoutResolve = registry.define({
  name: 'storefront_layout.resolve',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get the layout of a page',
  summary:
    'The published layout of a storefront page for a client (`client` key), target and channel, resolved entity first, then the group default (product or page type), then the type default, each channel-specific before all-channel (§8.7). `layout` is null when nothing matches: the storefront renders its code defaults. The target is sent flat: `target_type`, `target_id` or `target_slug`, and `target_key` for a custom placement. Texts are in `locale` with the default locale as fallback; references not visible in the channel are left out (or marked `available: false`), `product_list` fields are evaluated, and `expand` (comma list of products, categories, collections, brands, pages, assets) attaches summaries. With a `preview_token` the latest draft of the token’s layout is returned, never cached.',
  input: z.object({
    client: z.string().min(1).max(100),
    target_type: z.enum(LAYOUT_TARGET_TYPES),
    target_id: z.string().min(1).max(100).optional(),
    target_slug: z.string().min(1).max(255).optional(),
    target_key: z.string().min(1).max(64).optional(),
    channel: ChannelId.optional(),
    locale: z.string().min(2).max(35).optional(),
    preview_token: z.string().min(1).max(1024).optional(),
    expand: ExpandList.optional(),
  }),
  output: z.object({ layout: ResolvedLayoutSchema.nullable() }),
  permissions: [],
  http: { method: 'GET', path: '/layout' },
  channelScoped: true,
  mcp: { exclude: true },
});
