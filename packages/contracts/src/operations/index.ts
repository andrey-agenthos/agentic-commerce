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
import './organization.js';
export * from './organization.js';
import './role.js';
export * from './role.js';
import './access.js';
export * from './access.js';
import './store-settings.js';
export * from './store-settings.js';
import './i18n.js';
export * from './i18n.js';
import './tenancy.js';
export * from './tenancy.js';
import './channels.js';
export * from './channels.js';
import './attribute.js';
export * from './attribute.js';
import './attribute-group.js';
export * from './attribute-group.js';
import './product-type.js';
export * from './product-type.js';
import './media.js';
export * from './media.js';
import './upload-sessions.js';
export * from './upload-sessions.js';
import './media-pipeline.js';
export * from './media-pipeline.js';
