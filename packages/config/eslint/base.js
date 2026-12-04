// Shared ESLint flat config for TypeScript packages and Node apps.
// React code adds the 05 §9 preset on top of this (built in F25.1).
import js from '@eslint/js';
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import prettier from 'eslint-config-prettier';
import { importX } from 'eslint-plugin-import-x';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

/**
 * @param {{ tsconfigRootDir: string, ignores?: string[] }} options
 */
export function base({ tsconfigRootDir, ignores = [] }) {
  return defineConfig(
    { ignores: ['dist/**', 'coverage/**', 'migrations/**', ...ignores] },
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    comments.recommended,
    {
      languageOptions: {
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      plugins: { 'import-x': importX },
      linterOptions: { reportUnusedDisableDirectives: 'error' },
      rules: {
        '@typescript-eslint/consistent-type-imports': [
          'error',
          { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
        ],
        '@typescript-eslint/switch-exhaustiveness-check': 'error',
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
        '@eslint-community/eslint-comments/require-description': 'error',
        '@eslint-community/eslint-comments/no-unlimited-disable': 'error',
        'import-x/no-default-export': 'error',
        'import-x/no-duplicates': 'error',
        eqeqeq: ['error', 'always'],
      },
    },
    {
      // Tool config files must default-export their config.
      files: ['*.config.{js,ts,mjs}', 'eslint.config.js'],
      rules: { 'import-x/no-default-export': 'off' },
    },
    {
      files: ['**/*.js'],
      extends: [tseslint.configs.disableTypeChecked],
    },
    prettier,
  );
}
