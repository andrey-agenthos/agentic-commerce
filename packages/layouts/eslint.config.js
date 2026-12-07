import { base } from '@commerce/config/eslint/base';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  base({ tsconfigRootDir: import.meta.dirname, ignores: ['scripts/**'] }),
  {
    rules: {
      // The validators record an issue and bail out in one statement: `return issues.invalid(...)`.
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-meaningless-void-operator': 'off',
    },
  },
);
