# F23 — Import, Export & Bulk Operations

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-07, C-20, C-22**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 6 (Ops) · **Dashboard:** Store · **Owner tables:** `import_job`, `import_job_error`, `import_mapping_template`, `export_job`, `bulk_operation`, `bulk_operation_item` (+ NEW: `export_schedule`)
> Follows `01-conventions.md` (normative) and `02-entity-registry.md` (normative). Section order per 01 §16.

---

## 1. Summary

### 1.1 Purpose

F23 is the platform's data-movement layer for merchants and agents:

1. **Import framework** — upload CSV / TSV / XLSX / JSON / JSONL / XLIFF (or a ZIP of a sheet + images), auto-detect encoding/delimiter/header, map columns (auto-match + saved templates + value transforms), dry-run validation with row-level errors, modes `create` / `update` / `upsert`, match keys (`id`, `external_reference`, `sku`, `slug`, `email`, `code`, `path`), chunked execution with progress, partial success, cancel, downloadable error report, and **undo** (time-limited).
2. **Entity importers** with exact column formats: products + variants (one row per variant), categories, collections, brands, customers (+ addresses, consents), inventory levels, price lists, voucher codes, gift cards, loyalty balances, redirects, translations (CSV & XLIFF).
3. **Migration importers** for Shopify, WooCommerce, Magento 2 and Saleor (CSV formats and API pulls), with channel/locale/warehouse mapping, ordered multi-entity runs, and legacy-URL redirect generation.
4. **Exports** for every exportable list entity, honoring the list's filter/search, with field selection, CSV / XLSX / JSON / JSONL / XLIFF, async generation to a private F09 asset with an expiring link, and **scheduled exports** to SFTP / S3-compatible / GCS / Azure / email / webhook.
5. **Bulk operations framework** (`bulk_operation`) — previewed, permission-checked, rate-limited, cancellable, auditable mass mutations with per-item results and an undo snapshot: price changes, publish/unpublish per channel, category/collection/tag/brand assignment, attribute values, product type change with mapping, archive/delete, stock adjustments, customer group assignment, voucher code generation, media and content bulk actions.
6. **Job center** UI showing all imports, exports and bulk operations.

### 1.2 In scope
All of the above, Admin API + MCP tools, dashboard screens, contracts that owning modules implement (importer/exporter/bulk handlers).

### 1.3 Out of scope (v1)
- Continuous two-way sync with ERPs/PIMs (F24 connectors use F23 primitives but own scheduling/mapping of external systems).
- Order import as a general-purpose API (only historic order import inside migration, delegated to F18 `order.import`).
- Spreadsheet-style in-grid editing of thousands of rows (dashboard datagrid edits ≤ 100 rows use sync bulk endpoints).
- Formula evaluation in XLSX (cached values are read; formulas without cached values → error).
- Importing reviews and wishlists (90-gaps; can be added as importers later via the handler contract).

---

## 2. Dependencies

### 2.1 Requires

| Module | What F23 needs |
|---|---|
| F02 | RBAC (per-item permission checks, channel restrictions), audit log, environment |
| F03 | Entitlements: `imports.max_rows`, `imports.max_concurrent`, `bulk.max_concurrent`, `exports.max_concurrent`, `exports.scheduled_max`; usage metering of processed rows (optional meter `data_rows_processed`) |
| F04 | Event bus, API, MCP, scheduler (scheduled exports, undo expiry), webhooks (webhook destination), apps |
| F05 | Channels (slug → id), locales, currencies, store timezone (date parsing, schedules) |
| F09 | Private file storage: uploaded import files and export results are F09 assets in system folders `System/Imports` and `System/Exports`; signed URLs; URL import of product media; ZIP extraction |
| F24 | Connections for migration APIs (Shopify, WooCommerce, Magento, Saleor) and optionally SFTP/S3 destinations |
| Owning modules (F06, F07, F08, F10, F12, F13, F14, F19, F20, F21, F18) | Implement the **handler contracts** (§8.1) for their entities: field catalog, parse/validate/apply, snapshot/undo, export reader |

### 2.2 Consumed by
| Module | Usage |
|---|---|
| All list screens (F25) | "Export" and bulk-action menus launch F23 jobs; selections > 100 items run as bulk operations |
| F09 / F21 / F14 / F13 | Bulk actions for assets, pages/redirects, customers, voucher code generation |
| F24 | Connectors reuse import pipeline (mapping + upsert) and scheduled export destinations |
| F04 MCP | Agentic tools (`catalog_bulk_update_prices`, imports from URLs) |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Import job** | One run of an importer over one source (file or API pull) — `import_job`. Goes through analyze → map → validate (dry run) → commit. |
| **Importer** | Entity-specific handler (products, customers, …) registered with F23; defines columns, match keys, grouping, validation and apply logic. |
| **Source format** | Native F23 format of an importer (§8.5) or a migration format (Shopify CSV, Woo CSV, Magento CSV, Saleor CSV/API) translated to the native format by a **source adapter**. |
| **Column mapping** | Map of source column → target field (+ transform). Saved as **mapping template** (`import_mapping_template`), auto-suggested by header signature. |
| **Target field** | Canonical field key of the importer (e.g. `name`, `price:pl`, `attribute:color`, `name@de`). |
| **Match key** | Field used to find existing records in `update`/`upsert` (`id`, `external_reference`, `sku`, `slug`, `email`, `code`, `path`). |
| **Mode** | `create` (fail rows matching existing), `update` (fail rows not matching), `upsert` (create or update). |
| **Entity group** | Rows applied together atomically (e.g. all variant rows of one product). |
| **Dry run** | Full validation without writes; produces counts (would create/update/skip/error), row errors and sample diffs. |
| **Commit** | Execution phase; implemented as a `bulk_operation` (`operation_type = import.<entity>`) so per-item results and undo are shared. |
| **Error policy** | `skip_row` (partial success), `abort_on_first_error`, `abort_above_threshold` (error rate > N %). |
| **Empty-cell behavior** | `ignore` (empty = leave unchanged) or `clear` (empty = set null/empty). The token `__clear__` always clears a field regardless. |
| **Export job** | One run producing a file from a list query (`export_job`). |
| **Export schedule** | Recurring export with destination (`export_schedule`, NEW). |
| **Bulk operation** | Async mass mutation with selector (ids or frozen filter), params, preview, items, undo snapshot (`bulk_operation`, `bulk_operation_item`). |
| **Selector freeze** | At start, a filter selector is resolved into a fixed list of entity IDs (items); later data changes don't change the set. |
| **Undo snapshot** | Per item `before` values of changed fields + entity version after the change; undo restores if the entity has not changed since (else conflict). |
| **Handler contract** | Interface owning modules implement so F23 can operate on their entities without owning their tables. |

---

## 4. User stories

### 4.1 Merchant admin / catalog manager
- **US-F23-01** I download a template CSV for products that already includes my channels' price columns, warehouses' stock columns and my attributes, fill it, upload, and see exactly which rows would fail before anything is written.
- **US-F23-02** I upload a supplier's XLSX whose headers are in Polish with `;`-separated values and decimal commas; the system detects encoding (Windows-1250), delimiter and decimal separator, and I map columns once and save the mapping as a template for next month.
- **US-F23-03** I update prices for 12 000 variants by SKU with a two-column file (`sku`, `price:pl`), leaving everything else untouched.
- **US-F23-04** After an import changed the wrong prices, I click **Undo** within 7 days and all prices revert, except items edited since (listed as conflicts).
- **US-F23-05** I select 3 400 products in a filtered list and apply "−15 % in PL, round to .99, set compare-at to old price, never below cost"; I preview affected count and sample before/after first.
- **US-F23-06** I publish 500 products to the DE channel from Friday 06:00 in one bulk action.
- **US-F23-07** I change product type of 200 products from "Shirt" to "Shirt v2" mapping old attributes to new ones.
- **US-F23-08** I export all active products with variants, prices for PL/DE, stock per warehouse and Polish translations to XLSX, edit offline, and re-import the same file.
- **US-F23-09** I schedule a nightly inventory export (changed rows only) to my warehouse partner's SFTP.

### 4.2 Marketer
- **US-F23-20** I generate 50 000 unique single-use codes `BF26-####-????` for a voucher and download them as CSV for a print partner.
- **US-F23-21** I import a customer list from a trade show with consent source and timestamp, assigning them to group "Trade show 2026" — without sending any emails.

### 4.3 Migration
- **US-F23-30** I migrate from Shopify by connecting my store (API) or uploading Shopify's product/customer CSV exports; products with options become variants with variant-selection attributes; images are downloaded; old `/products/{handle}` URLs redirect to new URLs.
- **US-F23-31** I migrate from WooCommerce (variable products, variations, categories with `>` paths, sale prices) and Magento 2 (configurable products, store views → locales, websites → channels).
- **US-F23-32** I migrate from Saleor via API keeping attributes, product types, rich-text descriptions, channels and translations 1:1.

### 4.4 Support agent
- **US-F23-40** I bulk-assign 120 customers to the "VIP" group from a filtered customer list.

### 4.5 Developer
- **US-F23-50** I create an import via API by uploading a file to an F09 upload session and calling `import_job.create` + `import_job.commit` with a stored mapping template; I poll or receive `import_job.completed`.
- **US-F23-51** I run a bulk operation via API with a filter selector and receive per-item results via `bulk_operation.items`.

### 4.6 AI agent via MCP
- **US-F23-60** An agent prepares a price change, calls `bulk_operation_preview`, shows the user the sample, and only after confirmation calls `bulk_operation_start` — the operation runs with the user's permissions and can be undone.

---

## 5. Data model

All tables environment-scoped (**E**); `environment_id` leads every index. "＋ standard columns" per 01 §4.

### 5.1 `import_job` (prefix `imp`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `entity_type` | enum(products\|categories\|collections\|brands\|customers\|inventory\|price_lists\|voucher_codes\|gift_cards\|loyalty_balances\|redirects\|translations\|pages\|menus\|assets_metadata\|historic_orders) | N | | | Importer key |
| `source_format` | enum(native\|shopify_csv\|woocommerce_csv\|magento_csv\|saleor_csv\|shopify_api\|woocommerce_api\|magento_api\|saleor_api) | N | `native` | | Source adapter |
| `migration_id` | uuid | Y | | FK → `import_job.id` (the migration's parent "plan" job, entity_type = parent marker) — see §8.6.1 | Groups jobs of one migration run |
| `title` | text | N | | ≤ 200 | Default "Import {entity} – {filename}" |
| `source_asset_id` | uuid | Y | | FK → `asset.id` (private, `System/Imports`) | Uploaded file |
| `source_connection_id` | uuid | Y | | FK → `integration_connection.id` | API migrations |
| `file_format` | enum(csv\|tsv\|xlsx\|json\|jsonl\|xliff\|zip) | Y | | | Resolved format |
| `file_settings` | jsonb | N | `{}` | §8.2 schema | Effective parse settings (user-confirmed) |
| `detected` | jsonb | N | `{}` | | Detection result: `{encoding, encoding_confidence, delimiter, quote, header_row, sheets:[…], decimal_separator, date_format, columns:[{index, header, sample_values[5], inferred_type}], row_estimate}` |
| `mapping` | jsonb | N | `{}` | §8.3 schema | Effective column mapping |
| `mapping_template_id` | uuid | Y | | FK → `import_mapping_template.id` ON DELETE SET NULL | |
| `mode` | enum(create\|update\|upsert) | N | `upsert` | importer may restrict | |
| `match_key` | text | N | importer default | ∈ importer's allowed keys | `id`, `external_reference`, `sku`, `slug`, `email`, `code`, `path` |
| `options` | jsonb | N | `{}` | §8.3.3 | Importer & generic options |
| `status` | enum(uploaded\|analyzing\|awaiting_mapping\|validating\|validated\|queued\|importing\|completed\|completed_with_errors\|failed\|canceled\|undoing\|undone\|undo_partial) | N | `uploaded` | §7.1 | |
| `total_rows` | integer | Y | | | Data rows (excl. header) |
| `total_groups` | integer | Y | | | Entity groups |
| `processed_rows` | integer | N | 0 | | Commit progress |
| `counts` | jsonb | N | `{}` | | `{ "create": 120, "update": 3400, "unchanged": 50, "skip": 3, "error": 12, "warning": 40 }` — dry-run counts under `counts.dry_run`, commit counts under `counts.commit` |
| `preview` | jsonb | N | `{}` | ≤ 256 KB | Sample of ≤ 20 groups: `[{row_numbers, action, key, label, changes: {field: [old, new]}}]` |
| `validated_at` | timestamptz | Y | | | Dry run completed; commit requires `validated_at` and unchanged file/mapping/options hash |
| `validation_hash` | char(64) | Y | | | sha256(file checksum + mapping + options + mode + match_key) at dry run |
| `bulk_operation_id` | uuid | Y | | FK → `bulk_operation.id` | Commit execution & undo |
| `error_report_asset_id` | uuid | Y | | FK → `asset.id` | Generated error CSV/XLSX |
| `started_at` | timestamptz | Y | | | Commit start |
| `finished_at` | timestamptz | Y | | | |
| `cancel_requested_at` | timestamptz | Y | | | |
| `failure_code` | text | Y | | | e.g. `FILE_UNREADABLE`, `ERROR_THRESHOLD_EXCEEDED` |
| `failure_message` | text | Y | | | |
| `notify` | jsonb | N | `{"email": true, "in_app": true}` | | Requester notifications on completion |
| `expires_at` | timestamptz | N | created_at + 30 d | | Job, file & errors purged after |

Indexes: `(environment_id, status, created_at DESC)`; `(environment_id, entity_type, created_at DESC)`; `(environment_id, created_by_id, created_at DESC)`; `(environment_id, migration_id)`; `(expires_at)`.

### 5.2 `import_job_error`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | | |
| `import_job_id` | uuid | N | | FK → `import_job.id` ON DELETE CASCADE | |
| `phase` | enum(parse\|validation\|commit) | N | | | |
| `severity` | enum(error\|warning) | N | | | Warnings don't block the row |
| `row_number` | integer | Y | | 1-based data row (header excluded); NULL = file-level | Spreadsheet row = `row_number + header_row` (UI shows both) |
| `group_key` | text | Y | | ≤ 255 | e.g. product slug/handle |
| `entity_key` | text | Y | | ≤ 255 | e.g. SKU / email |
| `source_column` | text | Y | | ≤ 256 | Header as in file |
| `target_field` | text | Y | | ≤ 256 | e.g. `price:pl` |
| `code` | text | N | | UPPER_SNAKE (§13.1) | |
| `message` | text | N | | ≤ 1 000 | Human-readable, localized at render time |
| `value` | text | Y | | truncated 256 chars | Offending value |
| `details` | jsonb | N | `{}` | | e.g. `{ "allowed": ["S","M","L"] }` |
| `created_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, import_job_id, phase, row_number)`; `(environment_id, import_job_id, code)`. Cap: 100 000 error rows per job per phase (beyond: counted only, `counts.errors_truncated = true`).

### 5.3 `import_mapping_template` (no registry prefix — proposed `imt`, see Open questions)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–128, unique per env+entity_type | "Supplier X monthly prices" |
| `entity_type` | enum (as import_job) | N | | | |
| `source_format` | enum (as import_job) | N | `native` | | |
| `header_signature` | char(64) | N | | sha256 of sorted normalized headers | Auto-suggest exact match |
| `headers` | text[] | N | | ≤ 2 000 | Normalized headers (for fuzzy suggestion: Jaccard ≥ 0.8) |
| `file_settings` | jsonb | N | `{}` | | Encoding/delimiter/etc. to pre-apply |
| `mapping` | jsonb | N | | §8.3 | |
| `mode` | enum(create\|update\|upsert) | Y | | | Default mode |
| `match_key` | text | Y | | | |
| `options` | jsonb | N | `{}` | | |
| `is_shared` | boolean | N | true | | Visible to all users with `imports:run`; false = only creator |
| `use_count` | integer | N | 0 | | |
| `last_used_at` | timestamptz | Y | | | |

Indexes: UNIQUE `(environment_id, entity_type, lower(name))`; `(environment_id, entity_type, header_signature)`.

### 5.4 `export_job` (prefix `exp`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `entity_type` | text | N | | key in exporter registry (§8.7.1) | e.g. `products`, `orders`, `customers` |
| `title` | text | N | | ≤ 200 | |
| `trigger` | enum(dashboard\|api\|mcp\|schedule\|system) | N | | | |
| `schedule_id` | uuid | Y | | FK → `export_schedule.id` ON DELETE SET NULL | |
| `scope` | enum(filter\|ids\|all) | N | `filter` | | |
| `filter` | jsonb | N | `{}` | same schema as the entity's list operation filter | Frozen copy |
| `search` | text | Y | | ≤ 500 | List search |
| `ids` | uuid[] | Y | | ≤ 100 000 | For `scope=ids` |
| `sort` | jsonb | Y | | | List sort |
| `channel_id` | uuid | Y | | FK → `channel.id` | Channel context of list (channel-dependent lists) |
| `fields` | text[] | N | | ≥ 1, ⊆ exporter field catalog | Ordered output columns |
| `layout` | enum(native\|one_row_per_entity\|one_row_per_child) | N | `native` | | e.g. orders: per order or per line |
| `options` | jsonb | N | `{}` | §8.7.3 | channels, warehouses, locales, attributes, encoding, delimiter, decimal separator, date format, include_header, compress, xlsx sheet split, incremental since |
| `format` | enum(csv\|tsv\|xlsx\|json\|jsonl\|xliff) | N | `csv` | | |
| `status` | enum(queued\|running\|completed\|failed\|canceled\|expired) | N | `queued` | §7.2 | |
| `total_rows` | integer | Y | | | Estimated at start, exact at end |
| `exported_rows` | integer | N | 0 | | |
| `file_asset_id` | uuid | Y | | FK → `asset.id` (private, `System/Exports`) | Result file (zip when split) |
| `file_bytes` | bigint | Y | | | |
| `file_count` | smallint | Y | | | > 1 when split (zip) |
| `link_ttl_days` | smallint | N | 7 | 1–30 | Signed download link validity from completion |
| `link_expires_at` | timestamptz | Y | | | |
| `snapshot_at` | timestamptz | Y | | | Read consistency point (§8.7.4) |
| `delivery` | jsonb | Y | | | For scheduled: `{ "status": "delivered\|failed\|pending", "attempts": 2, "last_error": "…", "destination_ref": "sftp://…/inventory-20261202.csv" }` |
| `started_at` | timestamptz | Y | | | |
| `finished_at` | timestamptz | Y | | | |
| `failure_code` | text | Y | | | |
| `failure_message` | text | Y | | | |
| `notify` | jsonb | N | `{"email": true, "in_app": true}` | | |
| `expires_at` | timestamptz | N | created_at + 30 d | | File & job purged after |

Indexes: `(environment_id, status, created_at DESC)`; `(environment_id, entity_type, created_at DESC)`; `(environment_id, schedule_id, created_at DESC)`; `(environment_id, created_by_id, created_at DESC)`; `(expires_at)`.

### 5.5 `export_schedule` — **NEW — not in registry** (proposed prefix `exs`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–128 | |
| `is_enabled` | boolean | N | true | | |
| `entity_type` | text | N | | exporter key | |
| `filter` / `search` / `sort` / `channel_id` / `fields` / `layout` / `options` / `format` | (as `export_job`) | | | | Export definition |
| `mode` | enum(full\|incremental) | N | `full` | incremental requires exporter `supports_incremental` | Incremental = rows with `updated_at ≥ last successful snapshot_at` (+ tombstones) |
| `cron` | text | N | | 5-field cron, min interval 15 min (plan: Free none, Starter 1/day, Growth 1/h, Scale 15 min) | |
| `timezone` | text | N | store timezone | IANA | |
| `destination_type` | enum(email\|sftp\|s3\|gcs\|azure_blob\|webhook) | N | | | |
| `destination` | jsonb | N | | §8.8.1 per type; secrets as `secret_ref` | |
| `integration_connection_id` | uuid | Y | | FK → `integration_connection.id` | Alternative to inline destination (F24 SFTP/S3 connector) |
| `file_name_template` | text | N | `{entity}-{date:yyyyMMdd-HHmm}.{ext}` | ≤ 200; vars `{entity}`, `{date:<fmt>}`, `{env}`, `{channel}`, `{seq}` | |
| `compress` | enum(none\|gzip\|zip) | N | `none` | | |
| `last_run_at` | timestamptz | Y | | | |
| `last_success_snapshot_at` | timestamptz | Y | | | Incremental watermark |
| `last_status` | enum(success\|failed\|running\|skipped) | Y | | | |
| `next_run_at` | timestamptz | Y | | | |
| `consecutive_failures` | smallint | N | 0 | | Auto-disable at 5 |
| `disabled_reason` | enum(manual\|failures\|permission_lost\|plan_downgrade) | Y | | | |
| `owner_user_id` | uuid | N | | FK → `user_account.id` | Runs with owner's permissions (re-checked each run) |

Indexes: `(environment_id, is_enabled, next_run_at)`; `(next_run_at) WHERE is_enabled` (platform scheduler scan).

### 5.6 `bulk_operation` (prefix `bop`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `operation_type` | text | N | | key in bulk handler registry (§8.10) | e.g. `product.price_change`, `import.products` |
| `target_entity_type` | text | N | | | `product`, `product_variant`, `customer`, `asset`, … |
| `title` | text | N | | ≤ 200 | Human summary ("Price −15 % in PL (3 400 products)") |
| `trigger` | enum(dashboard\|api\|mcp\|import\|automation\|system) | N | | | |
| `import_job_id` | uuid | Y | | FK → `import_job.id` | When trigger=import |
| `selector` | jsonb | N | | `{ "ids": [...] }` ≤ 100 000 or `{ "filter": {...}, "search": "...", "channel": "chn_…" }` | |
| `selector_frozen_at` | timestamptz | Y | | | Items materialized |
| `params` | jsonb | N | `{}` | handler params schema | |
| `params_hash` | char(64) | N | | | Preview validity |
| `status` | enum(draft\|previewing\|previewed\|queued\|running\|completed\|completed_with_errors\|failed\|canceled\|undoing\|undone\|undo_partial) | N | `draft` | §7.3 | |
| `preview` | jsonb | N | `{}` | ≤ 256 KB | `{ "affected": 3400, "unchanged": 12, "excluded": {"permission": 0, "guard": 34}, "sample": [{ "id": "var_…", "label": "Navy suit / 50", "changes": {"price:pl": ["999.00","849.99"], "compare_at:pl": [null,"999.00"]} }], "warnings": [{ "code": "BELOW_COST_EXCLUDED", "count": 34 }] }` |
| `previewed_at` | timestamptz | Y | | | Preview valid 30 min |
| `requires_confirmation` | boolean | N | false | | True when items > 1 000 or destructive ⇒ start requires `confirm_count = total_items` |
| `total_items` | integer | Y | | | |
| `processed_items` | integer | N | 0 | | |
| `counts` | jsonb | N | `{}` | | `{ "succeeded": 3390, "failed": 2, "skipped": 0, "unchanged": 8, "permission_denied": 0, "conflict": 0 }` |
| `undo_supported` | boolean | N | | from handler | |
| `undo_expires_at` | timestamptz | Y | | finished_at + `undo_window_days` (default 7, 1–30) | |
| `undo_counts` | jsonb | N | `{}` | | `{ "undone": 3380, "skipped_conflict": 10, "skipped_not_undoable": 0, "failed": 0 }` |
| `undo_mode` | enum(skip_conflicts\|overwrite) | Y | | | Chosen at undo |
| `concurrency_key` | text | N | | e.g. `catalog`, `customers`, `voucher:{id}` | Serialization domain (§8.9.5) |
| `priority` | smallint | N | 5 | 1 (high) – 9 | Queue ordering |
| `rate_limit_per_s` | integer | N | 100 | 1–1 000 (plan cap) | Item throughput cap |
| `started_at` / `finished_at` | timestamptz | Y | | | |
| `cancel_requested_at` | timestamptz | Y | | | |
| `failure_code` / `failure_message` | text | Y | | | |
| `result_asset_id` | uuid | Y | | FK → `asset.id` | Optional result file (e.g. generated voucher codes CSV) |
| `idempotency_key` | text | Y | | unique per env when set | |
| `expires_at` | timestamptz | N | created_at + 60 d | | Items purged after (summary row kept 1 year) |

Indexes: `(environment_id, status, priority, created_at)`; `(environment_id, concurrency_key, status)`; `(environment_id, target_entity_type, created_at DESC)`; `(environment_id, created_by_id, created_at DESC)`; UNIQUE `(environment_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.

### 5.7 `bulk_operation_item`

Partitioned by `environment_id` hash / monthly by `created_at`. PK `(bulk_operation_id, seq)`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `bulk_operation_id` | uuid | N | | FK → `bulk_operation.id` ON DELETE CASCADE | |
| `seq` | integer | N | | ≥ 1, contiguous | Processing order |
| `entity_type` | text | N | | | |
| `entity_id` | uuid | Y | | | NULL before create (imports) / for create failures |
| `group_key` | text | Y | | ≤ 255 | Import group key |
| `row_numbers` | int4range | Y | | | Import source rows (`[12,15]`) |
| `action` | enum(create\|update\|delete\|noop) | Y | | | Planned/applied |
| `status` | enum(pending\|succeeded\|failed\|skipped\|unchanged\|permission_denied\|conflict) | N | `pending` | | |
| `before` | jsonb | Y | | ≤ 64 KB | Snapshot of fields to be changed (undo) |
| `after` | jsonb | Y | | ≤ 64 KB | New values of changed fields (audit/UI) |
| `entity_version_after` | integer | Y | | | Entity `version` right after apply (undo conflict detection) |
| `error_code` | text | Y | | | |
| `error_message` | text | Y | | ≤ 1 000 | |
| `undo_status` | enum(pending\|undone\|skipped_conflict\|skipped_not_undoable\|failed) | Y | | | |
| `undo_error` | text | Y | | | |
| `processed_at` | timestamptz | Y | | | |
| `created_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, bulk_operation_id, status)`; `(environment_id, entity_type, entity_id, created_at DESC)` (entity history: "changed by bulk op X").

### 5.8 ER diagram

```mermaid
erDiagram
  asset ||--o{ import_job : "source file (F09)"
  integration_connection ||--o{ import_job : "API source (F24)"
  import_mapping_template ||--o{ import_job : "applied"
  import_job ||--o{ import_job_error : "row errors"
  import_job ||--o| bulk_operation : "commit executed as"
  import_job ||--o{ import_job : "migration children"
  bulk_operation ||--o{ bulk_operation_item : "items"
  bulk_operation }o--o| asset : "result file"
  export_schedule ||--o{ export_job : "runs"
  export_job }o--o| asset : "result file (F09)"
  integration_connection ||--o{ export_schedule : "destination (F24)"
  user_account ||--o{ export_schedule : "owner"
```

---

## 6. Business rules & invariants

### 6.1 Imports
- **BR-F23-01** Import files are stored as **private** F09 assets in `System/Imports` (never public), deleted with the job at `expires_at` (30 days).
- **BR-F23-02** Limits (defaults; F03 plan overrides): CSV/TSV/JSONL ≤ 1 GiB, XLSX ≤ 100 MiB and ≤ 1 048 576 rows/sheet, JSON (array) ≤ 200 MiB, XLIFF ≤ 200 MiB, ZIP ≤ 5 GiB (sheet + media); rows ≤ `imports.max_rows` (default 1 000 000); columns ≤ 2 000; header ≤ 256 chars; cell ≤ 256 KiB.
- **BR-F23-03** A commit requires a successful dry run whose `validation_hash` equals the current hash (file + mapping + mode + match key + options). Any change resets status to `awaiting_mapping`/`validated=false`. API may request `validate_and_commit` (runs dry run then commits automatically if error policy permits).
- **BR-F23-04** Permissions are checked **twice**: at job creation (`imports:run` + importer's required permission, e.g. `products:write`) and per entity group at commit (channel restrictions, `products:read_cost` for cost columns, `customers:export`-free but `customers:write`, etc.). Columns the user cannot write are rejected at mapping time (`FIELD_PERMISSION_DENIED`) rather than silently ignored.
- **BR-F23-05** Mode semantics: `create` — group matched to an existing record ⇒ row error `ALREADY_EXISTS`; `update` — not matched ⇒ `NOT_FOUND`; `upsert` — create or update. Match key must be mapped (except `create` mode, where a key is optional but recommended for idempotent re-runs).
- **BR-F23-06** Empty cells follow `empty_cell_behavior` (default `ignore` for update/upsert, irrelevant for create); `__clear__` always clears; clearing a required field ⇒ `REQUIRED`.
- **BR-F23-07** Entity groups are atomic: if any row of a group fails validation or apply, no part of the group is written (savepoint rollback) and all its rows are reported.
- **BR-F23-08** Error policy: `skip_row` (default) commits valid groups; `abort_on_first_error` stops at first failed group (already committed chunks remain — they can be undone); `abort_above_threshold` stops when failed groups / processed groups > `error_threshold_percent` (default 10 %) after at least 100 groups.
- **BR-F23-09** Imports never send customer-facing notifications (welcome emails, gift-card emails, back-in-stock) unless the importer option explicitly enables it (`send_notifications: true`, requires `messages:send_broadcast` for customer imports). Domain events are still emitted (F19 automations listening to `customer.created` must check `actor.type` / `correlation_id` and journeys can exclude `source=import` — F19 provides a default "exclude imported records" trigger filter).
- **BR-F23-10** At most 1 import per `concurrency_key` (entity family) runs concurrently per environment; others wait in `queued` (FIFO by priority).
- **BR-F23-11** Commit is resumable: progress checkpoints are the `bulk_operation_item` rows; on worker crash, processing resumes at the first `pending` item; applying an item is idempotent (items with `status ≠ pending` are skipped).
- **BR-F23-12** Created-entity references inside the same file (e.g. product rows referencing a brand created by `create_missing.brands`, categories created from paths) are resolved in a pre-pass "dependency creation" step (counted & undoable).
- **BR-F23-13** Media URLs in product imports are fetched via F09 URL import (SSRF rules apply). A product is committed even if a media download later fails (media attach is asynchronous); failures are reported as warnings `MEDIA_DOWNLOAD_FAILED` on the job (late errors appended with phase `commit`). Option `media_required: true` makes media failure fail the group (synchronous wait ≤ 60 s per media).
- **BR-F23-14** Re-importing the same media URL for the same product does not duplicate media: match by `asset.source_url` + checksum (F09 dedupe), unless `media_refresh: true`.

### 6.2 Exports
- **BR-F23-20** Exports honor the same filter object as the list API; field-level permissions apply: cost fields require `products:read_cost`; customer PII exports require `customers:export`; channel-restricted users get only their channels' columns/rows (orders/checkouts filtered, `price:<ch>` columns limited).
- **BR-F23-21** Export result files are private F09 assets; download links are signed and expire after `link_ttl_days` (default 7); regenerating a link (`export_job.refresh_link`) is allowed until `expires_at` (30 d) and re-checks permissions.
- **BR-F23-22** Native exports are **round-trippable**: an export with `layout=native` and the "re-importable" field preset can be re-imported with the same importer without remapping (headers equal target field keys).
- **BR-F23-23** XLSX outputs > 1 000 000 rows are split into multiple sheets (`Sheet1`, `Sheet2`…) up to 5 sheets, then into multiple files zipped; CSV is never split unless `max_rows_per_file` is set.
- **BR-F23-24** Formula injection protection: in CSV/XLSX, cell values beginning with `=`, `+`, `-`, `@`, TAB or CR are prefixed with `'` (CSV) or written as text type (XLSX) unless `options.raw_values = true` (API only, warning in docs). Numeric fields are written as numbers (not affected).
- **BR-F23-25** Max concurrent exports per environment = `exports.max_concurrent` (default 3); max queued 50.

### 6.3 Scheduled exports
- **BR-F23-30** A schedule runs with its **owner's** current permissions; if the owner lost permission or was removed, the run is skipped and the schedule disabled (`permission_lost`), notifying store admins.
- **BR-F23-31** Destinations: credentials are write-only `secret_ref`s; SFTP requires host-key fingerprint pinning; email recipients must be org members or addresses on verified store domains (F19 `sender_identity` verified domains) unless an admin with `exports:schedule` and Store admin role adds an external address explicitly (audit-logged).
- **BR-F23-32** Delivery retries: 5 attempts with backoff (1 min, 5 min, 15 min, 30 min, 60 min). After 5 consecutive failed runs the schedule is disabled (`failures`).
- **BR-F23-33** Overlapping runs are skipped (`last_status = skipped`) when the previous run is still running.
- **BR-F23-34** Incremental mode watermark advances only on successful delivery; tombstone rows (`_deleted: true`) are included for entities deleted since the watermark when the exporter supports it.

### 6.4 Bulk operations
- **BR-F23-40** Synchronous `<resource>.bulk_<verb>` API calls are limited to 100 items (01 §11); larger sets must use `bulk_operation`.
- **BR-F23-41** A bulk operation must be **previewed** before start when started from the dashboard or MCP; API may skip preview with `skip_preview: true` (still validates params). Preview validity: 30 min and same `params_hash`; otherwise start returns `PREVIEW_STALE`.
- **BR-F23-42** Filter selectors are frozen at start (items materialized in `seq` order of the list's sort); max 1 000 000 items (plan `bulk.max_items`); > 1 000 items or destructive ops (`delete`, `change_type`, `archive`) require `confirm_count` equal to `total_items`.
- **BR-F23-43** Per-item permission check before apply (channel restrictions, field permissions). Items failing get `permission_denied`; if **all** items would be denied, start fails with `PERMISSION_DENIED`.
- **BR-F23-44** Each applied item writes: the entity change through the owning module's service (same validation & events as a single update), one `bulk_operation_item` row, and an audit entry with `correlation_id = bop_<id>`; domain events carry `correlation_id = bop_<id>` so consumers can group.
- **BR-F23-45** Optimistic locking: an item is applied with `expected_version` read at item start; on `CONFLICT` it is retried up to 3 times (re-reading); persistent conflict ⇒ item `conflict`.
- **BR-F23-46** Cancel: sets `cancel_requested_at`; the worker stops after the current item batch (≤ 100 items); status `canceled`; already applied items remain and can be undone.
- **BR-F23-47** Undo is available until `undo_expires_at` for handlers with `undo_supported`; undo processes items in reverse `seq`; an item is restored only if the entity's current `version` equals `entity_version_after` (mode `skip_conflicts`, default) or regardless (mode `overwrite`, requires the same permissions + confirmation); non-undoable items are reported. Undo itself is not undoable.
- **BR-F23-48** Concurrency: per environment at most `bulk.max_concurrent` running operations (plan: Free 1, Starter 2, Growth 4, Scale 8); operations with the same `concurrency_key` run sequentially; imports and bulk operations share keys (an import of products and a product price change don't run at the same time).
- **BR-F23-49** Throughput is capped by `rate_limit_per_s` (default 100 items/s) and adaptively reduced when the environment's DB write latency p95 > 200 ms or the event outbox lag > 30 s (back-pressure).

---

## 7. State machines

### 7.1 `import_job.status`

```mermaid
stateDiagram-v2
  [*] --> uploaded : import_job.create (file asset ready)
  uploaded --> analyzing : auto
  analyzing --> awaiting_mapping : detection done
  analyzing --> failed : FILE_UNREADABLE / limits exceeded
  awaiting_mapping --> validating : import_job.validate (mapping complete)
  validating --> validated : dry run done (may contain row errors)
  validating --> failed : fatal (e.g. file changed)
  validated --> awaiting_mapping : mapping/options/mode changed
  validated --> queued : import_job.commit (allowed by error policy)
  queued --> importing : worker lease
  importing --> completed : all groups succeeded
  importing --> completed_with_errors : some groups failed (skip_row)
  importing --> failed : abort policy triggered / fatal
  importing --> canceled : cancel
  queued --> canceled : cancel
  awaiting_mapping --> canceled : cancel
  validated --> canceled : cancel
  completed --> undoing : import_job.undo
  completed_with_errors --> undoing : import_job.undo
  failed --> undoing : import_job.undo (partial commits)
  canceled --> undoing : import_job.undo (partial commits)
  undoing --> undone : all undone
  undoing --> undo_partial : conflicts / not undoable items
```

### 7.2 `export_job.status`

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  running --> completed
  running --> failed
  queued --> canceled
  running --> canceled
  completed --> expired : expires_at (file purged)
  failed --> [*]
```
Delivery sub-state (scheduled): `pending → delivered | failed` with retries (BR-F23-32).

### 7.3 `bulk_operation.status`

```mermaid
stateDiagram-v2
  [*] --> draft : bulk_operation.create
  draft --> previewing : preview
  previewing --> previewed
  previewing --> failed : invalid params / selector
  previewed --> draft : params changed
  previewed --> queued : start (confirm_count ok)
  draft --> queued : start with skip_preview (API)
  queued --> running : worker lease (concurrency slot free)
  running --> completed : all items processed, no failures
  running --> completed_with_errors : some failed/denied/conflict
  running --> failed : fatal (handler error rate > 50% after 100 items, or system)
  running --> canceled : cancel
  queued --> canceled : cancel
  completed --> undoing : undo (before undo_expires_at)
  completed_with_errors --> undoing : undo
  canceled --> undoing : undo
  failed --> undoing : undo
  undoing --> undone
  undoing --> undo_partial
```

### 7.4 `export_schedule`

```mermaid
stateDiagram-v2
  [*] --> enabled
  enabled --> running : next_run_at reached
  running --> enabled : success (watermark advanced) / failure (< 5 consecutive)
  running --> disabled : 5 consecutive failures / permission lost
  enabled --> disabled : disable (manual) / plan downgrade
  disabled --> enabled : enable (re-validates destination via test delivery)
```

---

## 8. Algorithms & computations

### 8.1 Handler contracts (implemented by owning modules, registered in F04 service registry)

```
ImporterHandler {
  key: "products" | "customers" | ...
  required_permissions: ["products:write"]
  allowed_modes: [create, update, upsert]
  match_keys: [{key: "sku", level: "variant"}, {key: "external_reference", level: "product"}, ...]
  default_match_key
  field_catalog(env) -> [FieldDef]           # static + dynamic fields (channels, warehouses, attributes, locales)
  group_key(row) -> string|null             # rows with same key form one entity group
  parse_row(row, mapping, settings) -> TypedRow | errors     # value parsing per FieldDef.type (§8.2.4)
  resolve(group, mode, match_key) -> {action: create|update|noop, existing_snapshot?} | errors
  validate(group, resolution, ctx) -> errors/warnings        # full domain validation (same as API) without writing
  plan_dependencies(groups) -> [DependencyCreate]            # e.g. missing categories/brands/attribute values
  apply(group, resolution, ctx) -> {entity_ids, before, after, versions_after}   # inside savepoint, via module services
  undo(item, mode) -> undone | skipped_conflict | skipped_not_undoable
  item_permission(group, actor) -> ok | denied(reason)
}
FieldDef { key, label, type, required_on_create, multi (bool), unique?, enum_values?, permission?, help, example, level: product|variant|... }

ExporterHandler {
  key, list_operation ("product.list"), required_permissions
  field_catalog(env, options) -> [FieldDef] (same keys as importer when round-trippable)
  layouts: [native, one_row_per_entity, one_row_per_child]
  read(filter, search, sort, snapshot_at, cursor, batch=1000) -> rows (dict field→value)
  supports_incremental: bool ; tombstones(since) -> ids
}

BulkHandler {
  operation_type, target_entity_type, params_schema (JSON schema), required_permissions(params)
  destructive: bool, undo_supported: bool, concurrency_key(params)
  validate_params(params, ctx) -> errors
  resolve_selector(selector) -> iterator of entity ids (ordered)         # uses owning list op
  preview_item(id, params) -> {changes, unchanged?, excluded_reason?}
  apply_item(id, params, ctx) -> {before, after, version_after}          # through module services with expected_version
  undo_item(item, mode) -> status
  item_permission(id, params, actor) -> ok | denied
}
```

### 8.2 File parsing & detection

#### 8.2.1 `file_settings` schema

```json
{
  "format": "csv",
  "encoding": "windows-1250",
  "delimiter": ";",
  "quote": "\"",
  "escape": "\"",
  "header_row": 1,
  "data_start_row": 2,
  "sheet": "Products",
  "decimal_separator": ",",
  "thousands_separator": " ",
  "date_format": "DD.MM.YYYY",
  "datetime_format": "DD.MM.YYYY HH:mm",
  "timezone": "Europe/Warsaw",
  "multi_value_separator": "|",
  "path_separator": " > ",
  "boolean_true": ["true", "yes", "1", "y", "tak", "ja", "oui", "x"],
  "boolean_false": ["false", "no", "0", "n", "nie", "nein", "non", ""],
  "trim_values": true,
  "skip_empty_rows": true,
  "json_root_path": "$.products[*]"
}
```

#### 8.2.2 Encoding detection

```
detect_encoding(sample = first 1 MiB):
  if BOM: UTF-8 BOM → utf-8-sig; FF FE → utf-16le; FE FF → utf-16be
  if valid_utf8(sample): return utf-8 (confidence 0.99)
  if many 0x00 at alternating positions: utf-16le/be by position
  candidates = [windows-1250, iso-8859-2, windows-1252, iso-8859-1, windows-1251, iso-8859-15]
  score each: decode → count chars in "expected letters" set for store default locales (e.g. ąćęłńóśźż for pl, äöüß for de)
              minus count of C1 control chars (0x80–0x9F decoded as controls) and replacement chars
  return best with confidence = margin-based; if confidence < 0.6 → mark "please confirm" in UI
```

#### 8.2.3 Delimiter & header detection

```
detect_delimiter(first 50 non-empty lines, respecting quotes):
  for d in [",", ";", "\t", "|"]:
     counts = [fields_in_line(l, d) for l in lines]
     score(d) = (mode(counts) > 1) * (fraction of lines with count == mode) * log(mode)
  best = argmax score; tie → ";" if decimal commas detected in numeric-looking fields else ","
detect_header_row(rows[0..10]):
  first row where ≥ 80 % cells are non-empty, non-numeric strings, distinct → header (default row 1)
detect_decimal_separator(numeric-looking columns):
  pattern ^-?\d{1,3}([ .]\d{3})*,\d+$ majority → ","; else "."
detect_date_format(date-looking columns): try ISO, DD.MM.YYYY, DD/MM/YYYY, MM/DD/YYYY (disambiguate by values > 12), YYYY/MM/DD
XLSX: list sheets; default first visible sheet; dates read from cell types (no format detection needed); merged cells → value in top-left only (warning)
JSON: array of objects at root or json_root_path; nested objects flattened with "." (e.g. seo.title) for mapping; arrays → multi-values
JSONL: one object per line
```

#### 8.2.4 Typed value parsing (shared by all importers)

| FieldDef.type | Accepted input | Normalized |
|---|---|---|
| `string` | any text; trimmed (if `trim_values`) | text; length per field |
| `slug` | text; if not slug-shaped → slugified with warning `SLUG_NORMALIZED` | slug |
| `integer` | `12`, `12.0`, `1 200` (thousands sep), `-3` | int; non-integral → `INVALID_NUMBER` |
| `decimal` | per decimal/thousands separators; also `12.50 PLN` / `PLN 12.50` / `zł12,50` stripped when currency code/symbol equals expected currency | numeric string with field scale; currency mismatch → `CURRENCY_MISMATCH` |
| `money` | as decimal; currency implied by channel/price list | rounded to currency decimals; extra decimals → `PRECISION_EXCEEDED` (error) unless `round_money: true` |
| `percent` | `12.5`, `12,5 %`, `0.125` only if `percent_as_fraction` | 0–100 numeric(7,4) |
| `boolean` | tokens in `boolean_true/false` (case-insensitive) | true/false; else `INVALID_BOOLEAN` |
| `date` | ISO `YYYY-MM-DD`, configured `date_format`, Excel serial (XLSX) | date |
| `datetime` | ISO 8601 with offset; naive → `timezone` setting (default store tz) | timestamptz |
| `enum` | value or label (case-insensitive) | enum value; else `INVALID_ENUM` with allowed list |
| `reference` | prefixed ID (`prd_…`), `ext:<ref>`, or natural key (slug/sku/email/path per field) | uuid; unresolved → `REFERENCE_NOT_FOUND` (or created when `create_missing` permits) |
| `path` | `A > B > C` using `path_separator` (also accepts `/` when `path_separator="/"`) | list of names → category resolution by (parent, name or slug) |
| `url` | absolute http(s) | URL; else `INVALID_URL` |
| `email` | RFC 5322 simplified; lowercased | citext; else `INVALID_EMAIL` |
| `phone` | E.164 or national format + country context (address country / store default) | E.164; else `INVALID_PHONE` |
| `country` | ISO alpha-2, alpha-3 or English name | alpha-2 |
| `rich_text` | JSON block document (starts with `{"blocks"` or `{"time"`), HTML (contains tags), Markdown (`format=md` option), or plain text (paragraphs split on blank lines) | F21 block document; sanitization warnings |
| `json` | JSON text | parsed; invalid → `INVALID_JSON` |
| `multi` (any type) | values separated by `multi_value_separator` (default `|`); escape literal separator as `\|`, literal backslash `\\` | list; each element parsed with base type; duplicates removed (warning) |

Special tokens: `__clear__` (clear field), empty cell (per `empty_cell_behavior`), `__keep__` (explicitly keep; useful in templates).

### 8.3 Column mapping

#### 8.3.1 `mapping` schema

```json
{
  "columns": [
    { "source": "Nazwa produktu", "index": 0, "target": "name" },
    { "source": "Cena PLN", "index": 3, "target": "price:pl", "transform": [ { "op": "replace", "find": "zł", "with": "" } ] },
    { "source": "Kolor", "index": 5, "target": "attribute:color", "transform": [ { "op": "map_values", "map": { "granat": "navy", "czerwony": "red" }, "unmapped": "keep" } ] },
    { "source": "Opis", "index": 6, "target": "description", "transform": [ { "op": "format", "as": "html" } ] },
    { "source": "Kategoria", "index": 7, "target": "category", "transform": [ { "op": "prefix", "value": "Men > " } ] },
    { "source": "Status", "index": 9, "target": null }
  ],
  "constants": [ { "target": "product_type", "value": "suit" }, { "target": "published:pl", "value": "true" } ],
  "combined": [ { "target": "name", "sources": [ "Brand", "Model" ], "separator": " " } ]
}
```
- `target: null` = ignored column. Unmapped columns are ignored with an info notice.
- `constants` set a target for every row (e.g. all rows go to product type `suit`).
- `combined` concatenates source columns.
- Transform ops (applied in order before typed parsing): `trim`, `lowercase`, `uppercase`, `replace {find, with}` (literal), `prefix {value}`, `suffix {value}`, `map_values {map, unmapped: keep|error|null}`, `split {separator}` (into multi), `join {separator}`, `default {value}` (when empty), `multiply {factor}` (numbers, e.g. kg → g), `format {as: html|markdown|plain}`, `date_format {pattern}`, `extract {pattern}` (simple glob with `*` capture, no regex).

#### 8.3.2 Auto-match

```
suggest_mapping(headers, importer, templates):
  1. exact template: template with header_signature == sha256(sorted(normalize(headers))) → apply fully
  2. fuzzy template: Jaccard(headers, template.headers) ≥ 0.8 → offer
  3. per column, score target fields:
       normalize(h) = lowercase, strip accents, remove non-alnum except ":@", collapse spaces
       exact key match (h == field.key)                       → 1.0     (round-trip exports)
       exact label/alias match (field.label, field.aliases[] incl. localized labels & migration aliases) → 0.95
       dynamic patterns: "price <channel name|slug|currency>" → price:<ch>; "stock <warehouse>" → stock:<wh>;
                          "<attribute name>" → attribute:<slug>; "<field> (<locale>)" or "<field> <locale>" → <field>@<locale>
       token similarity (Jaro-Winkler ≥ 0.9)                    → 0.7
     choose best target with score ≥ 0.7, each target used at most once (except multi-source combined)
  4. return mapping + confidence per column; columns < 0.7 left unmapped
```

#### 8.3.3 Generic `options`

```json
{
  "empty_cell_behavior": "ignore",
  "error_policy": "skip_row",
  "error_threshold_percent": 10,
  "create_missing": { "categories": true, "brands": true, "tags": true, "collections": false, "attribute_values": true, "product_types": false, "customer_groups": false },
  "media_mode": "replace",
  "media_required": false,
  "media_refresh": false,
  "stock_mode": "set",
  "membership_mode": "append",
  "send_notifications": false,
  "round_money": false,
  "dry_run_sample_size": 20,
  "undo_window_days": 7,
  "target_channels": ["chn_pl"],
  "locale_map": { "pl_PL": "pl", "default": "en" },
  "attest_consent_lawful": false
}
```
Importer-specific options are listed per importer in §8.5.

### 8.4 Import pipeline

```
import_job.create(file_asset | upload_session, entity_type, source_format, template?)
  → status uploaded → analyze (async):
      verify asset private & ready; check size limits
      detect format (extension + sniff), encoding, delimiter, header, sheets, decimal/date formats
      stream-count rows (≤ limits) → total_rows
      read 20 sample rows → detected.columns[].sample_values, inferred_type
      suggest mapping (§8.3.2) → mapping (draft), status awaiting_mapping
import_job.update_mapping(mapping, file_settings, mode, match_key, options)   # repeatable
import_job.validate  → status validating → dry run:
   pass 1 (parse & group): stream rows → apply transforms → parse_row → group_key → spill group index to temp storage
                           (group_key → row offsets), parse errors recorded (phase parse)
   pass 2 (resolve): batch-load existing records by match keys (1 000 keys per query) → action per group
   pass 3 (dependencies): collect missing categories/brands/values → planned creates (counted, listed in preview)
   pass 4 (validate): per group run handler.validate (no writes) with simulated dependency creates
   counts.dry_run, preview sample (first 20 groups with changes), errors → status validated; validation_hash saved
import_job.commit → status queued → (concurrency slot, BR-F23-10) → importing:
   create bulk_operation(operation_type = "import.<entity>", trigger = import, items = one per group in file order)
   step A: dependency creates (as items with entity_type of dependency; undoable)
   step B: for chunk in chunks(groups, 100 groups or 500 rows):
              for g in chunk:
                 savepoint; re-resolve (entity may have changed since dry run); permission check;
                 res = handler.apply(g) ; on error rollback to savepoint, item failed, errors (phase commit)
              commit chunk transaction; update processed_rows, counts; check cancel & error policy
   step C: async tails (media downloads) tracked; late warnings appended
   finalize: status completed | completed_with_errors | failed; error report generated; notify; emit import_job.completed
error report (CSV, or XLSX if source XLSX): original columns + `_row`, `_status` (error/warning), `_error_codes`, `_error_messages`
   containing only rows with errors (option: all rows with status) — re-uploadable after fixing (extra `_*` columns ignored)
```

### 8.5 Entity importers — native column formats

Conventions for all importers:
- Header = target field key (round-trip); labels/aliases accepted via mapping.
- Dynamic keys: `price:<channel_slug>`, `stock:<warehouse_slug>`, `attribute:<attribute_slug>`, `<field>@<locale>`, `metadata.<key>`, `private_metadata.<key>`.
- Multi-values `|`; paths ` > `; references accept prefixed id, `ext:<ref>`, or natural key.

#### 8.5.1 Products & variants (`products`)

One row per **variant**. Product columns are repeated on each variant row of the same product; the **first row of the group** provides product-level values; non-empty conflicting product values on later rows ⇒ warning `PRODUCT_VALUE_CONFLICT` (first wins). Product types with `has_variants = false` have exactly one row per product (more ⇒ `TOO_MANY_VARIANTS_FOR_TYPE`).

**Group key** (product): first non-empty of `product_id`, `product_external_reference`, `product_slug` (`handle` alias). If none and mode is `create`, each row is its own single-variant product (if the product type requires variant selection attributes, they must be set).
**Variant key**: `variant_id`, `variant_external_reference`, or `sku`.
**Match keys**: `id` (product_id/variant_id), `external_reference` (product/variant), `sku` (variant; product resolved via its variants — all rows of a group must resolve to the same product, else `SKU_PRODUCT_MISMATCH`), `slug` (product).

| Column (target key) | Level | Type | Req. on create | Notes / example |
|---|---|---|---|---|
| `product_id` | product | reference | | `prd_3x9…` |
| `product_external_reference` | product | string ≤ 255 | | `ERP-1001` |
| `product_slug` | product | slug | auto from name | `navy-wool-suit` |
| `product_type` | product | reference (slug/name) | ✔ | `suit`; `create_missing.product_types` (dropdown-free types only) |
| `name` | product | string ≤ 250 | ✔ | `Navy wool suit` |
| `description` | product | rich_text | | HTML / Markdown / plain / block JSON |
| `status` | product | enum(draft, active, archived) | default `draft` | |
| `category` | product | path \| reference | | Primary category: `Men > Suits` or slug `suits` or `cat_…` |
| `categories` | product | multi path | | Additional: `Sale > Suits|Wedding` (`membership_mode` append/replace) |
| `collections` | product | multi reference (slug) | | `autumn-2026|best-sellers` (manual collections only) |
| `brand` | product | reference (slug or name) | | `create_missing.brands` |
| `tags` | product | multi string | | `wool|formal` (`create_missing.tags`) |
| `tax_class` | product | reference (slug/name) | | Overrides product type's |
| `weight` | product/variant | decimal + unit | | `1.2 kg`, `1200 g`, `2.6 lb`; bare number = store weight unit |
| `length`, `width`, `height` | variant | decimal + unit | | `60 cm` |
| `seo_title` | product | string ≤ 70 | | |
| `seo_description` | product | string ≤ 300 | | |
| `seo_keywords` | product | multi string | | |
| `og_image` | product | url \| asset ref | | |
| `noindex` | product | boolean | | |
| `canonical_url` | product | url/path | | |
| `media` | product | multi (url \| `ast_…` \| `ext:` \| ZIP-relative path) | | `https://cdn.x.com/1.jpg|https://cdn.x.com/2.jpg` — order = gallery order; `media_mode` replace/append |
| `media_alt` | product | multi string | | Parallel to `media` (same count) |
| `media_alt@<locale>` | product | multi string | | |
| `variant_id` | variant | reference | | |
| `variant_external_reference` | variant | string | | |
| `sku` | variant | string ≤ 255, unique per env | ✔ (unless type allows SKU-less) | `NWS-50-R` |
| `variant_name` | variant | string ≤ 255 | | Defaults to selection attribute values joined |
| `gtin` / `mpn` | variant | string | | GTIN checksum validated (`INVALID_GTIN`) |
| `track_inventory` | variant | boolean | default per settings | |
| `quantity_limit_per_customer` | variant | integer | | |
| `is_default_variant` | variant | boolean | | One per product |
| `variant_sort` | variant | integer | | |
| `variant_media` | variant | multi (url \| `#n` index into product media) | | `#1|#3` |
| `attribute:<slug>` | product or variant (per product type assignment) | per F06 input type (table below) | required attrs ✔ | `attribute:color` = `Navy`, `attribute:material` = `Wool|Silk` |
| `attribute:<slug>@<locale>` | per assignment | translated text value (plain/rich text attributes only) | | |
| `price:<channel>` | variant | money | ✔ for each channel listed in `published:<ch>`=true | `899.00` |
| `compare_at:<channel>` | variant | money | | Must be > price (warning `COMPARE_AT_NOT_HIGHER`) |
| `cost:<channel>` | variant | money | | Requires `products:read_cost` |
| `prior_price:<channel>` | variant | money | | Omnibus manual prior price (F07) |
| `channel_available:<channel>` | variant | boolean | | false removes the variant's channel listing |
| `published:<channel>` | product | boolean | | Creates/updates product channel listing |
| `published_at:<channel>` | product | datetime | | Future = scheduled |
| `available_for_purchase_at:<channel>` | product | datetime | | |
| `visible_in_listings:<channel>` | product | boolean | | |
| `stock:<warehouse>` | variant | integer | | `stock_mode`: set (absolute on_hand) / adjust (delta); F10 movement reason `import` |
| `name@<locale>`, `description@<locale>`, `seo_title@<locale>`, `seo_description@<locale>`, `variant_name@<locale>` | per level | as base | | Translation upsert (status published, translated_by human) |
| `metadata.<key>` / `private_metadata.<key>` | product | string (JSON allowed with `json:` prefix) | | |
| `variant_metadata.<key>` | variant | string | | |

**Attribute value parsing by F06 input type** (`attribute:<slug>` cells):

| Input type | Cell format | Rules |
|---|---|---|
| dropdown | value name or slug | Unknown value → created if `create_missing.attribute_values` else `ATTRIBUTE_VALUE_NOT_FOUND` |
| multiselect | `A|B|C` | Each as dropdown; order preserved |
| swatch | name/slug, or `Name=#RRGGBB`, or `Name=<image url>` for new values | New swatch needs color or image else `SWATCH_VALUE_REQUIRED` |
| plain_text | text ≤ attribute max | |
| rich_text | as `rich_text` type | |
| numeric | `12.5` or `12.5 cm` (unit converted to attribute unit; incompatible unit → `UNIT_MISMATCH`) | |
| boolean | boolean tokens | |
| date | date | |
| date_time | datetime | |
| file | URL or asset ref | Downloaded via F09 URL import as a public asset (attribute files are storefront-visible) |
| reference | one ref using the referenced entity's natural key: product slug, variant SKU, page slug, category path/slug, collection slug, brand slug (or prefixed id / `ext:`) | Must respect `entity_type` and `reference_types`; `REFERENCE_NOT_FOUND` |
| multi_reference | `|`-separated refs as above | Order preserved; duplicates removed (warning) |
| url | absolute http(s) URL | `INVALID_URL` |
| email | email | `INVALID_EMAIL` |
| (any other F06 type) | per F06 `parse_value` contract | F06 must expose `parse_value(attribute, string) → value | error` |

Product importer options: `create_missing.*`, `media_mode`, `media_required`, `media_refresh`, `stock_mode`, `membership_mode` (categories/collections/tags: append|replace), `variant_removal` (`keep` | `delete_missing_variants` — in update/upsert, variants of a matched product not present in the file are deleted; requires `products:delete`, destructive confirmation), `default_status`, `auto_publish_channels` (publish newly created products to listed channels).

Example (CSV, one product with 2 variants + 1 simple product):

```csv
product_slug,product_type,name,category,brand,tags,attribute:material,sku,attribute:size,price:pl,compare_at:pl,price:de,stock:waw-main,published:pl,media,name@de
navy-wool-suit,suit,Navy wool suit,Men > Suits,atelier,wool|formal,Wool,NWS-48,48,899.00,,219.00,12,true,https://cdn.example.com/nws-1.jpg|https://cdn.example.com/nws-2.jpg,Marineblauer Wollanzug
navy-wool-suit,suit,,,,,,NWS-50,50,899.00,,219.00,7,,,
silk-tie-red,accessory,Red silk tie,Men > Accessories > Ties,atelier,silk,Silk,TIE-RED,,129.00,159.00,32.00,40,true,https://cdn.example.com/tie.jpg,Rote Seidenkrawatte
```

#### 8.5.2 Categories (`categories`)

Match keys: `id`, `external_reference`, `slug`, `path` (default `path`). Rows are applied in **depth order** (parents first) regardless of file order.

| Column | Type | Notes |
|---|---|---|
| `category_id` | reference | |
| `external_reference` | string | |
| `path` | path | Full path `Men > Suits > Wedding` — key; parent derived; last segment = name (if `name` empty) |
| `slug` | slug | Auto from name (unique per env; collision → suffix `-2` with warning) |
| `name` | string ≤ 250 | |
| `parent` | path \| reference | Alternative to path-derived parent; moving changes path (redirects via F21) |
| `description` | rich_text | |
| `background_image` / `background_image_alt` | url/asset, string | |
| `sort` | integer | Among siblings |
| `seo_title`, `seo_description`, `noindex`, `og_image` | | |
| `name@<locale>`, `description@<locale>`, `seo_title@<locale>`, `seo_description@<locale>` | | |
| `metadata.<key>`, `private_metadata.<key>` | | |

Options: `create_missing.categories` (intermediate path nodes), `on_path_conflict` (`error` | `move`).

#### 8.5.3 Collections (`collections`)

| Column | Type | Notes |
|---|---|---|
| `collection_id`, `external_reference`, `slug` | keys | default match `slug` |
| `name`, `description` | | |
| `kind` | enum(manual, smart) | smart requires `rules` |
| `rules` | json | `{ "match": "all", "conditions": [ { "field": "tag", "operator": "equals", "value": "wool" } ] }` (F08 schema) |
| `sort_strategy` | enum per F08 | |
| `image`, `image_alt` | | |
| `products` | multi reference (product slug / `sku:` variant SKU → its product / `ext:`) | Manual membership; `membership_mode` append/replace |
| `published:<ch>`, `published_at:<ch>` | | Collection channel listing |
| SEO & translations & metadata | | as categories |

#### 8.5.4 Brands (`brands`)
`brand_id`, `external_reference`, `slug` (default key), `name`, `description`, `logo` (url/asset), `website_url`, SEO fields, translations, metadata.

#### 8.5.5 Customers (`customers`)

Match keys: `email` (default), `id`, `external_reference`.

| Column | Type | Notes |
|---|---|---|
| `email` | email | Required on create; unique per env |
| `customer_id`, `external_reference` | | |
| `first_name`, `last_name`, `phone`, `locale` (enabled locale), `birth_date` (date), `company_name`, `vat_id`, `note` | | `note` → `customer_note` (append) |
| `status` | enum(active, disabled) | |
| `groups` | multi reference (customer_group slug) | `membership_mode`; `create_missing.customer_groups` (static groups only) |
| `billing_<field>` / `shipping_<field>` | Address VO fields (`first_name, last_name, company_name, street_address_1, street_address_2, city, city_area, postal_code, country, country_area, phone, vat_id`) | Upserted into address book; set as default billing/shipping; validated per country rules (invalid → warning `ADDRESS_INVALID`, stored `validation_status=invalid`) unless `address_validation=strict` |
| `address_<n>_<field>` (n = 1..5) | Additional address book entries | |
| `consent:<channel>:<topic>` | enum(subscribed, unsubscribed, pending) | channel ∈ email, sms, push, whatsapp, viber; topic = `subscription_topic` slug (F19). E.g. `consent:email:newsletter` |
| `consent_source` | string ≤ 255 | **Required** when any consent column is mapped (e.g. "Trade show Poznań 2026 paper form") |
| `consent_collected_at` | datetime | Default = import time (warning `CONSENT_TIMESTAMP_DEFAULTED`) |
| `consent_ip` | string | |
| `consent_proof` | string ≤ 2 000 | URL / text reference to double-opt-in record |
| `customer_type` | reference (customer_type slug) | 03 C-20. Empty → default type on create; changing it applies F14 BR-F14-64 (values outside the new type cleared, warning `CUSTOMER_TYPE_CHANGED_VALUES_CLEARED`) |
| `attribute:<slug>` | per F06 input type (same value syntax as products, §8.5.1) | Only `customer_type` attributes assigned to the row's type (`ATTRIBUTE_NOT_IN_CUSTOMER_TYPE` otherwise); exported as one column per attribute |
| `password_hash`, `password_hash_format` | string, enum(bcrypt, argon2id, pbkdf2_sha256, phpass, magento2_sha256, magento2_argon2) | Passed to F14 credential import (rehash on next login); never exported |
| `metadata.<key>`, `private_metadata.<key>` | | |

Options: `attest_consent_lawful` (must be true when consent columns mapped — the UI shows an attestation checkbox: "I confirm these consents were collected lawfully and I can provide proof"), `send_notifications` (welcome / set-password emails; default false), `address_validation` (`lenient` | `strict`), `subscribed_overrides_unsubscribed` (default false: an existing `unsubscribed` consent is never flipped to `subscribed` by import; row warning `CONSENT_DOWNGRADE_BLOCKED`).

Consent rows are appended to F19 `messaging_consent` history with `source = import:<imp_id>:<consent_source>`; suppression entries (F19) are never removed by import.

#### 8.5.6 Inventory levels (`inventory`)

| Column | Type | Notes |
|---|---|---|
| `sku` \| `variant_id` \| `variant_external_reference` | key | |
| `warehouse` | reference (slug / `ext:`) | Required unless wide format `stock:<warehouse>` columns used |
| `quantity` | integer ≥ 0 (negative only when backorders allowed) | Absolute on_hand (`stock_mode=set`) |
| `adjustment` | integer | Delta (`stock_mode=adjust`); mutually exclusive with `quantity` |
| `reason` | reference (F10 `inventory_adjustment_reason` code) | Default `import` |
| `bin_location` | string | |
| `reorder_point` | integer | |
| `note` | string ≤ 500 | Stored on `stock_movement` |
| `stock:<warehouse>` | integer | Wide format alternative |

Each change writes F10 `stock_movement` (reason, reference `import_job`). Set mode computes delta = target − current on_hand at apply time (not at dry run). Allocated quantity is never touched; `quantity < allocated` ⇒ warning `ON_HAND_BELOW_ALLOCATED` (still applied) unless `prevent_below_allocated`.

#### 8.5.7 Price lists (`price_lists`)

| Column | Type | Notes |
|---|---|---|
| `price_list` | reference (slug / `prl_…` / `ext:`) | Must exist (create via F12; option `create_missing.price_lists` not supported) |
| `sku` \| `variant_id` | key | |
| `min_quantity` | integer ≥ 1 | Default 1 (tier) |
| `price` | money (price list currency) | |
| `currency` | char(3) | Optional; must equal list currency |
| `__delete__` | boolean | true ⇒ delete the entry (variant × list × min_quantity) |

Options: `replace_entries` (`none` | `for_listed_price_lists` — delete entries of the listed lists not present in the file; destructive confirmation).

#### 8.5.8 Voucher codes (`voucher_codes`)

| Column | Type | Notes |
|---|---|---|
| `voucher` | reference (`vch_…` / `ext:` / voucher slug-name) | Voucher definition must exist (F13) |
| `code` | string 4–64, `[A-Za-z0-9_-]` | Case-insensitive unique per env |
| `usage_limit` | integer | Per-code limit (F13) |
| `is_active` | boolean | |
| `assigned_customer_email` | email | Personal code |
| `expires_at` | datetime | If F13 supports per-code expiry; else `FIELD_NOT_SUPPORTED` |

Match key `code`. Undo: delete codes created by the job if `used = 0`, else `skipped_not_undoable`.

#### 8.5.9 Gift cards (`gift_cards`)

| Column | Type | Notes |
|---|---|---|
| `code` | string | Blank on create ⇒ generated (F13 format); match key `code` |
| `external_reference` | string | |
| `initial_balance` | money | Required on create |
| `balance` | money | Current balance; ≤ initial; on create defaults to initial; on update → F13 `gift_card_event` adjustment (reason `import`) |
| `currency` | char(3) | Required on create; immutable |
| `expires_on` | date | |
| `customer_email` | email | `issued_to_customer` (customer matched by email; created as guest profile if `create_missing.customers`) |
| `tags` | multi string | `gift_card_tag` |
| `is_active` | boolean | |
| `note` | string | Event note |

Never sends gift-card emails unless `send_notifications`. Undo: created cards deactivated & deleted if unused; balance adjustments reversed by compensating events.

#### 8.5.10 Loyalty balances (`loyalty_balances`)

| Column | Type | Notes |
|---|---|---|
| `email` \| `customer_id` \| `customer_external_reference` | key | Customer must exist; member auto-enrolled (F20) if not member |
| `program` | reference (`lpg_…`/slug) | Default: the environment's single active program |
| `points` | integer ≥ 0 | Target balance (`balance_mode=set` ⇒ ledger adjustment = target − current available) |
| `points_delta` | integer | `balance_mode=adjust` |
| `lifetime_points` | integer | Optional; adjusts lifetime counter (tier qualification) |
| `tier` | reference (tier slug) | Optional manual tier assignment (F20 override flag) |
| `points_expire_at` | datetime | Expiry of the imported lot (default per program policy) |
| `note` | string | Ledger memo |

All changes are F20 `loyalty_points_ledger` entries `type=adjust, source=import`. Undo: compensating entries (if points already redeemed beyond remaining balance ⇒ `skipped_not_undoable`).

#### 8.5.11 Redirects (`redirects`)

| Column | Type | Notes |
|---|---|---|
| `source` | string (path or pattern) | Key (with channel/locale) |
| `target` | string | `/path`, `https://…`, `entity:<type>:<natural key>` (e.g. `entity:product:navy-wool-suit`, `entity:category:Men > Suits`), empty when 410 |
| `status_code` | enum(301, 302, 307, 308, 410) | default 301 |
| `match_type` | enum(exact, prefix, pattern) | default exact |
| `channel` | reference (slug) | blank = all |
| `locale` | locale | |
| `preserve_query` | boolean | |
| `is_forced` | boolean | |
| `enabled` | boolean | |
| `note` | string | |

Validation uses F21 engine (loops/chains evaluated against existing + earlier rows of the same file in order). Options `on_conflict` (`skip` | `update` | `error`).

#### 8.5.12 Translations (`translations`)

**Long CSV format** (one row per field):

| Column | Notes |
|---|---|
| `entity_type` | `product`, `product_variant`, `category`, `collection`, `brand`, `attribute`, `attribute_value`, `page`, `menu_item`, `shipping_method`, `promotion`, `voucher`, `asset` (every translatable entity registered in F05) |
| `entity_key` | prefixed id, `ext:`, slug or SKU |
| `locale` | enabled locale ≠ default |
| `field` | translatable field key (`name`, `description`, `seo_title`, `alt`, …) |
| `value` | text / HTML / block JSON for rich text |
| `source_text` (optional) | default-locale text at translation time — if it differs from current ⇒ warning `OUTDATED_SOURCE` |
| `status` (optional) | draft / published |

**Wide format:** one row per entity with `entity_type`, `entity_key`, and `<field>@<locale>` columns (same as entity importers).

**XLIFF** (1.2 and 2.0): units `id="{entity_type}/{prefixed_id}/{field}"`; rich-text fields segmented per block `…/description#{block_id}` (header/paragraph/list item/quote/caption/table cell/faq q&a); inline HTML tags as `<pc>` (2.0) / `<g>` (1.2) and `<ph>` for `<br>`; `<notes>` carry `source_hash`. Import validates that block ids exist and inline tag structure is balanced (`XLIFF_TAG_MISMATCH`), then rebuilds the localized block document from the default document structure. Units with `state="initial"`/empty target are skipped; `state="translated"|"reviewed"|"final"` imported (`reviewed`/`final` ⇒ status published, `translated` ⇒ draft when option `xliff_translated_as_draft`).

Writes go through owning modules' translation upserts; `translated_by = human` unless option `mark_machine: true`. Undo: restore previous translation row or delete if newly created.

#### 8.5.13 Other native importers
- `pages` (F21): `page_id`, `external_reference`, `slug` (key), `page_type`, `title`, `content`, `excerpt`, `status`, `published_at`, `unpublish_at`, `channels`, `parent` (slug), `attribute:<slug>`, SEO fields, translations.
- `menus` (F21): JSON only (`{ slug, name, placement, items: [ {name, link: "category:Men > Suits" | "url:https://…" | "page:about", children: [...] } ] }`), mode replace tree.
- `assets_metadata` (F09): `asset_id` / `external_reference` / `source_url` (key), `name`, `alt`, `title`, `caption`, `tags`, `folder` (path), `license_*`, `alt@<locale>` — metadata only, no binary.
- `historic_orders` (migration only; delegated to F18 `order.import` contract) — see §8.6.6.

### 8.6 Migration importers

#### 8.6.1 Migration run ("plan job")

```
migration.create(platform, method: csv|api, connection_id?, mappings)
  → parent import_job (entity_type = "migration", source_format = <platform>_<method>) holding:
     { channel_map: { "<source store/website/publication>": "chn_…" }, locale_map, warehouse_map (source location → wh_…),
       currency_map check, product_type_strategy, entities: [ordered list], redirect_generation: true }
  children created in dependency order, each a normal import_job with migration_id = parent:
     1 attributes & product types (derived) → 2 categories → 3 brands → 4 products+variants+media → 5 collections (+ membership)
     → 6 inventory → 7 customers (+addresses, consents) → 8 gift cards → 9 voucher codes (+ voucher definitions, API only)
     → 10 pages/blog (API only) → 11 historic orders (optional) → 12 redirects (generated + source platform redirects)
  each child: dry run → user reviews summary of all children → "Run migration" commits sequentially (stop on child failure unless skip)
```

#### 8.6.2 Shopify

**Product CSV** (Shopify admin export) → `products` native:

| Shopify column | Native target / rule |
|---|---|
| `Handle` | `product_slug` (group key) |
| `Title` | `name` (only on first row of handle) |
| `Body (HTML)` | `description` (HTML → blocks) |
| `Vendor` | `brand` (create missing) |
| `Product Category` | `metadata.shopify_taxonomy` (Shopify taxonomy path; optional map to category via mapping UI) |
| `Type` | `product_type` resolution: one product type per distinct (`Type`, option-name set), name `"{Type or 'Default'}"` (+ ` (Size/Color)` when option sets differ) — strategy `by_type` (default) or `single_type` |
| `Tags` | `tags` (comma-separated → `|`) |
| `Published` / `Status` | `status` (`active`→active, `draft`→draft, `archived`→archived); `published:<mapped channel>` = Published true |
| `Option1 Name` / `Option1 Value` (…3) | Variant selection attributes: attribute slug `option-{slugify(name)}` (dropdown, `attribute_type=product_type`), value = OptionN Value; `Default Title` single-variant products ⇒ no selection attributes |
| `Variant SKU` | `sku` (blank ⇒ generated `{handle}-{n}` with warning `SKU_GENERATED`) |
| `Variant Grams` | `weight` (g) |
| `Variant Inventory Tracker` | `track_inventory` = (value = `shopify`) |
| `Variant Inventory Qty` | `stock:<mapped default location>` |
| `Variant Inventory Policy` | `continue` ⇒ variant backorders allowed (F10 setting) |
| `Variant Price` | `price:<channel>` for each mapped channel (same currency check) |
| `Variant Compare At Price` | `compare_at:<channel>` |
| `Variant Requires Shipping` | product type `is_shipping_required` (types split if mixed) |
| `Variant Taxable` | false ⇒ tax class `Zero` (F12) mapping |
| `Variant Barcode` | `gtin` (non-GTIN values → `mpn` with warning) |
| `Image Src` / `Image Position` / `Image Alt Text` | `media` ordered by position / `media_alt`; image-only rows (no variant fields) append images |
| `Variant Image` | `variant_media` (URL → index) |
| `Gift Card` | true ⇒ product type kind `gift_card` |
| `SEO Title` / `SEO Description` | `seo_title` / `seo_description` |
| `Cost per item` | `cost:<channel>` |
| `Variant Weight Unit` | used to interpret display only (grams column authoritative) |
| `Google Shopping / *` | `metadata.google_*` |

**Customer CSV** → `customers`: `Email`→`email`, `First Name`/`Last Name`, `Phone`, `Default Address Company/Address1/Address2/City/Province Code/Country Code/Zip/Phone` → `billing_*` and `shipping_*`, `Accepts Email Marketing` (yes → `consent:email:newsletter=subscribed`, `consent_source="Shopify import"`), `Accepts SMS Marketing` (→ `consent:sms:marketing`), `Tags` → `groups` (option `tags_as_groups`, else `metadata.shopify_tags`), `Note` → `note`, `Tax Exempt` (yes → warning: create F12 exemption manually), `Total Spent`/`Total Orders` → `metadata.legacy_total_spent` / `metadata.legacy_orders_count` (stats cache is recomputed only from imported orders).

**Shopify API** (via F24 Shopify connector, Admin GraphQL bulk operations): products & variants (+ metafields → mapping UI: metafield `namespace.key` → attribute or metadata), inventory levels per location, collections (custom → manual membership; smart → `rules` translated where operators map: `TAG equals`, `VENDOR`, `TYPE`, `VARIANT_PRICE greater_than`…; unmappable → manual snapshot of current members + warning), customers (+ addresses, marketing consent with `consentUpdatedAt` & opt-in level), gift cards (balances only; codes are masked by Shopify ⇒ new codes + mapping report), discount codes (→ vouchers, best effort), pages (→ `page` of type "Page"), blog articles (→ "Blog post" type), URL redirects (→ redirects), orders (historic, optional).

**Legacy URL redirects (generated):** `/products/{handle}` → entity(product), `/collections/{handle}` → entity(collection), `/collections/{c}/products/{handle}` (pattern `/collections/*/products/:handle` → product by slug), `/pages/{handle}` → page, `/blogs/{blog}/{article}` → page.

#### 8.6.3 WooCommerce

**Product CSV** (WooCommerce built-in exporter) → `products`:

| Woo column | Native target / rule |
|---|---|
| `ID` | `metadata.woo_id`; also used to link variations via `Parent` = `id:{ID}` |
| `Type` | `simple` → single-variant product; `variable` → product (group key = ID/SKU); `variation` → variant row of parent; `grouped`/`external` → skipped with warning `UNSUPPORTED_PRODUCT_KIND` (external → optional metadata link); `simple, downloadable, virtual` → product type kind `digital` (download files via `Download 1 URL` → F07 digital content when option `import_downloads`) |
| `SKU` | `sku` (parent SKU → `product_external_reference` if variable) |
| `Name` | `name` (variation name ignored; derived from attributes) |
| `Published` | `1` → `published:<channel>`=true, `0`→ draft, `-1` → draft (private) |
| `Short description` + `Description` | `description` = short (as first block, option `short_description_mode`: prepend / metadata / ignore) + description (HTML → blocks) |
| `Regular price` / `Sale price` | Without sale: `price` = regular. With sale: `price` = sale, `compare_at` = regular; `Date sale price starts/ends` → option `sale_dates_as_promotion` (create F13 catalogue promotion per distinct date range — requires `discounts:write`) else warning `SALE_DATES_IGNORED` |
| `Categories` | `category` = first path, `categories` = rest (Woo uses `>` with spaces as hierarchy and `,` between categories) |
| `Tags` | `tags` |
| `Images` | `media` (comma → `|`; first = featured) ; variation `Images` → `variant_media` |
| `Weight (kg)`, `Length/Width/Height (cm)` | units converted |
| `In stock?` / `Stock` / `Backorders allowed?` | `stock:<mapped wh>`, track_inventory = Stock non-empty, backorders |
| `Tax class` | `tax_class` mapping UI |
| `Attribute N name` / `Attribute N value(s)` / `Attribute N visible` / `Attribute N global` | Global (`1`) → shared attribute slug `pa_{name}`-based; local → product-specific dropdown attribute `woo-{name}`; on `variable` products attributes used by variations ⇒ variant selection attributes; values `,`-separated → multiselect for non-variation attributes |
| `Upsells` / `Cross-sells` | option `import_relations` → F11 `product_relation` (upsell / cross_sell) by SKU/ID after products exist |
| `Position` | `metadata.woo_menu_order` / sort |
| `Meta: _yoast_wpseo_title`, `Meta: _yoast_wpseo_metadesc`, `Meta: rank_math_title`, `Meta: rank_math_description` | `seo_title` / `seo_description` |

**WooCommerce REST API v3** (consumer key/secret via F24): products, variations, categories (with images), tags, attributes (+ terms), customers (+ billing/shipping), coupons (→ voucher definitions + codes), orders (historic), and Yoast/RankMath meta where exposed.

**Legacy URL redirects:** `/product/{slug}/` → product, `/product-category/{path}/` → category, `/product-tag/{tag}/` → (option) search or collection by tag, `/?p={id}` & `/?post_type=product&p={id}` (match_query) → product by `woo_id`.

#### 8.6.4 Magento 2

**Catalog product CSV** (System → Export) → `products`:

| Magento column | Native target / rule |
|---|---|
| `sku` | `sku` (simple) / `product_external_reference` (configurable parent) |
| `store_view_code` | blank = default values; non-blank rows → translations `<field>@<locale>` via `locale_map` (store view → locale) |
| `attribute_set_code` | `product_type` (one type per attribute set; variant attributes = configurable super attributes) |
| `product_type` | `simple` (standalone or child), `configurable` (parent), `virtual`/`downloadable` → digital kind, `bundle`/`grouped` → skipped `UNSUPPORTED_PRODUCT_KIND` (bundle → F11 manual follow-up report) |
| `categories` | `Default Category/Men/Suits,Default Category/Sale` → strip root, `/` → path, `,` → multiple; first = primary |
| `product_websites` | `published:<channel>` via website → channel map |
| `name`, `description`, `short_description` | as Woo |
| `weight` | store weight unit (Magento config; asked in wizard) |
| `product_online` | `1` → active/published, `2` → draft |
| `visibility` | `Not Visible Individually` simple referenced by a configurable → variant; not referenced → standalone product with `visible_in_listings=false` |
| `tax_class_name` | `tax_class` mapping |
| `price` / `special_price` (+ `special_price_from_date`/`to_date`) | as Woo regular/sale |
| `url_key` | `product_slug` |
| `meta_title`, `meta_description`, `meta_keyword` | SEO fields |
| `base_image`, `additional_images`, `additional_image_labels` | `media` (base first; labels → alt). Relative paths resolved against `media_base_url` provided in wizard (`https://old.shop/media/catalog/product`) |
| `qty`, `is_in_stock` | `stock:<mapped default source>` |
| `configurable_variations` | `sku=MS-S-Blue,size=S,color=Blue|sku=…` → children variant mapping & selection attribute values |
| `configurable_variation_labels` | attribute labels |
| `additional_attributes` | `color=Blue,material=Cotton` → `attribute:<code>` (dropdown values created; multiselect values separated by `|` in Magento ≥ 2.3 when configured) |

**Customer CSVs:** "Customers Main File" (`email`, `_website`, `_store`, `firstname`, `lastname`, `group_id` → group map, `dob`, `gender` → metadata, `taxvat` → vat_id, `password_hash` → `magento2_*` format), "Customer Addresses" (`_email`, `_website`, `city`, `company`, `country_id`, `firstname`, `lastname`, `postcode`, `region`, `street` (multi-line → street 1/2), `telephone`, `_address_default_billing_`, `_address_default_shipping_`) — the wizard accepts both files and joins by `_email`+`_website`.

**Magento REST API** (integration token): products, configurable children, categories, customers, CMS pages, URL rewrites (→ redirects).

**Legacy URL redirects:** `/{url_key}.html` → product (suffix configurable), `/{category path}.html` → category; Magento URL rewrites table imported as exact redirects when available via API.

#### 8.6.5 Saleor

**Saleor API** (GraphQL, app token with read permissions) — near 1:1 mapping:

| Saleor | Native |
|---|---|
| Attribute (`inputType` DROPDOWN, MULTISELECT, FILE, REFERENCE, SINGLE_REFERENCE, NUMERIC, RICH_TEXT, PLAIN_TEXT, SWATCH, BOOLEAN, DATE, DATE_TIME; `type` PRODUCT_TYPE/PAGE_TYPE) | F06 attribute with same input type & attribute_type; values incl. swatch hex/file; `unit` mapped |
| ProductType (`kind` NORMAL/GIFT_CARD, `hasVariants`, product & variant attributes with `variantSelection`) | F06 product type |
| Category tree (description EditorJS, background image, SEO, metadata) | F08 category (EditorJS JSON imported as block doc directly after validation) |
| Collection (+ channel listings) | F08 manual collection + listings |
| Product, ProductVariant, channel listings (price, cost, priorPrice), media (images download; VIDEO oEmbed → external_video asset) | F07 + F09 |
| Warehouse, Stock | F10 (warehouse map or create) |
| Channel (slug, currency) | channel_map (must exist; currency must match) |
| Customer (+ addresses), metadata | F14 (no passwords: Saleor API doesn't expose hashes ⇒ users must reset; option `send_notifications`) |
| GiftCard (code, balance, expiry, tags) | F13 gift cards (codes readable with MANAGE_GIFT_CARD) |
| Voucher (+ codes, channel listings) | F13 vouchers (best effort) |
| Page types, Pages, Menus | F21 |
| Translations (all translatable kinds) | translations importer |
| Orders (optional) | historic orders |

**Saleor CSV** (product export with `exportProducts`): columns `id`, `name`, `description` (JSON), `product type`, `category`, `collections`, `charge taxes`, `product weight`, `variant id`, `variant sku`, `variant weight`, `<slug> (product attribute)`, `<slug> (variant attribute)`, `<channel slug> (channel price amount)`, `<channel slug> (channel variant cost price)`, `<channel slug> (channel published)`, `<channel slug> (channel publication date)`, `<channel slug> (channel available for purchase)`, `<warehouse slug> (warehouse quantity)`, `product media`, `variant media` → mapped by the Saleor adapter to native keys (`attribute:<slug>`, `price:<ch>`, `cost:<ch>`, `published:<ch>`, `stock:<wh>`…).

#### 8.6.6 Historic orders (migration only)

Delegated to F18 `order.import` (contract: creates `sales_order` with `origin=import`, status `fulfilled`/`cancelled`/…, lines with snapshots, totals as given (no recalculation), payments as `payment_transaction` records of type `imported` without PSP calls, no stock movements, no events to automations (`order.created` emitted with `data.imported=true`; F19/F20 ignore imported orders by default), no customer notifications). Columns (native `historic_orders`): `order_number` (legacy, kept in `metadata.legacy_number`; F18 assigns new numbers or preserves if option), `created_at`, `channel`, `currency`, `email`, `customer_ref`, `status`, `payment_status`, `fulfillment_status`, `billing_*`, `shipping_*`, `shipping_method_name`, `shipping_amount`, `discount_amount`, `tax_amount`, `total_amount`, line columns `line_sku`, `line_name`, `line_quantity`, `line_unit_price`, `line_tax_rate`, `line_discount` (one row per line, order columns repeated — same grouping as products).

#### 8.6.7 Redirect generation

After products/categories/collections/pages commit, the migration builds exact redirects from legacy URL patterns (per platform tables above) using stored legacy identifiers (`metadata.legacy_handle`, `woo_id`, `url_key`) → `entity` targets, origin `migration`, via the redirects importer (dry-run shown in the migration summary).

### 8.7 Exports

#### 8.7.1 Exporter registry (v1)

| Key | List op (filter source) | Layouts | Field catalog highlights | Extra permission | Incremental |
|---|---|---|---|---|---|
| `products` | `product.list` | native (one row per variant), one_row_per_entity (product; variant fields aggregated `|`) | all §8.5.1 columns | `products:read` (+ `products:read_cost` for `cost:*`) | ✔ (`updated_at` of product or variants) |
| `variants` | `variant.list` | one_row_per_entity | variant + parent product key columns | `products:read` | ✔ |
| `categories` / `collections` / `brands` | resp. list ops | native | §8.5.2–8.5.4 | resp. `:read` | ✔ |
| `customers` | `customer.list` | native (addresses as `billing_*`/`shipping_*`), `one_row_per_child` (one row per address) | §8.5.5 + stats (`orders_count`, `lifetime_value`, `last_order_at`), consents | `customers:read` + `customers:export` | ✔ (+ tombstones) |
| `orders` | `order.list` | one_row_per_entity (order), one_row_per_child (order line, order columns repeated) | number, dates, status, channel, customer, addresses, totals net/gross/tax/discount/shipping, payment & fulfillment status, lines (sku, name, qty, prices, tax), discounts, tracking numbers, metadata | `orders:read` (channel-restricted) + `customers:export` for PII columns (else PII columns unavailable) | ✔ |
| `inventory` | `stock.list` | native (row per variant × warehouse) / wide (`stock:<wh>` columns) | sku, warehouse, on_hand, allocated, reserved, available, bin, reorder_point | `inventory:read` | ✔ |
| `stock_movements` | `stock_movement.list` | one_row_per_entity | ledger columns | `inventory:read` | ✔ (append-only) |
| `price_lists` | `price_list_entry.list` | native | §8.5.7 | `price_lists:read` | ✔ |
| `vouchers` | `voucher.list` | one_row_per_entity | definition fields + channel values | `discounts:read` | |
| `voucher_codes` | `voucher_code.list` | native | §8.5.8 + `used`, `used_count` | `discounts:read` | ✔ |
| `gift_cards` | `gift_card.list` | native | §8.5.9 + `last_used_at`, `status` (codes masked except last 4 unless `gift_cards:reveal_code`) | `gift_cards:read` | ✔ |
| `loyalty_members` | `loyalty_member.list` | one_row_per_entity | email, balance, lifetime, tier, status | `loyalty:read` (+ `customers:export` for email) | ✔ |
| `redirects` | `url_redirect.list` | native | §8.5.11 + `hit_count`, `last_hit_at`, `origin` | `seo:read` | |
| `pages` | `page.list` | native | §8.5.13 | `pages:read` | ✔ |
| `translations` | per entity type & locales | long, wide, xliff | §8.5.12; filter `entity_type`, `locales`, `only_missing`, `only_outdated` | read of entity resource + `translations:read` | |
| `assets` | `asset.list` | native | §8.5.13 metadata + URLs, size, dimensions, usage_count | `assets:read` | ✔ |
| `reviews` | `review.list` | one_row_per_entity | rating, title, body, status, product, author (PII gated) | `reviews:read` | ✔ |
| `seo_audit_issues` | `seo_audit.issues` | one_row_per_entity | code, severity, entity, channel, locale, details | `seo:read` | |
| `bulk_operation_items` | `bulk_operation.items` | one_row_per_entity | item status/errors | as operation target read | |
| *generic* | any list op with `exportable: true` in F04 registry | one_row_per_entity | scalar fields of resource; nested objects flattened `a.b`; arrays JSON-encoded | list op permission | — |

#### 8.7.2 Field selection
- Field catalog grouped (e.g. Products: Identification, Content, Organization, SEO, Variant, Attributes ▸ per attribute, Pricing ▸ per channel, Inventory ▸ per warehouse, Translations ▸ per locale, Metadata).
- Presets: **Re-importable (all)** (all writable fields, native layout, header = keys), **Basic**, **Pricing**, **Inventory**, **Translations ({locale})**, plus user-saved presets (stored as `saved_view` F25 kind `export_fields`).
- Dynamic columns expand by `options.channels`, `options.warehouses`, `options.locales`, `options.attributes` (default: all the user can see).

#### 8.7.3 `options` schema

```json
{
  "channels": ["chn_pl", "chn_de"],
  "warehouses": ["wh_waw"],
  "locales": ["pl", "de"],
  "attributes": "all",
  "header": "keys",
  "encoding": "utf-8",
  "bom": false,
  "delimiter": ",",
  "decimal_separator": ".",
  "date_format": "iso",
  "timezone": "Europe/Warsaw",
  "multi_value_separator": "|",
  "path_separator": " > ",
  "rich_text_as": "html",
  "compress": "none",
  "max_rows_per_file": null,
  "include_deleted": false,
  "incremental_since": null,
  "raw_values": false
}
```
`header: keys|labels` (labels localized to the requester's UI language, not re-importable without mapping), `rich_text_as: html|json|plain|markdown`, `compress: none|zip|gzip`.

#### 8.7.4 Execution

```
export_job.run:
  snapshot_at = now()
  check permissions for every selected field (BR-F23-20) → FIELD_PERMISSION_DENIED (job fails fast)
  total_rows ≈ list op count(filter)
  open multipart upload to F09 (System/Exports, private, filename "{entity}-{yyyyMMdd-HHmm}.{ext}")
  writer = csv|xlsx(streaming, shared strings off)|json(array streaming)|jsonl|xliff
  cursor = null
  loop: rows = exporter.read(filter, search, sort, snapshot_at, cursor, batch 1000)
        # keyset pagination by sort key + id; rows updated after snapshot_at are still exported with current values (documented)
        for r in rows: writer.write(project(r, fields, options)) with formula-injection guard (BR-F23-24)
        exported_rows += len(rows); progress; check cancel; split files per BR-F23-23
  finalize upload → asset; file_bytes; link_expires_at = now + link_ttl_days; status completed
  notify requester (in-app + email with signed link) ; emit export_job.completed
throughput target: ≥ 5 000 rows/s CSV, ≥ 2 000 rows/s XLSX for products native layout
```

### 8.8 Scheduled exports

#### 8.8.1 Destination configs

```jsonc
// email
{ "recipients": ["ops@shop.com"], "subject_template": "{entity} export {date}", "attach_if_under_mb": 10 }
// sftp
{ "host": "sftp.partner.com", "port": 22, "username": "shop", "auth": "password|private_key",
  "password_ref": "sec_…", "private_key_ref": "sec_…", "host_key_fingerprint": "SHA256:…", "remote_dir": "/inbound/{date:yyyy}/", "temp_suffix": ".part" }
// s3 (S3-compatible: AWS, R2, MinIO, Wasabi)
{ "bucket": "partner-feed", "region": "eu-central-1", "endpoint": null, "prefix": "exports/{entity}/",
  "auth": "access_key|assume_role", "access_key_id": "AKIA…", "secret_access_key_ref": "sec_…", "role_arn": null, "external_id": null, "sse": "AES256" }
// gcs
{ "bucket": "feeds", "prefix": "shop/", "service_account_json_ref": "sec_…" }
// azure_blob
{ "container_sas_url_ref": "sec_…", "prefix": "exports/" }
// webhook
{ "url": "https://erp.example.com/hooks/export", "signing_secret_ref": "sec_…", "mode": "link|upload", "max_upload_mb": 50 }
```

Webhook payload (`mode=link`), header `X-Signature: sha256=<hmac(body)>`:
```json
{ "type": "export.delivered", "export_job_id": "exp_…", "schedule_id": "exs_…", "entity": "inventory", "format": "csv",
  "rows": 18233, "bytes": 1048221, "snapshot_at": "2026-12-02T02:00:00Z", "incremental_since": "2026-12-01T02:00:00Z",
  "file_url": "https://…signed…", "file_url_expires_at": "2026-12-03T02:00:00Z" }
```

#### 8.8.2 Run algorithm

```
scheduler tick (every minute): for s in export_schedule where is_enabled and next_run_at <= now (FOR UPDATE SKIP LOCKED):
  if exists running export_job for s: s.last_status = skipped; s.next_run_at = next(cron); continue
  if not owner_has_permissions(s): disable(s, permission_lost); notify; continue
  job = export_job(trigger=schedule, schedule_id=s.id, definition from s,
                   options.incremental_since = s.mode == incremental ? s.last_success_snapshot_at : null)
  run job → deliver(job.file, s.destination) with retries (BR-F23-32)
  success: s.last_success_snapshot_at = job.snapshot_at; consecutive_failures = 0; last_status = success
  failure: consecutive_failures += 1; last_status = failed; if ≥ 5: disable(s, failures); notify owner + admins
  s.next_run_at = next(cron, timezone); emit export_job.delivered | export_job.delivery_failed
first run of incremental schedule = full export
SFTP upload writes to "{name}{temp_suffix}" then renames (atomic for consumers)
```

### 8.9 Bulk operations framework

#### 8.9.1 Lifecycle

```
bulk_operation.create(operation_type, selector, params) → draft
  handler.validate_params → errors (INVALID with field paths)
  required_permissions(params) checked for the actor (resource-level)
bulk_operation.preview(id):
  ids_sample = first 5 000 ids of selector (or all ids if ≤ 5 000); count = selector count (exact if ≤ 1e6)
  for id in ids_sample: r = handler.preview_item(id, params); classify changed/unchanged/excluded(reason)
  affected ≈ count × changed_ratio(sample) when count > 5 000 (flag estimated=true); sample = first 20 changed with before/after
  permission exclusions computed per sample item (BR-F23-43)
  preview stored; previewed_at; requires_confirmation per BR-F23-42
bulk_operation.start(id, confirm_count?):
  checks: preview fresh (BR-F23-41), confirm_count, plan limits (items, concurrency)
  freeze selector: stream ids → bulk_operation_item(seq, entity_id, status pending) (batched inserts 5 000)
  status queued → scheduler picks when concurrency slot free (BR-F23-48)
worker:
  while next batch (100 pending items, seq order):
     for item in batch:
        if not handler.item_permission → permission_denied
        else try up to 3×: r = handler.apply_item(id, params, ctx{expected_version, correlation_id=bop})
              success → before/after/version_after, succeeded | unchanged
              CONFLICT → retry; other domain error → failed(error_code)
     update counts/progress (every batch); rate limiting (token bucket rate_limit_per_s, adaptive back-pressure)
     if cancel_requested → canceled; if failed/processed > 50 % after 100 items → failed (FAILURE_RATE_EXCEEDED)
  finalize → completed | completed_with_errors; undo_expires_at; emit bulk_operation.completed
```

#### 8.9.2 Undo

```
bulk_operation.undo(id, mode = skip_conflicts|overwrite):
  require status ∈ {completed, completed_with_errors, canceled, failed}, now < undo_expires_at, handler.undo_supported
  require actor has the same permissions as needed by the operation (re-checked per item)
  status undoing; for item in items where status = succeeded order by seq desc:
     r = handler.undo_item(item, mode)   # restore `before` with expected_version = item.entity_version_after (skip_conflicts)
     item.undo_status = r
  status undone if all succeeded items undone else undo_partial; emit bulk_operation.undone
```

#### 8.9.3 Rounding (price operations)

```
round_price(x, currency, rounding):
  d = currency.decimals
  switch rounding.mode:
    none:    return round_half_up(x, d)
    nearest|up|down: inc = rounding.increment (e.g. 0.05, 0.10, 0.50, 1, 5, 10)
             q = x / inc ; q = round_half_up(q,0) | ceil(q) | floor(q) ; return round_half_up(q * inc, d)
    ending:  e = rounding.ending (e.g. "0.99", "0.95", "9.00", "0.00", "9.99")  # applied to integer part granularity
             base = floor(x) if e < 1 else floor(x / 10) * 10           # "9.00"/"9.99" endings use tens
             candidate = base + e ; if candidate < x - tolerance(rounding.direction): candidate += (e < 1 ? 1 : 10)
             direction nearest: choose the closer of candidate and candidate − step (never ≤ 0)
             return round_half_up(candidate, d)
  guards applied after rounding: min_price, never_below_cost (cost in same channel), max_change_percent (vs old)
example: 849.15 PLN, ending 0.99 nearest → 848.99 vs 849.99 → 848.99 (|0.16| < |0.84|)
```

#### 8.9.4 Selector & per-item permission specifics
- Selectors use the same filter object as the target list operation; `channel` scopes channel-dependent filters. The filter is stored verbatim; ids frozen at start.
- Channel-restricted staff: params referencing channels outside the actor's scope are rejected at validation (`CHANNEL_NOT_ALLOWED`); items whose effect touches only allowed channels pass.

#### 8.9.5 Concurrency keys

| Operation family | `concurrency_key` |
|---|---|
| Product/variant ops & `import.products`, `import.categories`, `import.collections`, `import.brands`, `import.translations` (catalog) | `catalog` |
| Inventory ops & `import.inventory` | `inventory` |
| Customer ops & `import.customers`, `import.loyalty_balances` | `customers` |
| Voucher code generation & `import.voucher_codes` | `voucher:{voucher_id}` |
| Gift cards | `gift_cards` |
| Assets ops | `assets` |
| Content/redirect ops & `import.redirects`, `import.pages` | `content` |
| Price lists | `price_lists` |

### 8.10 Bulk operation catalog (v1)

Each entry: params JSON schema (abridged), permission, undo, destructive.

| `operation_type` | Target | Params | Permission | Undo | Destructive |
|---|---|---|---|---|---|
| `product.price_change` | variant_channel_listing (selector over products or variants) | see 8.10.1 | `products:write` (+ `products:read_cost` if `field=cost` or guard `never_below_cost`) | ✔ | |
| `product.publish` | product × channels | `{ channel_ids, published_at?: datetime (default now), visible_in_listings?: bool, available_for_purchase_at?: datetime, include_variants: true }` | `products:write` | ✔ (restores previous listing state; deletes listings created) | |
| `product.unpublish` | product × channels | `{ channel_ids, remove_listing: false }` (`remove_listing` deletes channel listing incl. prices) | `products:write` | ✔ | when remove_listing |
| `product.set_status` | product | `{ status: draft\|active\|archived }` | `products:write` | ✔ | archived |
| `product.assign_categories` | product | `{ add: [cat ids], remove: [cat ids], set_primary?: cat id }` | `products:write` | ✔ | |
| `product.assign_collections` | product | `{ add: [col ids], remove: [col ids] }` (manual collections only) | `products:write` + `collections:write` | ✔ | |
| `product.tags` | product | `{ add: [tag names], remove: [tag names], create_missing: true }` | `products:write` (+ `tags:write` when creating) | ✔ | |
| `product.set_brand` | product | `{ brand_id \| null }` | `products:write` | ✔ | |
| `product.set_attribute_values` | product or variant (per attribute level) | `{ attribute_id, mode: replace\|add\|remove\|clear, values: [typed per F06] }` | `products:write` | ✔ | |
| `product.change_type` | product | see 8.10.2 | `products:write` + `product_types:read` | ✔ (restores type & attribute values) | ✔ |
| `product.set_fields` | product / variant | `{ fields: { tax_class_id?, weight?, track_inventory? (variants), quantity_limit_per_customer?, seo_noindex?, metadata_merge?: {}, private_metadata_merge?: {} } }` | `products:write` | ✔ | |
| `product.delete` | product | `{}` (soft delete; F07 30-day purge) | `products:delete` | ✔ (restore within F07 trash window) | ✔ |
| `inventory.adjust` | stock (variant × warehouse) | `{ warehouse_id, mode: set\|delta, quantity: int, reason_code, note?, create_missing_stock: true }` | `inventory:adjust` | ✔ (compensating movements; skipped if on_hand changed since → conflict) | |
| `customer.groups` | customer | `{ add: [cgr ids], remove: [cgr ids] }` (static groups) | `customers:write` | ✔ | |
| `customer.set_fields` | customer | `{ locale?, status?, metadata_merge? }` | `customers:write` | ✔ | |
| `voucher.generate_codes` | voucher_code (creates) | see 8.10.3 | `discounts:write` | ✔ (deletes unused generated codes) | |
| `gift_card.set_fields` | gift_card | `{ is_active?, expires_on?, add_tags?, remove_tags? }` | `gift_cards:write` | ✔ | |
| `asset.move` / `asset.tags` / `asset.set_visibility` / `asset.set_license` / `asset.delete` / `asset.suggest_alt` | asset | per F09 bulk ops | `assets:write` / `assets:delete` | ✔ (except suggest_alt: n/a) | delete |
| `page.publish` / `page.unpublish` / `page.delete` | page | `{ published_at?, channel_ids? }` | `pages:publish` / `pages:delete` | ✔ | delete |
| `url_redirect.set_enabled` / `url_redirect.delete` | url_redirect | `{ enabled }` / `{}` | `seo:write` | ✔ | delete |
| `translation.copy_from_default` | any translatable | `{ entity_type, locales, fields, only_missing: true, status: draft }` | entity write + `translations:write` | ✔ | |
| `import.<entity>` | per importer | (internal; created by import commit) | importer permissions | per importer | |

#### 8.10.1 `product.price_change` params

```json
{
  "channel_ids": ["chn_pl"],
  "field": "price",
  "method": "percent",
  "value": "-15",
  "rounding": { "mode": "ending", "ending": "0.99", "direction": "nearest" },
  "compare_at": "set_to_old_price",
  "guards": { "min_price": "1.00", "never_below_cost": true, "max_change_percent": 60 },
  "variant_filter": { "sku_glob": "NWS-*", "attribute": { "slug": "size", "values": ["48", "50"] }, "only_with_price": true },
  "record_price_history": true
}
```
- `field`: `price` | `compare_at` | `cost`.
- `method`: `percent` (± % of current), `fixed_delta` (± amount), `set` (absolute amount), `percent_of_compare_at` (price = compare_at × (1 − v/100); requires compare_at), `copy_from_channel` (`{source_channel_id, fx: "exchange_rate"|"manual", rate?, markup_percent?}` — F12 exchange rates).
- `compare_at`: `keep` | `set_to_old_price` (only if new < old; marks a sale) | `clear` | `clear_if_not_higher`.
- Per item: computes new value per variant listing; excluded items: no listing in channel (`NO_CHANNEL_LISTING`), guard violations (`GUARD_MIN_PRICE`, `GUARD_BELOW_COST`, `GUARD_MAX_CHANGE`) — reported as `skipped` with code; unchanged if equal after rounding.
- Writes through F07 (`variant.price_changed` events, `variant_price_history` for Omnibus).

#### 8.10.2 `product.change_type` params & algorithm

```json
{
  "target_product_type_id": "pty_…",
  "attribute_mapping": [
    { "from_attribute_id": "atr_color_old", "to_attribute_id": "atr_color", "value_mapping": { "atv_navy_old": "atv_navy" }, "unmapped_values": "create|drop|error" },
    { "from_attribute_id": "atr_fabric", "to_attribute_id": "atr_material" }
  ],
  "drop_unmapped": true,
  "variant_strategy": "keep"
}
```
```
for product p:
  src = p.product_type; dst = target
  if src.has_variants and not dst.has_variants and count(p.variants) > 1: fail VARIANTS_INCOMPATIBLE
  for each attribute value of p (product & variant level):
     m = mapping[from] ; if not m: if drop_unmapped: drop (recorded in before) else fail UNMAPPED_ATTRIBUTE
     compatibility(from.input_type, to.input_type):
        same → ok; dropdown→multiselect ok; multiselect→dropdown ok iff ≤ 1 value; plain_text→rich_text ok; rich_text→plain_text (plaintext projection, warning);
        numeric→numeric with unit conversion; any → plain_text (stringified, warning); else INCOMPATIBLE_ATTRIBUTE_TYPE
     choice values: value_mapping[from_value] ?? same slug in target ?? (unmapped_values=create → create value; drop; error)
     level must match target assignment (product vs variant); variant selection attributes in dst must be filled for every variant
  uniqueness: variant selection combinations unique per product after mapping else VARIANT_COMBINATION_DUPLICATE
  required attributes of dst missing → fail REQUIRED (unless dst attribute has default)
  apply via F07 change-type service (single transaction per product)
```

#### 8.10.3 `voucher.generate_codes` params & algorithm

```json
{
  "voucher_id": "vch_…",
  "count": 50000,
  "pattern": "BF26-####-????",
  "charset": "safe",
  "case": "upper",
  "usage_limit_per_code": 1,
  "is_active": true,
  "expires_at": null,
  "export_result": true
}
```
- Pattern tokens: `#` digit (2–9 in `safe` charset), `?` letter, `*` alphanumeric; other chars literal; length 6–64. `safe` excludes `0 O 1 I L` (and lowercase lookalikes); `full` uses all.
- Entropy check: random positions must provide ≥ log2(count × 1 000) bits (collision probability ≤ 0.1 %); else `PATTERN_TOO_SMALL` with minimum suggested random length.
- Generation uses CSPRNG; uniqueness check case-insensitive against existing codes in environment; batch insert 1 000 with `ON CONFLICT DO NOTHING` and regenerate collisions (max 10 rounds).
- `count` 1–1 000 000 (plan); items are per 1 000-code batch (item = batch) to keep item counts small; `result_asset_id` = CSV of generated codes (private, signed link).

---

## 9. API

Per 01 §11. MCP tool names = op names with `_`.

### 9.1 Imports

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `import_job.importers` | — | Registry: `[{entity_type, label, modes, match_keys, default_match_key, field_catalog_url_op, required_permissions, formats}]` | `imports:read` | | |
| `import_job.field_catalog` | `entity_type`, `options? {channels, warehouses, locales}` | `[FieldDef]` (key, label, type, required_on_create, multi, enum_values, permission, example, aliases) | `imports:read` | | |
| `import_job.template_file` | `entity_type`, `format: csv\|xlsx`, `field_preset: all\|required\|<saved>`, `include_examples` | `{ url }` (private asset, signed 1 h) — header row + example rows + (xlsx) "Instructions" & "Allowed values" sheets with data validation lists | `imports:read` | | |
| `import_job.create` | `entity_type`, `source_format`, `file_asset_id` \| `upload_session_id` (F09) \| `source_connection_id`, `title?`, `mapping_template_id?`, `mode?`, `match_key?`, `options?`, `notify?` | ImportJob (status uploaded/analyzing) | `imports:run` + importer permissions | `import_job.created` | `UNSUPPORTED_FORMAT`, `FILE_TOO_LARGE`, `PLAN_LIMIT_EXCEEDED`, `PERMISSION_DENIED` |
| `import_job.get` | `id` | ImportJob (+ detected, mapping, counts, preview, progress %) | `imports:read` or creator | | |
| `import_job.list` | `filter {entity_type, status, created_by, created_at, migration_id}`, sort | connection | `imports:read` (own jobs always) | | |
| `import_job.update_settings` | `id`, `file_settings?`, `mapping?`, `mode?`, `match_key?`, `options?` | ImportJob (re-detect sample when settings change; status awaiting_mapping) | `imports:run` | | `STATE_TRANSITION`, `FIELD_PERMISSION_DENIED`, `MAPPING_INVALID` (duplicate targets, unknown targets, missing required) |
| `import_job.sample_rows` | `id`, `from_row`, `count ≤ 50`, `mapped: bool` | raw or parsed rows | `imports:read` | | |
| `import_job.validate` | `id` | ImportJob (validating) | `imports:run` | `import_job.validated` | `MAPPING_INCOMPLETE` |
| `import_job.errors` | `id`, `filter {phase, severity, code, row_from, row_to}`, pagination | `[ImportJobError]` | `imports:read` | | |
| `import_job.error_report` | `id`, `scope: errors_only\|all_rows` | `{ url }` signed | `imports:read` | | |
| `import_job.commit` | `id`, `confirm_count?` (when > 10 000 groups or destructive options) | ImportJob (queued) | `imports:run` | `import_job.started` (on run) | `NOT_VALIDATED`, `VALIDATION_STALE`, `ERRORS_PRESENT` (abort_on_first_error policy with errors), `CONCURRENCY_LIMIT` (queued instead; not an error — returns queued) |
| `import_job.validate_and_commit` | `id` | ImportJob | `imports:run` | | |
| `import_job.cancel` | `id` | ImportJob | `imports:run` (creator or Store admin) | `import_job.canceled` | `STATE_TRANSITION` |
| `import_job.undo` | `id`, `mode: skip_conflicts\|overwrite` | ImportJob (undoing) | `imports:run` + importer permissions | `import_job.undone` | `UNDO_EXPIRED`, `UNDO_NOT_SUPPORTED` |
| `import_job.delete` | `id` (terminal states) | ok (file & errors purged; undo no longer possible) | `imports:run` | | |
| `import_mapping_template.list/get/create/update/delete` | `name`, `entity_type`, `source_format`, `headers`, `mapping`, `file_settings`, `mode`, `match_key`, `options`, `is_shared` | template | `imports:run` (own; shared edit by any `imports:run`) | | `UNIQUE` |
| `import_mapping_template.save_from_job` | `job_id`, `name`, `is_shared` | template | `imports:run` | | |
| `migration.create` | `platform: shopify\|woocommerce\|magento\|saleor`, `method: csv\|api`, `connection_id?`, `channel_map`, `locale_map`, `warehouse_map`, `options {product_type_strategy, tags_as_groups, sale_dates_as_promotion, import_relations, historic_orders, generate_redirects, media_base_url}` | parent ImportJob + planned children | `imports:run` + all child importer permissions | `import_job.created` | `CONNECTION_INVALID` |
| `migration.attach_file` | `migration_id`, `entity_type`, `file_asset_id` | child job | `imports:run` | | `FORMAT_NOT_RECOGNIZED` (adapter header check) |
| `migration.validate_all` / `migration.run` / `migration.get` | `migration_id` | parent + children summary | `imports:run` | | |

### 9.2 Exports

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `export_job.exporters` | — | registry (§8.7.1) incl. layouts, formats, incremental support | `exports:read` | | |
| `export_job.field_catalog` | `entity_type`, `options` | `[FieldDef]` with `permission` flags (unavailable fields marked) | `exports:read` | | |
| `export_job.create` | `entity_type`, `scope`, `filter?`, `search?`, `ids?`, `sort?`, `channel_id?`, `fields`, `layout?`, `format`, `options?`, `link_ttl_days?`, `notify?` | ExportJob (queued) | `exports:run` + exporter permissions | `export_job.created` | `FIELD_PERMISSION_DENIED`, `INVALID` (filter), `CONCURRENCY_LIMIT` (queued) |
| `export_job.get` / `list` | | ExportJob (+ `download_url` when completed & not expired) | `exports:read` or creator | | |
| `export_job.cancel` | `id` | | `exports:run` | `export_job.canceled` | |
| `export_job.refresh_link` | `id`, `ttl_days?` | `{ url, expires_at }` | `exports:read` + exporter read permissions (re-checked) | | `EXPIRED` |
| `export_job.delete` | `id` | ok (file purged) | `exports:run` | | |
| `export_schedule.list/get` | | | `exports:read` | | |
| `export_schedule.create` | definition + `cron`, `timezone`, `mode`, `destination_type`, `destination` (secrets as plaintext once → stored as secret_ref) or `integration_connection_id`, `file_name_template`, `compress` | ExportSchedule | `exports:schedule` + exporter permissions | `export_schedule.created` | `DESTINATION_INVALID`, `CRON_INVALID`, `PLAN_LIMIT_EXCEEDED` (frequency/count), `RECIPIENT_NOT_ALLOWED` |
| `export_schedule.update` | fields | | `exports:schedule` | `export_schedule.updated` | |
| `export_schedule.delete` | `id` | | `exports:schedule` | `export_schedule.deleted` | |
| `export_schedule.test_destination` | `id` or inline destination | `{ ok, message, latency_ms }` (writes a 0-byte `.test` file or sends test webhook/email) | `exports:schedule` | | `DESTINATION_UNREACHABLE`, `AUTH_FAILED`, `HOST_KEY_MISMATCH` |
| `export_schedule.run_now` | `id` | ExportJob | `exports:schedule` | | |
| `export_schedule.enable` / `disable` | `id` | | `exports:schedule` | | |

### 9.3 Bulk operations

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `bulk_operation.types` | `target_entity_type?` | catalog with params JSON schemas, undo support, destructive flag | authenticated | | |
| `bulk_operation.create` | `operation_type`, `selector`, `params`, `title?`, `idempotency_key?`, `priority?` | BulkOperation (draft) | `imports:run` + handler permissions | | `INVALID`, `UNKNOWN_OPERATION`, `CHANNEL_NOT_ALLOWED`, `PLAN_LIMIT_EXCEEDED` (items) |
| `bulk_operation.update` | `id`, `params?`, `selector?` (draft/previewed only) | BulkOperation (draft) | same | | `STATE_TRANSITION` |
| `bulk_operation.preview` | `id` | BulkOperation (preview) | same | | |
| `bulk_operation.start` | `id`, `confirm_count?`, `skip_preview?` (API only) | BulkOperation (queued) | same | `bulk_operation.started` (on run) | `PREVIEW_STALE`, `CONFIRMATION_REQUIRED`, `PERMISSION_DENIED` |
| `bulk_operation.get` / `list` | filter `{operation_type, target_entity_type, status, created_by, created_at}` | | read permission on target resource (own always) | | |
| `bulk_operation.items` | `id`, `filter {status, undo_status, error_code}`, pagination | items (with entity labels) | same | | |
| `bulk_operation.cancel` | `id` | | creator or Store admin | `bulk_operation.canceled` | |
| `bulk_operation.retry_failed` | `id` | new BulkOperation with failed/conflict items as `ids` selector, same params | `imports:run` + handler permissions | | |
| `bulk_operation.undo` | `id`, `mode` | BulkOperation (undoing) | `imports:run` + handler permissions | `bulk_operation.undone` | `UNDO_EXPIRED`, `UNDO_NOT_SUPPORTED`, `STATE_TRANSITION` |
| `bulk_operation.run` | `operation_type`, `selector`, `params`, `confirm_count?` | BulkOperation (queued) — convenience create+preview+start for API/automation | `imports:run` + handler permissions | | |

### 9.4 MCP specifics
- Tools for all ops above. `import_job_commit`, `bulk_operation_start`, `bulk_operation_undo` with destructive operation types, `export_schedule_create` are annotated `destructiveHint` where applicable; `import_job_undo` too.
- MCP policy: `bulk_operation_start` from an MCP session **requires** a preview created within the same session (no `skip_preview`), and when `requires_confirmation` the tool returns `CONFIRMATION_REQUIRED` with `details.confirm_count` so the agent must echo it after obtaining user consent.
- Composite tools:
  - `catalog_bulk_update_prices` (`selector` (filter/ids/skus), `channel`, `change` e.g. "-15%", `rounding`, `compare_at`, `guards`, `dry_run=true`) → create+preview; with `dry_run=false` and `confirm_count` → start.
  - `import_from_rows` (`entity_type`, `rows: [{field: value}] ≤ 1 000`, `mode`, `match_key`) → builds an in-memory JSONL import, validates and returns errors; `commit=true` commits.
  - `export_and_get_link` (`entity_type`, `filter`, `fields`, `format`, wait ≤ 60 s) → signed URL.

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload notes |
|---|---|---|
| `import_job.created` | create | `{ id, entity_type, source_format, title, file: {name, bytes} }` |
| `import_job.validated` | dry run done | `{ id, counts.dry_run, error_count, warning_count }` |
| `import_job.started` | commit begins running | `{ id, bulk_operation_id, total_groups }` |
| `import_job.completed` | terminal success / with errors | `{ id, status, counts.commit, error_report_url? (signed 24 h), duration_ms }` |
| `import_job.failed` | terminal failure | `{ id, failure_code, failure_message, counts }` |
| `import_job.canceled` | cancel | `{ id, processed_rows }` |
| `import_job.undone` | undo finished | `{ id, undo_counts }` |
| `export_job.created` / `export_job.completed` / `export_job.failed` / `export_job.canceled` | lifecycle | completed: `{ id, entity_type, rows, bytes, download_url (signed, ttl = link ttl), expires_at }` |
| `export_job.delivered` / `export_job.delivery_failed` | scheduled delivery | `{ id, schedule_id, destination_type, destination_ref, attempts, error? }` |
| `export_schedule.created` / `updated` / `deleted` / `disabled` | | `disabled`: `{ id, reason }` |
| `bulk_operation.started` / `completed` / `failed` / `canceled` / `undone` | lifecycle | `{ id, operation_type, target_entity_type, title, counts, undo_expires_at }` |

Per-entity domain events (e.g. `product.updated`, `variant.price_changed`, `stock.updated`, `customer.group_membership_changed`) are emitted by owning modules for every item with `correlation_id = bop_<id>` (imports: the commit bulk operation id).

### 10.2 Consumed
| Event | Action |
|---|---|
| `asset.ready` / `asset.processing_failed` (F09) for import media | Attach media / append `MEDIA_DOWNLOAD_FAILED` warning to the job |
| `member.removed` / role changes (F02) | Re-evaluate `export_schedule` owners (disable on permission loss) |
| `subscription.plan_changed` (F03) | Re-validate schedule frequencies & concurrency caps |
| `integration_connection.deleted` (F24) | Disable schedules / fail migrations using it |

---

## 11. Permissions

| Code | Grants | Default roles |
|---|---|---|
| `imports:read` | View all import jobs, errors, templates, migration summaries (own jobs visible without it) | Store admin, Catalog manager, Read-only |
| `imports:run` | Create, configure, validate, commit, cancel, undo imports & migrations; run bulk operations; manage mapping templates (always in addition to the importer's / handler's entity permissions) | Store admin, Catalog manager, Marketing manager (customers/vouchers importers need their entity permissions) |
| `exports:read` | View all export jobs and schedules; download others' exports (entity read permissions re-checked) | Store admin, Read-only (metadata only) |
| `exports:run` | Run exports (plus exporter permissions; PII requires `customers:export`; cost requires `products:read_cost`) | Store admin, Catalog manager, Marketing manager, Order manager |
| `exports:schedule` | Manage scheduled exports & destinations | Store admin, Developer |

Bulk operations introduce **no new permission resource** (aligned with the F02 catalog): starting, retrying and undoing require `imports:run` **plus** the handler's target permissions (e.g. `products:write`); viewing requires read permission on the target resource (own operations always visible); undo re-checks the same permissions per item.

---

## 12. Dashboard UI

Navigation (F25): **Data** section (or Settings → Data) → *Job center* (`/jobs`), *Imports* (`/jobs/imports/new`), *Exports* (`/jobs/exports`), *Scheduled exports* (`/jobs/schedules`), *Migrations* (`/jobs/migrate`), *Mapping templates* (`/jobs/templates`). A global **jobs indicator** in the header (F25) shows running jobs with mini progress and opens a popover listing the 5 most recent jobs.

### 12.1 Job center (`/jobs`)
- Tabs: **All**, **Imports**, **Exports**, **Bulk operations**, **Scheduled exports**, **Migrations**.
- Columns: Type icon (import/export/bulk/migration), Title, Entity, Status pill (Queued, Analyzing, Needs mapping, Validating, Ready to import, Running nn %, Completed, Completed with errors, Failed, Canceled, Undoing, Undone, Partially undone, Expired), Progress bar (rows/items done/total, ETA), Results (e.g. "3 400 updated · 12 errors"), Started by (avatar), Started (relative), Duration, Undo available (countdown "6 d left").
- Row actions (contextual): Open, Continue setup (imports awaiting mapping), Cancel, Download file (exports), Download error report, Retry failed (bulk), Undo, Delete.
- Filters: Type, Entity, Status, Started by (me / anyone), Date range. Sort: Started (default desc), Duration.
- Live updates via dashboard live channel (or 5 s polling).
- Empty state: "No jobs yet. Import data, export lists, or run bulk changes from any list." + [Import data] [Start a migration].

### 12.2 Import wizard (`/jobs/imports/new?entity=products`)
Stepper (left rail), each step validates before continuing; state persists (job record) so users can leave and resume.

1. **What to import** — entity cards (Products & variants, Categories, Collections, Brands, Customers, Inventory, Price lists, Voucher codes, Gift cards, Loyalty balances, Redirects, Translations, Pages, Asset metadata), each with description, link "Download template" (CSV/XLSX, "with examples" toggle) and "View column reference" (side panel with field catalog table: key, label, type, required, example, allowed values; search). Option card "Migrating from another platform?" → migration wizard.
2. **Upload** — drop zone (CSV, TSV, XLSX, JSON, JSONL, XLIFF, ZIP ≤ limits) using F09 multipart upload with progress; or "Choose from media library" (System/Imports); file summary (name, size, detected format). Errors: "This file is 1.4 GB; the maximum is 1 GB", "Unsupported file type".
3. **File settings** — shown with detected values and confidence: Encoding (select; preview updates; warning if confidence < 60 %: "Check special characters below"), Delimiter, Quote, Header row (number), Sheet (XLSX), Decimal separator, Date format, Timezone, Multi-value separator, Path separator. **Preview table** of first 20 rows rendered with current settings (bad characters highlighted).
4. **Map columns** — two-column list: Source column (header + 3 sample values) → Target field (searchable combobox grouped by catalog groups; dynamic groups "Prices by channel", "Stock by warehouse", "Attributes", "Translations"); confidence badges (Auto: exact / Auto: suggested / Manual); "Ignore" option; per-column **Transform** button (modal: ordered transforms list with live preview of 5 samples → result); **Constants** section ("Set for every row": target + value editor); **Combine columns** action. Top bar: **Apply template** (select; auto-applied when header signature matches with banner "Template 'Supplier X' applied"), **Save as template** (name, shared toggle). Validation: "Required field 'SKU' is not mapped", "Two columns map to 'price:pl'", "You don't have permission to import cost prices (column 'Koszt')".
5. **Options** — Mode (Create new only / Update existing only / Create and update), Match records by (radio of allowed keys with explanation), Empty cells (Leave unchanged / Clear values), Errors (Skip failed rows / Stop on first error / Stop if more than [10] % fail), importer-specific options (e.g. products: create missing categories/brands/tags/attribute values, media replace/append, stock set/adjust, remove variants not in file (danger), publish new products to channels; customers: consent attestation checkbox (required when consent columns mapped), send welcome emails toggle (off; warning), address validation), Undo window (days), Notify me by email when done.
6. **Review (dry run)** — runs validation with progress; result: counts cards (Will create · Will update · Unchanged · Will skip · Errors · Warnings), **Dependencies** panel ("Will also create: 4 categories, 2 brands, 17 attribute values" expandable list), **Sample changes** table (first 20 groups: key, action, field-level before → after diff), **Errors** table (row #, sheet row, key, column, code, message, value; filters by code/severity; "Download error report"). Buttons: Back to mapping, Re-validate, **Import n records** (disabled if policy forbids errors; confirmation modal for > 10 000 groups requiring typing the number, or destructive options).
7. **Import** — progress view (rows processed, rate, ETA, live counts), Cancel button (confirm "Rows already imported stay; you can undo them later"). Leaving the page keeps the job running.
8. **Results** — summary, errors table, Download error report, **Undo import** (with expiry date; modal shows "Changes made by others since will not be reverted (conflicts)"), "Save mapping as template", links to affected entities list (e.g. products list filtered by `bulk_operation_id`).

### 12.3 Import job detail (`/jobs/imports/{id}`)
Header with title, status, entity, file (download original), created by/at. Tabs: **Summary** (counts, settings, mapping (read-only table), options), **Errors & warnings** (table + filters + download), **Changes** (bulk_operation items: entity link, action, status, before/after diff drawer, undo status), **Activity** (status transitions, audit entries).

### 12.4 Migration wizard (`/jobs/migrate`)
1. **Platform** — cards: Shopify, WooCommerce, Magento 2, Saleor (logos); method toggle per platform: *Connect via API* (F24 connection setup inline: Shopify app install/OAuth, Woo consumer key/secret + store URL, Magento integration token + URL, Saleor API URL + app token) or *Upload export files* (checklist of expected files per entity with how-to links).
2. **Mapping** — Channels (source publications/websites/store views → target channels; currency check), Locales (store views/languages → locales), Warehouses/locations → warehouses, Product type strategy (by type / single type / by attribute set (Magento)), Customer tags → groups toggle, Sale dates → promotions toggle, Import relations (upsells/cross-sells), Historic orders toggle (date range), Generate legacy URL redirects toggle + old domain(s), Media base URL (Magento).
3. **Entities** — checklist in dependency order with counts fetched from source (API) or from uploaded files; files dropzone per entity (CSV method) with format recognition ("Recognized as Shopify product export ✓").
4. **Dry run** — per-entity results accordion (counts, errors, dependency creates) + global summary; "Fix mapping" links per entity.
5. **Run** — sequential progress per entity; overall ETA; pause between entities option.
6. **Done** — summary report (downloadable PDF/CSV): created entities, skipped items with reasons, manual follow-ups (e.g. "Shopify gift card codes are masked — 120 new codes generated; mapping file attached", "Bundles not migrated: 4"), redirects created, next steps checklist (set up payments F16, shipping F17, taxes F12, verify storefront).

### 12.5 Export dialog (launched from any list's **Export** button, or `/jobs/exports/new`)
Modal with sections:
- **Rows**: radio *Current filter (N rows)* (shows active filter chips) / *Selected rows (M)* / *All {entity} (T)*.
- **Format**: CSV, XLSX, JSON, JSONL (+ XLIFF for translations); layout select when exporter offers several (e.g. Orders: one row per order / per line).
- **Fields**: preset select (Re-importable, Basic, Pricing, Inventory, Translations, saved presets) + field picker (searchable tree with group checkboxes; dynamic groups: channels, warehouses, locales, attributes multi-selects); unavailable fields disabled with lock tooltip ("Requires permission: View cost prices"). Drag to reorder selected columns. "Save as preset".
- **Options** (collapsed): header keys/labels, encoding (UTF-8, UTF-8 with BOM for Excel, Windows-1250, Windows-1252), delimiter, decimal separator, date format, rich text as, compress, link validity days.
- **Delivery**: Download when ready (default; email + in-app notification) / **Schedule recurring export** toggle → expands schedule form (12.7 fields).
- Footer: estimated size/time hint; [Cancel] [Export].
- After submit: toast "Export started — we'll notify you when it's ready" with link to job; small exports (< 5 000 rows) show an inline progress and auto-download when done (≤ 30 s).

### 12.6 Export job detail
Status, entity, scope (filter chips), fields list, format/options, rows, file size, download button (refresh link if expired but within 30 days), delivery log (scheduled), created by/at.

### 12.7 Scheduled exports (`/jobs/schedules`)
- List columns: Name, Entity, Format, Schedule (human-readable cron "Every day at 02:00 (Europe/Warsaw)"), Destination (icon + summary e.g. "SFTP sftp.partner.com:/inbound"), Mode (Full / Changes only), Last run (status + time), Next run, Owner, Enabled toggle.
- Actions: New schedule, Run now, Edit, Duplicate, Test destination, Disable/Enable, Delete.
- **Editor**: Name; Export definition (entity, filter builder (same as list filter UI), fields, format, options — reuse export dialog components); Mode (Full / Changes since last successful run, if supported); Schedule (frequency presets: Hourly, Daily at, Weekly on … at, Monthly on day … at, Custom cron (validated, shows next 5 run times)); Timezone; Destination (type tabs with forms per §8.8.1; secrets inputs write-only with "Saved ••••1234" display and Replace button; SFTP host key fingerprint field with "Fetch fingerprint" helper that shows the server's key for confirmation); File name template with variables chips and preview; Compression; **Test destination** button (result inline); Owner (defaults to me; admins can change).
- Validation messages: "Your plan allows exports at most once per hour", "Host key fingerprint is required for SFTP", "Recipients must be members of your organization or use a verified domain".

### 12.8 Bulk action dialogs (launched from list selection bars; F25 provides the selection model incl. "Select all N matching filter")
Common anatomy (right-side drawer or modal):
1. **Configure** — operation-specific form (below); header shows "Applies to 3 412 products (filter: Category = Suits, Status = Active)".
2. **Preview** — affected count (and "estimated" badge for > 5 000), excluded counts with reasons (no permission for channel DE · 34 below cost guard · 12 unchanged), sample table (entity, field, before → after, highlight), warnings list.
3. **Confirm** — summary sentence; for > 1 000 items or destructive ops a text input "Type 3412 to confirm"; undo availability note ("You can undo this for 7 days").
4. **Progress** — live progress, Cancel.
5. **Result** — counts; failed items table (entity, error) with **Retry failed**; **Undo**; link "View changed products".

Operation forms:
- **Change prices**: Channels (multi-select, restricted to user's channels), Price field (Price / Compare-at / Cost), Method (Increase/decrease by % · by amount · Set to amount · % off compare-at price · Copy from channel), Value (signed number input with currency suffix), Rounding (None · To nearest 0.05/0.10/0.50/1/5/10 · Price ending in .99/.95/.00/9.99 with direction nearest/up/down), Compare-at handling (Keep · Set to old price (show as sale) · Clear · Clear if not higher), Guards (Minimum price; Never below cost (requires cost permission); Max change %), Variant filter (SKU pattern; attribute values), live **example** row "849.15 → 848.99".
- **Publish / Unpublish**: Channels; Publish date/time (now / schedule); Visible in listings; Available for purchase from; Remove channel listing (unpublish only, danger).
- **Status**: Draft / Active / Archived.
- **Categories**: Add to (tree multi-picker), Remove from (tree multi-picker), Set primary (tree single-picker).
- **Collections**: Add / Remove (manual collections picker).
- **Tags**: Add (tag input with create), Remove.
- **Brand**: Brand select (or "Remove brand").
- **Attribute values**: Attribute select (only attributes assigned to all selected products' types; mixed types → warning and items without the attribute skipped), Mode (Replace / Add / Remove / Clear), Value editor by input type (F06 components).
- **Change product type**: Target type select; mapping table (Source attribute (level) → Target attribute select with compatibility icon (green same type / amber converted / red incompatible)); value mapping sub-table for choice attributes (source value → target value select / Create / Drop); "Drop unmapped attributes" checkbox with list of attributes that will lose values; variant warnings ("12 products have multiple variants but the target type has no variants — they will be skipped").
- **Delete / Archive**: explanation of soft delete & restore window; items F07 refuses to delete (e.g. referenced by open orders) are reported as per-item failures with the F07 error code.
- **Adjust stock**: Warehouse select, Mode (Set to / Add / Subtract), Quantity, Reason (select from F10 reasons), Note.
- **Customer groups**: Add to groups / Remove from groups (static groups multi-select).
- **Generate voucher codes** (from a voucher detail page): Count, Pattern builder (segments: literal text, digits #, letters ?, mixed *) with live sample codes and collision-safety indicator ("Safe for 50 000 codes" / "Too short: add 2 random characters"), Character set (Safe / Full), Case, Usage limit per code, Active, Expiry, "Download codes when finished".
- **Media** (from media library): Move to folder, Add/remove tags, Visibility, License, Delete, Generate alt text.
- **Pages/Redirects**: Publish/unpublish/delete; enable/disable/delete redirects.

Validation messages: "Select at least one channel", "Value must be between −99 and 1000 %", "Rounding to .99 requires a non-zero price", "You cannot change prices in channel DE", "Pattern produces only 4 096 combinations — not enough for 50 000 codes".

### 12.9 Mapping templates (`/jobs/templates`)
List: Name, Entity, Source format, Columns (count), Shared (badge), Used (count, last used), Owner. Actions: Rename, Duplicate, Share/Unshare, Delete, View (read-only mapping table + transforms). Empty state: "Save a column mapping during import to reuse it next time."

### 12.10 Entity history integration
Entity detail pages (product, customer, …) show in their activity timeline entries like "Updated by bulk operation 'Price −15 % in PL' (Undo available)" linking to the operation (data from `bulk_operation_item` index by entity).

---

## 13. Edge cases & failure modes

| Case | Behavior |
|---|---|
| CSV saved by Excel in Windows-1250 with `;` and decimal commas | Detected (§8.2); user confirms encoding preview |
| UTF-8 file with BOM and quoted multiline cells | Parsed correctly (RFC 4180 with embedded newlines) |
| Inconsistent column counts on some rows | Row error `ROW_COLUMN_COUNT_MISMATCH` (row skipped), file continues |
| Duplicate headers | Disambiguated as `Header (2)`; mapping shows both |
| Same SKU twice in file (different groups) | Second occurrence `DUPLICATE_KEY_IN_FILE` error (first wins) |
| Rows of one product not contiguous | Supported (grouping pre-pass); preview shows row ranges |
| Product type changes between import dry run and commit | Commit re-resolves; affected groups fail `VALIDATION_STALE_GROUP`; job completes with errors |
| User loses permission mid-import | Per-group permission check fails → `PERMISSION_DENIED` items; job continues for others |
| Worker crash at 60 % | Resumed from first pending item (idempotent); no duplicates |
| Media URL 404 | Warning `MEDIA_DOWNLOAD_FAILED` (product created without that image) unless `media_required` |
| Price column for channel the product isn't listed in | Creates variant channel listing (and product channel listing unpublished) — warning `CHANNEL_LISTING_CREATED` |
| Price with 3 decimals for PLN | `PRECISION_EXCEEDED` unless `round_money` |
| Currency symbol mismatch ("19 EUR" in PLN channel) | `CURRENCY_MISMATCH` |
| `stock:<wh>` for warehouse not assigned to any channel | Applied, warning `WAREHOUSE_NOT_IN_CHANNEL` |
| Customer consent `subscribed` over existing `unsubscribed` | Blocked by default (`CONSENT_DOWNGRADE_BLOCKED` warning) |
| Customer email casing differs | citext match (case-insensitive) |
| Gift card balance > initial | `INVALID` (`BALANCE_EXCEEDS_INITIAL`) |
| Import undo after products were used in orders | Created products: delete skipped (`DEPENDENCY` → `skipped_not_undoable`); updated fields restored if unchanged |
| Undo of price change after a later bulk changed same prices | Conflict items skipped (mode skip_conflicts); overwrite mode available with confirmation |
| Two bulk ops on catalog started concurrently | Second queued (same concurrency key) — UI shows "Waiting for 'Import products' to finish" |
| Bulk op with 1.2 M items on plan cap 1 M | `PLAN_LIMIT_EXCEEDED` at create (count) — narrow the filter |
| Filter matches different set at start vs preview | Start re-counts; if differs > 5 % from preview, `PREVIEW_STALE` (re-preview required) |
| XLSX with formulas without cached values | Cell error `FORMULA_NOT_EVALUATED` |
| XLSX dates stored as text | Parsed with `date_format` |
| Export of 3 M orders lines to XLSX | Split into 3 sheets / multiple files zipped (BR-F23-23) |
| Export field selected but permission revoked before run | Job fails fast `FIELD_PERMISSION_DENIED` |
| CSV injection in product name `=HYPERLINK(...)` | Exported as `'=HYPERLINK(...)` |
| SFTP host key changed | Delivery fails `HOST_KEY_MISMATCH` (no retry), schedule failure count++, owner notified |
| S3 credentials rotated | `AUTH_FAILED`; retries; after 5 runs disabled |
| Email attachment > 10 MB | Email contains signed link instead |
| Incremental export after failed delivery | Watermark not advanced; next run re-exports the window |
| Migration: Shopify product with > 3 options or > 100 variants (new Shopify limits 2 048) | Supported up to platform max variants 2 000 per product (01 §15); above → product skipped `TOO_MANY_VARIANTS` |
| Migration: WooCommerce variation without SKU | SKU generated `{parent-slug}-{n}` + warning |
| Migration: Magento configurable child also sold standalone | Becomes variant; warning `STANDALONE_CHILD_MERGED` |
| Translation XLIFF from agency with modified block structure | `XLIFF_TAG_MISMATCH` per unit; other units import |

### 13.1 Import/bulk error code catalog (row/item level)

`ROW_COLUMN_COUNT_MISMATCH`, `REQUIRED`, `INVALID_NUMBER`, `INVALID_BOOLEAN`, `INVALID_DATE`, `INVALID_ENUM`, `INVALID_EMAIL`, `INVALID_PHONE`, `INVALID_URL`, `INVALID_JSON`, `INVALID_GTIN`, `PRECISION_EXCEEDED`, `CURRENCY_MISMATCH`, `UNIT_MISMATCH`, `REFERENCE_NOT_FOUND`, `ATTRIBUTE_NOT_IN_TYPE`, `ATTRIBUTE_VALUE_NOT_FOUND`, `SWATCH_VALUE_REQUIRED`, `ALREADY_EXISTS`, `NOT_FOUND`, `DUPLICATE_KEY_IN_FILE`, `SKU_PRODUCT_MISMATCH`, `TOO_MANY_VARIANTS_FOR_TYPE`, `TOO_MANY_VARIANTS`, `VARIANT_COMBINATION_DUPLICATE`, `PRODUCT_VALUE_CONFLICT` (w), `SLUG_NORMALIZED` (w), `SKU_GENERATED` (w), `MEDIA_DOWNLOAD_FAILED` (w), `CHANNEL_LISTING_CREATED` (w), `COMPARE_AT_NOT_HIGHER` (w), `WAREHOUSE_NOT_IN_CHANNEL` (w), `ON_HAND_BELOW_ALLOCATED` (w), `ADDRESS_INVALID` (w), `CONSENT_SOURCE_REQUIRED`, `CONSENT_DOWNGRADE_BLOCKED` (w), `CONSENT_TIMESTAMP_DEFAULTED` (w), `BALANCE_EXCEEDS_INITIAL`, `FIELD_NOT_SUPPORTED`, `FIELD_PERMISSION_DENIED`, `PERMISSION_DENIED`, `CONFLICT`, `DEPENDENCY`, `VALIDATION_STALE_GROUP`, `OUTDATED_SOURCE` (w), `XLIFF_TAG_MISMATCH`, `FORMULA_NOT_EVALUATED`, `UNSUPPORTED_PRODUCT_KIND` (w), `SALE_DATES_IGNORED` (w), `STANDALONE_CHILD_MERGED` (w), `NO_CHANNEL_LISTING`, `GUARD_MIN_PRICE`, `GUARD_BELOW_COST`, `GUARD_MAX_CHANGE`, `VARIANTS_INCOMPATIBLE`, `UNMAPPED_ATTRIBUTE`, `INCOMPATIBLE_ATTRIBUTE_TYPE`, `PATTERN_TOO_SMALL`, `REDIRECT_LOOP`, `UNIQUE` — plus any owning-module domain code passed through unchanged. (w) = warning.

Job-level: `FILE_UNREADABLE`, `UNSUPPORTED_FORMAT`, `FILE_TOO_LARGE`, `TOO_MANY_ROWS`, `TOO_MANY_COLUMNS`, `ENCODING_UNDETERMINED`, `MAPPING_INVALID`, `MAPPING_INCOMPLETE`, `NOT_VALIDATED`, `VALIDATION_STALE`, `ERRORS_PRESENT`, `ERROR_THRESHOLD_EXCEEDED`, `FAILURE_RATE_EXCEEDED`, `PREVIEW_STALE`, `CONFIRMATION_REQUIRED`, `UNDO_EXPIRED`, `UNDO_NOT_SUPPORTED`, `CONCURRENCY_LIMIT`, `PLAN_LIMIT_EXCEEDED`, `DESTINATION_INVALID`, `DESTINATION_UNREACHABLE`, `AUTH_FAILED`, `HOST_KEY_MISMATCH`, `RECIPIENT_NOT_ALLOWED`, `CRON_INVALID`.

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Throughput | Products import ≥ 200 variant rows/s sustained (without media), customers ≥ 500 rows/s, inventory ≥ 1 000 rows/s; dry run ≥ 2× commit speed; bulk price change ≥ 100 items/s default (≤ 1 000 by plan) |
| Scale | 1 000 000-row imports processed with bounded memory (streaming parse; group index spilled to disk/temp table); exports streamed |
| Latency | Analyze step ≤ 10 s for 100 MB CSV (sampling + streaming row count); dry-run progress updates ≥ every 2 s |
| Isolation | Per-env fair scheduling; one env's jobs cannot starve others (global worker pool with per-env concurrency caps, BR-F23-48) |
| Back-pressure | Adaptive throttling on DB/outbox lag (BR-F23-49) |
| Durability | Job state persisted; resumable after crash; files in F09 object storage |
| Security | Files private; signed links; secrets write-only (`secret_ref`); SSRF protection for media URLs (F09) and API migrations (connector hosts only); CSV injection guard; email destinations restricted; all job actions audited (F02) with job id; MCP requires preview + confirmation for large/destructive ops |
| Privacy | Customer exports require `customers:export`; exports containing PII are flagged `contains_pii` in job record & notification; GDPR erasure (F14) does not rewrite retained import files or error reports; these are deleted with the job at 30 days (documented in the privacy notice); undo snapshots containing PII expire with `bulk_operation.expires_at` (60 days) |
| Retention | Import/export jobs + files 30 days; error rows 30 days; bulk operation items 60 days (summary 1 year); mapping templates indefinitely; schedules until deleted |
| Observability | Metrics: rows/s per importer, error rates by code, queue wait time, undo usage, delivery success rate per destination type; traces per job |
| Limits | §6.1 BR-F23-02; exports ≤ 10 000 000 rows; scheduled exports per env (plan: 0 / 5 / 20 / 100); bulk items ≤ 1 000 000; voucher codes per op ≤ 1 000 000 |

---

## 15. Acceptance criteria

- **AC-F23-01** Given a Windows-1250 CSV with `;` delimiter and decimal commas, when uploaded, then detection proposes encoding windows-1250, delimiter `;`, decimal `,`, and the preview shows Polish characters correctly.
- **AC-F23-02** Given headers equal to native keys (from a re-importable export), when mapping is suggested, then all columns map automatically with "exact" confidence.
- **AC-F23-03** Given a saved template whose header signature matches the uploaded file, then the template is auto-applied (mapping, file settings, mode, options).
- **AC-F23-04** Given a products file with 2 rows sharing `product_slug` and differing `sku`/`attribute:size`, when imported in create mode, then one product with 2 variants is created with per-channel prices and stock per warehouse as given.
- **AC-F23-05** Given `attribute:material` = `Wool|Silk` for a multiselect attribute and `create_missing.attribute_values=false` where `Silk` doesn't exist, then the group fails with `ATTRIBUTE_VALUE_NOT_FOUND` and no part of the product is written.
- **AC-F23-06** Given mode `update` and match key `sku` with a two-column file (`sku`, `price:pl`), then only PLN prices change; other fields untouched; empty price cells leave prices unchanged (`ignore`), `__clear__` cells clear compare-at when mapped to `compare_at:pl`.
- **AC-F23-07** Given a dry run with 12 error rows and policy `skip_row`, when committing, then valid groups are applied, the 12 are reported, status `completed_with_errors`, and the error report CSV contains original columns plus `_row`, `_error_codes`, `_error_messages`.
- **AC-F23-08** Given a committed import, when changing the mapping after dry run and attempting commit, then `VALIDATION_STALE`.
- **AC-F23-09** Given an import that updated 3 400 prices, when undone within 7 days, then prices revert for items whose version equals `entity_version_after`; items edited since are `skipped_conflict`; status `undo_partial` if any were skipped.
- **AC-F23-10** Given a user restricted to channel PL, when importing a file containing `price:de`, then mapping validation fails `FIELD_PERMISSION_DENIED` for that column.
- **AC-F23-11** Given a customers import with consent columns but no `consent_source`, then `CONSENT_SOURCE_REQUIRED`; with source and attestation, then consents are stored with `source=import:<imp_id>:<source>` and no emails are sent.
- **AC-F23-12** Given an inventory import in `set` mode with quantity 10 for a stock of 7, then a `stock_movement` of +3 with reason `import` is written.
- **AC-F23-13** Given a Shopify product CSV with handle rows, options and image-only rows, when migrated, then products/variants/selection attributes/media match the source and `/products/{handle}` redirects to the new product URL.
- **AC-F23-14** Given a WooCommerce CSV with a variable product and 3 variations with sale prices, then variants have `price` = sale price and `compare_at` = regular price.
- **AC-F23-15** Given a Magento CSV with a configurable product and `configurable_variations`, then children become variants with selection attribute values from the mapping; store-view rows become translations.
- **AC-F23-16** Given a product list filtered to 3 412 items, when exporting with the Re-importable preset to XLSX, then the file contains one row per variant with native keys as headers, and re-importing it unchanged yields 0 creates / 0 updates (all unchanged).
- **AC-F23-17** Given a user without `products:read_cost`, then `cost:*` fields are disabled in the export field picker and API export requests including them fail `FIELD_PERMISSION_DENIED`.
- **AC-F23-18** Given an export completed, then the download URL works until `link_expires_at` (7 days) and `export_job.refresh_link` re-issues it until day 30, after which the job is `expired`.
- **AC-F23-19** Given a product name starting with `=`, when exported to CSV, then the cell is prefixed with `'`.
- **AC-F23-20** Given a daily incremental inventory schedule to SFTP, when run, then only rows changed since the last successful snapshot are delivered, written as `.part` then renamed; a failed delivery does not advance the watermark; after 5 consecutive failures the schedule is disabled and the owner notified.
- **AC-F23-21** Given a price change −15 % in PL with rounding ending .99 nearest and `never_below_cost`, when previewed, then the sample shows `849.15 → 848.99`-style results and items below cost are excluded with `GUARD_BELOW_COST`.
- **AC-F23-22** Given a bulk operation of 3 412 items, when starting without `confirm_count`, then `CONFIRMATION_REQUIRED`; with `confirm_count=3412`, then it runs and emits `bulk_operation.completed` with counts; each changed variant emits `variant.price_changed` with `correlation_id = bop_…`.
- **AC-F23-23** Given a running catalog import, when a product bulk operation is started, then it stays `queued` until the import finishes.
- **AC-F23-24** Given `product.change_type` mapping a multiselect with 2 values to a dropdown, then those items fail `INCOMPATIBLE_ATTRIBUTE_TYPE` (or succeed if ≤ 1 value).
- **AC-F23-25** Given `voucher.generate_codes` count 50 000 with pattern `BF26-##-??` (too little entropy), then `PATTERN_TOO_SMALL`; with `BF26-####-????` then 50 000 unique codes are created and a private CSV of codes is available.
- **AC-F23-26** Given an MCP session, when calling `bulk_operation_start` without a preview in the same session, then `PREVIEW_STALE`/`PREVIEW_REQUIRED` error; destructive tools are annotated `destructiveHint`.
- **AC-F23-27** Given a worker crash during commit, when the job resumes, then no group is applied twice and final counts equal a non-crashed run.
- **AC-F23-28** Given an XLIFF 2.0 file for locale `de` with `final` units for product names and descriptions, then translations are imported as published; a unit whose `<pc>` structure doesn't match the source fails `XLIFF_TAG_MISMATCH` while others import.

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F23.1** Import framework core | `import_job`, `import_job_error`, file intake via F09, parsing & detection (CSV/TSV/XLSX/JSON/JSONL), typed value parsing library, mapping schema + transforms + auto-match, mapping templates, dry-run engine, handler contract & registry, error report generation, job API | F09.2 (uploads), F04 core | AC-F23-01–03, 08 |
| **F23.2** Bulk operation framework | `bulk_operation`, `bulk_operation_item`, selector freeze, preview, worker (batching, retries, rate limiting, back-pressure, concurrency keys), cancel, undo engine, retry failed, events, job API | F04 core, F02 RBAC | AC-F23-22, 23, 27 |
| **F23.3** Import commit via bulk ops | Commit pipeline (dependency creates, chunking, savepoints, resume, error policies), import undo, notifications | F23.1, F23.2 | AC-F23-07, 09 |
| **F23.4** Products importer & exporter | Product handler (grouping, attribute parsing per F06, channel listings, stock, media via F09, translations), product/variant exporter (native & aggregated layouts), template file generation | F23.3, F07, F06, F08, F10, F09.8 | AC-F23-04–06, 10, 16 |
| **F23.5** Catalog structure importers | Categories, collections, brands, translations (CSV long/wide + XLIFF 1.2/2.0), pages, menus, asset metadata (+ exporters) | F23.3, F08, F21, F05 | AC-F23-28 |
| **F23.6** Commerce importers | Customers (addresses, consents, password hashes contract), inventory, price lists, voucher codes, gift cards, loyalty balances, redirects (+ exporters) | F23.3, F14, F10, F12, F13, F19 (consents), F20, F21 | AC-F23-11, 12 |
| **F23.7** Export engine | `export_job`, exporter registry, field catalogs & permissions, streaming writers (CSV/XLSX/JSON/JSONL/XLIFF), splitting, CSV injection guard, links & expiry, generic exporter | F09 (private assets), F23.1 (typed formatting) | AC-F23-17–19 |
| **F23.8** Scheduled exports | `export_schedule`, scheduler, destinations (email, SFTP, S3, GCS, Azure, webhook), test destination, incremental watermark, retries/auto-disable | F23.7, F24 (optional connections), F19 (email sending) | AC-F23-20 |
| **F23.9** Bulk operation catalog — catalog ops | price change (rounding, guards, copy-from-channel), publish/unpublish, status, categories, collections, tags, brand, attribute values, change type, set fields, delete | F23.2, F07, F08, F06, F12 (FX) | AC-F23-21, 24 |
| **F23.10** Bulk operation catalog — other ops | inventory adjust, customer groups/fields, voucher code generation, gift card fields, asset ops (F09), page/redirect ops (F21), translation copy | F23.2, F10, F14, F13, F09, F21 | AC-F23-25 |
| **F23.11** Migration adapters | Migration plan job, Shopify/WooCommerce/Magento/Saleor CSV adapters, API pull adapters via F24 connectors, legacy redirect generation, historic orders via F18 `order.import` | F23.4–F23.6, F24 connectors, F18 | AC-F23-13–15 |
| **F23.12** Dashboard: job center, import wizard, export dialog | §12.1–12.3, 12.5, 12.6, 12.9, header jobs indicator, entity history integration | F23.1–F23.7, F25 | UI per §12 |
| **F23.13** Dashboard: bulk dialogs, schedules, migration wizard | §12.4, 12.7, 12.8 | F23.8–F23.11 | |
| **F23.14** MCP composites | `catalog_bulk_update_prices`, `import_from_rows`, `export_and_get_link`, MCP preview/confirmation policy | F23.2, F23.4, F23.7 | AC-F23-26 |

Parallelism: F23.1 ∥ F23.2 ∥ F23.7 initially; then F23.3; then importer slices F23.4/F23.5/F23.6 and bulk catalogs F23.9/F23.10 in parallel; F23.11 last.

---

## 17. Open questions

1. **NEW table** `export_schedule` (proposed prefix `exs`) is not in the registry — request addition.
2. **Prefix for `import_mapping_template`**: registry lists none; API needs one — propose `imt`.
3. **Permission catalog alignment (F02):** bulk operations are gated by `imports:run` + target permissions (as in the F02 catalog). `exports:schedule` is introduced here and is missing from the F02 catalog — request addition (alternative: gate schedules by `exports:run` + Store admin role).
4. **F14 password hash import** (`bcrypt`, `argon2id`, `pbkdf2_sha256`, `phpass`, `magento2_*`) with rehash-on-login — F14 must support it or customer migrations force password resets.
5. **F18 `order.import` contract** for historic orders (no side effects, `origin=import`, preserved legacy numbers optional) — confirm F18 owns it.
6. **F06 parse contract**: F06 must expose `parse_value(attribute, string)` and `format_value(attribute, value)` for round-trip of every input type (incl. any types beyond Saleor's 12).
7. **Webhook volume from bulk ops**: per-item domain events can flood webhook consumers; propose an F04 subscription filter "exclude events with correlation prefix `bop_`" or a coalesced `*.bulk_updated` event — F04 decision.
8. **F19 trigger filter** to exclude imported records from journeys (BR-F23-09) by default — confirm in F19.
9. Should imports support **scheduled/recurring imports from URL/SFTP** (supplier feeds) in F23, or is that F24's integration sync? Proposal: F24 (`integration_sync_job`) reusing F23 import pipeline.
10. **Email recipients for scheduled exports** outside the organization — current rule restricts to members/verified domains; confirm compliance stance.
11. Per-code expiry for voucher codes (`voucher_code.expires_at`) — depends on F13 model.
