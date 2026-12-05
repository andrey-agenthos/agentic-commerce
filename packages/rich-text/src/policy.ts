import { BLOCK_TYPES, type BlockType } from './catalog.js';

/**
 * §8.1.2 "Field restrictions by owner": which block types an owning field accepts. `custom:` app
 * blocks are accepted where the policy says so. Unknown keys are refused by the operation.
 */
export type FieldPolicy = { allowed: readonly BlockType[]; custom: boolean };

const ALL = BLOCK_TYPES;
const without = (...types: BlockType[]): BlockType[] => ALL.filter((t) => !types.includes(t));

export const FIELD_POLICIES = {
  /** F21 page content: everything; `html` still needs the page type to allow it and `pages:write_html`. */
  'page.content': { allowed: ALL, custom: true },
  /** F07 product and variant descriptions. */
  'product.description': { allowed: without('product_grid', 'html'), custom: false },
  /** F08 category, collection and brand descriptions. */
  'catalog.description': { allowed: without('html'), custom: false },
  /** F19 email blocks have their own renderer and support a subset. */
  'email.content': {
    allowed: [
      'paragraph',
      'header',
      'list',
      'image',
      'button',
      'product',
      'product_grid',
      'delimiter',
      'spacer',
      'columns',
    ],
    custom: false,
  },
} as const satisfies Record<string, FieldPolicy>;
export type FieldPolicyKey = keyof typeof FIELD_POLICIES;
export const FIELD_POLICY_KEYS = Object.keys(FIELD_POLICIES) as FieldPolicyKey[];
