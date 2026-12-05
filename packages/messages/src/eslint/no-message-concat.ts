import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from './create-rule.js';

type Options = [{ functions?: string[] }?];

const DEFAULT_FUNCTIONS = ['t', 'tr', 'formatMessage', 'renderMessage', 'msg'];

/**
 * BR-F26-03 / F26 §8.8 item 2: translated text is never concatenated. Reports `+` and template
 * literals that join the result of a message call (`t(...)`, `formatMessage(...)` …) with anything.
 */
export const noMessageConcat = createRule<Options, 'concat'>({
  name: 'no-message-concat',
  meta: {
    type: 'problem',
    defaultOptions: [{}],
    docs: {
      description:
        'Disallow concatenating translated messages; use one message with ICU arguments (BR-F26-03).',
    },
    messages: {
      concat:
        'Do not build text from translated fragments; make it one message with ICU arguments (BR-F26-03).',
    },
    schema: [
      {
        type: 'object',
        properties: { functions: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
  },
  create(context, [options]) {
    const functions = new Set(options?.functions ?? DEFAULT_FUNCTIONS);

    const isMessageCall = (node: TSESTree.Node): boolean => {
      if (node.type !== AST_NODE_TYPES.CallExpression) return false;
      const callee = node.callee;
      if (callee.type === AST_NODE_TYPES.Identifier) return functions.has(callee.name);
      return (
        callee.type === AST_NODE_TYPES.MemberExpression &&
        !callee.computed &&
        callee.property.type === AST_NODE_TYPES.Identifier &&
        functions.has(callee.property.name)
      );
    };
    const isConcat = (node: TSESTree.Node): boolean =>
      node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+';
    // Reports once, on the outermost `+` of a chain.
    const outermost = (node: TSESTree.BinaryExpression) => !isConcat(node.parent);
    const hasMessageOperand = (node: TSESTree.Node): boolean => {
      if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
        return hasMessageOperand(node.left) || hasMessageOperand(node.right);
      }
      return isMessageCall(node);
    };

    return {
      BinaryExpression(node) {
        if (node.operator === '+' && outermost(node) && hasMessageOperand(node)) {
          context.report({ node, messageId: 'concat' });
        }
      },
      TemplateLiteral(node) {
        if (node.expressions.some(isMessageCall)) context.report({ node, messageId: 'concat' });
      },
    };
  },
});
