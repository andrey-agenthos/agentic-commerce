// Local rules of the React preset (05 §9, "Local rules"). Small on purpose: each one is a rule ID in 05.

const HOOK_NAME = /^use[A-Z0-9]/;
const MEMO_NAMES = new Set(['useMemo', 'useCallback', 'memo']);

function calleeName(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && node.property.type === 'Identifier') {
    return node.property.name;
  }
  return undefined;
}

/** FE-11: a function named `use…` calls at least one hook. */
const hookCallsHook = {
  meta: {
    type: 'problem',
    messages: {
      noHooks:
        'FE-11: "{{name}}" starts with "use" but calls no hook. Rename it and move it to lib/.',
    },
    schema: [],
  },
  create(context) {
    const stack = [];
    function enter(node, name) {
      stack.push({ node, name, hooks: 0 });
    }
    function leave() {
      const frame = stack.pop();
      if (frame?.name && HOOK_NAME.test(frame.name) && frame.hooks === 0) {
        context.report({ node: frame.node, messageId: 'noHooks', data: { name: frame.name } });
      }
    }
    function nameOf(node) {
      if (node.id?.name) return node.id.name;
      const parent = node.parent;
      if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') {
        return parent.id.name;
      }
      return undefined;
    }
    return {
      FunctionDeclaration: (node) => enter(node, nameOf(node)),
      'FunctionDeclaration:exit': leave,
      FunctionExpression: (node) => enter(node, nameOf(node)),
      'FunctionExpression:exit': leave,
      ArrowFunctionExpression: (node) => enter(node, nameOf(node)),
      'ArrowFunctionExpression:exit': leave,
      CallExpression(node) {
        const name = calleeName(node.callee);
        const frame = stack.at(-1);
        // `use` is React's own hook for promises and context.
        if (name && frame && (HOOK_NAME.test(name) || name === 'use')) frame.hooks += 1;
      },
    };
  },
};

/** FE-70: `useMemo`, `useCallback` and `memo` carry a comment that says why. */
const memoNeedsComment = {
  meta: {
    type: 'problem',
    messages: {
      comment:
        'FE-70: the React Compiler memoizes. Explain with a comment on the line above why "{{name}}" is needed (a measured problem or a library that needs a stable identity).',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (!name || !MEMO_NAMES.has(name)) return;
        const source = context.sourceCode;
        const statement =
          source.getAncestors(node).findLast((n) => /Statement|Declaration/.test(n.type)) ?? node;
        const comments = [
          ...source.getCommentsBefore(statement),
          ...source.getCommentsBefore(node),
        ];
        if (comments.length === 0) {
          context.report({ node, messageId: 'comment', data: { name } });
        }
      },
    };
  },
};

/** FE-49: no user-facing text in JSX; it goes through t(). The F26 package replaces this rule when it lands. */
const noJsxTextLiterals = {
  meta: {
    type: 'problem',
    messages: {
      text: 'FE-49: no user-facing string literals. Declare a message and render it through t().',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXText(node) {
        if (node.value.trim() !== '') context.report({ node, messageId: 'text' });
      },
      JSXExpressionContainer(node) {
        const { expression } = node;
        const isChild = node.parent.type === 'JSXElement' || node.parent.type === 'JSXFragment';
        if (
          isChild &&
          ((expression.type === 'Literal' && typeof expression.value === 'string') ||
            expression.type === 'TemplateLiteral')
        ) {
          context.report({ node, messageId: 'text' });
        }
      },
    };
  },
};

export const localRules = {
  rules: {
    'hook-calls-hook': hookCallsHook,
    'memo-needs-comment': memoNeedsComment,
    'no-jsx-text-literals': noJsxTextLiterals,
  },
};
