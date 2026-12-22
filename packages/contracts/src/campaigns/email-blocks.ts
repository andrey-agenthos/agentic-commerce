// F19 §8.12.2, §1.4 (slice F19.10 part 1): the eight blocks of a visual email and the personal
// details that can be placed inside their texts. The server compiles the blocks to HTML
// (apps/api/src/automations/email-blocks.ts); the admin editor writes them.
import { z } from 'zod';

/** Personal details a text can show. A customer's detail needs a fallback (BR: AC-F19-88). */
export const CUSTOMER_DETAILS = ['first_name', 'last_name'] as const;
export type CustomerDetail = (typeof CUSTOMER_DETAILS)[number];

const Fallback = z.string().trim().min(1).max(100);

export const TextPartSchema = z.union([
  z.object({ type: z.literal('text'), value: z.string().max(5000) }),
  z.object({ type: z.literal('detail'), detail: z.enum(CUSTOMER_DETAILS), fallback: Fallback }),
  z.object({ type: z.literal('detail'), detail: z.literal('store_name') }),
]);
export type TextPart = z.infer<typeof TextPartSchema>;

export const RichTextSchema = z.array(TextPartSchema).max(200);
export type RichText = z.infer<typeof RichTextSchema>;

const Url = z.url({ protocol: /^https?$/ }).max(2000);
const Label = z.string().trim().min(1).max(100);
const BlockId = z.string().min(1).max(40);

/** Where a button leads. `cart` is the shopper's cart and carries the email's discount code. */
export const LinkTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cart') }),
  z.object({ kind: z.literal('store') }),
  z.object({ kind: z.literal('url'), url: Url }),
]);
export type LinkTarget = z.infer<typeof LinkTargetSchema>;

export const EMAIL_BLOCK_TYPES = [
  'text',
  'image',
  'button',
  'product',
  'cart_items',
  'discount_code',
  'divider',
  'footer',
] as const;
export type EmailBlockType = (typeof EMAIL_BLOCK_TYPES)[number];

export const EmailBlockSchema = z.discriminatedUnion('type', [
  z.object({
    id: BlockId,
    type: z.literal('text'),
    style: z.enum(['normal', 'heading']).default('normal'),
    text: RichTextSchema,
  }),
  z.object({
    id: BlockId,
    type: z.literal('image'),
    url: Url,
    alt: z.string().trim().min(1).max(200),
    link: Url.nullable().default(null),
  }),
  z.object({ id: BlockId, type: z.literal('button'), label: Label, target: LinkTargetSchema }),
  z.object({
    id: BlockId,
    type: z.literal('product'),
    product_id: z.string().max(64),
    title: z.string().trim().min(1).max(200),
    image_url: Url.nullable().default(null),
    url: Url,
    button_label: Label,
  }),
  z.object({
    id: BlockId,
    type: z.literal('cart_items'),
    total_label: Label,
    button_label: Label,
  }),
  z.object({
    id: BlockId,
    type: z.literal('discount_code'),
    title: RichTextSchema,
    /** The key of the automation step that issued the code; null: the last one issued. */
    step_key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/)
      .nullable()
      .default(null),
    show_expiry: z.boolean().default(true),
    expiry_label: Label,
  }),
  z.object({ id: BlockId, type: z.literal('divider') }),
  z.object({
    id: BlockId,
    type: z.literal('footer'),
    text: RichTextSchema.default([]),
    unsubscribe_label: Label,
    preferences_label: Label,
  }),
]);
export type EmailBlock = z.infer<typeof EmailBlockSchema>;

export const VisualBodySchema = z.object({
  type: z.literal('visual'),
  blocks: z.array(EmailBlockSchema).max(100),
});

// ---------------------------------------------------------------------------------------------
// Subject and preheader are plain Liquid strings; these two functions write and read them.

const BRACE = '{{ "{" }}';

export function richTextToLiquid(parts: RichText): string {
  return parts
    .map((part) => {
      if (part.type === 'text') return part.value.replaceAll('{', BRACE);
      if (part.detail === 'store_name') return '{{ store.name }}';
      const name = `customer.${part.detail}`;
      return `{% if ${name} and ${name} != "" %}{{ ${name} }}{% else %}${part.fallback.replaceAll('{', BRACE)}{% endif %}`;
    })
    .join('');
}

const TOKEN =
  /\{\{ "\{" \}\}|\{\{ store\.name \}\}|\{% if customer\.(first_name|last_name) and customer\.\1 != "" %\}\{\{ customer\.\1 \}\}\{% else %\}((?:\{\{ "\{" \}\}|[^{])*)\{% endif %\}/g;

/** The parts of a string written by `richTextToLiquid`, or null for hand-written Liquid. */
export function richTextFromLiquid(source: string): RichText | null {
  const parts: RichText = [];
  let text = '';
  let last = 0;
  const flush = () => {
    if (text !== '') parts.push({ type: 'text', value: text });
    text = '';
  };
  const plain = (chunk: string) => {
    if (chunk.includes('{{') || chunk.includes('{%')) return false;
    text += chunk;
    return true;
  };
  for (const match of source.matchAll(TOKEN)) {
    if (!plain(source.slice(last, match.index))) return null;
    last = match.index + match[0].length;
    if (match[0] === BRACE) {
      text += '{';
      continue;
    }
    flush();
    const detail = match[1] as CustomerDetail | undefined;
    parts.push(
      detail
        ? { type: 'detail', detail, fallback: (match[2] ?? '').replaceAll(BRACE, '{') }
        : { type: 'detail', detail: 'store_name' },
    );
  }
  if (!plain(source.slice(last))) return null;
  flush();
  return parts;
}
