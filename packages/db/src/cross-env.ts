/**
 * Every reason a caller may cross environments with `runCrossEnv` (06 TN-07).
 * Adding a key here is a reviewed change: say which job uses it and why it cannot run in one scope.
 * Once a cross-environment job knows which environment a unit of work belongs to, it processes
 * that unit inside `runInScope`.
 */
export const CROSS_ENV_REASONS = {
  journey_tick: 'F19.14: find the environments with automation signals or due waits',
  consumer_replay:
    "F04.23: the replay job lists the event consumer cursors of all environments that are replaying, then hands each its next batch of events inside that environment's scope.",
  request_log_retention:
    'F04.23: the daily job deletes api_request_log rows of all organizations older than their retention.',
  outbox_relay:
    'F04.8: the relay claims unsent outbox rows of all environments (FOR UPDATE SKIP LOCKED) and publishes them.',
  event_type_seed:
    'F04.8: the deploy seeds event_type_definition, a global table, from the code declarations.',
  event_partitions:
    'F04.8: the worker adds the next months of domain_event partitions (a schema-level job).',
  idempotency_purge:
    'F04.6: the purge job deletes expired idempotency records of all environments and organizations.',
  mcp_partitions:
    'F04.16: the worker adds the next months of mcp_tool_call partitions (a schema-level job).',
  environment_operation_claim:
    "F02.13: the provisioning engine claims the next due environment_operation of any organization (FOR UPDATE SKIP LOCKED) and then works on it inside that organization's scope.",
  price_history_partitions:
    'F07.4: the worker adds the next months of variant_price_history partitions (a schema-level job).',
  stock_movement_partitions:
    'F10.3: the worker adds the next months of stock_movement partitions (a schema-level job).',
  audit_partitions:
    'F02.10: the worker adds the next months of audit_log_entry partitions (a schema-level job).',
  mcp_session_expiry:
    'F04.16: the worker closes MCP sessions of all organizations that are idle or past their lifetime (7.7).',
  upload_session_expiry:
    "F09.2: the expiry job claims upload sessions of all environments that are past expires_at, then closes each inside its environment's scope.",
  media_pipeline_claim:
    "F09.3: the media worker claims the next queued asset version of any environment (FOR UPDATE SKIP LOCKED) and then processes it inside that environment's scope.",
  media_import_claim:
    "F09.8: the import worker claims the next URL import or uploaded ZIP archive of any environment (FOR UPDATE SKIP LOCKED) and then fetches or extracts it inside that environment's scope.",
  product_visibility_schedule:
    "F07.3: the scheduler finds the environments whose product channel listings reached their publish or unpublish time, then flips each listing inside that environment's scope.",
  audit_export_claim:
    "F02.11: the audit export worker claims the next queued audit_log_export of any organization (FOR UPDATE SKIP LOCKED) and then works on it inside that organization's scope.",
  audit_retention:
    'F02.11: the daily job lists the organizations whose audit entries it purges (BR-F02-93) and whose hash chains it verifies (BR-F02-92), then works on each inside its organization scope.',
  collection_materialization_due:
    "F08.10: the materializer lists the smart collections of all environments that are pending, failed and due for a retry, stuck, or idle past the nightly window, and the environments with a dirty queue; each run then works inside its environment's scope.",
  collection_materialization_hourly:
    'F08.10: the hourly job queues smart collections whose rules use a short time window (within_last_days and similar) across all environments for a rebuild (§8.8.4).',
  collection_visibility_schedule:
    "F08.8: the scheduler finds the environments whose collection channel listings reached their publish or unpublish time, then flips each listing inside that environment's scope.",
  media_rendition_claim:
    "F09.4: the rendition worker claims the next pending pre-generated image rendition of any environment (FOR UPDATE SKIP LOCKED) and then renders it inside that environment's scope.",
  media_delivery_lookup:
    "F09.4: the public media host maps {media_path_token} of a delivery URL to its environment before any scope exists; the lookup reads that one media_settings row and its environment, and the request is then served inside the environment's scope.",
  media_purge_scan:
    "F09.5: the hourly purge job lists the trashed assets of all environments whose retention ended, then purges each inside its environment's scope.",
  media_usage_reconcile_scan:
    "F09.5: the nightly job lists the environments that have a media library, then reconciles the asset usage index of each inside its environment's scope.",
  price_rule_signals:
    "F12.10: the price rule tick lists the environments with queued channel price rule signals or active daily rules, then drains each queue and runs the due rules inside that environment's scope.",
  price_list_schedule:
    "F12.7: the scheduler finds the environments whose active price lists reached valid_from or valid_until without that boundary being announced, then announces each inside that environment's scope.",
  discount_schedule:
    "F13.3, F13.9: the scheduler finds the environments whose promotions or vouchers reached their start or end time, then moves each inside that environment's scope.",
  discount_code_batch_claim:
    "F13.9: the code batch job lists the environments that have pending voucher code generation or import batches, then runs each batch inside that environment's scope.",
  discount_reservation_sweep:
    "F13.10: the sweeper lists the environments that have expired voucher or promotion reservations, then marks them released inside that environment's scope.",
  store_credit_expiry_scan:
    "F13.14: the hourly store credit job lists the environments that have store credit lots past their expiry, then expires them account by account inside that environment's scope.",
  gift_card_issue_scan:
    "F13.13: the gift card issue job lists the environments that have queued paid or fulfilled orders, then issues the purchased cards of each order inside that environment's scope.",
  gift_card_delivery_scan:
    "F13.13: the gift card delivery job lists the environments that have active cards whose delivery is due (scheduled send time reached or never sent), then requests each delivery inside that environment's scope.",
  gift_card_expiry_scan:
    "F13.13: the gift card expiry job lists the environments that have cards past their expiry or due an expiry reminder, then expires or reminds each inside that environment's scope.",
  discount_refresh_claim:
    "F13.4: the refresh job lists the environments that have queued promotion materializations, product re-matches or price cache refreshes, then drains each queue inside that environment's scope.",
  media_version_purge_scan:
    "F09.6: the hourly job lists the superseded asset versions of all environments whose retention ended, then deletes each inside its environment's scope.",
  webhook_dispatch:
    "F04.9: the dispatcher claims the next due webhook_delivery of any environment (FOR UPDATE SKIP LOCKED) and then sends it inside that environment's scope.",
  api_key_expiry:
    "F04.3: the 5-minute sweeper lists the environment API keys of all environments that expire, finished a rotation overlap or are due an expiry warning, then works on each inside its environment's scope.",
  availability_recompute_claim:
    "F10.5: the recompute job lists the environments that have queued variant × channel availability recomputations, then drains each queue inside that environment's scope.",
  customer_rfm_scan:
    'F14.6 §8.4: the nightly RFM job lists the environments that have customers with orders, then scores each in its own scope.',
  review_request_scan:
    'F14.14 §8.15: the review request job lists the environments with scheduled review requests, then sends the due ones inside each scope.',
  seo_audit_scan:
    'F21.10 §8.9: the nightly SEO audit job lists the environments whose scheduled run is due, then audits each inside its own scope.',
  customer_group_scan:
    'F14.7 §7.6: the group job lists rule-based groups due for a recompute and environments with expired static memberships, then works on each inside its own scope.',
  reconciliation_scan:
    "F10.11: the nightly reconciliation job lists the environments whose stock rows changed in the last 48 hours, then checks and corrects the cached quantities inside each environment's scope.",
  preorder_conversion_scan:
    "F10.8: the 1-minute preorder job lists the environments that have preorder allocations of variants no longer in preorder, then converts them inside each environment's scope.",
  stock_notification_scan:
    "F10.12: the 1-minute back-in-stock job lists the environments with pending notify-me requests, then expires old ones and dispatches waves inside each environment's scope.",
  reservation_sweep_claim:
    "F10.6: the 60-second reservation sweeper lists the environments that have expired checkout reservations, then deletes them and corrects the reserved quantities inside each environment's scope.",
  integration_definition_seed:
    'F24.1: the deploy seeds integration_definition, a global table, from the definition files in the repository.',
  integration_health_scan:
    "F24.4: the 1-minute health job lists the active integration connections of all environments whose health check is due, then runs each check inside its environment's scope.",
  layout_revision_retention:
    "F27.4: the maintenance job lists the environments that have layout revisions older than 365 days, then deletes the ones past retention (BR-F27-22) inside each environment's scope.",
  payment_webhook_lookup:
    "F16.4: the PSP webhook endpoint maps /payments/webhooks/{pgc}/{token} to its gateway's environment before any scope exists; the lookup reads that one payment_gateway_config row and its environment, and the webhook is then handled inside the environment's scope.",
  payment_webhook_inbox:
    "F16.4: the inbox job lists the environments with webhook receipts due for (re)processing, then processes each receipt inside its environment's scope.",
  tax_exemption_expiry:
    "F12.5: the nightly job lists the environments with active tax exemptions past or near their valid_until, then expires them and announces the coming expiry inside each environment's scope (BR-F12-33).",
  payment_release_funds:
    "F16.7: the funds-release job lists the checkouts with open amounts on transactions not attached to an order, then releases each inside its environment's scope (§8.9).",
  payment_status_poll:
    "F16.4: the status poll lists the environments with connector payment requests that have no result yet, then asks the provider and records the answer inside each environment's scope.",
  automation_profile_backfill:
    "F19.1: the profile backfill lists the active environments, then creates the missing customer_profile rows of each inside that environment's scope (§5.3).",
  sender_identity_verification:
    "F19.7: the sender verification job lists the email sender identities and tracking domains of all environments that are due for a DNS check (§7.6), then checks each inside its environment's scope.",
  audience_daily_comparison:
    "F19.5: the daily audience job lists the environments that have audiences, then counts and compares each inside that environment's scope.",
  consent_double_opt_in_expiry:
    "F19.8: the consent expiry job lists the environments with double opt-in confirmations pending for more than 7 days, then resets those consents to not_set inside each environment's scope (BR-F19-74).",
  order_unpaid_scan:
    "F18.14: the 1-minute unpaid order job lists the environments with orders whose payment reminder, due date, draft expiry or expired-order cleanup is due (§8.14), then handles each order inside its environment's scope.",
  checkout_expiry:
    'F15.10: the 10-minute expiry job lists the environments with active checkouts past expires_at (§8.12), then expires each inside its scope.',
  checkout_abandonment:
    'F15.10: the 5-minute abandonment job lists the environments with active, not yet abandoned checkouts (§8.12), then applies the channel thresholds inside each scope.',
  checkout_purge:
    'F15.10: the daily purge job lists the environments with expired or completed checkouts (§8.12), then deletes the old ones inside their scope.',
  checkout_auto_complete:
    "F15.9: the 30-second auto-complete job lists the environments with active checkouts whose auto_complete_at is due (§8.9), then completes each checkout inside its environment's scope.",
  shipment_tracking_poll:
    "F17.11: the 1-minute tracking poll lists the environments with purchased labels whose next poll is due (§8.11), then polls the carriers and ingests the events inside each environment's scope.",
  order_invoice_job_scan:
    'F18.13 §8.16: the orders.invoices job lists environments with invoices waiting for their PDF or their provider.',
  order_return_deadline_scan:
    "F18.11: the return deadline job lists the environments with approved returns near or past their ship-by date (§7.3), then reminds or cancels each inside its environment's scope.",
  order_auto_fulfill_scan:
    "F18.7: the auto-fulfill job lists the environments with paid orders not on hold that still hold digital or service units to fulfil (§8.10), then fulfils each order inside its environment's scope.",
  gdpr_request_scan:
    "F14.10 §7.4: the privacy job lists the environments with data requests to run or export files past their download period, then processes them inside each environment's scope.",
  order_risk_scan:
    "F18.15: the risk job lists the environments with orders placed in the last day that were not assessed yet (§8.15), then assesses each order inside its environment's scope.",
  broadcast_tick:
    "F19.19: the one-time email job lists the environments with a scheduled email that is due or one being sent, then takes the audience and queues the next batch inside each environment's scope (§8.14.1).",
  attribution_signals:
    "F19.20: the results job lists the environments with order events waiting to be counted, then attributes each order inside its environment's scope (§8.17).",
  message_dispatch:
    "F19.11: the message dispatcher lists the environments with queued or scheduled messages that are due, then checks, renders and sends each message inside its environment's scope (§8.13).",
  message_content_purge:
    "F19.11: the body purge lists the environments with rendered message bodies older than the shortest retention, then deletes the bodies past that environment's message_body_retention_days inside its scope (§5.1).",
  notification_dispatch:
    "F19.12: the notification job lists the environments with pending notification triggers (domain events stored by the worker's automation consumer), then turns each into messages inside its environment's scope (§8.16).",
  messaging_webhook_lookup:
    "F19.11: the provider webhook endpoint /hooks/messaging/{mcc} maps the channel config to its environment before any scope exists; the lookup reads that one messaging_channel_config row and its environment, and the webhook is then handled inside the environment's scope.",
  search_index_tasks:
    "F22.4: the incremental indexing job lists the environments with due search index tasks, then processes them inside each environment's scope.",
  search_index_drift:
    "F22.4: the weekly drift check lists the environments with a live search index, then compares a sample of documents inside each environment's scope.",
  search_boost_tags:
    "F22.7: the nightly boost_tags refresh lists the environments with a live search index, then re-projects their products inside each environment's scope when category merchandising rules with boosts or buries are active or changed.",
  search_query_log_partitions:
    'F22.10: the worker adds the next months of search_query_log partitions (a schema-level job).',
  search_query_rollup:
    "F22.10: the search rollup lists the environments with query log rows of the last two days or past their retention, then rebuilds analytics_daily_search and deletes old rows inside each environment's scope.",
  search_index_tick:
    "F22.3: the index build tick lists the environments with search index builds in progress, settings changes to apply or versions to clean up (and, every few minutes, every environment for missing indexes), then advances them inside each environment's scope.",
  loyalty_points_scan:
    "F20.2 §8.6: the points job lists the environments with an active or paused loyalty program, then releases, expires and warns inside each environment's scope.",
  merchandising_rules_scan:
    "F11.4 §8.3.2: the rules job lists the environments with queued rule runs or active relation rules, then queues the nightly runs and materializes inside each environment's scope.",
  merchandising_copurchase_scan:
    "F11.6 §8.4: the co-purchase mining job lists the environments with stored order baskets or a queued mining run, then mines each inside its environment's scope.",
  merchandising_bundle_price_scan:
    "F11.14 §8.10.2: the bundle price job lists the environments with a queued price sync, then writes the managed prices inside each environment's scope.",
} as const satisfies Record<string, string>;

export type CrossEnvReason = keyof typeof CROSS_ENV_REASONS;
