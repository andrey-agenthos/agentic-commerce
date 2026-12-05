import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from './create-rule.js';

type Options = [{ methods?: string[]; constructors?: string[] }?];

const DEFAULT_METHODS = [
  'toLocaleString',
  'toLocaleDateString',
  'toLocaleTimeString',
  'toFixed',
  'toPrecision',
];
const DEFAULT_CONSTRUCTORS = [
  'NumberFormat',
  'DateTimeFormat',
  'RelativeTimeFormat',
  'ListFormat',
  'DurationFormat',
];

/**
 * BR-F26-30 / F26 §8.8 item 2: numbers, dates, money, units and lists are formatted with the F26
 * formatting library, never by hand. Reports `toLocaleString()`-style methods, `toFixed()` and
 * direct `Intl.*Format` construction (the formatting library itself disables the rule).
 */
export const noManualFormat = createRule<Options, 'method' | 'intl'>({
  name: 'no-manual-format',
  meta: {
    type: 'problem',
    defaultOptions: [{}],
    docs: {
      description:
        'Disallow manual number and date formatting; use the F26 formatting library (BR-F26-30).',
    },
    messages: {
      method:
        '.{{name}}() formats by hand; use the F26 formatting library (format_number, format_date …).',
      intl: 'new Intl.{{name}}() formats by hand; use the F26 formatting library.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          methods: { type: 'array', items: { type: 'string' } },
          constructors: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context, [options]) {
    const methods = new Set(options?.methods ?? DEFAULT_METHODS);
    const constructors = new Set(options?.constructors ?? DEFAULT_CONSTRUCTORS);
    const memberName = (node: TSESTree.MemberExpression): string | undefined =>
      !node.computed && node.property.type === AST_NODE_TYPES.Identifier
        ? node.property.name
        : undefined;

    return {
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return;
        const name = memberName(node.callee);
        if (name !== undefined && methods.has(name)) {
          context.report({ node, messageId: 'method', data: { name } });
        }
      },
      NewExpression(node) {
        const callee = node.callee;
        if (callee.type !== AST_NODE_TYPES.MemberExpression) return;
        const name = memberName(callee);
        if (
          name !== undefined &&
          constructors.has(name) &&
          callee.object.type === AST_NODE_TYPES.Identifier &&
          callee.object.name === 'Intl'
        ) {
          context.report({ node, messageId: 'intl', data: { name } });
        }
      },
    };
  },
});
