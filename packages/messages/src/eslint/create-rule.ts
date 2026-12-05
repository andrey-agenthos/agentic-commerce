import { ESLintUtils } from '@typescript-eslint/utils';

export const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/commerce/commerce/blob/main/spec/features/F26-ui-localization.md#88-ci-rules-codebase--catalogs (${name})`,
);

/** A string that a person could read: it contains at least one letter. */
export const hasLetters = (text: string): boolean => /\p{L}/u.test(text);
