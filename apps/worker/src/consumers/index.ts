import type { ConsumerDefinition } from '@commerce/events';
import { analyticsSalesConsumer } from './analytics.js';
import { attributionConsumer } from './attribution.js';
import { giftCardDeliveryConsumer, giftCardPurchaseConsumer } from './gift-cards.js';
import { storefrontCachePurgeConsumer } from './cache-purge.js';
import { automationProfileConsumer } from './automation.js';
import { catalogMembershipConsumer } from './categories.js';
import { collectionMembershipConsumer } from './collections.js';
import { discountCatalogConsumer } from './discounts.js';
import { journeyConsumer } from './journeys.js';
import { loyaltyEnrollmentConsumer } from './loyalty.js';
import { merchandisingConsumer } from './merchandising.js';
import { channelPriceRuleConsumer } from './price-rules.js';
import { inventoryAvailabilityConsumer, inventoryPrivacyConsumer } from './inventory.js';
import { storefrontLayoutCleanupConsumer } from './layouts.js';
import { redirectSlugChangeConsumer } from './redirects.js';
import { reviewRequestConsumer } from './reviews.js';
import { searchIndexingConsumer, searchPrivacyConsumer } from './search.js';
import { webhookConsumer } from './webhooks.js';
import { wishlistPriceDropConsumer } from './wishlists.js';

/**
 * Every event consumer the worker runs. A module adds its own here (one line, additive):
 *
 *   import { webhookConsumer } from './webhooks.js';
 *   export const consumers: ConsumerDefinition[] = [webhookConsumer];
 *
 * The relay publishes each event to the queue of every consumer subscribed to its type.
 */
export const consumers: ConsumerDefinition[] = [
  catalogMembershipConsumer,
  collectionMembershipConsumer,
  // F04.9: fan-out of every event to the webhook endpoints.
  webhookConsumer,
  // F10.5: variant changes queue an availability recompute.
  inventoryAvailabilityConsumer,
  // F10.12: an erased customer's back-in-stock requests are deleted.
  inventoryPrivacyConsumer,
  // F27.3: purged target entities delete their layouts; purged assets flag layouts.
  storefrontLayoutCleanupConsumer,
  // F21.6: a changed slug of a public product, collection or brand gets a 301 from its old path.
  redirectSlugChangeConsumer,
  // F04.15: Storefront cache purge by surrogate tag.
  storefrontCachePurgeConsumer,
  // F13.13: paid orders and new fulfillments queue the issuance of purchased gift cards.
  giftCardPurchaseConsumer,
  giftCardDeliveryConsumer,
  // F13.4: catalogue changes queue promotion matching and promotion price refreshes.
  discountCatalogConsumer,
  // F12.10: price changes and rate updates queue channel price rule signals.
  channelPriceRuleConsumer,
  // F19.1: a new customer gets its F19 profile; F19.12: notification triggers.
  automationProfileConsumer,
  // F14.11: price drops of wished items.
  wishlistPriceDropConsumer,
  // F14.14: delivered and fulfilled fulfillments schedule review requests.
  reviewRequestConsumer,
  // F22 (B1A.1): order events post the sales ledger and the daily product rollup.
  analyticsSalesConsumer,
  // F22.4 §8.11: catalogue changes become search index tasks.
  searchIndexingConsumer,
  // F22.10: an erased customer's searches lose the person.
  searchPrivacyConsumer,
  // F19.14: events that start, stop or convert automations.
  journeyConsumer,
  // F19.20: order events that count an order for an email or correct the count.
  attributionConsumer,
  // F20.1: customer events enroll (automatic mode) and close loyalty members.
  loyaltyEnrollmentConsumer,
  // F11.4: product changes queue relation rule runs for the product as a source; F11.6: order
  // events keep the order baskets of co-purchase mining.
  merchandisingConsumer,
];
