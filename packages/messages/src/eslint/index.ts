import type { TSESLint } from '@typescript-eslint/utils';
import { noLiteralText } from './no-literal-text.js';
import { noManualFormat } from './no-manual-format.js';
import { noMessageConcat } from './no-message-concat.js';

/**
 * ESLint plugin of F26 §8.8 item 2. The React preset (F25.1, 05 §9) spreads `messagesLint` into
 * its config for the files that render UI:
 *
 * ```js
 * import { messagesLint } from '@commerce/messages/eslint';
 * export default [...base(...), { files: ['src/**\/*.{ts,tsx}'], ...messagesLint }];
 * ```
 */
export const plugin = {
  meta: { name: '@commerce/messages' },
  rules: {
    'no-literal-text': noLiteralText,
    'no-manual-format': noManualFormat,
    'no-message-concat': noMessageConcat,
  },
};

export const messagesLint = {
  plugins: { messages: plugin },
  rules: {
    'messages/no-literal-text': 'error',
    'messages/no-manual-format': 'error',
    'messages/no-message-concat': 'error',
  },
} satisfies TSESLint.FlatConfig.Config;

export { noLiteralText, noManualFormat, noMessageConcat };
