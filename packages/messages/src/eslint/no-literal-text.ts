import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { createRule, hasLetters } from './create-rule.js';

type Options = [{ attributes?: string[]; calls?: string[]; allow?: string[] }?];

const DEFAULT_ATTRIBUTES = [
  'title',
  'placeholder',
  'alt',
  'label',
  'aria-label',
  'aria-description',
  'aria-valuetext',
  'aria-placeholder',
  'aria-roledescription',
];
const DEFAULT_CALLS = ['toast', 'alert', 'confirm'];

/** The text of a string literal or a template literal without substitutions, else `undefined`. */
function staticText(node: TSESTree.Node): string | undefined {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') return node.value;
  if (node.type === AST_NODE_TYPES.TemplateLiteral && node.expressions.length === 0) {
    return node.quasis.map((q) => q.value.cooked).join('');
  }
  return undefined;
}

/**
 * BR-F26-02 / F26 §8.8 item 2: no user-facing string literals in JSX. Reports text nodes, string
 * literals in JSX expression children, and string values of attributes that carry text for people
 * (`title`, `placeholder`, `alt`, `aria-label` …). Strings without a letter (punctuation,
 * digits, separators) pass, and so does anything in `allow`.
 */
export const noLiteralText = createRule<Options, 'literal'>({
  name: 'no-literal-text',
  meta: {
    type: 'problem',
    defaultOptions: [{}],
    docs: {
      description:
        'Disallow user-facing string literals in JSX; use a defineMessage() message (F26 BR-F26-02).',
    },
    messages: {
      literal:
        'User-facing text "{{text}}" must be a message (defineMessage), not a string literal.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          attributes: { type: 'array', items: { type: 'string' } },
          calls: { type: 'array', items: { type: 'string' } },
          allow: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context, [options]) {
    const attributes = new Set(options?.attributes ?? DEFAULT_ATTRIBUTES);
    const calls = new Set(options?.calls ?? DEFAULT_CALLS);
    const allow = new Set(options?.allow ?? []);

    const check = (node: TSESTree.Node, text: string | undefined) => {
      if (text === undefined || !hasLetters(text) || allow.has(text.trim())) return;
      context.report({ node, messageId: 'literal', data: { text: text.trim().slice(0, 40) } });
    };

    return {
      JSXText(node) {
        check(node, node.value);
      },
      JSXExpressionContainer(node) {
        // Children only; attribute values are handled by the JSXAttribute listener.
        if (node.parent.type === AST_NODE_TYPES.JSXAttribute) return;
        if (node.expression.type === AST_NODE_TYPES.JSXEmptyExpression) return;
        check(node.expression, staticText(node.expression));
      },
      JSXAttribute(node) {
        if (node.name.type !== AST_NODE_TYPES.JSXIdentifier || !attributes.has(node.name.name))
          return;
        const value = node.value;
        if (!value) return;
        if (value.type === AST_NODE_TYPES.JSXExpressionContainer) {
          if (value.expression.type === AST_NODE_TYPES.JSXEmptyExpression) return;
          check(value.expression, staticText(value.expression));
        } else {
          check(value, staticText(value));
        }
      },
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.Identifier || !calls.has(node.callee.name)) return;
        const first = node.arguments[0];
        if (first) check(first, staticText(first));
      },
    };
  },
});
