# F24 — Integrations Framework & Connector Catalog

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-14, C-21, C-22, C-23, C-25, C-26**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Owner module:** F24 · **Layer:** 6 (ops; connectors ship after their host module) · **Dashboard:** Store (+ catalog browse from Org)

> Conforms to `01-conventions.md` and `02-entity-registry.md` (both normative). Transport, auth, webhooks, apps and the event bus are owned by **F04**; this spec builds on them.

---

## 1. Summary

### 1.1 Purpose

F24 is the framework through which an environment connects to external systems — payment service providers, carriers, tax engines, messaging providers, ERPs/OMS/WMS, accounting & invoicing, marketplaces & product feeds, analytics/ads destinations, fraud screening, address validation, search engines, CMS, helpdesks, PIM and DAM — plus the **initial catalog of connectors**.

It provides:
1. **Integration definitions** (global catalog): key, category, capabilities, auth type, config JSON-Schema, supported regions/channels/currencies, streams, mapping types, health-check, rate limits.
2. **Connections** (per environment): connect → validate credentials → configure → active; health checks; status; disable; reconnect on OAuth expiry; multiple connections per provider; channel scoping; test/live mode.
3. **Secret storage** via `secret_ref` (01 §5), write-only credentials, OAuth token lifecycle, certificate lifecycle.
4. **Sync engine**: streams (import/export), schedules, event triggers, incremental cursors, conflict policy, field ownership, loop prevention, per-record errors, retries, backfills.
5. **Mappings**: external IDs, status maps, field maps, value maps, category/account/tax-code/carrier-service/payment-method maps.
6. **Inbound webhooks** from providers (verify, dedupe, route).
7. **Logs** (redacted, retained per plan) and **error alerting** to staff.
8. **Adapter contracts** per category — the method names, inputs, outputs and errors every connector (built-in or app-based) must implement, consumed by F05, F10, F12, F14, F15, F16, F17, F18, F19, F22.
9. **Built-in vs app-based connectors** (F04 apps can provide connectors).
10. **Integrations UI**: catalog browse, connect wizards per auth type, connection detail with health, logs, sync history, mappings editor, feed editor.

### 1.2 In scope
Everything above, including the **product-feed engine** (Google Merchant Center, Meta catalog, Ceneo, generic), the **marketplace sync framework** (Allegro first), and the initial connector catalog with P0/P1/P2 priorities.

### 1.3 Out of scope
| Topic | Owner |
|---|---|
| Business logic using a connector (payment state machine, label UI on fulfillment, tax pipeline, journey sending, search indexing pipeline, analytics forwarding mapping) | Host module (F16, F17, F12, F19, F22 …) |
| HTTP signing/delivery to apps, app install, OAuth AS for *our* API | F04 |
| Generic CSV/XLSX import/export of entities | F23 (F24 SFTP/file connectors may hand files to F23) |
| Building custom connectors without code (iPaaS / visual mapper beyond field maps) | Out of v1 (apps instead) |
| Platform-level billing PSP (platform subscription) | F03 |

---

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F04 | `app` (app-based connectors), `integration.invoke` and dedicated sync extension points, event bus consumer `integrations`, redaction (§8.19 F04), predicate DSL (F04 §8.10), error model, operation registry, outbound SSRF guard, egress IPs |
| Requires | F02 | `environment` (type ⇒ test/live), audit log |
| Requires | F03 | Entitlements: `integrations.max_connections`, `integrations.log_retention_days`, `integrations.sync_min_interval_minutes`, `feeds.max_items` |
| Requires | F05 | `channel`, `currency`, `country`, `staff_notification_preference` (alert routing), store timezone, URL templates for product links |
| Requires | F09 | `asset` (feed files, imported media, labels, invoices PDFs) |
| Requires | F25 | `staff_notification` inbox |
| Consumed by | F16 | `payment_gateway_config` → `integration_connection` (category `payment`) |
| Consumed by | F17 | `carrier_account` → `integration_connection` (category `shipping`), pickup points, labels, tracking |
| Consumed by | F12 | Tax provider connections (category `tax`), VAT-ID validation |
| Consumed by | F19 | `messaging_channel_config` → connection (email/sms/push/whatsapp/viber) |
| Consumed by | F18 | Invoicing/accounting (`order_invoice.external_url`), fraud screening, marketplace order import |
| Consumed by | F22 | Search engines (contract owned by F22 §8.12), analytics destinations (settings schema owned by F22 §8.19) |
| Consumed by | F10 | ERP/WMS stock sync through `inventory.sync_levels` (F10 §8.15 conflict settings) |
| Consumed by | F05 | Exchange-rate providers, machine-translation providers, Slack staff alerts, marketplace channels (`channel.integration_connection_id`), `address.validate` |
| Consumed by | F14 | Address validation/autocomplete, VAT validation, helpdesk sidebar |
| Consumed by | F07/F06/F08/F09 | PIM/DAM imports (via sync streams writing through their Admin operations) |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Integration definition** | Global catalog entry describing a connector (e.g. `inpost`, `stripe`, `google_merchant_center`). Versioned. |
| **Provider type** | `builtin` (platform code implements the adapter) or `app` (an F04 app implements the adapter via sync extension points). |
| **Category** | Functional family: `payment`, `shipping`, `tax`, `email`, `sms`, `push`, `whatsapp`, `viber`, `erp`, `oms`, `wms`, `accounting`, `invoicing`, `marketplace`, `product_feed`, `analytics`, `data_warehouse`, `session_replay`, `fraud`, `address_validation`, `search`, `cms`, `helpdesk`, `pim`, `dam`, `exchange_rates`, `machine_translation`, `chat`. A definition has one primary category and optional secondary ones. |
| **Capability** | Fine-grained feature flag of a definition, e.g. `labels.purchase`, `labels.void`, `tracking.webhook`, `pickup_points.search`, `refund.partial`, `stock_levels.import`. Host modules check capabilities before offering UI/actions. |
| **Connection** | An installed, credentialed instance of a definition in one environment (`con_…`). |
| **Adapter** | The implementation of a category contract (§9.6) for a definition. |
| **Adapter context** | Runtime info passed to every adapter call: connection, mode, settings, credentials handle, deadline, idempotency key, locale. |
| **Stream** | A named data flow on a connection (`products.import`, `orders.export`, `feed.export`) with direction, trigger modes, schedule, cursor, conflict policy. |
| **Sync job** | One execution of a stream. |
| **Cursor** | Opaque-to-platform JSON that the adapter returns to resume incremental imports (e.g. `{"updated_since": "…", "page_token": "…"}`). |
| **Mapping** | A persisted correspondence: internal ID ↔ external ID (entity), internal value ↔ external value (status/value/category/account/…), or a field-map rule. |
| **Field ownership** | Per stream, which side is authoritative for each field (prevents ping-pong). |
| **Inbound event** | A provider → platform webhook received at the connection's inbound URL. |
| **Health** | `unknown`, `healthy`, `degraded`, `error` — computed from health checks and recent call outcomes. |
| **Mode** | `test` / `live`. Non-production environments force `test` where the provider supports it (01 T-3). |

---

## 4. User stories

### 4.1 Merchant admin
- US-F24-01 I browse the integration catalog filtered by category (Shipping) and region (Poland) and see InPost, DPD, DHL, GLS, Poczta Polska with "Built-in" badges.
- US-F24-02 I connect InPost by pasting my API token and organization ID; the wizard tests the credentials and shows my organization name before saving.
- US-F24-03 I connect Allegro via OAuth (redirect to Allegro, approve, come back) and pick which channel represents Allegro.
- US-F24-04 I get notified when the Allegro authorization expires or is revoked and can click "Reconnect" to re-authorize without losing mappings.
- US-F24-05 I see each connection's health, last successful call, and recent errors on one page.
- US-F24-06 I disable a connection temporarily; host modules stop using it and show a clear warning.
- US-F24-07 I connect two Stripe accounts (one for EU channels, one for US) and scope each to channels.

### 4.2 Operations / catalog manager
- US-F24-10 I connect our ERP, enable "Stock levels import every 15 minutes" and "Orders export on payment", choose "ERP wins" for stock and price, and map our warehouse "WH-WAW" to ERP warehouse "MAG01".
- US-F24-11 I map our order statuses to ERP statuses and the ERP's shipment statuses to our fulfillment statuses.
- US-F24-12 I see sync history with counts (read/created/updated/failed) and drill into failed records with the exact error.
- US-F24-13 I re-run failed records only, or run a full backfill.
- US-F24-14 I import products from Akeneo; Akeneo families map to product types, attributes map to our attributes with type conversion; PIM-owned fields are locked in our dashboard.

### 4.3 Marketer
- US-F24-20 I set up a Google Merchant Center feed for channel PL in Polish: I map our `color` attribute to `color`, our categories to Google product categories, exclude products tagged `no-feed`, preview an item and see validation warnings ("missing GTIN on 34 items").
- US-F24-21 I set up Meta catalog and Ceneo feeds from the same mapping with per-feed overrides.
- US-F24-22 I connect GA4 and Meta CAPI so purchases are sent server-side (settings per F22).

### 4.4 Finance
- US-F24-30 I connect Fakturownia; invoices are issued automatically when an order is paid and credit notes when refunded; the invoice PDF link appears on the order.
- US-F24-31 I connect Xero and map payment methods and channels to Xero accounts.

### 4.5 Developer
- US-F24-40 I build an app that provides a carrier connector by declaring `integrations` in its manifest and implementing the shipping adapter methods; merchants see it in the catalog for environments where the app is installed.
- US-F24-41 I read redacted request/response logs for each provider call to debug.
- US-F24-42 I receive webhooks `integration.connection.health_changed` and `integration.sync_job.failed` to my monitoring.

### 4.6 AI agent (MCP)
- US-F24-50 I call `integration_connection_list` and `integration_sync_job_list` to find failing syncs and summarize errors.
- US-F24-51 I call `integration_feed_preview` to check why a product is missing from the Google feed.
- US-F24-52 I call `integration_sync_stream_run` (with confirmation for full backfills) to retry an import.

---
## 5. Data model

"＋ standard columns" = 01 §4. Secrets are never stored in these tables — only `secret_ref` handles to the KMS-backed secret store and display hints.

### 5.1 `integration_definition` (G, prefix `int`)

Global catalog. Rows for built-in connectors are seeded at deploy; rows for marketplace app connectors are created when the app listing is published; rows for **custom app** connectors are environment-scoped (see `environment_id`, Deviation note below).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `key` | text | N | | `^[a-z][a-z0-9_]{1,63}$`; UNIQUE (coalesce(environment_id), key) | Stable connector key, e.g. `inpost`, `stripe`, `google_merchant_center` |
| `name` | text | N | | 1–100 | Display name |
| `vendor` | text | N | | ≤ 100 | Provider company |
| `category` | enum(payment\|shipping\|tax\|fiscalization\|email\|sms\|push\|whatsapp\|viber\|erp\|oms\|wms\|accounting\|invoicing\|marketplace\|product_feed\|analytics\|data_warehouse\|session_replay\|fraud\|address_validation\|search\|cms\|helpdesk\|pim\|dam\|exchange_rates\|machine_translation\|chat) | N | | | Primary category |
| `secondary_categories` | text[] | N | '{}' | same enum | e.g. Twilio: `sms` + `whatsapp`; Infobip: `viber` + `sms`; Stripe: `payment` + `tax` (separate definitions recommended; see BR-F24-03) |
| `provider_type` | enum(builtin\|app) | N | | | |
| `environment_id` | uuid | Y | | FK → environment.id | Only for custom-app definitions (visible only in that env) |
| `app_identifier` | text | Y | | required iff provider_type = app | F04 `app.identifier` that implements the adapter |
| `short_description` | text | N | | ≤ 160 | Card text |
| `description` | text | N | | ≤ 10 000 (markdown) | Listing body |
| `logo_url` | text | N | | https | |
| `website_url`, `docs_url`, `support_url`, `pricing_url` | text | Y | | https | |
| `regions` | text[] | N | '{GLOBAL}' | values: `GLOBAL`, `EU`, ISO-3166 alpha-2 | Catalog filter |
| `supported_countries` | char(2)[] | Y | | | Functional limit (e.g. InPost lockers: PL); NULL = any |
| `supported_currencies` | char(3)[] | Y | | | NULL = any |
| `capabilities` | text[] | N | | each ∈ capability registry of the category (§9.6) | |
| `auth_type` | enum(none\|api_key\|basic\|oauth2\|certificate) | N | | | |
| `auth_config` | jsonb | N | '{}' | §5.1.1 | OAuth endpoints & scopes, certificate rules |
| `credentials_schema` | jsonb | N | '{}' | JSON Schema 2020-12; every property is secret unless `"x-secret": false` | Fields entered in the connect wizard (api_key/basic/certificate) |
| `settings_schema` | jsonb | N | '{}' | JSON Schema 2020-12 with UI hints (`x-ui-widget`, `x-ui-order`, `x-depends-on`) | Non-secret configuration |
| `streams` | jsonb | N | '[]' | §5.1.2 | Supported sync streams |
| `mapping_types` | jsonb | N | '[]' | §5.1.3 | Mapping tables offered in the UI |
| `inbound_webhook` | jsonb | Y | | `{supported: bool, signature: hmac_sha256\|hmac_sha1\|rsa\|basic\|token_in_url\|provider_sdk, events: [..], auto_register: bool}` | |
| `health_check` | jsonb | N | '{"interval_seconds":900,"method":"health_check"}' | interval 60–86 400 | |
| `rate_limit` | jsonb | Y | | `{requests_per_second, burst, per: connection\|account}` | Outbound throttle |
| `supports_test_mode` | boolean | N | false | | Provider has sandbox |
| `test_mode_strategy` | enum(sandbox_credentials\|same_credentials_flag\|none) | N | 'none' | | How test mode is achieved |
| `allow_multiple_connections` | boolean | N | true | | |
| `is_channel_scoped` | boolean | N | false | | Connections select channels |
| `required_entitlement` | text | Y | | F03 entitlement key | e.g. `integrations.erp` (Growth+) |
| `release_stage` | enum(alpha\|beta\|ga\|deprecated) | N | 'ga' | | |
| `catalog_priority` | enum(P0\|P1\|P2) | Y | | | Delivery priority (§9.9) |
| `definition_version` | text | N | '1.0.0' | semver | Bumped when schemas change |
| `is_listed` | boolean | N | true | | Hidden definitions (e.g. internal) |
| `sort` | integer | N | 0 | | Catalog ordering |
| `created_at` / `updated_at` | timestamptz | N | now() | | |

Indexes: `UNIQUE (key) WHERE environment_id IS NULL`, `UNIQUE (environment_id, key) WHERE environment_id IS NOT NULL`, `(category, is_listed)`, GIN `(regions)`, GIN `(capabilities)`.

**Deviation from 02 (scope G → G/E):** custom-app connector definitions exist only inside the environment where the custom app is installed, so `integration_definition` carries an optional `environment_id`. Global rows have it NULL.

#### 5.1.1 `auth_config` examples

```json
{ "type": "oauth2",
  "authorization_url": "https://allegro.pl/auth/oauth/authorize",
  "token_url": "https://allegro.pl/auth/oauth/token",
  "sandbox_authorization_url": "https://allegro.pl.allegrosandbox.pl/auth/oauth/authorize",
  "sandbox_token_url": "https://allegro.pl.allegrosandbox.pl/auth/oauth/token",
  "scopes": ["allegro:api:sale:offers:write", "allegro:api:orders:read", "allegro:api:orders:write"],
  "pkce": true,
  "client": "platform",                       
  "token_auth_method": "client_secret_basic",
  "refresh": { "supported": true, "rotate": true, "refresh_before_seconds": 600 },
  "account_info_method": "get_account"        
}
```
`client`: `platform` (platform-registered OAuth app; client credentials in platform secret store) or `merchant` (merchant provides client id/secret in `credentials_schema`, e.g. when the provider requires per-merchant apps).

```json
{ "type": "certificate",
  "formats": ["pem", "pkcs12"],
  "requires_private_key": true,
  "expiry_warning_days": [30, 7, 1] }
```

#### 5.1.2 `streams` element

```json
{ "key": "stock_levels.import",
  "direction": "import",
  "entity_type": "stock",
  "triggers": ["schedule", "manual", "webhook"],
  "default_schedule": { "interval_minutes": 15 },
  "min_interval_minutes": 5,
  "modes": ["incremental", "full"],
  "default_conflict_policy": "external_wins",
  "owned_fields_default": { "quantity_on_hand": "external" },
  "record_schema": "StockLevelRecord",
  "host_operation": "inventory.sync_levels" }
```

#### 5.1.3 `mapping_types` element

```json
{ "type": "status", "internal_entity_type": "sales_order.status", "external_entity_type": "erp_order_status",
  "internal_values_source": "enum:sales_order.status",
  "external_values_source": "adapter:list_order_statuses",
  "required": true, "direction": "export", "default_rules": [ { "internal": "unfulfilled", "external": "NEW" } ] }
```

### 5.2 `integration_connection` (E, prefix `con`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | FK → environment.id | |
| `integration_definition_id` | uuid | N | | FK → integration_definition.id | |
| `definition_key` | text | N | | | Denormalized key |
| `definition_version` | text | N | | | Version whose schemas validated `settings` |
| `name` | text | N | | 1–100; UNIQUE (environment_id, name) WHERE deleted_at IS NULL | e.g. "InPost – main account" |
| `status` | enum(draft\|pending_authorization\|validating\|active\|reauthorization_required\|suspended\|disabled) | N | 'draft' | | §7.1 |
| `status_reason` | text | Y | | ≤ 500 | Human reason (e.g. "OAuth refresh failed: invalid_grant") |
| `mode` | enum(test\|live) | N | | non-production env ⇒ `test` when `supports_test_mode` (BR-F24-11) | |
| `channel_ids` | uuid[] | Y | | each FK → channel.id; only if definition `is_channel_scoped` | NULL = all channels |
| `app_id` | uuid | Y | | FK → app.id; required iff provider_type = app | Implementing app |
| `credentials_ref` | text | Y | | secret store; JSON blob of all secret fields + OAuth tokens + certificate | Write-only |
| `credentials_hint` | jsonb | N | '{}' | e.g. `{"api_token": "…9f2a", "username": "shop@x.pl"}` (non-secret fields shown in full) | Display |
| `credentials_updated_at` | timestamptz | Y | | | |
| `credentials_expire_at` | timestamptz | Y | | | Certificate expiry / OAuth refresh-token expiry / provider key expiry |
| `oauth_access_expires_at` | timestamptz | Y | | | Access token expiry (refresh scheduler) |
| `oauth_scopes` | text[] | Y | | | Scopes actually granted |
| `external_account_id` | text | Y | | ≤ 255 | Provider account / merchant / org id |
| `external_account_name` | text | Y | | ≤ 255 | Shown in UI ("Sklep XYZ (seller 123456)") |
| `settings` | jsonb | N | '{}' | validated against definition `settings_schema` | Non-secret settings |
| `enabled_capabilities` | text[] | Y | | ⊆ definition.capabilities | NULL = all |
| `health_status` | enum(unknown\|healthy\|degraded\|error) | N | 'unknown' | | §8.6 |
| `health_message` | text | Y | | ≤ 500 | |
| `health_checked_at` | timestamptz | Y | | | |
| `consecutive_failures` | integer | N | 0 | | Failed calls (any method) since last success |
| `last_success_at` | timestamptz | Y | | | Last successful adapter call |
| `last_error_at` | timestamptz | Y | | | |
| `last_error` | jsonb | Y | | `{code, message, method, at, provider_code?}` | |
| `inbound_token_hash` | bytea | Y | | UNIQUE | Hash of URL token for inbound webhooks |
| `inbound_secret_ref` | text | Y | | secret store | Provider's webhook signing secret (if provider-issued or generated) |
| `inbound_registered_at` | timestamptz | Y | | | Webhook auto-registration at provider |
| `disabled_at` | timestamptz | Y | | | |
| `disabled_reason` | enum(manual\|plan_limit\|auth_failures\|app_uninstalled\|definition_deprecated\|environment_clone) | Y | | | |
| `connected_at` | timestamptz | Y | | | First time `active` |
| `connected_by_type` / `connected_by_id` | actor_ref | Y | | | |
| `alert_muted_until` | timestamptz | Y | | | Suppress alerts |
| `deleted_at` | timestamptz | Y | | | Soft delete (purge after 30 days; secrets destroyed immediately) |
| ＋ standard columns | | | | | |

Indexes: `(environment_id, definition_key) WHERE deleted_at IS NULL`, `(environment_id, status)`, `(environment_id, health_status)`, `UNIQUE (inbound_token_hash)`, `(oauth_access_expires_at) WHERE status = 'active'`, `(credentials_expire_at) WHERE status = 'active'`.

### 5.3 `integration_sync_stream` (E, prefix `iss`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `connection_id` | uuid | N | | FK → integration_connection.id ON DELETE CASCADE | |
| `stream_key` | text | N | | ∈ definition.streams[].key; UNIQUE (connection_id, stream_key, coalesce(variant_key,'')) | |
| `variant_key` | text | Y | | `^[a-z0-9_-]{1,40}$` | Allows multiple instances of the same stream (e.g. two feeds: `pl`, `de`) |
| `name` | text | N | | ≤ 100 | |
| `direction` | enum(import\|export) | N | | | |
| `entity_type` | text | N | | | e.g. `product`, `stock`, `order`, `feed_item` |
| `is_enabled` | boolean | N | false | | |
| `triggers` | text[] | N | | ⊆ definition stream triggers: `schedule`, `event`, `manual`, `webhook` | |
| `schedule_interval_minutes` | integer | Y | | ≥ max(definition min, plan min) | Either interval or cron |
| `schedule_cron` | text | Y | | 5-field cron; min resolution = plan min interval | |
| `schedule_timezone` | text | Y | | IANA; default store timezone | |
| `event_types` | text[] | Y | | event types / wildcards (F04 catalog) | For `event` trigger |
| `event_debounce_seconds` | integer | N | 5 | 0–3600 | Coalesce events per subject |
| `filter` | jsonb | Y | | F04 Predicate DSL over the entity | e.g. only channel `pl` orders |
| `conflict_policy` | enum(external_wins\|platform_wins\|newest_wins\|manual_review) | N | | | §8.9 |
| `field_ownership` | jsonb | N | '{}' | `{field_path: external\|platform\|shared}` | |
| `batch_size` | integer | N | 100 | 1–1 000 | |
| `settings` | jsonb | N | '{}' | stream-specific (feed config §9.7, inventory settings F10 §8.15) | |
| `cursor` | jsonb | Y | | ≤ 16 KB | Last committed incremental cursor |
| `cursor_updated_at` | timestamptz | Y | | | |
| `status` | enum(idle\|queued\|running\|paused\|error) | N | 'idle' | | |
| `last_job_id` | uuid | Y | | FK → integration_sync_job.id | |
| `last_success_at` | timestamptz | Y | | | |
| `next_run_at` | timestamptz | Y | | | Scheduler |
| `consecutive_failures` | integer | N | 0 | | |
| ＋ standard columns | | | | | |

Indexes: `(environment_id, connection_id)`, `(next_run_at) WHERE is_enabled AND status IN ('idle','error')`.

### 5.4 `integration_sync_job` (E; proposed prefix `isj`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `connection_id` | uuid | N | | FK → integration_connection.id | |
| `stream_id` | uuid | N | | FK → integration_sync_stream.id | |
| `stream_key` | text | N | | | Denormalized |
| `trigger` | enum(schedule\|event\|manual\|webhook\|retry\|backfill) | N | | | |
| `mode` | enum(incremental\|full\|records) | N | | | `records` = explicit record set (event batch, retry of failed records) |
| `record_refs` | jsonb | Y | | `[{entity_type, id? , external_id?}]` ≤ 1 000 | For `records` mode |
| `status` | enum(queued\|running\|succeeded\|partially_succeeded\|failed\|cancelled) | N | 'queued' | | §7.2 |
| `queued_at` | timestamptz | N | now() | | |
| `started_at` / `finished_at` | timestamptz | Y | | | |
| `duration_ms` | integer | Y | | | |
| `cursor_start` / `cursor_end` | jsonb | Y | | | |
| `records_read` | integer | N | 0 | | |
| `records_created` / `records_updated` / `records_deleted` / `records_unchanged` / `records_skipped` / `records_failed` | integer | N | 0 | | |
| `conflicts` | integer | N | 0 | | `manual_review` conflicts raised |
| `error_summary` | jsonb | N | '{}' | `{error_code: count}` | |
| `fatal_error` | jsonb | Y | | `{code, message, retryable}` | Job-level failure |
| `attempt` | smallint | N | 1 | ≤ 5 | |
| `retry_of_job_id` | uuid | Y | | FK → integration_sync_job.id | |
| `output_asset_id` | uuid | Y | | FK → asset.id | e.g. generated feed file |
| `progress` | jsonb | Y | | `{processed, total_estimate}` | |
| `triggered_by_type` / `triggered_by_id` | actor_ref | Y | | | |
| `lease_until` | timestamptz | Y | | | Worker lease (heartbeat every 30 s) |
| `created_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, connection_id, created_at DESC)`, `(stream_id, created_at DESC)`, `(status, queued_at) WHERE status IN ('queued','running')`.
Retention: 90 days (plan Enterprise: 1 year); latest 20 jobs per stream always kept.

### 5.5 `integration_log` (E, partitioned daily by `created_at`; proposed prefix `ilg`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK (id, created_at) | |
| `environment_id` | uuid | N | | | |
| `connection_id` | uuid | N | | → integration_connection.id | |
| `sync_job_id` | uuid | Y | | → integration_sync_job.id | |
| `kind` | enum(api_call\|inbound_webhook\|health_check\|oauth_refresh\|credential_test\|record_error\|conflict\|info\|alert) | N | | | |
| `level` | enum(debug\|info\|warn\|error) | N | 'info' | | |
| `method` | text | Y | | adapter method name | e.g. `purchase_label` |
| `direction` | enum(outbound\|inbound\|internal) | N | | | |
| `http_method` | text | Y | | | |
| `url` | text | Y | | query-string secrets stripped | Provider endpoint |
| `status_code` | smallint | Y | | | |
| `duration_ms` | integer | Y | | | |
| `request` | jsonb | Y | | redacted (F04 §8.19 + definition `x-secret` paths), ≤ 16 KB | |
| `response` | jsonb | Y | | redacted, ≤ 16 KB | |
| `error_code` | text | Y | | adapter error code §9.6.1 | |
| `error_message` | text | Y | | ≤ 1 000 | |
| `provider_error_code` | text | Y | | ≤ 128 | |
| `retryable` | boolean | Y | | | |
| `entity_type` / `entity_id` | text / uuid | Y | | | Internal entity concerned |
| `external_id` | text | Y | | | |
| `correlation_id` | text | Y | | | Request id / event id |
| `created_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, connection_id, created_at DESC)`, `(environment_id, sync_job_id)`, `(environment_id, level, created_at DESC) WHERE level IN ('warn','error')`, `(environment_id, entity_id)`, `(environment_id, correlation_id)`.
Sampling: errors and writes 100 %; successful read calls 10 % (debug mode 100 % for ≤ 24 h per connection).

### 5.6 `integration_mapping` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `connection_id` | uuid | N | | FK → integration_connection.id ON DELETE CASCADE | |
| `mapping_type` | enum(entity\|status\|value\|field\|category\|account\|tax_code\|payment_method\|carrier_service\|shipping_method\|channel\|warehouse\|locale\|currency\|attribute\|attribute_value\|customer_group\|product_type) | N | | | |
| `internal_entity_type` | text | N | | e.g. `product`, `product_variant`, `sales_order.status`, `category`, `attribute` | |
| `internal_id` | uuid | Y | | same-env entity id | For entity-like mappings |
| `internal_value` | text | Y | | ≤ 255 | For value-like mappings (status codes, enum values) |
| `external_entity_type` | text | N | | provider namespace, e.g. `allegro_offer`, `gmc_product_category`, `erp_status` | |
| `external_id` | text | Y | | ≤ 255 | |
| `external_value` | text | Y | | ≤ 1 000 | Display/label or value |
| `direction` | enum(both\|import\|export) | N | 'both' | | |
| `rule` | jsonb | Y | | field-map rule §8.10 (for `field`) | |
| `is_default` | boolean | N | false | | Fallback row for value maps (`internal_value IS NULL` meaning "any other") |
| `is_manual` | boolean | N | false | | Created by staff (protected from auto-match overwrite) |
| `sync_status` | enum(synced\|pending\|conflict\|error\|ignored) | Y | | entity mappings | |
| `last_synced_at` | timestamptz | Y | | | |
| `last_synced_hash` | bytea | Y | | | SHA-256 of last exported/imported canonical record (change detection & loop prevention) |
| `last_external_updated_at` | timestamptz | Y | | | Provider's updated timestamp at last import |
| `last_internal_version` | integer | Y | | | Internal entity `version` at last sync |
| `conflict` | jsonb | Y | | `{fields:[{path, internal, external}], detected_at}` | |
| `error` | jsonb | Y | | `{code, message, at}` | Last record error |
| ＋ standard columns | | | | | |

Indexes:
- `UNIQUE (connection_id, mapping_type, internal_entity_type, internal_id, external_entity_type) WHERE internal_id IS NOT NULL AND mapping_type = 'entity'`
- `UNIQUE (connection_id, mapping_type, external_entity_type, external_id, internal_entity_type) WHERE external_id IS NOT NULL AND mapping_type = 'entity'`
- `UNIQUE (connection_id, mapping_type, internal_entity_type, internal_value, external_entity_type, direction) WHERE internal_value IS NOT NULL`
- `(environment_id, connection_id, mapping_type, sync_status)`

### 5.7 `integration_inbound_event` (E, partitioned monthly) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK (id, received_at) | |
| `environment_id` | uuid | N | | | |
| `connection_id` | uuid | N | | → integration_connection.id | |
| `received_at` | timestamptz | N | now() | | |
| `provider_event_id` | text | Y | | ≤ 255 | Provider's id (dedupe) |
| `dedupe_key` | text | N | | `provider_event_id` or SHA-256 of body | UNIQUE (connection_id, dedupe_key) within partition window (7 days) |
| `provider_event_type` | text | Y | | ≤ 128 | |
| `signature_status` | enum(valid\|invalid\|not_required) | N | | | |
| `status` | enum(received\|processing\|processed\|ignored\|failed\|duplicate\|rejected) | N | 'received' | | §7.3 |
| `payload` | jsonb | Y | | ≤ 256 KB; PII-redacted copy for display; raw body kept encrypted in object storage 7 days (`payload_ref`) | |
| `payload_ref` | text | Y | | object storage key | |
| `normalized` | jsonb | Y | | adapter `parse_webhook` output | |
| `attempts` | smallint | N | 0 | ≤ 10 | Processing attempts |
| `processed_at` | timestamptz | Y | | | |
| `error` | jsonb | Y | | | |
| `source_ip` | inet | Y | | | |

Indexes: `(environment_id, connection_id, received_at DESC)`, `(status, received_at) WHERE status IN ('received','failed')`.
Retention: 30 days.

### 5.8 ER diagram

```mermaid
erDiagram
    integration_definition ||--o{ integration_connection : "instantiated as"
    environment ||--o{ integration_connection : has
    app ||--o{ integration_connection : implements
    app ||--o{ integration_definition : "provides (app connectors)"
    integration_connection ||--o{ integration_sync_stream : configures
    integration_sync_stream ||--o{ integration_sync_job : runs
    integration_connection ||--o{ integration_sync_job : runs
    integration_connection ||--o{ integration_log : logs
    integration_sync_job ||--o{ integration_log : logs
    integration_connection ||--o{ integration_mapping : maps
    integration_connection ||--o{ integration_inbound_event : receives
    integration_sync_job }o--o| asset : "output file"
    payment_gateway_config }o--|| integration_connection : "F16 uses"
    carrier_account }o--|| integration_connection : "F17 uses"
    messaging_channel_config }o--|| integration_connection : "F19 uses"
    search_settings }o--o| integration_connection : "F22 uses"
    channel }o--o| integration_connection : "F05 marketplace channel"
```

---

## 6. Business rules & invariants

### 6.1 Definitions & connections
- **BR-F24-01** A connection's `settings` must validate against the definition's `settings_schema` of `definition_version`; credentials against `credentials_schema`. Unknown properties rejected (`INVALID`, `field: "settings.<path>"`).
- **BR-F24-02** Secrets (`x-secret` fields, OAuth tokens, certificate private keys, inbound signing secrets) are stored only in the secret store via `credentials_ref`/`inbound_secret_ref`; API responses expose `credentials_hint` only. There is **no** read operation for secrets. Updating credentials replaces the whole credential blob atomically (fields not supplied keep their previous values).
- **BR-F24-03** One definition = one primary category. Providers spanning categories ship separate definitions (`stripe` payment, `stripe_tax` tax) that may **share** a connection's credentials via `settings.credentials_from_connection_id` (same environment, same vendor) — the secret is resolved from the referenced connection at call time.
- **BR-F24-04** `allow_multiple_connections = false` ⇒ at most one non-deleted connection per (environment, definition).
- **BR-F24-05** Channel-scoped connections: host modules may use the connection only for checkouts/orders in `channel_ids` (NULL = all). Two active connections of the same definition with overlapping channels are allowed only where the host module defines a selection rule (e.g. F16 sort order).
- **BR-F24-06** A connection is usable by host modules only in status `active`. Calls on other statuses fail fast with `INTEGRATION_NOT_ACTIVE` (adapter not invoked).
- **BR-F24-07** Deleting a connection is blocked (`DEPENDENCY`) while referenced by host-module rows (`payment_gateway_config`, `carrier_account`, `messaging_channel_config`, `search_settings`, `channel.integration_connection_id`, `exchange_rate` provider config, …) unless `force = true` and the caller holds `integrations:delete` + the host permission; `force` disables the referencing configs first (host modules receive `integration.connection.deleted` and react).
- **BR-F24-08** Deleting a connection destroys secrets immediately, deregisters provider webhooks (best effort), stops streams, keeps logs/jobs until retention end, soft-deletes the row (30-day purge), keeps mappings for 30 days (restorable via `integration_connection.restore`).
- **BR-F24-09** Max connections per environment: plan entitlement `integrations.max_connections` (Free 5, Starter 15, Growth 50, Scale 150, Enterprise custom). Categories `erp`, `oms`, `wms`, `pim`, `accounting` require entitlement `integrations.erp` (Growth+).
- **BR-F24-10** App-based connections require the implementing app to be `active` (F04). App deactivated ⇒ connection `suspended` (`app_uninstalled`/inactive); app uninstalled ⇒ connection `disabled` with reason `app_uninstalled` and host modules notified.

### 6.2 Modes & environments
- **BR-F24-11** In non-production environments, connections of definitions with `supports_test_mode = true` are forced to `mode = test`; attempting `live` → `INVALID` (`details.reason = "live_mode_not_allowed_in_non_production"`). Payment definitions without test support cannot be connected in non-production environments (`UNSUPPORTED_IN_ENVIRONMENT`). Messaging providers in non-production honour F19 allow-listed recipients (enforced by F19 before the adapter call).
- **BR-F24-12** Production connections default to `live`; switching a production connection to `test` requires confirmation and is shown with an amber "TEST MODE ON LIVE" badge on every host screen; F04 `store_health_check` flags it.
- **BR-F24-13** Environment clone (F02): connections are cloned **without credentials** in status `draft` with `disabled_reason = environment_clone`; mappings of value types (status, category, value, account, …) are cloned; entity mappings and cursors are not.

### 6.3 Credentials & OAuth
- **BR-F24-20** Connect flow must pass `test_connection` before `active` (except `auth_type = none`). Failure keeps the connection in `draft` with the adapter error shown.
- **BR-F24-21** OAuth `state` = signed, single-use, 10-minute token binding (environment, connection, user, PKCE verifier ref, redirect target). Callback with invalid/expired state → error page, connection unchanged.
- **BR-F24-22** OAuth access tokens are refreshed `refresh_before_seconds` (default 600 s) before expiry by a scheduler and on demand when an adapter receives `AUTH_EXPIRED`. Refresh failure with `invalid_grant`/revoked ⇒ status `reauthorization_required`, critical alert; streams paused; host calls fail with `INTEGRATION_REAUTH_REQUIRED`. Transient refresh failures retry 5× with backoff (1, 2, 5, 10, 30 min) before escalating.
- **BR-F24-23** Reconnect (re-authorization) keeps the connection id, settings, mappings and cursors; if the provider account (`external_account_id`) differs from the previous one, the user must confirm ("This is a different Allegro account. Mappings will be reset.") and entity mappings + cursors are cleared.
- **BR-F24-24** Certificates: parsed at upload (PEM or PKCS#12 + passphrase); subject, issuer, serial, `not_after` stored in `credentials_hint`; expired or not-yet-valid certificates rejected; alerts at definition `expiry_warning_days` before `credentials_expire_at`.
- **BR-F24-25** Repeated `AUTH_FAILED` (≥ 5 consecutive calls across ≥ 10 minutes) ⇒ `suspended` with `auth_failures`, alert; manual "Retry" re-runs `test_connection` and reactivates on success.

### 6.4 Sync
- **BR-F24-30** At most one running job per stream; a new trigger while running is coalesced (`queued` once). Event-triggered record jobs for the same stream are batched (debounce window) up to `batch_size`.
- **BR-F24-31** Incremental jobs commit the cursor **only** after all records in the page were persisted (record-level failures recorded do not block the cursor; they are retried via `records` jobs). Fatal errors leave the cursor unchanged.
- **BR-F24-32** Loop prevention: writes performed by an import stream use actor `{type: system, id: connection_id}` and set `causation` metadata `integration_connection_id`; export streams on the same connection skip events whose actor id equals their connection id **and** whose canonical record hash equals `integration_mapping.last_synced_hash`.
- **BR-F24-33** Field ownership: on import, fields owned by `platform` are never overwritten; on export, fields owned by `external` are not sent (unless the provider requires full objects — then the last imported value is sent). Fields owned by `external` are shown **read-only** in host dashboards with a lock icon and tooltip "Managed by <connection name>" (host modules query `integration.field_locks(entity_type, entity_id)`).
- **BR-F24-34** Record failure handling: each failed record writes `integration_log(kind = record_error)` and sets mapping `sync_status = error`; failed records are retried automatically in the next run up to 5 times (exponential), then left in `error` for manual retry.
- **BR-F24-35** Minimum schedule interval = max(definition stream `min_interval_minutes`, plan `integrations.sync_min_interval_minutes` (Free 60, Starter 30, Growth 15, Scale 5, Enterprise 1)).
- **BR-F24-36** Import streams write through the host modules' **public Admin operations** (e.g. `product.update`, `inventory.sync_levels`, `order.import`) — never directly to their tables — so validation, events and audit apply. Rate: import writes do not count against the merchant's API rate limit but are metered as `api_calls` (F03) unless the host operation is designated "integration-internal" (`inventory.sync_levels`, `order.import`).
- **BR-F24-37** A stream with 3 consecutive failed jobs ⇒ stream `status = error`, alert; scheduler keeps trying with interval × 2^n (max 24 h) until success or pause.
- **BR-F24-38** `full` mode on an import stream that may delete records (e.g. PIM "delete missing products") requires the stream setting `allow_deletes = true`; deletions are soft (host module semantics) and capped at 10 % of existing mapped records per job unless `max_delete_ratio` raised (protects against provider outages returning empty lists).

### 6.5 Mappings
- **BR-F24-40** Entity mappings are 1:1 per (connection, internal type, external type). Creating a conflicting mapping → `UNIQUE` with `details.conflicting_mapping_id`.
- **BR-F24-41** Required value maps (definition `mapping_types[].required`) must be complete before enabling streams that use them (`MAPPING_INCOMPLETE` lists unmapped values). Unmapped value at runtime → record error `UNMAPPED_VALUE` (unless an `is_default` row exists).
- **BR-F24-42** `auto_match` proposes entity mappings by deterministic keys in order: `external_reference` = external id → SKU = external SKU → GTIN/EAN → slug/handle → email (customers). Proposals are not applied without confirmation (`apply: true`), except in import streams with setting `match_on_import = sku|gtin|external_reference` where matching happens per record automatically.

### 6.6 Inbound webhooks
- **BR-F24-50** Inbound URL: `https://{env-host}/integrations/inbound/{con_id}/{token}` (token 32 random bytes base62; only hash stored). Rotating the token re-registers provider webhooks where `auto_register = true`.
- **BR-F24-51** Signature verified per definition scheme before persisting `processing`; invalid signature ⇒ `rejected`, HTTP 401, logged (`kind = inbound_webhook`, level warn); ≥ 100 rejections/hour ⇒ alert.
- **BR-F24-52** Duplicate `dedupe_key` within 7 days ⇒ `duplicate`, HTTP 200 (idempotent).
- **BR-F24-53** The endpoint always responds within 2 s: persists the event and processes asynchronously (exception: providers requiring synchronous answers — e.g. a challenge/verification handshake — handled by adapter `verify_webhook_challenge`).
- **BR-F24-54** Processing failures retry with backoff (5 s → 1 h, 10 attempts) then `failed` + alert; manual reprocess available.

### 6.7 Logs & alerts
- **BR-F24-60** Logs are redacted at write time (F04 §8.19 key rules + definition `x-secret` paths + `x-pii` paths masked at read time unless `integrations:read_payloads` + `customers:read`).
- **BR-F24-61** Alerts (staff notification type `integration.unhealthy` & related, routed by F05 `staff_notification_preference`): de-duplicated per (connection, alert type) for 6 h; suppressed while `alert_muted_until > now()`; recovery notifications sent once when the condition clears.

---
## 7. State machines

### 7.1 Connection lifecycle

```mermaid
stateDiagram-v2
    [*] --> draft: integration_connection.create
    draft --> pending_authorization: oauth2 – authorize_start
    pending_authorization --> validating: OAuth callback ok
    pending_authorization --> draft: callback error / state expired
    draft --> validating: credentials submitted (api_key/basic/certificate)
    validating --> active: test_connection ok (+ required settings valid)
    validating --> draft: test_connection failed
    active --> reauthorization_required: refresh invalid_grant / provider revoked / certificate expired
    reauthorization_required --> pending_authorization: reauthorize_start (oauth2)
    reauthorization_required --> validating: new credentials submitted
    active --> suspended: auth failures (BR-F24-25) / app inactive / plan limit
    suspended --> validating: retry / app reactivated / plan upgraded
    active --> disabled: integration_connection.disable
    suspended --> disabled: disable
    reauthorization_required --> disabled: disable
    disabled --> validating: integration_connection.enable
    draft --> [*]: delete
    disabled --> [*]: delete
    active --> [*]: delete (force)
```

Health (`unknown → healthy ↔ degraded ↔ error`) is orthogonal to status and only computed for `active` connections.

### 7.2 Sync job

```mermaid
stateDiagram-v2
    [*] --> queued: trigger (schedule/event/manual/webhook/retry/backfill)
    queued --> running: worker lease acquired
    queued --> cancelled: cancel / stream disabled / connection not active
    running --> succeeded: all records ok
    running --> partially_succeeded: some record errors
    running --> failed: fatal error (auth, provider down, timeout of job budget)
    running --> cancelled: cancel (graceful at page boundary)
    running --> queued: lease expired (worker crash) — attempt + 1 (≤ 5)
    failed --> [*]
    succeeded --> [*]
    partially_succeeded --> [*]
    cancelled --> [*]
```

### 7.3 Inbound event

```mermaid
stateDiagram-v2
    [*] --> rejected: signature invalid
    [*] --> duplicate: dedupe_key seen
    [*] --> received: persisted (HTTP 200)
    received --> processing: worker
    processing --> processed: routed to host module / stream
    processing --> ignored: event type not handled
    processing --> received: retryable failure (attempt < 10)
    processing --> failed: attempts exhausted / non-retryable
    failed --> received: manual reprocess
```

### 7.4 Mapping record (entity mappings)

```mermaid
stateDiagram-v2
    [*] --> pending: created by auto_match / first export queued
    pending --> synced: record synced
    synced --> pending: internal or external change detected
    pending --> error: record failed
    error --> pending: retry
    pending --> conflict: manual_review policy & both sides changed
    conflict --> pending: resolved (choose side / merge)
    synced --> ignored: staff excludes record
    ignored --> pending: re-include
```

---

## 8. Algorithms & computations

### 8.1 Adapter invocation (built-in vs app-based)

```
function invoke(connection_id, method, input, opts = {idempotency_key?, deadline_ms?, sync_job_id?}):
    con = load(connection_id)
    if con.status != active and method not in (test_connection, get_account): raise INTEGRATION_NOT_ACTIVE
    def = definition(con)
    require method ∈ contract(def.category).methods and capability_enabled(con, method)   # else UNSUPPORTED
    ctx = AdapterContext{ connection_id, environment_id, mode: con.mode, settings: resolved_settings(con),
                          credentials: secret_handle(con), locale, deadline: now + (opts.deadline_ms ?? method.timeout),
                          idempotency_key: opts.idempotency_key ?? uuid(), request_id }
    throttle(def.rate_limit, con)                       # outbound token bucket per connection/account; waits ≤ 2 s else RATE_LIMITED
    if def.provider_type == builtin:
        result = builtin_adapters[def.key].call(method, ctx, input)
    else:
        result = F04.sync_call("integration.invoke", app = con.app_id,
                    data = {connection_id, definition_key: def.key, method, mode: con.mode,
                            settings: con.settings, input, idempotency_key: ctx.idempotency_key},
                    timeout = method.timeout)           # credential handling for app connectors: see note below
    validate(result, contract(def.category).methods[method].output_schema)   # invalid → PROVIDER_ERROR(invalid_adapter_output)
    record_outcome(con, method, result)                 # updates consecutive_failures, last_success_at, health signals
    log(con, method, request = redact(input), response = redact(result), …)
    if result.error.code == AUTH_EXPIRED and def.auth_type == oauth2 and not opts.retried_after_refresh:
        refresh_token(con); return invoke(…, retried_after_refresh = true)
    return result
```

App-based connectors **own their provider credentials** (stored by the app); the platform passes only `settings` and `connection_id`. Exception: if the app definition declares `credentials_schema`, the platform collects and stores the secrets and passes them in the signed request under `credentials` (only over the F04 sync channel, never logged).

Method timeouts: defaults per contract (§9.6), capped at 20 s for synchronous consumer paths (checkout) and 120 s for background jobs.

### 8.2 Connect wizard (per auth type)

```
create(definition_key, name, settings?, channel_ids?, mode?) → connection(status = draft)

api_key / basic / certificate:
    submit_credentials(con, credentials):
        validate against credentials_schema (formats, required) ; certificate → parse & validate dates
        store in secret store (credentials_ref) ; credentials_hint = hints(credentials)
        status = validating
        r = invoke(con, test_connection, {})                       # ≤ 15 s
        if r.ok: con.external_account_id/name = r.account ; maybe auto-register inbound webhooks ; status = active
        else: status = draft ; return r.error (shown inline)

oauth2:
    authorize_start(con, return_to) → { authorization_url }
        verifier = random(64) ; state = sign({env, con, user, verifier_ref, return_to, exp: now+10min, nonce})
        url = def.auth_config.authorization_url (sandbox_* if mode == test) ? client_id, redirect_uri=PLATFORM_CALLBACK,
              scope, state, code_challenge = S256(verifier)
        status = pending_authorization
    callback(code, state):
        verify state (signature, exp, single use) ; exchange code at token_url (with code_verifier)
        store tokens ; oauth_access_expires_at ; oauth_scopes ; credentials_expire_at (refresh expiry if known)
        status = validating → test_connection → active (or draft with error)
        redirect to return_to (dashboard connection page) with ?result=ok|error&code=…

none:
    status = validating → test_connection → active
```

### 8.3 OAuth refresh scheduler

```
every 1 min:
    for con in active connections where oauth_access_expires_at < now + refresh_before_seconds (batch 500):
        try:
            t = token_endpoint(grant_type=refresh_token, refresh_token=current)
            store(t) (rotate refresh token if returned) ; log(kind=oauth_refresh, level=info)
        except invalid_grant/unauthorized_client:
            con.status = reauthorization_required ; status_reason ; pause streams ; alert(critical, "reauthorize")
            emit integration.connection.status_changed
        except transient: schedule retry (1, 2, 5, 10, 30 min) ; after 5 failures → as invalid_grant but reason "refresh_unavailable"
```

### 8.4 Health checks

```
every connection where status = active, at definition.health_check.interval_seconds (jittered ±10 %):
    r = invoke(con, health_check, {}) with deadline 10 s           # adapters default to a cheap authenticated GET
    sample = {ok: r.ok, latency_ms, error_code}
    push to rolling window (last 10 checks) ; also consider call outcomes of last 15 min (from record_outcome)

compute_health(con):
    calls = outcomes in last 15 min (excluding RATE_LIMITED, INVALID_REQUEST, NOT_FOUND, DECLINED and other business errors)
    if last 3 health checks failed or (calls ≥ 10 and error_ratio(calls) ≥ 0.5) or status != active: return error
    if last health check failed or (calls ≥ 10 and error_ratio ≥ 0.1) or p95_latency > 5 s: return degraded
    if any successful check/call in last interval × 3: return healthy
    return unknown
on change: update health_status/message ; emit integration.connection.health_changed ;
           to error → alert(integration.unhealthy, critical) ; error → healthy → recovery notification
```

### 8.5 Scheduler & triggers

```
scheduler tick (every 30 s):
    for stream in streams where is_enabled and 'schedule' ∈ triggers and next_run_at ≤ now and connection.status == active:
        enqueue_job(stream, trigger=schedule, mode = stream.settings.default_mode ?? incremental)
        stream.next_run_at = next_occurrence(cron | interval, schedule_timezone) + jitter(≤ 10 % of interval, ≤ 60 s)

event consumer "integrations" (F04 bus):
    for stream in streams_subscribed(event.type) where is_enabled and 'event' ∈ triggers:
        if stream.filter and not eval_predicate(stream.filter, event.data): continue
        if loop_prevention_skip(stream, event): continue                # BR-F24-32
        pending_refs[stream].add({entity_type: event.subject.type, id: event.subject.id})
    flush per stream after event_debounce_seconds or when batch_size reached:
        enqueue_job(stream, trigger=event, mode=records, record_refs=pending_refs[stream])

inbound webhook routed to stream (e.g. provider "stock changed") → enqueue_job(trigger=webhook, mode=records|incremental)

enqueue_job(stream, …):
    if exists job for stream with status queued: merge record_refs (≤ 1 000) ; return it      # BR-F24-30
    insert integration_sync_job(status=queued)
```

### 8.6 Import job (incremental)

```
run_import(job):
    stream = job.stream ; cursor = (job.mode == full) ? null : stream.cursor
    job.cursor_start = cursor
    loop:
        page = invoke(con, "pull_" + stream.entity, {cursor, limit: stream.batch_size, filter: stream.settings.remote_filter})
              # → {records: [CanonicalRecord], next_cursor, has_more}
        for rec in page.records:
            try:
                internal = resolve_mapping(con, rec)                       # entity mapping or match_on_import
                if internal and mapping.last_synced_hash == hash(rec): job.unchanged++ ; continue
                if internal and conflict(stream, mapping, rec, internal):  # §8.9
                    handle_conflict(…) ; continue
                payload = apply_field_maps(con, stream, rec)                 # §8.10 + value maps
                payload = drop_platform_owned_fields(payload, stream.field_ownership)
                result = host_operation(stream.host_operation, payload, actor = system(con.id),
                                        idempotency_key = hash(con.id, stream.key, rec.external_id, rec.updated_at))
                upsert_mapping(con, rec.external_id, result.id, hash(rec), rec.updated_at, result.version, synced)
                job.created/updated++
            except RecordError e:
                job.failed++ ; job.error_summary[e.code]++ ; mapping.sync_status = error ; log(record_error)
        commit cursor: stream.cursor = page.next_cursor (BR-F24-31) ; job.progress
        if not page.has_more or job.elapsed > job_budget (15 min; continues in follow-up job): break
    if job.mode == full and stream.settings.allow_deletes: reconcile_deletes(…)   # BR-F24-38
    finalize status
```

### 8.7 Export job

```
run_export(job):
    refs = job.mode == records ? job.record_refs : query_changed_since(stream, stream.cursor)   # updated_at > cursor.updated_since
    for chunk in batches(refs, stream.batch_size):
        records = []
        for ref in chunk:
            entity = host_read(ref)                                     # current state, not event payload
            if stream.filter and not eval_predicate(stream.filter, entity): job.skipped++ ; continue
            rec = to_canonical(entity, stream.record_schema)            # e.g. OrderRecord
            rec = apply_field_maps(con, stream, rec, direction=export) ; drop external-owned fields
            if mapping(ref).last_synced_hash == hash(rec): job.unchanged++ ; continue
            records.append(rec)
        results = invoke(con, "push_" + stream.entity, {records})       # → [{internal_id, external_id?, status, error?}]
        for r in results: update mapping (external_id, hash, synced | error) ; counters
        if incremental: stream.cursor = {updated_since: max(updated_at in chunk)}
```

### 8.8 Retry, backoff & provider rate limits

| Error class (adapter code) | Behaviour |
|---|---|
| `RATE_LIMITED` | Respect `retry_after_s` (≤ 15 min) else exponential 2^n s (max 5 min); job continues; connection throttle rate × 0.5 for 10 min (AIMD recovery +10 %/min) |
| `UNAVAILABLE`, `TIMEOUT` | Retry same call 3× (1 s, 4 s, 15 s) within job; then fatal for job (`failed`, retryable) — next scheduled run retries |
| `AUTH_EXPIRED` | One refresh + retry (§8.1) |
| `AUTH_FAILED`, `FORBIDDEN` | Fatal for job, counts toward BR-F24-25 |
| `INVALID_REQUEST`, `NOT_FOUND`, `CONFLICT`, `UNMAPPED_VALUE`, category business errors | Record error, no immediate retry |
| `PROVIDER_ERROR` | Retry 1× then record error |

Failed jobs with `fatal_error.retryable = true` are retried automatically: 5 min, 30 min, 2 h (attempt ≤ 3 auto), then wait for next schedule.

### 8.9 Conflict resolution

```
conflict(stream, mapping, rec, internal):
    internal_changed = internal.version > mapping.last_internal_version
    external_changed = rec.updated_at > mapping.last_external_updated_at or hash(rec) != mapping.last_synced_hash
    if not (internal_changed and external_changed): return false
    changed_fields = diff(fields(rec), fields(internal)) ∩ shared_or_unowned_fields(stream.field_ownership)
    if changed_fields empty: return false                          # only owned fields differ → owner wins silently
    case stream.conflict_policy:
        external_wins: return false (proceed with import overriding shared fields)
        platform_wins: skip shared fields in payload ; return false
        newest_wins:   compare rec.updated_at vs internal.updated_at per record ; older side's values dropped
        manual_review: mapping.sync_status = conflict ; mapping.conflict = {fields: changed_fields…} ; job.conflicts++ ;
                       emit integration.mapping.conflict_detected ; return true
```

Manual resolution (`integration_mapping.resolve_conflict`): choose `external` / `platform` / per-field selection → enqueues a `records` job applying the choice.

### 8.10 Field maps & value maps

Field-map rule (`integration_mapping.rule` for `mapping_type = field`, also used by feeds):
```json
{ "target": "title",
  "source": "{{ product.name }} – {{ variant.attributes.color | default: '' }}",
  "transforms": [ { "op": "strip_html" }, { "op": "truncate", "length": 150 }, { "op": "trim" } ],
  "when": { "variant.attributes.color": { "exists": true } },
  "fallback": "{{ product.name }}" }
```
- `source`: Liquid subset (variables, filters `default`, `upcase`, `downcase`, `capitalize`, `truncate`, `strip_html`, `replace`, `join`, `first`, `money` (formats Money as "249.00 PLN"), `round`, `date`), or a plain path `product.brand.name`.
- Available roots: `product`, `variant`, `listing` (variant × channel: `price`, `compare_at`, `currency`), `availability` (`in_stock|out_of_stock|preorder|backorder`, `quantity`), `category` (`name`, `path`, `mapped(<external_type>)`), `media` (`primary.url`, `additional[].url` with preset), `brand`, `seo`, `url` (channel URL template F05), `store`, `channel`, `order`, `customer`, `line` (context dependent on stream entity).
- Transforms (`op`): `strip_html`, `truncate {length, ellipsis?}`, `trim`, `uppercase`, `lowercase`, `replace {pattern(RE2), with}`, `map {value_map: <mapping external_entity_type>}`, `default {value}`, `multiply {factor}`, `round {decimals}`, `unit_convert {from, to}` (g↔kg↔lb, mm↔cm↔in), `split {sep}`, `join {sep}`, `date_format {format}`.
- Value maps: rows of `mapping_type = value|status|category|…` resolved by `(internal_entity_type, internal_value) → external_value` with `is_default` fallback.
- Evaluation errors (missing required target after fallback) → item/record error `FIELD_MAPPING_FAILED` with `target`.

### 8.11 Feed generation (product_feed)

```
generate_feed(stream):                    # stream.entity_type = feed_item ; settings per §9.7
    cfg = stream.settings
    items = []
    for variant in catalog_query(channel = cfg.channel_id, locale = cfg.locale,
                                  published = true, filter = stream.filter, item_level = cfg.item_level):
        ctx = build_context(product, variant, cfg)          # prices from F07 listing + active catalogue promotions (F13) for sale_price
        item = {}
        for rule in field_rules(cfg):                         # defaults per destination + overrides
            item[rule.target] = eval_rule(rule, ctx)
        issues = validate_item(item, destination_spec(cfg.destination))   # required fields, lengths, formats, GTIN checksum
        if issues has error and cfg.skip_invalid: record skipped + issues ; continue
        items.append(item)
    if cfg.delivery == hosted_file:
        file = serialize(items, cfg.format)                   # xml_rss (g: namespace) | csv | tsv | json
        asset = F09.store(file, folder = "feeds", private = true) ; job.output_asset_id = asset.id
        publish at stable URL /feeds/{feed_token}/{stream.variant_key}.{ext} (atomic pointer swap)
    elif cfg.delivery == api_push:
        diff vs mapping hashes → invoke(push_items(changed), delete_items(removed)) in batches
    elif cfg.delivery == sftp:
        invoke(upload_file)                                    # generic SFTP connector
    store item-level issues (integration_log kind=record_error, entity=variant) ; summary counts
    emit integration.feed.published {items, skipped, warnings}
```
Incremental feeds (api_push) are event-triggered (`product.*`, `variant.*`, `stock.updated`, `promotion.started/ended`) with debounce 60 s; full regeneration daily at 03:00 store time.

### 8.12 Inbound webhook processing

```
POST /integrations/inbound/{con_id}/{token}:
    con = find(con_id) ; if not con or hash(token) != con.inbound_token_hash: 404 (no detail)
    if body > 1 MB: 413
    if def.inbound_webhook.signature requires: verify via adapter.verify_webhook(headers, raw_body, secret) else 401 (rejected)
    challenge = adapter.verify_webhook_challenge?(request) ; if challenge: return challenge response
    dedupe_key = adapter.event_id(headers, body) ?? sha256(body)
    insert integration_inbound_event (ON CONFLICT dedupe → duplicate, return 200)
    return 200 {received: true}
worker:
    normalized = adapter.parse_webhook(headers, body)        # → [NormalizedEvent{type, …}]
    for ev in normalized: route(ev):
        payment.*      → F16.handle_provider_event(con, ev)        (transaction events, disputes)
        tracking.*     → F17.handle_tracking(con, ev)
        message.*      → F19.handle_delivery_event(con, ev)
        sync trigger   → enqueue_job(stream, trigger=webhook, …)
        other          → ignored
```

### 8.13 Alert rules

| Alert type (F05 staff alert key) | Condition | Severity |
|---|---|---|
| `integration.unhealthy` | health → `error` | critical |
| `integration.reauthorization_required` | status → `reauthorization_required` | critical |
| `integration.suspended` | status → `suspended` | critical |
| `integration.credentials_expiring` | `credentials_expire_at` within 30/7/1 days | warning |
| `integration.sync_failed` | stream reaches `error` (3 consecutive failed jobs) | error |
| `integration.sync_record_errors` | job with `records_failed / records_read ≥ 10 %` and ≥ 10 failures | warning |
| `integration.conflicts_pending` | ≥ 1 new manual-review conflict (digest, max 1/6 h) | info |
| `integration.inbound_rejected` | ≥ 100 rejected inbound/hour | warning |
| `integration.feed_issues` | feed item error ratio ≥ 5 % or destination disapprovals increased ≥ 20 % | warning |

Recipients: users with `integrations:write` in the environment (per their F05 preferences) + F04 `developer_contact_emails` for critical.

---
## 9. API

### 9.1 Admin operations

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `integration_definition.list` | filter `category`, `region`, `capability`, `provider_type`, `release_stage`, `search`; `include_unlisted?` | Definition[] (+ `installed_count` in this env, `entitled: bool`) | `integrations:read` | | |
| `integration_definition.get` | `key` | Definition incl. schemas, streams, mapping types, capabilities | `integrations:read` | | `NOT_FOUND` |
| `integration_connection.list` | filter `category`, `definition_key`, `status`, `health_status`, `channel_id` | Connection[] (+ `streams_summary`, `last_error`) | `integrations:read` | | |
| `integration_connection.get` | `id` | Connection + streams + `used_by[]` (host references: module, entity, id, name) | `integrations:read` | | |
| `integration_connection.create` | `definition_key`, `name`, `mode?`, `channel_ids?`, `settings?`, `credentials?` (if provided, validation runs immediately), `app_id?` | Connection (draft / validating / active) | `integrations:write` (+ `integrations:manage_credentials` if credentials) | `integration.connection.created` | `PLAN_LIMIT_EXCEEDED`, `UNIQUE` (single-connection def), `INVALID` (schema), `UNSUPPORTED_IN_ENVIRONMENT`, `ENTITLEMENT_REQUIRED` |
| `integration_connection.update` | `id`, `expected_version`, `name?`, `settings?`, `channel_ids?`, `enabled_capabilities?`, `alert_muted_until?` | Connection | `integrations:write` | `integration.connection.updated` | `INVALID` |
| `integration_connection.set_credentials` | `id`, `credentials` (partial allowed), `certificate? {format, data_base64, passphrase?}` | Connection (validating → active/draft) + `test_result` | `integrations:manage_credentials` | `integration.connection.updated` (no secrets) | `CREDENTIALS_INVALID` (with adapter error), `CERTIFICATE_INVALID` |
| `integration_connection.test` | `id` | `{ok, account: {id, name}, warnings[], latency_ms, error?}` | `integrations:write` | | |
| `integration_connection.authorize_start` | `id`, `return_to` (dashboard path) | `{authorization_url, expires_at}` | `integrations:manage_credentials` | | `STATE_TRANSITION` (non-oauth def) |
| `integration_connection.authorize_complete` | (platform callback) `state`, `code` \| `error` | redirect | state-bound user | `integration.connection.status_changed` | |
| `integration_connection.enable` / `disable` | `id`, `reason?` | Connection | `integrations:write` | `integration.connection.status_changed` | |
| `integration_connection.retry` | `id` (suspended / reauth with new creds) | Connection | `integrations:write` | | |
| `integration_connection.delete` | `id`, `force?` | — | `integrations:delete` | `integration.connection.deleted` | `DEPENDENCY` (`details.references`) |
| `integration_connection.restore` | `id` (within 30 days; requires new credentials) | Connection (draft) | `integrations:write` | | `GONE` |
| `integration_connection.connect_link` | `definition_key` \| `id` | `{url}` dashboard deep link to the connect wizard / credentials tab (used by MCP instead of credential ops) | `integrations:read` | | |
| `integration_connection.rotate_inbound_token` | `id` | `{inbound_url}` | `integrations:manage_credentials` | | |
| `integration_connection.health_check` | `id` | `{health_status, message, latency_ms}` (runs now) | `integrations:write` | maybe `health_changed` | |
| `integration_connection.set_debug_logging` | `id`, `until` (≤ 24 h) | Connection | `integrations:write` | | |
| `integration_sync_stream.list` | `connection_id` | Stream[] with last job | `integrations:read` | | |
| `integration_sync_stream.create` | `connection_id`, `stream_key`, `variant_key?`, `name`, `settings`, `triggers`, schedule, `event_types?`, `filter?`, `conflict_policy?`, `field_ownership?`, `batch_size?` | Stream | `integrations:write` | | `MAPPING_INCOMPLETE`, `INVALID` (interval below min) |
| `integration_sync_stream.update` | `id`, `expected_version`, same fields, `is_enabled?` | Stream | `integrations:write` | `integration.sync_stream.updated` | `MAPPING_INCOMPLETE` (on enable) |
| `integration_sync_stream.run` | `id`, `mode: incremental\|full`, `confirm_full?` (full on import streams with deletes requires `true`) | Job | `integrations:run_sync` | `integration.sync_job.started` | `STATE_TRANSITION` (connection not active), `CONFIRMATION_REQUIRED` |
| `integration_sync_stream.reset_cursor` | `id`, `cursor?` (null = from beginning) | Stream | `integrations:run_sync` | | |
| `integration_sync_stream.pause` / `resume` | `id` | Stream | `integrations:run_sync` | | |
| `integration_sync_stream.delete` | `id` | — | `integrations:write` | | |
| `integration_sync_job.list` | filter `connection_id`, `stream_id`, `status`, `trigger`, time range | Job[] | `integrations:read` | | |
| `integration_sync_job.get` | `id` | Job + top errors (grouped by code with sample records) | `integrations:read` | | |
| `integration_sync_job.cancel` | `id` | Job | `integrations:run_sync` | | `STATE_TRANSITION` |
| `integration_sync_job.retry_failed_records` | `id` | new Job (`mode=records`) | `integrations:run_sync` | | |
| `integration_mapping.list` | `connection_id`, `mapping_type`, filter `internal_entity_type`, `sync_status`, `search` (internal name / external id) | Mapping[] (internal entity display name resolved) | `integrations:read` | | |
| `integration_mapping.upsert` | `connection_id`, `mapping_type`, `internal_entity_type`, `internal_id?`/`internal_value?`, `external_entity_type`, `external_id?`/`external_value?`, `direction?`, `rule?`, `is_default?` | Mapping (`is_manual = true`) | `integrations:write` | | `UNIQUE`, `INVALID_REFERENCE` |
| `integration_mapping.bulk_upsert` | ≤ 100 items | per-item results | `integrations:write` | | |
| `integration_mapping.delete` / `bulk_delete` | ids | | `integrations:write` | | |
| `integration_mapping.auto_match` | `connection_id`, `internal_entity_type`, `strategy[]` (`external_reference`, `sku`, `gtin`, `slug`, `email`, `name_exact`), `apply: bool` | `{proposals: [{internal, external, strategy, confidence}], applied: n}` (async job for > 1 000) | `integrations:write` | | |
| `integration_mapping.external_values` | `connection_id`, `external_entity_type`, `search?` | `[{id, value, label}]` from adapter `list_*` (cached 1 h) | `integrations:read` | | `UNSUPPORTED` |
| `integration_mapping.resolve_conflict` | `id`, `resolution: external\|platform\|fields`, `fields?: {path: external\|platform}` | Mapping + queued Job | `integrations:write` | | |
| `integration_mapping.export` / `import` | `connection_id`, `mapping_type`, CSV via F23 | F23 job | `integrations:write` + `imports:run`/`exports:run` | | |
| `integration_log.list` | `connection_id`, filter `kind`, `level`, `method`, `sync_job_id`, `entity_id`, `correlation_id`, time range | Log[] (PII masked) | `integrations:read_logs` | | |
| `integration_log.get` | `id` | Log incl. request/response | `integrations:read_logs` (+ `integrations:read_payloads` & `customers:read` for PII) | | |
| `integration_inbound_event.list` / `get` / `reprocess` | | | `integrations:read_logs` / `integrations:run_sync` | | |
| `integration.field_locks` | `entity_type`, `entity_ids[] ≤ 100` | `{entity_id: [{field, connection_id, connection_name}]}` | any `*:read` of that entity | | |
| `integration_feed.preview` | `stream_id`, `variant_id` \| `sku` | `{item (mapped fields), issues[{field, severity, code, message}], included: bool, exclusion_reason?}` | `integrations:read` | | |
| `integration_feed.validate` | `stream_id`, `sample_size ≤ 500` | `{items_checked, errors_by_code, warnings_by_code, samples[]}` | `integrations:read` | | |
| `integration_feed.get_url` | `stream_id` | `{url, last_generated_at, item_count}` | `integrations:read` | | |
| `integration_feed.rotate_url_token` | `stream_id` | `{url}` | `integrations:write` | | |
| `integration_feed.destination_status` | `stream_id` | `{approved, disapproved, pending, top_issues[]}` via adapter `get_item_statuses` | `integrations:read` | | `UNSUPPORTED` |

All list operations follow F04 §9.3.3; all mutations accept `Idempotency-Key` and `expected_version`.

Domain error codes introduced by F24 (in addition to F04 §9.3.2):

| Code | HTTP | Meaning |
|---|---|---|
| `INTEGRATION_NOT_ACTIVE` | 409 | Connection not `active` (host call or stream run) |
| `INTEGRATION_REAUTH_REQUIRED` | 409 | Connection needs re-authorization |
| `CREDENTIALS_INVALID` | 422 | `test_connection` failed; `details.adapter_error` |
| `CERTIFICATE_INVALID` | 422 | Unparseable, wrong passphrase, expired or not yet valid |
| `MODE_MISMATCH` | 422 | Credentials' environment (sandbox/live) differs from connection mode |
| `UNSUPPORTED_IN_ENVIRONMENT` | 422 | Definition cannot be used in this environment type |
| `ENTITLEMENT_REQUIRED` | 403 | Plan lacks `required_entitlement`; `details.entitlement` |
| `MAPPING_INCOMPLETE` | 422 | Required value maps missing; `details.unmapped: [{mapping_type, internal_values[]}]` |
| `STREAM_NOT_SUPPORTED` | 422 | Stream key not offered by definition |

Connection output shape:
```json
{
  "id": "con_8Pq…", "definition_key": "inpost", "name": "InPost – main", "category": "shipping",
  "status": "active", "mode": "live", "channel_ids": null,
  "credentials_hint": { "api_token": "…f29a", "organization_id": "123456" },
  "external_account": { "id": "123456", "name": "Sklep Przykład Sp. z o.o." },
  "settings": { "default_sender_address_id": "adr_…", "default_service": "inpost_locker_standard", "label_format": "pdf", "label_size": "a6" },
  "health": { "status": "healthy", "message": null, "checked_at": "2026-12-02T09:00:00Z" },
  "last_success_at": "2026-12-02T09:12:44Z", "last_error": null,
  "inbound_url": "https://acme-prod.eu-central.example.com/integrations/inbound/con_8Pq…/…(hidden)",
  "used_by": [ { "module": "F17", "type": "carrier_account", "id": "cra_…", "name": "InPost" } ],
  "version": 4
}
```

### 9.2 Module-facing service interface (internal, not public API)

Host modules call F24 only through this interface (in-process or internal RPC):

| Function | Purpose |
|---|---|
| `IntegrationService.invoke(connection_id, method, input, {idempotency_key, deadline_ms, sync_job_id?}) → AdapterResult` | §8.1 |
| `IntegrationService.capabilities(connection_id) → string[]` | Enabled capabilities |
| `IntegrationService.find_connections(category, {channel_id?, capability?, status = active}) → Connection[]` | Discovery for host settings pickers |
| `IntegrationService.resolve_mapping(connection_id, mapping_type, internal_entity_type, internal_id|value) → external` and reverse | Mapping lookup (cached 60 s, invalidated on change) |
| `IntegrationService.upsert_entity_mapping(…)` | Used by host flows that create external objects (e.g. F17 label → carrier shipment id) |
| `IntegrationService.register_inbound_router(category, handler)` | Hosts receive normalized inbound events |
| `IntegrationService.log(connection_id, kind, level, …)` | Hosts log domain-level outcomes against the connection |

### 9.3 Storefront operations

| Op | Input | Output | Credential | Notes |
|---|---|---|---|---|
| `address.autocomplete` | `input` (≥ 3 chars), `country?` / `countries[] ≤ 5`, `session_token` (client uuid), `locale?`, `bias? {lat, lng}` | `{suggestions: [{id, label, main_text, secondary_text}] ≤ 5}` | `pk_` | Uses the environment's active `address_validation` connection with capability `autocomplete`; rate limit 10 req/s per IP, 50 per `session_token`; returns `[]` (not an error) when no connection |
| `address.resolve` | `suggestion_id`, `session_token` | `{address: Address VO (01 §5.1), validation_status: "valid"}` | `pk_` | Ends the billing session |
| `pickup_point.search` | owned by F17 (uses shipping adapter §9.6.3) | | | Listed for completeness |

### 9.4 MCP specifics

All §9.1 operations are generated as MCP tools per F04 (`integration_connection_list`, `integration_sync_stream_run`, …). Annotations: `integration_connection_delete`, `integration_sync_stream_run` with `mode=full` (bulk) and `integration_mapping_bulk_delete` are destructive/bulk ⇒ confirmation. `set_credentials` / `authorize_start` are **excluded from MCP** (secrets must not pass through agents; the tool `integration_connection_connect_link` returns a dashboard deep link instead). Toolset: `operations` (F04 §9.5.4).

Composite tool (added to F04 catalog, owned here): `integration_status_overview` — input `{category?}` → `{connections: [{id, name, definition, status, health, last_error, failing_streams: [{key, last_job_status, top_error}]}], recommendations[]}` (read).

### 9.5 Public & inbound endpoints

| Endpoint | Purpose | Auth |
|---|---|---|
| `GET https://auth.{platform}/integrations/oauth/callback` | OAuth redirect URI registered with providers (single platform-wide URI; state routes to env/connection) | signed state |
| `POST/GET https://{env-host}/integrations/inbound/{con_id}/{token}` | Provider webhooks (GET only for providers requiring verification challenges) | URL token + provider signature |
| `GET https://{env-host}/feeds/{feed_token}/{variant_key}.{xml\|csv\|tsv\|json}` | Hosted feed files (supports `If-None-Match`/`ETag`, gzip) | unguessable token (32 bytes); optional HTTP Basic (feed setting) |

### 9.6 Adapter contracts

Notation: `method(input) → output`. Types: `Money = {amount: decimal-string, currency: char(3)}`; `Address` = 01 §5.1; `ExternalRef = {id: string, url?: string}`; timestamps ISO-8601 UTC. All methods receive the **AdapterContext** implicitly. All outputs are JSON; binary documents are returned as `{content_type, data_base64}` (≤ 10 MB) or `{content_type, url, expires_at}`; the platform stores them as F09 assets.

#### 9.6.1 Common contract (every adapter)

| Method | Input | Output | Notes |
|---|---|---|---|
| `test_connection` | `{}` | `{ok: true, account: {id, name, country?, currency?, environment?: "sandbox"\|"production"}, warnings: [string]}` | Must perform an authenticated call; must detect sandbox/live mismatch vs `ctx.mode` (`MODE_MISMATCH`) |
| `health_check` | `{}` | `{ok, latency_ms, details?}` | Cheap; default = `test_connection` |
| `get_capabilities` | `{}` | `{capabilities: [string], limits?: {…}}` | Runtime capability narrowing (e.g. account lacks COD) |
| `list_values` | `{external_entity_type, search?, cursor?}` | `{values: [{id, value, label, parent_id?}], next_cursor?}` | Backs mapping editors (statuses, accounts, categories, services …) |
| `register_webhooks` | `{inbound_url, events: [string]}` | `{registered: [{event, external_id}], secret?: string}` | Only if `inbound_webhook.auto_register` |
| `unregister_webhooks` | `{}` | `{ok}` | Best effort |
| `verify_webhook` | `{headers, raw_body_base64}` | `{valid: bool, event_id?: string}` | |
| `verify_webhook_challenge` | `{method, query, headers, raw_body_base64}` | `{respond: bool, status?, headers?, body?}` | Optional |
| `parse_webhook` | `{headers, raw_body_base64}` | `{events: [NormalizedEvent]}` | Category-specific event shapes below |

**Adapter error** (returned instead of output): `{ "error": { "code": string, "message": string, "retryable": bool, "retry_after_s"?: int, "provider_code"?: string, "field"?: string, "details"?: object } }`.

Standard adapter error codes: `AUTH_FAILED`, `AUTH_EXPIRED`, `FORBIDDEN`, `MODE_MISMATCH`, `NOT_FOUND`, `INVALID_REQUEST`, `CONFLICT`, `RATE_LIMITED`, `QUOTA_EXCEEDED`, `UNAVAILABLE`, `TIMEOUT`, `UNSUPPORTED`, `UNMAPPED_VALUE`, `FIELD_MAPPING_FAILED`, `PROVIDER_ERROR`. Category codes are listed per contract. At the Admin API boundary, adapter errors surface as `EXTERNAL_SERVICE_ERROR` (F04) with `details: {adapter_code, provider_code, connection_id}` unless the host module maps them to domain codes.

#### 9.6.2 Payment provider (category `payment`; consumer F16)

Capabilities: `payments.authorize`, `payments.charge`, `payments.capture`, `payments.capture_partial`, `payments.capture_multiple`, `payments.refund`, `payments.refund_partial`, `payments.cancel`, `payments.tokenize`, `payments.stored_methods`, `payments.webhooks`, `payments.disputes`, `payments.3ds`, `payments.redirect`, `payments.wallets` (apple_pay, google_pay), `payments.bnpl`, `payments.blik`, `payments.bank_transfer`, `payments.payouts_report`.

| Method | Input | Output | Timeout |
|---|---|---|---|
| `list_payment_methods` | `{channel_id, country, currency, amount: Money, customer_id?, locale}` | `{methods: [{key, type: card\|blik\|bank_redirect\|bank_transfer\|wallet\|bnpl\|sepa_debit\|paypal\|cod_external\|other, name, brand_icons: [url], min_amount?, max_amount?, supports_tokenization, requires_redirect}]}` | 5 s |
| `initialize_gateway_session` | `{channel_id, currency, amount?, customer?, payment_method_keys?, locale}` | `{client_config: object}` (publishable keys, session ids, SDK params) | 10 s |
| `initialize_transaction` | `{transaction_id (txn_), action: authorize\|charge, amount: Money, payment_method_key?, payment_data?: object (from client SDK), customer: {id?, email, first_name?, last_name?, phone?}, billing_address?, shipping_address?, order_ref: {checkout_id?\|order_id?, number?}, lines?: [{name, sku, quantity, unit_amount, tax_rate}], return_urls: {success, cancel, failure}, idempotency_key, metadata?}` | `TransactionResult` | 20 s |
| `process_transaction` | `{transaction_id, psp_reference, payment_data: object}` | `TransactionResult` | 20 s |
| `capture` | `{transaction_id, psp_reference, amount: Money, final_capture: bool, idempotency_key}` | `TransactionResult` | 20 s |
| `refund` | `{transaction_id, psp_reference, amount: Money, reason?, lines?, idempotency_key}` | `TransactionResult` | 20 s |
| `cancel` | `{transaction_id, psp_reference, idempotency_key}` | `TransactionResult` | 20 s |
| `get_transaction` | `{psp_reference}` | `{status, amounts: {authorized, charged, refunded, canceled}: Money, events: [ProviderTxnEvent]}` | 10 s (reconciliation) |
| `list_stored_methods` | `{customer_ref}` | `{methods: [{token, type, brand?, last4?, exp_month?, exp_year?, name?, is_default}]}` | 5 s |
| `delete_stored_method` | `{customer_ref, token}` | `{ok}` | 10 s |
| `initialize_tokenization` / `process_tokenization` | `{customer_ref, payment_method_key, payment_data?}` | `{result: success\|action_required\|failure, token?, action?, message?}` | 20 s |

`TransactionResult`:
```json
{ "result": "authorize_success | authorize_failure | authorize_action_required | authorize_pending | charge_success | charge_failure | charge_action_required | charge_pending | refund_success | refund_failure | refund_pending | cancel_success | cancel_failure | cancel_pending",
  "psp_reference": "pi_3Q…", "amount": {"amount": "448.20", "currency": "PLN"},
  "action": { "type": "redirect | three_ds | sdk | qr | blik_code | voucher", "url": "https://…", "data": {} },
  "method_details": { "type": "card", "brand": "visa", "last4": "4242", "exp_month": 12, "exp_year": 2028, "wallet": null },
  "message": "Authentication required", "decline_code": null, "raw_status": "requires_action" }
```
Normalized webhook events: `payment.authorized|charged|captured|refunded|canceled|failed|action_required|pending_settled`, `dispute.opened|updated|won|lost|closed` each `{psp_reference, transaction_id?, amount, occurred_at, reason?, raw_type}`.
Errors: `DECLINED` (`decline_code`: `insufficient_funds`, `card_expired`, `do_not_honor`, `fraud_suspected`, `authentication_failed`, `limit_exceeded`, …), `AUTHENTICATION_REQUIRED`, `AMOUNT_INVALID`, `CURRENCY_NOT_SUPPORTED`, `METHOD_NOT_AVAILABLE`, `ALREADY_CAPTURED`, `CAPTURE_WINDOW_EXPIRED`, `REFUND_EXCEEDS_CAPTURED`.
App-based payment providers implement these through the F04 `payment.*` sync extension points (1:1 method mapping, §9.10).

#### 9.6.3 Shipping carrier (category `shipping`; consumer F17)

Capabilities: `rates.quote`, `labels.purchase`, `labels.multi_parcel`, `labels.void`, `labels.return`, `labels.batch`, `pickup_points.search`, `pickup_points.get`, `pickup_points.sync`, `pickups.schedule`, `tracking.poll`, `tracking.webhook`, `cod`, `insurance`, `customs`, `address.validate`, `manifest.close` (end-of-day manifest/protocol).

| Method | Input | Output | Timeout |
|---|---|---|---|
| `list_services` | `{origin_country, destination_country?}` | `{services: [{code, name, type: courier\|locker\|parcel_shop\|post_office\|same_day\|pallet, requires_pickup_point, supports: [cod, insurance, return, saturday], max_weight_grams, max_dimensions_mm: {l,w,h}}]}` | 10 s |
| `get_rates` | `{ship_from: Address, ship_to: Address \| null, pickup_point_id?, packages: [{weight_grams, length_mm, width_mm, height_mm, template?}], declared_value: Money, cod?: Money, services?: [code], ship_date?}` | `{rates: [{service_code, service_name, amount: Money, estimated_days: {min, max}, delivery_date?, carrier_reference?}]}` | 8 s (checkout path) |
| `search_pickup_points` | `{country, postal_code?, city?, near?: {lat, lng}, radius_km ≤ 50, types?: [locker\|parcel_shop\|post_office], capabilities?: [cod, return, send], limit ≤ 50, cursor?}` | `{points: [{external_id, name, type, address: Address, lat, lng, opening_hours: [{day, open, close}], is_24_7, capabilities: [..], status: operational\|limited\|closed, distance_m?}], next_cursor?}` | 5 s |
| `get_pickup_point` | `{external_id}` | point | 5 s |
| `sync_pickup_points` | `{country, full: bool, cursor?}` (capability `pickup_points.sync`) | `{points: [as `search_pickup_points`], next_cursor?}` | 30 s |
| `purchase_label` | `{shipment_ref: {fulfillment_id, order_number}, service_code, sender: Address + {email, phone}, recipient: Address + {email, phone}, pickup_point_id?, sender_pickup_point_id? (drop-off locker), packages: [...], cod?: Money, insurance?: Money, reference_text?, customs?: {contents_type, incoterm, items: [{description, hs_code, origin_country, quantity, unit_value: Money, weight_grams}]}, label_format: pdf\|zpl\|png, label_size: a4\|a6\|4x6, idempotency_key}` | `{carrier_shipment_id, tracking_numbers: [string], tracking_url, labels: [{package_index, document}], documents?: [{type: customs\|commercial_invoice, document}], cost?: Money, estimated_delivery?}` | 30 s (background) |
| `void_label` | `{carrier_shipment_id}` | `{voided: bool, refund_expected?: Money}` | 15 s |
| `create_return_label` | `{original_carrier_shipment_id?, service_code?, return_to: Address, customer: Address + {email, phone}, packages, reference_text, mode: label\|code}` | `{carrier_shipment_id, tracking_numbers, labels?: [...], return_code?: string, qr_code?: document, expires_at?}` | 30 s |
| `schedule_pickup` | `{address: Address, date, window: {from, to}, carrier_shipment_ids: [..], packages_count, total_weight_grams}` | `{pickup_id, confirmed_window}` | 15 s |
| `close_manifest` | `{carrier_shipment_ids, date}` | `{manifest_id, document}` | 30 s |
| `subscribe_tracking` | `{tracking_number, carrier_shipment_id?}` | `{subscription_id?}` | 10 s |
| `poll_tracking` | `{tracking_numbers: [≤ 50]}` | `{results: [{tracking_number, status: TrackingStatus, events: [{status, carrier_status_code, description, location?: {city, country}, occurred_at}], estimated_delivery?}]}` | 20 s |

`TrackingStatus` (normalized): `pre_transit`, `in_transit`, `out_for_delivery`, `available_for_pickup`, `delivered`, `delivery_failed`, `returned_to_sender`, `exception`, `cancelled`, `unknown`. Normalized webhook events: `tracking.updated {tracking_number, status, events[]}`.
Errors: `ADDRESS_INVALID` (`field`), `SERVICE_UNAVAILABLE`, `WEIGHT_LIMIT_EXCEEDED`, `DIMENSIONS_EXCEEDED`, `PICKUP_POINT_UNAVAILABLE`, `COD_NOT_SUPPORTED`, `VOID_WINDOW_EXPIRED`, `ALREADY_VOIDED`, `INSUFFICIENT_BALANCE` (prepaid carrier accounts), `CUSTOMS_DATA_REQUIRED`.
Polling cadence (F17 decides, default): every 2 h for `in_transit`, 30 min for `out_for_delivery`, stop at terminal statuses or after 60 days.

F17 maps its carrier adapter functions (F17 §9.8) onto these methods: `validate_credentials` is the common `test_connection`, `describe` is `get_capabilities` plus `list_services`, and `labels.multi_parcel` / `pickup_points.sync` are the F17 capabilities `multi_parcel` / `pickup_points_sync`. Carrier accounts of F17 are listed as `used_by` references of their connection.

#### 9.6.4 Tax provider (category `tax`; consumer F12)

Capabilities: `tax.calculate`, `tax.commit`, `tax.void`, `tax.refund`, `tax.exemptions`, `tax.vat_validation`, `tax.codes`, `tax.reporting`.

| Method | Input | Output | Timeout |
|---|---|---|---|
| `calculate` | identical to F04 `checkout.calculate_taxes` request data (+ `document.type: checkout\|order\|draft_order\|refund`, `document.date`) | identical to F04 response (+ `lines[].jurisdictions: [{name, type, rate, amount}]`, `messages[]`) | 8 s (checkout path) |
| `commit` | `{document_id (ord_), number, date, calculation (last calculate input)}` | `{external_id, status: committed}` | 15 s |
| `void` | `{external_id \| document_id}` | `{ok}` | 15 s |
| `refund` | `{original_external_id, refund_id, lines?: [{line_id, quantity, amount}], shipping_amount?, date}` | `{external_id}` | 15 s |
| `validate_vat_id` | `{vat_id, country}` | `{valid: bool, name?, address?, consultation_number?, checked_at}` | 10 s (VIES may be slow; F12/F14 cache results 30 days) |
| `list_tax_codes` | `{search?}` | `{codes: [{code, description}]}` | 10 s |

Errors: `ADDRESS_NOT_TAXABLE`, `JURISDICTION_NOT_FOUND`, `EXEMPTION_INVALID`, `VAT_SERVICE_UNAVAILABLE`.
Failure semantics on the checkout path follow F04 §9.6 (`checkout.calculate_taxes` row) and F12 config.

#### 9.6.5 Messaging providers (consumer F19)

**Email** (`email`) — capabilities: `email.send`, `email.batch`, `email.attachments`, `email.tracking` (open/click by provider), `email.webhooks`, `email.domains` (domain verification API), `email.suppressions_sync`, `email.ip_pools`.

| Method | Input | Output |
|---|---|---|
| `send_email` | `{message_id (msg_), from: {email, name}, reply_to?, to: [{email, name?}] (1–50), cc?, bcc?, subject, html, text, headers?: {…} (incl. List-Unsubscribe, List-Unsubscribe-Post), attachments?: [{filename, content_type, data_base64 \| asset_url}] (≤ 10 MB total), tags?: [string ≤ 10], tracking: {opens: bool, clicks: bool}, ip_pool?, send_at?}` | `{provider_message_id, accepted: bool}` |
| `send_batch` | `{messages: [send_email input] ≤ 500}` | `{results: [{message_id, provider_message_id?, error?}]}` |
| `get_domain_status` | `{domain}` | `{status: verified\|pending\|failed, dns_records: [{type: TXT\|CNAME\|MX, host, value, purpose: dkim\|spf\|return_path\|dmarc\|tracking, verified: bool}]}` |
| `create_domain` | `{domain, custom_return_path?, tracking_subdomain?}` | same as above |
| `list_suppressions` | `{since?, cursor?}` | `{entries: [{email, reason: bounce\|complaint\|unsubscribe\|manual, at}], next_cursor?}` |

Normalized events: `message.delivered|deferred|bounced{type: hard\|soft, code, diagnostic}|opened|clicked{url}|complained|unsubscribed|dropped|failed` each `{provider_message_id, message_id?, recipient, occurred_at, user_agent?, ip?}`.
Errors: `RECIPIENT_INVALID`, `RECIPIENT_SUPPRESSED`, `SENDER_NOT_VERIFIED`, `CONTENT_REJECTED`, `ATTACHMENT_TOO_LARGE`.

**SMS** (`sms`) — capabilities: `sms.send`, `sms.unicode`, `sms.alphanumeric_sender`, `sms.delivery_reports`, `sms.inbound` (STOP handling), `sms.number_lookup`.

| Method | Input | Output |
|---|---|---|
| `send_sms` | `{message_id, from: {sender_id \| number \| messaging_service_id}, to: E.164, body (≤ 1 600 chars), unicode?: auto, validity_seconds?, callback?: bool}` | `{provider_message_id, segments, accepted, cost?: Money}` |
| `lookup_number` | `{phone}` | `{valid, type: mobile\|landline\|voip\|unknown, country, carrier?}` |

Normalized events: `message.delivered|failed{code}|undelivered`, `sms.inbound {from, to, body, keyword?: STOP\|START\|HELP}`.
Errors: `RECIPIENT_INVALID`, `SENDER_NOT_ALLOWED` (alphanumeric not permitted in country), `COUNTRY_BLOCKED`, `OPTED_OUT`.

**Push** (`push`) — capabilities: `push.ios`, `push.android`, `push.web`, `push.topics`, `push.rich_media`.

| Method | Input | Output |
|---|---|---|
| `send_push` | `{message_id, targets: [{device_token, platform: ios\|android\|web}] ≤ 500 \| {external_user_id}, title ≤ 100, body ≤ 1 000, image_url?, deep_link?, data?: {string: string} (≤ 4 KB), badge?, sound?, ttl_seconds?, collapse_key?, priority: normal\|high}` | `{results: [{device_token, status: sent\|invalid_token\|unregistered\|failed, provider_message_id?, error?}]}` |

Invalid/unregistered tokens are reported to F19 to deactivate devices.

**WhatsApp** (`whatsapp`) — capabilities: `whatsapp.templates`, `whatsapp.session_messages`, `whatsapp.media`, `whatsapp.inbound`.

| Method | Input | Output |
|---|---|---|
| `list_templates` | `{status?}` | `{templates: [{name, language, category: marketing\|utility\|authentication, status: approved\|pending\|rejected, components: [...]}]}` |
| `send_template` | `{message_id, to: E.164, template_name, language, components: [{type: header\|body\|button, parameters: [...]}]}` | `{provider_message_id, accepted}` |
| `send_session_message` | `{message_id, to, type: text\|image\|document, text?, media_url?, caption?}` (only within 24 h customer service window) | `{provider_message_id}` |

Normalized events: `message.sent|delivered|read|failed`, `whatsapp.inbound {from, text?, media?}`. Errors: `TEMPLATE_NOT_APPROVED`, `OUTSIDE_SESSION_WINDOW`, `RECIPIENT_NOT_ON_WHATSAPP`.

**Viber** (`viber`, Viber Business Messages through an authorized provider) — capabilities: `viber.send`, `viber.rich_media` (image, button), `viber.delivery_reports` (delivered, seen), `viber.block_events`, `viber.sms_failover` (provider-side failover; F19 uses its own fallback by default).

| Method | Input | Output |
|---|---|---|
| `send_viber` | `{message_id, sender (approved sender name / service id), to: E.164, message_type: transactional\|promotional, type: text\|image\|text_button\|text_image_button, text? ≤ 1 000, image_url?, button?: {label ≤ 30, url}, ttl_seconds: 60–1 209 600}` | `{provider_message_id, accepted, cost?: Money}` |
| `list_senders` | — | `{senders: [{name, service_id, status: active\|pending\|rejected\|inactive, message_types: [...]}]}` (feeds F19 sender identity verification) |

Normalized events: `message.sent|delivered|read|failed{code}|expired`, `viber.blocked {phone}`, `viber.unblocked {phone}`. Errors: `RECIPIENT_NOT_ON_VIBER`, `SENDER_NOT_APPROVED`, `MESSAGE_TYPE_NOT_ALLOWED`, `RECIPIENT_BLOCKED_SENDER`.

#### 9.6.6 ERP / OMS / WMS (categories `erp`, `oms`, `wms`)

Streams (keys) and methods. Import streams call `pull_*`; export streams call `push_*`. Records use canonical schemas (§9.8).

| Stream key | Direction | Adapter method | Host operation (write path) | Typical trigger |
|---|---|---|---|---|
| `products.import` | import | `pull_products({cursor, limit})` → `{records: [ProductRecord], next_cursor, has_more}` | F07 `product.upsert` (by mapping/SKU) | schedule |
| `prices.import` | import | `pull_prices` → `PriceRecord[]` | F07 `variant_channel_listing.bulk_update` / F12 `price_list_entry.bulk_upsert` | schedule |
| `stock_levels.import` | import | `pull_stock_levels` → `StockLevelRecord[]` | F10 `inventory.sync_levels` (mode per F10 §8.15) | schedule / webhook |
| `customers.import` | import | `pull_customers` → `CustomerRecord[]` | F14 `customer.upsert` | schedule |
| `customers.export` | export | `push_customers({records: [CustomerRecord]})` → `{results}` | — | event `customer.*` |
| `orders.export` | export | `push_orders({records: [OrderRecord]})` → `{results: [{internal_id, external_id, status: created\|updated\|skipped\|failed, error?}]}` | — | event `order.paid` / `order.created` (setting) |
| `order_status.import` | import | `pull_order_updates` → `OrderStatusRecord[]` | F18 `order.update_status` / `order.cancel` | schedule / webhook |
| `fulfillments.import` | import | `pull_fulfillments` → `FulfillmentRecord[]` | F18 `order.fulfill` (+ tracking) | schedule / webhook |
| `returns.export` / `returns.import` | both | `push_returns` / `pull_return_updates` | F18 return ops | event / schedule |
| `invoices.import` | import | `pull_invoices` → `InvoiceRecord[]` | F18 `order_invoice.attach_external` | schedule |
| `fulfillment_requests.export` (WMS) | export | `create_fulfillment_request({order: OrderRecord, lines, warehouse_external_id})` → `{external_id}`; `cancel_fulfillment_request({external_id})` | — | event `order.confirmed` / `order.paid` |
| `inbound_shipments.export` (WMS) | export | `create_inbound_shipment({transfer_id, lines: [{sku, quantity}], expected_at})` | — | F10 `stock_transfer.*` events |

Additional methods: `list_warehouses()`, `list_order_statuses()`, `list_payment_methods()`, `list_shipping_methods()` (feed `list_values` for mappings).
Errors: `SKU_NOT_FOUND`, `WAREHOUSE_UNMAPPED`, `ORDER_ALREADY_EXISTS` (treated as success with external id if returned), `DOCUMENT_LOCKED` (ERP period closed).

#### 9.6.7 Accounting & invoicing (categories `invoicing`, `accounting`; consumer F18)

**Invoicing** (Fakturownia, inFakt, wFirma, …) — capabilities: `invoice.issue`, `invoice.correction`, `invoice.proforma`, `invoice.receipt`, `invoice.pdf`, `invoice.email`, `invoice.ksef` (Polish National e-Invoicing System submission), `invoice.oss` (EU OSS VAT rates), `invoice.multi_currency`.

| Method | Input | Output |
|---|---|---|
| `issue_invoice` | `InvoiceRequest` (below) | `{external_id, number, status: issued\|draft\|pending_ksef, pdf?: document, public_url?, ksef?: {reference_number?, status: pending\|accepted\|rejected, upo_url?}}` |
| `issue_correction` | `InvoiceRequest` + `{corrects_external_id, correction_reason, lines: [{original_line_ref, quantity_delta, amount_delta}]}` | same |
| `get_invoice` | `{external_id}` | same + `paid: bool` |
| `cancel_invoice` | `{external_id, reason}` | `{ok}` (only when provider allows; else `CORRECTION_REQUIRED`) |
| `download_pdf` | `{external_id, locale?}` | `{document}` |
| `send_invoice_email` | `{external_id, to}` | `{ok}` |

`InvoiceRequest`:
```json
{ "kind": "invoice", "order_id": "ord_…", "order_number": "1042", "issue_date": "2026-12-02", "sale_date": "2026-12-01",
  "seller": { "name": "…", "vat_id": "PL5250000000", "address": {"…": "…"}, "bank_account": "PL…" },
  "buyer": { "name": "Jan Kowalski", "company_name": null, "vat_id": null, "email": "…", "address": {"…": "…"} },
  "currency": "PLN", "exchange_rate": null, "language": "pl",
  "prices_entered_with_tax": true,
  "lines": [ { "name": "Linen Shirt Ecru — M", "sku": "LIN-ECRU-M", "quantity": 2, "unit": "szt.",
               "unit_net": "182.20", "unit_gross": "224.10", "tax_rate": "23", "tax_exempt_code": null,
               "total_net": "364.39", "total_tax": "83.81", "total_gross": "448.20", "gtu_codes": [] } ],
  "shipping": { "name": "InPost Paczkomat", "total_net": "12.19", "tax_rate": "23", "total_gross": "14.99" },
  "payment": { "method": "blik", "status": "paid", "paid_amount": "463.19", "paid_at": "2026-12-01T18:22:00Z", "due_date": null },
  "notes": "Zamówienie #1042", "split_payment": false, "reverse_charge": false, "oss": false }
```
Errors: `BUYER_VAT_ID_INVALID`, `NUMBERING_CONFLICT`, `KSEF_REJECTED` (`details.ksef_errors`), `PERIOD_CLOSED`, `CORRECTION_REQUIRED`.

**Accounting** (Xero, QuickBooks) — capabilities: `accounting.sales_documents`, `accounting.payments`, `accounting.refunds`, `accounting.contacts`, `accounting.payouts` (PSP settlements), `accounting.chart_of_accounts`.

| Method | Input | Output |
|---|---|---|
| `list_accounts` / `list_tax_rates` / `list_tracking_categories` | `{}` | values for mappings (`account`, `tax_code`, `channel`) |
| `push_sales_document` | `{order: OrderRecord, invoice_number?, account_map, tax_map, contact: CustomerRecord}` | `{external_id, url}` |
| `push_payment` | `{external_sales_document_id, amount: Money, date, account_external_id, reference}` | `{external_id}` |
| `push_credit_note` | `{refund_id, order_external_id, lines, amount, date}` | `{external_id}` |
| `push_payout` | `{psp, payout_id, gross, fees, net, date, transactions: [...]}` | `{external_id}` |

#### 9.6.8 Marketplaces (category `marketplace`; Allegro first) & product feeds (category `product_feed`)

**Marketplace** — capabilities: `offers.publish`, `offers.update_stock`, `offers.update_price`, `offers.end`, `orders.import`, `orders.fulfillment_push`, `orders.cancel_sync`, `returns.import`, `categories.parameters`, `messages.import` (not in v1).

| Method | Input | Output |
|---|---|---|
| `list_categories` | `{parent_id?, search?}` | `{categories: [{id, name, path, is_leaf}]}` |
| `get_category_parameters` | `{category_id}` | `{parameters: [{id, name, type: string\|integer\|float\|dictionary, required, unit?, values?: [{id, value}], multiple}]}` |
| `publish_offer` | `{variant_ref, offer: {title ≤ 75 (Allegro), category_id, parameters: [{id, values \| value_ids}], description_sections, images: [url], price: Money, stock: int, delivery_policy_id?, return_policy_id?, warranty_id?, external_id (SKU), ean?}}` | `{offer_id, status: active\|inactive\|pending_validation, validation_errors?: [...]}` |
| `update_offers` | `{changes: [{offer_id, price?: Money, stock?: int, status?: active\|ended}] ≤ 1 000}` | `{results}` (async command id → poll `get_command_status`) |
| `pull_orders` | `{cursor, limit}` | `{records: [MarketplaceOrderRecord], next_cursor}` → F18 `order.import` with `channel_id` = connection's marketplace channel |
| `push_fulfillment` | `{order_external_id, line_items: [{external_line_id, quantity}], carrier_code, tracking_number}` | `{ok}` |
| `push_order_status` | `{order_external_id, status: processing\|ready_for_shipment\|sent\|cancelled}` | `{ok}` |
| `pull_returns` | `{cursor}` | `{records: [ReturnRecord]}` |

Mappings used: `category` (our category → marketplace category), `attribute` / `attribute_value` (our attributes → marketplace parameters / dictionary values), `carrier_service` (our shipping method → marketplace delivery method), `status`. Prices for the marketplace come from the marketplace channel's `variant_channel_listing` (F05 example E). Stock = channel availability (F10) minus `settings.stock_buffer`.

**Product feed** — capabilities: `feed.hosted_file`, `feed.api_push`, `feed.item_statuses`, `feed.sftp`.

| Method | Input | Output |
|---|---|---|
| `push_items` | `{items: [FeedItem] ≤ 1 000, target: {merchant_id / catalog_id, country, language, feed_label?}}` | `{results: [{id, status: ok\|error, issues?}]}` |
| `delete_items` | `{ids: [string]}` | `{results}` |
| `get_item_statuses` | `{ids?: [string], cursor?}` | `{statuses: [{id, status: approved\|disapproved\|pending\|limited, issues: [{code, severity, attribute?, description}]}]}` |
| `upload_file` | `{file: document, remote_path}` (SFTP-style destinations) | `{ok}` |

Destination field specs and default mappings: §9.7.

#### 9.6.9 Analytics & ads server-side events (category `analytics`; consumer F22)

Settings schemas, event mapping and consent gating are owned by **F22 §8.19**. Adapter contract:

| Method | Input | Output |
|---|---|---|
| `send_events` | `{events: [{event_name, event_id, occurred_at, user: {client_id?, external_id_hash?, email_sha256?, phone_sha256?, ip?, user_agent?, fbp?, fbc?, ttclid?, gclid?, address_hashes?}, properties: {currency?, value?, order_id?, items?: [{id, name?, brand?, category?, price?, quantity}], search_term?}, consent: {analytics?: bool, marketing?: bool}, test_event_code?}] ≤ 100}` | `{accepted: int, rejected: [{index, code, message}]}` |
| `validate_events` | same | `{valid: bool, messages: [...]}` (GA4 debug endpoint, Meta test events) |

Errors: `EVENT_TOO_OLD`, `INVALID_PARAMETER`, `TOKEN_INVALID` (→ `AUTH_FAILED`).

#### 9.6.10 Fraud screening (category `fraud`; consumers F18, F16)

Capabilities: `fraud.screen_checkout` (pre-auth), `fraud.screen_order`, `fraud.guarantee` (chargeback guarantee), `fraud.feedback`, `fraud.async_decision`.

| Method | Input | Output |
|---|---|---|
| `screen` | `{stage: pre_authorization\|post_authorization\|order, order_ref, amount: Money, customer: {id?, email, phone?, created_at?, orders_count?}, billing_address, shipping_address, delivery_method, lines: [{sku, name, quantity, unit_price, category?}], payment: {method_type, card_bin?, card_last4?, avs_result?, cvv_result?, three_ds_result?, psp_reference?}, device: {ip, user_agent?, session_id?, accept_language?}, history?: {…}}` | `{decision: accept\|review\|reject\|pending, score: 0–100, reasons: [{code, description}], guaranteed: bool, provider_reference, recommended_action?: string}` |
| `get_decision` | `{provider_reference}` | same (for `pending` → async) |
| `send_feedback` | `{provider_reference, outcome: fulfilled\|cancelled\|refunded\|chargeback\|false_positive, amount?, occurred_at}` | `{ok}` |

Normalized webhook: `fraud.decision_updated {provider_reference, decision, score}`. F18 applies hold/cancel policy; default on adapter failure: `review` (fail-safe: order held for staff when configured `hold_on_error = true`, else accept).

#### 9.6.11 Address validation & autocomplete (category `address_validation`; consumers F05/F14/F15/F17, storefront)

Capabilities: `address.validate`, `address.autocomplete`, `address.geocode`, `address.reverse_geocode`.

| Method | Input | Output | Timeout |
|---|---|---|---|
| `validate` | `{address: Address, locale?}` | `{verdict: valid\|corrected\|ambiguous\|invalid\|unverifiable, normalized?: Address, issues: [{field, code: missing\|unknown\|corrected\|inferred, message}], geocode?: {lat, lng, precision}}` | 3 s |
| `autocomplete` | `{input, countries?, session_token, locale?, bias?}` | `{suggestions: [{id, label, main_text, secondary_text}]}` | 2 s |
| `resolve` | `{suggestion_id, session_token}` | `{address: Address}` | 3 s |
| `geocode` | `{address}` | `{lat, lng, precision: rooftop\|street\|postal_code\|city}` | 3 s |

Mapping to 01 §5.1 `validation_status`: `valid`/`corrected` (if accepted) → `valid`; `invalid` → `invalid`; `ambiguous`/`unverifiable`/error → `unvalidated`; staff override → `overridden`.

#### 9.6.12 Search engines (category `search`; consumer F22)

Contract owned by **F22 §8.12** (`capabilities`, `create_index`, `delete_index`, `swap_alias`, `bulk`, `push_settings`, `query`, `lookup_identifier`, `count`, `health`). F24 supplies connection/credentials/logging; `health` maps to F24 `health_check`.

#### 9.6.13 CMS (category `cms`; Contentful, Sanity)

Capabilities: `cms.entries.read`, `cms.product_references`, `cms.webhooks`, `cms.preview`.

| Method | Input | Output |
|---|---|---|
| `list_content_types` | `{}` | `{types: [{id, name, fields: [{id, type}]}]}` |
| `pull_entries` | `{content_type?, cursor, locale?}` | `{records: [{id, content_type, fields, locale, updated_at, published: bool}], next_cursor}` |
| `push_catalog_references` | `{records: [{product_id, sku, name, slug, image_url, url}]}` | `{results}` | 
| `resolve_preview_url` | `{entry_id}` | `{url}` |

Use cases: (a) sync a "product picker" dataset into the CMS so editors reference our products; (b) import CMS entries as F21 pages (stream `pages.import` → F21 `page.upsert`) when merchant chooses CMS-as-source; (c) webhooks trigger storefront cache purge via F04 (`cms.entry_published` → purge tags configured in settings).

#### 9.6.14 Helpdesk (category `helpdesk`; Zendesk, Gorgias)

Capabilities: `helpdesk.customer_sync`, `helpdesk.tickets.read`, `helpdesk.tickets.create`, `helpdesk.sidebar`.

| Method | Input | Output |
|---|---|---|
| `upsert_customer` | `{customer: CustomerRecord, stats: {orders_count, ltv: Money, last_order_at}}` | `{external_id}` |
| `list_tickets` | `{customer_email, limit ≤ 20}` | `{tickets: [{id, subject, status, updated_at, url}]}` (F14 customer detail card) |
| `create_ticket` | `{requester_email, subject, body, tags?, order_number?}` | `{id, url}` |
| `provision_sidebar` | `{api_base_url, restricted_key_secret}` | `{ok}` — the connect wizard creates an F04 restricted key (`orders:read`, `customers:read`, `returns:read`) for the helpdesk's sidebar widget |

#### 9.6.15 PIM (category `pim`; Akeneo)

Capabilities: `pim.families`, `pim.attributes`, `pim.categories`, `pim.products`, `pim.media`, `pim.webhooks` (event platform).

| Stream | Method | Host op |
|---|---|---|
| `attributes.import` | `pull_attributes` → `[{code, type, labels{locale}, options?: [{code, labels}], unit?, localizable, scopable}]` | F06 `attribute.upsert` / `attribute_value.upsert` (type map below) |
| `product_types.import` | `pull_families` → `[{code, labels, attributes: [code], variant_axes?: [code]}]` | F06 `product_type.upsert` |
| `categories.import` | `pull_categories` → tree | F08 `category.upsert` |
| `products.import` | `pull_products({updated_since, cursor})` → `ProductRecord[]` (+ `family`, `values{attr: [{locale, scope, data}]}`) | F07 `product.upsert` + translations (F05 model) |
| `media.import` | `pull_media_files` → `[{code, url, mime}]` | F09 `asset.import_url` |

Akeneo attribute type → F06 input type: `pim_catalog_text`→text, `pim_catalog_textarea`→rich_text (if WYSIWYG) or text, `pim_catalog_simpleselect`→dropdown, `pim_catalog_multiselect`→multiselect, `pim_catalog_number`→numeric, `pim_catalog_metric`→numeric (+unit), `pim_catalog_boolean`→boolean, `pim_catalog_date`→date, `pim_catalog_price_collection`→(prices stream, not attribute), `pim_catalog_image`/`file`→file, `pim_catalog_reference_data_*`→reference/dropdown, `pim_catalog_identifier`→SKU. Scope (Akeneo channel) → our channel via `channel` mapping; unmapped types → record warning, attribute skipped.

#### 9.6.16 DAM (category `dam`; Bynder, Cloudinary)

Capabilities: `dam.search`, `dam.import`, `dam.reference` (hot-link via derivative URLs), `dam.webhooks`.

| Method | Input | Output |
|---|---|---|
| `search_assets` | `{query?, tags?, cursor?, limit ≤ 50}` | `{assets: [{id, name, mime, width?, height?, thumbnail_url, updated_at}], next_cursor}` |
| `get_asset` | `{id}` | `{id, download_url (expiring), mime, bytes, metadata: {alt?, title?, tags[]}}` |

Used by the F09 asset picker ("Import from DAM"): F09 copies the file (`asset.source = dam`, `external_reference = dam id`); webhook `asset.updated` re-imports the file and creates new renditions.

#### 9.6.17 Exchange rates, machine translation, chat (consumer F05)

| Category | Method | Input | Output |
|---|---|---|---|
| `exchange_rates` | `get_rates` | `{base: char(3), quotes: [char(3)], date?}` | `{rates: [{quote, rate (decimal string), as_of}]}` |
| `machine_translation` | `translate` | F05 `translation.machine_translate` request | F05 response (`billed_characters`) |
| `machine_translation` | `list_languages` | `{}` | `{languages: [{code, supports_glossary, supports_formality}]}` |
| `chat` | `post_message` | `{target: {channel? \| user?}, text, blocks?: [...], link?}` | `{message_id}` |
| `chat` | `list_targets` | `{search?}` | `{channels: [{id, name}], users: [{id, name}]}` |

### 9.7 Product feed configuration & destination specs

Feed stream (`stream_key = feed.export`, one per `variant_key`) `settings`:
```json
{
  "destination": "google_merchant_center",
  "channel_id": "chn_pl", "locale": "pl-PL", "target_country": "PL", "currency": "PLN",
  "item_level": "variant",
  "delivery": "hosted_file",
  "format": "xml_rss",
  "include_out_of_stock": true,
  "skip_invalid": true,
  "image_preset": "feed_1200",
  "utm": { "utm_source": "google", "utm_medium": "shopping", "utm_campaign": "pl_feed" },
  "field_overrides": [
    { "target": "title", "source": "{{ product.name }} {{ variant.attributes.color }} {{ variant.attributes.size }}",
      "transforms": [ { "op": "truncate", "length": 150 } ] },
    { "target": "color", "source": "variant.attributes.color", "transforms": [ { "op": "map", "value_map": "gmc_color" } ] },
    { "target": "custom_label_0", "source": "{{ product.tags | join: ',' }}" }
  ],
  "basic_auth": null
}
```
Stream `filter` example (exclude tag `no-feed`, require price ≥ 10):
```json
{ "and": [ { "not": { "product.tags[]": { "eq": "no-feed" } } }, { "listing.price.amount": { "gte": "10.00" } } ] }
```

Default field rules per destination (overridable):

| Target (GMC / Meta) | Default source | Required (GMC / Meta / Ceneo) | Validation |
|---|---|---|---|
| `id` | `variant.sku` (fallback `variant.id`) | ✔ / ✔ / ✔ | ≤ 50 chars, unique |
| `item_group_id` | `product.id` | when variants / ✔ group / — | |
| `title` | `{{ product.name }}` (+ variant selection attribute values) | ✔ / ✔ / ✔ | ≤ 150 / ≤ 200 / ≤ 255 |
| `description` | `product.description` (plaintext) | ✔ / ✔ / ✔ | ≤ 5 000 / ≤ 9 999 / — |
| `link` | channel product URL template + UTM | ✔ / ✔ / ✔ | absolute https |
| `image_link` | variant media primary ?? product media primary (preset) | ✔ / ✔ / ✔ | https, ≥ 100×100 (GMC 250×250 apparel) |
| `additional_image_link` | next 10 media | — | ≤ 10 |
| `availability` | `availability` → `in_stock`/`out_of_stock`/`preorder`/`backorder` | ✔ / ✔ / ✔ (Ceneo `avail` code map) | |
| `availability_date` | variant preorder date | if preorder/backorder | |
| `price` | `listing.compare_at ?? listing.price` incl. tax per channel display rule | ✔ / ✔ / ✔ | `"249.00 PLN"` |
| `sale_price` / `sale_price_effective_date` | discounted price (catalogue promotion) when < price; promotion schedule | — | |
| `brand` | `product.brand.name` | ✔ (most categories) / ✔ / — | |
| `gtin` | `variant.gtin` | ✔ when exists / — / ✔ (EAN) | GTIN checksum |
| `mpn` | `variant.mpn` | if no gtin / — / — | |
| `identifier_exists` | `false` when no gtin and no mpn | — | |
| `condition` | literal `new` | ✔ / ✔ / — | new\|refurbished\|used |
| `google_product_category` / `fb_product_category` | `category.mapped(gmc_product_category)` | recommended | id from taxonomy |
| `product_type` | `category.path` joined with ` > ` | — | ≤ 750 |
| `color`, `size`, `size_system`, `gender`, `age_group`, `material`, `pattern` | attribute maps (`variant.attributes.<code>` → value maps) | apparel ✔ (GMC) | value enums for gender/age_group |
| `shipping_weight` | `variant.weight_grams` → `"1.2 kg"` | — | |
| `shipping` | from F17 rates per target country (settings: `include_shipping: true`) | — | |
| `unit_pricing_measure` / `unit_pricing_base_measure` | attribute maps | EU unit-price items | |
| `custom_label_0..4` | none | — | ≤ 100 |
| `multipack`, `is_bundle` | `product_type.kind = bundle` → `is_bundle = yes` | — | |

Taxonomies (Google product taxonomy, Meta categories, Ceneo categories) are loaded as `list_values` results (cached per locale for 7 days) to drive the category mapping editor.

### 9.8 Canonical record schemas (summary)

| Record | Key fields |
|---|---|
| `ProductRecord` | `external_id, sku?, name{locale}, description{locale}, product_type_ref, category_refs[], brand, attributes{code: value \| {locale: value}}, variants[VariantRecord], media[{url, alt?, position}], status, updated_at` |
| `VariantRecord` | `external_id, sku, name?, gtin?, mpn?, attributes{}, weight_grams?, dimensions_mm?, prices?[PriceRecord], updated_at` |
| `PriceRecord` | `sku, channel_ref \| price_list_ref, amount: Money, compare_at?: Money, cost?: Money, min_quantity?, valid_from?, valid_to?` |
| `StockLevelRecord` | `sku, warehouse_ref, quantity (absolute) \| delta, as_of, snapshot_id?, external_event_id?` (F10 §8.15 semantics) |
| `CustomerRecord` | `external_id?, email, first_name, last_name, phone?, company_name?, vat_id?, addresses[Address], groups[], marketing_consent?, updated_at` |
| `OrderRecord` | `id, number, channel_ref, status, created_at, currency, customer: CustomerRecord(subset), billing_address, shipping_address, delivery: {method_ref, pickup_point_id?, price}, lines[{line_id, sku, name, quantity, unit_net, unit_gross, tax_rate, discount_total, total_gross}], discounts[], totals{subtotal, shipping, tax, total}, payments[{method_ref, amount, status, psp_reference}], notes` |
| `MarketplaceOrderRecord` | `OrderRecord` + `external_id, marketplace_buyer_login?, marketplace_fees?: Money, delivery_method_external_id` |
| `OrderStatusRecord` | `order_ref (external_id \| number), status_external, occurred_at` |
| `FulfillmentRecord` | `order_ref, external_id, warehouse_ref, lines[{sku \| line_id, quantity}], carrier, tracking_numbers[], shipped_at` |
| `ReturnRecord` | `external_id, order_ref, lines[{sku, quantity, reason}], status, received_at?` |
| `InvoiceRecord` | `external_id, order_ref, number, kind, issue_date, pdf_url?, total: Money` |

Refs (`*_ref`) are resolved through `integration_mapping` (entity or value) — unresolved → `UNMAPPED_VALUE` record error.

### 9.9 Connector catalog (seed)

Legend: **B** = built-in, **A** = app-based (first-party marketplace app). Priority **P0** = launch (Phase 1), **P1** = next (Phase 2), **P2** = later/demand-driven. Regions: PL, EU, GLOBAL, US.

| Key | Name | Category | Auth | Regions | Key capabilities | Type | Prio |
|---|---|---|---|---|---|---|---|
| `monri` | Monri WebPay | payment | api_key (Monri merchant credentials; scheme **(confirm)**, §9.9.1) | BA (all entities), HR, SI, RO, MK | cards (Visa, Mastercard, Maestro…), card instalments, 3DS in lightbox, Components (embedded fields) / Redirect, tokenization, authorize/capture/void/refund, callbacks; Apple Pay, Google Pay, KEKS Pay, PayCek when enabled on the merchant's Monri account | B | **P0 · MVP** |
| `stripe` | Stripe Payments | payment | api_key (restricted key) + webhook secret | GLOBAL | cards, wallets, BLIK, P24, Klarna via Stripe, 3DS, tokenize, refunds partial, disputes, webhooks | B | P1 · first after MVP |
| `payu` | PayU | payment | api_key (POS id, client id/secret, second key) | PL, EU | BLIK, pay-by-link, cards, installments, refunds, webhooks (notify) | B | P1 (90 §K) |
| `przelewy24` | Przelewy24 | payment | api_key (merchant id, POS id, CRC, API key) | PL | BLIK, pay-by-link, cards, refunds, webhooks | B | P1 (90 §K) |
| `paypal` | PayPal | payment | api_key (client id/secret; adapter obtains client-credentials tokens) | GLOBAL | PayPal wallet, Pay Later, refunds, webhooks | B | P1 |
| `adyen` | Adyen | payment | api_key + HMAC key | GLOBAL | cards, BLIK, iDEAL, Klarna, wallets, capture partial/multiple, tokenize, disputes | B | P1 |
| `klarna` | Klarna Payments | payment | basic | EU, US | BNPL, captures, refunds | B | P1 |
| `mollie` | Mollie | payment | api_key / oauth2 | EU | iDEAL, Bancontact, BLIK, cards, refunds | B | P1 |
| `tpay` / `paynow` | Tpay / Paynow (mBank) | payment | api_key | PL | BLIK, pay-by-link | A | P2 |
| `inpost` | InPost (Paczkomaty lockers + courier) | shipping | api_key (token + organization id) | PL | rates (contract table), lockers search, labels, return labels/codes, tracking webhooks, COD, pickups, manifests | B | P1 (90 §K) |
| `dpd_pl` | DPD Polska | shipping | basic (login, password, FID) | PL | courier, Pickup points, labels, COD, tracking poll, protocols | B | P1 (90 §K) |
| `bh_posta_express` | BH Pošta Express (BHPostExpress) | shipping | api_key (credentials issued after a BHPostExpress service agreement) | BA | courier, contract-table rates, labels, COD, tracking (§9.9.2; capabilities **(confirm)** from the API pack) | B | **P0 (BiH)** |
| `bex_express` | BEX Express | shipping | api_key (API token + client id) | BA | courier, contract-table rates, labels, COD, tracking (§9.9.2) **(confirm)** | B | **P0 (BiH)** |
| `euro_express` | Euro Express | shipping | **(confirm)** | BA | courier, COD; public API not confirmed | B | P1 |
| `x_express` | X Express | shipping | **(confirm)** | BA | courier, COD; public API not confirmed | B | P1 |
| `dhl_pl` | DHL Parcel Polska | shipping | basic | PL | courier, POP points, labels, COD, tracking | B | P1 |
| `dhl_express` | DHL Express | shipping | api_key | GLOBAL | rates, labels, customs, tracking | B | P2 |
| `gls_pl` | GLS Poland | shipping | basic | PL, EU | courier, parcel shops, labels, COD, tracking | B | P1 |
| `poczta_polska` | Poczta Polska (Pocztex / e-Nadawca) | shipping | basic | PL | courier, post office pickup, labels, tracking | B | P1 |
| `orlen_paczka` | ORLEN Paczka | shipping | api_key | PL | pickup points, labels, tracking | A | P2 |
| `ups` | UPS | shipping | api_key (client id/secret; client-credentials tokens) | GLOBAL | rates, labels, access points, customs, tracking | B | P1 |
| `fedex` | FedEx | shipping | api_key (client id/secret; client-credentials tokens) | GLOBAL | rates, labels, customs, tracking | B | P2 |
| `sendcloud` | Sendcloud | shipping | api_key | EU | multi-carrier rates/labels, service points, returns, tracking | B | P1 |
| `shippo` | Shippo | shipping | api_key | US, GLOBAL | multi-carrier rates/labels, tracking webhooks | B | P2 |
| `easypost` | EasyPost | shipping | api_key | US, GLOBAL | multi-carrier rates/labels, tracking webhooks, address verify | B | P2 |
| `shipstation` | ShipStation | shipping / oms | api_key (basic) | US, GLOBAL | order export, shipment import, tracking | A | P2 |
| `furgonetka` / `apaczka` | Furgonetka / Apaczka (PL brokers) | shipping | oauth2 / api_key | PL | multi-carrier labels, points | A | P2 |
| `avalara` | Avalara AvaTax | tax | basic (account id + license key) | US, GLOBAL | calculate, commit, void, refund, exemptions, tax codes | B | P1 |
| `stripe_tax` | Stripe Tax | tax | api_key (shares `stripe` credentials) | GLOBAL | calculate, commit (transactions), refund | B | P1 |
| `taxjar` | TaxJar | tax | api_key | US | calculate, commit, refund, nexus | B | P2 |
| `vies` | EU VIES VAT validation | tax | none | EU | validate_vat_id | B | P1 (90 §K) |
| `fiscal_ba` | Bosnia and Herzegovina fiscalization; `settings.regime` = `srpska` (Republika Srpska, `BA-SRP`, virtual receipt processor) \| `fbih` (Federation, real-time fiscalization) \| `brcko`, defaulted from F05 legal address subdivision | fiscalization | per regime **(confirm)** | BA | fiscalize sale and refund, return verification data + QR for the receipt, status | B | **P0 (BiH): `rs` regime · `fbih`, `brcko` P1 · design pending (90 §B13, §K4)** |
| `amazon_ses` | Amazon SES | email | api_key (access key/secret + region) | GLOBAL | send, batch, domains (DKIM), events via SNS webhooks | B | P0 |
| `smtp` | Generic SMTP | email | basic (+TLS settings) | GLOBAL | send (no events) | B | P0 |
| `postmark` | Postmark | email | api_key (server token) | GLOBAL | send, batch, streams, webhooks, domains | B | P1 |
| `sendgrid` | SendGrid | email | api_key | GLOBAL | send, batch, webhooks, domains, suppressions | B | P1 |
| `mailgun` | Mailgun | email | api_key + region | GLOBAL, EU | send, webhooks, domains, suppressions | B | P1 |
| `twilio_sms` | Twilio (SMS) | sms | basic (account SID + auth token) | GLOBAL | send, alphanumeric sender, delivery webhooks, inbound STOP, lookup | B | P0 |
| `smsapi_pl` | SMSAPI.pl | sms | api_key (OAuth token) | PL | send, delivery reports, sender names | B | P1 |
| `vonage_sms` | Vonage (SMS) | sms | api_key | GLOBAL | send, delivery reports | B | P2 |
| `fcm` | Firebase Cloud Messaging | push | api_key (service-account JSON as secret field) | GLOBAL | android, web, ios (via APNs bridge), topics | B | P1 |
| `apns` | Apple Push Notification service | push | api_key (.p8 token key + key id + team id) | GLOBAL | ios | B | P1 |
| `onesignal` | OneSignal | push | api_key | GLOBAL | ios, android, web, segments by external id | B | P2 |
| `twilio_whatsapp` | WhatsApp via Twilio | whatsapp | basic | GLOBAL | templates, session messages, inbound | B | P2 |
| `meta_whatsapp` | WhatsApp Cloud API (Meta) | whatsapp | api_key (system user token) | GLOBAL | templates, session messages, inbound webhooks | B | P2 |
| `infobip_viber` | Viber Business Messages via Infobip | viber (+ sms) | api_key (API key + base URL) | GLOBAL, EU | text/image/button messages, delivery & seen reports, block events, sender list | B | P1 |
| `vonage_viber` | Viber via Vonage Messages API | viber | api_key (application id + private key) | GLOBAL | text/image/button messages, delivery & seen reports | B | P2 |
| `fakturownia` | Fakturownia | invoicing | api_key (token + account subdomain) | PL | issue, corrections, proforma, PDF, email, KSeF, OSS | B | P1 (90 §K) |
| `infakt` | inFakt | invoicing | api_key | PL | issue, corrections, PDF, KSeF | B | P1 |
| `wfirma` | wFirma | invoicing / accounting | api_key | PL | issue, corrections, PDF, KSeF | B | P1 |
| `xero` | Xero | accounting | oauth2 | GLOBAL | sales documents, payments, credit notes, payouts, accounts | B | P1 |
| `quickbooks` | QuickBooks Online | accounting | oauth2 | US, GLOBAL | sales receipts/invoices, payments, refunds, accounts | B | P2 |
| `baselinker` | BaseLinker | oms | api_key | PL, EU | orders export, status/fulfillment import, stock/price import, products | B | P1 |
| `generic_erp_sftp` | Generic ERP (SFTP + CSV/XML) | erp | basic / certificate (SSH key) | GLOBAL | products/prices/stock import, orders export via files (F23 formats) | B | P1 |
| `subiekt_nexo` / `comarch_optima` | Subiekt nexo / Comarch Optima (PL ERP) | erp | app-specific | PL | products, stock, orders, invoices | A | P2 |
| `allegro` | Allegro | marketplace | oauth2 (platform app, PKCE) | PL, EU (CZ, SK) | offers publish/update/end, category parameters, orders import, fulfillment push, returns | B | P1 |
| `amazon_marketplace` / `ebay` / `empik` | Amazon / eBay / Empik Marketplace | marketplace | oauth2 | GLOBAL / PL | offers, orders | A | P2 |
| `google_merchant_center` | Google Merchant Center | product_feed | oauth2 (Google) + hosted file option | GLOBAL | hosted feed, Merchant API push, item statuses | B | P0 |
| `meta_catalog` | Meta (Facebook/Instagram) Catalog | product_feed | oauth2 (Meta) + hosted file | GLOBAL | hosted feed, batch API, item statuses | B | P1 |
| `ceneo` | Ceneo | product_feed | none (hosted XML) | PL | hosted feed (Ceneo XML) | B | P1 |
| `generic_feed` | Generic CSV/XML feed | product_feed | none | GLOBAL | hosted file, SFTP | B | P1 |
| `ga4` | Google Analytics 4 (Measurement Protocol) | analytics | api_key (measurement id + API secret) | GLOBAL | send_events, validate_events | B | P1 |
| `meta_capi` | Meta Conversions API | analytics | api_key (pixel id + access token) | GLOBAL | send_events, test events | B | P1 |
| `tiktok_events` | TikTok Events API | analytics | api_key | GLOBAL | send_events | B | P2 |
| `segment` | Segment | analytics | api_key (write key) | GLOBAL | send_events (track/identify) | A | P2 |
| `signifyd` | Signifyd | fraud | api_key | GLOBAL | screen, guarantee, feedback, async decisions | B | P2 |
| `stripe_radar` | Stripe Radar (via Stripe) | fraud | shares `stripe` | GLOBAL | risk score read from payment | B | P2 |
| `google_address_validation` | Google Address Validation + Places Autocomplete | address_validation | api_key | GLOBAL | validate, autocomplete, resolve, geocode | B | P1 |
| `loqate` | Loqate | address_validation | api_key | GLOBAL | validate, autocomplete | A | P2 |
| `algolia` | Algolia | search | api_key (app id + admin key) | GLOBAL | F22 engine contract | B | P1 |
| `typesense` | Typesense | search | api_key + host | GLOBAL | F22 engine contract | B | P2 |
| `meilisearch` | Meilisearch | search | api_key + host | GLOBAL | F22 engine contract | B | P2 |
| `contentful` | Contentful | cms | api_key (CMA/CDA tokens) | GLOBAL | entries pull, product references push, webhooks | A | P2 |
| `sanity` | Sanity | cms | api_key (token + project/dataset) | GLOBAL | entries pull, product references push, webhooks | A | P2 |
| `zendesk` | Zendesk | helpdesk | oauth2 | GLOBAL | customer sync, tickets, sidebar app provisioning | A | P2 |
| `gorgias` | Gorgias | helpdesk | basic (email + API key) | GLOBAL | customer sync, tickets, sidebar integration | A | P2 |
| `akeneo` | Akeneo PIM | pim | basic + client id/secret (password grant per Akeneo API) | GLOBAL | attributes, families, categories, products, media | B | P2 |
| `bynder` / `cloudinary_dam` | Bynder / Cloudinary DAM | dam | oauth2 / api_key | GLOBAL | search, import, webhooks | A | P2 |
| `nbp` / `ecb` / `cbbh` | NBP / ECB / Central Bank of BiH exchange rates | exchange_rates | none | PL / EU / BA | get_rates (built into F05 as providers; listed for completeness). BAM is pegged to EUR (1.95583), `cbbh` covers other currencies | B | P0 |
| `openexchangerates` | Open Exchange Rates | exchange_rates | api_key | GLOBAL | get_rates | B | P2 |
| `deepl` | DeepL | machine_translation | api_key | GLOBAL | translate, glossary | B | P1 |
| `google_translate` | Google Cloud Translation | machine_translation | api_key | GLOBAL | translate, glossary | B | P2 |
| `slack` | Slack | chat | oauth2 | GLOBAL | post staff alerts (F05) | B | P1 |
| `ms_teams` | Microsoft Teams | chat | oauth2 | GLOBAL | post staff alerts | A | P2 |

BLIK is a **payment method** offered through PSP connectors (`stripe`, `payu`, `przelewy24`, `adyen`, `mollie`, `tpay`) rather than a separate connector; F16 exposes it via `list_payment_methods` (`type = blik`, `action.type = blik_code` for in-shop BLIK code entry where supported).


#### 9.9.1 Monri connector (MVP)

Decision 2026-12-03 (90 §C14): Monri is the only payment provider built for the MVP; Stripe and the Polish PSPs follow after MVP. Facts below come from Monri's public pages and SDK/plugin READMEs (monri.com, ipg.monri.com, github.com/MonriPayments). Monri's API reference is not public: items marked **(confirm)** must be taken from the developer pack Monri gives contracted merchants before F24.11 starts.

| Topic | Connector behaviour |
|---|---|
| Markets | Monri operates in Bosnia and Herzegovina and several neighbouring countries through local acquiring contracts; for this spec only Bosnia and Herzegovina matters. **In BiH the connector works for merchants registered in any entity (Federation, Republika Srpska, Brčko District)**: it has no entity setting and behaves the same everywhere; the entity only matters for fiscalization, a separate connector (`fiscal_ba`, 90 §K10). Monri supports BAM (and EUR) per merchant account; exact currencies per account **(confirm)**; the connector reports them in `list_methods` and F16 hides the gateway for channels in other currencies |
| Integration mode | **WebPay Components** by default: Monri-hosted card fields inside the checkout page, 3-D Secure in Monri's lightbox, so card data never reaches our servers (PCI SAQ A-EP vs A classification **(confirm)** with Monri and our QSA). **WebPay Redirect** as a per-gateway fallback option (`settings.mode = components\|redirect`). Lightbox mode is not used |
| Methods | `card` (with optional instalments: `data.installments`, ranges per card/bank as Monri returns them **(confirm)**); `apple_pay`, `google_pay`, `keks_pay`, `paycek` only when the merchant has them enabled at Monri (Monri enables new methods through its support), exposed through `list_methods` |
| Flows | Purchase (immediate charge) and authorize → capture; capture, void and refund from staff actions. Partial capture, partial/multiple refunds and refund time limits are capability flags filled from the developer pack **(confirm)**; until confirmed, flags are `false` and F16 offers only full-amount actions |
| Tokenization | Monri tokenizes cards for one-click and subscription use; maps to F16 saved methods (F16.8). Merchant-initiated (off-session) charges **(confirm)** |
| Results | Monri callback to the F24 inbound endpoint plus the shopper's return/success page; the connector checks both status **and** response code (as Monri's own plugins do), verifies the callback's authenticity (digest/signature scheme **(confirm)**), dedupes by order number + transaction id, and polls `fetch_status` for unresolved requests (F16 §8.2). Callback and return can arrive in any order; the F16 inbox lock makes processing idempotent |
| Order number | F16 sends a unique merchant order number per transaction attempt (`txn` id), never reused across retries |
| Test vs live | Separate Monri test environment and credentials **(confirm host)**; non-production environments may only use test credentials (BR-F16-01) |
| Domains | Monri ties a point of sale to a declared web domain ("one domain = one point of sale"; subdomains can share a ShopID, up to five), and 3-D Secure rejects payments from undeclared domains. There is no domain-registration API known **(confirm)**, so `register_wallet_domain` is not implemented: the merchant asks Monri to declare each storefront and checkout domain, and F16/F30 readiness shows the domains in use as a manual checklist |

**Assumed API (F24.11, 2026-12-08).** Monri's developer pack was not available when F24.11 was built. The adapter (`apps/api/src/integrations/connectors/monri.ts`) follows the request shapes of Monri's public SDKs and plugins listed below; each line is **(confirm)** against the developer pack before the first live payment, and only this adapter changes if one differs. Tests run against a fake Monri with these shapes; no test calls Monri.

| Call | Assumed request / answer |
|---|---|
| Hosts | test `https://ipgtest.monri.com`, live `https://ipg.monri.com`; the connection's `mode` picks the host |
| Signing (v2 API) | header `Authorization: WP3-v2 {authenticity_token} {unix_timestamp} {digest}`, `digest = sha512(merchant_key + timestamp + authenticity_token + body)` (body empty for GET). The merchant key never leaves the server; the authenticity token is also given to the browser (Components) |
| Components payment | `POST /v2/payment/new` JSON `{amount (minor units), order_number, currency, transaction_type: purchase\|authorize, order_info, language, scenario: charge, number_of_installments?}` → `{status: "approved", id, client_secret}`; the result is `*_action_required` with `action.type = sdk` and `data = {authenticity_token, client_secret, script_url = {host}/dist/components.js}` |
| Redirect (fallback, `settings.mode = redirect`) | no server call: `*_action_required` with `action.type = redirect`, `url = {host}/v2/form`, POST `fields` incl. `digest = sha512(merchant_key + order_number + amount + currency)` and `success_url_override`/`cancel_url_override` |
| Status | `GET /v2/transaction/{order_number}/status` (signed) → `{payment_result: {order_number, status, response_code, amount, currency, transaction_type, id, masked_pan, cc_type, response_message, created_at}}`; 404 = no payment yet. Used by `process_transaction` (the shopper's Components/redirect result is never trusted), `get_transaction` (status poll) and `test_connection` (probe order) |
| Approved | only `status = approved` **and** `response_code = 0000`; any other final answer is a decline (`failure_code = declined`, `decline_code = response_code`) |
| Capture / refund / void | `POST /transactions/{order_number}/{capture\|refund\|void}.xml`, XML `<transaction>` with `amount` (minor), `currency`, `digest = sha1(merchant_key + order_number + amount + currency)`, `authenticity-token`, `order-number` → XML `<transaction>` with `id`, `status`, `response-code`, `amount`; the operation's `psp_reference` is `{order_number}:{id}` |
| Callback | JSON body of the payment result, header `Authorization: WP3-callback {sha512(merchant_key + raw_body)}`; the callback URL (the gateway's `webhook_url`) is entered in the Monri merchant dashboard (no API). Dedupe id `{order_number}:{id}`; payments are matched by the order number (= `psp_reference` of authorization/charge events), so the callback and the `process` answer for the same payment dedupe in the ledger |
| Mode check | `test_connection` probes the status call on the mode's host; 401 there but accepted by the other host → `MODE_MISMATCH` (F16 `CREDENTIALS_MODE_MISMATCH`), else `AUTH_FAILED` |
| Capabilities | F16 gateway capabilities from the adapter (`MONRI_CAPABILITIES`): authorize, charge, refund, void, tokenization, webhooks, status_polling `true`; partial/multiple capture, partial/multiple refunds, partial void `false` until confirmed; authorization validity 168 h |

#### 9.9.2 BiH couriers: `bh_posta_express`, `bex_express` (F24.12)

Neither carrier publishes its API: BH Pošta hands the BHPostExpress API specification and credentials to merchants with a service agreement (the WooCommerce plugin that uses it names a user identifier, an API key and an endpoint URL), BEX Express on request. Until the packs are in, the adapters are built against §9.6.3 with the HTTP side behind a `CourierApi` port (`apps/api/src/integrations/connectors/bih-couriers.ts`); the deployed port is `pendingCourierApi`, which refuses every call with `UNAVAILABLE` / `provider_code: api_pack_missing`, so no connection can be created and nothing leaves the platform.

| Topic | Rule |
|---|---|
| Services | One courier service each (`express` for BH Pošta Express, `standard` for BEX), COD supported; more services **(confirm)** from the packs |
| Rates | From the connection's contract price table, setting `price_table` `{currency, bands: [{max_weight_grams, amount}], cod_fee?, estimated_days?}` (90 §K6 "manual rates"): each package takes the price of the first band it fits, plus `cod_fee` once when the request carries `cod` (§9.6.3 `get_rates`). F17's callers (live checkout rates F17.8, `shipment_label.quote` F17.10) do not send `cod`: the payment method is not known when delivery is priced, so `cod_fee` is not charged through them until F17 passes `cod` (open gap). No table → no rates (`test_connection` warns `price_table_missing`); a package above the last band → `WEIGHT_LIMIT_EXCEEDED`; destinations outside BA get no rate |
| Labels | PDF only, one document with a page per package, returned as `labels[0]` (`package_index` is zero-based, F17.10); recipient phone required (`ADDRESS_INVALID`, field `recipient.phone`); recipient in BA only; COD in BAM only (`COD_NOT_SUPPORTED`); no insurance (`UNSUPPORTED`) |
| Void | The carrier cancels until pickup; after it the carrier's refusal is passed through (BH Pošta answers code 1026 per the plugin docs) as `VOID_WINDOW_EXPIRED` **(confirm)** |
| Tracking | `tracking.poll`; carrier status codes map to `TrackingStatus` from the packs, unmapped codes are `unknown` **(confirm)**; tracking page URL **(confirm)** |
| Credentials | `bh_posta_express`: `api_key`, `client_id` (the user identifier); an endpoint URL setting is added if the pack confirms it per merchant. `bex_express`: `api_token`, `client_id` **(confirm)** |
| Returns | `labels.return` not offered until the packs describe return shipments |
| Errors | §9.6.1 codes; `message` is a machine reason (`weight_limit_exceeded`, `address_incomplete`, `recipient_phone_required`, `country_not_served`, `cod_currency_not_supported`, `insurance_not_supported`, `label_format_not_supported`, `service_unknown`, `api_pack_missing`), never English text; carrier errors pass `provider_code` and `field` through |
| Dashboard | `price_table` is set through the connection's settings with `integration_connection.update` (API, MCP); the dashboard settings form (§12.2) does not edit object and array settings yet (an F24 dashboard change, left to the integrations screens) |

P0 set (launch; first merchant in Bosnia and Herzegovina, 90 §K): `monri` (**MVP**, the only PSP until M3 ends), `bh_posta_express`, `bex_express`, `fiscal_ba` (after its design pass), `cbbh`/`ecb`, `amazon_ses`, `smtp`, `twilio_sms`, `google_merchant_center`. Moved to P1 on 2026-12-03: `stripe` (first after MVP), `payu`, `przelewy24`, `inpost`, `dpd_pl`, `fakturownia`, `vies`.

### 9.10 App-based connectors

Manifest section (F04 §9.8.1 `integrations`):
```json
"integrations": [
  { "key": "acme_carrier",
    "name": "Acme Courier",
    "category": "shipping",
    "capabilities": ["rates.quote", "labels.purchase", "labels.void", "tracking.poll"],
    "regions": ["PL"],
    "settings_schema": { "type": "object", "properties": { "default_service": { "type": "string" } } },
    "credentials_schema": null,
    "streams": [],
    "mapping_types": [ { "type": "carrier_service", "internal_entity_type": "shipping_method", "external_entity_type": "acme_service" } ],
    "inbound_webhook": { "supported": false } }
]
```
On app install, F24 upserts `integration_definition` (`provider_type = app`, `app_identifier`, global row for marketplace apps, env-scoped row for custom/third-party apps). The app must subscribe its sync endpoint to the corresponding extension points:

| Category | Extension point(s) used for adapter calls |
|---|---|
| payment | F04 `payment.list_gateways`, `payment.gateway_initialize_session`, `payment.transaction_initialize_session`, `payment.transaction_process_session`, `payment.transaction_charge_requested` / `refund_requested` / `cancel_requested`, stored-method & tokenization points |
| tax | F04 `checkout.calculate_taxes`, `order.calculate_taxes` (+ `integration.invoke` for `commit`/`void`/`refund`/`validate_vat_id`) |
| shipping | F04 `shipping.list_methods_for_checkout` (rates at checkout) + `integration.invoke` for labels, points, tracking |
| address_validation | F05 `address.validate` + `integration.invoke` for autocomplete |
| machine_translation | F05 `translation.machine_translate` |
| search | `integration.invoke` (F22 contract methods) |
| all others | `integration.invoke` |

`integration.invoke` request `data`: `{connection_id, definition_key, method, mode, settings, credentials?, input, idempotency_key}`; response: `{output}` or `{error: AdapterError}`; timeouts per method (§9.6). Inbound provider webhooks for app connectors go directly to the app (the platform's inbound URL is not used) unless the app declares `inbound_webhook.supported = true`, in which case F24 receives, verifies (via `integration.invoke` `verify_webhook`) and forwards normalized events.

---
## 10. Events

### 10.1 Emitted (to F04 `domain_event`)

| Event | Trigger | Payload (`data`) | Required permission to subscribe | Consumers |
|---|---|---|---|---|
| `integration.connection.created` | create | Connection (no secrets) | `integrations:read` | W |
| `integration.connection.updated` | update / set_credentials (hint only) | Connection + `changes` | `integrations:read` | W |
| `integration.connection.status_changed` | any status transition | `{connection, from, to, reason}` | `integrations:read` | W, host modules (F16/F17/F19/F22/F05 disable/enable usage), F25 alerts |
| `integration.connection.health_changed` | §8.4 | `{connection_id, definition_key, from, to, message}` | `integrations:read` | W, F05 alert routing (`integration.unhealthy` on `error`) |
| `integration.connection.credentials_expiring` | 30/7/1 days before `credentials_expire_at` | `{connection_id, expires_at, kind: oauth_refresh\|certificate\|api_key}` | `integrations:read` | W, alerts |
| `integration.connection.deleted` | delete | `{connection_id, definition_key, forced, disabled_references[]}` | `integrations:read` | W, host modules |
| `integration.sync_stream.updated` | stream config change | Stream + `changes` | `integrations:read` | W |
| `integration.sync_job.started` | job running | `{job_id, connection_id, stream_key, trigger, mode}` | `integrations:read` | W |
| `integration.sync_job.completed` | succeeded / partially_succeeded | Job counters | `integrations:read` | W |
| `integration.sync_job.failed` | failed | Job + `fatal_error` | `integrations:read` | W, alerts |
| `integration.mapping.conflict_detected` | §8.9 manual_review | `{mapping_id, connection_id, internal_entity_type, internal_id, fields[]}` | `integrations:read` | W, alerts (digest) |
| `integration.feed.published` | feed generated/pushed | `{stream_id, destination, items, skipped, errors, warnings, url?}` | `integrations:read` | W |

High-volume per-record outcomes are **not** events (they are logs).

### 10.2 Consumed

| Event(s) | Use |
|---|---|
| Any event type listed in an enabled stream's `event_types` (e.g. `order.paid`, `order.cancelled`, `order.fulfillment.*`, `customer.*`, `product.*`, `variant.*`, `stock.updated`, `promotion.started/ended`, `order.refunded`, `order.return.*`) | Event-triggered export streams / feed refresh (§8.5) via consumer `integrations` |
| F04 `app.uninstalled`, `app.status_changed` | BR-F24-10 |
| F02 `environment.cloned` | BR-F24-13 |
| F05 `channel.deleted` / `channel.updated` (status) | Remove channel from `channel_ids`; marketplace channel unlinked |
| F03 `subscription.plan_changed` | Re-evaluate `integrations.max_connections`, entitlements (suspend excess with `plan_limit`, newest first) |

---

## 11. Permissions

| Code | Description | Default roles |
|---|---|---|
| `integrations:read` | View catalog, connections (hints only), streams, jobs, mappings, feed previews | Store admin, Catalog manager, Order manager, Marketing manager, Read-only |
| `integrations:write` | Create/configure connections, streams, mappings; enable/disable; health check; feed config | Store admin |
| `integrations:delete` | Delete connections | Store admin |
| `integrations:manage_credentials` | Enter/replace credentials, OAuth (re)authorize, rotate inbound token | Store admin |
| `integrations:run_sync` | Run/cancel/retry sync jobs, reset cursors, pause/resume streams, reprocess inbound events | Store admin, Catalog manager (catalog streams), Order manager (order streams) |
| `integrations:read_logs` | View integration logs & inbound events (PII masked) | Store admin |
| `integrations:read_payloads` | Unmasked PII in logs (also needs `customers:read`) | Store admin |

Host-module permissions still apply to host configuration (e.g. binding a payment connection to a channel requires `payments:write` from F16). Restricting `integrations:run_sync` by stream entity is enforced: running `orders.*` streams requires `orders:read` in addition, `products.*` requires `products:write` for import streams.

---

## 12. Dashboard UI

Location: **Store dashboard → Integrations** (top-level nav item), with sub-pages *Catalog*, *Connections*, *Feeds*, *Activity*. Host modules deep-link here (e.g. F17 Shipping settings "Add carrier" → catalog filtered to `shipping`). Environment badge shown (LIVE/TEST).

### 12.1 Catalog

> **03 C-21:** the catalog and connections list render inside the store dashboard's **Extensions** section (F25 §12.2) next to F04 apps (*Explore* and *Installed*). Category chips are shared with app listings. The F24 screens below keep their layout; only their location and the merged lists change.

- Header: search box ("Search integrations…"), category chips (All, Payments, Shipping, Taxes, Email, SMS, Push, WhatsApp, Viber, ERP & OMS, WMS, Accounting & Invoicing, Marketplaces, Product feeds, Analytics & Ads, Fraud, Address, Search, CMS, Helpdesk, PIM, DAM, Other), region filter (Poland, EU, US, Global), toggles "Built-in only", "Show beta".
- Grid of cards: logo, name, vendor, short description (2 lines), badges (Built-in / App / Beta / Requires Growth plan), regions flags, "Connected (2)" if installed. Sort: Recommended (priority + region match to store country) / Name.
- Card click → **Listing page**: hero (logo, name, vendor, links), description (markdown), capabilities checklist (human names), supported countries/currencies, auth method ("Connect with OAuth" / "API key"), data handled (PII notice), setup guide link, "Connect" button (disabled with tooltip if plan lacks entitlement → "Upgrade to Growth" link to F03; if `allow_multiple_connections = false` and exists → "Already connected").
- Empty search state: "No integrations match. Build your own with an app" + link to F04 Apps docs.

### 12.2 Connect wizard (modal, full-height drawer on mobile)

Step 1 **Name & scope**: Name (prefilled "<Provider>"; required ≤ 100, unique), Mode (radio Test/Live; Live disabled in non-production with tooltip), Channels (multi-select; only if channel-scoped; "All channels" default).

Step 2 **Authenticate** (by `auth_type`):
- *api_key / basic*: form generated from `credentials_schema` (password inputs with show/hide for secret fields, help text and "Where do I find this?" link per field from schema `description`/`x-help-url`), button **Test & continue** → spinner → success panel "Connected to <account name> (<account id>)" or inline error mapped from adapter error (e.g. `AUTH_FAILED` → "The API token was rejected by InPost. Check that it's an organization token with ShipX access.") with "View log" link.
- *oauth2*: explanation of requested scopes, button **Continue to <Provider>** → new window/redirect; on return the wizard resumes with result; errors: "Authorization was cancelled", "This link expired, try again".
- *certificate*: file drop zone (PEM/P12), passphrase input (if P12), parsed details preview (Subject, Issuer, Valid until — red if < 30 days), plus any other credential fields; Test & continue.
- *none*: skipped.

Step 3 **Configure**: settings form generated from `settings_schema` + UI hints (`x-ui-widget`: select, multi-select, address picker (F05/F10 warehouses addresses), channel picker, warehouse picker, toggle, number, textarea, json). Required fields validation messages from schema ("Default sender address is required"). Conditional fields via `x-depends-on`.

Step 4 **Mappings (if required)**: for each required mapping type, compact editor (see §12.5) pre-filled with `default_rules`; "Skip for now" allowed only if no stream is enabled.

Step 5 **Streams (if any)**: list of available streams with toggle, schedule picker (interval select ≥ min / cron advanced), conflict policy select, field ownership quick presets ("<Provider> is source of truth for: stock, price"). Warnings for heavy streams ("Full product import of ~12 000 items will run now").

Step 6 **Done**: summary, "Go to connection", host-module next step suggestion (e.g. "Now add InPost as a delivery method in Shipping → Zones").

### 12.3 Connections list

Datagrid columns: Name (logo), Provider, Category, Status badge (Draft grey / Awaiting authorization blue / Active green / Reauthorization required red / Suspended red / Disabled grey), Health dot (+ message tooltip), Mode (TEST pill), Channels, Last success (relative), Last error (truncated, tooltip), Streams (n enabled, error count), Used by (chips). Filters: category, status, health, provider, channel. Sort: name, last error, last success. Bulk actions: Disable, Enable, Run health check. Row actions: Open, Reauthorize, Disable/Enable, Delete.
Empty state: "No integrations connected yet" + top 6 recommended connectors for the store's country + "Browse catalog".
Top banner when any connection is `reauthorization_required`/`suspended`/health `error`: red callout listing them with "Fix" buttons.

### 12.4 Connection detail

Header: logo, name (inline edit), provider, status badge, health badge, mode pill, account ("Sklep Przykład — 123456"), actions: **Test connection**, **Reauthorize** (OAuth) / **Update credentials**, **Disable/Enable**, overflow (Rotate inbound URL, Debug logging 1 h/24 h, Delete).

Tabs:
1. **Overview**: health timeline (last 24 h checks as colored ticks), success/error rate chart (7 d), latency p95, current alerts, "Used by" table (module, entity, link), capabilities (enabled toggles if overridable), inbound webhook URL (copy; masked token; "Registered at provider ✓" state).
2. **Settings**: schema-driven form (same as wizard step 3), Save with `expected_version`; channels; alert mute (select 1 h / 24 h / 7 d / until unmuted).
3. **Credentials**: hints table (field, value hint, updated at), certificate details & expiry, OAuth scopes & expiry ("Access token renews automatically; authorization valid until …"), buttons "Replace credentials" (opens step 2), "Reauthorize".
4. **Sync** (if streams): table — Stream, Direction icon, Enabled toggle, Trigger(s), Schedule ("every 15 min" / cron description), Last run (status badge, time, counts R/C/U/F), Next run, Actions (Run now ▾ Incremental / Full (confirm), Pause/Resume, Reset cursor (confirm with explanation), Edit). Stream edit drawer: name, triggers, schedule, event types (multi-select with wildcard), filter (F04 DSL visual builder), conflict policy (radio with explanations), field ownership table (field path, owner select: Provider / Platform / Shared), batch size, stream-specific settings form (e.g. F10 inventory: stock sync mode, mastered warehouses, allow platform adjustments).
5. **History**: sync jobs datagrid — Started, Stream, Trigger, Mode, Status, Duration, Read, Created, Updated, Unchanged, Skipped, Failed, Conflicts. Filters: stream, status, trigger, date. Row → job detail page: summary cards, cursor start/end (JSON viewer), error groups table (code, count, sample message, "View records"), failed records list (entity link, external id, error, log link), buttons "Retry failed records", "Cancel" (running).
6. **Mappings** (§12.5).
7. **Logs**: datagrid — Time, Kind, Level, Method, Status code, Duration, Entity, Error code/message. Filters: kind, level, method, job, entity id, correlation id, time. Row → drawer with redacted request/response JSON, copy buttons, "Open related job/entity".
8. **Inbound events** (if supported): Received at, Provider event type, Signature, Status, Attempts; row → payload (masked) & normalized events; "Reprocess".

### 12.5 Mappings editor

- Left rail: mapping types offered by the definition (Entities, Order statuses, Payment methods, Carrier services, Warehouses, Categories, Attributes, Attribute values, Accounts, Tax codes, Channels, Locales…) with completeness indicator ("12/14 mapped", red dot for required incomplete).
- **Value maps** (statuses, methods, warehouses, accounts, tax codes, channels): two-column table — Internal value (label + code) | External value (searchable select populated by `integration_mapping.external_values`, with "Refresh list"), Direction select (Both/Import/Export), Default row toggle; unmapped rows highlighted; "Apply suggested" fills by name similarity (shown as suggestions requiring confirmation). Save validates uniqueness ("Internal value 'unfulfilled' is already mapped for export").
- **Category maps** (feeds/marketplaces): tree of our categories on the left with a taxonomy picker per node (typeahead over provider taxonomy, breadcrumb display); "Inherit from parent" toggle; bulk "Map selected to…".
- **Attribute / parameter maps** (marketplaces/PIM/feeds): table — Our attribute (type icon) | External attribute/parameter (select; required parameters flagged) | Value mapping (button → value map sub-table for dropdown-type attributes) | Transform (optional rule editor).
- **Entity mappings**: datagrid — Internal entity (name, link), External ID (editable), Sync status badge, Last synced, Error; filters: entity type, status, search; bulk: Re-sync, Ignore, Delete mapping; toolbar: **Auto-match** (modal: strategies checklist, dry-run results table with confidence, "Apply N matches"), **Import CSV**, **Export CSV**.
- **Conflicts** sub-tab: list of conflicts with side-by-side field diff (Internal | External), per-field radio choose, "Keep platform"/"Take provider" buttons, bulk resolve.
- **Field maps** (generic connectors): rule editor — Target field, Source (template input with variable autocomplete & live preview against a sample record), Transforms (sortable chips with parameters), Condition (DSL builder), Fallback.

### 12.6 Feeds

Page lists all `product_feed` streams across connections: Name, Destination logo, Channel/Locale/Country, Items (included/skipped), Errors/Warnings, Last generated, URL (copy), Status. "New feed" → choose destination connection → feed editor.

**Feed editor** (full page, 3 panes):
- Left: settings — Name, Destination, Channel, Locale, Target country, Item level (Variant / Product), Delivery (Hosted URL / API push / SFTP), Format (when hosted), Schedule, Include out-of-stock, Skip invalid items, Image preset, UTM params, optional Basic auth for hosted URL.
- Middle: **Field mapping table** — Target attribute (required badge), Source (default shown greyed; "Override" opens rule editor), Coverage % (share of items with a non-empty value, computed on sample), Issues count. Sections: Required, Recommended, Apparel, Optional, Custom labels.
- Right: **Preview** — product/variant search, rendered item fields, validation issues list (severity icon, field, message), "Included / Excluded because: tag no-feed".
- Top: filter builder (which products are included) with live count ("8 412 of 9 030 variants included"), buttons **Validate sample**, **Generate now**, **Save**.
- Destination status tab (API destinations): approved/disapproved/pending counts, top issues with affected item counts and links to items.

### 12.7 Activity

Environment-wide integration activity: recent failed jobs, connections with errors, pending conflicts, credential expiries (next 30 days) — each with deep link; this feeds the F25 home widget "Integrations needing attention".

### 12.8 Org dashboard

Read-only catalog browse (same as §12.1 without Connect) under Organization → Integrations, plus a cross-store table of connections per environment (name, provider, status, health) for org admins with `integrations:read` in those environments.

### 12.9 Validation & messages (examples)

| Situation | Message |
|---|---|
| Schema required field missing | "<Field label> is required." |
| Secret field left empty on update | (no error; keeps current value; placeholder "•••• f29a — leave empty to keep") |
| Test failed AUTH_FAILED | "<Provider> rejected these credentials. <provider message>" |
| MODE_MISMATCH | "These are live credentials but the connection is in test mode (or vice versa)." |
| Plan limit | "Your plan allows 15 integrations. Remove one or upgrade." |
| Delete with references | "This connection is used by: Payments (PL channel), Shipping (InPost). Disable those first or delete anyway (they will be turned off)." |
| Interval below minimum | "The minimum sync interval on your plan is 15 minutes." |
| Required mapping incomplete on enable | "Map all order statuses before enabling Orders export (3 unmapped)." |

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E-01 | Provider returns 200 with an error body | Adapter must map to `PROVIDER_ERROR`; contract tests enforce |
| E-02 | OAuth refresh token rotated but our write fails after provider issued new token | Old refresh token may now be invalid → next refresh `invalid_grant` → reauthorization required; mitigated by writing new tokens before acknowledging and retrying the write 3×; documented risk |
| E-03 | Provider API down during checkout rate quote | Shipping: F04 fail-open (internal methods only); tax: F12 policy; payment: method unavailable |
| E-04 | Provider returns empty product list during full import (outage) | BR-F24-38 delete cap prevents mass deletion; job `partially_succeeded` with warning `SUSPICIOUS_EMPTY_RESULT` |
| E-05 | Same external order imported twice (webhook + poll) | Entity mapping uniqueness + host idempotency key `(con, external_id)` ⇒ second is `unchanged` |
| E-06 | ERP and dashboard both edit a shared field | Conflict policy (§8.9) |
| E-07 | Export to ERP of an order that was edited after export | `order.updated` triggers re-export; adapter `push_orders` must upsert by external id |
| E-08 | Marketplace offer stock oversell (two channels) | Stock buffer setting + event-driven `update_offers` within 60 s debounce; F10 allocation remains source of truth; oversells handled by F18 cancellation flows |
| E-09 | Connection deleted while jobs running | Jobs cancelled at next page boundary; secrets destroyed after job stop (≤ 60 s) |
| E-10 | App implementing a connector is uninstalled | Connection `disabled` (`app_uninstalled`), host modules notified; definitions remain for audit (hidden) |
| E-11 | Definition schema upgrade adds a required setting | Existing connections keep old `definition_version` until edited; banner "Update settings to new version"; adapters must accept both versions for 90 days |
| E-12 | Inbound webhook arrives for deleted connection | 404; provider eventually stops; deregistration attempted on delete |
| E-13 | Inbound burst (10 000 tracking updates) | Persist-then-process; per-connection processing concurrency 10; backpressure via queue |
| E-14 | Clock skew between provider `updated_at` and ours | `newest_wins` uses provider timestamps for external side and our `updated_at`; ties → `platform_wins` |
| E-15 | Feed item price differs from storefront due to customer-specific price lists | Feeds always use public channel price (no customer context) — documented |
| E-16 | Certificate expires | Status `reauthorization_required` at expiry, alerts at 30/7/1 days |
| E-17 | Non-production env clone carries live credentials | Never — credentials not cloned (BR-F24-13) |
| E-18 | Provider rate limit shared across multiple connections of same account | `rate_limit.per = account` → throttle keyed by `external_account_id` |
| E-19 | Large PDF label (> 10 MB) | Adapter returns URL form; platform downloads with 30 s timeout into F09 |
| E-20 | Provider requires IP allowlisting of our egress | Listing shows region egress IPs (F04 `ips.json`) in setup guide |
| E-21 | Unmapped status arrives on import | Record error `UNMAPPED_VALUE` (or default row) + mapping editor highlights new external value discovered (`external_values` cache refresh) |
| E-22 | KSeF rejects an invoice after provider accepted it | Provider webhook/poll updates `ksef.status = rejected`; F18 invoice marked `failed` with errors; alert |

---

## 14. Non-functional

| Item | Target |
|---|---|
| Adapter call overhead (excl. provider) | p95 < 15 ms |
| Inbound webhook acknowledgement | p95 < 300 ms, max 2 s |
| Event → export job start | p95 < debounce + 10 s |
| Health check fleet | ≤ 1 check / connection / 60 s max; default 15 min |
| Sync throughput | ≥ 200 records/s per job for imports through host bulk operations (provider permitting) |
| Feed generation | 100 000 items < 10 min; hosted file served from CDN |
| Log retention (`integrations.log_retention_days`) | Free 3, Starter 7, Growth 14, Scale 30, Enterprise 90 days |
| Sync job retention | 90 days (latest 20 per stream kept) |
| Inbound events retention | 30 days (raw body 7 days) |
| Max connections | plan (BR-F24-09) |
| Max streams per connection | 30 |
| Max mappings per connection | 1 000 000 entity rows; 5 000 value rows |
| Feed max items | `feeds.max_items`: Starter 10 k, Growth 100 k, Scale 1 M |
| Security | Secrets in KMS-backed store; per-environment encryption context; outbound calls via region egress proxies with SSRF guard (F04 BR-F04-74 rules) except provider hosts listed in definition `allowed_hosts`; TLS 1.2+; certificate pinning not used; all credential changes audited (F02) |
| Isolation | Adapter workers run with per-call deadlines and memory caps; app-based adapters are remote (no third-party code executes in platform) |
| Observability | Spans per adapter call with `connection_id`, `definition_key`, `method`, outcome; metrics: calls by outcome, latency, health states, job durations, queue depth |

---

## 15. Acceptance criteria

- **AC-F24-01** Given the catalog, When filtering category `shipping` and region `PL`, Then InPost, DPD Polska, DHL Parcel Polska, GLS Poland and Poczta Polska are listed with Built-in badges.
- **AC-F24-02** Given an InPost connection created with a valid token, When the wizard tests it, Then status becomes `active`, `external_account_name` is shown, and `credentials_hint.api_token` shows only the last 4 chars; no API returns the full token.
- **AC-F24-03** Given invalid credentials, When testing, Then the connection stays `draft` and the UI shows the adapter `AUTH_FAILED` message; an `integration_log(kind=credential_test, level=error)` row exists.
- **AC-F24-04** Given an Allegro OAuth connection, When the callback arrives with a valid state, Then tokens are stored in the secret store, `oauth_access_expires_at` set, status `active`; When the state is reused, Then the callback fails and nothing changes.
- **AC-F24-05** Given an active OAuth connection whose refresh returns `invalid_grant`, Then status becomes `reauthorization_required`, streams pause, a critical staff notification is sent, and host calls fail with `INTEGRATION_REAUTH_REQUIRED`.
- **AC-F24-06** Given reauthorization with the same provider account, Then mappings and cursors are preserved; with a different account, Then the user must confirm and entity mappings/cursors are cleared.
- **AC-F24-07** Given a staging environment, When creating a Monri connection with mode `live`, Then `INVALID` (`live_mode_not_allowed_in_non_production`).
- **AC-F24-08** Given health checks failing 3 times in a row, Then `health_status = error`, `integration.connection.health_changed` emitted, and an `integration.unhealthy` alert sent at most once per 6 h.
- **AC-F24-09** Given a stock import stream every 15 min with cursor, When a page fails mid-way with a fatal error, Then the cursor remains at the last fully committed page and the next run resumes from it.
- **AC-F24-10** Given an ERP stream `orders.export` triggered on `order.paid` filtered to channel pl, When a pl order is paid, Then a records job exports it within debounce + 10 s and an entity mapping (order ↔ ERP id) is stored; a de order is not exported.
- **AC-F24-11** Given an import updated a product's price (actor system/connection), Then the `products.export` stream of the same connection does not re-export it (loop prevention).
- **AC-F24-12** Given field ownership `{price: external}`, When staff opens the variant price field, Then it is read-only with "Managed by <connection>"; an import never overwrites a `platform`-owned field.
- **AC-F24-13** Given conflict policy `manual_review` and both sides changed `name`, Then the mapping is `conflict`, `integration.mapping.conflict_detected` is emitted, and resolving with "Take provider" applies the provider value.
- **AC-F24-14** Given required status mappings incomplete, When enabling `orders.export`, Then `MAPPING_INCOMPLETE` lists unmapped values.
- **AC-F24-15** Given a full PIM import returning 0 products while 5 000 are mapped and `allow_deletes = true`, Then no more than 10 % are deleted and the job warns `SUSPICIOUS_EMPTY_RESULT`.
- **AC-F24-16** Given an inbound webhook with invalid signature, Then HTTP 401, status `rejected`, no processing; with a duplicate event id, Then HTTP 200 and status `duplicate`.
- **AC-F24-17** Given a GMC feed for channel pl with filter excluding tag `no-feed`, When previewing a tagged product, Then `included = false` with reason; When generating, Then a hosted XML file is available at the feed URL with only included valid items and `integration.feed.published` is emitted.
- **AC-F24-18** Given a feed item without GTIN and without MPN, Then `identifier_exists = false` is set and a warning (not error) is reported.
- **AC-F24-19** Given a connection referenced by a payment gateway config, When deleting without `force`, Then `DEPENDENCY` lists the reference; with `force`, Then the gateway config is disabled and `integration.connection.deleted` emitted.
- **AC-F24-20** Given an app manifest declaring an `integrations` entry of category `shipping`, When installed, Then an `integration_definition` with `provider_type = app` appears in the env catalog and adapter calls route via `integration.invoke` to the app.
- **AC-F24-21** Given an `RATE_LIMITED` adapter error with `retry_after_s = 30`, Then the job waits ≥ 30 s before the next call and the connection throttle halves temporarily.
- **AC-F24-22** Given a log entry for a request containing `"api_key"`, Then the stored request shows `[REDACTED]`; emails in responses are masked for users without `integrations:read_payloads`.
- **AC-F24-23** Given `address.autocomplete` on the Storefront with no address connection, Then `{suggestions: []}` (no error); with Google Address Validation connected, Then ≤ 5 suggestions are returned and `address.resolve` returns an Address VO with `validation_status = valid`.
- **AC-F24-24** Given environment clone, Then cloned connections are `draft` without credentials, value mappings are copied, entity mappings and cursors are not.
- **AC-F24-25** Given Fakturownia connected and invoicing on `order.paid` (F18 setting), When an order is paid, Then `issue_invoice` is called once (idempotency key = order id + kind) and the returned number/PDF are attached to the order (F18).
- **AC-F24-26** Given a certificate expiring in 7 days, Then `integration.connection.credentials_expiring` is emitted and a warning alert sent.
- **AC-F24-27** Given the plan limit of 15 connections reached, When creating another, Then `PLAN_LIMIT_EXCEEDED`.
- **AC-F24-28** Given an MCP session, Then `integration_connection_set_credentials` is not available as a tool and `integration_connection_connect_link` returns a dashboard URL.

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F24.1** Definitions catalog | `integration_definition` table, seed loader (YAML/JSON in repo), category & capability registries, list/get ops, catalog UI (§12.1 read-only) | F04.1 | Catalog browsable; AC-F24-01 |
| **F24.2** Connections & credentials | `integration_connection`, secret store integration, create/update/set_credentials/test/enable/disable/delete/restore, schema validation, mode rules, plan limits, connect wizard (api_key/basic/none/certificate) | F24.1, F02, F03 | AC-F24-02, 03, 07, 19, 27 |
| **F24.3** OAuth connector auth | authorize_start/callback, platform OAuth app registry, refresh scheduler, reauthorization flow | F24.2 | AC-F24-04, 05, 06 |
| **F24.4** Adapter runtime | `IntegrationService.invoke`, common contract, error taxonomy, outbound throttle, retries, logging (`integration_log`) with redaction, health computation & checks, alerts | F24.2, F04 redaction | AC-F24-08, 21, 22 |
| **F24.5** Inbound webhooks | `integration_inbound_event`, endpoint, verification, dedupe, routing registry, reprocess, auto-registration | F24.4 | AC-F24-16 |
| **F24.6** Sync engine | `integration_sync_stream` (NEW), `integration_sync_job`, scheduler, event consumer `integrations`, import/export runners, cursors, retries, loop prevention, delete caps, job UI (§12.4 Sync/History) | F24.4, F04.8 | AC-F24-09, 10, 11, 15 |
| **F24.7** Mappings | `integration_mapping`, value/entity/category/attribute maps, auto-match, conflicts, field locks API, mappings editor UI, CSV via F23 | F24.6 | AC-F24-12, 13, 14 |
| **F24.8** App-based connectors | Manifest `integrations` handling, env-scoped definitions, `integration.invoke` extension point wiring, category → extension-point routing | F24.4, F04.20, F04.11 | AC-F24-20 |
| **F24.9** Feed engine | Feed stream settings, field rules & transforms (Liquid subset), destination specs (GMC, Meta, Ceneo, generic), validation, hosted files (F09 + CDN), feed editor UI | F24.7, F07, F09, F10, F13 | AC-F24-17, 18 |
| **F24.10** Storefront address ops & address adapters | `address.autocomplete/resolve`, `address.validate` binding, Google Address Validation connector | F24.4, F05 | AC-F24-23 |
| **F24.11** MVP payment connector | `monri` adapter + inbound callbacks (§9.9.1); built together with F16.4. `stripe`, `payu`, `przelewy24` follow after MVP as F16.12 slices (M5 T5-D) | F24.5, F16 core | F16 acceptance (AC-F16-25, 26) with the Monri test environment |
| **F24.12** P0 shipping connectors (BiH) | `bh_posta_express`, `bex_express` adapters (rates or contract tables, labels, COD, returns, tracking). Built against §9.9.2 with the carrier API pending the API packs; returns wait for them too. `inpost`, `dpd_pl` move to F24.17 (P1) | F24.5, F17 core | F17 acceptance with the carriers' test accounts |
| **F24.13** P0 messaging connectors | `amazon_ses`, `smtp`, `twilio_sms` | F24.5, F19 core | F19 send/event tests |
| **F24.14** P0 fiscalization (BiH) | `fiscal_ba` **Republika Srpska regime** per the design pass of 90 §B13/§K4 (FBiH and Brčko regimes as later slices in F24.17) (F18 trigger on payment and refund, receipt verification data on the order). `fakturownia` (incl. KSeF) and `vies` move to F24.17 (P1); AC-F24-25 applies there | F24.4, F18, F12, design pass | Acceptance criteria written in the design pass |
| **F24.15** P0 feed connector | `google_merchant_center` (hosted + Merchant API push + statuses) | F24.9 | GMC sandbox accepts feed |
| **F24.16** Environment clone & lifecycle hooks | BR-F24-13, app uninstall handling, plan downgrade suspension | F24.2, F02 | AC-F24-24 |
| **F24.17** P1 connectors (batch per category; each connector = 1 slice) | Remaining P1 rows of §9.9 | respective host modules | Contract test suite per category passes |
| **F24.18** Contract test kit | Per-category conformance suites + provider mocks, used by built-in and app connector authors (published as SDK) | F24.4 | Each connector CI runs suite |

---

### 16.1 Implementation notes (F24.1, F24.2, F24.4)

Where the first slices differ from, or settle, the text above:

1. **`integration_definition` has no RLS.** It is a global catalog (G) with an optional `environment_id` for custom-app rows, so it is readable by the app role like other reference tables; the per-environment visibility (`environment_id IS NULL OR = current`) is applied in the list/get operations. It is loaded from `apps/api/src/integrations/definitions/*.json` at API boot by `seedIntegrationDefinitions` (upsert by `key`, cross-env reason `integration_definition_seed`); an edit of a JSON file ships with the release. `sort` is the catalog priority rank times 1000 plus the position in the file.
2. **`integration_log` is not partitioned yet.** It is an ordinary table with the `(connection_id, created_at desc)` index and RLS; daily partitions and the retention purge arrive with the retention job (F04.9 pattern) in a follow-up. `integration_log.id` is therefore a plain `uuidv7` primary key.
3. **Extra `integration_connection` columns**: `health_state` (jsonb: the last 10 health checks and the 15-minute call buckets of §8.4), `auth_failure_since` (BR-F24-25: suspension after at least 5 `AUTH_FAILED` over 10 minutes) and `debug_logging_until` (§5.5 debug logging, at most 24 h; `set_debug_logging`). None is returned by the API except the debug deadline.
4. **Credentials.** `credentials_ref` holds the sealed credential blob (`{ fields, certificate? }`) produced by the secret vault (AES-256-GCM, the key of `INTEGRATION_SECRET_KEY`) until F01/F04 ship the secret store; the port is `SecretVault` so the swap is local. Only `credentials_hint` (last 4 characters, or the certificate subject and expiry) leaves the server. PKCS#12 certificates are validated by loading them into a TLS context only: subject and expiry are read from PEM certificates.
5. **Connect flow (§8.2)**: after `create` with credentials, `set_credentials`, `enable` and `retry`, the runtime calls `test_connection` (logged as `credential_test`). A failed test leaves a new connection in `draft` with the error, and keeps an `active` connection's previous credentials. A returned `account.environment` that disagrees with the connection mode yields `MODE_MISMATCH`.
6. **Mode rules (BR-F24-11, BR-F24-12)**: in a non-production environment a connector with `supports_test_mode` is always created in `test` (an explicit `live` is `INVALID`, reason `live_mode_not_allowed_in_non_production`); a payment connector without a test mode is `UNSUPPORTED_IN_ENVIRONMENT`.
7. **Plan limit and entitlements** use the F03 `Entitlements` port (`integrations.max_connections`, `integrations.erp`, a definition's `required_entitlement`); the stub allows everything until F03 lands. `ConnectionReferences` (the host modules that reference a connection, for delete `DEPENDENCY` and `force`) and `IntegrationAlertSink` (F05 staff alert) are ports with no-op defaults for the same reason (91 rule 3).
8. **Redaction** moved from `apps/api/src/redact.ts` to `@commerce/contracts` (`redactSecrets`, `REDACTED`) so the runtime and the API share one implementation; the API path re-exports it. Adapter inputs and outputs are redacted by key name, by the definition's secret credential fields and by the credential values themselves before they are stored. Logged personal data (emails, name and address fields) is masked on read unless the caller holds `integrations:read_payloads` and `customers:read` (AC-F24-22).
9. **Deleting** destroys `credentials_ref`, the inbound secret and token hash at once and soft-deletes the row; `restore` within 30 days returns it to `draft` (credentials must be entered again) and fails with `GONE` afterwards.
10. **Health scan**: the worker schedules `integrations.health_scan` every minute; the API processes it and runs the provider `health_check` of active connections whose `health_check.interval_seconds` (default 900) elapsed. Connections whose adapter has no `health_check` fall back to the call-outcome window of §8.4.
11. **Monri**: no Monri adapter existed when this slice was built; the catalog row (`monri`) and the runtime are ready for the F16 adapter to register through `AdapterRegistry.register('monri', adapter)`.

### 16.2 Implementation notes (F24.13 messaging connectors)

1. **`amazon_ses`** uses the SES v2 HTTP API signed with AWS Signature Version 4 on `node:crypto` (no AWS SDK). `send_email` sends raw MIME (`Content.Raw`), so `headers` (List-Unsubscribe …) and attachments pass unchanged; Bcc recipients go only into `Destination`. Our `msg_…` travels as the SES message tag `message_id` and comes back in events. `create_domain` creates an Easy DKIM identity (on "already exists" it reads it) and returns the three DKIM CNAMEs; a custom MAIL FROM (return path) is not configured yet. `test_connection` reports an account still in the SES sandbox as `environment: sandbox` with warning `ses_sandbox`.
2. **SES events** arrive through SNS: `verify_webhook` checks the SNS message signature (versions 1 and 2) against the signing certificate, accepted only from `https://sns.<region>.amazonaws.com/…pem`; `parse_webhook` normalizes Bounce (Permanent → `hard`, Transient/Undetermined → `soft`, Suppressed / OnAccountSuppressionList → `provider_global`), Complaint, Delivery, DeliveryDelay (`message.deferred`), Open, Click and Reject (`message.dropped`), one event per recipient; a `SubscriptionConfirmation` returns no events and its `subscribe_url`.
3. **`smtp`** sends over nodemailer's SMTP transport (04 §9): security `tls` → implicit TLS (`secure`), `starttls` → STARTTLS required (`requireTLS`, never skipped), `none` → plain (`ignoreTLS`); AUTH when a username is set (nodemailer picks the first advertised method, PLAIN or LOGIN). The message is the raw MIME from the same builder as SES (`raw`) with an explicit envelope, so custom headers and attachments pass unchanged and Bcc recipients are only in the envelope; nodemailer does the dot-stuffing. `test_connection` and `health_check` run `transporter.verify()` (connect, TLS, AUTH, QUIT). Errors map from nodemailer's `responseCode`/`code`/`command`: `EAUTH` or 535/534/530 → `AUTH_FAILED`; 4xx → `UNAVAILABLE` (retryable); 5xx at RCPT (`EENVELOPE`, all recipients refused) → `RECIPIENT_INVALID`, other 5xx → `CONTENT_REJECTED`; no reply code (connection, TLS, timeout) → `UNAVAILABLE` (retryable). A recipient refused while others were accepted does not fail the send (the message went out; a retry would duplicate it). `provider_message_id` is the generated `Message-ID`.
4. **`twilio_sms`** uses the Messages API (sender id, number or `messaging_service_id`), Lookup v2 (`line_type_intelligence`) and the account resource for `test_connection`/`health_check` (a Trial account is `sandbox`). `send_sms` takes `status_callback_url` (the URL F24.5 assigns) instead of `callback: bool`. Twilio error codes map 21211/21614 → `RECIPIENT_INVALID`, 21610 → `OPTED_OUT`, 21408/21612 → `COUNTRY_BLOCKED`, 21212/21606/21659 → `SENDER_NOT_ALLOWED`. `verify_webhook` checks `X-Twilio-Signature` (HMAC-SHA1 of the full URL plus sorted form fields), so the webhook input carries `url` besides `headers` and `raw_body_base64`. `parse_webhook` returns `message.delivered|failed|undelivered` (with `ErrorCode`) and `sms.inbound` with keyword `STOP` (STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT), `START` (START, YES, UNSTOP) or `HELP` (HELP, INFO).
5. The normalized event of `parse_webhook` (`MessagingEventSchema`, `apps/api/src/integrations/messaging-contract.ts`) adds `message_id` when the provider echoes it. Nothing calls `parse_webhook` yet: the inbound endpoint is F24.5 and the consumer that writes `message_event` is F19.11.

## 17. Open questions

1. **NEW tables** (add to registry F24): `integration_sync_stream` (E, prefix `iss`), `integration_inbound_event` (E, partitioned). Proposed prefixes for existing tables that need addressable IDs: `integration_sync_job` → `isj`, `integration_log` → `ilg`.
2. **Scope deviation**: `integration_definition` is G in the registry; custom-app connector definitions require optional `environment_id` (G/E). Accept?
3. **Category list**: registry lists payment, shipping, tax, email, sms, push, erp, accounting, marketplace/feed, analytics, search, cms, helpdesk, fraud, address_validation, pim, wms. We add `whatsapp`, `viber`, `oms`, `invoicing`, `product_feed` (split from marketplace), `dam`, `exchange_rates`, `machine_translation` (both requested by F05 Q3), `chat` (Slack alerts, F05). Confirm.
4. **Actor type for integration writes**: we use `{type: system, id: connection_id}`; 01 §8 could add an `integration` actor type for clearer audit/analytics. Decide.
5. **F12 tax provider binding**: F12 `channel_tax_config.tax_app_id` references an app; built-in tax connectors (Avalara, Stripe Tax) are connections, not apps. Propose F12 add `tax_connection_id → integration_connection.id` (mutually exclusive with `tax_app_id`).
6. **F18 order origin**: marketplace-imported orders — use `origin = import` + `channel_id` of marketplace channel, or add `origin = marketplace`? We assume `import` + metadata `{marketplace: "allegro", external_id}`.
7. **F16/F17 host tables** (`payment_gateway_config`, `carrier_account`) must carry `integration_connection_id` (FK) — assumed per registry note "→ F24 integration_connection"; F19 `messaging_channel_config` likewise.
8. **Metering**: are adapter calls of built-in connectors metered (F03 `api_calls`)? We propose: no metering of outbound provider calls; import writes into host ops metered as `api_calls` except integration-internal ops (BR-F24-36).
9. **Built-in vs app for P2 connectors**: we marked several P2 as first-party apps (`A`) to keep the core smaller (CMS, helpdesk, DAM, PL ERPs). Confirm the split.
10. **Feed sale_price source**: feeds use catalogue promotions only (no vouchers/customer-specific prices). Confirm with F13.
11. **KSeF**: we rely on invoicing providers (Fakturownia/inFakt/wFirma) for KSeF submission rather than a direct KSeF connector. Confirm for the Polish market timeline.
