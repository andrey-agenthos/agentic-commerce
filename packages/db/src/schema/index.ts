// Drizzle schema barrel: every table in the platform is exported from here, one file per module
// (e.g. `./identity.ts` for F01, `./tenancy.ts` for F02). drizzle-kit reads this file to generate
// migrations, and the TN-04 catalog check tests every table it finds in the database.
//
// Environment (E) and organization (O) tables use the helpers in `../columns.ts`:
//   environmentId() / organizationId(), standardColumns(), tenantIsolation('environment' | 'organization').
export * from './identity.js';
export * from './developer-platform.js';
export * from './api-keys.js';
export * from './reference-data.js';
export * from './localization.js';
export * from './tenancy.js';
export * from './access.js';
export * from './store-settings.js';
export * from './audit.js';
export * from './channels.js';
export * from './attributes.js';
export * from './media.js';
export * from './exchange-rates.js';
export * from './translations.js';
export * from './staff-notifications.js';
export * from './ui-state.js';
export * from './products.js';
export * from './attribute-assignments.js';
export * from './taxes.js';
export * from './invitation.js';
export * from './audit-export.js';
export * from './categories.js';
export * from './collections.js';
export * from './customers.js';
export * from './customer-auth.js';
export * from './wishlists.js';
export * from './customer-groups.js';
export * from './warehouses.js';
export * from './inventory.js';
export * from './digital.js';
export * from './returns.js';
export * from './webhooks.js';
export * from './layouts.js';
export * from './shipping.js';
export * from './integrations.js';
export * from './shipping-carriers.js';
export * from './shipping-packages.js';
export * from './shipping-labels.js';
export * from './discounts.js';
export * from './price-lists.js';
export * from './channel-price-rules.js';
export * from './payments.js';
export * from './developer-settings.js';
export * from './request-log.js';
export * from './orders.js';
export * from './checkout.js';
export * from './automations.js';
export * from './messaging.js';
export * from './message-templates.js';
export * from './messages.js';
export * from './notifications.js';
export * from './content.js';
export * from './analytics.js';
export * from './merchandising.js';
export * from './search.js';
export * from './search-engine.js';
export * from './reviews.js';
export * from './hosted-checkout.js';
export * from './journeys.js';
export * from './segments.js';
export * from './broadcasts.js';
export * from './loyalty.js';
