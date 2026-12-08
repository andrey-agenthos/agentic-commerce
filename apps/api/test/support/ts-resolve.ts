import { registerHooks } from 'node:module';

// Lets plain Node run TypeScript sources of this package (F13.5 cross-process determinism test):
// relative `.js` specifiers that do not exist resolve to the `.ts` file next to them; Node strips
// the types itself.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && specifier.endsWith('.js')) {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      }
      throw error;
    }
  },
});
