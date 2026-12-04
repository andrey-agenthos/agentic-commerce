import { base } from '@commerce/config/eslint/base';
import { defineConfig } from 'eslint/config';

export default defineConfig(base({ tsconfigRootDir: import.meta.dirname }), {
  languageOptions: {
    // Nest reads constructor parameter types at runtime, so consistent-type-imports must not turn
    // injected classes into type-only imports.
    parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true },
  },
  rules: {
    // Nest modules are empty classes carrying a decorator.
    '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    // Nest declares its option types as classes but documents plain object literals for them.
    '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
  },
});
