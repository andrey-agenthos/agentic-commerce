// Each module adds one line here, after its slice defines operations in `./<module>.ts`:
//   import './product.js';
// Importing the file registers its operations in `registry`.
import './auth.js';

export { registry } from './registry.js';
import './api-key.js';
export * from './api-key.js';
import './reference-data.js';
export * from './reference-data.js';
import './dashboard.js';
export * from './dashboard.js';
import './store-settings.js';
export * from './store-settings.js';
import './i18n.js';
export * from './i18n.js';
