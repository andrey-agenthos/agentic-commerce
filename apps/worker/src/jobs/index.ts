import type { ScheduledJob } from '@commerce/events';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/**
 * Every scheduled job the worker keeps on its clock. A module adds one line here (additive) and
 * starts the processor with `startJobProcessor(name, run, …)` in the process that has its
 * dependencies; the worker only schedules (see `@commerce/events` scheduled-jobs).
 */
export const jobs: ScheduledJob[] = [
  // F02 §7.3, BR-F02-37: expired role assignments and invitations; processed by the API (`MembersModule`).
  { name: 'members.sweep', everyMs: HOUR_MS },
  // F08.8-F08.10: collection visibility schedules and the materializer (due runs, hourly and nightly rebuilds); processed by the API (`CollectionsModule`).
  { name: 'collections.tick', everyMs: MINUTE_MS },
  // F13.3 §8.12.1: promotions scheduled → active and active/paused → ended on their window; processed by the API (`DiscountsModule`).
  { name: 'discounts.tick', everyMs: MINUTE_MS },
  // F13.4 §8.12.2 – §8.12.3: drains the materialization and promotion price queue and refreshes prices past a boundary; processed by the API (`DiscountsModule`).
  { name: 'discounts.refresh', everyMs: 5 * 1000 },
  { name: 'gift_cards.issue', everyMs: 15 * 1000 },
  // F13.13 §7.5: gift card deliveries due (scheduled send time, or never sent); processed by the API (`DiscountsModule`).
  { name: 'gift_cards.delivery', everyMs: 15 * 1000 },
  // F13.13 §7.4, §8.12.1: expires gift cards past their expiry and sends the expiry reminders; processed by the API (`DiscountsModule`).
  { name: 'gift_cards.expiry', everyMs: 15 * MINUTE_MS },
  // F13.9 §8.9: runs pending voucher code generation and import batches; processed by the API (`DiscountsModule`).
  { name: 'discounts.codes', everyMs: 5 * 1000 },
  // F13.10 §7.3: marks expired voucher and promotion reservations released; processed by the API (`DiscountsModule`).
  { name: 'discounts.sweep', everyMs: 5 * MINUTE_MS },
  // F13.14 §8.15: expires store credit lots past their expiry; processed by the API (`DiscountsModule`).
  { name: 'discounts.store_credit', everyMs: HOUR_MS },
  // F12.7 §7.2: price lists announce reaching valid_from / valid_until; processed by the API (`PriceListsModule`).
  { name: 'price_lists.tick', everyMs: MINUTE_MS },
  // F12.10 BR-F12-62 – BR-F12-64: channel price rule signals (locks, debounced incremental runs, rate updates behind the FX guard) and daily runs; processed by the API (`PriceListsModule`).
  { name: 'price_rules.tick', everyMs: 15 * 1000 },
  // F24.4 §8.8: provider health checks that are due; processed by the API (`IntegrationsModule`).
  { name: 'integrations.health_scan', everyMs: MINUTE_MS },
  // F16.4 §8.11: the PSP webhook inbox (deferred/failed receipts) and the status poll of unresolved
  // payment requests, every minute; processed by the API (`PaymentsModule`).
  { name: 'payments.webhook_inbox', everyMs: MINUTE_MS },
  { name: 'payments.status_poll', everyMs: MINUTE_MS },
  { name: 'payments.release_funds', everyMs: 15 * MINUTE_MS },
  { name: 'taxes.exemption_expiry', everyMs: 24 * 60 * MINUTE_MS },
  // F09.5 §8.10: purge of trashed assets past their retention, hourly; §8.9.2 usage reconciliation, nightly. Processed by the API (`MediaModule`).
  { name: 'media.purge', everyMs: HOUR_MS },
  { name: 'media.usage_reconcile', everyMs: 24 * HOUR_MS },
  // F04.3, BR-F04-08: key expiry, rotation overlaps and warnings; processed by the API (`ApiKeysModule`).
  { name: 'api_keys.sweep', everyMs: 5 * MINUTE_MS },
  // F09.6 §8.10: superseded versions past `version_retention_days`, hourly.
  { name: 'media.version_purge', everyMs: HOUR_MS },
  // F10.5 §8.12: drains the availability recompute queue of every environment; processed by the API (`InventoryModule`).
  { name: 'inventory.availability_recompute', everyMs: 5 * 1000 },
  // F10.6 §8.17: deletes expired checkout reservations and gives their units back; processed by the API (`InventoryModule`).
  { name: 'inventory.reservation_sweep', everyMs: MINUTE_MS },
  // F10.8 §8.11: converts the preorder allocations of variants whose preorder ended; processed by the API (`InventoryModule`).
  { name: 'inventory.preorder_convert', everyMs: MINUTE_MS },
  // F10.12 §8.14: back-in-stock dispatch waves and expiry of notify-me requests; processed by the API (`InventoryModule`).
  { name: 'inventory.stock_notification_dispatch', everyMs: MINUTE_MS },
  // F10.11 §8.19: nightly check of the cached stock quantities against their sources; processed by the API (`InventoryModule`).
  { name: 'inventory.reconcile', everyMs: 24 * HOUR_MS },
  // F14.6 §8.4: nightly RFM scoring of every environment's customers; processed by the API (`CustomersModule`).
  { name: 'customers.rfm', everyMs: 24 * HOUR_MS },
  // F14.7 §7.6, §8.5.2: queued and nightly recomputes of rule-based customer groups and expired static memberships; processed by the API (`CustomersModule`).
  { name: 'customers.groups', everyMs: MINUTE_MS },
  // F14.14 §8.15: sends the due review requests; processed by the API (`CustomersModule`).
  { name: 'customers.review_requests', everyMs: 15 * MINUTE_MS },
  // F14.10 §7.4: runs due data exports and erasures and deletes export files past their period; processed by the API (`CustomersModule`).
  { name: 'customers.privacy', everyMs: MINUTE_MS },
  // F19.1 §5.3: profiles of customers created before F19 or missed by the consumer; processed by the API (`AutomationsModule`).
  { name: 'automations.profile_backfill', everyMs: HOUR_MS },
  // F19.7 §7.6: DNS checks of pending sender identities and tracking domains, verified ones every 24 h; processed by the API (`AutomationsModule`).
  { name: 'automations.sender_verification', everyMs: 15 * MINUTE_MS },
  // F19.5 §8.5: audience counts and who entered the audiences automations start from; processed by the API (`AutomationsModule`).
  { name: 'automations.audience_compare', everyMs: 24 * HOUR_MS },
  // F19.8 BR-F19-74: double opt-in consents unconfirmed after 7 days go back to not_set; processed by the API (`AutomationsModule`).
  { name: 'automations.consent_expiry', everyMs: HOUR_MS },
  // F20.2 §8.6: releases due pending points, expires points and sends expiry warnings; processed by the API (`LoyaltyModule`).
  { name: 'loyalty.points', everyMs: 15 * MINUTE_MS },
  // F11.4 §8.3.2: queued relation rule runs (activation, rule and product changes) and the nightly full runs; processed by the API (`MerchandisingModule`).
  { name: 'merchandising.rules', everyMs: 15 * 1000 },
  // F11.6 §8.13: queued co-purchase mining runs, and the daily (or weekly) scheduled run when due; processed by the API (`MerchandisingModule`).
  { name: 'merchandising.copurchase', everyMs: 5 * MINUTE_MS },
  // F11.14 §8.10.2: managed bundle prices after a component's price changed; processed by the API (`MerchandisingModule`).
  { name: 'merchandising.bundle_prices', everyMs: MINUTE_MS },
  // F21.10 §8.9: the nightly SEO audit of every environment whose time of day has come; processed by the API (`ContentModule`).
  { name: 'content.seo_audit', everyMs: 15 * MINUTE_MS },
  // F18.14 §8.14: unpaid order reminders, expiry and overdue alerts, draft expiry, expired-order cleanup; processed by the API (`OrdersModule`).
  { name: 'orders.unpaid', everyMs: MINUTE_MS },
  // F18.13 §8.16: PDFs of issued invoices, invoices waiting for their app and retries of failed ones; processed by the API (`OrdersModule`).
  { name: 'orders.invoices', everyMs: 15 * 1000 },
  // F18.11 §7.3: reminds customers of the ship-by date of approved returns and cancels the ones past it; processed by the API (`OrdersModule`).
  { name: 'orders.return_deadlines', everyMs: 15 * MINUTE_MS },
  // F18.15 §8.15, BR-F18-18: risk assessment of new orders (≤ 30 s after placement); processed by the API (`OrdersModule`).
  { name: 'orders.risk', everyMs: 15 * 1000 },
  { name: 'orders.auto_fulfill', everyMs: 15 * 1000 },
  // F17.11 §8.11: polls carrier tracking of due labels; processed by the API (`ShippingModule`).
  { name: 'shipping.tracking_poll', everyMs: MINUTE_MS },
  // F15.9 §8.9: completes paid checkouts the shopper left (AC-F15-12); processed by the API (`CheckoutModule`).
  { name: 'checkout.auto_complete', everyMs: 30 * 1000 },
  // F15.10 §8.12: expiry of inactive checkouts and the daily purge; processed by the API.
  { name: 'checkout.expire', everyMs: 10 * MINUTE_MS },
  { name: 'checkout.purge', everyMs: 24 * HOUR_MS },
  { name: 'checkout.abandon', everyMs: 5 * MINUTE_MS },
  // F19.11 §8.13: dispatches due queued and scheduled messages; §5.1 purges rendered bodies past their retention. Processed by the API (`AutomationsModule`).
  { name: 'automations.message_dispatch', everyMs: 5 * 1000 },
  { name: 'automations.message_content_purge', everyMs: HOUR_MS },
  // F19.12 §8.16: turns the domain events stored by the automation consumer into notifications. Processed by the API (`AutomationsModule`).
  { name: 'automations.notification_dispatch', everyMs: 5 * 1000 },
  // F19.14: matches stored domain events to automations and runs the waits that are due; processed by the API (`JourneysModule`).
  { name: 'automations.journey_tick', everyMs: 5 * 1000 },
  // F19.19: starts scheduled one-time emails and queues the next batch of those sending; processed by the API (`BroadcastsModule`).
  { name: 'automations.broadcast_tick', everyMs: 5 * 1000 },
  // F19.20 §8.17: counts order events for the emails that led to them; processed by the API (`BroadcastsModule`).
  { name: 'automations.attribution_tick', everyMs: 5 * 1000 },
  // F22.3 §8.9: advances the search index builds (bulk load, validation, alias swap) and retires old versions, every 10 s; processed by the API (`SearchModule`).
  { name: 'search.index_tick', everyMs: 10 * 1000 },
  // F22.4 §8.11: the incremental search index tasks, every second (BR-F22-005: p95 under 5 s); and the weekly drift check (§8.9). Processed by the API (`SearchModule`).
  { name: 'search.index_tasks', everyMs: 1000 },
  { name: 'search.index_drift', everyMs: 7 * 24 * 60 * 60 * 1000 },
  // F22.10 §5.2.8: rebuilds today's and yesterday's analytics_daily_search from the query log and purges rows past retention. Processed by the API (`SearchModule`).
  { name: 'search.query_rollup', everyMs: 5 * MINUTE_MS },
  // F22.7 §8.6: the nightly boost_tags materialization of category merchandising rules. Processed by the API (`SearchModule`).
  { name: 'search.boost_tags', everyMs: 24 * HOUR_MS },
];
