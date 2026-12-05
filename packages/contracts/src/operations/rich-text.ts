// F21 rich-text block model (slice F21.1): the two helper operations of §9.2. They are pure
// functions of their input plus reference lookups, so editors and agents can check a document
// before saving it. They need `assets:read` (spec: "any authenticated admin"): references are
// checked against the library, so the request runs in the environment scope, which the gateway
// opens only for permission-checked operations. Handlers: apps/api/src/rich-text. The library: packages/rich-text.
import { z } from 'zod';
import { registry } from './registry.js';

/** The owner fields that restrict the block types (F21 §8.1.2); `packages/rich-text` has the policies. */
export const RICH_TEXT_FIELD_POLICIES = [
  'page.content',
  'product.description',
  'catalog.description',
  'email.content',
] as const;

const Document = z.record(z.string(), z.unknown());

const Issue = z.object({
  code: z.string(),
  /** Path inside the document, e.g. `document.blocks[2].data.asset_id`. */
  field: z.string(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const RichTextValidationSchema = z.object({
  document: z.object({
    time: z.number(),
    version: z.string(),
    blocks: z.array(
      z.object({ id: z.string(), type: z.string(), data: z.record(z.string(), z.unknown()) }),
    ),
  }),
  plaintext: z.string(),
  warnings: z.array(Issue),
  asset_refs: z.array(
    z.object({ asset_id: z.string(), field: z.string(), block_type: z.string() }),
  ),
  entity_refs: z.array(z.object({ entity_type: z.string(), id: z.string(), field: z.string() })),
});
export type RichTextValidation = z.infer<typeof RichTextValidationSchema>;

export const richTextValidate = registry.define({
  name: 'rich_text.validate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate a rich-text document',
  summary:
    'Normalizes a block document for an owner field: unknown or disallowed blocks, bad references and over-long text are rejected with their paths; markup outside the allow-list is stripped and reported as warnings. Returns the normalized document, its plaintext projection and the asset and entity references.',
  input: z.object({
    document: Document,
    field_policy: z.enum(RICH_TEXT_FIELD_POLICIES),
  }),
  output: RichTextValidationSchema,
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/rich-text/validate' },
});

export const richTextRenderHtml = registry.define({
  name: 'rich_text.render_html',
  surface: 'admin',
  kind: 'read_action',
  title: 'Render a rich-text document as HTML',
  summary:
    'Renders a block document as semantic HTML with images from the media library (`srcset` and `sizes` per block width). Internal links resolve for the channel and locale; unresolvable ones carry `data-broken`. Product and grid blocks render as placeholders the storefront hydrates.',
  input: z.object({
    document: Document,
    field_policy: z.enum(RICH_TEXT_FIELD_POLICIES).default('page.content'),
    channel_id: z.string().max(64).optional(),
    locale: z.string().max(35).optional(),
  }),
  output: z.object({ html: z.string() }),
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/rich-text/render-html' },
});
