import { base } from '@commerce/config/eslint/base';

// `scripts/` holds the plain-Node reference-data generator; it is not part of the TypeScript project.
export default base({ tsconfigRootDir: import.meta.dirname, ignores: ['scripts/**'] });
