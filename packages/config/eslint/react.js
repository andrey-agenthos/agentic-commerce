// The React preset of 05 §9, on top of the base preset. Used by apps/admin and packages/ui;
// the Next.js apps add eslint-config-next.
import queryPlugin from '@tanstack/eslint-plugin-query';
import routerPlugin from '@tanstack/eslint-plugin-router';
import { importX } from 'eslint-plugin-import-x';
import boundaries from 'eslint-plugin-boundaries';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import { base } from './base.js';
import { localRules } from './rules/index.js';

const REACT_VERSION = '19.3';

/** Where `src/` folders sit in apps/admin (05 §3); element types for FE-01. */
const ELEMENTS = [
  { type: 'feature', pattern: 'src/features/*' },
  { type: 'shared', pattern: 'src/shared' },
  { type: 'app', pattern: 'src/app' },
  { type: 'routes', pattern: 'src/routes' },
];

/**
 * @param {{ tsconfigRootDir: string, ignores?: string[] }} options
 */
export function reactPreset({ tsconfigRootDir, ignores = [] }) {
  return defineConfig(
    base({ tsconfigRootDir, ignores }),
    // eslint-plugin-react 7.37 detects the version through APIs ESLint 10 removed, so it is pinned.
    { settings: { react: { version: REACT_VERSION } } },
    reactHooks.configs.flat['recommended-latest'],
    react.configs.flat.recommended,
    react.configs.flat['jsx-runtime'],
    jsxA11y.flatConfigs.recommended,
    queryPlugin.configs['flat/recommended'],
    routerPlugin.configs['flat/recommended'],
    {
      files: ['**/*.{ts,tsx}'],
      languageOptions: { globals: globals.browser },
      settings: {
        'boundaries/elements': ELEMENTS,
        'boundaries/include': ['src/**/*'],
      },
      plugins: { local: localRules, boundaries, 'import-x': importX },
      rules: {
        'react/jsx-key': ['error', { checkFragmentShorthand: true }],
        'react/no-array-index-key': 'error',
        'react/jsx-no-useless-fragment': 'error',
        'react/function-component-definition': [
          'error',
          { namedComponents: 'function-declaration', unnamedComponents: 'arrow-function' },
        ],
        'react/no-unstable-nested-components': 'error',
        'react/prop-types': 'off',
        'react/jsx-no-leaked-render': 'error',
        'react/no-unknown-property': 'error',
        // TanStack Router's redirect() and notFound() are thrown by design.
        '@typescript-eslint/only-throw-error': [
          'error',
          {
            allow: [
              { from: 'package', package: '@tanstack/router-core', name: 'Redirect' },
              { from: 'package', package: '@tanstack/router-core', name: 'NotFoundError' },
            ],
          },
        ],
        'local/hook-calls-hook': 'error',
        'local/memo-needs-comment': 'error',
        'local/no-jsx-text-literals': 'error',
        // FE-01: `shared/` never imports from `features/`.
        'boundaries/dependencies': [
          'error',
          {
            default: 'allow',
            policies: [
              {
                from: { element: { type: 'shared' } },
                disallow: { to: { element: { type: 'feature' } } },
                message: 'FE-01: shared/ never imports from features/.',
              },
            ],
          },
        ],
        // FE-20: network calls belong to @commerce/api-client.
        'no-restricted-globals': [
          'error',
          { name: 'fetch', message: 'FE-20: use @commerce/api-client through TanStack Query.' },
        ],
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                // FE-01: another feature is reached only through its index.ts. Imports inside a
                // feature are relative and never name `features/`.
                group: ['**/features/*/**'],
                message: 'FE-01: import a feature through its index.ts only.',
              },
              {
                group: ['@commerce/api-client/*'],
                message: 'FE-20: import from @commerce/api-client only, never its internals.',
              },
            ],
          },
        ],
        // FE-32: Zustand stores are read through a selector.
        'no-restricted-syntax': [
          'error',
          {
            selector: 'CallExpression[callee.name=/^use[A-Za-z]*Store$/][arguments.length=0]',
            message: 'FE-32: read the store through a selector (useShallow for several fields).',
          },
        ],
      },
    },
    {
      // Tests may use literals and fixtures.
      files: ['**/*.test.{ts,tsx}', 'test/**'],
      rules: {
        'local/no-jsx-text-literals': 'off',
        'no-restricted-globals': 'off',
        '@typescript-eslint/no-non-null-assertion': 'off',
      },
    },
    {
      // Vite config and other tool files.
      files: ['*.config.{js,ts,mjs}'],
      languageOptions: { globals: globals.node },
    },
  );
}
