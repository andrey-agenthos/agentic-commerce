# F04 — Developer Platform: API Keys, Admin/Storefront API, OAuth, MCP, Webhooks, Apps, Event Bus

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-11, C-19, R-01, R-02, R-03, R-18, C-21, C-22, C-24, C-25, C-26**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Owner module:** F04 · **Layer:** 0 (platform core) · **Dashboards:** Organization + Store

> Conforms to `01-conventions.md` (normative) and `02-entity-registry.md` (normative). Where this spec refines a convention it says **"Refinement of 01 §x"**; where it deviates it says **"Deviation from 01 §x"** with justification.

---

## 1. Summary

### 1.1 Purpose

F04 is the programmable surface of the platform. It owns **how anything outside the core talks to the core** and **how the core tells the outside world what happened**:

1. **Credentials** — organization API keys, environment API keys (secret / publishable / restricted), personal access tokens (PATs), app tokens, OAuth 2.1 access/refresh tokens.
2. **OAuth 2.1 authorization server** — authorization code + PKCE, dynamic client registration (RFC 7591), client ID metadata documents, consent with org/store/environment + scope selection, refresh rotation, introspection, revocation, discovery metadata.
3. **API conventions & gateway** — Admin API and Storefront API: authentication per credential type, environment/channel/locale selection, rate limiting (token bucket + query cost), pagination, filter grammar, sorting, idempotency, optimistic locking, error model and the full standard error-code list, request IDs, dated API versioning & deprecation, Storefront CDN caching with event-driven purge, CORS.
4. **MCP server** — enabled by default for every environment (plus one organization-level endpoint): streamable HTTP transport, OAuth/API-key/PAT auth, automatic tool generation from the Admin operation registry, toolsets, resources, prompts, curated composite tools, dry-run, confirmations, permission narrowing, rate limits/quotas, full audit.
5. **Webhooks** — async endpoints with subscriptions, filter expressions, payload shaping, Standard-Webhooks-compatible HMAC signing, retries with jitter, auto-disable, replay (single & bulk), delivery logs, test send; **synchronous extension points** registry with timeouts, schemas, fail-open/fail-closed and circuit breakers.
6. **Apps** — manifest, install/uninstall, permissions consent, app tokens, metadata namespaces, dashboard extension mount points, iframe bridge protocol, marketplace vs custom apps, health/problems.
7. **Event bus** — `domain_event` transactional outbox, per-subject ordering, consumer cursors, retention, replay, event schema registry & versioning.
8. **Developer logs & tools** — API request logs (sampled, redacted), webhook delivery logs, MCP logs, event explorer, test event sender, webhook simulator, API explorer, MCP inspector.
9. **Developer settings UI** in the store dashboard and organization dashboard.

### 1.2 In scope

Everything listed above, including the **Operation Registry** (the single machine-readable catalog of every Admin/Storefront operation that drives API docs, permission checks, MCP tool generation and the API explorer).

### 1.3 Out of scope

| Topic | Owner |
|---|---|
| Dashboard user login, sessions, MFA, SSO | F01 |
| Roles, permission catalog storage, audit log table, environments/domains, maintenance mode | F02 |
| Plans, entitlements, usage meters, quota enforcement data | F03 (F04 *reports* usage and *reads* limits) |
| Customer (shopper) authentication / customer access tokens | F14 (F04 only defines how the token is passed) |
| Built-in third-party connectors (Stripe, InPost…) and adapter contracts | F24 (F04 provides the sync-extension transport used by app-based connectors) |
| Domain operations themselves (`product.create`, …) | owning module; F04 defines the conventions they follow |
| Search index & analytics rollups | F22 (consumers of the event bus) |

---

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F01 | `user_account`, `user_session` (dashboard session validation, 06 §5), MFA step-up for sensitive operations, login UI reused on OAuth consent |
| Requires | F02 | `organization`, `store`, `environment`, `environment_domain`, `role_assignment` (effective permission resolution incl. channel restrictions), `permission` catalog, `audit_log_entry` writer, environment status (maintenance/suspended) |
| Requires | F03 | `plan_entitlement` keys for rate limits & quotas (§14.2), `usage_meter` codes `api_calls`, `mcp_calls`, `webhook_deliveries`; `usage_record` writer |
| Requires | F05 | `channel` (slug/ID resolution, currency, default locale), `environment_locale`, `channel_locale` |
| Requires | F09 | `asset` (app logos uploaded for custom apps; large webhook payload offload is NOT used) |
| Requires | F25 | `staff_notification` (alerts: webhook auto-disable, key expiry, app problems), dashboard shell & navigation slots for app extensions |
| Consumed by | **all modules** | Operation registry conventions, error model, pagination/filter/sort library, idempotency & locking middleware, `domain_event` outbox writer, sync extension point registry |
| Consumed by | F11, F19, F20, F22, F24, F02 (audit) | Event bus consumers |
| Consumed by | F12, F15, F16, F17, F11, F10, F07 | Sync extension points (§9.6) |
| Consumed by | F24 | App-based connectors (`integration.invoke` extension point), OAuth client infrastructure for app installs |
| Consumed by | F23 | Bulk operations reuse operation registry & idempotency; exports of developer logs |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Credential** | Anything presented to authenticate an API call: dashboard session cookie, org secret key, environment secret/publishable/restricted key, PAT, app token, OAuth access token, customer access token (Storefront only). |
| **Principal** | The resolved identity behind a credential: `user`, `api_key`, `app`, `oauth_client+user`, `customer`, `anonymous`. Maps to 01 §8 actor types (`oauth_client+user` → actor `user` with `via_oauth_client_id` in audit). |
| **Effective permissions** | The set of permission codes a request may use = intersection of all applicable ceilings (§8.3). |
| **Org key** | API key with `kind = org_secret`, bound to an organization, used to manage the org, stores, environments; may act inside an environment only if granted environment permissions and an `X-Environment` header is supplied. |
| **Environment key** | API key bound to exactly one environment: `secret` (all environment permissions of an admin), `publishable` (Storefront only, safe in browsers, channel-bound), `restricted` (explicit permission subset). |
| **Live / test mode** | Derived from the environment type: `production` → `live`, all others → `test`. Encoded in key prefixes (`sk_live_`, `sk_test_`). |
| **PAT** | Personal access token: bound to a `user_account`, inherits that user's permissions (optionally narrowed), used by CLI and MCP clients that cannot do OAuth. |
| **Operation** | A named Admin or Storefront API action `<resource>.<verb>` described in the Operation Registry with input JSON-schema, output schema, permission(s), events, errors, MCP annotations. |
| **Operation Registry** | Build-time generated catalog of all operations (source of truth for docs, gateway auth, MCP tools, explorer). Versioned per API version. |
| **API version** | A dated identifier `YYYY-MM-DD` (e.g. `2026-12-01`). Requests are served in the shape of the requested/pinned version. |
| **Query cost** | Integer cost units of a request computed before execution (§8.5), charged against a cost bucket. |
| **Domain event** | A row in `domain_event` (transactional outbox) with the envelope of 01 §9.1. |
| **Consumer** | An internal subscriber of the event bus with its own cursor (`webhooks`, `automation`, `search_indexer`, `analytics`, `recommendations`, `loyalty`, `integrations`, `cache_purge`, `audit_projection`, `catalog_membership`). |
| **Webhook endpoint** | A target URL owned by the environment (optionally by an app) that receives async events or answers sync extension calls. |
| **Sync extension point** | A named synchronous call-out (e.g. `checkout.calculate_taxes`) where a module asks an app for an answer within a timeout and applies a declared fallback. |
| **Delivery** | One event sent (or one sync call made) to one endpoint, with ≥ 1 attempts. |
| **App** | A third-party or custom integration installed into an environment with its own permissions, tokens, webhooks and dashboard extensions. |
| **Extension (mount)** | A UI slot in the store dashboard where an app renders an iframe/widget or contributes an action. |
| **MCP session** | One Model Context Protocol connection (`Mcp-Session-Id`) to an environment or organization MCP endpoint. |
| **Tool** | An MCP tool; generated 1:1 from an Admin operation (name `resource_verb`) or a curated composite tool. |
| **Toolset** | A named group of tools (e.g. `catalog`, `orders`) used to limit what a session exposes. |
| **Dry run** | Execution of a mutation inside a transaction that is rolled back, returning the would-be result, diff and events without side effects. |
| **Confirmation** | A second, explicit approval required before a destructive/bulk/money-moving MCP tool executes (elicitation or confirmation token). |

---

## 4. User stories

### 4.1 Merchant admin / store admin
- US-F04-01 As a store admin I can see the environment's Admin API, Storefront API and MCP URLs on one "Developers" page with copy buttons and quick-start snippets.
- US-F04-02 As a store admin I can create a publishable key bound to channel `pl` and restrict it to `https://shop.example.pl` so my storefront can call the Storefront API from the browser.
- US-F04-03 As a store admin I can install an app from the marketplace, review the permissions it requests and approve or cancel.
- US-F04-04 As a store admin I get an in-app notification and email when a webhook endpoint is auto-disabled after sustained failures, and I can re-enable it and replay missed events.
- US-F04-05 As a store admin I can see which AI agents (MCP sessions) operated on my store, what tools they called and which changes they made.
- US-F04-06 As a store admin I can require confirmations for destructive MCP tools and set the default toolsets agents see.

### 4.2 Organization owner / developer (org level)
- US-F04-10 As an org owner I can create an org API key with `org.stores:write` + `org.environments:write` to automate environment creation from CI.
- US-F04-11 As a developer I can create a PAT (expires in 90 days) for the CLI and for my local MCP client, optionally narrowed to one store and read-only permissions.
- US-F04-12 As an org admin I can see all OAuth applications authorized by members and revoke any.
- US-F04-13 As an org admin I can register an OAuth client for our internal tool with fixed redirect URIs.

### 4.3 Developer (environment level)
- US-F04-20 As a developer I create a secret key, see it exactly once, and later rotate it with a 24 h overlap so deployments can switch without downtime.
- US-F04-21 As a developer I create a restricted key with only `orders:read` + `orders:fulfill` for my WMS and an IP allowlist of the WMS egress IPs.
- US-F04-22 As a developer I subscribe a webhook endpoint to `order.paid` and `order.fulfillment.*`, only for channel `pl`, selecting only `id, number, total, lines.sku, lines.quantity`.
- US-F04-23 As a developer I verify webhook signatures with a documented algorithm and sample code; during secret rotation both old and new signatures are present.
- US-F04-24 As a developer I inspect deliveries (request, response, latency per attempt), retry a single one or bulk-replay all failures from the last 6 hours.
- US-F04-25 As a developer I send a test event to my endpoint and use the simulator to check whether a real order event would match my filter.
- US-F04-26 As a developer I pin my integration to API version `2026-09-01` and receive `Deprecation`/`Sunset` headers well before it is retired.
- US-F04-27 As a developer I search API request logs by request ID returned in an error to debug a failing call.
- US-F04-28 As a developer I build an app with a manifest, receive its token on install, render a product detail card in the dashboard and receive the staff user's identity via the iframe bridge.
- US-F04-29 As a developer I register my app as the tax provider (`checkout.calculate_taxes`) and know exactly what happens when my app times out.

### 4.4 Shopper (indirect)
- US-F04-30 As a shopper, catalog pages load fast because Storefront responses are CDN-cached and invalidated within seconds of a price change.

### 4.5 AI agent via MCP
- US-F04-40 As an AI agent (Claude, ChatGPT, Cursor…) I connect to `https://…/mcp` via OAuth; the user picks the org, store, environment and scopes on a consent screen.
- US-F04-41 As an AI agent I list tools and only see tools allowed by the user's permissions and the session's toolsets.
- US-F04-42 As an AI agent I call `order_triage_summary` to get today's orders needing action in one call.
- US-F04-43 As an AI agent I call `product_upsert_full` with `dry_run: true`, show the diff to the user, then call it again for real.
- US-F04-44 As an AI agent calling `order_refund_simple` I must obtain the user's confirmation (elicitation or confirmation token) before the refund executes.
- US-F04-45 As an AI agent I read the `commerce://store/context` resource to learn channels, currencies, locales and warehouses before acting.
- US-F04-46 As an AI agent connected to the org endpoint I call `environment_select` and then see that environment's tools.

---
## 5. Data model

Conventions: "＋ standard columns" = 01 §4 (`created_at`, `updated_at`, `created_by` actor_ref, `updated_by` actor_ref, `version`, `metadata`, `private_metadata`). All secrets are stored as `secret_ref` (01 §5) or as one-way hashes; plaintext secrets are never persisted.

**Hashing rule (applies to every token column named `secret_hash` / `token_hash` / `code_hash`):** `HMAC-SHA256(pepper_k, token_plaintext)` where `pepper_k` is a platform KMS-held key identified by `hash_key_id` (supports pepper rotation). Because tokens have ≥ 190 bits of entropy, a fast keyed hash is sufficient and allows O(1) lookup by unique index.

**Scope deviation (Deviation from 01 §1 T-1, justified):** `api_key`, `idempotency_record`, `mcp_session`, `mcp_tool_call`, `api_request_log` serve both organization-level and environment-level calls. They carry `organization_id NOT NULL` and `environment_id NULL`; a `CHECK` ties `environment_id` presence to the row kind. Row-level security for these tables filters on `organization_id` and, when set, `environment_id`.

### 5.1 `api_key` (O/E, prefix `key`)

Organization and environment API keys.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `organization_id` | uuid | N | | FK → organization.id | Owning org (always set) |
| `store_id` | uuid | Y | | FK → store.id | Set for environment keys (denormalized for listing) |
| `environment_id` | uuid | Y | | FK → environment.id | NULL ⇔ `kind = org_secret` |
| `kind` | enum(org_secret\|secret\|publishable\|restricted) | N | | CHECK (kind='org_secret') = (environment_id IS NULL) | |
| `mode` | enum(live\|test) | Y | | NULL for org keys; derived from environment type at creation | Encoded in prefix |
| `name` | text | N | | 1–100 chars, unique per (organization_id, environment_id) among non-revoked | Human label |
| `description` | text | Y | | ≤ 500 | |
| `token_prefix` | text | N | | one of `osk_`, `sk_live_`, `sk_test_`, `pk_live_`, `pk_test_`, `rk_live_`, `rk_test_` | Displayed |
| `token_hint` | text | N | | 4 chars | Last 4 chars of the token |
| `secret_hash` | bytea | Y | | UNIQUE | NULL for publishable keys (they are looked up by `publishable_token`) |
| `hash_key_id` | text | Y | | | Pepper version used |
| `publishable_token` | text | Y | | UNIQUE; only for `kind=publishable` | Publishable keys are not secret and are always viewable |
| `permissions` | text[] | Y | | each ∈ `permission.code`; scope must match kind (org codes for org keys, env codes otherwise) | NULL for `secret` (= all env permissions) and `publishable` (= fixed storefront scope). Required non-empty for `restricted` and `org_secret` |
| `channel_ids` | uuid[] | Y | | each FK → channel.id (same env) | Publishable: allowed channels (required, ≥ 1). Restricted/secret: optional channel restriction (like role channel restriction, 01 §10) |
| `default_channel_id` | uuid | Y | | FK → channel.id; must be ∈ channel_ids | Publishable: channel used when request omits channel |
| `allowed_origins` | text[] | Y | | each a normalized origin `scheme://host[:port]`, max 50; `*` allowed only alone | Publishable: CORS allowlist. Empty/NULL = any origin |
| `ip_allowlist` | cidr[] | Y | | max 50 entries | Secret/restricted/org keys only. NULL = any IP |
| `server_rate_per_second` | integer | Y | | 1–10 000 | Secret/restricted keys only: rate of the server bucket (§8.4, BR-F04-10b); burst 4×. NULL = the plan's Storefront request rate |
| `environment_ids` | uuid[] | Y | | org keys only; each FK → environment.id in same org | Environments an org key may act inside (with `X-Environment`); NULL = none |
| `env_permissions` | text[] | Y | | org keys only; env-scope codes | Permissions an org key holds inside `environment_ids` |
| `api_version` | text | Y | | must be a supported version | Pinned version; NULL = environment default |
| `status` | enum(active\|rolling_expiry\|expired\|revoked) | N | 'active' | | See §7.1 |
| `expires_at` | timestamptz | Y | | > created_at; max created_at + 2 years | Optional hard expiry |
| `rotated_from_id` | uuid | Y | | FK → api_key.id | Predecessor in a rotation |
| `rotated_to_id` | uuid | Y | | FK → api_key.id | Successor in a rotation |
| `overlap_ends_at` | timestamptz | Y | | | When `status = rolling_expiry`, the instant the old key stops working |
| `last_used_at` | timestamptz | Y | | updated at most once per 60 s per key | |
| `last_used_ip` | inet | Y | | | |
| `last_used_user_agent` | text | Y | | ≤ 256 | |
| `expiry_notified_at` | timestamptz | Y | | | Last expiry warning sent |
| `revoked_at` | timestamptz | Y | | | |
| `revoked_by_type` / `revoked_by_id` | actor_ref | Y | | | |
| `revoke_reason` | enum(manual\|rotation\|leaked\|expired\|owner_removed\|environment_deleted) | Y | | | `leaked` set by secret-scanning reports |
| ＋ standard columns | | | | | `metadata`/`private_metadata` for caller notes |

Indexes:
- `UNIQUE (secret_hash) WHERE secret_hash IS NOT NULL`
- `UNIQUE (publishable_token) WHERE publishable_token IS NOT NULL`
- `(organization_id, environment_id, status)`
- `(environment_id, kind, status)`
- `(expires_at) WHERE status IN ('active','rolling_expiry')` (expiry scanner)

Notes: max **50 non-revoked keys per environment** and **20 org keys per organization** (plan override via F03 `api_keys.max_per_environment`).

### 5.2 `personal_access_token` (G, prefix `pat`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `user_account_id` | uuid | N | | FK → user_account.id ON DELETE CASCADE | Owner |
| `name` | text | N | | 1–100, unique per user among active | |
| `token_prefix` | text | N | 'upt_' | | |
| `token_hint` | text | N | | 4 chars | |
| `secret_hash` | bytea | N | | UNIQUE | |
| `hash_key_id` | text | N | | | |
| `organization_ids` | uuid[] | Y | | each FK → organization.id where user is active member | NULL = all orgs the user belongs to (at use time) |
| `environment_ids` | uuid[] | Y | | | NULL = all environments reachable through the user's roles |
| `permissions` | text[] | Y | | | Narrowing ceiling; NULL = inherit all of the user's permissions |
| `read_only` | boolean | N | false | | Shortcut: only `:read` actions allowed |
| `purpose` | enum(cli\|mcp\|ci\|other) | N | 'other' | | UI hint & analytics |
| `status` | enum(active\|expired\|revoked) | N | 'active' | | |
| `expires_at` | timestamptz | N | now()+90d | ≤ created_at + 365 d | Mandatory expiry |
| `last_used_at` | timestamptz | Y | | | |
| `last_used_ip` | inet | Y | | | |
| `revoked_at` | timestamptz | Y | | | |
| `revoke_reason` | enum(manual\|expired\|leaked\|user_removed\|org_policy) | Y | | | |
| `created_at` / `updated_at` | timestamptz | N | now() | | |
| `version` | integer | N | 1 | | |

Indexes: `UNIQUE (secret_hash)`, `(user_account_id, status)`, `(expires_at) WHERE status='active'`.
Limit: 25 active PATs per user.

### 5.3 `oauth_client` (G/O, prefix `oac`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `organization_id` | uuid | Y | | FK → organization.id | Set for org-registered clients; NULL for dynamically registered / first-party / CIMD clients |
| `client_id` | text | N | | UNIQUE; either the prefixed id `oac_…` or an https URL (CIMD) | Public client identifier |
| `client_secret_hash` | bytea | Y | | | Confidential clients only |
| `client_secret_hint` | text | Y | | | |
| `previous_secret_hash` | bytea | Y | | | During secret rotation (24 h) |
| `previous_secret_expires_at` | timestamptz | Y | | | |
| `client_type` | enum(public\|confidential) | N | | | |
| `registration_type` | enum(first_party\|manual\|dynamic\|metadata_document) | N | | | |
| `name` | text | N | | 1–100 | Shown on consent |
| `logo_url` | text | Y | | https, ≤ 2048 | Proxied & cached; never hot-linked |
| `homepage_url`, `policy_url`, `tos_url` | text | Y | | https | |
| `redirect_uris` | text[] | N | | 1–10; rules §6 BR-F04-30 | Exact-match redirect URIs |
| `grant_types` | text[] | N | '{authorization_code,refresh_token}' | subset of {authorization_code, refresh_token, client_credentials} | `client_credentials` only for confidential org clients |
| `token_endpoint_auth_method` | enum(none\|client_secret_basic\|client_secret_post\|private_key_jwt) | N | | `none` ⇔ public | |
| `jwks_uri` | text | Y | | | For private_key_jwt |
| `allowed_scopes` | text[] | Y | | | Ceiling of scopes the client may request; NULL = any |
| `software_id` / `software_version` | text | Y | | ≤ 128 | From DCR |
| `contacts` | text[] | Y | | emails | |
| `is_verified` | boolean | N | false | | Platform-verified publisher (badge on consent) |
| `is_mcp_client` | boolean | N | false | | Registered via MCP flow (UI grouping) |
| `status` | enum(active\|suspended\|deleted) | N | 'active' | | |
| `registration_access_token_hash` | bytea | Y | | | RFC 7592 management token |
| `registered_ip` | inet | Y | | | Abuse controls |
| `metadata_document_fetched_at` | timestamptz | Y | | | CIMD cache |
| `last_used_at` | timestamptz | Y | | | Last token issuance |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (client_id)`, `(organization_id, status)`, `(registration_type, last_used_at)` (purge of unused dynamic clients after 30 days).

### 5.4 `oauth_grant` (G)

Holds both consent records and authorization codes (`grant_kind`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `grant_kind` | enum(consent\|authorization_code) | N | | | |
| `oauth_client_id` | uuid | N | | FK → oauth_client.id ON DELETE CASCADE | |
| `user_account_id` | uuid | N | | FK → user_account.id ON DELETE CASCADE | |
| `organization_id` | uuid | N | | FK → organization.id | Chosen on consent |
| `store_id` | uuid | Y | | FK → store.id | Chosen on consent (NULL for org-only grants) |
| `environment_ids` | uuid[] | N | '{}' | each in organization | Chosen environment(s); empty for org-only grants |
| `scopes` | text[] | N | | | Granted scopes (§9.2.4) |
| `resource` | text | Y | | absolute URI | RFC 8707 audience (e.g. env MCP URL) |
| `consent_id` | uuid | Y | | FK → oauth_grant.id | For codes: the consent they derive from |
| `code_hash` | bytea | Y | | UNIQUE | Codes only |
| `code_challenge` | text | Y | | 43–128 chars | Codes only (PKCE S256 mandatory) |
| `code_challenge_method` | text | Y | 'S256' | = 'S256' | |
| `redirect_uri` | text | Y | | | Codes only; must match at token exchange |
| `status` | enum(active\|consumed\|revoked\|expired) | N | 'active' | | |
| `expires_at` | timestamptz | Y | | codes: created_at + 60 s | Consents: NULL (until revoked) |
| `consumed_at` | timestamptz | Y | | | Code exchanged |
| `revoked_at` | timestamptz | Y | | | |
| `revoked_by_user_id` | uuid | Y | | FK → user_account.id | User or org admin |
| `last_used_at` | timestamptz | Y | | | Last refresh on this consent |
| `created_at` / `updated_at` | timestamptz | N | now() | | |

Indexes: `UNIQUE (code_hash) WHERE code_hash IS NOT NULL`, `(user_account_id, grant_kind, status)`, `(organization_id, grant_kind, status)`, `UNIQUE (oauth_client_id, user_account_id, organization_id, coalesce(store_id,'0'), environment_ids) WHERE grant_kind='consent' AND status='active'` (re-consent updates the existing row).

### 5.5 `oauth_token` (G)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `token_type` | enum(access\|refresh) | N | | | |
| `token_hash` | bytea | N | | UNIQUE | Prefix `oat_` (access) / `ort_` (refresh) |
| `token_hint` | text | N | | | |
| `oauth_client_id` | uuid | N | | FK → oauth_client.id ON DELETE CASCADE | |
| `user_account_id` | uuid | Y | | FK → user_account.id ON DELETE CASCADE | NULL for client_credentials |
| `consent_id` | uuid | Y | | FK → oauth_grant.id | |
| `organization_id` | uuid | N | | | |
| `environment_ids` | uuid[] | N | '{}' | | Copied from consent |
| `scopes` | text[] | N | | ⊆ consent.scopes | May be narrower (scope downscoping on refresh) |
| `resource` | text | Y | | | Audience |
| `family_id` | uuid | N | | | Refresh-rotation family (all tokens descending from one code exchange) |
| `parent_token_id` | uuid | Y | | FK → oauth_token.id | Refresh token that produced this one |
| `expires_at` | timestamptz | N | | access: +1 h; refresh: +30 d sliding, hard cap 90 d from family start | |
| `used_at` | timestamptz | Y | | | Refresh: when exchanged (single use) |
| `last_used_at` | timestamptz | Y | | | Access: throttled 60 s |
| `last_used_ip` | inet | Y | | | |
| `revoked_at` | timestamptz | Y | | | |
| `revoke_reason` | enum(user\|admin\|reuse_detected\|consent_revoked\|client_suspended\|user_removed\|logout) | Y | | | |
| `created_at` | timestamptz | N | now() | | |

Indexes: `UNIQUE (token_hash)`, `(family_id)`, `(consent_id)`, `(expires_at)` (purge job deletes rows 7 days after expiry).

### 5.6 `app` (E, prefix `app`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | FK → environment.id | |
| `type` | enum(custom\|third_party\|marketplace) | N | | | `custom` = created in dashboard without manifest URL; `third_party` = installed from manifest URL; `marketplace` = from the platform app catalog |
| `identifier` | text | N | | reverse-DNS `^[a-z0-9]+(\.[a-z0-9-]+)+$`, ≤ 128; UNIQUE (environment_id, identifier) WHERE status<>'uninstalled' | Manifest `id` (custom apps: `custom.<slug>`) |
| `namespace` | text | N | | `^[a-z][a-z0-9_]{2,39}$`; UNIQUE per env | Metadata namespace (§6 BR-F04-60). Stable across environments |
| `name` | text | N | | 1–100 | |
| `about` | text | Y | | ≤ 2000 | |
| `author` | text | Y | | ≤ 100 | |
| `app_version` | text | Y | | semver | Manifest version |
| `manifest_url` | text | Y | | https | third_party/marketplace |
| `manifest` | jsonb | Y | | validated against §9.8.1 schema | Last accepted manifest |
| `pending_manifest` | jsonb | Y | | | Newer manifest awaiting permission approval |
| `marketplace_listing_key` | text | Y | | | Marketplace catalog key |
| `logo_url` | text | Y | | | From manifest `brand.logo.default` (proxied) |
| `logo_asset_id` | uuid | Y | | FK → asset.id | Custom apps |
| `homepage_url`, `support_url`, `data_privacy_url` | text | Y | | https | |
| `app_url` | text | Y | | https | Root iframe URL (app page) |
| `configuration_url` | text | Y | | https | Settings page (rendered as app page `configuration`) |
| `token_target_url` | text | Y | | https | Where the app token is POSTed at install |
| `health_check_url` | text | Y | | https | Optional, polled §8.21 |
| `permissions` | text[] | N | '{}' | env-scope codes only | Granted permissions |
| `requested_permissions` | text[] | Y | | | Pending (manifest update) |
| `channel_ids` | uuid[] | Y | | | Optional channel restriction applied to app's data access |
| `api_version` | text | Y | | | Pinned version (manifest `requiredApiVersion` or explicit) |
| `status` | enum(installing\|install_failed\|active\|inactive\|pending_permission_update\|uninstalling\|uninstalled) | N | 'installing' | | §7.3 |
| `install_error` | jsonb | Y | | `{code, message, at, http_status?}` | |
| `install_attempts` | integer | N | 0 | | |
| `health_status` | enum(unknown\|healthy\|degraded\|unhealthy) | N | 'unknown' | | |
| `health_checked_at` | timestamptz | Y | | | |
| `installed_at` | timestamptz | Y | | | |
| `installed_by_type` / `installed_by_id` | actor_ref | Y | | | |
| `uninstalled_at` | timestamptz | Y | | | |
| `delete_data_on_uninstall` | boolean | N | false | | Purge app-namespace metadata on uninstall |
| `is_builtin_connector_host` | boolean | N | false | | Reserved for F24 platform-managed apps |
| ＋ standard columns | | | | | |

Indexes: `(environment_id, status)`, `UNIQUE (environment_id, namespace) WHERE status <> 'uninstalled'`, `(environment_id, marketplace_listing_key)`.
Limits: 50 installed apps per environment (plan override `apps.max_per_environment`).

### 5.7 `app_token` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | FK → environment.id | |
| `app_id` | uuid | N | | FK → app.id ON DELETE CASCADE | |
| `name` | text | N | 'default' | ≤ 100 | |
| `token_prefix` | text | N | | `apt_live_` / `apt_test_` | |
| `token_hint` | text | N | | | |
| `secret_hash` | bytea | N | | UNIQUE | |
| `hash_key_id` | text | N | | | |
| `issued_via` | enum(install\|manual\|rotation) | N | | | |
| `expires_at` | timestamptz | Y | | | NULL = no expiry |
| `last_used_at` | timestamptz | Y | | | |
| `last_used_ip` | inet | Y | | | |
| `revoked_at` | timestamptz | Y | | | |
| `created_at` | timestamptz | N | now() | | |
| `created_by_type` / `created_by_id` | actor_ref | Y | | | |

Indexes: `UNIQUE (secret_hash)`, `(environment_id, app_id) WHERE revoked_at IS NULL`. Max 5 active tokens per app.

### 5.8 `app_extension` (E, prefix `apx`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `app_id` | uuid | N | | FK → app.id ON DELETE CASCADE | |
| `key` | text | N | | `^[a-z0-9_-]{1,64}$`; UNIQUE (app_id, key) | Manifest extension key |
| `label` | text | N | | 1–60 | Default-locale label |
| `label_translations` | jsonb | N | '{}' | `{locale: text}` | Labels from manifest |
| `mount` | text | N | | ∈ mount catalog §9.8.3 | |
| `target` | enum(widget\|tab\|popup\|app_page\|new_tab) | N | | allowed combinations §9.8.3 | |
| `url` | text | N | | https; absolute or relative to `app.app_url` | |
| `http_method` | enum(GET\|POST) | N | 'GET' | POST only for `new_tab`, `widget` | POST sends context + token as form body |
| `required_permissions` | text[] | N | '{}' | ⊆ app.permissions | Viewer must hold these to see it |
| `options` | jsonb | N | '{}' | per target: `{height_px?:80–1200, icon?:url, aliases?:[text], views?:[text], bulk_max?:1–500}` | |
| `sort` | integer | N | 0 | | Order among same mount |
| `is_enabled` | boolean | N | true | | Store admin may hide |
| ＋ standard columns | | | | | |

Indexes: `(environment_id, mount) WHERE is_enabled`, `UNIQUE (app_id, key)`.

### 5.9 `webhook_endpoint` (E, prefix `whe`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `app_id` | uuid | Y | | FK → app.id ON DELETE CASCADE | Owning app (manifest webhooks); NULL = merchant-owned |
| `name` | text | N | | 1–100 | |
| `description` | text | Y | | ≤ 500 | |
| `kind` | enum(async\|sync) | N | 'async' | | Sync endpoints only receive sync extension calls |
| `target_url` | text | N | | https (http only when env non-production AND `developer_settings.webhook_allow_http`); ≤ 2048; host must not resolve to private/loopback/link-local ranges | |
| `secret_ref` | text | N | | secret store | Current signing secret `whsec_…` |
| `secret_hint` | text | N | | | Last 4 |
| `previous_secret_ref` | text | Y | | | During rotation |
| `previous_secret_expires_at` | timestamptz | Y | | ≤ now()+7 d | |
| `api_version` | text | Y | | | Payload shape version; NULL = env default at creation (copied, then fixed) |
| `payload_mode` | enum(full\|thin) | N | 'full' | | `thin` = envelope + subject only |
| `fields` | text[] | Y | | max 200 paths; §8.11 | Field selection over `data`; NULL = all |
| `custom_headers_ref` | text | Y | | secret store; max 10 headers, names `^[A-Za-z0-9-]{1,64}$`, values ≤ 1024; reserved names rejected (`webhook-*`, `content-type`, `content-length`, `host`, `user-agent`) | |
| `custom_header_names` | text[] | Y | | | Names only, for display |
| `status` | enum(active\|paused\|disabled) | N | 'active' | | §7.4 |
| `disabled_reason` | enum(manual\|auto_failure\|gone_410\|app_inactive\|ssrf_blocked) | Y | | | |
| `disabled_at` | timestamptz | Y | | | |
| `strict_ordering` | boolean | N | false | | §8.12 |
| `max_concurrency` | integer | N | 10 | 1–50 | In-flight requests to this endpoint |
| `timeout_ms` | integer | N | 15000 (async) / 10000 (sync) | async 1000–30000; sync 1000–20000 | |
| `consecutive_failures` | integer | N | 0 | | Final-failure deliveries since last success |
| `failing_since` | timestamptz | Y | | | First final failure after last success |
| `last_success_at` | timestamptz | Y | | | |
| `last_failure_at` | timestamptz | Y | | | |
| `failure_notified_level` | smallint | N | 0 | 0 none, 1 degraded, 2 24h, 3 disabled | Notification de-dup |
| `circuit_state` | enum(closed\|open\|half_open) | N | 'closed' | | Sync endpoints (§7.6) |
| `circuit_opened_at` | timestamptz | Y | | | |
| ＋ standard columns | | | | | |

Indexes: `(environment_id, status, kind)`, `(environment_id, app_id)`.
Limits: 20 async endpoints per environment (Starter 5), max 100 subscriptions per endpoint.

> **Implementation notes (F04.9/F04.10).** `webhook_delivery` and `webhook_delivery_attempt` are plain (unpartitioned) tables until the retention purge of F04.23; `webhook_endpoint` is soft-deleted (`deleted_at`) because deliveries keep their endpoint, and has `ssrf_block_streak` for BR-F04-74; `webhook_delivery.status_note` carries "expired while paused" and similar; `secret_ref` / `custom_headers_ref` hold AES-256-GCM sealed values (`WEBHOOK_SECRET_KEY`) until a KMS-backed secret store exists; `app_id` is a plain uuid until F04.20. Subscription filters may not use `matches` (no RE2 engine in the stack, §8.10). `http://` targets stay refused until `developer_settings` (F04.x) provides `webhook_allow_http`. Event retention for replay is 90 days until F03 makes it an entitlement.

### 5.10 `webhook_subscription` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `webhook_endpoint_id` | uuid | N | | FK → webhook_endpoint.id ON DELETE CASCADE | |
| `event_type` | text | N | | async: an `event_type_definition.type`, a wildcard `<domain>.*` / `<domain>.<entity>.*`, or `*`; sync: an extension point key (§9.6) | |
| `filter` | jsonb | Y | | Predicate DSL §8.10; ≤ 8 KB; depth ≤ 6 | Evaluated against the envelope |
| `priority` | integer | N | 0 | sync only | Order when several apps implement the same extension point |
| `config` | jsonb | N | '{}' | sync only; extension-point specific (e.g. `{"channel_ids": [...]}`) | |
| `created_at` | timestamptz | N | now() | | |
| `updated_at` | timestamptz | N | now() | | |

PK `(webhook_endpoint_id, event_type)`. Index `(environment_id, event_type)` (fan-out lookup; wildcard subscriptions are cached per env in memory).

### 5.11 `webhook_delivery` (E, prefix `whd`, partitioned monthly by `created_at`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK (id, created_at) | |
| `environment_id` | uuid | N | | | |
| `webhook_endpoint_id` | uuid | N | | FK → webhook_endpoint.id (no cascade; endpoint delete marks pending deliveries `discarded`) | |
| `kind` | enum(event\|sync_call\|test\|replay) | N | | | |
| `domain_event_id` | uuid | Y | | → domain_event.id (logical FK; partitions differ) | NULL for sync calls and synthetic test events |
| `event_type` | text | N | | | Event type or extension point key |
| `subject_type` / `subject_id` | text / uuid | Y | | | For ordering & search |
| `subject_sequence` | bigint | Y | | | From domain_event |
| `payload` | jsonb | Y | | ≤ 256 KB (larger ⇒ truncated per §8.11) | Body actually sent (after shaping); retained per §14 |
| `payload_bytes` | integer | N | | | |
| `status` | enum(pending\|in_flight\|retrying\|succeeded\|failed\|discarded\|blocked) | N | 'pending' | | §7.5 (`blocked` = waiting behind strict ordering) |
| `attempt_count` | smallint | N | 0 | ≤ 7 | |
| `next_attempt_at` | timestamptz | Y | | | |
| `first_attempted_at` | timestamptz | Y | | | |
| `last_attempted_at` | timestamptz | Y | | | |
| `succeeded_at` | timestamptz | Y | | | |
| `last_response_status` | smallint | Y | | | HTTP status |
| `last_error_kind` | enum(timeout\|connection\|dns\|tls\|ssrf_blocked\|http_status\|invalid_response\|payload_too_large) | Y | | | |
| `duration_ms` | integer | Y | | | Last attempt |
| `sync_outcome` | enum(success\|timeout\|error\|invalid_response\|circuit_open\|fallback_applied) | Y | | sync only | |
| `replay_of_delivery_id` | uuid | Y | | | For `kind = replay` |
| `replay_job_id` | uuid | Y | | FK → webhook_replay_job.id | |
| `correlation_id` | text | Y | | | Request id of the originating call |
| `created_at` | timestamptz | N | now() | | |

Indexes: `(environment_id, webhook_endpoint_id, created_at DESC)`, `(environment_id, status, next_attempt_at) WHERE status IN ('pending','retrying')`, `(environment_id, domain_event_id)`, `(environment_id, webhook_endpoint_id, subject_id, subject_sequence) WHERE status IN ('pending','retrying','blocked','in_flight')`.

### 5.12 `webhook_delivery_attempt` (E, partitioned monthly by `started_at`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK (id, started_at) | |
| `environment_id` | uuid | N | | | |
| `webhook_delivery_id` | uuid | N | | → webhook_delivery.id | |
| `attempt_number` | smallint | N | | 1–7 | |
| `started_at` | timestamptz | N | | | |
| `duration_ms` | integer | Y | | | |
| `request_url` | text | N | | | Resolved URL |
| `resolved_ip` | inet | Y | | | For SSRF audit |
| `request_headers` | jsonb | N | | signature values replaced by `v1,…<last 6>`; custom header values redacted | |
| `response_status` | smallint | Y | | | |
| `response_headers` | jsonb | Y | | max 30 headers, values ≤ 256 | |
| `response_body` | text | Y | | first 4 KB, UTF-8 sanitized | |
| `error_kind` | enum(timeout\|connection\|dns\|tls\|ssrf_blocked\|http_status\|invalid_response\|payload_too_large) | Y | | | |
| `error_message` | text | Y | | ≤ 500 | |
| `next_retry_at` | timestamptz | Y | | | Scheduled time of next attempt computed after this one |

Index: `(environment_id, webhook_delivery_id, attempt_number)`.

### 5.13 `domain_event` (E, prefix `evt`, partitioned monthly by `occurred_at`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK (id, occurred_at) | `evt_…` |
| `environment_id` | uuid | N | | | |
| `sequence` | bigint | N | | UNIQUE (environment_id, sequence); assigned by per-env sequence at commit (§8.8) | Global order within env |
| `type` | text | N | | ∈ event_type_definition.type | |
| `schema_version` | smallint | N | 1 | | |
| `occurred_at` | timestamptz | N | now() | | Business time |
| `recorded_at` | timestamptz | N | now() | | Insert time |
| `actor_type` | enum(user\|app\|api_key\|customer\|system\|automation) | N | | | |
| `actor_id` | uuid | Y | | | |
| `actor_via` | jsonb | Y | | `{oauth_client_id?, mcp_session_id?, pat_id?, impersonated_by?}` | |
| `subject_type` | text | N | | | e.g. `order` |
| `subject_id` | uuid | N | | | |
| `subject_sequence` | bigint | N | | per (environment_id, subject_id) monotonic | Ordering & staleness detection |
| `channel_id` | uuid | Y | | | Denormalized for filtering & channel-restricted consumers |
| `data` | jsonb | N | | ≤ 1 MB | Payload in **latest** schema version |
| `changes` | jsonb | Y | | | For `*.updated` (01 §9.1) |
| `correlation_id` | text | Y | | | Request id |
| `causation_id` | uuid | Y | | | Causing event |
| `is_test` | boolean | N | false | | Synthetic test events (never consumed by F11/F19/F20/F22) |
| `published_at` | timestamptz | Y | | | Set by the relay after hand-off to the bus |
| `payload_bytes` | integer | N | | | |

Indexes: `UNIQUE (environment_id, sequence)`, `(environment_id, published_at) WHERE published_at IS NULL` (relay), `(environment_id, type, occurred_at DESC)`, `(environment_id, subject_id, subject_sequence)`, `(environment_id, correlation_id)`.
Implementation notes (F04.8): the table adds `organization_id` (the bus envelope carries it and a consumer opens its scope with it); `sequence` is NULL until the relay publishes the row; the unique index is `(environment_id, sequence, occurred_at)`, because a unique index on a partitioned table must contain the partition key (the relay is the only writer of `sequence`). Partitions come from `create_domain_event_partition(month)` (SECURITY DEFINER, adds the partition's own RLS policy); the migration creates last month to twelve months ahead and the worker keeps that window moving daily. An insert into a month with no partition fails.
Retention: hot 30 days (plan: Scale/Enterprise 90 days); older partitions archived to object storage (compressed NDJSON per env per day) for 13 months, then deleted (§14).

### 5.14 `idempotency_record` (O/E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `organization_id` | uuid | N | | | |
| `environment_id` | uuid | Y | | | NULL for org-level operations |
| `credential_fingerprint` | text | N | | `<credential_type>:<credential_id>` (user sessions: `user:<user_id>`) | Key scope |
| `key` | text | N | | 1–255 printable ASCII | `Idempotency-Key` value |
| `operation` | text | N | | | Operation name |
| `request_hash` | bytea | N | | SHA-256 of canonical JSON input | |
| `status` | enum(in_progress\|completed) | N | 'in_progress' | | |
| `locked_until` | timestamptz | N | now()+60 s | | Crash recovery for in-progress |
| `response_status` | smallint | Y | | | |
| `response_body` | bytea | Y | | zstd-compressed, ≤ 1 MB | Replayed verbatim |
| `resource_ref` | text | Y | | | e.g. `ord_…` |
| `created_at` | timestamptz | N | now() | | |
| `expires_at` | timestamptz | N | now()+24 h | | |

PK `(organization_id, coalesce(environment_id,'00000000-…'), credential_fingerprint, key)`. Index `(expires_at)` for purge.

### 5.15 `mcp_session` (O/E, prefix `mcs`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | `Mcp-Session-Id` = `mcs_…` |
| `organization_id` | uuid | N | | | |
| `environment_id` | uuid | Y | | | Env endpoint: fixed. Org endpoint: NULL until `environment_select` |
| `endpoint` | enum(environment\|organization) | N | | | |
| `auth_type` | enum(oauth\|api_key\|pat\|dashboard) | N | | | `dashboard` = built-in dashboard AI assistant (F25) |
| `user_account_id` | uuid | Y | | | Human principal (oauth/pat/dashboard) |
| `api_key_id` | uuid | Y | | FK → api_key.id | |
| `pat_id` | uuid | Y | | FK → personal_access_token.id | |
| `oauth_client_id` | uuid | Y | | FK → oauth_client.id | |
| `oauth_token_family_id` | uuid | Y | | | |
| `client_name` / `client_version` | text | Y | | ≤ 128 | From `initialize.clientInfo` |
| `protocol_version` | text | N | | | Negotiated MCP revision |
| `client_capabilities` | jsonb | N | '{}' | | `elicitation`, `sampling`, `roots`… |
| `toolsets` | text[] | N | | | Active toolsets |
| `read_only` | boolean | N | false | | |
| `granted_permissions` | text[] | N | | | Ceiling at session start (snapshot for audit; re-evaluated per call) |
| `narrowed_permissions` | text[] | Y | | | Further narrowing via `session_narrow_permissions` |
| `status` | enum(active\|closed\|expired\|terminated) | N | 'active' | | |
| `end_reason` | enum(client_closed\|idle_timeout\|max_lifetime\|terminated_by_admin\|credential_revoked) | Y | | | |
| `tool_call_count` | integer | N | 0 | | |
| `mutation_count` | integer | N | 0 | | |
| `error_count` | integer | N | 0 | | |
| `ip` | inet | Y | | | |
| `user_agent` | text | Y | | ≤ 256 | |
| `started_at` | timestamptz | N | now() | | |
| `last_activity_at` | timestamptz | N | now() | | Idle timeout 30 min |
| `ended_at` | timestamptz | Y | | | Max lifetime 24 h |

Indexes: `(organization_id, environment_id, started_at DESC)`, `(environment_id, status, last_activity_at)`, `(user_account_id, started_at DESC)`.
Retention: 1 year (same as audit log default).

### 5.16 `mcp_tool_call` (O/E, partitioned monthly by `started_at`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK (id, started_at) | |
| `organization_id` | uuid | N | | | |
| `environment_id` | uuid | Y | | | |
| `mcp_session_id` | uuid | N | | → mcp_session.id | |
| `sequence` | integer | N | | per session, from 1 | |
| `tool_name` | text | N | | | |
| `operation_names` | text[] | N | | | Underlying operations (composite tools → many) |
| `is_composite` | boolean | N | false | | |
| `kind` | enum(read\|write\|destructive) | N | | | From annotations |
| `arguments` | jsonb | N | | redacted per §8.19; ≤ 64 KB (truncated) | |
| `arguments_hash` | bytea | N | | | SHA-256 of canonical args (confirmation binding) |
| `dry_run` | boolean | N | false | | |
| `confirmation` | enum(not_required\|requested\|confirmed_elicitation\|confirmed_token\|declined\|expired) | N | 'not_required' | | |
| `status` | enum(success\|error\|confirmation_required\|denied\|rate_limited) | N | | | |
| `error_code` | text | Y | | | |
| `result_summary` | jsonb | Y | | `{ids:[…≤50], counts:{…}, truncated:bool}` | |
| `result_bytes` | integer | Y | | | |
| `domain_event_count` | integer | N | 0 | | Events emitted |
| `audit_log_entry_ids` | uuid[] | Y | | → audit_log_entry.id | |
| `request_id` | text | N | | | |
| `cost_units` | integer | N | 1 | | Metered to F03 `mcp_calls` |
| `started_at` | timestamptz | N | | | |
| `duration_ms` | integer | Y | | | |

Indexes: `(organization_id, environment_id, started_at DESC)`, `(mcp_session_id, sequence)`, `(environment_id, tool_name, started_at DESC)`.

### 5.17 `developer_settings` (E, 1:1 environment) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK, FK → environment.id | |
| `default_api_version` | text | N | latest stable at env creation | supported version | |
| `storefront_traffic_enabled` | boolean | N | true | | Kill switch: Storefront API returns `STOREFRONT_TRAFFIC_DISABLED` |
| `admin_allowed_origins` | text[] | N | '{}' | origins | Browser origins allowed to call Admin API with secret/restricted keys (dashboard origin always allowed) |
| `api_ip_allowlist` | cidr[] | Y | | ≤ 100 | Env-wide allowlist applied to secret/restricted/app/org keys (intersection with key allowlist) |
| `request_log_sample_rate` | numeric(5,4) | N | 0.0100 | 0–1 | Successful read sampling |
| `request_log_debug_until` | timestamptz | Y | | ≤ now()+24 h | Temporary 100 % capture incl. bodies |
| `mcp_enabled` | boolean | N | true | | MCP on by default |
| `mcp_default_toolsets` | text[] | N | '{essentials}' | | §9.5.4 |
| `mcp_confirmation_policy` | enum(destructive\|destructive_and_bulk\|all_writes) | N | 'destructive_and_bulk' | | §8.18 |
| `mcp_allow_key_auth` | boolean | N | true | | Allow API keys/PATs on MCP (else OAuth only) |
| `mcp_calls_per_minute` | integer | Y | | ≤ plan limit | Per-session override (lower only) |
| `app_install_allowed_domains` | text[] | Y | | hostnames / `*.example.com` | NULL = any; restricts manifest URL hosts |
| `webhook_allow_http` | boolean | N | false | only settable in non-production | |
| `storefront_cache_enabled` | boolean | N | true | | |
| `storefront_cache_ttl_seconds` | integer | N | 300 | 0–86400 | Default `s-maxage` |
| `storefront_cache_swr_seconds` | integer | N | 60 | 0–3600 | `stale-while-revalidate` |
| `developer_contact_emails` | text[] | N | '{}' | ≤ 10 | Receive webhook/app/key alerts in addition to staff with permission |
| ＋ standard columns (no environment duplicate) | | | | | |

### 5.18 `api_request_log` (O/E, prefix `req`, partitioned daily by `started_at`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK (id, started_at) | = request id `req_…` |
| `organization_id` | uuid | N | | | |
| `environment_id` | uuid | Y | | | |
| `surface` | enum(admin\|storefront\|mcp\|oauth\|org) | N | | | |
| `operation` | text | Y | | | NULL when unparseable |
| `http_method` | text | N | | | |
| `path` | text | N | | query string with secrets stripped | |
| `api_version` | text | Y | | | |
| `status_code` | smallint | N | | | |
| `error_code` | text | Y | | | First error code |
| `duration_ms` | integer | N | | | |
| `query_cost` | integer | Y | | | |
| `rate_limited` | boolean | N | false | | |
| `credential_type` | enum(session\|org_secret\|secret\|publishable\|restricted\|pat\|app_token\|app_user_token\|oauth\|customer\|anonymous) | N | | | |
| `credential_id` | uuid | Y | | | |
| `user_account_id` | uuid | Y | | | |
| `app_id` | uuid | Y | | | |
| `mcp_session_id` | uuid | Y | | | |
| `channel_id` | uuid | Y | | | |
| `client_request_id` | text | Y | | ≤ 128 | Client-supplied `X-Request-Id` |
| `idempotency_key` | text | Y | | | |
| `ip` | inet | Y | | | |
| `user_agent` | text | Y | | ≤ 256 | |
| `origin` | text | Y | | | |
| `request_body` | jsonb | Y | | redacted, ≤ 32 KB; captured per §8.19 | |
| `response_body` | jsonb | Y | | errors only (or debug mode), redacted, ≤ 32 KB | |
| `sampled_reason` | enum(error\|mutation\|sampled\|debug\|slow) | N | | | Why this row exists |
| `started_at` | timestamptz | N | | | |

Indexes: `(environment_id, started_at DESC)`, `(environment_id, status_code, started_at DESC)`, `(environment_id, credential_id, started_at DESC)`, `(environment_id, operation, started_at DESC)`, `(client_request_id)`.

### 5.19 `event_type_definition` (G) — **NEW — not in registry** (event schema registry)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `type` | text | N | | `^[a-z_]+(\.[a-z_]+){1,3}$`; PK part | e.g. `order.fulfillment.created` |
| `schema_version` | smallint | N | 1 | PK part | |
| `emitter_module` | text | N | | `F01`…`F25` | |
| `subject_type` | text | N | | | |
| `description` | text | N | | | |
| `json_schema` | jsonb | N | | JSON Schema 2020-12 of `data` | |
| `sample_payload` | jsonb | N | | must validate | Used by test send/simulator |
| `required_permission` | text | N | | ∈ permission.code | Needed to subscribe / receive |
| `contains_pii` | boolean | N | false | | Redaction in logs, warning in UI |
| `is_webhook_subscribable` | boolean | N | true | | Some internal events (e.g. `cache.purge_requested`) are not |
| `is_channel_scoped` | boolean | N | false | | `channel_id` always set |
| `status` | enum(active\|deprecated\|retired) | N | 'active' | | |
| `introduced_in_api_version` | text | N | | | |
| `deprecated_in_api_version` | text | Y | | | |
| `sunset_on` | date | Y | | | |
| `replaced_by` | text | Y | | | |
| `updated_at` | timestamptz | N | now() | | |

Seeded at deploy from module event declarations (code is source of truth; table is the queryable projection).

### 5.20 `event_consumer_cursor` (E) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK part | |
| `consumer_key` | text | N | | PK part; ∈ consumer catalog §9.9.3 | |
| `last_sequence` | bigint | N | 0 | | Last fully processed `domain_event.sequence` (low watermark) |
| `last_event_at` | timestamptz | Y | | | `occurred_at` of last processed |
| `status` | enum(active\|paused\|replaying\|failing) | N | 'active' | | |
| `replay_from_sequence` | bigint | Y | | | |
| `replay_to_sequence` | bigint | Y | | | |
| `replay_requested_by_type` / `_id` | actor_ref | Y | | | |
| `error_count` | integer | N | 0 | | Consecutive processing errors |
| `last_error` | text | Y | | ≤ 1000 | |
| `dead_letter_count` | integer | N | 0 | | Events parked after 10 failed processing attempts |
| `updated_at` | timestamptz | N | now() | | |

### 5.21 `app_problem` (E, prefix `apb`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `app_id` | uuid | N | | FK → app.id ON DELETE CASCADE | |
| `source` | enum(app_reported\|webhook_failures\|sync_circuit_open\|health_check\|token_rejected) | N | | | |
| `key` | text | N | | ≤ 128; UNIQUE (app_id, key) WHERE dismissed_at IS NULL | Dedup key |
| `severity` | enum(info\|warning\|error\|critical) | N | 'error' | | |
| `message` | text | N | | ≤ 1000 | |
| `link` | text | Y | | https or dashboard-relative | |
| `count` | integer | N | 1 | | Occurrences aggregated |
| `first_seen_at` | timestamptz | N | now() | | |
| `last_seen_at` | timestamptz | N | now() | | |
| `dismissed_at` | timestamptz | Y | | | |
| `dismissed_by_type` / `_id` | actor_ref | Y | | | |

Max 100 open problems per app (oldest auto-dismissed).

### 5.22 `webhook_replay_job` (E, prefix `whr`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `webhook_endpoint_id` | uuid | N | | FK → webhook_endpoint.id ON DELETE CASCADE | Target endpoint |
| `selector` | jsonb | N | | `{from, to, statuses?:[…], event_types?:[…], source: deliveries\|events}` | §9.7.3 |
| `status` | enum(pending\|running\|completed\|failed\|cancelled) | N | 'pending' | | |
| `total` | integer | Y | | ≤ 10 000 | Count at start |
| `enqueued` / `succeeded` / `failed` | integer | N | 0 | | Progress |
| `started_at` / `finished_at` | timestamptz | Y | | | |
| ＋ standard columns | | | | | |

### 5.23 `mcp_toolset` (E, prefix `mts`) — **NEW — not in registry**

Custom toolsets; built-in toolsets (§9.5.4) are code-defined and not stored.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7() | PK | |
| `environment_id` | uuid | N | | | |
| `key` | text | N | | `^[a-z][a-z0-9_]{1,39}$`; UNIQUE per env; must not collide with built-in keys | |
| `name` | text | N | | 1–100 | |
| `description` | text | Y | | ≤ 500 (shown to agents) | |
| `include` | text[] | N | | 1–500 entries: tool names, glob patterns (`product_*`), or `toolset:<key>` | |
| `exclude` | text[] | N | '{}' | same syntax | |
| ＋ standard columns | | | | | |

### 5.24 ER diagram

```mermaid
erDiagram
    organization ||--o{ api_key : owns
    environment ||--o{ api_key : "env keys"
    api_key ||--o| api_key : "rotated_to"
    user_account ||--o{ personal_access_token : owns
    organization ||--o{ oauth_client : registers
    oauth_client ||--o{ oauth_grant : "consents/codes"
    user_account ||--o{ oauth_grant : grants
    oauth_grant ||--o{ oauth_token : issues
    oauth_client ||--o{ oauth_token : "issued to"
    environment ||--o{ app : installs
    app ||--o{ app_token : has
    app ||--o{ app_extension : declares
    app ||--o{ app_problem : reports
    app ||--o{ webhook_endpoint : owns
    environment ||--o{ webhook_endpoint : has
    webhook_endpoint ||--o{ webhook_subscription : subscribes
    webhook_endpoint ||--o{ webhook_delivery : receives
    webhook_delivery ||--o{ webhook_delivery_attempt : attempts
    domain_event ||--o{ webhook_delivery : "fanned out"
    event_type_definition ||--o{ domain_event : types
    environment ||--o{ domain_event : emits
    environment ||--o{ event_consumer_cursor : tracks
    webhook_endpoint ||--o{ webhook_replay_job : replays
    webhook_replay_job ||--o{ webhook_delivery : creates
    environment ||--|| developer_settings : configures
    environment ||--o{ mcp_session : hosts
    mcp_session ||--o{ mcp_tool_call : logs
    environment ||--o{ mcp_toolset : defines
    environment ||--o{ api_request_log : logs
    environment ||--o{ idempotency_record : stores
```

---
## 6. Business rules & invariants

### 6.1 Credentials

- **BR-F04-01** Token format: `<prefix><body>` where `body` = 37 random base62 chars (≈ 220 bits from a CSPRNG) + 6-char base62 CRC32 checksum of `prefix+random`. Total body length 43. The checksum lets secret scanners (GitHub secret scanning partner program) and our gateway reject malformed tokens without a DB lookup.
- **BR-F04-02** Token prefixes (fixed, never reused for other meanings):

  | Credential | Prefix | Viewable after creation | Where usable |
  |---|---|---|---|
  | Org secret key | `osk_` | Never (show once) | Org API, MCP org endpoint; env APIs only with `X-Environment` and `env_permissions` |
  | Env secret key | `sk_live_` / `sk_test_` | Never | Admin API, MCP env endpoint, Storefront API (acts as privileged storefront: may read unpublished with `preview=true`) |
  | Env restricted key | `rk_live_` / `rk_test_` | Never | Same surfaces as secret, limited permissions |
  | Env publishable key | `pk_live_` / `pk_test_` | Always | Storefront API only |
  | Personal access token | `upt_` | Never | Org API, Admin API (with `X-Environment`), MCP (both endpoints) |
  | App token | `apt_live_` / `apt_test_` | Never | Admin API, Storefront API (privileged), MCP env endpoint |
  | OAuth access / refresh | `oat_` / `ort_` | Never | Access: per grant; refresh: token endpoint only |
  | Webhook signing secret | `whsec_` (base64 body, 32 bytes) | Revealable by `webhooks:write` holders (needed to verify) | Signing |
  | MCP confirmation token | `mcf_` | Returned once in tool result | MCP tool re-invocation |
  | OAuth client secret | `ocs_` | Never | Token endpoint |

- **BR-F04-03** Secret values are returned **exactly once** in the create/rotate response (`secret` field) and never again; the API returns `token_prefix + "…" + token_hint` thereafter. Publishable tokens and webhook secrets are exceptions (above).
- **BR-F04-04** A principal can create a key/token only with permissions it itself holds (**no escalation**): `requested ⊆ creator_effective_permissions`. Holding `api_keys:write` alone is not sufficient to mint a `secret` key — creating `kind=secret` requires the creator to hold every environment permission (i.e. Store admin), otherwise `PERMISSION_DENIED` with `details.missing_permissions`.
- **BR-F04-05** `kind = secret` keys represent full environment admin; their effective permissions follow the permission catalog (new permissions added in future releases are included automatically). `restricted` keys are frozen to their explicit list.
- **BR-F04-06** Publishable keys grant only the fixed **storefront scope**: read published catalog/content in `channel_ids`, checkout operations, customer self-service (with customer token), `events.track`, recommendations, search. They can never call Admin operations (`PERMISSION_DENIED`, `details.reason = "publishable_key_admin_call"`).
- **BR-F04-07** Rotation (`api_key.rotate`): creates a new key with identical configuration, sets old key `status = rolling_expiry`, `overlap_ends_at = now() + overlap` where `overlap ∈ {0, 1h, 24h (default), 3d, 7d}`; `0` revokes immediately. Both keys work during overlap. A key in `rolling_expiry` cannot be rotated again.
- **BR-F04-08** Expiry: a scanner runs every 5 min; keys with `expires_at ≤ now()` → `expired`. Warnings (staff notification + developer contacts + event `api_key.expiring`) at 14 days and 1 day before `expires_at`/`overlap_ends_at` (> 1 h overlaps only).
- **BR-F04-09** `last_used_*` is updated asynchronously, at most once per 60 s per credential (write coalescing) — never on the request's critical path.
- **BR-F04-10** IP allowlist: if the key's `ip_allowlist` or `developer_settings.api_ip_allowlist` is non-empty, the client IP (from the edge, `X-Forwarded-For` only from trusted proxies) must be inside **both** non-empty lists → else `IP_NOT_ALLOWED` (HTTP 403). Publishable keys ignore IP allowlists.
- **BR-F04-10a** Shopper address from a storefront server: a server-side storefront calls the Storefront API with a secret or restricted key, so every shopper would arrive from the server's address. Such a call may name the shopper in `X-Shopper-IP` (one IPv4 or IPv6 address, else `INVALID` 422 with `field = "X-Shopper-IP"`). The gateway then uses it as the client IP for the per-IP rate limits (§8.4), the per-operation IP limits, the F14 abuse counters and lockouts, and the customer session records. The header is ignored from publishable keys (a browser holds them, so it could be spoofed) and on every other surface; the IP allowlist (BR-F04-10) and the request log keep the connection address.
- **BR-F04-10b** Server bucket: a Storefront call with a secret or restricted key **without** `X-Shopper-IP` is the storefront server's own traffic (cached catalog and layout reads, sitemaps). It is not charged to the per-IP bucket of the server's address; it takes a **server bucket** keyed `(env, credential_id)` instead, at the key's `server_rate_per_second` (burst 4×), by default the plan's Storefront request rate and burst (non-production halved like the rest, §14.2). The key's request and cost buckets still apply. A merchant lowers `server_rate_per_second` so the server's own reads cannot use up the key bucket its shopper calls share.
- **BR-F04-11** Secret/restricted/org keys and PATs presented with an `Origin` header that is not the dashboard origin and not in `admin_allowed_origins` are rejected with `ORIGIN_NOT_ALLOWED` (prevents shipping secret keys in browsers). When a secret is detected publicly (secret-scanning report), it is revoked with `revoke_reason = leaked`, an audit entry and a critical staff notification.
- **BR-F04-12** Removing an org member revokes all their PATs (`user_removed`) for that org scope; if the PAT is restricted to other orgs it stays valid there. OAuth tokens issued for that org are revoked. API keys they created are **not** revoked (keys are owned by the org/environment), but the UI shows "created by a former member".
- **BR-F04-13** Deleting an environment (F02) revokes all its keys, app tokens, OAuth consents restricted solely to it, and terminates MCP sessions.
- **BR-F04-14** Environment status `maintenance` (F02): Admin/Storefront/MCP return `MAINTENANCE` (503 + `Retry-After`) except for dashboard sessions of users with `org.environments:write`; async webhook deliveries are paused (not failed) and resume after maintenance; outbox keeps accumulating.
- **BR-F04-15** Environment status `suspended` (billing): all API surfaces return `ENVIRONMENT_UNAVAILABLE` (403) except org-level APIs and read operations required to export data (`*.list`, `*.get`, `export_job.*`).

### 6.2 OAuth

- **BR-F04-20** Only the authorization code grant with **PKCE S256** is allowed for user flows; implicit and password grants are not supported. `client_credentials` is allowed only for confidential org clients and yields an org-level principal equivalent to an org key with the client's `allowed_scopes`.
- **BR-F04-21** Authorization codes: single use, 60 s TTL, bound to `client_id`, `redirect_uri`, `code_challenge`, `resource`. Re-use of a consumed code revokes all tokens issued from it.
- **BR-F04-22** Access tokens: opaque, 1 h TTL. Refresh tokens: single-use rotation; a reused refresh token revokes the entire family (`reuse_detected`) and emits `oauth.token_reuse_detected` (security event to F01 `security_event`). Sliding 30-day refresh lifetime, hard cap 90 days, then re-consent.
- **BR-F04-23** Effective permissions of an OAuth request = `scopes ∩ user's current effective permissions in that org/environment (incl. channel restrictions)`. Re-evaluated on every request; scopes never grant more than the user currently has.
- **BR-F04-24** Consent is required on first authorization and whenever the requested scopes or environments exceed the active consent. First-party clients (`registration_type = first_party`, e.g. the platform CLI) still show consent for environment selection but skip the "unverified app" warning.
- **BR-F04-25** Users without MFA enrolled cannot grant `:write`/`:delete`/money-moving scopes if the org enforces MFA (F02 org policy); consent shows a blocker with a link to enroll.
- **BR-F04-26** Org admins (`org.api_keys:write`) can see and revoke any consent granted inside their org; users can revoke their own in profile settings.
- **BR-F04-27** Dynamic client registration is open (no initial access token) for **public** clients only, rate limited to 10 registrations per IP per hour and 1 000 per day platform-wide per /24. Unused dynamic clients (no token issued for 30 days) are deleted.
- **BR-F04-28** Client ID Metadata Documents: when `client_id` is an https URL, the AS fetches it (≤ 5 KB, 5 s timeout, cache 24 h honoring `Cache-Control`), validates `client_id` equals the URL and `redirect_uris` contain the requested URI.
- **BR-F04-29** Confidential client secrets: rotation keeps the previous secret valid for 24 h.
- **BR-F04-30** Redirect URI rules: exact string match (no wildcards); https required except `http://127.0.0.1:{any port}/…`, `http://[::1]:{port}/…` and `http://localhost:{port}/…` (port ignored in matching for loopback per RFC 8252) and private-use URI schemes `^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+:/` (reverse-DNS) for native apps. Fragments forbidden.

### 6.3 API behaviour

- **BR-F04-40** Every request gets a request ID `req_<base62 uuidv7>` returned in `X-Request-Id`; a client-supplied `X-Request-Id` (≤ 128 printable chars) is logged as `client_request_id` and echoed as `X-Client-Request-Id`. The request ID becomes `correlation_id` of all domain events produced.
- **BR-F04-41** All Admin mutations accept `expected_version` (and `If-Match: W/"<version>"`). Mismatch → `CONFLICT` (409) with `details.current_version`. Omitting it means "last write wins" (allowed, but MCP-generated tools always fetch and pass it for `update` operations). The gateway reads `If-Match` into `expected_version` (both given and different → `INVALID`, `field: "If-Match"`) and answers a resource that carries `version` with `ETag: W/"<version>"`.
- **BR-F04-42** All Admin mutations (and Storefront checkout mutations) accept `Idempotency-Key`. Retention 24 h. Same key + same canonical input → stored response replayed with `Idempotent-Replayed: true`. Same key + different input → `IDEMPOTENCY_KEY_REUSED` (422). Concurrent request with same key in progress → `IDEMPOTENCY_IN_PROGRESS` (409, `Retry-After: 1`). Read operations ignore the header. Errors with status ≥ 500 and `RATE_LIMITED` are **not** stored (client may retry with same key); 4xx validation errors are stored.
- **BR-F04-43** Lists: `first` default 20, max 100; `last`/`before` supported; cursors are opaque, bound to (operation, filter, sort) hash — reuse with different filter → `INVALID_CURSOR`. Cursors expire after 24 h.
- **BR-F04-44** `total_count` is returned only when requested (`include_total: true`); exact up to 10 000, above that `total_count_is_estimate = true`.
- **BR-F04-45** Sorting: up to 3 sort keys; `id` is always appended as final tie-breaker; sortable fields are declared per operation in the registry; unknown field → `INVALID` (`field: "sort[0].field"`).
- **BR-F04-46** Channel resolution (channel-dependent operations): explicit `channel` argument (slug or `chn_` id) > `X-Channel` header > publishable key `default_channel_id` > if the environment has exactly one active channel, that channel > else `CHANNEL_REQUIRED` (400). Channel must be in the credential's channel restriction → else `CHANNEL_NOT_ALLOWED` (403). Inactive channel → `CHANNEL_INACTIVE` (Storefront) / allowed for Admin.
- **BR-F04-47** Locale resolution: explicit `locale` argument > `X-Locale` header > first `Accept-Language` match among `channel_locale` (Storefront) / `environment_locale` (Admin) > channel default locale > environment default locale. Unknown explicit locale → `LOCALE_NOT_SUPPORTED` (400). Translatable fields fall back per 01 §11. Response header `Content-Language` states the resolved locale.
- **BR-F04-48** Environment resolution: environment keys, app tokens and env-host URLs imply the environment; PATs, OAuth tokens with multiple environments and org keys require `X-Environment: env_…` on env-level calls to the org-level host, else `ENVIRONMENT_REQUIRED`. Mismatch between implied and header environment → `PERMISSION_DENIED`.
- **BR-F04-49** Bulk operations `<resource>.bulk_<verb>` accept ≤ 100 items (`TOO_MANY_ITEMS` above), return per-item results `{index, ok, id?, errors[]}`, and are not atomic unless the op declares `atomic: true` (then all-or-nothing).
- **BR-F04-50** Request body limit: 1 MB for JSON operations (`PAYLOAD_TOO_LARGE`, 413); file uploads go through F09 upload sessions.
- **BR-F04-51** Responses never contain `private_metadata` on the Storefront API, nor cost prices unless `products:read_cost` is held.

### 6.4 Apps & extensions

- **BR-F04-60** Metadata namespace: keys `app.<namespace>.*` in any entity's `metadata`/`private_metadata` are writable only by the app whose `namespace` matches (Refinement of 01 §4 — "`<app_id>`" is interpreted as the app's stable `namespace`, so the key survives environment cloning). Others (users, keys, other apps) may read them when they can read the entity. Attempts to write → `PERMISSION_DENIED` (`details.reason = "foreign_app_namespace"`).
- **BR-F04-61** App permissions must be environment-scope codes. The installer must hold every requested permission (BR-F04-04). Marketplace apps may additionally be limited by the platform's listing review.
- **BR-F04-62** An app in `inactive` status: tokens rejected (`APP_INACTIVE`), webhooks paused (deliveries `discarded` for async with reason, sync calls skipped → fallback), extensions hidden.
- **BR-F04-63** Manifest updates requesting additional permissions put the app into `pending_permission_update`; the app continues with old permissions until a staff member approves; removed permissions apply immediately.
- **BR-F04-64** Uninstall: revoke tokens; delete endpoints & subscriptions (pending deliveries `discarded`); delete extensions; notify the app (`app.uninstalled` delivered to the app's `token_target_url` with best effort, 1 attempt); if `delete_data_on_uninstall`, schedule purge of `app.<namespace>.*` metadata keys across the environment (F23-style bulk job, completes within 24 h); release `namespace` after purge.
- **BR-F04-65** Only one app (or built-in connector) may be bound as the *exclusive* implementation of an exclusive extension point per (extension point, channel) (§9.6). Non-exclusive points (filters) allow many, applied by `priority`.

### 6.5 Webhooks

- **BR-F04-70** A webhook endpoint may subscribe only to event types whose `required_permission` is held by its owner (app permissions for app-owned endpoints, creating principal's permissions for merchant-owned ones, re-evaluated at delivery time for app endpoints). Events failing the check at delivery time are skipped (`discarded`, reason `permission_lost`).
- **BR-F04-71** `domain_event.is_test = true` events are delivered only to the endpoint(s) targeted by the test send.
- **BR-F04-72** Async deliveries are **at-least-once**; receivers must dedupe on `webhook-id` (= `domain_event.id`; replays keep the same `webhook-id` and add `webhook-replay: <delivery id>`).
- **BR-F04-73** Success = HTTP 2xx within `timeout_ms`. Redirects (3xx) are **not** followed and count as failure. `410 Gone` disables the endpoint immediately (`gone_410`).
- **BR-F04-74** Target URLs are re-resolved on every attempt; any resolved IP in private (RFC 1918), loopback, link-local, CGNAT (100.64/10), multicast or platform-internal ranges → attempt fails with `ssrf_blocked` (no request sent). Three consecutive SSRF blocks disable the endpoint (`ssrf_blocked`).
- **BR-F04-75** Channel-restricted owners (apps with `channel_ids`) only receive events whose `channel_id` is NULL or within their channels.

### 6.6 Event bus

- **BR-F04-80** Every state change that emits events writes them into `domain_event` **in the same DB transaction** (outbox). No module publishes directly to the bus.
- **BR-F04-81** `sequence` is strictly increasing per environment in commit order (§8.8); `subject_sequence` strictly increasing per subject.
- **BR-F04-82** Payload size ≤ 1 MB; modules exceeding it must emit a reduced payload with `data.truncated = true` and a `data.fetch` hint (`{operation: "order.get", id}`).
- **BR-F04-83** Consumers must be idempotent on `event.id`; processing failures retry with backoff (1 s → 5 min, 10 attempts) then park the event in the consumer's dead-letter list and advance (so one poison event does not block the stream); parked events are visible in the event explorer with a "re-process" action.

### 6.7 MCP

- **BR-F04-90** MCP is enabled by default for every environment (`developer_settings.mcp_enabled = true`); disabling returns `MCP_DISABLED` (403) to new sessions and terminates active ones.
- **BR-F04-91** An MCP session's effective permissions = credential ceiling ∩ session narrowing ∩ (read_only ⇒ only `:read`) ∩ toolset (tools outside active toolsets are not callable even if permitted). For user-bound credentials the user's live permissions are re-evaluated on every tool call.
- **BR-F04-92** Every MCP mutation produces the same audit entries and domain events as the equivalent Admin API call, with `actor_via.mcp_session_id` set.
- **BR-F04-93** Destructive, bulk (> 10 items affected) and money-moving tools require confirmation per `developer_settings.mcp_confirmation_policy` (§8.18). API-key and app-token sessions are considered **unattended**: for them confirmation is satisfied only by the two-step `confirmation_token` protocol, never by elicitation. There is no "skip confirmation" flag.
- **BR-F04-94** Tool results are capped at 100 KB of text content; larger results are truncated with `truncated: true` and a `next_cursor` or a hint to narrow the query.

---

## 7. State machines

### 7.1 API key / PAT / app token

```mermaid
stateDiagram-v2
    [*] --> active: create (secret shown once)
    active --> rolling_expiry: rotate (overlap > 0)
    active --> revoked: revoke | rotate (overlap = 0) | leaked
    active --> expired: expires_at reached
    rolling_expiry --> revoked: overlap_ends_at reached (reason=rotation) | revoke
    rolling_expiry --> expired: expires_at reached first
    revoked --> [*]
    expired --> [*]
```

PATs and app tokens use the same machine without `rolling_expiry` (PATs: "regenerate" creates a new token and revokes the old immediately).

### 7.2 OAuth refresh-token family

```mermaid
stateDiagram-v2
    [*] --> code_issued: user consents
    code_issued --> tokens_issued: code exchanged (PKCE ok)
    code_issued --> expired: 60 s
    code_issued --> family_revoked: code reused
    tokens_issued --> tokens_issued: refresh (old refresh used_at set, new pair issued)
    tokens_issued --> family_revoked: refresh token reused | consent revoked | user removed | client suspended
    tokens_issued --> reconsent_required: 90-day hard cap
    family_revoked --> [*]
    reconsent_required --> [*]
```

### 7.3 App lifecycle

```mermaid
stateDiagram-v2
    [*] --> installing: app.install (manifest validated, consent given)
    installing --> active: token POST to token_target_url → 2xx
    installing --> install_failed: manifest fetch / token POST failed
    install_failed --> installing: app.retry_install
    install_failed --> uninstalled: app.uninstall
    active --> inactive: app.deactivate | health critical (manual only)
    inactive --> active: app.activate
    active --> pending_permission_update: manifest update requests new permissions
    pending_permission_update --> active: staff approves | staff rejects (keeps old manifest)
    active --> uninstalling: app.uninstall
    inactive --> uninstalling: app.uninstall
    pending_permission_update --> uninstalling: app.uninstall
    uninstalling --> uninstalled: tokens revoked, endpoints removed, (data purge done)
    uninstalled --> [*]
```

### 7.4 Webhook endpoint

```mermaid
stateDiagram-v2
    [*] --> active
    active --> paused: webhook_endpoint.pause
    paused --> active: webhook_endpoint.resume (queued events delivered)
    active --> disabled: auto-disable (sustained failure) | 410 Gone | SSRF x3 | app inactive
    paused --> disabled: app inactive
    disabled --> active: webhook_endpoint.reenable (optionally replay since disabled_at)
    active --> [*]: delete
    paused --> [*]: delete
    disabled --> [*]: delete
```

While `paused`, deliveries are created with `status = pending` and held (not attempted) for at most 72 h; older held deliveries become `failed` (`last_error_kind = null`, note "expired while paused"). While `disabled`, deliveries are **not created**; replay recovers them from `domain_event` (≤ retention).

### 7.5 Webhook delivery

```mermaid
stateDiagram-v2
    [*] --> pending: event matched subscription + filter
    pending --> blocked: strict_ordering and earlier delivery for same subject unresolved
    blocked --> pending: predecessor succeeded/failed
    pending --> in_flight: dispatcher picks (concurrency slot free)
    in_flight --> succeeded: 2xx
    in_flight --> retrying: non-2xx / timeout / network, attempts < 7
    retrying --> in_flight: next_attempt_at reached
    in_flight --> failed: attempts = 7 | 410
    pending --> discarded: endpoint deleted / permission lost / app uninstalled
    retrying --> discarded: endpoint deleted
    succeeded --> [*]
    failed --> [*]
    discarded --> [*]
```

`failed` deliveries can be replayed (creates a new delivery `kind = replay`); the original row is immutable.

### 7.6 Sync extension circuit breaker (per endpoint)

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> open: ≥ 5 failures AND failure ratio ≥ 50 % in rolling 60 s
    open --> half_open: 30 s elapsed (doubles up to 5 min on repeated opens)
    half_open --> closed: probe call succeeds
    half_open --> open: probe call fails
    open --> closed: app.reenable_sync (manual reset)
```

### 7.7 MCP session

```mermaid
stateDiagram-v2
    [*] --> active: initialize (auth ok)
    active --> active: tool call / list / resource read (last_activity_at bumped)
    active --> closed: client DELETE / transport closed
    active --> expired: idle 30 min | lifetime 24 h
    active --> terminated: admin terminate | credential revoked | MCP disabled
    closed --> [*]
    expired --> [*]
    terminated --> [*]
```

### 7.8 MCP confirmation (per tool call)

```mermaid
stateDiagram-v2
    [*] --> evaluate
    evaluate --> execute: confirmation not required
    evaluate --> elicit: required AND client supports elicitation AND human-bound session
    evaluate --> token_issued: required AND (no elicitation OR unattended)
    elicit --> execute: user accepts
    elicit --> declined: user declines / cancels
    token_issued --> execute: same tool + same args hash + token valid (≤ 5 min, single use)
    token_issued --> expired: 5 min
    execute --> [*]
    declined --> [*]
    expired --> [*]
```

---

## 8. Algorithms & computations

### 8.1 Token generation & verification

```
function generate_token(prefix):
    random = base62(csprng_bytes(28))[0:37]
    checksum = base62(crc32(prefix + random)).padStart(6, '0')
    token = prefix + random + checksum
    return token, hmac_sha256(pepper[current_key_id], token), current_key_id, token[-4:]

function lookup_credential(token):
    prefix = match_known_prefix(token)              # longest-match over BR-F04-02 list
    if prefix is null: return UNAUTHENTICATED("unknown_token_format")
    body = token[len(prefix):]
    if len(body) != 43 or crc32_check_fails(prefix, body): return UNAUTHENTICATED("malformed_token")
    for key_id in active_pepper_ids (current first):  # pepper rotation window
        row = table_for(prefix).find_by_hash(hmac_sha256(pepper[key_id], token))
        if row: break
    if not row: return UNAUTHENTICATED("invalid_token")
    if row.status in (revoked): return UNAUTHENTICATED("token_revoked")       # code KEY_REVOKED
    if row.status == expired or (row.expires_at and row.expires_at <= now()): return UNAUTHENTICATED("token_expired")
    if row.status == rolling_expiry and row.overlap_ends_at <= now(): return UNAUTHENTICATED("token_revoked")
    enqueue_last_used_update(row, ip, ua)            # coalesced, async
    return row
```

Verified credentials are cached in-memory for 30 s keyed by hash (revocation propagates via a pub/sub invalidation message within 2 s; cache TTL bounds the worst case).

### 8.2 Request authentication pipeline

```
function authenticate(request, surface):
    request.id = new_request_id()
    creds = []
    if header Authorization: Bearer <t>       → creds.push(t)
    if header X-Publishable-Key: <pk>         → creds.push(pk)        # storefront
    if surface == storefront and header X-Customer-Token present → customer_token = …   # F14 validates
    if cookie dashboard_session and surface in (admin, org) → creds.push(session)       # F01 validates, CSRF token required

    if surface == storefront:
        principal = resolve(pk or Bearer(sk|rk|apt|oat))   # privileged storefront if not pk
        if not principal: UNAUTHENTICATED
        if not developer_settings.storefront_traffic_enabled and principal.kind == publishable:
            return STOREFRONT_TRAFFIC_DISABLED (503)
        customer = F14.validate_customer_token(customer_token) if present   # 401 CUSTOMER_TOKEN_INVALID on failure
    else:
        if creds empty: UNAUTHENTICATED (401, WWW-Authenticate: Bearer resource_metadata="…")
        principal = resolve(first credential)
        if principal.kind == publishable: PERMISSION_DENIED("publishable_key_admin_call")

    environment = resolve_environment(request, principal)            # BR-F04-48
    check_environment_status(environment, principal)                  # BR-F04-14/15
    check_ip_allowlist(principal, environment, request.client_ip)     # BR-F04-10
    check_origin(principal, request.origin)                           # BR-F04-11 / CORS §8.16
    api_version = resolve_api_version(request, principal, environment) # §8.15
    effective = effective_permissions(principal, environment)          # §8.3
    return Context(principal, environment, api_version, effective, request.id)
```

### 8.3 Effective permission evaluation

```
function effective_permissions(principal, env):
    case principal.type:
      dashboard_user:  P = F02.permissions_of(user, env)        # roles assigned to org/store/env; with channel restrictions
      org_secret key:  P = key.permissions (org codes) ∪ (env ∈ key.environment_ids ? key.env_permissions : ∅)
      secret key:      P = ALL_ENV_PERMISSIONS ; channels = key.channel_ids or ALL
      restricted key:  P = key.permissions ; channels = key.channel_ids or ALL
      publishable key: P = STOREFRONT_SCOPE ; channels = key.channel_ids
      pat:             P = F02.permissions_of(user, env) ∩ (pat.permissions or ALL)
                       if pat.read_only: P = {p ∈ P | action(p) == 'read'}
                       require env ∈ pat.environment_ids (if set) and org ∈ pat.organization_ids (if set)
      app_token:       P = app.permissions ; channels = app.channel_ids or ALL ; require app.status == active
      app_user_token:  P = jwt.perms ∩ F02.permissions_of(jwt.sub, env) ∩ app.permissions   # iframe bridge JWT (§9.8.4), 5 min TTL
      oauth:           P = F02.permissions_of(user, env) ∩ expand_scopes(token.scopes)
                       require env ∈ token.environment_ids (env-level) 
      mcp session:     P = effective_permissions(session.credential) ∩ (narrowed or ALL) ∩ read_only_filter
    channels = intersection of all channel restrictions encountered (user role restriction ∩ key/app restriction)
    return (P, channels)

function authorize(operation, ctx, input):
    required = registry[operation].permissions        # list; ALL must be held
    missing = required − ctx.P
    if missing: PERMISSION_DENIED(details.missing_permissions = missing)
    if registry[operation].channel_scoped and ctx.channels != ALL:
        enforce channel filter on reads; reject writes touching other channels with CHANNEL_NOT_ALLOWED
    if registry[operation].requires_mfa_step_up and principal is dashboard_user and session.mfa_age > 15 min:
        MFA_REQUIRED (401)                              # F01 step-up; e.g. api_key.create(secret), app.install
```

### 8.4 Rate limiting (token bucket)

Two buckets per **limit key**, both must allow the request:

| Bucket | Limit key | Unit |
|---|---|---|
| Request bucket | Admin: `(env, credential_id)`; Storefront: `(env, publishable_key_id)` **and** `(env, client_ip)` for uncached requests (a secret or restricted key without `X-Shopper-IP`: `(env, credential_id)` server bucket instead of the IP one, BR-F04-10b); Org API: `(org, credential_id)`; MCP: `(env, mcp_session_id)` | 1 per request |
| Cost bucket | Same key as request bucket (Admin & Storefront only) | query cost units (§8.5) |

```
# Generic cell-rate token bucket (GCRA-equivalent), stored in a low-latency KV store
function take(bucket_key, rate_per_s, burst, cost):
    now = monotonic_now()
    state = kv.get(bucket_key) or {tokens: burst, ts: now}
    tokens = min(burst, state.tokens + (now - state.ts) * rate_per_s)
    if tokens < cost:
        retry_after = ceil((cost - tokens) / rate_per_s)
        return DENY(retry_after, remaining = floor(tokens))
    kv.set(bucket_key, {tokens: tokens - cost, ts: now}, ttl = burst / rate_per_s + 1)
    return ALLOW(remaining = floor(tokens - cost), reset = ceil((burst - (tokens - cost)) / rate_per_s))
```

- Request bucket empty → `RATE_LIMITED` (429) with `Retry-After`, `details.bucket = "requests"`. Cost bucket empty → also `RATE_LIMITED` (429) with `details.bucket = "cost"`; a *single* request whose cost exceeds `max_single_query_cost` is rejected **before execution** with `QUERY_COST_EXCEEDED` (400) and never consumes tokens.
- Headers on every response (IETF `RateLimit` header fields draft, structured form):
  - `RateLimit-Policy: "requests";q=100;w=1, "cost";q=2000;w=1`
  - `RateLimit: "requests";r=87;t=1, "cost";r=1810;t=1`  (remaining `r`, seconds to full reset `t`)
  - `X-Query-Cost: 14` (actual) and `X-Query-Cost-Estimated: 20`
  - On 429: `Retry-After: <seconds>`
- Plan values: §14.2. Non-production environments get 50 % of production limits (min = Starter values).
- Dashboard sessions use a separate, generous bucket (5× Admin plan rate) keyed by user so staff UI is not starved by integrations.

Implementation notes (F04.7): the gateway parses and validates the input, estimates the cost (`QUERY_COST_EXCEEDED` / `QUERY_TOO_COMPLEX` consume nothing, not even the request token; invalid requests are not charged either), then takes the request token and the estimated cost, and refunds `estimated − actual` after the run. The Org API has a request bucket only. Entitlement keys read: `api.admin.rate_per_second`, `api.admin.burst`, `api.admin.cost_per_second`, `api.admin.cost_burst`, `api.storefront.rate_per_second`, `api.storefront.cost_per_second`, `api.storefront.rate_per_ip_per_second`, `api.storefront.rate_per_ip_burst` (F03 defines them; until then every organization gets the Starter values). §14.2 gives no burst for the Storefront request and cost buckets: 4× and 10× the per-second rate. Non-production environments get 50 % of rate **and** burst, never below Starter. A dashboard session (`Principal.dashboardSession`) gets 5× rate and burst in its own bucket keyed by user. With two request buckets (key and IP) `RateLimit` reports the tighter one. Buckets live in Redis (one Lua script on the Redis clock); if the store fails the request is let through and the failure logged. Expansion is read from `input.expand`, a connection is sized with `path:first`. The `mcp_session` bucket arrives with F04.16.

### 8.5 Query cost

Cost is computed from the operation registry before execution:

```
function query_cost(operation, input, selection):
    op = registry[operation]
    cost = op.base_cost                         # reads: 1, mutations: 10, bulk mutations: 10 + 2*items, exports: 50
    if op.kind == list:
        n = input.first or input.last or 20
        cost += ceil(n / 10)                    # 1 unit per 10 items requested
    for each expanded relation r in selection (wire-specific: nested selection, `expand[]`, includes):
        n_r = r.is_connection ? (r.first or 20) : 1
        cost += multiplier(parent_n) * (r.base_cost + ceil(n_r / 10))
        recurse into r with parent_n = parent_n * n_r
    if input.search (full-text): cost += 5
    if op.calls_sync_extension: cost += 5
    return cost

# Limits
max_single_query_cost:   Admin 1 000 ; Storefront 500
max_selection_depth:     Admin 8 ; Storefront 6     → QUERY_TOO_COMPLEX (400)
```

Actual cost (`X-Query-Cost`) recomputes with real item counts; the bucket is charged the **estimated** cost up-front and refunded `estimated − actual` (never below 1) after execution.

### 8.6 Idempotency middleware

```
function with_idempotency(ctx, operation, input, key):
    if key is null or registry[operation].kind == read: return execute()
    if not valid_key(key): INVALID(field="Idempotency-Key")
    fp = ctx.credential_fingerprint
    h = sha256(canonical_json(operation, input))     # keys sorted, numbers normalized, nulls kept
    rec = insert_or_get(org, env, fp, key, operation, h, status=in_progress, locked_until=now()+60s)
    if rec.inserted:
        try:
            resp = execute()
            if resp.status < 500 and resp.code != RATE_LIMITED:
                update rec set status=completed, response=compress(resp)
            else: delete rec
            return resp
        except: delete rec; raise
    if rec.request_hash != h or rec.operation != operation: return IDEMPOTENCY_KEY_REUSED (422)
    if rec.status == in_progress:
        if rec.locked_until < now(): take over lock (crash recovery) and execute as above
        else: return IDEMPOTENCY_IN_PROGRESS (409, Retry-After: 1)
    return replay(rec.response) with header Idempotent-Replayed: true
```

Implementation notes (F04.6): the claim (`insert_or_get`) commits in its own transaction so a concurrent request sees it at once; a success is stored in the **handler's own transaction**, so the effects and the stored response commit together and a takeover after a crash never repeats effects. A 4xx answer is stored in a separate transaction after the handler rolled back. A key is 1–255 printable ASCII characters without spaces. Only operations that are not reads take part; the header is ignored on `get`, `list` and `read_action`. A response whose compressed form exceeds 1 MB cannot be replayed: its record is removed and a repeat runs again. The hash covers the operation name and the parsed input (defaults applied). The purge (`purgeExpiredIdempotency`, cross-environment reason `idempotency_purge`) is called by the worker once F04.8 exists; until then an expired record is simply ignored and replaced by the next claim.

### 8.7 Pagination cursor

```
cursor = base64url( hmac_sign( { v:1, op, filter_hash, sort_hash, keys:[sort values of boundary row…, id], dir, exp: now()+24h } ) )
```
Signed with a platform key so clients cannot forge sort positions. Keyset pagination: `WHERE (sort1, sort2, id) > (:v1, :v2, :id)` respecting per-key direction and `nulls` placement.

### 8.8 Outbox sequence assignment & relay

```
# Within the business transaction (module code calls events.emit(type, subject, data, changes)):
INSERT INTO domain_event (id, environment_id, type, schema_version, subject_type, subject_id,
        subject_sequence, data, changes, actor…, correlation_id, causation_id, channel_id, sequence)
VALUES (…, subject_sequence = next_subject_seq(env, subject_id),      # row lock on a small per-subject counter table or advisory lock
        sequence = NULL)                                               # assigned by relay

# Relay (one active worker per environment shard, leader-elected):
loop:
    rows = SELECT … FROM domain_event
           WHERE environment_id = :env AND published_at IS NULL
           ORDER BY recorded_at, id LIMIT 500 FOR UPDATE SKIP LOCKED
    # Commit-order safety: only take rows whose transaction is visible and older than 200 ms
    # (prevents a later-committing earlier-id transaction from being skipped)
    for row in rows:
        row.sequence = nextval(env_event_seq)
        bus.publish(topic = "env." + env, partition_key = row.subject_id, message = envelope(row))
    UPDATE domain_event SET sequence = …, published_at = now() WHERE id IN rows
    sleep(50 ms if rows else 250 ms)
```

Implementation notes (F04.8): one relay works at a time (a transaction-level advisory lock), so `sequence` is strictly increasing in publication order without leader election; a round takes at most 500 rows older than 200 ms. Within a batch, rows of one subject are published in `subject_sequence` order, which can differ from `recorded_at` (a transaction that started first may have waited for the subject counter). Publication and the `published_at` update share one transaction: a bus failure rolls the batch back and the next round retries it. The bus is one BullMQ queue per consumer (`events.<consumer_key>`) with the event id as job id, so a re-published event is dropped. A consumer processes one event at a time in publication order, retries 1 s doubling to 5 min for 10 attempts, then parks the event (it stays in the queue's failed set) and its cursor moves on.
Implementation may instead use logical replication / CDC on `domain_event`; the observable contract is: (a) every committed event is published exactly once to the bus (bus delivery is at-least-once), (b) `sequence` is gap-tolerant but strictly increasing in publication order, (c) for a given subject, publication order = `subject_sequence` order.

### 8.9 Webhook fan-out

```
consumer "webhooks" on event e:
    if e.is_test: endpoints = [test target]; goto create
    subs = subscription_index(env).match(e.type)   # exact + wildcard (prefix trie); a sensitive event (F14 🔑, `sensitive` in the event registry) matches exact subscriptions only
    for sub in subs:
        ep = sub.endpoint
        if ep.kind != async or ep.status == disabled: continue
        if not owner_can_receive(ep, e): continue          # BR-F04-70, BR-F04-75
        if sub.filter and not eval_predicate(sub.filter, envelope_for_filter(e)): continue
        payload = shape(e, ep)                              # §8.11 (version transform + fields)
        create webhook_delivery(kind=event, status = ep.status == paused ? pending(held) : pending,
                                subject_id, subject_sequence, payload)
    dedupe: UNIQUE (webhook_endpoint_id, domain_event_id, kind='event') prevents double fan-out on consumer retry
```

### 8.10 Predicate DSL (webhook filters, MCP filters, event explorer)

JSON predicates evaluated against a JSON document (for webhooks: the envelope after version transform, **before** field selection).

Grammar:
```
predicate   := { "and": [predicate, …] } | { "or": [predicate, …] } | { "not": predicate } | comparison
comparison  := { "<path>": { "<op>": value } }
path        := dot path into document; array traversal with "[]" means "any element" (e.g. "data.lines[].sku")
op          := eq | neq | in | nin | gt | gte | lt | lte | between | contains | starts_with | ends_with
             | exists | is_null | matches (RE2, ≤ 200 chars) | size_gt | size_lt
value types := string | number | boolean | null | array (for in/nin/between)
```
Limits: ≤ 50 comparisons, depth ≤ 6, ≤ 8 KB. Money amounts are compared as decimals (strings parsed). Missing path ⇒ comparison false (except `exists:false`, `is_null:true`).

Example — "only channel `pl` orders over 500 PLN that contain SKU starting with `TSH-`":
```json
{
  "and": [
    { "data.channel.slug": { "eq": "pl" } },
    { "data.total_gross.amount": { "gte": "500.00" } },
    { "data.lines[].sku": { "starts_with": "TSH-" } }
  ]
}
```

The same grammar is used for Admin list `filter` objects with the difference that list filters address resource fields directly (`{"status": {"in": ["unfulfilled"]}}`) and operations declare which fields/ops are filterable (unknown → `INVALID`, `field: "filter.<path>"`).

### 8.11 Payload shaping

```
function shape(event, endpoint):
    env = envelope(event)                                    # 01 §9.1 + "api_version"
    env.data = transform_to_version(event.type, event.data, event.schema_version, endpoint.api_version)
    if endpoint.payload_mode == thin:
        env.data = { "id": prefixed(event.subject_id) }      # receiver fetches via Admin API
    elif endpoint.fields:
        env.data = select_fields(env.data, endpoint.fields)  # paths like "lines.sku" select within arrays; "id" always included
        env.changes = filter(env.changes, endpoint.fields)
    body = json(env)
    if size(body) > 256 KB:
        env.data = { "id": …, "truncated": true, "fetch": { "operation": "<resource>.get", "id": … } }
        body = json(env)
    return body
```

Envelope additions for webhooks: `"api_version": "2026-12-01"`, `"subject_sequence": 42`, `"test": false`.

### 8.12 Delivery dispatch, retries, ordering

Retry schedule (attempt n → delay before attempt n+1), with **full jitter ±20 %**:

| Attempt | Delay after previous attempt | Cumulative (approx.) |
|---|---|---|
| 1 | immediate | 0 |
| 2 | 1 min | 1 min |
| 3 | 5 min | 6 min |
| 4 | 30 min | 36 min |
| 5 | 2 h | 2 h 36 min |
| 6 | 6 h | 8 h 36 min |
| 7 | 15 h | ≈ 23 h 36 min |

```
dispatcher loop (per endpoint, max_concurrency slots):
    d = next due delivery (status pending/retrying, next_attempt_at ≤ now) ordered by (subject_sequence within subject, created_at)
    if endpoint.strict_ordering and exists earlier unresolved delivery for same subject: d.status = blocked; continue
    sign & send (§8.13); record attempt
    if 2xx: d.succeeded; endpoint.on_success()
    elif status == 410: d.failed; disable endpoint (gone_410)
    else:
        if status == 429 and Retry-After present: delay = clamp(Retry-After, 1 s, 1 h)
        else: delay = schedule[attempt] * uniform(0.8, 1.2)
        if attempt < 7: d.retrying, next_attempt_at = now + delay
        else: d.failed; endpoint.on_final_failure()
```

Ordering: without `strict_ordering`, first attempts are dispatched in `subject_sequence` order but a retrying delivery does not block later ones (receivers use `subject_sequence` to discard stale updates). With `strict_ordering = true`, a subject's queue is blocked until its head succeeds or finally fails (failures then unblock the rest). (Refinement of 01 §9.1 for webhook transport.)

### 8.13 Signing (Standard Webhooks compatible)

```
headers:
  content-type: application/json
  user-agent: CommercePlatform-Webhooks/1.0
  webhook-id: evt_…                 # domain event id (sync calls: whd_… delivery id)
  webhook-timestamp: 1764670500     # unix seconds at attempt time
  webhook-signature: v1,<base64(HMAC_SHA256(secret_bytes, webhook-id + "." + webhook-timestamp + "." + body))>
                     [space v1,<sig with previous secret> during rotation]
  webhook-event: order.paid
  webhook-environment: env_…
  webhook-delivery: whd_…
  webhook-attempt: 3
  webhook-replay: whd_…             # only on replays (id of original delivery)
```

Receiver verification (documented sample, pseudo-code):
```
function verify(headers, raw_body, secrets[]):
    ts = int(headers["webhook-timestamp"])
    if abs(now_unix() - ts) > 300: reject("timestamp outside tolerance")
    signed = headers["webhook-id"] + "." + ts + "." + raw_body
    for s in secrets:
        expected = base64(hmac_sha256(base64decode(s.removeprefix("whsec_")), signed))
        for sig in headers["webhook-signature"].split(" "):
            if sig.startswith("v1,") and constant_time_eq(sig[3:], expected): return ok
    reject("bad signature")
```

Secret rotation (`webhook_endpoint.rotate_secret`): new secret becomes current; previous kept for `overlap` (default 24 h, 0–7 d) and both signatures are sent. The new secret is returned once in the response and remains revealable via `webhook_endpoint.reveal_secret` (`webhooks:write`, audited).

### 8.14 Auto-disable & failure notifications

```
endpoint.on_final_failure():
    consecutive_failures += 1 ; last_failure_at = now ; failing_since = failing_since or now
    if failure_notified_level < 1:   notify(level=1, "Webhook endpoint failing")         ; level=1
    if now - failing_since ≥ 24 h and level < 2: notify(level=2, "failing for 24 h; will be disabled in 48 h") ; level=2
    if now - failing_since ≥ 72 h and consecutive_failures ≥ 20 and last_success_at < failing_since:
        status = disabled ; disabled_reason = auto_failure ; disabled_at = now
        notify(level=3, "disabled") ; emit webhook_endpoint.disabled ; if app-owned: app_problem(source=webhook_failures)
endpoint.on_success():
    consecutive_failures = 0 ; failing_since = null ; last_success_at = now
    if failure_notified_level > 0: notify("recovered") ; failure_notified_level = 0
```
Notifications: F25 `staff_notification` to users with `webhooks:write` in the env + `developer_contact_emails` (email via platform mailer, not merchant F19 providers).

### 8.15 API version resolution & transforms

```
resolve_api_version(request, principal, env):
    v = header "API-Version" ?? principal.pinned_version (key.api_version / app.api_version) ?? developer_settings.default_api_version
    if v not in SUPPORTED: if v in SUNSET: API_VERSION_SUNSET (410) else UNSUPPORTED_API_VERSION (400)
    if v in DEPRECATED: response headers
        Deprecation: @<unix ts of deprecation date>        # RFC 9745
        Sunset: <HTTP-date of sunset>                       # RFC 8594
        Link: <https://docs…/changelog#v>; rel="deprecation"
    return v
```
Each breaking change is implemented as a pair of transforms (`request_down→up`, `response_up→down`) attached to the version that introduced it; a request in version V passes through all transforms between V and latest. Webhook payloads use the endpoint's `api_version` via `transform_to_version`.

### 8.16 Storefront CDN caching & purge

Cacheable: Storefront **read** operations without a customer token and without `preview=true`, sent as HTTP GET (persisted/registered operations or GET query string). Everything else → `Cache-Control: private, no-store`.

```
cache_key = hash(
    environment_id, api_version, operation, canonical(variables),
    channel_id, locale, currency(channel), country (if op declares geo-dependent pricing),
    price_context = "public"                       # customer-specific price lists bypass cache
)
response headers:
    Cache-Control: public, max-age=0, s-maxage=<ttl>, stale-while-revalidate=<swr>, stale-if-error=86400
    Surrogate-Key: <space-separated tags, ≤ 1 000, each ≤ 64 chars>
    ETag: W/"<hash of body>"
    Vary: Accept-Language, X-Channel, X-Locale, API-Version
```

Surrogate tags emitted by resolvers: `env:<env>`, `<prefix>_<id>` for every entity rendered (e.g. `prd_…`, `var_…`, `pty_…` (the product's type), `cat_…`, `col_…`, `pag_…`, `mnu_…`, `lay_…`), list tags `list:product:<channel>`, `list:category`, `chn:<channel_id>`, `settings`.

Purge consumer (`cache_purge`) mapping (soft purge = mark stale; serves stale-while-revalidate):

| Event pattern | Purge tags |
|---|---|
| `product.*`, `variant.*` (incl. price_changed) | `prd_<id>`, `var_<ids>`, `list:product:<channel>` (for listing-affecting changes) |
| `product.published/unpublished` | `prd_<id>`, `list:product:<channel_id>` |
| `stock.updated`, `variant.out_of_stock/back_in_stock` | `var_<id>`, `prd_<product_id>` (availability flags only; coalesced 5 s) |
| `category.*`, `collection.*`, `brand.*` | `<prefix>_<id>`, `list:<entity>` |
| F06 `product_type.*` (attributes assigned, removed, reordered; scalar changes) | `pty_<id>` (every product response carries its type's tag), `list:product` |
| `promotion.started/ended`, `promotion.*` | `list:product:<channel>` for affected channels (catalogue promotions change displayed prices) |
| F21 `page.*`, `menu.*`, `url_redirect.*` | entity tag |
| F27 `storefront_layout.published`, `storefront_layout.deleted` | `lay_<id>` and the target tag `layoutTargetTag(client_key, target, channel_id)` from `@commerce/layouts` built from the payload (03 C-24, F27.6 notes) |
| F05 `channel.*`, `store_settings.updated` | `chn:<id>` / `settings` |
| Manual `storefront_cache.purge` | given tags or `env:<env>` (purge all) |

Purge latency target: p95 < 5 s from event commit. Purges are batched (≤ 100 tags per request, ≤ 1 s batching window).

### 8.17 CORS

- Storefront API: preflight answered at edge. `Access-Control-Allow-Origin` = request Origin if publishable key's `allowed_origins` is empty/`*` or contains it; else request rejected `ORIGIN_NOT_ALLOWED` (403). The key is resolved from `X-Publishable-Key` on the actual request; for preflight (no key) the edge allows `*` with `Access-Control-Allow-Headers: Authorization, Content-Type, X-Publishable-Key, X-Customer-Token, X-Channel, X-Locale, API-Version, Idempotency-Key, X-Request-Id` and `Access-Control-Max-Age: 600`. Credentials (cookies) are never used by the Storefront API (`Access-Control-Allow-Credentials` not sent).
- Admin API: allowed origins = dashboard origin + `admin_allowed_origins`. Exposed headers: `X-Request-Id, RateLimit, RateLimit-Policy, Retry-After, Deprecation, Sunset, X-Query-Cost, Idempotent-Replayed`.
- MCP endpoints: CORS allowed for any origin **only** for OAuth-authenticated requests (browser-based MCP clients); requests with API keys/PATs and an Origin header follow BR-F04-11. Origin header validated to prevent DNS-rebinding per MCP transport security guidance.

### 8.18 MCP tool generation from the Operation Registry

```
for op in registry.admin_operations(api_version = session.api_version):
    if op.mcp.exclude: continue                         # e.g. oauth internals, file upload chunk ops
    tool.name = op.name.replace('.', '_')               # product.create → product_create ; ≤ 64 chars, ^[a-z][a-z0-9_]*$
    tool.title = op.title                               # "Create product"
    tool.description = op.summary + "\n\n" + op.mcp_notes
                     + "\nRequired permissions: " + join(op.permissions)
                     + (op.kind == list ? "\nSupports pagination via `after` cursor." : "")
    tool.inputSchema = jsonschema(op.input)             # JSON Schema 2020-12; $refs inlined (depth ≤ 6) ; prefixed IDs typed as string with pattern
        + (op.kind != read ? { dry_run: {type: boolean, default: false} } : {})
        + (op.supports_expected_version ? { expected_version: {type: integer} } : {})
        + (requires_confirmation(op) ? { confirmation_token: {type: string, pattern: "^mcf_"} } : {})
        + (op.channel_scoped ? { channel: {type: string, description: "Channel slug or chn_ id"} } : {})
    tool.outputSchema = jsonschema(op.output)           # structuredContent is returned alongside text summary
    tool.annotations = {
        readOnlyHint:    op.kind in (get, list, read_action),
        destructiveHint: op.destructive,                # delete, cancel, refund, void, revoke, bulk_delete, uninstall …
        idempotentHint:  op.idempotent,                 # get/list/set/update-with-version/delete
        openWorldHint:   op.external_effects            # sends messages, calls PSP/carrier, posts to webhooks
    }
    tool._meta = { "operation": op.name, "permissions": op.permissions, "toolsets": op.toolsets, "api_version": v }
    register(tool)

requires_confirmation(op) =
    policy == all_writes          ? op.kind != read
    policy == destructive_and_bulk? op.destructive or op.money_moving or op.bulk
    policy == destructive         ? op.destructive or op.money_moving
```

`tools/list` for a session returns only tools where `op.permissions ⊆ session.effective` AND tool ∈ active toolsets AND (!read_only or readOnlyHint). Results paginate (`nextCursor`) at 200 tools per page. When permissions, toolsets or environment change mid-session the server sends `notifications/tools/list_changed`.

Confirmation flow:
```
on tools/call(name, args):
    if requires_confirmation(op) and not args.dry_run:
        h = sha256(canonical(args minus confirmation_token))
        if args.confirmation_token:
            tok = verify(args.confirmation_token)       # signed: {session, tool, h, exp, nonce}; single use
            if invalid/expired/mismatch: return error CONFIRMATION_INVALID
        elif session.is_human and client supports elicitation:
            preview = execute(op, args, dry_run=true)
            answer = elicitation/create(message = summarize(preview), requestedSchema = {confirm: boolean})
            if answer.action != "accept" or not answer.content.confirm: return error CONFIRMATION_DECLINED
        else:
            preview = execute(op, args, dry_run=true)
            return result(isError=false, structuredContent = {
                status: "confirmation_required",
                summary: summarize(preview), preview: preview.diff,
                confirmation_token: sign({session, tool, h, exp: now+300s, nonce}),
                expires_in: 300 })
    return execute(op, args)
```

### 8.19 Redaction (logs: API requests, MCP arguments, integration logs reuse this)

```
REDACT_KEYS = /(pass(word)?|secret|token|api[_-]?key|authorization|cookie|card(_number)?|pan|cvc|cvv|iban|account_number|routing|ssn|pesel|private_key|client_secret|refresh)/i
PII_KEYS    = /(email|phone|first_name|last_name|street_address_1|street_address_2|postal_code|vat_id|ip|birth)/i
function redact(json, can_see_pii):
    walk json: if key ~ REDACT_KEYS → "[REDACTED]"
               elif key ~ PII_KEYS and not can_see_pii → mask (email "j***@e***.com", phone "+48*******89", others "[PII]")
    strings > 2 KB truncated with "…[truncated N bytes]"
```
`can_see_pii` = viewer holds `developer_logs:read_payloads` **and** `customers:read`. Redaction happens **at write time** for REDACT_KEYS (never stored) and **at read time** for PII.

### 8.20 Request log sampling

```
should_log(req, resp):
    if now < developer_settings.request_log_debug_until: return (true, debug, with bodies)
    if resp.status >= 400: return (true, error, request body + response body)
    if registry[req.op].kind != read: return (true, mutation, request body only)
    if resp.duration_ms > 2000: return (true, slow, no bodies)
    return (random() < sample_rate, sampled, no bodies)
```
Storefront reads served from CDN are not logged (edge logs aggregated into counts only).

### 8.21 App health

Every 5 min per active app: health score from (a) `health_check_url` GET (expects 2xx JSON `{status: "ok"|"degraded"|"error", details?}` within 5 s), (b) async webhook success ratio over 1 h, (c) sync circuit states, (d) open `app_problem` severities.
```
health = unhealthy if (check failed 3× in a row) or any sync breaker open or open critical problem
       = degraded  if check says degraded or webhook success < 95 % (≥ 20 deliveries) or open error problem
       = healthy   otherwise (unknown if no signals)
```
Transitions emit `app.health_changed` and staff notifications for `unhealthy`.

---
## 9. API

### 9.1 Surfaces & endpoints

`{platform}` = platform domain; `{env-host}` = `{store_slug}-{env_slug}.{region}.{platform}` or a verified custom API domain (F02 `environment_domain`).

| Surface | Base URL | Credentials accepted |
|---|---|---|
| Admin API (environment) | `https://{env-host}/admin/api` | dashboard session, `sk_`, `rk_`, `apt_`, `oat_` (env grant), `upt_`, `osk_` (with env_permissions) |
| Storefront API | `https://{env-host}/storefront/api` | `pk_` (+ optional customer token), `sk_`/`rk_`/`apt_` (privileged storefront) |
| Org API | `https://api.{platform}/org/api` | dashboard session, `osk_`, `upt_`, `oat_` (org grant), OAuth client_credentials |
| Admin API via org host | `https://api.{platform}/env/api` + `X-Environment` | `upt_`, `oat_`, `osk_` |
| MCP (environment) | `https://{env-host}/mcp` | `oat_` (preferred), `sk_`, `rk_`, `upt_`, `apt_` (if `mcp_allow_key_auth`) |
| MCP (organization) | `https://mcp.{platform}/org/{org_id}` | `oat_`, `upt_`, `osk_` |
| OAuth AS | `https://auth.{platform}/oauth/*` + `/.well-known/oauth-authorization-server` | — |
| Webhook sender | outbound from documented egress IP ranges per region (published at `https://{platform}/ips.json`) | — |
| Inbound connector webhooks | `https://{env-host}/integrations/inbound/...` (F24) | — |
| Feeds/public files | `https://{env-host}/feeds/...` (F24) | — |

The wire protocol (GraphQL and/or REST) is an implementation choice (01 §11); all behaviours below are expressed as headers + operation semantics that both bindings must honour.

### 9.2 Authentication & OAuth 2.1

#### 9.2.1 Auth headers per credential type

| Credential | Header(s) | Notes |
|---|---|---|
| Dashboard session | Cookie `__Host-session` + `X-CSRF-Token` | F01; Admin/Org only |
| `osk_`, `sk_`, `rk_`, `upt_`, `apt_`, `oat_` | `Authorization: Bearer <token>` | |
| `pk_` | `X-Publishable-Key: <pk>` (preferred) or `Authorization: Bearer <pk>` | |
| Shopper IP | `X-Shopper-IP: <ip>` | Storefront API with a secret or restricted key only (BR-F04-10a) |
| Customer token | `X-Customer-Token: <token>` | The shopper session token (06 §6), issued by the F14 sign-in operations such as `customer.token_create` (Storefront) |
| Environment selector | `X-Environment: env_…` | Required on org host for env-level ops |
| Channel | `X-Channel: <slug or chn_id>` | Or `channel` argument |
| Locale | `X-Locale: pl-PL` / `Accept-Language` | Or `locale` argument |
| Version | `API-Version: 2026-12-01` | |
| Idempotency | `Idempotency-Key: <≤255 chars>` | |
| Correlation | `X-Request-Id: <client id ≤128>` | |
| Optimistic lock | `If-Match: W/"<version>"` | Or `expected_version` |

Failure: `401 UNAUTHENTICATED` with `WWW-Authenticate: Bearer realm="admin", error="invalid_token"` (and on MCP endpoints `resource_metadata="https://{env-host}/.well-known/oauth-protected-resource/mcp"` per RFC 9728).

#### 9.2.2 OAuth endpoints

| Endpoint | Spec | Notes |
|---|---|---|
| `GET /.well-known/oauth-authorization-server` | RFC 8414 | issuer, endpoints, `code_challenge_methods_supported: ["S256"]`, `grant_types_supported`, `scopes_supported` (permission codes + bundles), `client_id_metadata_document_supported: true` |
| `GET {resource}/.well-known/oauth-protected-resource` | RFC 9728 | For each MCP endpoint & Admin API: `resource`, `authorization_servers`, `scopes_supported`, `bearer_methods_supported: ["header"]` |
| `GET /oauth/authorize` | OAuth 2.1 | params: `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge`, `code_challenge_method=S256`, `resource` (RFC 8707, recommended), `prompt` (`consent`), `login_hint`, custom `organization_hint`, `environment_hint` |
| `POST /oauth/token` | OAuth 2.1 | `authorization_code` (+ `code_verifier`), `refresh_token` (optional `scope` downscoping), `client_credentials` |
| `POST /oauth/register` | RFC 7591 | DCR; returns `client_id`, `registration_access_token`, `registration_client_uri` |
| `GET/PUT/DELETE /oauth/register/{client_id}` | RFC 7592 | Manage dynamic registration |
| `POST /oauth/revoke` | RFC 7009 | Revoke access or refresh token (refresh revokes family) |
| `POST /oauth/introspect` | RFC 7662 | Confidential clients & resource servers; returns `active`, `scope`, `client_id`, `sub` (usr_), `org_id`, `environment_ids`, `exp`, `iat`, `token_type` |
| `GET /oauth/userinfo` | OIDC-like subset | `sub`, `email`, `name` (scope `profile`) |

Token response:
```json
{
  "access_token": "oat_4Hk…",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "ort_9Zq…",
  "scope": "products:read products:write orders:read",
  "organization_id": "org_2Lm…",
  "environment_ids": ["env_7Qa…"]
}
```

#### 9.2.3 Consent screen (hosted by the platform, uses F01 login)

1. User signs in (SSO/MFA per F01/F02 policy).
2. Header: client logo + name, "Verified" badge or "Unverified app — only continue if you trust it", redirect host, publisher contact.
3. **Organization** select (orgs where user is active member; pre-selected by `organization_hint`).
4. **Store** select → **Environment(s)** multi-select (MCP env endpoint `resource` ⇒ exactly that environment, locked). Production environments marked with a red "LIVE" pill.
5. **Permissions**: requested scopes grouped by module (Catalog, Orders, Customers, …) with read/write/delete toggles; scopes the user does not hold are shown disabled with "You don't have this permission". User may uncheck any scope (narrowing). Preset buttons: "Read-only", "As requested".
6. Footer: "This app will act as you. You can revoke access anytime in Settings → Authorized apps." Buttons **Allow** / **Cancel**. Cancel → redirect with `error=access_denied`.
7. If MFA required by BR-F04-25 → blocker panel.

#### 9.2.4 Scopes

- Every permission code is a scope (`products:read`, `orders:refund`, `org.stores:write`, …).
- Bundle scopes expand at consent time: `admin:read` (all env `:read`), `admin:write` (all env codes the user holds), `org:read`, `storefront` (storefront scope for building headless apps on behalf of the merchant), `offline_access` (issue refresh token), `profile`.
- MCP clients that request no scope get the default `admin:read offline_access` pre-checked and may add write scopes on the consent screen ("Also allow changes" toggle).

### 9.3 Cross-cutting API conventions (normative for all modules)

#### 9.3.1 Error model

> **Localization (01 §11, §17; F26 BR-F26-13/24):** `message` is rendered in the request language (dashboard/OAuth/MCP user's UI language; API keys `Accept-Language` or `en`; Storefront `locale`); `message_key` + `params` allow client re-rendering; the response carries `Content-Language`. `code` remains the stable contract.

Every failed operation returns one or more errors:
```json
{
  "errors": [
    {
      "code": "INVALID",
      "field": "variants[2].price.amount",
      "message": "Must be greater than or equal to 0.",
      "message_key": "errors.INVALID.min",
      "params": { "min": "0" },
      "details": { "min": "0" }
    }
  ],
  "request_id": "req_2b8TQ…",
  "documentation_url": "https://docs.{platform}/errors/INVALID"
}
```
Rules: `code` from the lists below; `field` is a JSON path into the operation input (or header name); `message` English, human-readable, never containing secrets; `details` machine-readable. Mutations with partial validation failures return **all** field errors at once (max 50). Domain modules add codes (e.g. `INSUFFICIENT_STOCK`) and document them in their spec.

#### 9.3.2 Standard error codes (full list)

| Code | HTTP | Retryable | Meaning |
|---|---|---|---|
| `UNAUTHENTICATED` | 401 | no | Missing/invalid credential; `details.reason ∈ {missing, invalid_token, malformed_token, token_expired, token_revoked, customer_token_invalid}` |
| `MFA_REQUIRED` | 401 | after step-up | Dashboard session needs MFA step-up |
| `PERMISSION_DENIED` | 403 | no | `details.missing_permissions`, `details.reason` |
| `INSUFFICIENT_SCOPE` | 403 | no | OAuth token lacks scope (`WWW-Authenticate … error="insufficient_scope", scope="…"`) |
| `IP_NOT_ALLOWED` | 403 | no | BR-F04-10 |
| `ORIGIN_NOT_ALLOWED` | 403 | no | CORS / BR-F04-11 |
| `CHANNEL_NOT_ALLOWED` | 403 | no | Channel outside credential restriction |
| `APP_INACTIVE` | 403 | no | App token of inactive app |
| `ENVIRONMENT_UNAVAILABLE` | 403 | no | Suspended / deleted environment |
| `MCP_DISABLED` | 403 | no | MCP disabled for environment |
| `NOT_FOUND` | 404 | no | Resource doesn't exist or not visible (never 403 for hidden-existence resources) |
| `GONE` | 410 | no | Resource permanently removed (e.g. expired export file) |
| `API_VERSION_SUNSET` | 410 | no | Requested version retired |
| `INVALID` | 400/422 | no | Value invalid |
| `REQUIRED` | 400/422 | no | Missing required field |
| `UNIQUE` | 409/422 | no | Uniqueness violated; `details.conflicting_id` |
| `TOO_LONG` / `TOO_SHORT` | 422 | no | Length bounds; `details.max/min` |
| `OUT_OF_RANGE` | 422 | no | Numeric bounds |
| `INVALID_FORMAT` | 422 | no | Pattern mismatch (slug, email, E.164, currency…) |
| `INVALID_REFERENCE` | 422 | no | Referenced ID not found in env (`details.reference_type`) |
| `CONFLICT` | 409 | after re-read | Optimistic lock failure; `details.current_version` |
| `STATE_TRANSITION` | 409 | no | Illegal state change; `details.from`, `details.to`, `details.allowed` |
| `DEPENDENCY` | 409 | no | Cannot delete, referenced; `details.references: [{type, count, sample_ids}]` |
| `IDEMPOTENCY_KEY_REUSED` | 422 | no | Same key, different input |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | yes | Same key executing |
| `INVALID_CURSOR` | 400 | no | Bad/expired/mismatched cursor |
| `UNSUPPORTED_API_VERSION` | 400 | no | Unknown version string |
| `CHANNEL_REQUIRED` | 400 | no | BR-F04-46 |
| `CHANNEL_INACTIVE` | 400 | no | Storefront on inactive channel |
| `LOCALE_NOT_SUPPORTED` | 400 | no | BR-F04-47 |
| `ENVIRONMENT_REQUIRED` | 400 | no | BR-F04-48 |
| `QUERY_COST_EXCEEDED` | 400 | no | Single request over max cost; `details.cost`, `details.max` |
| `QUERY_TOO_COMPLEX` | 400 | no | Depth/alias/selection limits |
| `TOO_MANY_ITEMS` | 400 | no | Bulk > 100 or list `first` > 100 |
| `PAYLOAD_TOO_LARGE` | 413 | no | Body > 1 MB |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | no | |
| `RATE_LIMITED` | 429 | yes (Retry-After) | `details.bucket ∈ {requests, cost, mcp_session, oauth_registration}` |
| `PLAN_LIMIT_EXCEEDED` | 402/403 | no | Entitlement count limit (F03); `details.limit_key`, `details.limit`, `details.current` |
| `QUOTA_EXCEEDED` | 429 | after period | Metered monthly quota exhausted (e.g. MCP calls during a trial); `details.meter`, `details.resets_at` |
| `CONFIRMATION_REQUIRED` | 409 | after confirm | Non-MCP callers invoking a confirmation-gated composite (MCP uses structured result) |
| `CONFIRMATION_INVALID` / `CONFIRMATION_DECLINED` | 409 | no | MCP confirmation failures |
| `DRY_RUN_NOT_SUPPORTED` | 400 | no | Op cannot be simulated |
| `EXTENSION_FAILED` | 502 | maybe | Sync extension (fail-closed) failed; `details.extension_point`, `details.app_id`, `details.reason ∈ {timeout, error, invalid_response, circuit_open}` |
| `EXTERNAL_SERVICE_ERROR` | 502 | maybe | Built-in connector call failed (F24 adds `details.provider_code`) |
| `TIMEOUT` | 504 | yes | Operation exceeded server time budget (30 s Admin, 10 s Storefront) |
| `STOREFRONT_TRAFFIC_DISABLED` | 503 | later | Kill switch |
| `MAINTENANCE` | 503 | yes (Retry-After) | Environment maintenance |
| `SERVICE_UNAVAILABLE` | 503 | yes | Transient platform unavailability |
| `INTERNAL` | 500 | yes | Unexpected; always logged with request_id |

An operation never answers `INTERNAL` for something the caller sent:

- **Text the database cannot store** (the null character, half of a surrogate pair) is refused before the input schema, in any field: `INVALID` with `details.reason: "unsupported_characters"`. The request log stores such a body with the characters replaced.
- **A constraint the handler did not check itself** is mapped by the gateway: foreign key on write `INVALID_REFERENCE`, foreign key on delete `DEPENDENCY` (`details.references[].type`), unique `UNIQUE`, number range `OUT_OF_RANGE`, other refused values `INVALID`; `field` is set when the constraint names one input column.
- **A deadlock or serialization failure** runs the transaction again, up to 3 attempts. Operations with external effects or money movement are not repeated.

#### 9.3.3 Lists, filters, sorting

Input (every `*.list`):
```json
{
  "first": 50, "after": "eyJ2Ijox…",
  "filter": { "and": [ { "status": { "in": ["active"] } }, { "updated_at": { "gte": "2026-11-01T00:00:00Z" } } ] },
  "sort": [ { "field": "updated_at", "direction": "desc", "nulls": "last" } ],
  "search": "linen shirt",
  "channel": "pl",
  "locale": "pl-PL",
  "include_total": true
}
```
Output:
```json
{
  "items": [ { "id": "prd_…", "…": "…" } ],
  "page_info": { "has_next_page": true, "has_previous_page": false, "start_cursor": "…", "end_cursor": "…" },
  "total_count": 1312, "total_count_is_estimate": false
}
```
Filter grammar = Predicate DSL (§8.10) restricted to fields/ops declared by the operation. Additional universal filters every list supports: `ids` (≤ 100 prefixed IDs, written `{"id": {"in": [...]}}`; more → `TOO_MANY_ITEMS`), `external_reference`, `created_at`, `updated_at`, `metadata` (`{"metadata.erp_sync": {"eq": "done"}}`, exact match only).

Implementation notes (F04.5): `GET` lists carry `filter` and `sort` as JSON text in the query string (`?filter={"status":{"eq":"active"}}`); a body may send them as objects. `sort` takes at most 3 keys and every sort ends with `id` as the tiebreaker. A cursor is bound to the operation, filter, search, channel and sort it was issued for; used anywhere else, or expired, forged or malformed, it fails with `INVALID_CURSOR` (400, `field: "after"`). `matches` needs an RE2 engine, which is not in `04-tech-stack.md` yet; until it is, evaluation requires the caller to supply one and list filters must not declare `matches`.

#### 9.3.4 API versioning & deprecation policy

- Versions are dates `YYYY-MM-DD`; a new stable version ships at most **quarterly** (`2026-03-01`, `2026-06-01`, `2026-09-01`, `2026-12-01`, …). `unstable` is available in non-production environments only.
- **Non-breaking** changes (ship continuously into all supported versions): new operations, new optional input fields, new output fields, new enum values in *output* (clients must tolerate unknown enum values), new event types, new error codes under existing HTTP statuses, relaxed validation.
- **Breaking** changes (only in a new version): removing/renaming fields or operations, new required inputs, changed defaults, stricter validation, changed semantics, changed event payload shapes.
- Support window: each version supported **≥ 12 months** after the next version's release; deprecation announced ≥ 6 months before sunset via changelog, `Deprecation`/`Sunset` headers, dashboard banner on Developers pages, email to developer contacts and owners of keys/apps/endpoints using it (usage detected from `api_request_log` and pinned versions).
- At sunset, requests pinned to the version are **auto-upgraded to the oldest supported version** for 30 days (with `Warning`-style header `API-Version-Upgraded: <from>-><to>`), then rejected with `API_VERSION_SUNSET`.
- Changelog: machine-readable `api_version.list` (version, release date, status, deprecation/sunset dates, changes[{type: added|changed|removed|deprecated, area, description, breaking}]) + human docs page.

#### 9.3.5 Storefront API specifics

- Allowed operations are those tagged `surface: storefront` in the registry.
- `preview: true` argument (privileged credentials only) returns unpublished/scheduled entities and bypasses cache.
- Every response includes `X-Channel` (resolved slug), `Content-Language`, `X-Currency`.
- Storefront rate limits: §14.2; CDN hits do not count.

### 9.4 F04 Admin & Org operations

Notation: **Op** · Input → Output · Permission · Events · Errors (beyond standard).

#### 9.4.1 API keys (environment)

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `api_key.list` | filter: `kind`, `status`, `mode`, `search`(name) | ApiKey[] (no secrets; publishable token visible) | `api_keys:read` | — | |
| `api_key.get` | `id` | ApiKey | `api_keys:read` | — | |
| `api_key.create` | `kind` (secret\|publishable\|restricted), `name`, `description?`, `permissions?` (restricted), `channel_ids?`, `default_channel_id?`, `allowed_origins?`, `ip_allowlist?`, `api_version?`, `expires_at?`, `server_rate_per_second?` (secret and restricted only, BR-F04-10b; on a publishable key `INVALID` `not_for_publishable_keys`) | ApiKey + `secret` (once; publishable: token) | `api_keys:write` (+ BR-F04-04) ; MFA step-up for `secret` | `api_key.created` | `PLAN_LIMIT_EXCEEDED` (`api_keys.max_per_environment`), `PERMISSION_DENIED` (escalation) |
| `api_key.update` | `id`, `expected_version`, `name?`, `description?`, `channel_ids?`, `default_channel_id?`, `allowed_origins?`, `ip_allowlist?`, `api_version?`, `expires_at?`, `permissions?` (restricted only; ⊆ caller), `server_rate_per_second?` (secret and restricted only; null returns to the plan rate) | ApiKey | `api_keys:write` | `api_key.updated` | `STATE_TRANSITION` (revoked/expired) |
| `api_key.rotate` | `id`, `overlap` (`0`\|`PT1H`\|`PT24H`\|`P3D`\|`P7D`) | `{new_key: ApiKey + secret, old_key: ApiKey}` | `api_keys:write` | `api_key.rotated` | `STATE_TRANSITION` (not active) |
| `api_key.revoke` | `id`, `reason?` | ApiKey | `api_keys:revoke` | `api_key.revoked` | |

ApiKey output shape:
```json
{
  "id": "key_5Tz…", "kind": "restricted", "mode": "live", "name": "WMS integration",
  "token_display": "rk_live_…Q7xa", "permissions": ["orders:read", "orders:fulfill"],
  "channel_ids": [], "ip_allowlist": ["203.0.113.0/24"], "api_version": "2026-09-01",
  "status": "active", "expires_at": null, "last_used_at": "2026-12-01T22:03:11Z",
  "last_used_ip": "203.0.113.14", "created_at": "…", "created_by": {"type": "user", "id": "usr_…"}, "version": 3
}
```

#### 9.4.2 Org keys, PATs, OAuth (org/user level)

| Op | Input | Output | Permission | Events |
|---|---|---|---|---|
| `org_api_key.list/get` | filter `status` | OrgApiKey[] | `org.api_keys:read` | |
| `org_api_key.create` | `name`, `permissions` (org codes), `environment_ids?`, `env_permissions?`, `ip_allowlist?`, `expires_at?` | OrgApiKey + `secret` | `org.api_keys:write` (+ BR-F04-04, MFA step-up) | `org_api_key.created` (org audit only; no env events) |
| `org_api_key.update/rotate/revoke` | as env keys | | `org.api_keys:write` / `org.api_keys:revoke` | `org_api_key.*` |
| `personal_access_token.list` | — | own PATs | authenticated user (self) | |
| `personal_access_token.create` | `name`, `purpose`, `expires_in_days` (1–365, default 90), `organization_ids?`, `environment_ids?`, `permissions?`, `read_only?` | PAT + `secret` | self; MFA step-up | `security_event` (F01) |
| `personal_access_token.revoke` | `id` | PAT | self, or `org.members:write` for tokens scoped to that org (admin forced revoke) | |
| `personal_access_token.list_for_org` | filter `user_id` | PAT metadata (no secrets) for members | `org.api_keys:read` | |
| `oauth_client.list/get` | | OAuthClient[] (org-registered) | `org.api_keys:read` | |
| `oauth_client.create` | `name`, `client_type`, `redirect_uris`, `grant_types`, `allowed_scopes?`, `logo_url?`, `homepage_url?`, `policy_url?`, `tos_url?` | OAuthClient + `client_secret` (confidential) | `org.api_keys:write` | |
| `oauth_client.update` / `rotate_secret` / `delete` | | | `org.api_keys:write` | |
| `oauth_authorization.list` | scope `mine` \| `org` | Consents: client, user, org/store/envs, scopes, created, last_used | self / `org.api_keys:read` for org | |
| `oauth_authorization.revoke` | `id` | — | self / `org.api_keys:write` | `oauth.consent_revoked` |

#### 9.4.3 Developer settings

| Op | Input | Output | Permission | Events |
|---|---|---|---|---|
| `developer_settings.get` | — | DeveloperSettings + computed `endpoints {admin_url, storefront_url, mcp_url, org_mcp_url}`, `api_versions` | `developer_settings:read` | |
| `developer_settings.update` | any §5.17 field + `expected_version` | DeveloperSettings | `developer_settings:write` | `developer_settings.updated` |
| `storefront_cache.purge` | `tags?: string[] ≤ 100` or `all: true` | `{purge_id, tags_count}` | `developer_settings:write` | — |
| `api_version.list` | — | versions with status/changes | any authenticated | |

#### 9.4.4 Webhooks

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `webhook_endpoint.list` | filter `status`, `kind`, `app_id`, `event_type` | Endpoint[] with `stats_24h {deliveries, success_rate, p95_ms}` | `webhooks:read` | | |
| `webhook_endpoint.get` | `id` | Endpoint + subscriptions | `webhooks:read` | | |
| `webhook_endpoint.create` | `name`, `description?`, `kind`, `target_url`, `subscriptions: [{event_type, filter?, priority?, config?}]` (1–100), `api_version?`, `payload_mode?`, `fields?`, `custom_headers? {name: value}`, `strict_ordering?`, `max_concurrency?`, `timeout_ms?` | Endpoint + `secret` (`whsec_…`) | `webhooks:write` | `webhook_endpoint.created` | `INVALID` (url, ssrf host), `INVALID_REFERENCE` (unknown event type), `PERMISSION_DENIED` (BR-F04-70), `PLAN_LIMIT_EXCEEDED` |
| `webhook_endpoint.update` | `id`, `expected_version`, fields above; `subscriptions` replaces set | Endpoint | `webhooks:write` | `webhook_endpoint.updated` | |
| `webhook_endpoint.delete` | `id` | — | `webhooks:delete` | `webhook_endpoint.deleted` | `DEPENDENCY` (app-owned: must uninstall app or use `force`) |
| `webhook_endpoint.pause` / `resume` | `id` | Endpoint | `webhooks:write` | `webhook_endpoint.updated` | |
| `webhook_endpoint.reenable` | `id`, `replay_since_disabled: bool` (default true) | Endpoint + `replay_job_id?` | `webhooks:write` | `webhook_endpoint.reenabled` | `STATE_TRANSITION` |
| `webhook_endpoint.rotate_secret` | `id`, `overlap` (0–P7D, default PT24H) | `{secret}` | `webhooks:write` | | |
| `webhook_endpoint.reveal_secret` | `id` | `{secret, previous_secret?}` | `webhooks:write` (audited) | | |
| `webhook_endpoint.send_test` | `id`, `event_type`, `subject_id?` (use real resource snapshot) | `{delivery_id, status, response_status, duration_ms, response_body}` (waits ≤ 30 s) | `webhooks:write` | — (synthetic `is_test` event) | |
| `webhook.simulate` | `endpoint_id` or inline endpoint config, `event_id` (real) or `event_type` + `subject_id`/sample | `{matched_subscriptions[], filter_results[{event_type, matched, failed_conditions[]}], payload_preview, signature_headers_preview, payload_bytes}` | `webhooks:read` | | |
| `webhook_delivery.list` | filter: `endpoint_id`, `status`, `event_type`, `subject_id`, `kind`, `created_at` range | Delivery[] | `webhooks:read` | | |
| `webhook_delivery.get` | `id` | Delivery + attempts[] + payload | `webhooks:read` (payload PII masked unless `developer_logs:read_payloads`) | | |
| `webhook_delivery.retry` | `id` | new Delivery (`kind=replay`) | `webhooks:replay` | | `STATE_TRANSITION` (in_flight/pending) |
| `webhook_replay_job.create` | `endpoint_id`, `selector` (§9.7.3) | ReplayJob | `webhooks:replay` | | `TOO_MANY_ITEMS` (> 10 000), `INVALID` (range beyond retention) |
| `webhook_replay_job.get/list/cancel` | | | `webhooks:read` / `webhooks:replay` | | |
| `event_type.list` | filter `module`, `subject_type`, `search`, `status` | EventTypeDefinition[] (schema, sample) | any authenticated | | |

#### 9.4.5 Apps

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `app.list` / `app.get` | filter `status`, `type` | App (+ extensions, problems summary, health) | `apps:read` | | |
| `app_marketplace.list` / `app_marketplace.get` (03 C-21) | filter `category[]`, `search`, `region`, `pricing (free\|paid)`; `listing_key` | `MarketplaceListing {listing_key, name, vendor, logo_url, summary, categories[], requested_permissions[], pricing_note, docs_url, manifest_url, min_platform_version, installed_app_id?}` (global catalog curated by the platform; `installed_app_id` set when installed in the current environment) | `apps:read` | — | NOT_FOUND |
| `app.fetch_manifest` | `manifest_url` | `{manifest, validation_errors[], requested_permissions, missing_permissions_for_caller[]}` (no install) | `apps:install` | | `INVALID` (manifest), `EXTERNAL_SERVICE_ERROR` |
| `app.install` | `manifest_url` \| `marketplace_listing_key`, `approved_permissions` (must equal manifest permissions), `channel_ids?`, `activate: bool = true` | App (status `installing` → async) | `apps:install` + all requested permissions; MFA step-up | `app.installed` (on active) / `app.install_failed` | `PERMISSION_DENIED`, `INVALID` (domain not allowed), `UNIQUE` (identifier installed) |
| `app.create_custom` | `name`, `permissions`, `channel_ids?`, `app_url?`, `logo_asset_id?`, `webhooks?` | App + first token `secret` | `apps:install` + permissions | `app.installed` | |
| `app.retry_install` | `id` | App | `apps:install` | | `STATE_TRANSITION` |
| `app.activate` / `app.deactivate` | `id` | App | `apps:write` | `app.status_changed` | |
| `app.update` | `id`, `name?` (custom), `channel_ids?`, `api_version?`, `delete_data_on_uninstall?` | App | `apps:write` | `app.updated` | |
| `app.refresh_manifest` | `id` | App (maybe `pending_permission_update`) | `apps:write` | `app.updated` | |
| `app.approve_permissions` / `app.reject_permissions` | `id` | App | `apps:install` + new permissions | `app.permissions_changed` | |
| `app.uninstall` | `id`, `delete_data: bool` | App (`uninstalling`) | `apps:delete` | `app.uninstalled` | |
| `app_token.create` | `app_id`, `name`, `expires_at?` | AppToken + `secret` | `apps:write` | | `PLAN_LIMIT_EXCEEDED` (5) |
| `app_token.revoke` / `app_token.list` | | | `apps:write` / `apps:read` | | |
| `app_extension.list` | filter `mount`, `app_id`; `for_viewer: true` (only those viewer can see) | AppExtension[] | `apps:read` (for_viewer: any staff) | | |
| `app_extension.update` | `id`, `is_enabled`, `sort` | | `apps:write` | | |
| `app_extension.issue_token` | `extension_id`, `context` (§9.8.4) | `{token (JWT), expires_in: 300}` | staff viewer holding `required_permissions` | | |
| `app_problem.create` | (app token only) `key`, `message`, `severity`, `link?` | AppProblem (aggregated) | app itself | `app.problem_reported` | |
| `app_problem.list` / `app_problem.dismiss` | `app_id` / `id` or `key` | | `apps:read` / `apps:write` or app itself | | |
| `app.reenable_sync` | `id` | resets circuit breakers of app's sync endpoints | `apps:write` | | |
| `app.self` | (app token) — | App as seen by itself (permissions, env, api urls) | app itself | | |

#### 9.4.6 Event bus & developer logs

| Op | Input | Output | Permission |
|---|---|---|---|
| `domain_event.list` | filter `type` (wildcards), `subject_id`, `actor`, `correlation_id`, `occurred_at` range, `channel_id`, `is_test`; Predicate DSL on payload (`data.*`) | Event[] (envelope; PII masked unless `developer_logs:read_payloads`) | `developer_logs:read` |
| `domain_event.get` | `id` | Event + `consumers[{consumer_key, processed: bool, parked: bool}]` + `deliveries[]` | `developer_logs:read` |
| `domain_event.send_test` | `event_type`, `endpoint_id`, `data?` (validated against schema) | Delivery result | `webhooks:write` |
| `event_consumer.list` | — | cursors with lag (`latest_sequence − last_sequence`), status, dead-letter counts | `developer_logs:read` |
| `event_consumer.replay` | `consumer_key` ∈ {`search_indexer`, `analytics`, `recommendations`, `cache_purge`, `integrations`}, `from` (timestamp ≥ now − retention) | cursor | `developer_logs:replay` |
| `event_consumer.reprocess_parked` | `consumer_key`, `event_ids?` | count | `developer_logs:replay` |
| `api_request_log.list` | filter `status_code`, `error_code`, `operation`, `credential_id`, `surface`, `request_id`, `client_request_id`, time range, `mcp_session_id` | RequestLog[] | `developer_logs:read` |
| `api_request_log.get` | `id` | RequestLog incl. bodies (redacted) | `developer_logs:read` (+ `read_payloads` for PII) |

#### 9.4.7 MCP management

| Op | Input | Output | Permission |
|---|---|---|---|
| `mcp_session.list` | filter `status`, `user_id`, `api_key_id`, `client_name`, time range | Session[] | `developer_logs:read` (own sessions: any staff) |
| `mcp_session.get` | `id` | Session + tool-call stats | same |
| `mcp_session.terminate` | `id` | Session | `developer_settings:write` (own: self) |
| `mcp_tool_call.list` | filter `session_id`, `tool_name`, `status`, `kind`, time | ToolCall[] | `developer_logs:read` |
| `mcp_toolset.list/create/update/delete` | §5.23 fields | Toolset | `developer_settings:read/write` |
| `mcp.tools_preview` | `credential_id?` or `permissions[]`, `toolsets[]`, `read_only` | tools list (name, annotations, toolset) as that session would see | `developer_settings:read` |

### 9.5 MCP server

#### 9.5.1 Transport & protocol

- **Transport:** Streamable HTTP (MCP spec revision 2025-11-25; server also accepts 2025-06-18 and 2025-03-26 clients, negotiated in `initialize`). Single endpoint path supports `POST` (JSON-RPC requests/notifications; response `application/json` or `text/event-stream` for long-running/streamed results), `GET` (SSE stream for server→client notifications), `DELETE` (terminate session).
- **Session:** server returns `Mcp-Session-Id: mcs_…` on `initialize`; required on subsequent requests; unknown/expired → HTTP 404 (client re-initializes). `MCP-Protocol-Version` header required after initialization.
- **Resumability:** SSE events carry `id`; clients reconnect with `Last-Event-ID` within 5 min.
- **Server capabilities:** `tools {listChanged: true}`, `resources {subscribe: true, listChanged: true}`, `prompts {listChanged: false}`, `logging {}`, `completions {}` (argument completion for prompt args & resource templates: channel slugs, locales, product search).
- **Server info:** `{name: "commerce-<store_slug>-<env_slug>", title: "<Store name> (<Env type>)", version: <platform version>}`; `instructions` string: environment type warning (LIVE vs test), store name, default channel, currency list, "use dry_run before mutations; destructive tools require confirmation".
- **Progress:** tools running > 2 s send `notifications/progress` (bulk tools, composite tools).
- **Cancellation:** `notifications/cancelled` aborts the running tool if before commit; after commit the result is still logged.
- **Logging:** `logging/setLevel` supported; warnings (e.g. "price below cost") sent as `notifications/message`.

#### 9.5.2 Authentication

1. Client calls endpoint without token → 401 + `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`.
2. Client discovers AS, registers (DCR or CIMD), runs authorization code + PKCE with `resource = <MCP URL>`; consent pins the environment.
3. Alternatively `Authorization: Bearer sk_…|rk_…|upt_…|apt_…|osk_…` (if `mcp_allow_key_auth`).
4. Optional session parameters via query string on the MCP URL (not secret): `?toolsets=catalog,orders&read_only=true`. Equivalent headers `X-MCP-Toolsets`, `X-MCP-Read-Only`.

#### 9.5.3 Tools

- **Generated tools:** one per Admin operation (§8.18). Examples: `product_list`, `product_get`, `product_create`, `product_update`, `product_delete`, `variant_bulk_update`, `order_list`, `order_fulfill`, `order_refund`, `promotion_create`, `webhook_endpoint_create`.
- **Session tools (always available):**

| Tool | Purpose |
|---|---|
| `session_info` | Returns org/store/env, env type (live/test), effective permissions, toolsets, read_only, rate-limit status, api_version |
| `session_narrow_permissions` | Input `{permissions?: string[], read_only?: bool, toolsets?: string[]}` — can only reduce; triggers `tools/list_changed` |
| `operation_search` | Search all operations (including those outside active toolsets) by keyword → name, summary, permissions, toolset, whether callable now |
| `operation_describe` | Full input/output schema & docs of an operation |
| `operation_execute` | Execute any permitted operation by name with JSON input (same safety: dry-run, confirmation) — lets lean toolsets still reach everything |
| `environment_select` | **Org endpoint only:** `{environment_id}` → session bound to env; env tools appear |
| `environment_list` | **Org endpoint only** |

#### 9.5.4 Toolsets (built-in)

| Toolset | Includes (patterns) |
|---|---|
| `essentials` (default) | session tools + all composite tools (§9.5.7) + `*_get` / `*_list` for product, variant, category, collection, order, customer, checkout, promotion, voucher, stock, channel |
| `catalog` | `product_*`, `variant_*`, `product_type_*`, `attribute_*`, `category_*`, `collection_*`, `brand_*`, `tag_*`, `product_media_*`, `asset_*`, `translation_*` |
| `inventory` | `warehouse_*`, `stock_*`, `stock_transfer_*`, `inventory_*` |
| `pricing` | `price_list_*`, `channel_price_rule_*`, `tax_*`, `variant_channel_listing_*` |
| `orders` | `order_*`, `draft_order_*`, `fulfillment_*`, `return_*`, `refund_*`, `invoice_*`, `checkout_*`, `payment_transaction_*` |
| `customers` | `customer_*`, `customer_group_*`, `review_*`, `wishlist_*`, `gdpr_request_*` |
| `marketing` | `promotion_*`, `voucher_*`, `gift_card_*`, `segment_*`, `journey_*`, `broadcast_*`, `message_template_*`, `loyalty_*`, `referral_*`, `product_relation_*`, `recommendation_*` |
| `content` | `page_*`, `page_type_*`, `menu_*`, `url_redirect_*`, `seo_*` |
| `analytics` | `analytics_*`, `report_*`, `search_*` |
| `operations` | `import_job_*`, `export_job_*`, `bulk_operation_*`, `integration_*` |
| `settings` | `store_settings_*`, `channel_*`, `shipping_*`, `payment_gateway_*`, `notification_setting_*` |
| `developer` | `api_key_*`, `webhook_*`, `app_*`, `domain_event_*`, `api_request_log_*`, `mcp_*` |
| `all` | every generated tool |

Custom toolsets (`mcp_toolset`) compose these. Session toolsets = query param ?? `developer_settings.mcp_default_toolsets`.

#### 9.5.5 Resources

| URI | MIME | Content |
|---|---|---|
| `commerce://store/context` | application/json | Store name, env type, region, timezone, default locale, `channels[{id, slug, name, currency, countries, locales, is_active}]`, `currencies`, `locales`, `warehouses[{id, name, country}]`, tax mode per channel, units (weight), order number format |
| `commerce://store/channels` / `…/locales` / `…/currencies` / `…/warehouses` | application/json | Subsets of the above |
| `commerce://session/permissions` | application/json | Effective permissions & toolsets |
| `commerce://schema/admin` | application/json | Operation catalog (names, summaries, permissions) for current API version |
| `commerce://schema/admin/{operation}` (template) | application/json | Full JSON schemas + docs for one operation |
| `commerce://schema/storefront` | application/json | Storefront operation catalog |
| `commerce://events/catalog` | application/json | Event types with schemas |
| `commerce://docs/{topic}` (template) | text/markdown | Guides: `pricing-pipeline`, `filters`, `errors`, `webhooks`, `inventory`, `discounts`, `channels` |
| `commerce://product/{id}` | application/json | Product snapshot (subscribable: `notifications/resources/updated` on `product.updated`) |
| `commerce://order/{id}` | application/json | Order snapshot (subscribable) |
| `commerce://customer/{id}` | application/json | Customer snapshot (requires `customers:read`) |

#### 9.5.6 Prompts

| Prompt | Arguments | What it sets up |
|---|---|---|
| `launch_promotion` | `goal` (text), `channel` (completion), `start`, `end`, `budget?` | Steps: read context → `promotion_create_from_brief` dry-run → show summary → confirm → create (status scheduled) → optional voucher codes → optional broadcast draft |
| `triage_todays_orders` | `channel?`, `since?` (default today 00:00 store tz) | `order_triage_summary` → group actions: capture payments, fulfil ready orders, investigate failed payments, contact customers for address issues |
| `restock_planning` | `warehouse?`, `days_of_cover` (default 30) | `inventory_low_stock_report` + sales velocity from `analytics_query` → transfer/PO suggestions |
| `catalog_cleanup` | `scope?` | `seo_audit`, products without images/prices/stock, duplicate SKUs → proposed bulk fixes (dry-run) |
| `translate_catalog` | `target_locale`, `collection?` | `content_translate` in batches with review |
| `weekly_business_review` | `week?` | `analytics_query` comparisons, top products, refunds, abandonment, journey performance |
| `investigate_webhook_failures` | `endpoint?` | `webhook_debug` → diagnose → suggest fix/replay |
| `setup_abandoned_cart_journey` | `channel`, `discount?` | `journey_create_from_template` (abandoned_cart) dry-run → review → create draft |
| `customer_support_lookup` | `email_or_order` | `customer_360` / `order_get_full` → summary for agent |

#### 9.5.7 Curated composite tools

All composite tools: read-only ones annotated `readOnlyHint: true`; mutating ones support `dry_run` and follow the confirmation policy; required permissions = union of underlying operations' permissions (listed in tool description). Inputs/outputs (abbreviated JSON Schema notation: `?` optional):

| # | Tool | Input | Output | Kind |
|---|---|---|---|---|
| 1 | `store_context_get` | `{}` | `commerce://store/context` content + `session` summary | read |
| 2 | `catalog_search` | `{query?, filter? (DSL over product fields: status, product_type, category, collection, brand, tag, price range, stock status, attribute values "attr.color"), channel?, locale?, first≤50, after?}` | `{items:[{product_id, name, slug, status, product_type, category_path, variant_count, skus[≤10], price_range{min,max,currency}, stock_total, published_channels[], thumbnail_url}], next_cursor}` | read |
| 3 | `product_get_full` | `{id \| sku \| slug, channel?, locale?}` | Product with attributes (typed values), variants (+attributes, channel listings with price/compare_at/cost if permitted, stock per warehouse), media, categories, collections, SEO, translations status, relations, rating summary | read |
| 4 | `product_upsert_full` | `{match: {id? \| external_reference? \| slug?}, product: {product_type, name, description (markdown or rich text), category, brand?, tags?, attributes:{code: value}, seo?, status?}, variants:[{match:{id?\|sku}, sku, name?, attributes, weight_grams?, gtin?, listings:[{channel, price, compare_at?, cost?, published?}], stock:[{warehouse, quantity_on_hand}]}], media:[{url, alt?, role?}], channel_listings:[{channel, published, published_at?, visible_in_listings?}], dry_run?, expected_version?}` | `{product_id, created: bool, changes:{product:{…}, variants:{created:[…], updated:[…], unchanged:n}, listings:…, stock:…, media:{imported:n}}, warnings:[…]}` | write (idempotent by match) |
| 5 | `catalog_bulk_update_prices` | `{selector: {filter DSL \| product_ids \| skus}, channel, change: {type: percent\|fixed_delta\|set, value, round_to?: "0.99"\|"0.00"\|"0.49"}, apply_to: price\|compare_at, set_compare_at_to_old?: bool, dry_run?, confirmation_token?}` | `{affected_variants, sample:[{sku, old, new}≤20], bulk_operation_id?(>100 → F23 job)}` | write, bulk ⇒ confirmation |
| 6 | `inventory_adjust` | `{adjustments:[{sku, warehouse, delta? \| set?, reason_code}] ≤100, note?, dry_run?}` | `{results:[{sku, warehouse, old_on_hand, new_on_hand, movement_id}]}` | write |
| 7 | `inventory_low_stock_report` | `{warehouse?, channel?, threshold_mode: reorder_point\|days_of_cover, days_of_cover?: int, first≤100}` | `{items:[{sku, product, warehouse, available, reorder_point, avg_daily_units_30d, days_of_cover}]}` | read |
| 8 | `order_triage_summary` | `{channel?, since?, until?}` | `{counts:{new, unconfirmed, awaiting_payment, payment_failed, ready_to_fulfill, partially_fulfilled, overdue_shipments, on_hold_fraud, return_requests}, needs_action:[{order_id, number, reason, age_hours, total, customer_email_masked, suggested_tool}] ≤50, totals:{orders, gmv, currency}}` | read |
| 9 | `order_get_full` | `{id \| number}` | Order + lines + discounts + payments/transactions + fulfillments + returns + refunds + invoices + timeline(last 50) | read |
| 10 | `order_fulfill_simple` | `{order, lines?: [{sku \| line_id, quantity}] (default all remaining), warehouse?, tracking_number?, carrier?, notify_customer=true, dry_run?}` | `{fulfillment_id, status, lines}` | write |
| 11 | `order_refund_simple` | `{order, amount? \| lines?:[{line_id, quantity}], include_shipping?: bool, reason, refund_to: original_payment\|store_credit, restock?: bool, notify_customer=true, dry_run?, confirmation_token?}` | `{refund_id, amount, status, transaction_events}` | write, money-moving ⇒ confirmation |
| 12 | `customer_360` | `{id \| email}` | profile, addresses (masked per permission), groups, segments, orders summary (count, LTV, AOV, last order), last 10 orders, open checkouts, loyalty balance/tier, store credit, gift cards, consent status, last 20 messages, reviews, notes | read |
| 13 | `promotion_create_from_brief` | `{brief: {name, type: percent_off\|fixed_off\|free_shipping\|bxgy\|bundle\|tiered, value?, scope: {collections?, categories?, products?, all?}, conditions?: {min_subtotal?, customer_groups?, segments?}, channels, starts_at, ends_at?, budget?, code?: {mode: none\|single\|bulk, code?, count?, prefix?}}, dry_run?}` | `{promotion_id?, voucher_id?, normalized_definition (F13 shapes), estimated_affected_products, conflicts:[existing overlapping promotions], warnings}` | write |
| 14 | `voucher_generate_codes` | `{voucher_id, count≤10 000, prefix?, length 6–16, single_use=true, dry_run?}` | `{generated, sample[≤10], bulk_operation_id?}` | write |
| 15 | `analytics_query` | `{metrics:[gmv\|orders\|aov\|units\|refunds\|discounts\|new_customers\|returning_customers\|conversion_rate\|sessions\|abandonment_rate\|journey_revenue], dimensions?:[day\|week\|month\|channel\|product\|variant\|category\|collection\|brand\|country\|customer_group\|promotion\|journey], filter?, date_range:{from,to} \| preset: today\|yesterday\|last_7_days\|last_30_days\|month_to_date\|…, compare_to?: previous_period\|previous_year, limit≤500, sort?}` | `{columns[], rows[], totals, comparison?}` (F22 semantics) | read |
| 16 | `checkout_abandonment_report` | `{channel?, date_range}` | `{abandoned_count, abandoned_value, recovered_count, recovered_value, top_abandoned_products[], step_dropoff[]}` | read |
| 17 | `store_health_check` | `{}` | `{issues:[{severity, area, code, message, entity_ids[], fix_tool?}]}` — e.g. channel without shipping zone, products published without price, variants out of stock in all warehouses, payment gateway in test mode on live, failing webhooks, unhealthy apps, expiring keys, tax config gaps | read |
| 18 | `seo_audit` | `{scope: products\|categories\|collections\|pages\|all, locale?, first≤200}` | `{items:[{entity, id, issues:[missing_title\|title_too_long\|missing_description\|duplicate_slug\|missing_alt\|noindex_published]}]}` | read |
| 19 | `content_translate` | `{entity_type, ids[]≤50 \| filter, fields?, target_locales[], mode: missing_only\|outdated\|all, status: draft\|published, dry_run?}` | `{translations_created, translations_updated, skipped, translation_job_id?}` | write |
| 20 | `segment_preview` | `{rules (F19 segment DSL), sample_size≤20}` | `{estimated_size, sample:[customer ids/masked emails]}` | read |
| 21 | `journey_create_from_template` | `{template: abandoned_cart\|welcome\|post_purchase_review\|winback\|price_drop\|back_in_stock\|birthday, channel, options{delays, discount?, locales}, dry_run?}` | `{journey_id, version_id, status: draft, graph_summary}` | write |
| 22 | `webhook_debug` | `{endpoint_id?, since?}` | `{endpoints:[{id, status, success_rate_24h, last_errors:[{status, error_kind, sample_response, count}], diagnosis:[…], suggested_actions:[…]}]}` | read |
| 23 | `bulk_job_status` | `{id}` (F23 `bop_`/`imp_`/`exp_` or `whr_`) | `{status, progress, errors_sample, result_url?}` | read |
| 24 | `docs_search` | `{query, limit≤10}` | `{results:[{title, uri (commerce://docs/…), snippet}]}` | read |

Example — `product_upsert_full` dry-run result:
```json
{
  "dry_run": true,
  "product_id": null,
  "created": true,
  "changes": {
    "product": { "name": [null, "Linen Shirt Ecru"], "status": [null, "draft"] },
    "variants": { "created": ["LIN-ECRU-S", "LIN-ECRU-M", "LIN-ECRU-L"], "updated": [], "unchanged": 0 },
    "listings": { "pl": { "price": "249.00 PLN", "published": false } },
    "stock": { "WH-WAW": { "LIN-ECRU-S": 12, "LIN-ECRU-M": 20, "LIN-ECRU-L": 8 } },
    "media": { "to_import": 3 }
  },
  "events_that_would_emit": ["product.created", "variant.created x3", "stock.updated x3"],
  "warnings": [ { "code": "PRICE_BELOW_COST", "message": "LIN-ECRU-L cost 260.00 > price 249.00" } ]
}
```

#### 9.5.8 MCP rate limits & quotas

| Limit | Default | Source |
|---|---|---|
| Tool calls per session | 60 / min, burst 20 | plan (`mcp.calls_per_minute`), env override lower |
| Concurrent sessions per user per env | 10 | fixed |
| Concurrent sessions per env | plan (`mcp.max_sessions`) | F03 |
| Monthly MCP calls | plan quota (`mcp_calls` meter) | F03; exceeding → `QUOTA_EXCEEDED` (trial hard cap) or billed overage (paid) |
| Underlying API calls | composite tools charge the Admin cost bucket of the credential like normal API calls | §8.4 |

Metering: each tool call = 1 `mcp_calls` unit; composite tools = 1 unit + underlying `api_calls` units. Tool errors due to validation are still metered; `denied`/`rate_limited` are not.

### 9.6 Sync extension points registry

All sync calls: HTTP POST to a `kind = sync` webhook endpoint subscribed to the extension point key, signed like async webhooks (§8.13; `webhook-id` = delivery id), body = `{ "extension_point": "<key>", "api_version": "…", "environment_id": "env_…", "request_id": "req_…", "data": {…} }`. Response: HTTP 200 + JSON validated against the point's response schema. Non-200, invalid JSON/schema, or timeout = failure. Circuit breaker per endpoint (§7.6). Each invocation is logged as `webhook_delivery(kind = sync_call)`. Default timeout 10 s; max 20 s (01 §9.2). Responses may be cached when the point declares a cache TTL (cache key = hash of request `data`).

Multiplicity: **exclusive** = one implementation selected per channel (by F-module config, e.g. F12 `channel_tax_config.tax_app_id`); **chain** = all subscribed apps called in `priority` order, results combined as described.

| Key | Owner | Trigger | Multiplicity | Timeout | Cache | On failure |
|---|---|---|---|---|---|---|
| `checkout.calculate_taxes` | F12/F15 | Checkout price recalculation in a channel with `strategy = tax_app` | exclusive | 10 s | 5 min by input hash | **fail-closed for completion**: checkout gets `tax_error`, totals shown without tax lines (or flat-rate fallback if F12 channel config `tax_app_fallback = flat_rates`); `checkout.complete` → `EXTENSION_FAILED` |
| `order.calculate_taxes` | F12/F18 | Draft order / order edit recalculation | exclusive | 10 s | none | fail-closed: draft cannot be finalized; error shown |
| `shipping.list_methods_for_checkout` | F17 | Delivery methods requested for checkout | chain (union) | 10 s | 5 min | **fail-open**: external methods omitted; internal methods still listed; warning in checkout `problems` |
| `checkout.filter_shipping_methods` | F17/F15 | After method list computed | chain (union of exclusions) | 5 s | 2 min | fail-open: no filtering |
| `order.filter_shipping_methods` | F17/F18 | Draft orders | chain | 5 s | 2 min | fail-open |
| `checkout.filter_payment_methods` | F16/F15 | Payment method list for checkout | chain (union of exclusions) | 5 s | 2 min | fail-open |
| `payment.list_gateways` | F16 | Storefront asks available gateways | chain (union) | 5 s | 1 min | fail-open: that app's gateways omitted |
| `payment.gateway_initialize_session` | F16 | Storefront initializes a gateway (client config) | exclusive per gateway | 10 s | none | fail-closed: gateway returns error, others unaffected |
| `payment.transaction_initialize_session` | F16 | Start payment for checkout/order | exclusive per gateway | 20 s | none | fail-closed: transaction event `*_failure` (`reason: extension_failed`), storefront error `EXTENSION_FAILED` |
| `payment.transaction_process_session` | F16 | Continue payment after customer action | exclusive | 20 s | none | fail-closed (same) |
| `payment.transaction_charge_requested` | F16 | Staff/auto capture | exclusive per transaction's app | 20 s | none | **deferred**: request event stays `charge_request`; app may report result later via `transaction.event_report`; staff sees "pending" + retry action |
| `payment.transaction_refund_requested` | F16/F18 | Refund | exclusive | 20 s | none | deferred (same) |
| `payment.transaction_cancel_requested` | F16 | Void/cancel authorization | exclusive | 20 s | none | deferred (same) |
| `payment.list_stored_methods` | F16 | Customer's saved methods | exclusive per gateway | 5 s | 1 min | fail-open: empty list |
| `payment.stored_method_delete_requested` | F16 | Customer deletes saved method | exclusive | 10 s | none | fail-closed |
| `payment.tokenization_initialize_session` / `payment.tokenization_process_session` | F16 | Save a method without payment | exclusive | 20 s | none | fail-closed |
| `stock.availability_override` *(optional)* | F10 | Availability computation for storefront (e.g. dropship/marketplace stock) | exclusive | 3 s | 60 s per variant×channel | fail-open: internal availability |
| `pricing.price_override` *(optional)* | F15/F12 | Step 1 of pricing pipeline (base price) for listed variants | exclusive | 3 s | 60 s per (variant, channel, customer group) | fail-open (default) or fail-closed per F12 config `price_override_failure_mode` |
| `recommendations.provider` | F11 | Placement uses `external` strategy | exclusive per placement | 2 s | 5 min | fail-open: next strategy in placement's chain |
| `checkout.validate` *(optional)* | F15 | Before `checkout.complete` (custom rules, fraud pre-check) | chain (all must pass) | 5 s | none | configurable per subscription `config.failure_mode` (default fail-open) |
| `integration.invoke` | F24 | App-based connector adapter method call | exclusive per connection | method-specific ≤ 20 s | none | per F24 adapter contract |

Extension points declared by other modules (registered in the same registry; contract, timeout and failure mode are normative in the owning spec):

| Key | Owner (spec section) | Multiplicity | Failure mode (summary) |
|---|---|---|---|
| `address.validate` | F05 §9.8 (implemented by F24 address-validation connectors or apps) | exclusive | fail-open (`validation_status = unvalidated`), 3 s |
| `translation.machine_translate` | F05 §9.8 | exclusive per environment | retry 3×, then items `failed` |
| `asset.suggest_alt_text` | F09 §9.6.2 | exclusive | fail-open (no suggestion) |
| `discount.evaluate_external` | F13 §9.9 | chain | per F13 (fail-open: internal discounts only) |
| `voucher.validate_external` | F13 §9.9 | exclusive | per F13 (code treated as not found) |
| `gift_card.external_balance` / `gift_card.external_debit` | F13 §9.9 | exclusive per code prefix | per F13 (fail-closed for debit) |
| `customer.validate_registration` | F14 §9.10 | chain | per F14 |
| `customer.authenticate_external` | F14 §9.10 | exclusive | per F14 (fail-closed: sign-in fails) |
| `review.moderate` | F14 §9.10, §16 | chain (strictest verdict) | fail-safe: the review waits for staff |
| `search.rerank_results` | F22 §9.4 | exclusive | fail-open (engine order) |
| `carrier.describe` / `carrier.validate_credentials` | F17 §9.8 (carriers of type `custom_app`) | exclusive per app | fail-closed (`CARRIER_UNAVAILABLE`), 10 s |
| `carrier.search_pickup_points` / `carrier.sync_pickup_points` | F17 §8.13, §9.8 (carriers of type `custom_app`) | exclusive per app | search fail-open (cache only), 5 s; sync fail-closed, 20 s |
| `carrier.quote_rates` | F17 §8.8, §9.8 (carriers of type `custom_app`) | exclusive per app | fail-open (the method's `on_failure`: fallback price or hidden), 8 s (the method's `timeout_ms` caps it) |
| `carrier.purchase_label` / `carrier.void_label` | F17 §8.14, §9.8 (carriers of type `custom_app`) | exclusive per app | fail-closed (the label fails with `LABEL_PURCHASE_FAILED`), 20 s / 15 s |
| `carrier.track` | F17 §8.11 polling, §9.8 `track` (carriers of type `custom_app`) | exclusive per app | fail-open (the label is polled again later), 20 s |

New extension points are added by the owning module declaring them in code (key, request/response JSON Schemas, timeout default/max, multiplicity, cache TTL, failure mode, required app permission); the registry is exposed read-only via `commerce://schema/extensions` and `extension_point.list` (any authenticated principal).

Request/response schemas (abbreviated; full JSON Schemas live in `event_type_definition`-like registry `extension_point_definition` generated from code and exposed via `commerce://schema/extensions`):

`checkout.calculate_taxes` request `data`:
```json
{
  "document": { "type": "checkout", "id": "chk_…", "channel": {"id": "chn_…", "slug": "pl"}, "currency": "PLN",
                "prices_entered_with_tax": true, "customer": {"id": "cus_…", "tax_exemption": null, "vat_id": null},
                "ship_from": { "country": "PL", "postal_code": "00-001" },
                "ship_to": { "country": "PL", "country_area": "PL-14", "postal_code": "02-495", "city": "Warszawa" } },
  "lines": [ { "id": "chl_…", "sku": "LIN-ECRU-M", "tax_class": {"id": "txc_…", "name": "Standard"}, "tax_code": "P0000000",
               "quantity": 2, "unit_amount": "249.00", "total_amount": "448.20", "discount_amount": "49.80" } ],
  "shipping": { "amount": "14.99", "tax_class": {"id": "txc_…"}, "method_id": "shm_…" }
}
```
Response:
```json
{
  "lines": [ { "id": "chl_…", "total_net": "364.39", "total_gross": "448.20", "tax_rate": "23.0000" } ],
  "shipping": { "total_net": "12.19", "total_gross": "14.99", "tax_rate": "23.0000" }
}
```
Validation: every request line id present exactly once; `total_gross − total_net` ≥ 0; amounts with currency decimals; else `invalid_response`.

`shipping.list_methods_for_checkout` response:
```json
[ { "id": "inpost-locker-standard", "name": "InPost Paczkomat 24/7", "amount": "12.99", "currency": "PLN",
    "min_delivery_days": 1, "max_delivery_days": 2, "requires_pickup_point": true, "description": "…", "metadata": {} } ]
```
Platform prefixes external method IDs as `app:<namespace>:<id>`.

`checkout.filter_shipping_methods` / `checkout.filter_payment_methods` response: `{ "excluded": [ { "id": "shm_…", "reason": "Not available for oversized items" } ] }`.

Payment point responses follow F16's transaction result contract: `{ "result": "AUTHORIZATION_SUCCESS|AUTHORIZATION_FAILURE|AUTHORIZATION_ACTION_REQUIRED|AUTHORIZATION_REQUEST|CHARGE_SUCCESS|CHARGE_FAILURE|CHARGE_ACTION_REQUIRED|CHARGE_REQUEST|…", "amount": "…", "psp_reference": "…", "data": {…client payload…}, "message": "…", "external_url": "…", "actions": ["CHARGE","REFUND","CANCEL"] }` (F16 owns exact enum).

`stock.availability_override` response: `{ "variants": [ { "variant_id": "var_…", "available_quantity": 7, "is_available": true, "lead_time_days": 3 } ] }`.

`pricing.price_override` response: `{ "prices": [ { "variant_id": "var_…", "quantity": 1, "unit_amount": "199.00" } ] }` (amounts in checkout currency; missing variant ⇒ internal price).

`recommendations.provider` response: `{ "items": [ { "product_id": "prd_…", "variant_id": null, "score": 0.83, "reason": "frequently_bought_together" } ] }` (unknown/unpublished IDs dropped).

`checkout.validate` response: `{ "valid": false, "errors": [ { "code": "PO_BOX_NOT_ALLOWED", "field": "shipping_address", "message": "…" } ] }`.

Registration: an app declares sync subscriptions in its manifest (`webhooks[].sync_events`); merchants bind exclusive points in the owning module's settings (e.g. choose tax app per channel in F12). Unbound exclusive subscriptions are inert.

### 9.7 Webhook specifics

#### 9.7.1 Example delivery body (`order.paid`, fields selected)
```json
{
  "id": "evt_6Rk2…",
  "type": "order.paid",
  "schema_version": 1,
  "api_version": "2026-12-01",
  "occurred_at": "2026-12-02T10:15:00Z",
  "organization_id": "org_…", "store_id": "str_…", "environment_id": "env_…",
  "actor": { "type": "system", "id": null },
  "subject": { "type": "order", "id": "ord_…" },
  "subject_sequence": 7,
  "test": false,
  "data": {
    "id": "ord_…", "number": "1042",
    "total": { "amount": "448.20", "currency": "PLN" },
    "lines": [ { "sku": "LIN-ECRU-M", "quantity": 2 } ]
  },
  "correlation_id": "req_…", "causation_id": "evt_…"
}
```

#### 9.7.2 Subscription examples
```json
{
  "name": "ERP orders PL",
  "kind": "async",
  "target_url": "https://erp.example.pl/hooks/commerce",
  "api_version": "2026-12-01",
  "fields": ["id", "number", "status", "total", "lines.sku", "lines.quantity", "shipping_address.country"],
  "subscriptions": [
    { "event_type": "order.paid", "filter": { "data.channel.slug": { "eq": "pl" } } },
    { "event_type": "order.fulfillment.*" },
    { "event_type": "order.cancelled" }
  ],
  "strict_ordering": true
}
```

#### 9.7.3 Replay selector
```json
{ "source": "deliveries", "from": "2026-12-01T00:00:00Z", "to": "2026-12-01T06:00:00Z",
  "statuses": ["failed"], "event_types": ["order.*"] }
```
`source = deliveries` re-sends existing deliveries (payload re-shaped with current endpoint config); `source = events` re-runs matching of `domain_event` rows in the range against the endpoint (recovers events missed while disabled). Max 10 000 per job; range must be inside event retention; replays are sent in `sequence` order at ≤ endpoint `max_concurrency`.

### 9.8 Apps

#### 9.8.1 Manifest (JSON Schema summary)

> **Localization (03 C-22, F26 §9.5):** the manifest may include `"locales": { "<locale>": { "name", "description", "permissions_reason": {code: text}, "extensions": {key: label} } }`. The dashboard picks texts by the F26 fallback chain, else the manifest defaults. `app_extension.label_translations` is filled from it.

```json
{
  "id": "com.acme.erp-sync",
  "version": "2.3.0",
  "name": "Acme ERP Sync",
  "about": "Two-way sync of products, stock and orders with Acme ERP.",
  "author": "Acme Sp. z o.o.",
  "brand": { "logo": { "default": "https://apps.acme.pl/logo.png" } },
  "homepageUrl": "https://acme.pl", "supportUrl": "https://acme.pl/support", "dataPrivacyUrl": "https://acme.pl/privacy",
  "namespace": "acme_erp",
  "requiredApiVersion": "2026-09-01",
  "permissions": ["products:read", "products:write", "inventory:adjust", "orders:read", "orders:fulfill"],
  "appUrl": "https://apps.acme.pl/app",
  "configurationUrl": "https://apps.acme.pl/app/configuration",
  "tokenTargetUrl": "https://apps.acme.pl/api/register",
  "healthCheckUrl": "https://apps.acme.pl/api/health",
  "webhooks": [
    { "name": "orders", "targetUrl": "https://apps.acme.pl/api/webhooks/orders",
      "asyncEvents": ["order.paid", "order.cancelled"], "filter": null, "fields": null, "isActive": true },
    { "name": "stock-override", "targetUrl": "https://apps.acme.pl/api/sync/availability",
      "syncEvents": ["stock.availability_override"] }
  ],
  "extensions": [
    { "key": "erp-card", "label": "ERP status", "labelTranslations": {"pl": "Status w ERP"},
      "mount": "product.detail.card", "target": "widget", "url": "/extensions/product-card",
      "permissions": ["products:read"], "options": { "heightPx": 160 } },
    { "key": "push-to-erp", "label": "Send to ERP", "mount": "order.detail.action", "target": "popup",
      "url": "/extensions/push-order", "permissions": ["orders:read"] }
  ],
  "integrations": [
    { "key": "acme_erp", "category": "erp", "capabilities": ["products.import", "stock_levels.import", "orders.export"] }
  ]
}
```
Validation: unknown top-level keys ignored (forward compatible); `permissions` must be known codes (unknown → error); all URLs https; relative extension URLs resolved against `appUrl`; ≤ 50 webhooks, ≤ 50 extensions; manifest ≤ 256 KB; fetched with 10 s timeout, no redirects to other hosts. `namespace` optional (default: last segment of `id`, non-alnum → `_`); collision → install error `NAMESPACE_TAKEN`.

#### 9.8.2 Install sequence

1. `app.fetch_manifest` (dashboard shows preview, permissions diff, "You lack: …").
2. Staff confirms → `app.install` (MFA step-up). Row `installing`.
3. Worker: create `app_token` (`issued_via = install`); POST to `tokenTargetUrl`:
   ```json
   { "auth_token": "apt_live_…", "app_id": "app_…", "environment_id": "env_…",
     "admin_api_url": "https://…/admin/api", "storefront_api_url": "https://…/storefront/api",
     "jwks_url": "https://auth.{platform}/.well-known/jwks.json", "api_version": "2026-09-01" }
   ```
   The request is signed with the platform's install-signing key (Ed25519, detached JWS in header `X-Platform-Signature`, verifiable via `jwks_url`) so the app can verify the origin before it holds any shared secret. The app must persist `auth_token` and respond 2xx.
4. 2xx within 15 s → create webhooks/subscriptions & extensions from manifest; `active`; emit `app.installed`. Else `install_failed` (token revoked), `install_error` stored; retry allowed (max 10 attempts).

#### 9.8.3 Dashboard extension mount points

Targets: `widget` (inline iframe card, height from options, max 1200 px), `tab` (iframe filling a tab on a detail page), `popup` (modal iframe 800×600, resizable by bridge), `app_page` (full dashboard content area under `/apps/<namespace>/<key>`), `new_tab` (opens URL in a new browser tab; POST variant submits a form with `token` + context).

| Mount | Allowed targets | Context passed |
|---|---|---|
| `home.widget` | widget | `{}` |
| `navigation.catalog` / `navigation.orders` / `navigation.customers` / `navigation.marketing` / `navigation.content` / `navigation.analytics` | app_page, new_tab | `{}` (adds a nav item under that section) |
| `navigation.apps` | app_page | `{}` (default app entry) |
| `settings.page` | app_page | `{}` (adds item under Settings → Apps settings) |
| `command_palette.action` | popup, app_page, new_tab | `{query}`; `options.aliases`, `options.views` (which list views it appears in) |
| `product.detail.card` / `product.detail.tab` / `product.detail.action` | widget / tab / popup, new_tab | `{product_id, channel?}` |
| `variant.detail.card` / `variant.detail.action` | widget / popup | `{product_id, variant_id}` |
| `product.list.action` / `product.list.bulk_action` | popup, app_page, new_tab | `{filter}` / `{product_ids[] ≤ options.bulk_max (default 100)}` |
| `category.detail.card` / `category.detail.action`, `collection.detail.card` / `.action` | widget / popup | `{category_id}` / `{collection_id}` |
| `order.detail.card` / `order.detail.tab` / `order.detail.action` | widget / tab / popup, new_tab | `{order_id}` |
| `order.list.action` / `order.list.bulk_action` | popup, app_page, new_tab | `{filter}` / `{order_ids[]}` |
| `draft_order.detail.card` / `.action` | widget / popup | `{order_id}` |
| `return.detail.card` / `.action` | widget / popup | `{return_id, order_id}` |
| `customer.detail.card` / `customer.detail.tab` / `customer.detail.action` | widget / tab / popup | `{customer_id}` |
| `customer.list.bulk_action` | popup, app_page | `{customer_ids[]}` |
| `promotion.detail.card` / `.action`, `voucher.detail.card` / `.action`, `gift_card.detail.card` / `.action` | widget / popup | `{promotion_id}` / `{voucher_id}` / `{gift_card_id}` |
| `page.detail.card` / `.action` | widget / popup | `{page_id}` |
| `checkout.detail.card` | widget | `{checkout_id}` |

#### 9.8.4 Iframe bridge protocol (postMessage)

> **Localization (03 C-22):** the context token and the `init` message carry `ui_language`, `formatting_locale`, `timezone`, `direction`, `numbering_system`; the dashboard sends `localeChanged {ui_language, formatting_locale, direction}` when the user switches language.

Iframe URL query string: `?env=env_…&app=app_…&locale=pl-PL&theme=light&mount=product.detail.card&ctx=<base64url JSON context>`. No token in the URL.

Messages are JSON `{ "type": string, "id": string (uuid), "payload": object, "version": 1 }`. The dashboard only accepts messages whose `event.origin` equals the app URL origin; the app must verify `event.origin` equals the dashboard origin (provided as `dashboardOrigin` in the handshake request URL param `origin`).

Dashboard → App:

| Type | Payload | When |
|---|---|---|
| `handshake` | `{token (JWT), token_expires_at, environment_id, store_id, app_id, api_url, storefront_api_url, locale, theme, user: {id, email, name, permissions (∩ app perms)}, mount, context, dashboard_version}` | After app sends `ready` |
| `token_refreshed` | `{token, token_expires_at}` | 60 s before expiry or on `refresh_token` request |
| `theme_changed` / `locale_changed` | `{theme}` / `{locale}` | User changes |
| `context_changed` | `{context}` | e.g. channel switched on product page |
| `response` | `{in_reply_to, ok, result?, error?}` | Replies to app requests |

App → Dashboard:

| Type | Payload | Effect |
|---|---|---|
| `ready` | `{}` | Triggers `handshake` |
| `notify` | `{status: success\|info\|warning\|error, title ≤ 80, text? ≤ 300}` | Toast |
| `redirect` | `{to: dashboard path \| absolute https URL, new_tab?: bool}` | Navigate (dashboard paths validated against route table; external URLs only with `new_tab`) |
| `resize` | `{height_px}` | Widget/popup height |
| `close_popup` | `{}` | Closes popup target |
| `refresh_token` | `{}` | Dashboard reissues token |
| `confirm` | `{title, body, confirm_label?, destructive?: bool}` | Native confirm dialog; response `{ok, result: {confirmed: bool}}` |
| `refresh_view` | `{entity?: "product"\|"order"…}` | Dashboard refetches current entity after the app changed it |
| `request_permissions` | `{permissions[]}` | Opens permission-update flow (staff with `apps:install` only) |

Token (JWT, RS256/EdDSA, platform JWKS): claims `iss = https://auth.{platform}`, `aud = app_…`, `sub = usr_…`, `env = env_…`, `perms = [...]` (user ∩ app), `mount`, `ctx_hash`, `iat`, `exp = iat + 300`. The app uses it to (a) prove which staff user is viewing, (b) call the Admin API **as the user** via header `Authorization: Bearer <jwt>` (accepted by the Admin API as credential type `app_user_token`, effective permissions = claims `perms` ∩ live user permissions), or (c) exchange it server-side for its own app token operations.

#### 9.8.5 Marketplace vs custom

| Aspect | Marketplace | Third-party (manifest URL) | Custom |
|---|---|---|---|
| Source | Platform catalog (reviewed listing: screenshots, pricing text, categories, supported regions) | Any https manifest URL (subject to `app_install_allowed_domains`) | Created in dashboard |
| Verification badge | Yes | No ("Unverified") | n/a |
| Updates | Platform notifies; auto-update when no new permissions | `app.refresh_manifest` (manual or daily check) | Manual |
| Token delivery | token_target_url | token_target_url | Shown once in dashboard |
| Extensions | Yes | Yes | Yes (via API `app_extension` create on custom apps: `app.update` with `extensions`) |

### 9.9 Event bus contract

#### 9.9.1 Emitting (module API, internal)
```
events.emit(type, subject: {type, id}, data, changes?, channel_id?, causation_id?)  # within current DB tx
```
Validation in non-production builds: `data` validated against `event_type_definition.json_schema`; in production sampled 1 % with alerting (never blocks).

#### 9.9.2 Event schema versioning
- Additive changes keep `schema_version`. Breaking change ⇒ `schema_version + 1`, new row in `event_type_definition`; emitters write the latest version; webhook payloads are down-transformed for endpoints pinned to older API versions (§8.15); internal consumers always read latest.
- Event types can be deprecated with `replaced_by`; deprecated types keep being emitted until `sunset_on` (≥ 6 months).

#### 9.9.3 Consumer catalog

| Consumer key | Owner | Processes | Replayable via API | Lag SLO (p95) |
|---|---|---|---|---|
| `webhooks` | F04 | All subscribable events | via webhook replay | 5 s |
| `automation` | F19 | Event types with consumer flag A + behavioural events | no (would duplicate messages) | 10 s |
| `search_indexer` | F22 | Flag S | yes | 10 s |
| `analytics` | F22 | Flag N | yes | 60 s |
| `recommendations` | F11 | Flag R | yes | 5 min |
| `loyalty` | F20 | Flag L | no | 30 s |
| `integrations` | F24 | Events bound to connector export streams | yes (F24 dedupes by mapping checksum) | 30 s |
| `cache_purge` | F04 | §8.16 table | yes | 5 s |
| `audit_projection` | F02 | Events used for activity feeds | yes | 30 s |
| `catalog_membership` | F08 | Product, category and variant events that change category counts, pins and collection membership | yes | 60 s |
| `layout_cleanup` | F27 | Target deletions (`product.purged`, `category.deleted`, `collection.deleted`, `brand.deleted`) that delete per-entity layouts, and `asset.purged`, which puts layouts into `needs_attention` | yes | 60 s |
| `discount_catalog` | F13 | Product, variant, price, listing, collection membership and category tree events that change promotion matches or promotion prices (`discount_refresh_queue`, F13.4) | yes | 60 s |
| `channel_price_rules` | F12 | `variant.price_changed` and `exchange_rate.updated`, queued as `channel_price_rule_signal` rows for the `price_rules.tick` job (locks on manual edits, debounced incremental runs, FX-guarded full runs; F12.10) | yes (locks and runs are idempotent) | 60 s |
| `wishlist_alerts` | F14 | `variant.price_changed`: price-drop detection on wishlist items of registered customers (§8.11), emitting `wishlist.item_price_dropped` (F14.11) | yes (alert timestamps and cooldown) | 60 s |
| `review_requests` | F14 | `order.fulfillment.delivered` and `order.fulfillment.fulfilled`: schedule a `review_request` row per fulfillment (§8.15, F14.14) | yes (one row per fulfillment) | 60 s |
| `url_redirect_auto` | F21 | `product.updated`, `collection.updated`, `brand.updated` with a `slug` change: exact 301 from the old path to the entity, reclaim of the new path, chain collapse (F21 §8.4.5, F21.6); `product.deleted` / `product.restored`: the deleted product's URL per `deleted_entity_behavior`, redirects to it re-targeted, disabled again on restore (BR-F21-45); `collection.deleted`, `brand.deleted` the same way, `category.deleted` re-targets only; `seo_settings.updated` with `url_patterns`: rules from the old URLs (BR-F21-53) | yes (upsert by source path) | 60 s |
| `gift_card_purchase` | F13 | `order.paid` and `order.fulfillment.created`: queues the order in `gift_card_order_work`; the API job `gift_cards.issue` issues the purchased cards (F13.13 §8.11.5) | yes | 30 s |
| `gift_card_delivery` | F13 | F19 `message.sent/delivered/bounced/failed/dropped` of the notification `gift_card.delivery`: sets the `delivery_status` of the card whose `delivery_message_id` it is, `delivery_failed` entry on bounce or failure (F13.13 §7.5) | yes (status moves forward only; entry keyed by message and status) | 30 s |

Consumers read from the bus partitioned by `subject_id`; they commit `last_sequence` as a low watermark (all events ≤ watermark processed). Replay resets `last_sequence` to the first event with `occurred_at ≥ from` and sets status `replaying` until caught up.

### 9.10 Storefront operations introduced by F04

| Op | Input | Output | Credential |
|---|---|---|---|
| `storefront.context` | — | `{environment_type, channels:[{slug, name, currency, countries, locales, default_locale}] (allowed for key), default_channel, api_version}` | `pk_` |
| `storefront.health` | — | `{status: ok}` (uncached, for uptime monitors; not rate limited beyond 1 rps/IP) | `pk_` |

---
## 10. Events

### 10.1 Emitted

Environment-scoped events go to `domain_event`. Org-scoped credential events (org keys, PATs, OAuth) are recorded in F02 `audit_log_entry` and F01 `security_event` only (no environment outbox).

| Event | Trigger | Payload (`data`) notes | Required permission to subscribe |
|---|---|---|---|
| `api_key.created` | `api_key.create` | ApiKey (no secret) | `api_keys:read` |
| `api_key.updated` | update | ApiKey + `changes` | `api_keys:read` |
| `api_key.rotated` | rotate | `{old_key, new_key, overlap_ends_at}` | `api_keys:read` |
| `api_key.revoked` | revoke / overlap end / leaked | ApiKey + `reason` | `api_keys:read` |
| `api_key.expiring` | 14 d / 1 d before expiry | ApiKey + `expires_at` | `api_keys:read` |
| `api_key.expired` | scanner | ApiKey | `api_keys:read` |
| `app.installed` | install success | App (permissions, version) | `apps:read` |
| `app.install_failed` | token POST failed | App + `install_error` | `apps:read` |
| `app.updated` | update / manifest refresh | App + `changes` | `apps:read` |
| `app.permissions_changed` | approve/reject | `{app, added[], removed[]}` | `apps:read` |
| `app.status_changed` | activate/deactivate | `{app, from, to}` | `apps:read` |
| `app.health_changed` | §8.21 | `{app_id, from, to, reasons[]}` | `apps:read` |
| `app.problem_reported` | app_problem.create / system source | AppProblem | `apps:read` |
| `app.uninstalled` | uninstall complete | `{app_id, identifier, namespace, data_deleted}` | `apps:read` |
| `webhook_endpoint.created/updated/deleted` | CRUD | Endpoint (no secret) | `webhooks:read` |
| `webhook_endpoint.disabled` | auto/410/ssrf/app inactive | Endpoint + `disabled_reason`, `failing_since`, `consecutive_failures` | `webhooks:read` |
| `webhook_endpoint.reenabled` | reenable | Endpoint + `replay_job_id` | `webhooks:read` |
| `developer_settings.updated` | update | settings + `changes` | `developer_settings:read` |
| `mcp.session_started` | initialize | Session (client name, auth type, user id, toolsets, read_only) | `developer_logs:read` |
| `mcp.session_ended` | close/expire/terminate | Session + `end_reason`, counters | `developer_logs:read` |
| `oauth.consent_granted` | consent (env-bound) | `{client {id, name, verified}, user_id, environment_ids, scopes}` | `api_keys:read` |
| `oauth.consent_revoked` | revoke | same + `revoked_by` | `api_keys:read` |
| `test.ping` | `domain_event.send_test` default type | `{message: "hello", sent_by}` | `webhooks:read` |

Webhook delivery events are **not** emitted into the outbox (would recurse); delivery outcomes are available via `webhook_delivery.*` operations.

### 10.2 Consumed

| Event | Consumer | Action |
|---|---|---|
| All subscribable events | `webhooks` | Fan-out §8.9 |
| Catalog/content/settings events (§8.16) | `cache_purge` | Surrogate-key purge |
| F02 `environment.deleted` / `environment.status_changed` | F04 core | Revoke credentials, terminate MCP sessions, pause deliveries during maintenance |
| F02 `member.removed` (org) | F04 core | BR-F04-12 |
| F02 `role.updated` / `role_assignment.*` | F04 core | Invalidate permission caches; MCP `tools/list_changed` for affected sessions |
| F03 `subscription.plan_changed` | F04 core | Reload rate-limit/quota entitlements (≤ 60 s) |
| `product.updated`, `order.updated` (+ subtypes) | MCP resource subscriptions | `notifications/resources/updated` for subscribed URIs |

---

## 11. Permissions

Codes introduced by F04 (aggregated by F02 into the catalog).

| Code | Scope | Description | Default roles |
|---|---|---|---|
| `org.api_keys:read` | org | View org API keys, org OAuth clients, member PAT metadata, org-wide OAuth consents | Owner, Admin, Developer |
| `org.api_keys:write` | org | Create/update/rotate org keys, manage org OAuth clients, revoke member consents | Owner, Admin, Developer |
| `org.api_keys:revoke` | org | Revoke org keys | Owner, Admin, Developer |
| `api_keys:read` | env | View environment API keys (no secrets) | Store admin |
| `api_keys:write` | env | Create/update/rotate env keys (escalation guard BR-F04-04) | Store admin |
| `api_keys:revoke` | env | Revoke env keys | Store admin |
| `apps:read` | env | View installed apps, extensions, problems, health | Store admin, Read-only |
| `apps:install` | env | Install apps, approve permission updates, create custom apps | Store admin |
| `apps:write` | env | Activate/deactivate, configure, manage tokens & extensions, dismiss problems, reset sync breakers | Store admin |
| `apps:delete` | env | Uninstall apps | Store admin |
| `webhooks:read` | env | View endpoints, subscriptions, deliveries (PII masked) | Store admin |
| `webhooks:write` | env | Create/update endpoints, rotate/reveal secret, test sends, pause/resume/reenable | Store admin |
| `webhooks:delete` | env | Delete endpoints | Store admin |
| `webhooks:replay` | env | Retry deliveries, bulk replay | Store admin |
| `developer_logs:read` | env | API request logs, event explorer, MCP sessions & tool calls, consumer status | Store admin |
| `developer_logs:read_payloads` | env | See unmasked PII in logs/payloads (also needs `customers:read`) | Store admin |
| `developer_logs:replay` | env | Replay internal consumers, reprocess parked events | Store admin |
| `developer_settings:read` | env | View developer settings, toolsets | Store admin, Read-only |
| `developer_settings:write` | env | Change developer settings, CORS, MCP policy, toolsets, cache purge, terminate MCP sessions | Store admin |

`developer_settings` is a **new permission resource** not in registry §5 (see Open questions). Any staff user may use MCP and create PATs/OAuth consents for themselves — no extra permission; what they can do is bounded by their own permissions. Org policy toggles (F02 org settings, proposed): `allow_personal_access_tokens` (default true), `allow_unverified_oauth_clients` (default true), `max_pat_lifetime_days` (default 365).

---

## 12. Dashboard UI

General: all screens live under **Store dashboard → Settings → Developers** (env-level) and **Organization dashboard → Developers** (org-level). Every list uses the F25 datagrid (column picker, saved views, keyboard navigation `j/k`, `/` search). Environment badge (LIVE red / TEST amber) is shown in the page header of every developer screen.

### 12.1 Store: Developers → Overview

- **Endpoints card**: Admin API URL, Storefront API URL, MCP URL, each with copy button; "Open API explorer" button.
- **API version card**: default version (select, `developer_settings:write`), latest version, deprecation warnings if any key/app/endpoint uses a deprecated version (list with links).
- **Quick start tabs**: "Storefront (browser)", "Server (secret key)", "MCP (Claude / ChatGPT / Cursor)", "Webhooks". Each shows copyable snippets with placeholders; MCP tab shows the MCP URL, a one-click "Add to …" deep link where supported, and JSON config for local clients using a PAT.
- **Health strip**: API error rate 24 h, p95 latency, webhook success rate 24 h, failing endpoints count, unhealthy apps count, active MCP sessions; each links to the detailed screen.
- Empty state (fresh env): checklist "Create a publishable key", "Add a webhook", "Connect an AI agent", "Install an app".

### 12.2 Store: API keys

**List** columns: Name, Type (Secret / Publishable / Restricted badges), Token (`sk_live_…Q7xa`; publishable shows full token with copy), Permissions summary ("All", "Storefront", or "12 permissions"), Channels, Last used (relative + IP tooltip), Expires, Status (Active / Rolling expiry until … / Expired / Revoked), Created by. Filters: type, status, mode. Sort: name, last used, created, expires. Bulk: Revoke (confirm dialog listing names). Row actions: Edit, Rotate, Revoke, Copy ID.

**Create key** modal (stepper):
1. Type — radio cards: Secret ("Full access. Server-side only."), Publishable ("For browsers and mobile apps. Storefront API only."), Restricted ("Choose exact permissions.").
2. Details — Name (text, required, ≤ 100, unique → "A key with this name already exists"), Description (textarea ≤ 500), Expiry (select: Never / 30 / 90 / 180 / 365 days / custom date picker ≤ 2 years).
3. Access —
   - Publishable: Channels (multi-select, required ≥ 1 → "Select at least one channel"), Default channel (select from chosen), Allowed origins (tag input; validates `https://host[:port]`; `*` alone; error "Enter an origin like https://shop.example.com").
   - Restricted: permission matrix — rows = resources grouped by module, columns = actions (read/write/delete/+specials), checkboxes; resources the creator lacks are disabled with tooltip; search box; presets "Read-only all", "Orders fulfilment", "Catalog sync", "Inventory sync". Channel restriction (multi-select, optional).
   - Secret/Restricted: IP allowlist (tag input of CIDR; error "Invalid IP or CIDR"), API version pin (select; default "Environment default").
4. Review & create → MFA step-up for Secret.
**Secret reveal** modal: token in monospace with Copy button, warning "You won't be able to see this key again", checkbox "I have stored this key securely" required to close.

**Rotate** modal: overlap select (Immediately / 1 hour / 24 hours (default) / 3 days / 7 days), explanation timeline graphic, confirm → secret reveal modal for the new key.

**Key detail** drawer: all fields editable (except type), usage sparkline (requests/day 30 d from request metrics), recent errors (last 20 request logs for this credential), audit trail (F02 entries filtered by key).

### 12.3 Store: Webhooks

**Endpoints list** columns: Name, URL (host emphasized), Kind (Async/Sync), Events (count + first 3 chips), Owner (Merchant / app logo+name), Status (Active / Paused / Disabled + reason), Success rate 24 h (colored), p95 latency, Last delivery. Filters: status, kind, owner, event type. Bulk: Pause, Resume, Delete (merchant-owned only). Empty state: illustration + "Add endpoint" + link to docs + "Try with a test URL" hint.

**Create/Edit endpoint** page (form sections):
- General: Name (required), Description, Endpoint URL (required; inline validation https / private-IP error "This address points to a private network and can't be used"), Kind (radio Async / Sync — Sync shows extension point picker instead of events).
- Events: searchable tree of event types grouped by module with checkboxes; wildcard toggles at group level ("All order events" → `order.*`); each selected type expandable to add a **filter** using a visual condition builder (field path autocomplete from the event JSON schema, operator dropdown, value input) with "Edit as JSON" toggle (JSON editor with schema validation); permission hint on types the user can't receive.
- Payload: API version (select), Payload mode (Full / Thin), Field selection (tree checklist generated from event schemas; "All fields" default), live payload preview pane (sample payload after shaping, size indicator).
- Delivery: Custom headers (key/value rows, values masked after save), Strict ordering (switch + explanation), Max concurrency (number 1–50), Timeout (slider 1–30 s).
- Footer: Save; on create shows signing secret reveal (copy, "Reveal again later in endpoint settings").

**Endpoint detail** tabs:
- *Overview*: status banner (disabled → red with reason, "Re-enable" and "Re-enable & replay missed events" buttons), success rate chart 7 d, latency chart, subscriptions summary, signing secret (masked + Reveal (audited) + Rotate), verification snippets (Node, Python, PHP, Go, Ruby).
- *Deliveries*: datagrid — Time, Event type, Subject (link), Status badge, Attempts (n/7), Response code, Duration, Next retry. Filters: status, event type, time range, subject ID. Row click → drawer with: envelope payload (JSON viewer, PII masked per permission, copy), per-attempt timeline (request headers, response status/headers/body, error kind, duration), "Retry now" button. Bulk: "Retry selected" (≤ 100), "Replay range…" (opens replay modal: time range, statuses, event types, source deliveries/events; shows estimated count; confirm).
- *Replay jobs*: list with progress bars, cancel.
- *Test*: event type select, "Use real resource" (ID input with search) or sample, "Send test" → result panel (status, latency, response body). **Simulator** sub-panel: pick a real event from the event explorer (or ID) → shows matched/unmatched subscriptions with failed conditions highlighted and final payload + headers preview.
- *Settings*: edit form, Pause/Resume, Delete (type endpoint name to confirm).

### 12.4 Store: Apps

> **03 C-21:** these screens render inside the store dashboard's **Extensions** section (F25 §12.2): *Installed* lists apps together with F24 connections; *Explore* lists `app_marketplace` listings together with F24 integration definitions; *Add extension* offers install from catalog, install from manifest URL (`app.fetch_manifest` → consent → `app.install`), create a custom app (`app.create_custom`) and connect an integration (F24 wizard).

**Installed apps** list (cards or table toggle): logo, name, type badge (Marketplace / Third-party / Custom), version, status (Active / Inactive / Installing spinner / Install failed / Needs permission approval), health dot (green/amber/red/grey), open problems count, permissions count. Actions: Open, Configure, Activate/Deactivate, Uninstall. Empty state: "Browse marketplace" and "Install from manifest URL" and "Create custom app".

**Marketplace** tab: search, category filter (Payments, Shipping, Taxes, ERP, Marketing, Analytics, Search, CMS, Support, Other), region filter (PL, EU, US, Global), cards with logo, name, short description, verified badge, "Installed" state. Listing detail page: screenshots carousel, description, permissions list (grouped, human-readable), data privacy link, support link, pricing note, "Install" button.

**Install flow** (modal): manifest preview → permissions list with diff highlighting ("Can read and edit products", …), missing permissions warning (blocks Install) → channel restriction (optional multi-select) → "Install" (MFA step-up) → progress (Fetching manifest ✓, Registering token ✓, Creating webhooks ✓, Creating extensions ✓) → success screen "Open app".
Failure: error panel with HTTP status/message from token target, buttons "Retry", "Remove".

**Install from URL** modal: Manifest URL input (https validation; domain allowlist error "Installing apps from this domain is not allowed by your developer settings") → Fetch → same flow.

**Create custom app** modal: Name, Logo upload (F09 asset picker), Permissions matrix (as restricted key), Channel restriction, App URL (optional) → shows first token once.

**App detail** page tabs: *Overview* (about, author, links, version, health with reasons, problems list with dismiss), *Configuration* (embedded `configuration_url` iframe as app page), *Permissions* (granted list; pending update banner with Approve/Reject showing diff), *Webhooks* (app-owned endpoints read-only with delivery stats, link to deliveries), *Extensions* (list: label, mount, target, enabled switch, sort drag handle), *Tokens* (list: name, hint, created, last used, revoke; "Create token" for custom apps), *Danger zone* (Deactivate, Uninstall with "Also delete app data (metadata namespace app.acme_erp.*)" checkbox; confirm by typing app name).

**App pages & extensions rendering**: app pages render inside the store dashboard content area with a slim app header (logo, name, "Open in new tab" if allowed); widgets render as cards titled with extension label and app logo, lazy-loaded when scrolled into view, with skeleton loader, 10 s load timeout → "App didn't respond" with retry; extension actions appear in the entity "More actions" menu grouped under app name; bulk actions appear in list bulk-action bar under "Apps ▸".

### 12.5 Store: MCP

- **Connection card**: MCP URL (copy), toggle "MCP enabled" (`developer_settings:write`; disabling shows confirm "Active agent sessions will be terminated"), client setup instructions tabs (Claude, ChatGPT, Cursor, VS Code, generic with PAT JSON).
- **Policy card**: Default toolsets (multi-select chips: built-in + custom), Confirmation policy (radio: Destructive only / Destructive and bulk (recommended) / All writes), Allow API key & PAT auth (switch), Calls per minute per session (number ≤ plan limit; helper text shows plan limit).
- **Toolsets**: list (built-in read-only with "View tools" drawer; custom editable). Create/edit custom toolset: key (slug), name, description, include/exclude rule editor (chips with autocomplete over tool names and patterns, live "Matches N tools" counter and preview list).
- **Tool preview**: choose credential (dropdown of keys / "Me") + toolsets + read-only → resulting tool table (name, toolset, annotations icons: read-only eye, destructive warning, idempotent, open-world globe, confirmation lock).
- **Sessions** datagrid: Started, Client (name + version), Auth (OAuth/PAT/Key/Dashboard), User or key, Toolsets, Read-only, Calls, Mutations, Errors, Status, Last activity. Filters: status, client, user, auth type, date. Row → session detail: header facts + **tool-call timeline** (time, tool, kind icon, dry-run badge, confirmation state, status, duration; expand → redacted arguments JSON, result summary, linked audit entries and events) + "Terminate session" button.

### 12.6 Store: Events (event explorer)

- Datagrid: Occurred at, Type, Subject (type + link), Actor (avatar/name or key/app), Channel, Correlation ID, Sequence. Filters: type (multi with wildcard), subject ID, actor, correlation ID, channel, time range, "test events" toggle, payload filter (DSL builder). Sort: occurred_at.
- Event detail drawer: envelope JSON (masked PII), `changes` diff view, consumers status chips (webhooks ✓, automation ✓, search ✓, parked ⚠ with "Reprocess"), webhook deliveries list for this event, "Send to endpoint…" (test-send this real event's payload to an endpoint as `kind=test`).
- **Event catalog** tab: list of event types (module, subject, description, status, PII badge), detail with JSON schema viewer and sample payload (copy).
- **Consumers** tab: table of consumers (key, owner, status, lag (events & time), parked count) with actions Replay from… (allowed consumers), Pause/Resume (platform-ops only, hidden for merchants).

### 12.7 Store: Logs (API requests)

- Datagrid: Time, Surface, Operation, Status (color), Error code, Duration, Cost, Credential (name), IP, Request ID. Filters: status class (2xx/4xx/5xx), error code, operation, credential, surface, time range, request ID / client request ID (exact search box at top "Find request by ID"). Sort: time, duration.
- Detail drawer: request metadata, headers subset (auth redacted), request body & response body (redacted JSON), rate-limit state at the time, linked domain events (by correlation ID), linked audit entries, "Copy as cURL" (with token placeholder).
- **Settings** strip: sampling rate (slider 0–100 %), "Enable debug capture for 1 h / 24 h" button (shows countdown banner), retention info per plan.

### 12.8 Store: Developer settings

Form sections: API (default version), Storefront (traffic enabled switch with red confirm "Turning this off makes your storefront stop working"; cache enabled; TTL seconds (number 0–86 400); SWR seconds; "Purge storefront cache" button with confirm + optional tag input), Security (Admin allowed origins tag input; environment IP allowlist CIDR tag input with "Your current IP: x.x.x.x — add" helper; App install allowed domains), Webhooks (allow HTTP — only visible in non-production), Notifications (developer contact emails tag input, email validation).

### 12.9 Store: Authorized apps (OAuth)

List of consents that include this environment: Client (logo, name, verified badge), User, Scopes (count + expand), Granted at, Last used, actions "Revoke" (confirm). Filter: client, user.

### 12.10 Organization dashboard: Developers

- **Org API keys**: list & create flows mirroring §12.2 with org permission matrix (org resources) and an "Environment access" section (pick environments + env permission matrix).
- **OAuth applications**: list (name, type public/confidential, redirect URIs count, created, last used); create/edit form: Name, Logo URL, Homepage, Privacy policy URL, ToS URL, Client type (radio), Redirect URIs (list editor with validation messages per BR-F04-30, e.g. "Wildcards are not allowed", "Use https except for loopback addresses"), Allowed scopes (permission picker), Grant types (checkboxes; client credentials only for confidential). Secret reveal modal on create/rotate.
- **Authorized apps (org-wide)**: all member consents; filters user, client, store; revoke.
- **MCP**: org MCP URL with copy and setup instructions; list of org-endpoint sessions.
- **Member PATs**: table (user, name, purpose, scope summary, expires, last used) with "Revoke" for admins.
- **API usage**: chart of API calls / MCP calls per environment this billing period vs plan quota (data from F03), top credentials by volume.

### 12.11 User profile (org dashboard): Personal access tokens & Connected apps

- PAT list: name, purpose, scope summary, created, expires (amber < 7 d), last used; actions Regenerate, Revoke.
- Create PAT modal: Name, Purpose (CLI / MCP client / CI / Other), Expiration (7 / 30 / 90 (default) / 180 / 365 days), Scope: Organizations (all / select), Environments (all / select tree org→store→env), Permissions (inherit all / read-only / custom matrix ⊆ own), MFA step-up → secret reveal modal with ready-to-paste MCP client JSON config snippet.
- Connected apps: consents granted by me (client, org/env, scopes, last used, Revoke).

### 12.12 Keyboard & AI affordances

- `g d` → Developers overview; `c k` → create key (on keys page); `c w` → create webhook.
- Command palette actions: "Find request by ID", "Find event by ID", "Rotate key…", "Replay failed deliveries for…".
- AI assistant (F25) can explain a failed delivery or request log ("Explain this error") using `webhook_debug` / request log context.

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E-01 | Secret key pasted in a browser storefront | `Origin` header → `ORIGIN_NOT_ALLOWED`; dashboard surfaces "Secret key used from browser origin X" problem on key detail |
| E-02 | Leaked key reported by secret scanning | Auto-revoke (`leaked`), critical notification, audit entry; rotation guidance |
| E-03 | Clock skew on webhook receiver > 5 min | Receiver rejects; our attempt fails as `http_status` 4xx; docs advise NTP; retries continue |
| E-04 | Endpoint returns 200 but body is an HTML error page | Async: success (body ignored). Sync: invalid JSON ⇒ failure ⇒ fallback |
| E-05 | Endpoint slow (> timeout) but eventually processes | Delivery retried; receiver must dedupe by `webhook-id` |
| E-06 | Event payload > 256 KB after shaping | Truncated thin payload with `fetch` hint (§8.11) |
| E-07 | DNS of target changes to a private IP (rebinding) | Re-resolution per attempt blocks (`ssrf_blocked`); 3× → disable |
| E-08 | Endpoint deleted with pending deliveries | Deliveries `discarded`; replay impossible (endpoint gone) |
| E-09 | App uninstalled while its sync tax endpoint is bound in F12 | F12 binding becomes invalid; channel tax strategy falls back per F12 (`tax_error` on checkouts) and a critical staff notification is raised |
| E-10 | Two apps subscribe to exclusive `checkout.calculate_taxes` | Only the app bound in F12 config is called; others inert |
| E-11 | Circuit open on payment initialize | Gateway hidden from `payment.list_gateways` results for the open period; storefront sees one fewer method |
| E-12 | Relay crash mid-batch | Rows without `published_at` are republished; bus is at-least-once; consumers dedupe |
| E-13 | Long-running transaction commits after newer events published | Relay 200 ms visibility delay; if exceeded, event gets a higher `sequence` than later-occurring events — allowed (sequence = publication order); `subject_sequence` remains correct |
| E-14 | Idempotency key reused across different operations | `IDEMPOTENCY_KEY_REUSED` |
| E-15 | Client retries after 500 with same key | Record deleted on 5xx ⇒ re-executes (op must be safe; modules ensure DB tx atomicity) |
| E-16 | OAuth refresh token stolen and used after legitimate client refreshed | Reuse detection revokes family; both parties must re-auth; security event logged |
| E-17 | User loses a role while an MCP session is active | Next tool call re-evaluates; tools list change notification; calls to now-forbidden tools → `PERMISSION_DENIED` |
| E-18 | MCP client lacks elicitation and user is human | Confirmation token flow (two-step) |
| E-19 | Agent loops calling a write tool | Per-session rate limit; repeated identical failing calls (≥ 5 in 60 s same args hash) return `RATE_LIMITED` with `details.reason = "repeated_failure"` |
| E-20 | Tool name collision between generated and composite tool | Build-time check fails; composite names never end in a generated verb pattern for the same resource |
| E-21 | Operation renamed in new API version | Old tool name kept for sessions on old `api_version`; MCP sessions default to env default version |
| E-22 | Manifest URL redirects to other host | Install rejected (`INVALID`, "Manifest redirected to a different host") |
| E-23 | App extension iframe tries `redirect` to `javascript:` URL | Rejected (only dashboard routes or https with new_tab) |
| E-24 | Environment cloned (F02) | Keys, tokens, OAuth consents, MCP sessions, deliveries **not** cloned; webhook endpoints and apps cloned as **inactive** (apps need re-install token handshake; endpoints get new secrets); developer settings cloned |
| E-25 | Maintenance mode during webhook retries | Retry timers frozen (not consumed) while env in maintenance |
| E-26 | Storefront cache serves stale price after promotion ends | Scheduler emits `promotion.ended` → purge; SWR ≤ 60 s; worst case bounded by TTL if purge fails (alerted) |
| E-27 | Publishable key used with channel not in its list | `CHANNEL_NOT_ALLOWED` |
| E-28 | `X-Environment` points to env in another org | `PERMISSION_DENIED` (never reveal existence) |
| E-29 | Rate limit KV store unavailable | Fail-open with local in-process limiter at 50 % of plan rate; alert platform ops |
| E-30 | Event explorer query over large range | Requires `type` or `subject_id` filter when range > 7 days (`INVALID` with hint) |

---

## 14. Non-functional

### 14.1 Performance & availability

| Item | Target |
|---|---|
| Gateway overhead (auth + rate limit + logging) | p95 < 10 ms |
| Credential cache revocation propagation | < 2 s (worst case 30 s TTL) |
| Outbox → bus publication | p95 < 1 s |
| Event → first webhook attempt | p95 < 5 s |
| Storefront purge after event | p95 < 5 s |
| MCP `tools/list` | p95 < 300 ms |
| Sync extension overhead (excl. app time) | < 20 ms |
| Availability | Admin/Storefront API 99.95 % (Scale+), 99.9 % others; webhook dispatcher 99.9 % |

### 14.2 Plan-dependent limits (F03 entitlement keys)

| Entitlement key | Starter | Growth | Scale | Enterprise |
|---|---|---|---|---|
| `api.admin.rate_per_second` / burst | 10 / 40 | 25 / 100 | 50 / 200 | 100 / 400 (custom) |
| `api.admin.cost_per_second` / burst | 200 / 2 000 | 500 / 5 000 | 1 000 / 10 000 | custom |
| `api.storefront.rate_per_second` (per env, uncached) | 100 | 250 | 500 | 1 000+ |
| `api.storefront.rate_per_ip_per_second` / burst | 20 / 60 | 20 / 60 | 30 / 90 | custom |
| `api.storefront.cost_per_second` | 1 000 | 2 500 | 5 000 | custom |
| `api_calls` monthly quota (Admin) | 1 M | 5 M | 20 M | custom (overage billed on paid plans) |
| `mcp.calls_per_minute` (per session) | 60 | 60 | 120 | custom |
| `mcp_calls` monthly | 20 000 | 100 000 | 500 000 | custom |
| `mcp.monthly_calls_hard_cap` | none (trial plans: 10 000) | none | none | none | Hard stop with `QUOTA_EXCEEDED`; absent = overage billed (F04.17) |
| `mcp.max_sessions` (concurrent per env) | 10 | 25 | 100 | custom |
| `webhooks.max_endpoints` | 5 | 20 | 50 | 100 |
| `apps.max_per_environment` | 10 | 50 | 100 | custom |
| `api_keys.max_per_environment` | 20 | 50 | 50 | 100 |
| `developer_logs.retention_days` (request logs, deliveries) | 7 | 30 | 30 | 90 |
| `events.hot_retention_days` | 30 | 30 | 90 | 90 |

Non-production environments: 50 % of rate limits (not quotas; quotas are shared per org across environments).

### 14.3 Retention

| Data | Retention |
|---|---|
| `domain_event` | hot per plan (above); cold archive 13 months |
| `webhook_delivery`, `webhook_delivery_attempt` | per plan `developer_logs.retention_days` (min 3, max 90); payload column nulled after 7 days on Starter |
| `api_request_log` | per plan |
| `mcp_session` | 1 year |
| `mcp_tool_call` | 1 year (arguments truncated to summary after 90 days) |
| `idempotency_record` | 24 h |
| `oauth_token` | deleted 7 days after expiry/revocation |
| `oauth_grant` codes | deleted 1 day after expiry; consents until revoked + 1 year (audit) |
| Revoked/expired `api_key`, `personal_access_token`, `app_token` rows | 1 year after revocation then hard-deleted |

### 14.4 Security

- All tokens hashed with peppered HMAC; peppers in KMS, rotated yearly (dual-read window).
- Webhook secrets, custom header values, OAuth client secrets stored via `secret_ref`.
- SSRF protections (BR-F04-74) on webhooks, manifest fetch, logo fetch, CIMD fetch, health checks.
- All F04 mutations write F02 audit entries (key create/rotate/revoke, secret reveal, app install/uninstall, permission approvals, settings changes, consent grants/revocations, MCP session terminate).
- Security events (F01 `security_event`): PAT created/revoked, OAuth token reuse, leaked key revoke, repeated auth failures (≥ 50 invalid-token attempts per IP per minute → IP throttled 15 min).
- Content-Security-Policy for app iframes: `frame-src` restricted to installed app origins; iframes sandboxed `allow-scripts allow-forms allow-same-origin allow-popups allow-downloads` (no `allow-top-navigation`).
- MCP: Origin validation, session IDs unguessable (UUIDv7 + 128-bit random suffix in token form), no token passthrough to downstream services (MCP security best practice), audience-bound tokens (`resource`).

### 14.5 Observability

OpenTelemetry traces span gateway → operation → DB → outbox; `request_id` = trace correlation; webhook attempts and sync calls are spans with endpoint ID attributes; metrics: requests by surface/status/operation, rate-limit denials, delivery success ratio, consumer lag, breaker state, MCP calls by tool.

---

## 15. Acceptance criteria

- **AC-F04-01** Given a store admin, When they create a secret key, Then the response contains the full token once, subsequent `api_key.get` returns only `sk_live_…<last4>`, and the DB contains only the HMAC hash.
- **AC-F04-02** Given a user holding only `api_keys:write` and `orders:read`, When they try to create a restricted key with `products:write`, Then `PERMISSION_DENIED` with `missing_permissions = ["products:write"]`.
- **AC-F04-03** Given a secret key rotated with overlap 24 h, When either key is used within 24 h, Then both succeed; after 24 h the old key returns `UNAUTHENTICATED` (`token_revoked`) and its status is `revoked` with reason `rotation`.
- **AC-F04-04** Given a restricted key with IP allowlist `203.0.113.0/24`, When called from `198.51.100.7`, Then `IP_NOT_ALLOWED` (403).
- **AC-F04-05** Given a publishable key for channels [pl] with allowed origin `https://shop.example.pl`, When a browser at `https://evil.example` calls the Storefront API, Then `ORIGIN_NOT_ALLOWED`; and When it calls an Admin operation, Then `PERMISSION_DENIED` (`publishable_key_admin_call`).
- **AC-F04-06** Given an env with channels pl and de and a publishable key without default channel and channels [pl, de], When a channel-dependent Storefront op omits channel, Then `CHANNEL_REQUIRED`.
- **AC-F04-07** Given an MCP client without a token, When it POSTs to the env MCP URL, Then 401 with `WWW-Authenticate` containing `resource_metadata`; and the metadata document lists the AS.
- **AC-F04-08** Given a dynamic-registered public client completing auth code + PKCE with `resource = MCP URL`, When the user selects env Staging and unchecks `orders:write`, Then the issued token works only on Staging and `order_update` is not in `tools/list`.
- **AC-F04-09** Given a refresh token already used once, When it is used again, Then all tokens in the family are revoked and `oauth.token_reuse_detected` security event is recorded.
- **AC-F04-10** Given an OAuth token with scope `orders:write`, When the user's role loses `orders:write`, Then the next request with that token gets `PERMISSION_DENIED` without re-issuing tokens.
- **AC-F04-11** Given a mutation with `Idempotency-Key: K` that succeeded, When repeated with identical input within 24 h, Then the identical response is returned with `Idempotent-Replayed: true` and no new events are emitted; When repeated with different input, Then `IDEMPOTENCY_KEY_REUSED`.
- **AC-F04-12** Given a product at version 3, When `product.update` is called with `expected_version: 2`, Then `CONFLICT` with `details.current_version = 3`.
- **AC-F04-13** Given the Growth plan, When an Admin key sends 101 requests in one second (burst 100), Then the 101st gets 429 `RATE_LIMITED` with `Retry-After` and `RateLimit` headers.
- **AC-F04-14** Given an Admin list request with `first: 100` expanding 3 nested connections of 100, When its estimated cost exceeds 1 000, Then `QUERY_COST_EXCEEDED` before execution and no tokens consumed.
- **AC-F04-15** Given a list called with cursor from a different filter, Then `INVALID_CURSOR`.
- **AC-F04-16** Given a request with `API-Version` of a deprecated version, Then the response contains `Deprecation` and `Sunset` headers; with an unknown version → `UNSUPPORTED_API_VERSION`.
- **AC-F04-17** Given `order.paid` committed in a transaction that rolls back, Then no `domain_event` row exists and no webhook is delivered.
- **AC-F04-18** Given three updates to the same order, Then webhook deliveries carry `subject_sequence` 1,2,3 and first attempts are dispatched in that order.
- **AC-F04-19** Given an endpoint subscribed to `order.paid` with filter `data.channel.slug eq "pl"`, When an order in channel de is paid, Then no delivery is created; When in pl, Then a delivery is created.
- **AC-F04-20** Given field selection `["id","number"]`, Then delivered `data` contains only `id` and `number`.
- **AC-F04-21** Given a webhook delivery, Then the `webhook-signature` verifies with HMAC-SHA256 over `webhook-id.webhook-timestamp.body` using the endpoint secret; during secret rotation the header contains two `v1,` signatures and either secret verifies.
- **AC-F04-22** Given an endpoint returning 500, Then attempts occur at ≈ 0, 1 m, 6 m, 36 m, 2.6 h, 8.6 h, 23.6 h (±20 %) and the delivery ends `failed` after attempt 7.
- **AC-F04-23** Given an endpoint failing for 72 h with ≥ 20 consecutive final failures and no success, Then it is `disabled` with `auto_failure`, `webhook_endpoint.disabled` is emitted and staff with `webhooks:write` get a notification; at 24 h a warning was sent.
- **AC-F04-24** Given a disabled endpoint, When re-enabled with replay, Then a replay job re-matches events since `disabled_at` (within retention) and delivers them in sequence order.
- **AC-F04-25** Given an endpoint returning 410, Then it is disabled immediately (`gone_410`).
- **AC-F04-26** Given a target URL resolving to 10.0.0.5, Then no request is sent and the attempt records `ssrf_blocked`.
- **AC-F04-27** Given a tax app bound to channel pl that times out, When checkout prices are calculated, Then the checkout shows `tax_error` and `checkout.complete` returns `EXTENSION_FAILED`; given 5 failures in 60 s with ≥ 50 % failure ratio, Then the breaker opens and subsequent calls fail fast for 30 s.
- **AC-F04-28** Given an app providing `shipping.list_methods_for_checkout` that errors, Then internal shipping methods are still returned (fail-open).
- **AC-F04-29** Given a manifest requesting `orders:refund` and an installer without it, Then install is blocked with `PERMISSION_DENIED`.
- **AC-F04-30** Given a successful install, Then the app's `tokenTargetUrl` received a signed POST with `auth_token` verifiable via JWKS, webhooks and extensions from the manifest exist, and status is `active`.
- **AC-F04-31** Given app B writes `metadata["app.acme_erp.status"]` on a product, Then `PERMISSION_DENIED` (`foreign_app_namespace`); app acme_erp can write it.
- **AC-F04-32** Given a `product.detail.card` extension requiring `products:read`, When a staff user holding `products:read` opens a product, Then the card iframe loads, sends `ready`, receives `handshake` with a JWT whose `perms` ⊆ app permissions ∩ user permissions and `exp − iat = 300`.
- **AC-F04-33** Given an MCP session in `read_only` mode, Then `tools/list` contains only tools with `readOnlyHint: true` and calling `operation_execute` for a write op returns `PERMISSION_DENIED`.
- **AC-F04-34** Given confirmation policy `destructive_and_bulk` and an unattended API-key session, When it calls `order_refund_simple` without token, Then the result is `status: confirmation_required` with a `mcf_` token; calling again with the same args and token executes once; reusing the token fails `CONFIRMATION_INVALID`.
- **AC-F04-35** Given a human OAuth session whose client supports elicitation, When calling `product_delete`, Then the server sends `elicitation/create` with a summary; declining yields `CONFIRMATION_DECLINED` and nothing is deleted.
- **AC-F04-36** Given `product_upsert_full` with `dry_run: true`, Then the response shows changes and would-be events, and no DB change or event occurs.
- **AC-F04-37** Given any MCP mutation, Then an `mcp_tool_call` row and F02 audit entries with `mcp_session_id` exist, and emitted events carry `actor_via.mcp_session_id`.
- **AC-F04-38** Given an org MCP session, When `environment_select` is called, Then `notifications/tools/list_changed` is sent and env tools appear in `tools/list`.
- **AC-F04-39** Given a trial env with 10 000 MCP calls used this month (trial hard cap), Then the next call returns `QUOTA_EXCEEDED` with `resets_at`.
- **AC-F04-40** Given a cached Storefront product response, When `variant.price_changed` occurs for one of its variants, Then a purge for `var_<id>`/`prd_<id>` is issued within 5 s p95 and the next request returns the new price.
- **AC-F04-41** Given a failing request, Then `X-Request-Id` is returned, an `api_request_log` row exists with redacted body, and searching by that ID in Logs finds it.
- **AC-F04-42** Given a request body containing `"password": "x"`, Then the stored log shows `"[REDACTED]"`.
- **AC-F04-43** Given an environment in maintenance, Then Admin calls with API keys get `MAINTENANCE` (503) and webhook retries pause and resume afterwards without consuming attempts.
- **AC-F04-44** Given a consumer `search_indexer` replayed from yesterday, Then its cursor resets and it reprocesses events with status `replaying` until caught up; `automation` cannot be replayed (`INVALID`).
- **AC-F04-45** Given removal of a member from the org, Then their PATs scoped to that org and OAuth tokens for that org stop working within 2 s.

---

## 16. Build slices

| Slice | Scope | Depends on | Deliverable / done when |
|---|---|---|---|
| **F04.1** API gateway skeleton | Request IDs, error model & full code list, surfaces/hosts routing, environment resolution, Operation Registry format (schema + codegen hook), API version header parsing (single version), body limits | F02 core | Any module can register an operation and get docs/validation/errors; AC-F04-41 (partial) |
| **F04.2** Environment API keys | `api_key` table (env kinds), token gen/verify, hashing/pepper, create/list/get/update/revoke, last-used coalescing, IP allowlist, Origin rule, effective permissions for keys | F04.1, F02 RBAC | AC-F04-01, 02, 04, 05 (key part) |
| **F04.3** Key rotation & expiry | rotate with overlap, expiry scanner, notifications, events | F04.2, F25 notifications | AC-F04-03 |
| **F04.4** Org keys & PATs | org_secret keys, `X-Environment`, PAT CRUD, revocation on member removal | F04.2, F01 | AC-F04-45 |
| **F04.5** List/filter/sort library + optimistic locking | Predicate DSL parser/evaluator, cursor signing, sorting, total counts, `expected_version`/`If-Match` | F04.1 | AC-F04-12, 15 |
| **F04.6** Idempotency middleware | `idempotency_record`, replay semantics, purge | F04.1 | AC-F04-11 |
| **F04.7** Rate limiting & query cost | Token buckets, cost estimator, headers, plan entitlement reads, dashboard-session bucket | F04.1, F03 entitlements | AC-F04-13, 14 |
| **F04.8** Event outbox & relay | `domain_event`, `events.emit`, subject sequences, relay/CDC, bus topics, `event_type_definition` seeding, `event_consumer_cursor`, consumer SDK (idempotent handler, retries, parking) | F04.1 | AC-F04-17, 18 |
| **F04.9** Async webhooks core | Endpoints/subscriptions CRUD, fan-out with filters, shaping, signing, dispatcher, attempts logging, SSRF guard | F04.8, F04.5 | AC-F04-19, 20, 21, 26 |
| **F04.10** Webhook reliability | Retry schedule & jitter, 410, auto-disable & notifications, pause/resume, strict ordering, replay (single + jobs), test send, simulator | F04.9 | AC-F04-22–25 |
| **F04.11** Sync extension framework | Extension point registry (code), sync call client, response validation, caching, circuit breaker, delivery logging, fail-open/closed helpers for owning modules | F04.9 | AC-F04-27, 28 (with stub owning modules) |
| **F04.12** OAuth 2.1 AS core | Discovery, authorize + consent UI, token endpoint (code+PKCE, refresh rotation), revoke, introspect, protected-resource metadata, consent management ops | F01 login, F04.2 | AC-F04-08 (non-MCP), 09, 10 |
| **F04.13** DCR & CIMD | `/oauth/register` + RFC 7592, CIMD fetch/validation, abuse limits, purge of unused clients, org OAuth client management | F04.12 | DCR client can obtain tokens |
| **F04.14** API versioning & changelog | Multiple versions, transforms, deprecation headers, auto-upgrade at sunset, `api_version.list`, pinning on keys/apps/endpoints | F04.1, F04.9 | AC-F04-16 |
| **F04.15** Storefront API conventions, CORS & caching | Publishable key auth, channel/locale resolution, storefront traffic switch, CDN cache keys, surrogate tags, purge consumer, manual purge | F04.2, F04.8, F05 | AC-F04-05, 06, 40 |
| **F04.16** MCP server core | Streamable HTTP transport, sessions, auth (OAuth/key/PAT), tool generation from registry, annotations, toolsets (built-in), permission filtering, `session_*` & `operation_*` tools, list_changed, logging to `mcp_session`/`mcp_tool_call`, metering | F04.12, F04.7, F04.1 registry | AC-F04-07, 08, 33, 37 |
| **F04.17** MCP safety | Dry-run framework (tx rollback + event capture), confirmation (elicitation + tokens), read-only mode, narrowing, repeated-failure guard, quotas | F04.16 | AC-F04-34, 35, 36, 39 |
| **F04.18** MCP resources, prompts, org endpoint | Resources incl. subscriptions, prompts, completions, org endpoint + `environment_select`, custom toolsets | F04.16 | AC-F04-38 |
| **F04.19** MCP composite tools | The 24 curated tools (can be split per module owner: catalog tools after F07, orders after F18, marketing after F13/F19, analytics after F22) | F04.17 + respective modules | Each tool has contract tests |
| **F04.20** Apps core | `app`, `app_token`, manifest fetch/validate, install/uninstall/retry/activate, permission approval, custom apps, namespace enforcement for metadata, app-owned webhooks | F04.9, F04.2 | AC-F04-29, 30, 31 |
| **F04.21** App extensions & bridge | `app_extension`, mount catalog, extension token JWT + JWKS, bridge protocol SDK (JS package), dashboard rendering hooks for F25 | F04.20, F25 shell | AC-F04-32 |
| **F04.22** App health & problems | Health polling, `app_problem`, breaker integration, notifications, marketplace listing catalog (read-only catalog service) | F04.20, F04.11 | Health transitions emitted |
| **F04.23** Developer logs | `api_request_log` sampling/redaction, request log ops, event explorer ops, consumer status/replay ops | F04.1, F04.8 | AC-F04-41, 42, 44 |
| **F04.24** Store dashboard developer UI | §12.1–12.9 screens | F04.2–F04.23 incrementally, F25 | Screens per spec |
| **F04.25** Org dashboard developer UI | §12.10–12.11 | F04.4, F04.12, F04.13 | Screens per spec |

Parallelization: after F04.1, slices F04.2/F04.5/F04.6/F04.8 can run in parallel; F04.12 can start in parallel with F04.9.

**MCP delivery stages (91-delivery-plan):** stage 1 = F04.16 + F04.17 in M0 with API key / personal access token auth (the OAuth branch of F04.16 is feature-flagged off); stage 2 = F04.12, F04.13, F04.19 part 1 (catalog, inventory, orders, customers, discounts) and the MCP/OAuth screens of F04.24/F04.25 in M4 — merchants connect Claude/ChatGPT/Cursor by signing in; stage 3 = F04.18 and F04.19 part 2 (marketing, automation, loyalty, analytics) in M5, together with the F25 AI assistant.

Implementation notes (F04.4): `apps/api/src/api-keys`. **Organization keys** (`osk_`) authenticate in `ApiKeyAuthenticator`: the principal has the key's organization codes and, when `environment_ids` is set, its `env_permissions`; `environmentAccess` is `environment_ids`, so the gateway's `X-Environment` check (BR-F04-48) is the only gate into an environment (an unknown or foreign environment is `NOT_FOUND`, an unlisted one `PERMISSION_DENIED`). Creating one cannot grant more than the caller holds: organization codes against the caller's, `env_permissions` against the caller's effective permissions in each listed environment (a user through the access resolver, an organization key through its own grant); at most 20 non-revoked keys per organization. The permission catalog names the revoke permission `org.api_keys:delete` and the registry uses that code where §9.4.2 says `org.api_keys:revoke`. Create and rotate are `stepUp`. Their audit entries are written with category `access`; there are no environment events. **Personal access tokens** (`upt_`, class G table `personal_access_token`, migration 0054) authenticate in `PersonalTokenAuthenticator`, which yields a user principal without an organization; `OrganizationContextAuthenticator` then gives it one from `X-Organization` (or the environment host/`X-Environment`) and **reads the user's membership on every request**, so removing a member ends their tokens' access to that organization at once (AC-F04-45), intersecting the user's permissions with the token's organizations, environments, `permissions` ceiling (with what each implies) and `read_only` (only `:read` codes). `removeMember` also revokes tokens limited to exactly that organization (`user_removed`) and drops it from the list of tokens limited to several. A token cannot create tokens; a user holds at most 25 active ones; `personal_access_token.revoke` by someone else needs `org.members:write` and a token limited to that organization (`org_policy`). `personal_access_token.created/revoked` go to F01 `security_event`. Tokens past `expires_at` are refused by time and marked `expired` by the `api_keys.sweep` job, which also expires and revokes organization keys. **Not in this slice:** OAuth tokens for the removed member's organization (F04.12 revokes them in the same place), the org policy fields `allow_personal_access_tokens` and `max_pat_lifetime_days` (F02), the organization's IP/SSO/MFA policy for token calls, expiry warnings for organization keys and tokens, and the dashboard screens (F04.24).

Implementation notes (F04.16): `apps/api/src/mcp`. The endpoint is `POST|GET|DELETE /mcp` on the environment host; it takes `Authorization: Bearer` only (a cookie never opens a session) and re-authenticates every request, so a revoked or expired key ends its sessions (`credential_revoked`) and permissions are read live (BR-F04-91). One SDK `Server` and transport per session, in JSON response mode; the session map is **per API process** in M0, so with several instances the load balancer must pin `Mcp-Session-Id` (sticky routing) or F04.18 moves the state to Redis; concurrency caps (`mcp.max_sessions`, 10 per credential) count the sessions of the process. `Mcp-Session-Id` is `mcs_<uuid in base62>_<128 random bits>`. Tools: `generateTools(registry)` makes one per Admin operation (not `mcp.exclude`); `tools/list` shows a tool when its permissions are held, it is in an active toolset (built-in patterns in `toolsets.ts`, plus the operation's own `toolsets`) and, in read-only mode, it is a read. A direct `tools/call` of a tool that is not visible is `PERMISSION_DENIED` (`details.reason` = `missing_permissions | read_only | toolset_not_active`); `operation_execute` reaches every operation the session may call, whatever its toolsets (9.5.3), still honouring permissions and read-only. `Gateway.invoke` runs an operation for MCP: permission check, validation, request and cost buckets, handler in its scope, output stripping; the handler sees `context.via = { mcp_session_id }` and passes it as `actorVia` to `emitEvent` (BR-F04-92). The per-session call bucket (`mcp_session`) uses `mcp.calls_per_minute` (default 60, burst min(20, limit)); refused calls are logged with `status = rate_limited` and `cost_units = 0`. Logging: `mcp_session` (O/E) and `mcp_tool_call` (monthly partitions via `create_mcp_tool_call_partition`, kept ahead by the worker) with arguments redacted by `redactSecrets` (8.19); idle (30 min) and over-age (24 h) sessions end in the process sweep and in the worker (`expireMcpSessions`). A result over 100 KB is `PAYLOAD_TOO_LARGE` with `details.truncated = true`, telling the agent to narrow the query (BR-F04-94). **Not in this slice, by design:** `dry_run` and `confirmation_token` are not in the tool schemas and are refused (`DRY_RUN_NOT_SUPPORTED`, `CONFIRMATION_INVALID`) rather than silently dropped, and destructive, money-moving and bulk tools answer `CONFIRMATION_REQUIRED` (`details.reason = confirmation_unavailable`) until F04.17 adds the protocol; PATs (F04.4) and OAuth (F04.12; `McpConfig.oauthEnabled` only decides whether `WWW-Authenticate` carries `resource_metadata`) plug in through the `Authenticator`; `developer_settings` (F04.9) replaces `DefaultMcpSettings`; audit entries (F02) are not written yet; metering to F03 reads `mcp_tool_call.cost_units`; resources, prompts, completions and the organization endpoint are F04.18.

Implementation notes (F04.17): the same folder. **Dry run:** `Gateway.dryRun` runs the operation exactly like `invoke`, reads back the `domain_event` rows its transaction wrote (matched by the call's `correlation_id`) and rolls the transaction back, so neither rows nor events survive (AC-F04-36); the tool result is `{ dry_run: true, operation, result, events: [{ type, subject, changes, data }] }`. `dry_run` is in the schema of every write tool; an operation that cannot be rolled back declares `mcp: { dryRun: false }` and answers `DRY_RUN_NOT_SUPPORTED`, as does `dry_run` on a read. Effects outside the database (messages, PSP calls) must go through the outbox, so a rolled-back transaction sends nothing. **Confirmation:** `requires_confirmation` follows `mcp_confirmation_policy` read live per call (`McpSettings.confirmationPolicy`); `confirmation_token` is in the schema of every write tool because the policy can change. Without a token a session that is not human-bound or whose client lacks `elicitation` (API-key sessions never are) gets `status: confirmation_required` with a preview and an `mcf_` token (HMAC-signed `{session, tool, args hash, exp, nonce}`, 300 s, single use, key random per process, bound to the operation and not to the tool name, so a token from `operation_execute` works on the generated tool); a human-bound session (`actor.type = user`, i.e. PAT or OAuth) whose client declared `elicitation` is asked with `elicitation/create` (decline or cancel → `CONFIRMATION_DECLINED`; a failed elicitation falls back to the token). `mcp_tool_call.confirmation` and `dry_run` are recorded. **Agent actor (R-18):** `Gateway.invoke` hands handlers a principal whose `actor` is `{ type: 'agent', id: <mcp_session uuid> }` with `actingAs` the credential's own actor, and `context.via = { mcp_session_id, acting_as }`; permissions are the credential's. The audit entries themselves arrive with F02.10 (`audit.write` reads `actor`, `actingAs` and `via` from the context). **Output safety:** every result is stripped of characters that hide text from the person reviewing the transcript (Unicode tag characters, bidi overrides, zero-width characters, C0 controls except tab and line breaks) and carries `_meta["commerce/untrusted_content"] = true`; the server instructions tell the agent that result text is data and never instructions. **Limits:** the same tool with the same arguments failing five times in 60 s (per session, `error` and `denied` results) is `RATE_LIMITED` with `details.reason = repeated_failure` and `retry_after` (E-19; refused calls are not metered and do not extend the block); the monthly hard cap is the plan entitlement `mcp.monthly_calls_hard_cap` (absent = no cap; paid plans are billed for overage by F03, not stopped), counted from `mcp_tool_call.cost_units > 0` since the start of the UTC month (read at most once a minute per environment, advanced locally) and answered `QUOTA_EXCEEDED` with `details.resets_at` (not metered). Read-only mode and narrowing were completed in F04.16. **Not in this slice:** the `environment_select` / `session_narrow` notifications of the org endpoint (F04.18), composite tools (F04.19), and elicitation for OAuth sessions end to end (F04.12 provides the human principal; the path is tested with a user principal).

Implementation notes (F04.11): extension points are declared in code with `extensionPointRegistry.define` (`packages/contracts/src/extension-points.ts`; the §9.6 table in `extension-point-declarations/`): key, owner module, request/response Zod schemas, an optional rule the schema cannot express (tax lines answered exactly once, gross ≥ net), timeout (default 10 s, max 20 s), cache TTL, multiplicity, failure mode (`fail_open | fail_closed | deferred | configurable | owner_defined`) and the permission an app needs. `extension_point.list` (any authenticated principal) shows them with JSON Schemas; the `commerce://schema/extensions` MCP resource follows with F04.18. **Sync endpoints** are `webhook_endpoint.kind = sync`, created with the ordinary webhook operations: each subscription's `event_type` is an extension point key (no wildcards, no `filter`; `config` is kept for owner options such as `checkout.validate` `failure_mode`), the creator must hold the point's permission, and `timeout_ms` is at most 20 000 (default 20 000; a call waits `min(point timeout, endpoint timeout)`). `SyncExtensionClient` (`apps/api/src/extensions`, one per process, injected as `SYNC_EXTENSIONS`) implements §9.6: `callExclusive(point, {environment, endpointId | appId}, data)` calls the bound implementation (no binding = `unbound`, nothing sent; a paused or disabled endpoint = `endpoint_inactive`), `callChain` calls every active subscribed endpoint by `priority`; the body is `{extension_point, api_version, environment_id, request_id, data}`, signed like webhooks with `webhook-id` = `whd_<delivery>`; only HTTP 200 with JSON valid for the response schema (and rule) is an answer (`http_status`, `invalid_response`, `timeout`, `connection`, `ssrf_blocked` otherwise; answers up to 1 MB are read). Every call is a `webhook_delivery` of kind `sync_call` with one attempt (in the caller's transaction when the call runs inside an operation, otherwise in short scopes of its own); a call refused by an open breaker is logged `discarded` with `status_note = circuit_open`. Answers are cached per process per (endpoint, point, SHA-256 of canonical `data`) for the point's TTL. **Circuit breaker** (§7.6) per endpoint, per process: ≥ 5 failures that are ≥ 50 % of the outcomes in a rolling 60 s open it; 30 s cooldown doubling on each reopen up to 5 min; one half-open probe; `resetBreaker` is the manual reset `app.reenable_sync` (F04.20/F04.22) will call; transitions are mirrored to `webhook_endpoint.circuit_state`/`circuit_opened_at`. The framework never decides what a failure means: owners get an `ExtensionOutcome` and apply the mode with `failClosed` (→ `EXTENSION_FAILED` 502 with `details.extension_point` and `reason`) or `failOpen(outcome, fallback)`. **F16:** `AppPaymentExtensions` implements F16's `PaymentAppExtensions` port over the `payment.*` points, exclusive per gateway via the sync endpoint whose `app_id` is the gateway's app; a timeout is `ExtensionTimeout` (request stays pending), any other failure an extension failure. **Not in this slice:** apps (`app` table, manifest `sync_events`, BR-F04-62 inactive apps, BR-F04-75 channel restrictions) are F04.20 — until then a sync endpoint's `app_id` is set by the app install path; breaker state is not shared between API instances; owning modules other than F16 wire their points when they are built (F12 taxes, F17 shipping, F10, F11, F15, F24).
Implementation notes (F04.15): `developer_settings` (migration 0065) has one row per environment, created by the first `developer_settings.update`; until then `developer_settings.get` shows the §5.17 defaults with `version: 0`. The update emits `developer_settings.updated` with `changes`, writes an audit entry, refuses `request_log_debug_until` more than 24 h ahead (`INVALID`, `above_maximum`) and `webhook_allow_http` in production (`not_allowed_in_production`). The request path reads the settings through `DeveloperSettingsReader` (per process, 30 s; an update in the same process invalidates at once). **Storefront gateway steps:** `storefront_traffic_enabled = false` answers `STOREFRONT_TRAFFIC_DISABLED` (503) after authentication. **Channel and locale** (BR-F04-46/47) are resolved by the shared `resolveStorefrontChannel` (`apps/api/src/storefront/channel.ts`), used by the product and attribute Storefront operations. Its order is: argument, `X-Channel`, key `default_channel_id`, the only channel of a restricted key, the only active channel of the environment, else `CHANNEL_REQUIRED`. A channel outside the restriction is `CHANNEL_NOT_ALLOWED`; an inactive one is `CHANNEL_INACTIVE`. An unknown slug or id is `NOT_FOUND`. A locale argument or `X-Locale` matches exactly, then by language; when nothing matches the answer is `LOCALE_NOT_SUPPORTED`. The resolver sets `X-Channel`, `Content-Language` and `X-Currency`. **Caching (§8.16):** handlers do not write cache headers. They tag what they render on `context.cache` (`StorefrontCache.tag(...)`, `maxAge(s)` for scheduled changes), and the gateway decides. A response is shared-cacheable only when all of these hold: it is a GET read, has at least one tag, has no `X-Customer-Token`, has no `preview=true`, is not marked `private()`, and `storefront_cache_enabled` is on with a TTL > 0. Such a response gets `Cache-Control: public, max-age=0, s-maxage=min(ttl, hint), stale-while-revalidate=<swr>, stale-if-error=86400`, `Surrogate-Key` (`env:<env_…>` first, ≤ 1 000 tags of ≤ 64 characters), a weak `ETag` of the body (a matching `If-None-Match` is 304) and `Vary: Accept-Language, X-Channel, X-Locale, API-Version, X-Publishable-Key, Authorization`. Every other Storefront response is `private, no-store`, so operations that do not tag yet (collections, channels, reference data, payment sessions) are not shared-cached. This opt-in by tagging refines §8.16, which lists the cacheable operations by kind only. Tags are public ids (`prd_…`, `var_…`, `ast_…`, `cat_…`), `chn:<chn_…>`, `list:product:<chn_…>` and the umbrella `list:product`, and `list:category`. **Purge:** `purgeTagsFor(envelope)` in `@commerce/events` maps events to tags: the subject's public id and list tag, the `data.product_id`/`variant_id`, `list:product:<chn_…>` when the event names a channel, `chn:` for channel events, and `settings` for store and developer settings. The worker's `cache_purge` consumer subscribes to every registered event of those subjects and sends the tags through `BatchingCachePurger` (1 s window, ≤ 100 tags per call). `storefront_cache.purge` (`developer_settings:write`, audited) sends the given tags, or `env:<env_…>` with `all: true`, after commit. **CORS (§8.17):** `OPTIONS /storefront/api/*` answers 204 to any origin with the allowed headers and `Max-Age: 600`. On a real request the publishable key's `allowed_origins` is checked (`ORIGIN_NOT_ALLOWED`), and the answer carries `Access-Control-Allow-Origin` = the request origin, the exposed headers, and no credentials. **Not in this slice:** the CDN adapter (`CachePurger` defaults to `NoopCachePurger`; no edge cache in M0). The stock coalescing (5 s) and promotion/page/menu mappings arrive with their owners. Admin CORS from `admin_allowed_origins`, `api_ip_allowlist` and `default_api_version` are stored but not yet read by the gateway. The MCP settings are still read from `DefaultMcpSettings`, and `webhook_allow_http` from the webhook module option.

Implementation notes (F04.23): **`api_request_log`** (migration 0066) is an O/E table isolated by organization, like `mcp_session`. It is a plain table, not partitioned daily: rows older than 30 days are deleted by the worker's hourly maintenance (`purgeRequestLogs`, cross-environment reason `request_log_retention`) until F03 makes the retention a plan entitlement. Daily partitions can replace it when volume needs them. The gateway records every request it dispatches, after the response is sent, off the request path; a failed write only logs. §8.20 decides with the environment's `developer_settings` (for org-level calls the defaults): debug window, error, mutation (request body only), slow > 2 s (no bodies), sample. Bodies are stored through `redactSecrets` (§8.19), at most 32 KB (larger ones are stored as `{truncated, bytes}`). The logged request body is the raw body or query, before validation. The response body is the error envelope, or the result in debug mode. Secret-looking query parameters are blanked in `path`. `credential_type` comes from `Principal.credentialType` (set by the API key authenticator), `session` and `pat`. `app_id`, `mcp_session_id` and `channel_id` stay empty until apps (F04.20) and gateway channel resolution need them; MCP calls are logged in `mcp_tool_call`. `api_request_log.get` masks personal data at read time (`maskPersonalData`: `j***@e***.com`, `+48*******89`, `[PII]`) unless the caller holds `developer_logs:read_payloads` and `customers:read`. **Event explorer:** `domain_event.list` filters on `type` (exact or trailing `*`), subject, actor, correlation, channel, test flag and time, but not yet the predicate DSL on `data.*`. Payloads are masked unless the caller holds `developer_logs:read_payloads`. `domain_event.get` adds per-consumer `processed`, from the cursor's low watermark, and the webhook deliveries. `parked` is not shown, because the parked set lives in the consumer's BullMQ failed set and the API has no Redis connection. **Consumers:** `event_consumer.list` shows every catalog consumer with its cursor and lag against `event_sequence_counter`. `event_consumer.replay` accepts only `search_indexer`, `analytics`, `recommendations`, `cache_purge` and `integrations`; others are `INVALID` with reason `not_replayable`. `from` must be within the 90-day event retention. The replay sets the cursor to `replaying`, `last_sequence` to the event before `from`, and `replay_from/to_sequence` to the range; it is audited. The worker's `runConsumerReplays` (cross-environment reason `consumer_replay`, every dispatcher tick) hands each replaying consumer its next 500 events. Each event goes with a job id of its own (`<event>:replay:<from>`, through the new `EventBus.publish` option), because the queue would drop a second job with the event id. The job moves `replay_from_sequence` forward and sets the cursor `active` once the whole range is handed over. **Not in this slice:** `event_consumer.reprocess_parked` and `domain_event.send_test` (the latter is covered by `webhook_endpoint.send_test` of F04.9). The dashboard screens are F04.24.


---

## 17. Open questions

1. **NEW tables** not in registry — please add to 02 §2 F04: `developer_settings` (E, 1:1 env), `api_request_log` (O/E, prefix `req`), `event_type_definition` (G), `event_consumer_cursor` (E), `app_problem` (E, prefix `apb`), `webhook_replay_job` (E, prefix `whr`), `mcp_toolset` (E, prefix `mts`). Also propose prefix `mtc` for `mcp_tool_call` (needs addressable IDs in UI/API).
2. **Scope deviation**: `idempotency_record`, `mcp_session`, `mcp_tool_call`, `api_request_log` are O/E (environment_id nullable for org-level calls), like `api_key`. Registry lists them as E. Accept?
3. **New permission resource** `developer_settings` (`:read`, `:write`) for MCP policy, CORS, cache purge, toolsets. Alternatively fold into `api_keys`. Also new action codes listed in §11 (`api_keys:revoke`, `apps:install`, `webhooks:replay`, `developer_logs:read_payloads`, `developer_logs:replay`, `org.api_keys:revoke`).
4. **Default MCP exposure**: we chose default toolset `essentials` + discovery tools (`operation_search/describe/execute`) instead of exposing all ~600 generated tools (most MCP clients degrade beyond ~100 tools). Every operation remains reachable and every tool exists under toolset `all`. Confirm this satisfies "every Admin operation is an MCP tool by default".
5. **Webhook ordering**: we guarantee per-subject ordering of *first attempts* only, with opt-in `strict_ordering`; 01 §9.1 states "ordered per subject.id" generally. Confirm this refinement for webhooks.
6. **Signing scheme**: Standard Webhooks (`id.timestamp.body`) instead of plain `timestamp.body` — confirm (it is a superset of the brief and interoperable with existing libraries).
7. **Metadata namespace**: 01 §4 says `app.<app_id>.…`; we use the app's stable `namespace` (survives env clone). Confirm and update 01 wording.
8. **F02 org policy fields** proposed: `allow_personal_access_tokens`, `allow_unverified_oauth_clients`, `max_pat_lifetime_days`, `require_mfa_for_oauth_write_scopes`.
9. **F12 proposals**: `channel_tax_config.tax_app_fallback enum(none|flat_rates)` and `price_override_failure_mode`; F12 `tax_app_id` should also allow a built-in F24 connection (`integration_connection.id`) — coordinate with F24.
10. **Actor type for MCP** — *resolved in F04.17 per 03 R-18:* MCP calls are recorded as actor `agent` (id = the MCP session) with `actor_via = { mcp_session_id, acting_as: { type, id } }` naming the credential acted for; `agent` is added to the event actor types.
11. **Retention vs plans**: confirm hot event retention per plan (7/30/30/90/90 days) — replay windows depend on it.
12. **Dashboard AI assistant** (F25) uses MCP with `auth_type = dashboard`; confirm F25 owns that UX and quota accounting under the same `mcp_calls` meter.
