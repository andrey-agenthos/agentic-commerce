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

// FE-32: Zustand stores are read through a selector.
const STORE_SELECTOR = [
  {
    selector: 'CallExpression[callee.name=/^use[A-Za-z]*Store$/][arguments.length=0]',
    message: 'FE-32: read the store through a selector (useShallow for several fields).',
  },
];

// FE-48a: shadcn/ui on Radix, never a native control. Allowed only in shared/ui and packages/ui.
const NATIVE_CONTROL_MESSAGE =
  'FE-48a: use the shadcn/Radix component from shared/ui (add it there first if it is missing), not a native control.';
const NATIVE_CONTROLS = [
  {
    selector: 'JSXOpeningElement[name.name=/^(select|option|datalist)$/]',
    message: NATIVE_CONTROL_MESSAGE,
  },
  {
    selector:
      'JSXOpeningElement[name.name="input"]:has(JSXAttribute[name.name="type"][value.value=/^(checkbox|radio|range|date|time|datetime-local|month|week|color)$/])',
    message: NATIVE_CONTROL_MESSAGE,
  },
  {
    selector: 'JSXOpeningElement[name.name=/^(input|textarea)$/]',
    message: 'FE-48a: use Input / Textarea from shared/ui.',
  },
  {
    selector:
      'CallExpression[callee.name=/^(confirm|alert|prompt)$/], CallExpression[callee.object.name="window"][callee.property.name=/^(confirm|alert|prompt)$/]',
    message: 'FE-48a: use ConfirmDialog / a toast, not window.confirm, alert or prompt.',
  },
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
        'no-restricted-syntax': ['error', ...STORE_SELECTOR, ...NATIVE_CONTROLS],
      },
    },
    {
      // The wrappers themselves are where the native element lives.
      files: ['**/shared/ui/**', '../../packages/ui/**'],
      rules: { 'no-restricted-syntax': ['error', ...STORE_SELECTOR] },
    },
    {
      // Tests may use literals and fixtures.
      files: ['**/*.test.{ts,tsx}', 'test/**'],
      rules: {
        'local/no-jsx-text-literals': 'off',
        'no-restricted-globals': 'off',
        // Test fixtures may render bare elements; the app code may not (FE-48a).
        'no-restricted-syntax': ['error', ...STORE_SELECTOR],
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
