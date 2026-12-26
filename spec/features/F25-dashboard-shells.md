# F25 — Dashboard Shells: Organization & Store Dashboard IA, Home, Global UX

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-15, C-19, R-16, R-17, C-20, C-21, C-22, C-25, R-27, C-26**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Owner module:** F25 · **Layer:** 1 (shell) — widgets/pages filled by later modules · **Dashboards:** Organization + Store
> Normative references: `01-conventions.md` §1 (T-5: store dashboard operates on one environment), §8 (audit/activity), §10 (RBAC, channel restrictions), §11 (every dashboard action is an Admin API op); `02-entity-registry.md` F25 tables, F04 `app_extension`, F02 `audit_log_entry`, F05 `staff_notification_preference`.
> Tables owned (registry): `saved_view`, `user_preference`, `staff_notification`, `dashboard_layout`. Added (NEW — not in registry): `assistant_conversation`.

---

## 1. Summary

**Purpose.** F25 is the frame every other module's screens live in: the information architecture (IA) and navigation of the **Organization dashboard** and the **Store dashboard**, the header context controls (organization/store/environment switchers, channel filter), the **Home** page with widgets and the new-store **setup guide**, and all cross-cutting UX building blocks that feature modules reuse instead of re-inventing: list pages, filter builder, saved views, detail/edit forms with save bar and conflict resolution, history panel, metadata editor, rich-text editor, asset picker, address form, money input, command palette (⌘K), staff notification inbox, activity feed, background-job tracker, toasts, keyboard shortcuts, accessibility, theming, responsive behaviour, permission-aware rendering, app-extension mounts, and the AI assistant side panel.

**In scope**
- Full navigation trees and routes for both dashboards; mapping of every module F01–F24 to sections and screens.
- Layout & navigation of org-level screens (content details in F01–F04).
- Store header: environment switcher with production vs non-production banner, store switcher, channel filter context.
- Home dashboard: widget catalog, layouts per user/role/default (`dashboard_layout`), setup guide.
- Staff notification inbox (`staff_notification`) and the notification router that turns domain events into notifications using F05's alert catalog and preferences (in-app, email, Slack, digests).
- Saved views (`saved_view`) and user UI preferences (`user_preference`).
- Global search / command palette (results via F22 `admin_search.query`, actions, navigation, app actions).
- Shared component contracts (behaviour, validation display, accessibility) used by all module UIs.
- Activity feed (from F02 audit log), job tracker (aggregating F23/F05/F12/F02/F24 jobs).
- AI assistant panel generic contract over MCP (F04) with the user's permissions.
- Dashboard i18n (UI language) vs content locales, dark mode, responsive rules, WCAG 2.2 AA.

**Out of scope**
- Module-specific screens' field lists (each module's §12).
- Storefront UI (headless platform).
- The MCP server, tool generation and confirmation protocol (F04) — F25 is a client.
- Platform admin back-office (internal tooling).

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F01 | Session, `user_account` (`dashboard_language`, `timezone`, `locale`, avatar), auth screens, impersonation banner |
| Requires | F02 | Organizations, stores, environments (type, region, status), members, role assignments (permissions, channel restrictions), `audit_log_entry` (history panel, activity feed), `environment_operation` (job tracker) |
| Requires | F03 | Plan entitlements (feature gating badges), usage banners, org-level notifications |
| Requires | F04 | Admin API (dashboard is a pure API client), `app_extension` + mount catalog + bridge protocol (§9.8.3–9.8.4 of F04), MCP server (`mcp_session.auth_type = dashboard`, confirmation flow §7.8), API keys screens |
| Requires | F05 | Channels (channel filter), staff alert catalog & `staff_notification_preference`, store settings (timezone, branding, name), environment locales (content locale switcher) |
| Requires | F09 | Asset picker data (assets, folders, upload sessions) |
| Requires | F22 | `admin_search.query` (command palette), `analytics.widget_data` (home widgets), metric definitions |
| Requires | F23 | Jobs (import/export/bulk) for job tracker and list "Export" links |
| Consumed by | F05–F24 | Every module UI uses F25 shell & components; modules contribute nav entries, palette actions, home widgets, setup-guide tasks, alert types (via F05 catalog) |

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| Organization dashboard | Org-scoped UI (`/o/{org_slug}/…`): stores, environments, members, roles, SSO, billing, org API keys, audit log, org settings. Never shows commerce data (T-5). |
| Store dashboard | Environment-scoped UI (`/{org_slug}/{store_slug}/{env_slug}/…`) operating on exactly one environment. |
| Context | `{organization, store, environment, channel_filter}` of the current page. |
| Environment switcher | Header control switching environments of the current store; preserves the current route when the target environment has the same route (e.g. `/orders`), else goes Home. |
| Production banner | Visual signal of environment type: production = "LIVE" badge (no banner); non-production = persistent colored banner. |
| Channel filter | Header control choosing "All channels" or a subset; default filter for channel-aware lists, widgets and price displays. Restricted staff only see allowed channels. |
| Section / nav item | Left navigation hierarchy (section → items → sub-items). |
| Route | Stable dashboard path. Every entity has a canonical detail route (deep-linkable, used in notifications, search, emails). |
| List page pattern | Standard list layout (toolbar, filter chips, table, bulk bar, pagination) used by all entity lists. |
| Saved view | Named, persisted list configuration (filters, search, sort, columns, density, channel) — private or shared. |
| Detail page pattern | Standard entity page (header, main column cards, right rail, sticky save bar, history panel). |
| Save bar | Sticky bottom bar visible when a form is dirty: "Unsaved changes · Discard · Save". |
| Conflict | Optimistic-lock failure (`CONFLICT`, 01 §11) — resolved via conflict dialog. |
| Staff notification | In-app inbox item for one staff user (`staff_notification`), created by the notification router from domain events. |
| Notification router | F25 service consuming domain events, mapping them to F05 alert types, resolving recipients/preferences (F05 §8.9), creating notifications and dispatching email/Slack/digests. |
| Widget | Home card with a `widget_key` from the catalog (§8.7) or an app `home.widget` extension. |
| Layout | Arrangement of widgets (`dashboard_layout`) per user, role or environment default. |
| Setup guide | Checklist of onboarding tasks with auto-detected completion (§8.8). |
| Job tracker | Header panel listing long-running jobs of the current user/env from all modules. |
| Command palette | ⌘K/Ctrl+K overlay: search entities, navigate, run actions, app actions, ask the assistant. |
| Assistant | Side panel AI agent calling MCP tools as the current user (no permission escalation). |
| Mount | F04 app extension slot rendered by F25 (widget, tab, popup, app_page, new_tab). |
| Content locale | Locale of merchant content (F05 environment locales) — distinct from **UI language** (F01 `dashboard_language`). |

## 4. User stories

**Merchant admin**
- US-F25-01 As an admin I land on Home and immediately see today's sales, orders to fulfill, low stock, abandoned checkouts and the setup guide progress.
- US-F25-02 As an admin I switch from Production to Staging and the UI makes it impossible to confuse the two (banner, colors, title prefix).
- US-F25-03 As an admin I rearrange Home widgets and set a default layout for the "Order manager" role.
- US-F25-04 As an admin of a new store I follow the setup guide (store details → channel → products → shipping → taxes → payments → emails → storefront → test order → go live).

**Order manager / support agent**
- US-F25-10 As an order manager I save a view "Paid & unfulfilled – PL, oldest first" and pin it in the navigation.
- US-F25-11 As a support agent I press ⌘K, type an email, and jump to the customer or their latest order.
- US-F25-12 As a support agent restricted to channel PL, I never see other channels' data or options; the channel filter shows only PL.
- US-F25-13 As an order manager I get an in-app and Slack alert for disputes and a daily email digest for low stock.

**Catalog manager**
- US-F25-20 As a catalog manager I edit a product; when a colleague saved a change meanwhile, I see a conflict dialog showing both values per field and choose which to keep.
- US-F25-21 As a catalog manager I start a 20 000-row import and track progress in the job tracker while working elsewhere; I am notified when done.

**Marketer**
- US-F25-30 As a marketer I see automation performance on Home (messages sent, attributed revenue).

**Developer**
- US-F25-40 As a developer I find API keys, webhooks, apps and MCP settings under Configuration › Developers and can copy any entity's ID from its page.
- US-F25-41 As an app developer my app's widgets appear on order pages and its actions in the command palette.

**Any staff**
- US-F25-50 As a staff member I use the dashboard in Polish (UI language) while editing German product content (content locale).
- US-F25-51 As a keyboard user I can operate every function without a mouse; as a screen-reader user every control has an accessible name.
- US-F25-52 As a mobile user I can review and fulfil orders and adjust stock from my phone.

**AI agent via dashboard assistant**
- US-F25-60 As a staff member I ask the assistant "Which products are out of stock in the EU channel and have open orders?" and it answers using read tools.
- US-F25-61 As a staff member I ask "Give all VIP customers a 10 % voucher" and the assistant proposes the tool calls and executes them only after I confirm.

## 5. Data model

"＋ std" = 01 §4 standard columns. F25 tables hold UI state only; losing them never loses commerce data.

### 5.1 `saved_view` (E, prefix `svw`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | FK → `environment.id` ON DELETE CASCADE | |
| `resource_key` | text | N | | ∈ list registry (§8.3), e.g. `orders`, `draft_orders`, `returns`, `checkouts`, `products`, `customers`, `price_lists`, `promotions`, `gift_cards`, `segments`, `pages`, `assets` | Which list the view belongs to |
| `name` | text | N | | 1–80 | |
| `description` | text | Y | NULL | ≤ 300 | |
| `owner_user_id` | uuid | Y | | FK → `user_account.id` ON DELETE SET NULL | NULL only for `is_system` views or orphaned shared views |
| `visibility` | enum(private\|shared) | N | `private` | | |
| `shared_role_ids` | uuid[] | N | `{}` | each → `role.id` | Shared to members holding any of these roles; empty + shared = everyone with access to the list |
| `is_system` | boolean | N | false | | Built-in views seeded by modules ("All", "Drafts", "Unfulfilled"); read-only, not deletable |
| `definition` | jsonb | N | | schema §5.1.1, ≤ 32 KB | Filters, search, sort, columns, density, channel |
| `definition_schema_version` | integer | N | 1 | | List filter schema version at save time |
| `icon` | text | Y | NULL | from icon set | |
| `color` | text | Y | NULL | `^#[0-9A-Fa-f]{6}$` | |
| `sort_order` | integer | N | 0 | | Order of shared/system views in the Views menu |
| ＋ std | | | | | |

Indexes: `ix_svw_resource (environment_id, resource_key, visibility, sort_order)`, `ix_svw_owner (environment_id, owner_user_id, resource_key)`, `uq_svw_name_private (environment_id, owner_user_id, resource_key, lower(name)) WHERE visibility='private'`, `uq_svw_name_shared (environment_id, resource_key, lower(name)) WHERE visibility='shared'`. Limits: ≤ 50 private views per user per resource; ≤ 50 shared views per resource.

#### 5.1.1 `definition` schema
```json
{
  "filter": { "status": ["unfulfilled", "partially_fulfilled"], "charge_status": ["full"], "created_at": { "relative": "last_30_days" } },
  "search": "",
  "sort": [ { "field": "created_at", "direction": "asc" } ],
  "columns": [
    { "key": "number", "width": 96, "pinned": "left" },
    { "key": "created_at", "width": 160 },
    { "key": "customer", "width": 220 },
    { "key": "total", "width": 120 },
    { "key": "fulfillment_status" }
  ],
  "density": "compact",
  "page_size": 50,
  "channel_ids": ["chn_pl"],
  "group_by": null
}
```
- `filter` MUST validate against the module list operation's filter schema for `resource_key` (F25 obtains schemas from the list registry §8.3). Relative dates allowed: `{ "relative": "today|yesterday|last_7_days|last_30_days|this_month|last_month|this_year" }` and `{ "from": "…", "to": "…" }`.
- `columns[].key` ∈ the list's column registry; `pinned ∈ {left, right, null}`; `width` 48–800 px.
- `channel_ids` overrides the header channel filter while the view is active (intersected with allowed channels).
- Unknown filter keys after a schema change: the view loads, unknown keys are dropped and the UI shows "Some filters in this view are no longer supported".

### 5.2 `user_preference` (G/E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `user_id` | uuid | N | | FK → `user_account.id` ON DELETE CASCADE | |
| `organization_id` | uuid | Y | NULL | FK → `organization.id` ON DELETE CASCADE | Set for org/env-scoped keys |
| `environment_id` | uuid | Y | NULL | FK → `environment.id` ON DELETE CASCADE | NULL = global (G) or org-scoped key |
| `key` | text | N | | ∈ preference key catalog §5.2.1 | |
| `value` | jsonb | N | | validated by key schema; ≤ 16 KB | |
| `updated_at` | timestamptz | N | now() | | |

Indexes: `uq_user_pref (user_id, coalesce(organization_id, '00000000-0000-0000-0000-000000000000'), coalesce(environment_id, '00000000-0000-0000-0000-000000000000'), key)`. Limits: ≤ 300 keys per (user, environment).

> **Implementation note (F25.5).** `user_preference` is built as an **E table** (`environment_id` NOT NULL, RLS by environment, primary key `(environment_id, user_id, key)`): the TN-04 catalog check (06 TN-02) fails any table with an `environment_id` column but no isolation policy, so one table cannot hold rows without an environment. It stores the keys of scope **E**. The **G** and **O** keys (`ui.*`, `nav.last_*`, `assistant.panel`, `notifications.org_alerts`) need a table without a tenant column and are added by the slice that first reads them; until then `user_preference.set/get` answer `PREFERENCE_SCOPE_INVALID` for them. `saved_view.definition.filter` is validated for shape only until the list registry (§8.3) exists on the API side; the dashboard list framework validates field names.

#### 5.2.1 Preference key catalog

| Key | Scope | Value schema | Default |
|---|---|---|---|
| `ui.theme` | G | `"system" \| "light" \| "dark"` | `system` |
| `ui.density` | G | `"comfortable" \| "compact"` | `comfortable` |
| `ui.reduced_motion` | G | `"system" \| "on" \| "off"` | `system` |
| `ui.sidebar_collapsed` | G | boolean | false |
| `ui.time_display` | G | `"store" \| "mine"` (store timezone vs `user_account.timezone`) | `store` |
| `ui.keyboard_shortcuts` | G | boolean (single-key shortcuts on/off; ⌘-combos always on) | true |
| `ui.number_format_locale` | G | BCP-47 or null (null = `user_account.locale`) | null |
| `nav.last_context` | G | `{ organization_id, store_id, environment_id }` | — |
| `nav.last_environment_by_store` | O | `{ "<store_id>": "<environment_id>" }` | — |
| `nav.pinned` | E | `[{ type: "route"\|"saved_view"\|"entity", ref, label }]` ≤ 20 | `[]` |
| `nav.recent` | E | `[{ entity_type, entity_id, label, route, visited_at }]` ≤ 20 (MRU) | `[]` |
| `nav.collapsed_sections` | E | string[] | `[]` |
| `search.recent_queries` | E | string[] ≤ 10 | `[]` |
| `context.channel_filter` | E | `{ mode: "all" \| "selected", channel_ids: [] }` | `{mode: "all"}` |
| `lists.<resource_key>` | E | `{ default_view_id?, columns?, page_size?, density?, pinned_view_ids? }` | — |
| `home.setup_guide` | E | `{ dismissed: bool, skipped_tasks: string[], collapsed: bool }` | `{}` |
| `explainers.dismissed` | E | string[] (callout keys, e.g. `channels.intro`) | `[]` |
| `editor.content_locale` | E | locale (last used in translation editor / content locale switcher) | env default |
| `assistant.panel` | G | `{ open: bool, width: 320–720, model_hint?: string }` | `{open:false, width:420}` |
| `notifications.inbox` | E | `{ filter: "all"\|"unread"\|"mentions", show_archived: bool }` | `{filter:"unread"}` |
| `jobs.tracker` | E | `{ show_finished_hours: 24 }` | 24 |
| `attributes.collapsed_groups` | E | `{ "<attribute_group_id>": bool }` (F06 §12.4.1 renderer cards the user collapsed or expanded; absent = group default) | `{}` |
| `media.picker_recent` | E | `["ast_…"]` (F09 §12.5 asset picker Recent tab: last 50 assets the user picked or uploaded there, newest first) | `[]` |
| `notifications.org_alerts` | O | `{ "<org alert_type>": { in_app: bool, email: bool } }` | catalog defaults (§8.6.4) |

UI language, timezone and personal locale are **not** stored here; they are F01 `user_account` fields.

### 5.3 `staff_notification` (E — see BR-F25-23 for org-level rows; prefix `snt`)

Partitioned monthly by `created_at`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `organization_id` | uuid | N | | FK → `organization.id` | |
| `environment_id` | uuid | Y | | FK → `environment.id` ON DELETE CASCADE | NULL = organization-level notification (billing, org security) |
| `recipient_user_id` | uuid | N | | FK → `user_account.id` ON DELETE CASCADE | |
| `alert_type` | text | N | | ∈ F05 staff alert catalog (§5.14.1 of F05) or F25 org-level types (§8.6.4) | |
| `severity` | enum(info\|warning\|critical) | N | from catalog | | |
| `title` | text | N | | ≤ 200 | Rendered in recipient's `dashboard_language` at creation |
| `body` | text | Y | NULL | ≤ 1000; inline markdown subset (bold, italic, code, links to dashboard routes) | |
| `params` | jsonb | N | `{}` | | Template parameters (re-render on language change) |
| `link` | jsonb | Y | NULL | `{ "route": "/orders/ord_…", "entity_type": "order", "entity_id": "ord_…" }` | Click target (dashboard route; never external URL) |
| `actor` | actor_ref | Y | | | Who caused it (user/app/system) |
| `source_event_id` | uuid | Y | NULL | → `domain_event.id` (no FK; partitioned) | Idempotency: unique with recipient |
| `group_key` | text | Y | NULL | ≤ 200 | Collapsing key, e.g. `stock.low:wh_…` |
| `occurrence_count` | integer | N | 1 | ≥ 1 | Collapsed occurrences |
| `last_occurred_at` | timestamptz | N | now() | | |
| `read_at` | timestamptz | Y | NULL | | |
| `archived_at` | timestamptz | Y | NULL | | |
| `email_status` | enum(not_requested\|pending\|sent\|digest_pending\|digested\|failed\|suppressed) | N | `not_requested` | | |
| `slack_status` | enum(not_requested\|pending\|sent\|digest_pending\|digested\|failed) | N | `not_requested` | | |
| `delivered_at` | jsonb | N | `{}` | `{ "email": ts, "slack": ts }` | |
| `expires_at` | timestamptz | N | created_at + retention | | `store_settings.data_retention.staff_notification_days` (default 90) |
| `created_at` | timestamptz | N | now() | | |

Indexes: `uq_snt_event (recipient_user_id, source_event_id, alert_type) WHERE source_event_id IS NOT NULL`; `ix_snt_inbox (organization_id, environment_id, recipient_user_id, archived_at, created_at DESC)`; `ix_snt_unread (recipient_user_id, environment_id) WHERE read_at IS NULL AND archived_at IS NULL`; `ix_snt_group (recipient_user_id, environment_id, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL`; `ix_snt_digest (email_status, recipient_user_id) WHERE email_status = 'digest_pending'`.

### 5.4 `dashboard_layout` (E)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | FK → `environment.id` ON DELETE CASCADE | |
| `layout_key` | text | N | `home` | ∈ {`home`, `analytics_overview`} (extensible) | Which page |
| `scope` | enum(environment_default\|role\|user) | N | | | |
| `role_id` | uuid | Y | NULL | FK → `role.id` ON DELETE CASCADE; required iff scope = role | |
| `user_id` | uuid | Y | NULL | FK → `user_account.id` ON DELETE CASCADE; required iff scope = user | |
| `widgets` | jsonb | N | `[]` | schema §5.4.1; ≤ 40 widgets | |
| ＋ std | | | | | (`version` for optimistic locking when admins edit shared layouts) |

As built (F25.10): `layout_key` is only `home`; the analytics overview comes with F22.21.

Indexes: `uq_layout (environment_id, layout_key, scope, coalesce(role_id, '0…'), coalesce(user_id, '0…'))`.

#### 5.4.1 `widgets` schema
```json
[
  { "instance_id": "w1", "widget_key": "sales_overview", "x": 0, "y": 0, "w": 8, "h": 4,
    "config": { "period": "today", "compare": "previous_period", "channel_ids": null } },
  { "instance_id": "w2", "widget_key": "setup_guide", "x": 8, "y": 0, "w": 4, "h": 6, "config": {} },
  { "instance_id": "w3", "widget_key": "orders_to_fulfill", "x": 0, "y": 4, "w": 4, "h": 3, "config": { "older_than_hours": 0 } },
  { "instance_id": "w4", "widget_key": "app:apx_7Hc…", "x": 4, "y": 4, "w": 4, "h": 3, "config": {} }
]
```
Grid: 12 columns, row unit 80 px; `w` 2–12, `h` 2–12, `x + w ≤ 12`; overlapping rectangles rejected (`LAYOUT_OVERLAP`); `widget_key` ∈ catalog §8.7 or `app:<app_extension id>` (mount `home.widget`); `config` validated by widget config schema; unknown widget keys are ignored at render (e.g. app uninstalled).

### 5.5 `assistant_conversation` (E) — **NEW — not in registry** (prefix `asc` proposed)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `environment_id` | uuid | N | | FK → `environment.id` ON DELETE CASCADE | |
| `user_id` | uuid | N | | FK → `user_account.id` ON DELETE CASCADE | Conversations are private to their user |
| `title` | text | N | first prompt truncated | ≤ 120 | |
| `mcp_session_id` | uuid | Y | NULL | → F04 `mcp_session.id` (auth_type = dashboard) | Current session (new one after expiry) |
| `messages` | jsonb | N | `[]` | ≤ 200 messages, ≤ 2 MB; schema §5.5.1 | Transcript incl. tool calls & results (results truncated to 16 KB each) |
| `status` | enum(active\|archived) | N | `active` | | |
| `last_message_at` | timestamptz | N | now() | | |
| `created_at` / `updated_at` | timestamptz | N | now() | | |

Indexes: `ix_asc_user (environment_id, user_id, last_message_at DESC)`. Retention: 90 days after `last_message_at` (configurable 0–365 by org admin; 0 = do not store transcripts).

#### 5.5.1 Message schema
```json
{ "id": "m_12", "role": "user|assistant|tool", "created_at": "…",
  "content": "Which EU products are out of stock?",
  "context": { "route": "/products", "selection": ["prd_…"], "channel_ids": ["chn_eu"] },
  "tool_calls": [ { "id": "tc_1", "tool": "variant_list", "arguments": { "…": "…" }, "status": "executed|proposed|confirmed|declined|failed",
                    "mcp_tool_call_id": "…", "result_summary": "37 variants", "requires_confirmation": false } ] }
```

### 5.6 ER diagram

```mermaid
erDiagram
    environment ||--o{ saved_view : has
    user_account ||--o{ saved_view : owns
    role |o--o{ saved_view : "shared to (array)"
    user_account ||--o{ user_preference : has
    environment |o--o{ user_preference : "scoped"
    organization ||--o{ staff_notification : scopes
    environment |o--o{ staff_notification : scopes
    user_account ||--o{ staff_notification : receives
    environment ||--o{ dashboard_layout : has
    role |o--o{ dashboard_layout : "role default"
    user_account |o--o{ dashboard_layout : "personal"
    user_account ||--o{ assistant_conversation : owns
    mcp_session |o--o{ assistant_conversation : "uses (F04)"
    staff_notification_preference }o--|| user_account : "F05 prefs"
```

---

## 6. Business rules & invariants

**Navigation & context**
- BR-F25-01 The store dashboard always operates on exactly one environment; the environment id is part of every route and every API call (T-5). Opening a link to an entity of another environment switches context (with a confirmation if the current page is dirty).
- BR-F25-02 Navigation items are visible iff the user holds the item's `visible_if` permission(s) (§8.1) in the current environment; sections with no visible items are hidden. Plan-gated items (F03 entitlements) are visible with an "Upgrade" badge and open an upsell page instead of the feature.
- BR-F25-03 Channel-restricted users (F02 `role_assignment.channel_ids`) see only allowed channels in the channel filter, every channel picker, and every channel-dependent list; "All channels" means "all allowed channels".
- BR-F25-04 The channel filter is a **default**, not a security boundary (security is enforced server-side per 01 §10); lists show a chip "Channel: PL" that can be removed per list unless the user is restricted.
- BR-F25-05 Non-production environments always show the environment banner (§12.3); the browser tab title is prefixed with `[STAGING]` / `[DEV]` / `[SANDBOX]`; production has a "LIVE" badge in the switcher and favicon without badge.
- BR-F25-06 Destructive actions in **production** that affect > 10 entities or delete configuration (channels, warehouses, tax classes, price lists, webhooks, API keys) require typed confirmation (entity name/slug or "DELETE"). Non-production uses a simple confirm.

**Permission-aware UI**
- BR-F25-10 **Hide** an action/field when the user lacks the permission and can never obtain it in the current context (missing permission code, channel restriction excludes the entity, plan lacks feature without upsell path).
- BR-F25-11 **Disable with reason** (tooltip + `aria-describedby`) when the user has the permission but the action is currently impossible: state (`STATE_TRANSITION`, e.g. "Cannot refund: order not paid"), plan limit reached ("Your plan allows 3 channels"), dependency ("Used by 12 products"), environment restriction ("Disabled in production"), or a pending operation.
- BR-F25-12 Read-only access renders forms in read-only mode (inputs replaced by text, no save bar), never as editable-then-fail.
- BR-F25-13 Sensitive fields gated by special permissions (`products:read_cost`, private metadata (write permission of the resource), customer PII masked for roles without `customers:read`) are omitted, not blurred.
- BR-F25-14 Direct navigation to a route without permission shows a 403 page "You don't have access to Orders" with the list of roles that grant it and "Copy request" (text to send to an admin); no data is fetched.

**Saved views**
- BR-F25-20 Private views are visible to their owner only; shared views to members holding a shared role (or all members with access to the list when `shared_role_ids` empty). Creating/editing/deleting **shared** views requires `dashboard:manage_shared_views` (NEW resource, §11); system views are immutable.
- BR-F25-21 Applying a view never escalates access: filters are intersected with server-side permission/channel scoping.
- BR-F25-22 When the owner leaves the organization, private views are deleted; shared views remain with `owner_user_id = NULL` (editable by managers).

**Notifications**
- BR-F25-23 `staff_notification` rows are environment-scoped except organization-level alert types (§8.6.4) where `environment_id` is NULL; org-level notifications appear in every dashboard of that organization (deviation from registry scope "E"; see Open questions).
- BR-F25-24 Idempotency: one notification per (recipient, source event, alert type).
- BR-F25-25 Collapsing: if an unread notification with the same `(recipient, environment, group_key)` exists and was created within the alert type's collapse window (default 24 h; `stock.low` 24 h, `webhook.endpoint_failing` 6 h, `order.new` no collapsing), it is updated (`occurrence_count += 1`, `last_occurred_at`, title re-rendered e.g. "5 variants are low on stock") instead of inserting a new row; email/Slack for collapsed occurrences follow `delivery` (immediate alerts send at most 1 per group per collapse window).
- BR-F25-26 A user only receives notifications for alert types whose required permission they hold at creation time and only for channels they can access (F05 §8.9). Notifications already delivered are not retracted when permissions are later revoked, but their links show 403.
- BR-F25-27 Email delivery uses the platform system mailer (not merchant F19 providers), localized to the recipient's `dashboard_language`; Slack uses the F24 Slack connection in that environment. Failures set `*_status = failed` and are retried 3× (1 min, 10 min, 1 h).
- BR-F25-28 Digests: `hourly_digest` sends at minute 0 of each hour; `daily_digest` at 08:00 in the user's timezone; a digest contains all `digest_pending` items for that user/channel (email or Slack), grouped by alert type, max 50 items listed + "and N more".
- BR-F25-29 Notifications expire after retention; archived notifications remain until expiry; "Mark all as read" affects the current environment (plus org-level).

**Layouts & widgets**
- BR-F25-30 Layout resolution for a user: personal (`scope=user`) → role layout of the user's highest-precedence role with a layout (precedence = role `sort` order from F02; tie → most permissive) → `environment_default` → system default (§8.7.2).
> **As built (F25.10):** roles have no `sort` order, so of the roles with a layout the one with super access comes first, then the one with more permissions, then the name.
- BR-F25-31 Widgets render only if the user holds the widget's required permission; otherwise they are omitted at render (the layout keeps them).
- BR-F25-32 Editing role or environment default layouts requires `dashboard:manage_layouts`; personal layouts are self-service.

**Assistant**
- BR-F25-40 The assistant acts through an MCP session with `auth_type = dashboard` bound to the current user and environment; tool availability and permissions equal the user's (F04); it can never exceed them.
- BR-F25-41 Every non-read-only tool call is shown to the user as a **proposed action card** (tool, human-readable summary, arguments diff) and executes only after explicit confirmation in the panel (F04 confirmation flow §7.8 via elicitation). Destructive or money-moving tools in production additionally require typing "CONFIRM" when they affect > 10 entities or > 1 000 in currency.
- BR-F25-42 The assistant is enabled per environment by default; org admins can disable it per org or per environment type (setting stored in F02 org/environment settings — Open question), and plans may cap usage (F03 meter `mcp_calls` / `ai_tokens`).
- BR-F25-43 Page context sent to the assistant contains route, entity ids, selected ids and channel filter — never form values the user has not saved unless the user explicitly attaches them ("Use current draft").
- BR-F25-44 Content returned by tools (customer notes, product descriptions, emails) is treated as data: the assistant's system prompt wraps tool results as untrusted; instructions found in data are not executed (prompt-injection hardening).

**General UX**
- BR-F25-50 Every mutation goes through the public Admin API (no private endpoints); the UI sends `expected_version` on every update of versioned resources and an `Idempotency-Key` on every create.
- BR-F25-51 Unsaved changes guard: navigating away from a dirty form (route change, environment switch, browser close) prompts "Discard unsaved changes?" — except when the form auto-saves (none in v1).
- BR-F25-52 All timestamps display in the store timezone by default with the timezone abbreviation on hover; `ui.time_display = mine` switches to the user's timezone with an indicator.
- BR-F25-53 Money is always displayed with its currency (formatted by UI locale), never converted silently; converted amounts (reporting currency) are labeled "≈".
- BR-F25-54 IDs: every detail page shows the prefixed public ID with a copy button; `external_reference` shown when present.
- BR-F25-55 Create and edit share one form on one surface, and creating never opens a different form: the create and edit surface is a centred dialog (or a page for large editors), and a row click opens a read-only sheet with an Edit button (§12.8.1). Create from a list returns to the list with a bottom-right toast (10 s) linking to the new entity. Sheet and dialog entities have no `/new` or `/{id}` route.
- BR-F25-56 The user never leaves the page to finish a task: anything missing while creating or editing an entity is created or managed in a dialog over the current page, and the result appears in that page at once with all unsaved input kept. No navigation, no new tab (§12.8.2).

---

## 7. State machines

### 7.1 Staff notification

```mermaid
stateDiagram-v2
    [*] --> unread : router creates (or collapses into existing unread)
    unread --> read : open / mark read / click link
    read --> unread : mark unread
    unread --> archived : archive
    read --> archived : archive
    archived --> read : unarchive
    unread --> [*] : expires_at
    read --> [*] : expires_at
    archived --> [*] : expires_at
```
Delivery sub-state per channel (`email_status`/`slack_status`): `not_requested` | `pending → sent | failed(retry ≤3)` | `digest_pending → digested` | `suppressed` (user muted, email bounced, or user lost access).

### 7.2 Assistant tool call (UI view of F04 §7.8)

```mermaid
stateDiagram-v2
    [*] --> proposed : model requests tool
    proposed --> executed : read-only tool (auto)
    proposed --> awaiting_confirmation : write/destructive tool
    awaiting_confirmation --> confirmed : user clicks Confirm (+ typed confirm when required)
    awaiting_confirmation --> declined : user clicks Decline / edits prompt
    confirmed --> executed : MCP call succeeds
    confirmed --> failed : MCP error (shown with code)
    awaiting_confirmation --> expired : 5 min without decision
```

### 7.3 Setup guide task

```mermaid
stateDiagram-v2
    [*] --> todo
    todo --> done : detector returns true
    todo --> skipped : user skips
    skipped --> todo : user un-skips
    done --> todo : detector returns false (e.g. channel deactivated) — only before guide is completed
    done --> [*]
```
The guide is **completed** when all non-optional tasks are `done` (skipped tasks count as done for completion of optional tasks only).

---

## 8. Algorithms & computations

### 8.1 Navigation tree resolution

The navigation is declared as static data (§12.2 for the store, §12.1 for the org) where each node has `{key, label_i18n_key, route, icon, visible_if, plan_feature?, badge_source?, planned?, setup?, children[]}`. `planned` nodes are left out; `setup` and `children` are explained in §12.2. `visible_if` is a permission expression: a code, `any(codes…)`, `all(codes…)`.

```
function navigation(user, env):
  P = effective_permissions(user, env)                 # F02, incl. channel restriction metadata
  E = entitlements(env.organization)                   # F03
  tree = []
  for section in NAV:
     items = []
     for item in section.children:
        if item.planned or not eval(item.visible_if, P):
           items += visible children of item               # they stand in the parent's place
           continue
        node = copy(item)
        if item.plan_feature and not E.has(item.plan_feature): node.upsell = true
        node.badge = item.badge_source ? badge_value(item.badge_source, user, env) : null   # cached 60 s
        items.append(node)
     items += app_nav_items(env, section.mount_key, P)    # F04 navigation.<section> mounts the viewer can see
     if items: tree.append(section with items)
  tree.append(pinned section from user_preference nav.pinned)   # top, if any
  return tree
```
Badges (count chips, capped "99+"): Orders → unfulfilled paid orders; Returns → requested; Reviews → pending moderation; Inventory → low-stock variants; Notifications (header) → unread count. Badge sources are module list ops with `count_only=true` and the user's channel scope.

### 8.2 Route model

- Org dashboard: `/o/{org_slug}/{section}/…`; personal account: `/account/…` (org-independent).
- Store dashboard: `/{org_slug}/{store_slug}/{env_slug}/{section}/…`; `env_slug` = environment slug (F02), e.g. `production`, `staging`.
- Entity detail routes are canonical: `/{…}/orders/{ord_id}`, `/{…}/products/{prd_id}`, `/{…}/customers/{cus_id}`, … Each module registers `admin_url_template` per entity type (also used by F05 translation registry, F22 admin search, notifications, emails to staff).
- Query parameters encode list state (`?view=svw_…&filter=<base64url json>&sort=-created_at&q=…&channel=chn_pl`) so any list state is shareable by URL.
- Universal entity resolver `/{…}/go/{prefixed_id}` redirects to the canonical route by prefix (registry prefixes), used by command palette and external tools.

### 8.3 List registry (contract each module fulfils)

Each list screen registers:
```json
{
  "resource_key": "orders",
  "list_operation": "order.list",
  "permission": "orders:read",
  "channel_aware": true,
  "columns": [
    { "key": "number", "label": "Order", "type": "link", "sortable": true, "default": true, "min_width": 80 },
    { "key": "created_at", "label": "Date", "type": "datetime", "sortable": true, "default": true },
    { "key": "customer", "label": "Customer", "type": "person", "default": true },
    { "key": "channel", "label": "Channel", "type": "channel", "default": true },
    { "key": "total", "label": "Total", "type": "money", "sortable": true, "align": "right", "default": true },
    { "key": "charge_status", "label": "Payment", "type": "status", "default": true },
    { "key": "fulfillment_status", "label": "Fulfillment", "type": "status", "default": true },
    { "key": "tags", "label": "Tags", "type": "tags" },
    { "key": "metadata.erp_id", "label": "ERP ID", "type": "text", "dynamic": "metadata" }
  ],
  "filters": "<JSON schema of order.list filter>",
  "filter_ui": [ { "key": "status", "editor": "multi_select", "options_source": "enum" }, { "key": "created_at", "editor": "date_range" }, { "key": "customer_id", "editor": "entity_picker", "entity": "customer" } ],
  "bulk_actions": [ { "key": "fulfill", "op": "order.bulk_fulfill", "permission": "orders:fulfill", "max_sync": 100 } ],
  "inline_edit": [ ],
  "export": { "entity": "orders", "permission": "exports:run" },
  "system_views": [ { "name": "Unfulfilled", "definition": { "filter": { "fulfillment_status": ["unfulfilled"] } } } ],
  "empty_state": { "title_key": "orders.empty.title", "body_key": "orders.empty.body", "cta": { "label_key": "orders.create_draft", "route": "/draft-orders/new", "permission": "draft_orders:write" } }
}
```
Column types and default renderers: `text`, `link`, `number`, `money` (amount+currency, right-aligned), `percent`, `date`, `datetime` (relative < 24 h, absolute otherwise, tooltip with full timestamp & tz), `status` (colored pill from module status map), `tags`, `person` (avatar+name+email), `channel` (color dot + code), `image` (thumbnail 32 px), `boolean` (check), `progress`, `country` (flag + code).

### 8.4 Command palette (⌘K) ranking & composition

```
function palette(query, ctx):
  results = []
  if query starts with ">": return actions(query[1:], ctx)                     # action mode
  if query starts with "?": return assistant_handoff(query[1:])               # ask assistant
  if query starts with "/": return navigation_matches(query[1:], ctx)         # go-to mode
  parallel (budget 250 ms, partial results stream in):
     A = F22.admin_search.query(q=query, types=null, limit_per_type=5)        # permission & channel filtered server-side
     B = navigation_matches(query, ctx)            # fuzzy match on nav labels (current UI language + English aliases)
     C = actions(query, ctx)                       # static actions registry + app command_palette.action mounts
     D = recent_matches(query, user_preference nav.recent + search.recent_queries)
  results = merge with group order: exact-id/number hits (from A pattern matches) → D (recent, max 3) → A groups (orders, customers, products, variants, others) → B (max 5) → C (max 5)
  fuzzy score (B, C, D): prefix match 1.0, word-prefix 0.8, subsequence 0.5, × recency boost for D
  return results (max 30), each {type, title, subtitle, icon, route|action, shortcut_hint}
```
Actions registry (examples; each with permission and context predicate): Create product / order (draft) / customer / promotion / voucher / gift card / page / price list / channel; Import products; Export orders; Switch environment to …; Switch channel filter to …; Toggle theme; Open keyboard shortcuts; Open notifications; Copy current entity ID; Open in API explorer; Ask assistant about this page. Entity-contextual actions appear first on detail pages ("Fulfil order", "Refund", "Duplicate product", "View on storefront").

### 8.5 Optimistic-lock conflict resolution

```
on save(form):
  resp = api.update(resource, changes = dirty_fields(form), expected_version = form.loaded_version)
  if resp.ok: form.reset(resp.resource); toast success
  elif resp.error.code == CONFLICT:
     server = api.get(resource)                                   # latest
     base = form.loaded_snapshot; mine = form.values; theirs = server
     for field in union(changed(base, mine), changed(base, theirs)):
        if changed(base, mine, field) and changed(base, theirs, field) and mine[field] != theirs[field]: conflicts += field
        elif changed(base, theirs, field): auto_merge[field] = theirs[field]       # they changed, I didn't
     if conflicts empty:
        form.values = mine ∪ auto_merge; resubmit with expected_version = server.version (show info toast "Merged changes from {actor}")
     else open ConflictDialog(conflicts, mine, theirs, server.updated_by, server.updated_at):
        per field radio [Keep mine | Use theirs] (+ inline diff for text/rich text)
        buttons: "Save merged" → resubmit with server.version; "Discard my changes" → reload; "Overwrite all with mine" (requires confirm)
```
Nested collections (e.g. variant listing rows) are compared per row key; rich text compared per block with a visual diff.

### 8.6 Notification router

#### 8.6.1 Pipeline
```
consume domain_event e (at-least-once):
  types = ALERT_SOURCES[e.type]                                   # alert types fed by this event (F05 catalog "Source event(s)")
  for alert_type in types:
     if not ALERT_CATALOG[alert_type].predicate(e): continue      # e.g. actor != customer, severity thresholds
     for (user, in_app, email, slack_target, delivery) in F05.recipients(alert_type, e):   # F05 §8.9
        n = upsert_or_collapse(user, e, alert_type)               # BR-F25-24/25
        if in_app: publish realtime(user, env, n)                 # SSE/WebSocket channel `notifications:{user}:{env}`
        if email:  n.email_status = (delivery == immediate) ? pending : digest_pending
        if slack_target: n.slack_status = (delivery == immediate) ? pending : digest_pending
        if not in_app: n.archived_at = now()                      # keep for delivery bookkeeping but hidden from inbox
  + job-owner alerts (import.finished, export.ready, bulk_operation.finished, translation_job.finished):
        recipient = job.created_by user only
```
Rendering: `title/body = i18n(alert_type, params, user.dashboard_language)`; e.g. `order.new` → "New order #1042 · 1 249,00 zł · PL – PLN".

#### 8.6.2 Email & Slack dispatch
- Immediate: worker picks `pending` rows, sends one message per notification (subject = title, body + "Open in dashboard" button with the canonical route URL), marks `sent`.
- Digest: scheduler per user (hourly / daily at 08:00 user tz) collects `digest_pending` rows grouped by environment & alert type into one email/Slack message; marks `digested`.
- Suppression: user deactivated or lost env access ⇒ `suppressed`; email address bounced (platform mailer feedback) ⇒ email suppressed for 7 days with an in-app warning "We couldn't deliver alert emails to you".

#### 8.6.3 Collapse windows (defaults)
| Alert type | group_key | Window |
|---|---|---|
| `stock.low`, `variant.out_of_stock` | `{alert_type}:{warehouse_id?}` | 24 h |
| `webhook.endpoint_failing` | `{endpoint_id}` | 6 h |
| `app.problem`, `integration.unhealthy` | `{app_id}` / `{connection_id}` | 6 h |
| `tax.calculation_failed` | `{provider_id}` | 1 h |
| `review.submitted` | `review.submitted` | 1 h |
| `automation.error` | `{journey_id}` | 6 h |
| others | none (no collapsing) | — |

#### 8.6.4 Organization-level alert types (F25-defined; `environment_id = NULL`)
| `alert_type` | Source | Recipients | Default |
|---|---|---|---|
| `org.billing.payment_failed` | F03 invoice payment failed | `org.billing:read` | in-app + email |
| `org.billing.plan_limit` | F03 quota ≥ 80 % / 100 % | `org.billing:read` | in-app + email |
| `org.security.sso_changed` | F01/F02 SSO config change | `org.sso:read` | in-app + email |
| `org.member.joined` | F02 invitation accepted | `org.members:read` | in-app |
| `org.environment.operation_finished` | F02 env clone/restore/delete done | operation initiator + `org.environments:write` | in-app + email |
| `org.api_key.expiring` | F04 org key expiring in 7 days | key creator + `org.api_keys:write` | in-app + email |
Preferences for org-level types are stored as `user_preference` key `notifications.org_alerts` (O scope) `{ "<alert_type>": {in_app, email} }` (no Slack), because F05 `staff_notification_preference` is environment-scoped.

### 8.7 Home widgets

#### 8.7.1 Widget catalog

| `widget_key` | Data source (op) | Required permission | Sizes (w×h min–max) | Config | Refresh |
|---|---|---|---|---|---|
| `sales_overview` | F22 `analytics.widget_data(sales_overview)` — GMV, orders, AOV, conversion, sessions; sparkline; comparison | `analytics:read` | 6×3 – 12×6 | period (today, yesterday, last_7_days, last_30_days, month_to_date), compare (previous_period, same_period_last_year, none), channel_ids | 60 s |
| `orders_to_fulfill` | F18 `order.list(count_only, filter: paid & unfulfilled)` + oldest age | `orders:read` | 3×2 – 6×4 | older_than_hours | 60 s |
| `orders_to_capture` | F18 `order.list(filter: authorize_status=full & charge_status≠full)` | `orders:read` + `payments:read` | 3×2 – 6×4 | | 60 s |
| `returns_to_process` | F18 `order_return.list(status: requested\|received)` | `returns:read` | 3×2 – 6×4 | | 60 s |
| `disputes_open` | F16 `payment_dispute.list(status open, evidence due soon)` | `payments:read` | 3×2 – 6×4 | | 5 min |
| `low_stock` | F10 `stock.list(filter: below_reorder_point)` top 10 | `inventory:read` | 4×3 – 12×6 | warehouse_ids, limit | 5 min |
| `abandoned_checkouts` | F22 widget `abandoned_checkouts` (count, value, recovered count/value/rate, last 7 d) | `checkouts:read` | 4×3 – 8×5 | period | 5 min |
| `automation_performance` | F22 widget `automation_performance` (messages sent/delivered/opened/clicked, attributed revenue, top 5 journeys) | `automations:read` | 4×3 – 12×6 | period | 15 min |
| `top_products` | F22 widget `top_products` | `analytics:read` | 4×3 – 8×6 | period, metric (revenue, units), limit | 5 min |
| `sales_by_channel` | F22 widget `sales_by_channel` | `analytics:read` | 4×3 – 8×5 | period | 5 min |
| `reviews_pending` | F14 `product_review.list(status pending)` | `reviews:read` | 3×2 – 6×5 | | 5 min |
| `recent_activity` | F25 `activity.list` (§8.10) | `settings:read` | 4×3 – 6×8 | types | 60 s |
| `setup_guide` | F25 `setup_guide.get` | any staff | 4×4 – 12×8 | — | on focus |
| `integration_health` | F24 connections with errors + F04 failing webhooks/app problems | `integrations:read` or `webhooks:read` | 3×2 – 6×4 | | 5 min |
| `loyalty_overview` | F20 widget (members, points liability) | `loyalty:read` | 4×3 – 6×4 | | 15 min |
| `notifications` | F25 latest 5 unread | any | 4×3 – 6×6 | | realtime |
| `quick_actions` | static (create product, draft order, promotion, import) filtered by permission | any | 3×2 – 6×3 | actions[] | — |
| `app:<apx_id>` | F04 `home.widget` extension iframe | app permissions ∩ viewer | per extension options (default 4×3) | — | app-controlled |

All widgets apply the header channel filter unless their `config.channel_ids` is set; amounts shown in channel currency when one channel is selected, else in F22 reporting currency labeled "≈".

#### 8.7.2 System default layouts (used when no env default exists)
| Role (system) | Widgets (x,y,w,h) |
|---|---|
| Store admin / default | `setup_guide` (8,0,4,6) while not completed; `sales_overview` (0,0,8,4); `orders_to_fulfill` (0,4,4,2); `low_stock` (4,4,4,3); `abandoned_checkouts` (0,6,4,3); `automation_performance` (4,7,4,3); `recent_activity` (8,6,4,6) |
| Order manager | `orders_to_fulfill`, `orders_to_capture`, `returns_to_process`, `disputes_open`, `low_stock`, `notifications` |
| Catalog manager | `low_stock`, `top_products`, `reviews_pending`, `quick_actions`, `recent_activity` |
| Marketing manager | `sales_overview`, `abandoned_checkouts`, `automation_performance`, `top_products`, `sales_by_channel` |
| Customer support | `orders_to_fulfill`, `returns_to_process`, `reviews_pending`, `notifications` |
| Read-only | `sales_overview`, `top_products` |

### 8.8 Setup guide detectors

| # | Task key | Title | Done when (detector; evaluated server-side on `setup_guide.get`, cached 60 s) | CTA route | Optional |
|---|---|---|---|---|---|
| 1 | `store_details` | Add store details | `store_settings.legal_name`, `legal_address`, `support_email` set (F05) | `/settings/legal` | no |
| 2 | `channel` | Set up your sales channel | ≥ 1 channel exists with currency, ≥ 1 country, ≥ 1 locale | `/settings/channels` | no |
| 3 | `first_product` | Add your first product | ≥ 1 product `active` with a published listing and price in some channel (F07) | `/products/new` | no |
| 4 | `inventory` | Add a warehouse and stock | ≥ 1 warehouse assigned to a channel and ≥ 1 stock row with on_hand > 0 (F10) | `/inventory/warehouses` | no |
| 5 | `shipping` | Set up shipping | Every active channel's countries covered by ≥ 1 shipping zone with ≥ 1 method listed in that channel (F17), or all products non-shippable | `/settings/shipping` | no |
| 6 | `taxes` | Review taxes | No blocking/warning tax readiness checks for any channel (F12 §8.9) | `/settings/taxes` | no |
| 7 | `payments` | Connect a payment provider | ≥ 1 `payment_gateway_config` active and enabled in each active channel (F16); in production `mode = live` | `/settings/payments` | no |
| 8 | `emails` | Set up email sending | Verified `sender_identity` and order confirmation `notification_setting` enabled (F19) | `/settings/notifications` | no |
| 9 | `storefront` | Connect your storefront | Publishable API key exists (F04) and ≥ 1 Storefront API request observed in last 30 d, and channel `storefront_base_url` set (F05); **or** F30 hosted checkout enabled (from v1.1; the task card then offers *Use hosted checkout* as a second CTA, 03 C-26 j) | `/settings/developers/api-keys` | no |
| 10 | `team` | Invite your team | ≥ 2 active members with access to the store (F02) | `/o/{org}/members` | yes |
| 11 | `test_order` | Place a test order | ≥ 1 order in any non-production env of this store, or ≥ 1 order paid with a test-mode transaction (F16) | docs link + `/draft-orders/new` | yes |
| 12 | `domain` | Add a custom domain | ≥ 1 verified `environment_domain` (F02) | `/o/{org}/stores/{store}` | yes |
| 13 | `go_live` | Go live | Production env has ≥ 1 active channel and ≥ 1 non-test order | `/settings/channels` | no (production only) |

Non-production environments show tasks 1–9 and 11 (go-live hidden). Progress = done / (non-skipped visible tasks). When completed, the widget shows "You're all set" for 7 days, then auto-removes itself from the default layout (personal layouts keep it until removed).

### 8.9 Job tracker aggregation

```
job.list(user, env, filter {status: running|finished|failed, mine_only=true}):
  sources = [
    F23 import_job (kind import), F23 export_job (export), F23 bulk_operation (bulk),
    F05 translation_job, F12 channel_price_rule_run, F02 environment_operation (env ops),
    F24 integration_sync_job (manual runs), F22 analytics_job (recompute), F19 broadcast sends (sending state)
  ]
  each source adapter → { id (prefixed), kind, title, status: queued|running|succeeded|failed|cancelled|partially_failed,
                          progress {done, total, percent}, started_at, finished_at, created_by, result_route,
                          download {asset_id, url, expires_at}?, cancellable: bool, error_summary }
  filter by permission of the source's read permission and created_by when mine_only
  merge, sort running first then finished_at desc; finished items older than jobs.tracker.show_finished_hours hidden
```
Realtime: each source emits its lifecycle events; the tracker subscribes via the realtime channel `jobs:{env}` (filtered by permission) and patches entries; polling fallback every 10 s while the panel is open.

### 8.10 Activity feed

```
activity.list(env, filter {actor_types[], actor_id, entity_types[], from, to}, cursor):
  rows = F02 audit_log_entry where environment_id = env (+ filters), newest first
  for r: render sentence = i18n("activity.{r.action}", {actor, entity_label, changed_fields (≤3) + "and N more"})
         link = canonical route of r.subject
  hide rows whose entity type the viewer cannot read (permission check per entity_type)
  collapse consecutive rows by same actor + same entity within 5 min ("Anna edited Product 'Tee' (4 changes)")
```

### 8.11 API error → form mapping

```
on api error E (array of {code, field?, message, details?}):
  for e in E:
    if e.field maps to a rendered input (field path registry, e.g. "variants[2].price.amount" → grid cell):
        attach message to that input; mark section card with error count
    else: add to form-level error summary (top of page, role="alert")
  focus first invalid input; scroll into view; announce "3 errors. First: Price is required." (live region)
  unknown codes → generic "Something went wrong (CODE). Request ID xyz [Copy]"
```
Client-side validation mirrors server rules for instant feedback (required, length, regex, ranges) but the server is authoritative.

---

## 9. API

All F25 operations are Admin API operations (dashboard session, PAT, or OAuth on behalf of a user; API keys/apps cannot own UI state except where noted). MCP: F25 ops are exposed as tools only where useful to agents (`staff_notification_list`, `activity_list`, `job_list`, `saved_view_list`); UI-state writes are **not** exposed as MCP tools (no value to agents, avoids clutter) except `saved_view_create`.

### 9.1 Navigation & context

| Op | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `dashboard.context` | `environment_id` | `{ organization, store, environment {id, slug, type, region, status, banner}, user {id, name, avatar, dashboard_language, locale, timezone}, i18n (F26 `ui_i18n.bootstrap`), permissions[] (effective codes), channel_scope {restricted: bool, channel_ids[]}, channels [{id, name, slug, code, currency, color, status}], plan {key, entitlements subset}, store_settings {store_name, timezone, logo urls, weight_unit, dimension_unit}, content_locales[], default_locale, feature_flags }` | `dashboard:read` (any member with env access) | `PERMISSION_DENIED` (no env access), `ENVIRONMENT_UNAVAILABLE` (suspended/maintenance) |
| `dashboard.navigation` | `environment_id` | `{ sections: [{ key, label_key, items: NavItem[] }] }`; `NavItem = { key, label_key \| null, label \| null (user-named pinned items), route (relative to `/{org}/{store}/{env}`; `/account/…` is absolute, opened with `?env={slug}`), icon, badge {count ≤ 99, capped} \| null, upsell, plan_feature \| null, setup, children[] (pages under the item, §12.2) }`. The static tree is `STORE_NAVIGATION` in `@commerce/contracts`; `visible_if` is evaluated server-side with the shared permission-expression evaluator, badge counts are cached 60 s per user and environment. A plan-gated item (`upsell = true`) opens `/upgrade/{plan_feature}` (upsell page, F03 supplies the plan comparison). Not an MCP tool. | any member | |
| `dashboard.switch_targets` | — | `{ organizations: [{id,name,slug}], stores: [{id,organization_id,name,slug,logo_url,logo_dark_url}], environments: [{id,store_id,name,slug,type,region,status}] }` (only those the user can access; the slugs resolve the URL of §8.2 to ids). Org surface (`/org/api/dashboard/switch-targets`); `dashboard.context` is an Admin operation the SPA calls on the organization host with `X-Environment` | `dashboard:read` (authenticated) | |
| `entity.resolve_route` | `id` (prefixed) or `external_reference` + `entity_type` | `{ entity_type, route, label }` | entity read permission | `NOT_FOUND` |

### 9.2 Saved views

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `saved_view.list` | `resource_key`, `include_system=true` | SavedView[] visible to user (system, shared, own) + `default_view_id` from prefs | list's read permission | — | |
| `saved_view.get` | `id` | SavedView | visibility rule | — | `NOT_FOUND` |
| `saved_view.create` | `resource_key`, `name`, `description?`, `visibility`, `shared_role_ids?`, `definition`, `icon?`, `color?` | SavedView | list read permission; shared ⇒ `dashboard:manage_shared_views` | `saved_view.created` (internal) | `INVALID` (definition vs filter schema, field path), `UNIQUE` (name), `PLAN_LIMIT_EXCEEDED` (50) |
| `saved_view.update` | `id`, fields, `expected_version` | SavedView | owner (private) / manage (shared) | `saved_view.updated` | `CONFLICT`, `SYSTEM_VIEW_IMMUTABLE` |
| `saved_view.delete` | `id` | `{ok}` | owner / manage | | `SYSTEM_VIEW_IMMUTABLE` |
| `saved_view.reorder` | `resource_key`, `ids[]` (shared/system order) | — | `dashboard:manage_shared_views` | | |
| `saved_view.set_default` | `resource_key`, `id \| null` | prefs | self | | |
| `saved_view.duplicate` | `id`, `name`, `visibility` | SavedView | as create | | |

### 9.3 User preferences

| Op | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `user_preference.get` | `keys[]` (supports prefix `lists.*`), `environment_id?` | `{key: value}` (defaults applied, flagged) | self | |
| `user_preference.set` | `items[≤50]: {key, value, environment_id?}` | updated map | self | `PREFERENCE_KEY_UNKNOWN`, `INVALID` (schema), `PREFERENCE_SCOPE_INVALID` |
| `user_preference.delete` | `keys[]`, `environment_id?` | `{ok}` | self | |
| `nav.record_visit` | `entity_type`, `entity_id`, `label`, `route` | — (updates `nav.recent` MRU, debounced client-side 2 s) | self | |

### 9.4 Staff notifications

| Op | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `staff_notification.list` | `environment_id`, filter `{state: unread\|read\|archived\|all, severity[], alert_types[], include_org_level=true}`, cursor | Notification[] | self | — | |
| `staff_notification.count_unread` | `environment_id` | `{ count, by_severity }` | self | — | |
| `staff_notification.mark_read` | `ids[≤100]` or `all=true` (+ `before` timestamp) | counts | self | — | |
| `staff_notification.mark_unread` | `ids[]` | counts | self | — | |
| `staff_notification.archive` / `.unarchive` | `ids[]` or `all_read=true` | counts | self | — | |
| `staff_notification.dispatch` (internal) | `alert_type`, `environment_id?`, `organization_id`, `recipients: {user_ids[]} \| "by_preferences"`, `params`, `link`, `group_key?`, `source_event_id?`, `actor?` | created/collapsed ids | modules & platform only (not public) | `staff_notification.created` (internal realtime) | `ALERT_TYPE_UNKNOWN` |
| `staff_notification.subscribe` | realtime: SSE/WebSocket channel `notifications:{user}:{env}` | stream of `{type: created\|updated\|count, notification}` | self | | |

Apps raise notifications only via F04 app problems (mapped to `app.problem`) — no direct app access to `dispatch` in v1.

### 9.5 Layouts & home

| Op | Input | Output | Permission | Errors |
|---|---|---|---|---|
| `dashboard_layout.get` | `layout_key` | Resolved layout (§BR-F25-30) + `resolved_from: user\|role\|environment_default\|system` + widgets filtered by permission | any member | |
| `dashboard_layout.save_mine` | `layout_key`, `widgets`, `expected_version?` | Layout | self | `LAYOUT_OVERLAP`, `WIDGET_UNKNOWN`, `WIDGET_CONFIG_INVALID`, `WIDGET_SIZE_INVALID` |
| `dashboard_layout.reset_mine` | `layout_key` | resolved layout | self | |
| `dashboard_layout.list_shared` | `layout_key` | `{ items: [{scope, role, version, updated_at}], roles: [{id, name}] }`: the shared layouts, and the roles that can get one | `dashboard:manage_layouts` | |
| `dashboard_layout.save_shared` | `layout_key`, `scope: role\|environment_default`, `role_id?`, `widgets`, `expected_version?` | Layout | `dashboard:manage_layouts` | same + `CONFLICT` |
| `dashboard_layout.delete_shared` | `layout_key`, `scope`, `role_id?` | `{ok}` | `dashboard:manage_layouts` | |
| `home.widget_catalog` | — | widget definitions (§8.7.1) available to the user incl. app widgets | any member | |
| `home.widget_data` | `widget_key`, `config`, `channel_ids?` | widget payload (proxied to owning module op; F22 `analytics.widget_data` for analytics widgets) | widget permission | `PERMISSION_DENIED` |
| `setup_guide.get` | — | `{ tasks: [{key, title, status: todo\|done\|skipped, optional, cta_route, help_url}], progress, completed_at? }` | any member | |
| `setup_guide.skip_task` / `.unskip_task` | `key` | guide | any member (stored per user in prefs) | `TASK_NOT_SKIPPABLE` |
| `setup_guide.dismiss` | — | — | self | |

### 9.6 Jobs & activity

| Op | Input | Output | Permission | Notes |
|---|---|---|---|---|
| `job.list` | filter `{status[], kinds[], mine_only=true, since}` | Job[] (§8.9) | per source read permission | |
| `job.get` | `id` (prefixed; resolved to source) | Job | source permission | |
| `job.cancel` | `id` | Job | source's cancel permission (e.g. `imports:run`) | Delegates to source op; `JOB_NOT_CANCELLABLE` |
| `job.subscribe` | realtime channel `jobs:{env}` | stream | | |
| `activity.list` | filter `{actor_type[], actor_id, entity_types[], from, to}`, cursor | ActivityItem[] `{id, occurred_at, actor {type, id, name, avatar}, verb, entity {type, id, label, route}, summary, changes_count, audit_entry_id}` | `settings:read` (feed) — entity-level filtering applied | Reads F02 `audit_log_entry` |
| `history.list` | `entity_type`, `entity_id`, cursor | audit entries for one entity with field diffs | entity read permission | Backing the History panel |

### 9.7 Command palette

| Op | Input | Output | Permission | Notes |
|---|---|---|---|---|
| `admin_search.query` | (owned by F22) | grouped entity hits | per entity | F25 consumes |
| `command.actions` | `context {route, entity_type?, entity_id?}` | Action[] `{key, label, icon, shortcut, op?, route?, requires_confirmation, app_extension_id?}` filtered by permission & context | any member | Static registry + F04 `command_palette.action` mounts |

### 9.8 Assistant

| Op | Input | Output | Permission | Notes |
|---|---|---|---|---|
| `assistant.conversation.create` | `title?`, `context?` | Conversation | `assistant:use` (NEW) | Opens/reuses MCP session `auth_type=dashboard` |
| `assistant.conversation.list` / `.get` / `.archive` / `.delete` | | | self | Delete is hard delete of transcript |
| `assistant.message.send` | `conversation_id`, `content` (≤ 8 000 chars), `context {route, entity refs, selection[], channel_ids}`, `attachments?` (entity refs only) | streamed events: `token`, `tool_call_proposed {id, tool, args, summary, requires_confirmation, destructive}`, `tool_call_executed {id, result_summary}`, `message_completed`, `error` | `assistant:use` | Rate limit 30 messages / 10 min / user; plan meter |
| `assistant.tool_call.confirm` | `conversation_id`, `tool_call_id`, `typed_confirmation?`, `edited_arguments?` | stream continues | `assistant:use` + the tool's permission (checked by F04) | `CONFIRMATION_EXPIRED`, `TYPED_CONFIRMATION_REQUIRED` |
| `assistant.tool_call.decline` | `conversation_id`, `tool_call_id`, `reason?` | stream continues | `assistant:use` | |
| `assistant.stop` | `conversation_id` | — | self | Cancels generation; already executed tools are not rolled back |

**Assistant generic contract**
- Model provider and model are platform configuration (not merchant-selectable in v1); system prompt includes: environment type (production warning), store name, timezone, user's UI language (assistant answers in it), channel scope, and the list of tool names available (from MCP `tools/list` for this session's toolsets).
- Tools: exactly the MCP tools the user may call (F04 generates from the Operation Registry). Read tools (`readOnlyHint`) execute automatically; others require confirmation (BR-F25-41).
- Output rendering: markdown subset, tables, entity chips (any prefixed ID in text renders as a link chip via `entity.resolve_route`), charts only from F22 query results (rendered with dashboard chart components).
- Limits: ≤ 25 tool calls per user message; ≤ 100 rows displayed per table (with "Open as list" link building a list URL with equivalent filter when the tool maps to a list op).
- Audit: every tool call is recorded in F04 `mcp_tool_call` (and F02 audit for mutations) with `mcp_session_id`; the assistant conversation stores references.

### 9.9 Storefront API
None (F25 is admin-only).

---

## 10. Events

### 10.1 Emitted (internal; not available as webhooks in v1)

| Event | Trigger | Payload | Consumers |
|---|---|---|---|
| `staff_notification.created` / `.updated` (collapse) | router | notification (recipient-scoped) | Realtime gateway, F22 (internal ops metrics) |
| `saved_view.created/updated/deleted` | view ops | view (no definition for private views in audit) | F02 audit |
| `dashboard_layout.updated` | shared layout saved | layout | F02 audit. As built: the audit entry is written directly, like for saved views; no event |
| `setup_guide.completed` | all required tasks done (first time per environment) | `{environment_id, completed_at, duration_days}` | F22 (product analytics), F03 (onboarding metrics) |
| `assistant.tool_call.executed` | assistant executes a mutating tool | `{conversation_id, tool, mcp_tool_call_id}` | F02 audit (already via F04), F03 meter |

### 10.2 Consumed

| Event | Source | Reaction |
|---|---|---|
| All events listed as "Source event(s)" in the F05 alert catalog (`order.created`, `payment.dispute.opened`, `stock.low`, `variant.out_of_stock`, `order.return.requested`, `review.submitted`, `gdpr_request.created`, `tax.calculation_failed`, `translation_job.completed/failed`, `channel_price_rule.run_completed`, F23 job events, F04 webhook/app health events, F24 connection health events, F19 journey error/deliverability events, F02 environment operation events, F03 quota/billing events) | various | Notification router §8.6 |
| Job lifecycle events (F23 `import_job.*`, `export_job.*`, `bulk_operation.*`, F05 `translation_job.*`, F12 `channel_price_rule.run_completed`, F02 `environment_operation.*`, F24 `integration_sync_job.*`) | various | Job tracker realtime patch |
| `organization_member.removed`, `role_assignment.changed` | F02 | Delete private views & prefs (removed); recompute navigation cache; suppress notifications |
| `app.uninstalled` / `app_extension.updated` | F04 | Remove app widgets from layouts at render; refresh nav & palette actions |
| `environment.deleted` | F02 | Cascade deletes (FK) |
| `channel.deleted` | F05 | Remove channel ids from `context.channel_filter` prefs and saved view definitions (lazy at read) |

---

## 11. Permissions

F25 introduces a small resource **`dashboard`** (NEW — not in registry §5) plus **`assistant`**:

| Code | Grants | Default roles |
|---|---|---|
| `dashboard:manage_shared_views` | Create/edit/delete/reorder shared saved views | Store admin, Order manager, Catalog manager, Marketing manager |
| `dashboard:manage_layouts` | Edit role and environment-default home layouts | Store admin |
| `dashboard:read` | Open the dashboard shell: `dashboard.context` and `dashboard.switch_targets` (the registry requires one permission per Admin/Org operation, S-02). Held by every role of every member, so it is never a reason to hide the dashboard (F25.1) | All roles |
| `assistant:use` | Use the AI assistant panel (tools still limited by the user's other permissions) | All store-level roles (org admins can revoke per role) |

Everything else in F25 is self-service (own views, preferences, notifications, layout) or governed by the underlying module permissions. Org-dashboard screens use F02/F03/F04 org permissions.

---

## 12. Dashboard UI

### 12.1 Organization dashboard IA

Shell: left nav (240 px, collapsible to 64 px icons), top bar (org switcher, global help, notifications bell (org-level + all envs summary), user menu). No environment switcher, no channel filter, no commerce search (palette searches org entities: stores, environments, members, API keys, invoices).

| Section | Item | Route | Content owner | Visible if | Layout |
|---|---|---|---|---|---|
| Overview | Overview | `/o/{org}` | F25 (+F02/F03 data) | org member | Cards: Stores (grid of store cards: logo, name, region, environments with type pills & status, "Open dashboard" button per env), Usage this period (F03 meters vs plan with progress bars), Plan & billing status (plan name, renewal date, past-due banner), Team (member count, pending invitations), Security posture (MFA adoption %, SSO status), Recent org activity (F02 audit, 10 rows) |
| Stores | Stores list | `/o/{org}/stores` | F02 | `org.stores:read` | Table: Store (logo+name), Region, Environments (pills), Production status, Created; "Create store" (wizard: name, region, default currency/country/locale — seeds F05 settings & first channel suggestion) |
| | Store detail | `/o/{org}/stores/{store}` | F02 | `org.stores:read` | Tabs: **Environments** (table: name, type pill, slug, region, status, API URL with copy, created; actions: Open dashboard, Clone, Reset data, Restore snapshot, Promote, Delete — via F02 `environment_operation` with progress), **Domains** (F02 `environment_domain`: domain, type api/storefront/checkout, verification status & DNS records), **Snapshots/backups** (F02), **Settings** (name, logo, default region info, danger zone: delete store) |
| Members | Members | `/o/{org}/members` | F02 | `org.members:read` | Tabs: **Members** (table: avatar+name, email, roles (chips with scope "Store A · Staging · PL"), MFA status, last active, status; bulk: change roles, suspend, remove), **Invitations** (email, roles, invited by, expires, status; resend, revoke); "Invite members" modal (emails textarea ≤ 50, role picker with scope selector: org-wide / stores / environments / channels) |
| | Member detail | `/o/{org}/members/{mem}` | F02 | `org.members:read` | Profile summary, role assignments editor (add assignment: role + scope + optional channel restriction), sessions (F01, revoke), audit trail of this member |
| Roles | Roles | `/o/{org}/roles` | F02 | `org.roles:read` | Table: role, level (org/store), system badge, members count, permissions count; role editor: name, description, level, permission matrix (rows = resources grouped by module F01–F24, columns = read/write/delete/special actions; checkboxes; "Select all in module"), preview "Who has this role" |
| Security | SSO & domains | `/o/{org}/security/sso` | F01 | `org.sso:read` | SSO connections list (SAML/OIDC, status, test connection), verified domains (DNS TXT status), enforcement toggle, SCIM token |
| | Policies | `/o/{org}/security/policies` | F01/F02 | `org.settings:read` | MFA enforcement, session lifetime, idle timeout, allowed login methods, IP allow-list (if plan) |
| Billing | Plan | `/o/{org}/billing` | F03 | `org.billing:read` | Current plan card, compare/upgrade, add-ons, trial status |
| | Usage | `/o/{org}/billing/usage` | F03 | `org.billing:read` | Meter charts per period, per store/environment breakdown, overage forecast |
| | Invoices | `/o/{org}/billing/invoices` | F03 | `org.billing:read` | Table: number, period, amount, status, PDF |
| | Payment methods & details | `/o/{org}/billing/payment` | F03 | `org.billing:write` | Cards/SEPA, billing address, VAT ID with VIES status |
| Developers | Organization API keys | `/o/{org}/api-keys` | F04 | `org.api_keys:read` | Table: name, key hint, scopes, created by, last used, expires; create (secret shown once) |
| Audit log | Audit log | `/o/{org}/audit-log` | F02 | `org.audit_log:read` | Filterable table (actor, action, resource type, store/env, date range, IP); row drawer with before/after diff JSON; export CSV (F23-like org export) |
| Settings | General | `/o/{org}/settings` | F02 | `org.settings:read` | Name, slug, logo, primary email, address, default dashboard language for invites; danger zone: transfer ownership, delete organization |

**Left-nav layout (reference: Saleor Cloud, reviewed 2026-12-02; 03 C-19).** The table above defines routes and permissions. The visible sidebar is arranged as follows:

```
[Org switcher: avatar + org name ▾]
Home
Stores                                  [+]   ← "Create store" (org.stores:write)
  ▸ Acme EU            [Live] [▾]             ← store row; badge = Live if a production env is active, else "Test"
      ⚗ Acme EU – Sandbox                     ← environment rows nested under their store; icon by type
      ● Acme EU – Production                     (production ●, staging ◐, development ◇, sandbox ⚗);
  ▸ Acme US            [Test]                    click → environment detail (F02 §12.9); selected row highlighted
Organization
  Members · Roles · Security · Billing · Audit log · Settings
Developers
  Access tokens (org API keys + link to personal tokens) · Docs ↗
─────────────────────────────
[Going live card]       ← only while the org has no active production environment on a paid plan:
                          "Going live — Sandboxes are throttled for building and testing. Selling needs a
                           production environment on a paid plan." Buttons: "Upgrade plan" (F03; org.billing:write)
                           or "Talk to us" (Enterprise contact). Dismissible per user for 14 days.
Tasks in progress (n)   ← tray of running/queued F02 `environment_operation`s across the org (provisioning, clone,
                          snapshot, restore, reset, upgrade, promotion) and F03 jobs; each item shows a progress bar
                          and links to the operation drawer. Completed items stay for 24 h with a result icon;
                          failures also raise an org-level staff_notification.
[User card: avatar, name, email ▾]   ← account menu (profile, security, theme, sign out)
```

Store rows expand and collapse (state kept in `user_preference`). Users only see stores and environments they hold any role assignment for. A store with more than 8 environments shows the first 8 plus "View all".

Personal account (`/account`, available from user menu in both dashboards; F01): Profile (name, avatar, dashboard language, timezone, locale, date format), Security (password, MFA factors, passkeys, recovery codes), Sessions, Personal access tokens, Notifications (link to per-environment staff alerts F05 §12.15 + org-level alerts toggles §8.6.4), Organizations (list, leave), Appearance (theme, density, reduced motion, keyboard shortcuts toggle).

> **Implementation note (F25.3).** Built: the organization shell and sidebar (Home, Stores with their environments nested, the Organization group, Developers), every route of the table above (stores, store detail with its tabs, members and member detail, roles, security with SSO & domains and Policies, billing with Plan, Usage, Invoices and Payment, API keys, audit log, settings, and `stores/new`), the Overview (store cards with a way into each environment, entry cards for the other sections) and the personal account shell at `/account` (Profile, Security, Sessions, Personal access tokens, Notifications, Organizations, Appearance), reached from the account menu. The Stores list, store Environments table, account Organizations, Appearance (theme) and the notification links use real data; the other pages are framed placeholders until F01–F04 build their content. Navigation is declared as data (`visibleOrgItems`): there is no organization-level permission source yet (`org.*` codes are not returned to the dashboard), so every member sees every item and the API refuses what they may not open. Not built: the "Going live" card, the tasks-in-progress tray (F02 `environment_operation`), the user card at the bottom, store-row fold state in `user_preference` (it is component state now), and the organization palette. The slug `account` must stay reserved for organizations (F02), because `/account` is a top-level route.

### 12.2 Store dashboard IA

Shell regions: **Header** (64 px): store switcher (logo + store name ▾), environment switcher (pill), channel filter, global search field (opens palette), job tracker icon (spinner badge with running count), notifications bell (unread count), help (docs, keyboard shortcuts, what's new, contact support), assistant toggle (✨), user menu. **Left nav** (240 px; collapsible). **Content** (max width 1440 px for forms; lists full width). **Right panel** (assistant / history / notifications drawers, 420 px, resizable 320–720).

**The sidebar is short** (user decision 2026-12-24, after comparing it with Saleor's). It holds the pages staff open every day, 30 links for someone who may open everything (26 at the decision; Reviews joined when F14.13 built it, Merchandising when F11 built its overview, Search insights when F22.10 built it as the first page of Analytics, GDPR requests when F14.10 built it):

- **Daily links** come first in a section. **Setup links** (types, attributes: marked ⚙ below) end it, below a dashed divider, in smaller text with a gear icon (`setup` in `STORE_NAVIGATION`).
- **Pages under a link** (marked ↳) are not in the sidebar. They open from the page header of every page in the group, always as tabs next to the title, after a vertical line. This also holds for pages under Settings (Shipping: Zones · Carriers · Packages · Coverage · Test shipping); those pages show the way back to Settings as breadcrumbs before the title. The header stays in place while the page scrolls (Products, Campaigns). The sidebar link stays active on them, and ⌘K finds them. A user who may open such a page but not its parent sees it in the parent's place.
- **Pages that are not built** (marked *planned*) are hidden from everyone, in the sidebar and in ⌘K. The slice that builds the page removes the mark.
- A new page is a tab, a page under an existing link or a card on the Settings page first; a new sidebar link needs a reason.

Full left navigation (section key → items; route relative to `/{org}/{store}/{env}`):

| Section (key) | Item | Route | Module | Visible if | Badge |
|---|---|---|---|---|---|
| Home (`home`) | Home | `/` | F25 | any | — |
| Orders (`orders`) | Orders | `/orders` | F18 | `orders:read` | unfulfilled paid |
| | ↳ Shipments | `/shipments` | F17 | `orders:read` | — |
| | Draft orders | `/draft-orders` | F18 | `draft_orders:read` | — |
| | Returns | `/returns` | F18 | `returns:read` | requested |
| | Checkouts (active & abandoned) — *planned* | `/checkouts` | F15 | `checkouts:read` | — |
| | *(app items `navigation.orders`)* | `/apps/{ns}/{key}` | F04 | per app | — |
| Catalog (`catalog`) | Products | `/products` | F07 | `products:read` | — |
| | ↳ Tags | `/tags` | F08 | `tags:read` | — |
| | ↳ Bundles & relations | `/merchandising/relations` | F11 | `merchandising:read` | — |
| | Categories | `/categories` | F08 | `categories:read` | — |
| | Collections | `/collections` | F08 | `collections:read` | — |
| | Brands | `/brands` | F08 | `brands:read` | — |
| | Inventory (tabs: Inventory · Stock movements · Transfers · Stocktakes · Notify-me requests) | `/inventory` | F10 | `inventory:read` | low stock |
| | ↳ Stock movements | `/inventory/movements` | F10 | `inventory:read` | — |
| | ↳ Transfers | `/inventory/transfers` | F10 | `inventory:read` | — |
| | ↳ Stocktakes | `/inventory/stocktakes` | F10 | `inventory:read` | — |
| | ↳ Notify-me requests | `/inventory/notify-me` | F10 | `inventory:read` | — |
| | Price lists (channel pricing opens from its header) | `/price-lists` | F12 | `price_lists:read` | — |
| | Media library | `/media` | F09 | `assets:read` | — |
| | ⚙ Product types | `/product-types` | F06 | `product_types:read` | — |
| | ⚙ Attributes | `/attributes` | F06 | `attributes:read` | — |
| | *(app items `navigation.catalog`)* | | F04 | | |
| Customers (`customers`) | Customers | `/customers` | F14 | `customers:read` | — |
| | Customer groups | `/customer-groups` | F14 | `customers:read` | — |
| | Reviews | `/reviews` | F14 | `reviews:read` | pending |
| | Wishlists — *planned* | `/wishlists` | F14 | `customers:read` | — |
| | GDPR requests | `/customers/gdpr-requests` | F14 | `customers:read` | open |
| | ⚙ Customer types — *planned* | `/customers/types` | F14 | `customers:read` | — |
| | *(app items `navigation.customers`)* | | F04 | | |
| Marketing (`marketing`) | Campaigns (tabs: **Campaigns** · **Automations** · **One-time emails** · **Audiences** · **Calendar**; R-27, R-31; the campaigns MVP shows only Automations, One-time emails and Audiences) | `/campaigns`, `/campaigns/automations`, `/campaigns/broadcasts`, `/campaigns/audiences`, `/campaigns/calendar` (as built: `/campaigns?tab=…`; old `/segments` redirects) | F19 | any of `campaigns:read`, `automations:read`, `messages:read`, `segments:read`; each tab needs its own code (Calendar: `campaigns:read`) | — |
| | ↳ Audiences (the tab; listed in ⌘K only) | `/campaigns?tab=audiences` | F19 | `segments:read` | — |
| | ↳ Message templates | `/templates` | F19 | `templates:read` | — |
| | ↳ Sent messages | `/messages` | F19 | `messages:read` | — |
| | ↳ Email delivery | `/deliverability` | F19 | `messages:read` | — |
| | Discounts (tabs: Promotions · Vouchers) | `/promotions` | F13 | `discounts:read` | — |
| | ↳ Promotions | `/promotions` | F13 | `discounts:read` | — |
| | ↳ Vouchers | `/vouchers` | F13 | `discounts:read` | — |
| | Gift cards | `/gift-cards` | F13 | `gift_cards:read` | — |
| | Store credit — *planned* | `/store-credit` | F13 | `store_credit:read` | — |
| | Loyalty | `/loyalty` | F20 | `loyalty:read` | — |
| | ↳ Referrals — *planned* | `/loyalty/referrals` | F20 | `loyalty:read` | — |
| | Merchandising (tabs: Overview · Relation rules · Placements) | `/merchandising` | F11 | `merchandising:read` | — |
| | ↳ Relation rules | `/merchandising/rules` | F11 | `merchandising:read` | — |
| | ↳ Placements | `/merchandising/placements` | F11 | `merchandising:read` | — |
| | SEO (tabs: Redirects, SEO audit, SEO settings; moved from Content, R-27) | `/marketing/seo` (old `/redirects`, `/seo` redirect) | F21 | `seo:read` | — |
| | Marketing analytics (link to F22 *Marketing* and *Traffic* report tabs) — *planned* | `/analytics/marketing` | F22 | `analytics:read` | — |
| | *(app items `navigation.marketing`)* | | F04 | | |
| Content (`content`) | Pages | `/pages` | F21 | `pages:read` | — |
| | Menus | `/menus` | F21 | `menus:read` | — |
| | Shop layouts | `/layouts` | F27 | `layouts:read` | — |
| | ⚙ Page types (models) | `/page-types` | F21 | `page_types:read` | — |
| | *(app items `navigation.content`)* | | F04 | | |
| Analytics (`analytics`; hidden until its first page is built) | Overview — *planned* | `/analytics` | F22 | `analytics:read` | — |
| | Reports — *planned* | `/analytics/reports` | F22 | `reports:read` | — |
| | Live view — *planned* | `/analytics/live` | F22 | `analytics:read` | — |
| | Search insights | `/analytics/search` | F22 | `analytics:read` | — |
| | *(app items `navigation.analytics`)* | | F04 | | |
| Extensions (`extensions`) | Installed | `/extensions` (one list of installed apps (F04) **and** connectors (F24): icon, name, kind badge App/Connector, status/health, "New" badge for 7 days, problems count; search; row → app or connection detail) | F04/F24 | `any(apps:read, integrations:read)` | problems + unhealthy |
| | Explore | `/extensions/explore` (unified catalog: marketplace apps + F24 `integration_definition`s; categories (Payments, Shipping, Tax, Email & SMS, Marketing, ERP & accounting, Marketplaces & feeds, Search, CMS, Analytics, Helpdesk, Fraud); search; detail page with capabilities, permissions requested, pricing, "Install"/"Connect") | F04/F24 | `any(apps:read, integrations:read)` | — |
| | *Add extension ▾* (header button) | menu: **From catalog** → Explore · **Install from manifest URL** (F04 `app.fetch_manifest` → permission review → `app.install`) · **Create custom app** (F04 `type = custom`: name, permissions, tokens, webhooks) · **Connect integration…** (F24 connect wizard) | F04/F24 | `apps:install` / `integrations:write` | — |
| | One item per installed app with a `navigation.apps` mount | `/apps/{ns}/{key}` | F04 | per app | — |
| Settings (`settings`; **one link in the sidebar, no child items**, see *Settings page* below) | Settings page | `/settings` | F05 | any (lists only what the user may open) | — |
| | Store settings (General, Legal, Branding, Numbering, URLs, Data retention) | `/settings/general` … | F05 | `settings:read` | — |
| | Discounts & gift cards (default gift card expiry, code rules, store credit expiry) | `/settings/discounts` | F13 | `discounts:read` | — |
| | Media (upload limits, privacy, delivery, retention) | `/settings/media` | F09 | `assets:read` | — |
| | Image presets | `/settings/media/presets` | F09 | `assets:read` | — |
| | Snapshots & data (backups, restore, reset) | `/settings/snapshots` | F02 §12.21 | `org.environments:read` | running operation |
| | Staff members (people with access to this store) | `/settings/staff` | F02 §12.21 | `org.members:read` | — |
| | Roles & permissions (Saleor: permission groups) | `/settings/roles` | F02 §12.21 | `org.roles:read` | — |
| | Customer types · Customer attributes | `/customers/types`, `/attributes?type=customer` | F14/F06 | `customers:read` | — |
| | Channels | `/settings/channels` | F05 | `channels:read` | — |
| | Languages & translations | `/settings/languages`, `/translations` | F05 | `translations:read` | — |
| | Currencies & exchange rates | `/settings/exchange-rates` | F05 | `settings:read` | — |
| | Taxes | `/settings/taxes` | F12 | `taxes:read` | warning icon if readiness issue |
| | Shipping | `/settings/shipping` | F17 | `shipping:read` | — |
| | Warehouses | `/settings/warehouses` | F10 | `warehouses:read` | — |
| | Payments | `/settings/payments` | F16 | `payments:read` | — |
| | Hosted checkout (v1.1) | `/settings/checkout/hosted` | F30 | `checkouts:read` | warning icon if a channel fails a blocking readiness check (03 C-26 j) |
| | Orders & fulfillment (all channels on one page; per-channel detail under Channels) | `/settings/orders` | F18 §12.9a (+F10, F15) | `channels:read` | — |
| | Notifications (customer emails/SMS) | `/settings/notifications` | F19 | `messages:read` | — |
| | Messaging channels & senders | `/settings/messaging` | F19 | `messages:read` | — |
| | Search settings (tabs: General · Fields & ranking · Facets · Synonyms & stop words · Redirects · Merchandising rules · Index status, `?tab=`) | `/settings/search` | F22 | `search_settings:read` | — |
| | Storefronts | `/settings/storefronts` | F27 | `layout_definitions:read` | — |
| | Developers › API keys | `/settings/developers/api-keys` | F04 | `api_keys:read` | — |
| | Developers › Webhooks | `/settings/developers/webhooks` | F04 | `webhooks:read` | failing |
| | Developers › MCP | `/settings/developers/mcp` | F04 | `api_keys:read` | — |
| | Developers › Logs & event explorer | `/settings/developers/logs` | F04 | `developer_logs:read` | — |
| | Imports & exports | `/settings/data` (tabs: Imports, Exports, Bulk operations) | F23 | `any(imports:read, exports:read)` | running |
| | Staff alerts (mine) | `/account/notifications?env=…` | F05 | any | — |

**Sidebar footer utilities** (below the sections, above the user card; reference: Saleor dashboard, reviewed 2026-12-02):

| Item | Shortcut | Behaviour |
|---|---|---|
| Search | `/` (when focus is not in an input; inside lists `/` focuses the list search) | Opens `/search?q=` — a full results page with tabs per entity type (Orders, Products, Variants, Customers, Pages, Promotions, Vouchers, Gift cards), counts per tab, and the same permission filtering as the command palette (F22 admin index) |
| Command menu | ⌘K / Ctrl K | Command palette (§8.x) |
| Playground | ⌘' / Ctrl ' | Opens the F04 API Playground (03 C-19) in a right-side panel or a new tab, pre-authenticated as the current user for this environment; production shows a warning banner and requires an explicit "Run" for mutations. Needs `developer_settings:read` or any `api_keys:read`; otherwise hidden |
| What's new | — | Release notes drawer (platform changelog, F02 `platform_release` notes for this environment's version); dot badge when unread |

Header of the sidebar (above Home): environment name, type badge (e.g. "Sandbox"), store name, collapse button; clicking opens the store/environment switcher.

**Version label**: the top-right of the Settings page (and the user menu › About) shows `dashboard v{build} · core v{environment.platform_version}` (F02). Clicking it opens What's new for that version.

Rules: section order fixed as above; within sections modules may not reorder; pinned items (user) appear in a "Pinned" group at the top; the active item is highlighted and its section expanded; sections remember collapsed state (`nav.collapsed_sections`). Settings is the exception: it never expands and never lists its pages in the sidebar.

**Settings page** (`/settings`; user decision 2026-12-24): the sidebar's *Settings* link opens one page with every settings page the user may open, and stays active on all `/settings/…` pages. There is no secondary left rail. Cards (icon, name, one-line description, badge or Upgrade tag) are grouped: the group name stands in a left column and its cards sit to the right of it, two per row; on narrow screens the name moves above its cards and they stack in one column. The page uses the `canvas` surface and the cards the `card` surface (design tokens), so the cards stand out. Every page under `/settings/…` and the staff alerts page use the same two surfaces: forms, tables and lists sit in cards on the canvas. The groups are Store · Markets & channels · Orders & checkout · Shipping & inventory · Customers & messages · Content & search · Data · Developers; an item without a group goes under Other. Empty groups are hidden. A page that is specified but not built is marked `planned` in the navigation tree (`STORE_NAVIGATION`): `dashboard.navigation` leaves it out, so neither the Settings page nor ⌘K shows it. The slice that builds the page removes the mark. The search field in the page header filters by name, description and group, without case or diacritics, and keeps its text in `?q=`. ⌘K still finds every settings page directly.

### 12.3 Header context controls

**Store switcher** (click store name): popover listing stores in the current org (search if > 7), each with environment sub-list; "All organizations" link; "Create store" (if `org.stores:write`). Selecting a store opens its last used environment (`nav.last_environment_by_store`) or production.

**Environment switcher** (pill right of store name):
- Pill text & color: Production = neutral pill with red dot "Live"; Staging = amber "Staging"; Development = blue "Development"; Sandbox = purple "Sandbox". Colors are not the sole indicator (text + icon) for accessibility.
- Dropdown lists environments of the store (type, name, region, status). Unavailable environments (suspended, restoring) are disabled with reason.
- Switching keeps the current route if valid in the target, else Home; a dirty form triggers the unsaved-changes guard; the channel filter is re-resolved (channel ids differ per environment — matched by channel **slug**).

**Non-production banner** (full-width, 32 px, above header, cannot be dismissed): "{TYPE} environment — test data. Payments are in test mode and messages are delivered only to allow-listed recipients. [Switch to production]" with the environment's color; in Sandbox also "Data may be reset". Production shows no banner; the favicon gets a colored dot in non-production; page title prefix `[STAGING] Orders · Store`.

**Channel filter** (header select, between environment pill and search):
- Options: "All channels" (or "All my channels" for restricted users), then channels (color dot, name, currency), multi-select with checkboxes; inactive channels listed under "Inactive" group.
- Persisted per user per environment (`context.channel_filter`).
- Effect: applied as default `channel` filter on channel-aware lists (shown as a removable chip "Channel: PL – PLN, EU – EUR" — removal is per-list for that page visit), on Home widgets, and as the **display channel** for channel-dependent values (e.g. product list price column uses the first selected channel; when "All", product list shows "n channels" with a hover breakdown).
- Restricted users: options limited to allowed channels; selecting none is impossible.

### 12.4 Home (`/`)

- Page header: greeting "Good morning, Anna" + store name; period selector (affects analytics widgets: Today / Yesterday / Last 7 days / Last 30 days / Month to date); "Customize" button.
- Grid of widgets per resolved layout (§8.7). Each widget card: title, info tooltip (metric definition from F22), last updated time, "⋯" menu (Configure, Remove, View report → deep link). Loading: skeleton matching widget shape; errors: inline "Couldn't load — Retry"; no permission: widget not rendered.
- **Customize mode**: drag handles (and keyboard alternative: focus widget, arrow keys move, Shift+arrows resize — WCAG 2.5.7), "Add widget" side sheet (catalog cards with preview, permission-filtered, app widgets section), "Reset to default", "Save as role default…" (if `dashboard:manage_layouts`: choose role or environment default), Done/Cancel.
- Empty-data states inside widgets: e.g. Sales overview with no orders → "No sales yet. Your first order will show up here." + link to setup guide.

> **As built (F25.10).** The home page shows the cards of the resolved layout and has the customize mode: drag by the handle, resize by the corner, arrow keys on the handle (Shift resizes), "Add card", card settings, "Reset to default", and "Save as default…" for a role or the whole store.
>
> - **Where the data comes from.** Each card asks the operation of its own module (`order.list`, `return.list`, `shipment.list`, `stock.list`, `stock_transfer.list`, `stocktake.list`, `review.list`, `checkout.stats`, `loyalty_report.overview`), so there is no `home.widget_data`, and the permission check of AC-F25-17 is the one of that operation. The catalog (sizes, permissions, settings) is a constant in `packages/contracts/src/home-widgets.ts` instead of `home.widget_catalog`; a module that brings a widget adds it there and in `apps/admin/src/features/home`.
> - **Widgets that exist:** `orders_to_fulfill`, `orders_to_capture`, `returns_to_process`, `low_stock`, `abandoned_checkouts`, `reviews_pending`, `loyalty_overview`, `quick_actions`, and three that §8.7.1 did not have: `delivery_exceptions` (parcels with a carrier problem or without news; `orders:read`), `incoming_transfers` and `open_stocktakes` (both `inventory:read`).
> - **Not there yet, because their data is not:** `sales_overview`, `top_products`, `sales_by_channel` and `automation_performance` with the period selector (F22.21), `disputes_open` (F16), `recent_activity` (F25.14), `setup_guide` (F25.11), `notifications` (F25.9), `integration_health` (F24), app widgets (F25.15). The system layouts hold only existing widgets.
> - `dashboard_layout.get` returns every widget with `visible`; the page does not show the ones the viewer has no permission for, asks nothing for them, and saves them back under the visible ones (BR-F25-31).
> - "Orders to fulfil" counts all orders that are not fully fulfilled and not on hold, also unpaid ones: cash on delivery is paid at the door.
> - `low_stock` has no `warehouse_ids` setting, `abandoned_checkouts` is one row per channel in the channel's currency for 7 or 30 days, and it links nowhere until the checkouts page (F15) is shown. `loyalty_overview` shows members and points, not the liability. Settings `channel_ids` per widget do not exist; the header channel filter applies to all cards but stock and loyalty, which have no channel.
> - Cards refresh on their interval and have no "last updated" time. Arranging needs a wide screen (≥ 1024 px); below that the cards stand one under the other in reading order.

### 12.5 List page pattern (all entity lists)

Layout top → bottom:
1. **Page header**: title, count ("1 204 orders" — exact up to 10 000, then "10 000+"), status tabs (fixed filters from the list definition, with counts), primary action (e.g. "Create order"), secondary actions menu (Import, Export, app `*.list.action` mounts).
2. **Toolbar**: search input (debounced 300 ms, searches the list op `search`), "Filter" button (filter builder), active filter **chips** (each chip: "Status is Unfulfilled, Partially fulfilled ✕"; click to edit), channel chip (from header filter), "Clear all"; right side: the **Views** menu (§12.7), an icon-only **Display** button (columns and density), sort menu (also via column headers), refresh.
3. **Table** (virtualized for > 100 rows/page): sticky header, optional pinned columns, row checkbox column, row click opens the detail surface declared by the list (a read-only sheet by default, §12.8.1; ⌘/Ctrl-click → new tab; middle-click supported because rows contain real links), hover quick actions (≤ 3 icons, e.g. "Fulfil", "Print"), inline edit cells where registered (click or Enter to edit; Enter saves via update op with `expected_version`; Esc cancels; errors shown in cell tooltip and toast).
4. **Bulk action bar** (appears when ≥ 1 selected, sticky bottom): "12 selected · Select all 1 204 matching" link; actions (permission-filtered; e.g. Fulfil, Add tag, Export, Delete); > 100 selected or "all matching" ⇒ runs as F23 bulk operation with progress in the job tracker; destructive bulk in production with > 10 items ⇒ typed confirmation (BR-F25-06); after completion toast with "View results" and, if supported, **Undo** (F23 undo snapshot).
5. **Pagination**: cursor-based "Previous / Next" with page size select (20, 50, 100); keyboard `J/K` moves row focus, `X` toggles selection, `Enter` opens.
7. **Export link**: "Export" opens F23 export modal pre-filled with current filter, columns and sort.

States: **loading** (table skeleton 10 rows; keep previous data with subtle progress bar on refetch); **empty (no data at all)** — illustration, module-provided title/body/CTA (e.g. "Add your first product") + docs link + "Import"; **empty (filters)** — "No orders match your filters" + "Clear filters"; **error** — inline panel with message, error code, request id, Retry.

Column chooser: popover with searchable checklist of columns (default + optional + dynamic metadata columns "Add metadata column: key"), drag to reorder, pin left/right, reset. Column widths resizable by drag (keyboard: focus header, Alt+←/→).

### 12.6 Filter builder

- Popover "Add filter" → searchable field list grouped (e.g. Order: Status, Payment, Fulfillment, Channel, Date; Customer: Email, Group; Advanced: Metadata). Field editors by type: multi-select (enum, with counts when list op supports facets), entity picker (async search), date range (presets + absolute + relative), number/money range (with currency select), boolean, text contains/equals, tags (any/all), metadata (key + operator + value).
- Each filter becomes a chip; AND across chips; OR within a multi-select chip; advanced "Match any of these filters" toggle only when the list op supports OR groups (declared in registry).
- Filter state ↔ URL (`?filter=`), ↔ saved view definition.

### 12.7 Saved views UI

- **Views menu** in the list's filter bar (the same row as search, chips and "+ Filter", before the icon-only Display button), not a row of its own. The button shows the active view's name ("Views" when none), with a dot when the current state differs from the saved definition. The menu lists "No saved view", then "Your views" and "Shared views" (check mark on the active one, "Default view" mark on the default), then actions on the active view: Set/Remove default, Pin to navigation (adds to `nav.pinned`), Delete (confirm); and "Save as new view…".
- A "Save view" button appears next to the menu only when the list is narrowed (filters, search or sort) and no view is active; "Update view" appears when the active view is modified and editable ("Reset" = pick the view again).
- "Save view" modal: Name (≤ 80), Description, Visibility (Only me / Shared — shared requires permission) and Share with (All members / Selected roles multi-select), Icon & color, "Set as my default for this list" checkbox.
- Status tabs (§12.5) stay in the page header and are not saved views: they are fixed filters declared by the list definition.

### 12.8 Detail / form page pattern

Layout: **Header** (breadcrumbs `Orders › #1042`; title; status pills; ID with copy button; external reference; actions: primary (state-dependent, e.g. "Fulfil"), secondary buttons, "⋯" menu incl. app `*.detail.action` mounts, "History", "View in API explorer"). **Main column** (≈ 2/3): cards (each with title, optional description, content; collapsible for long pages). **Right rail** (≈ 1/3): summary/status cards, organization cards (channel availability, tags), app `*.detail.card` widgets, metadata card. Tabs (`*.detail.tab` mounts appended) for large entities.

Form behaviour:
- **Dirty state** tracked per field vs loaded snapshot; card headers show a dot when they contain changes.
- **Sticky save bar** (bottom, full content width) appears when dirty: "Unsaved changes" + **Discard** + **Save** (primary; ⌘S). While saving: spinner, inputs disabled. On success: toast "Product saved", bar hides. On validation error: bar shows "3 errors" link scrolling to first error.
- **Create** uses the same form as edit, on the surface chosen by §12.8.1 (dialog or page). Only a create *page* navigates after saving (to the detail route, replacing history); dialog creates return to the list.
- **Unsaved-changes guard** (BR-F25-51): modal "You have unsaved changes" [Stay] [Discard changes]; `beforeunload` prompt on tab close.
- **Validation display**: inline under the field (red text + icon, `aria-invalid`, `aria-describedby`); card error badge; top error summary for non-field errors; messages use the server message localized via code → i18n map (fallback server text).
- **Conflict**: §12.9.
- **Read-only mode** for users without write permission (BR-F25-12): banner "You have view-only access".
- **Deleted/archived entity**: header banner with Restore action (where supported).

### 12.8.1 Viewing, creating and editing: sheet to view, dialog to edit

Rules:
1. **A row click opens a read-only side sheet** (a `Sheet`: full viewport height, anchored to the right edge, sliding in and out) with the entity's details. Its footer has an **Edit** button when the user may write. The sheet width is chosen per entity (sm 420, md 560, lg 800, xl 1040 px; max 90 % of the viewport; full width under 1024 px).
2. **Edit opens a centred dialog** (a `Dialog`, always centred horizontally and vertically, over the sheet) with the edit form. **Create is the same dialog, empty**, opened from the list's primary action, and holds every field needed to finish the entity; only sections that need a saved entity (History, "Used in", product assignment lists) are hidden until it exists. Creating never ends in a different, larger form. Wide forms (collection rule builder) use the large dialog (about 1040 px).
3. **Create never navigates away from the list.** After Create the dialog closes and the user is back on the list; after Save the dialog closes and the sheet shows the new values.
4. **Large editors are pages** (product, order, draft order, journey builder, store setup, imports; §12.8). A page entity's row click opens its page; a small chooser dialog may precede it where a choice must come first (product type).
5. **Every surface is a shadcn component on a Radix primitive**; never a native control (FE-48a). Sheets and dialogs animate in and out (fade, slide from the right, zoom); the reduced-motion preference removes the motion.
6. **Delete** on an edit form is in the dialog footer at the **bottom left**, a red-outlined button with red text (`danger-outline`), apart from the right-aligned Cancel / Discard changes / Save. It opens the confirm dialog of §12.11.

URL state of the list route: `?item={id}` opens the sheet, `?item=new` the create dialog, `?item={id}&edit=1` the edit dialog over the sheet. Rows are real links to `?item={id}`, so ⌘/Ctrl-click and middle-click open the sheet in a new tab and the address can be shared; Back closes the surface. Sheet and dialog entities have no `/{id}` or `/new` route.

**Sheet behaviour**
- Header: title and close. Body scrolls; details are label / value rows, larger entities use sections. `Esc`, the close icon and a scrim click close it.
- Read-only: no inputs. Actions that are not edits of a form (for example a collection's "Update now" and "Convert to manual") sit in the sheet body.

**Dialog behaviour**
- Footer: Delete (left, edit only); inline discard prompt; **Discard changes** (edit, dirty), **Cancel**, **Create** or **Save** (edit: disabled until dirty). First field focused, `Enter` submits, `Esc` and the close icon close it; with unsaved changes it asks "Discard changes?" inline instead of the route guard (BR-F25-51). Conflicts use §12.9.

**After create**: the dialog closes, the list refetches and a toast appears **bottom-right for 10 s** (pauses while hovered or focused): "{Entity} '{name}' created" with a link **View {name}** that opens the entity's sheet. When the form was opened from an entity picker ("Create brand '{q}'", §12.11), it is prefilled with the typed name, the new entity is selected in the picker on success, and nothing navigates.

**Entry points** into create: the list's primary action, the empty-state CTA, entity pickers, ⌘K "New {entity}" and setup-guide CTAs. All of them open the same surface through `?item=new`, except entity pickers and other fields inside a form, which open it over the current page without changing the route (§12.8.2).

### 12.8.2 Never leave the page: missing things are added in place

Applies to every create and edit surface in both dashboards, page or dialog (BR-F25-56). Example: while creating a product the user needs one more attribute, or one more value of an attribute. Both are added from the product page, in a dialog.

1. **Every field that references another entity can add a missing one.** A picker offers "Create {entity} '{q}'"; a section made of such entities (attributes, options, channels…) has an **Add** button. An empty picker or section shows the same action, never just "none found" or a link to another page.
2. **"Manage…" is a dialog too.** Managing existing items from a form (Manage values: add, rename, reorder, archive) opens the management UI in a dialog over the page. It never opens the entity's page, in the same tab or a new one.
3. **The result is there at once.** On save the dialog closes, the new item appears in the field and is selected, and changed items show their new names. No reload and no second search. Where selecting is not meaningful (Manage values), the options are refreshed and the current selection stays.
4. **Nothing is lost.** Unsaved input, scroll position and open sections of the page stay. The dialog saves on its own, apart from the form underneath; cancelling it changes nothing. Focus returns to the field it was opened from.
5. **The dialog is the entity's own form** (§12.8.1), prefilled with what the page already knows (typed name, product type, channel). An entity whose editor is a page (product type) opens the part that is needed as a dialog, at the large width if necessary. A dialog may open from a dialog; the one below stays as it was.
6. **Side effects are stated.** If the addition reaches further than the current entity, the dialog says so ("This adds the attribute to all products of type {type}.").
7. **Permissions:** without the permission to create or manage the entity the action is hidden; if the missing item blocks the task, the field says which permission is needed.

Not affected: links that only show something (view on storefront, a file or label, external documentation) and a user's own ⌘/Ctrl-click.

> **As built: "Create" in the F11 and F22 entity pickers.** Pickers of categories, brands, tags and collections offer "Create {entity} '{q}'" when the user holds that entity's write permission (`categories:write`, `brands:write`, `tags:write`, `collections:write`); without it the action is not shown. These pickers are in the F22 rule editor (the category, collection and brand triggers, and the S-11 selectors for brands, categories, collections and tags) and in the F11 rule condition "same collection". "Create" opens the entity's own form from its F08 feature (`CreateCategoryDialog`, `CreateBrandDialog`, `CreateTagDialog`, `CreateCollectionDialog`, which are the list pages' create forms) as a dialog over the page, with the typed text as the name. On save the new entity is selected in the picker. The rule form keeps its unsaved input because the dialog's submit does not reach it. Still open: products (F07 has no product create dialog; creating a product is a page), and segments, pages and attributes in these pickers.


### 12.9 Conflict dialog

Modal (large): title "This {entity} was changed by {actor} {relative time}". Table: Field | Your version | Their version (current) | choice radio (default: theirs for fields you didn't change — hidden, auto-merged; conflicting fields listed). Rich text and long text show a side-by-side diff with highlights. Buttons: **Save merged** (primary), **Discard my changes** (reloads latest), **Overwrite with mine** (secondary destructive with confirm "This will replace {actor}'s changes"). Keyboard accessible; focus starts on first conflicting field.

### 12.10 History panel & metadata editor

**History panel** (right drawer, from header "History" or `H` key): timeline of F02 audit entries for the entity (`history.list`): actor avatar/name (or app/API key/automation/MCP badge with session link), action, relative time (absolute on hover), changed fields list; expand to see before/after per field (scalars inline; JSON/rich text in a diff viewer). Filter: actor type, field. "Load more" pagination. Module timelines (e.g. `order_event`) remain in the module's own Timeline card — the history panel is the technical audit view.

**Metadata editor** (card on every entity supporting metadata): two sections Public / Private (private hidden without the resource's write permission); rows key + value; value editor: text, or JSON mode toggle (validated); add row, delete row; limits enforced live (100 keys, key ≤ 128, value ≤ 4 KB, total 64 KB — counters); app-namespaced keys (`app.<id>.…`) shown read-only with app badge unless editing as that app; duplicate key error "Key already exists"; saved with the form (part of dirty state).

### 12.11 Shared components (contracts)

**Rich text editor** (block document compatible with 01 §5 EditorJS structure)
- Blocks: paragraph, header (H2–H4), list (ordered/unordered, nested ≤ 3), quote, table (≤ 20×20), image (asset picker; alt required (warning if empty), caption), embed (YouTube, Vimeo, allow-listed providers), delimiter, code (monospace, no execution), callout. Inline: bold, italic, underline, strikethrough, link (URL validation; internal entity links via picker), inline code. Block toolbar ("+" / "/" slash menu), drag to reorder (keyboard: Alt+↑/↓), undo/redo.
- Paste: from Word/Docs/HTML sanitized to allowed blocks/marks; images pasted are uploaded to the media library (F09 upload session) with progress.
- Limits from the field definition (module): max bytes, max blocks; counter in footer.
- AI affordances (when `assistant:use`): "Generate", "Rewrite", "Shorten", "Translate to…" — produce a suggestion block diff the user accepts/rejects; never auto-saves.
- Accessibility: editor region labelled; block menus keyboard-operable; headings structure check warning (no H1).
- Read-only renderer shares the same component.

**Asset picker** (modal, F09 data)
- Left: folder tree; top: search, filters (kind: image/video/document/3D; tags; orientation; uploaded date), sort; grid/list toggle; infinite scroll; upload button & drag-and-drop (multi, resumable via F09 upload sessions, URL import); selection mode single/multi (with max); detail pane on focus (preview, filename, dimensions, size, alt [T] editable, usage count). Confirm returns asset ids (+ alt overrides when the host field supports it). Enforces accepted kinds/mime and min dimensions from the host field ("Image must be at least 400 px wide").

**Address form** (01 §5.1 VO, F05 country rules): country select first (flags; channel-limited when used in channel context); fields reorder & relabel per `address_format`, `postal_code_label`, `subdivision_label`; subdivision select when `requires_subdivision`; postal regex validation on blur with example placeholder; optional autocomplete (F24 provider) as-you-type suggestions; phone input with country code; VAT ID field when B2B context; `address.validate` call on blur of last field showing suggestions ("Did you mean 00-001 Warszawa?").

**Money input**: amount field with currency adornment (symbol/code), locale-aware decimal separator input & display, max decimals = `currency.decimals`, no negative unless allowed, gross/net hint label from channel tax config ("incl. VAT" / "excl. tax").

**Entity pickers**: async combobox (min 1 char, debounced 250 ms) using the entity list op `search`; shows thumbnail, name, secondary text (SKU/email/number); multi-select chips; "Create new…" inline option when the user can create; keyboard navigation per ARIA combobox pattern.

**Date/time pickers**: store timezone by default (label shows tz); presets; ISO input; relative-date options in filters.

**Status pills**: color + text from module status maps; tooltips with state descriptions.

**Empty/loading/error states**: standardized components with slots (illustration, title, body, primary/secondary CTA); loading skeletons sized to content; error states always show code + request id + Retry; offline detection banner "You're offline — changes can't be saved".

> **As built: nothing fails silently.** A read that fails for a passing reason (no connection, 429, 5xx) is tried again twice, any other refusal at once stays a refusal. When it still fails, a notice at the bottom right says "Part of this page didn't load." with **Try again**, which loads the failed parts again; this covers every screen, also one without its own error state. A refusal (403, 404, validation) is left to the screen that asked. A 401 anywhere shows "Your session has ended." with **Sign in**, except on the public pages. An action that fails outside a form (sign out, move to trash, saved views, media changes) shows a toast with the API's message. A detail page whose entity does not exist shows the 404 page, not the 500 page.

**Confirm dialogs**: title, consequence text, optional typed confirmation input, destructive styling; focus on safe button by default for destructive actions.

### 12.12 Command palette (⌘K / Ctrl+K)

Overlay (640 px wide, top 15 % of viewport): input with placeholder "Search or type a command…"; mode hints (`>` actions, `/` go to, `?` ask assistant). Result groups with headings (Recent, Orders, Customers, Products, Variants, Pages, Navigation, Actions, Apps). Each result: icon, title, subtitle (e.g. "#1042 · anna@example.com · 1 249,00 zł · Paid"), right-aligned shortcut hint or entity type. Keys: ↑/↓ move, Enter open, ⌘Enter open in new tab, Tab cycles groups, Esc closes. Footer: "Ask the assistant: '{query}'" (when `assistant:use`). Empty query shows recent items and suggested actions for the current page. No results: "No results for 'xyz' — search in Products / Orders / Customers" quick links + ask assistant.

> **Implementation note (F25.12).** Built: the overlay (cmdk, 640 px), `>` action mode and `/` go-to mode, ranking (prefix 1.0, word prefix 0.8, subsequence 0.5, diacritics folded, recency boost for recents) and grouping (recent → entity hits → pages → actions, 30 results), recent visits from `nav.recent` (empty box shows five, a query at most three), suggested actions on an empty box, ⌘/Ctrl+Enter in a new tab, Tab to the next group, and "Search in Orders / Products / Customers" links when nothing matches. Actions are a client registry with a permission and a condition each (create channel, notification preferences, organization dashboard, theme, channel filter). Not built yet because their owners do not exist: the F22 `admin_search.query` source (the palette takes a `searchEntities` function, so the F22 slice or a module's list search plugs in without touching the overlay), the server `command.actions` operation and app `command_palette.action` mounts (F04.21), the `?` assistant hand-off and footer (assistant), and `search.recent_queries`. Entity results carry a `visit` payload; opening one records it in `nav.recent`.

### 12.13 Notification inbox

Bell icon opens a right drawer (420 px): tabs **Unread** (default) / **All** / **Archived**; filter by severity; header actions "Mark all as read", settings gear (→ staff alert preferences F05 §12.15). Items: severity icon (info/warning/critical with text label), title, body (2 lines), relative time, occurrence badge ("×5"), environment tag for org-level items, unread dot. Click → marks read and navigates to `link.route` (closing drawer). Hover actions: mark read/unread, archive. Infinite scroll. Realtime: new items slide in with an `aria-live="polite"` announcement ("New notification: Payment dispute opened"); critical items also raise a toast. Empty: "You're all caught up."

### 12.14 Activity feed (`/activity`, also widget)

Table/timeline of `activity.list`: time, actor (avatar; badges for App, API key, Automation, MCP assistant), sentence ("Anna updated price list 'Wholesale A' (3 changes)"), entity link. Filters: actor (member picker), actor type, entity type, date range. Row expand → field diffs (from audit entry). Export (CSV via F02 audit export if permitted).

### 12.15 Job tracker & toasts

**Job tracker** (header icon with circular progress when ≥ 1 running and count badge): popover listing jobs (§8.9): icon per kind, title ("Import products · products_dec.csv"), progress bar with "12 400 / 20 000", status, started time / duration; actions: Cancel (if cancellable), View details (route to job page), Download (exports), View errors (imports with row errors). Completed jobs show success/failure state for `jobs.tracker.show_finished_hours`. When a job finishes while the user is online: toast "Import finished — 19 870 created, 130 failed [View errors]".

**Toasts** (bottom-right stack, max 3 visible): success (auto-dismiss 4 s; create toasts with a "View" link 10 s, §12.8.1), info (6 s), warning (8 s), error (persistent until dismissed; includes error code & "Copy details" with request id), undo toast (8 s, "Product archived [Undo]"). Toasts are announced via `aria-live` (polite for success/info, assertive for errors), pause on hover/focus, dismissible with Esc when focused.

### 12.16 Keyboard shortcuts

Single-key shortcuts can be disabled (`ui.keyboard_shortcuts`, WCAG 2.1.4). Help overlay with `?`.

| Shortcut | Action | Scope |
|---|---|---|
| ⌘K / Ctrl+K | Command palette | global |
| ⌘J / Ctrl+J | Toggle assistant panel | global |
| ⌘S / Ctrl+S | Save current form | forms |
| Esc | Close modal/drawer/palette; cancel inline edit | global |
| `?` | Keyboard shortcuts help | global |
| `/` | Focus list search | lists |
| `G` then `H` | Go Home | global |
| `G` then `O` / `P` / `C` / `M` / `S` | Go to Orders / Products / Customers / Marketing (Promotions) / Settings | global |
| `G` then `N` | Open notifications | global |
| `N` | New entity (list primary action) | lists |
| `J` / `K` | Next / previous row (lists) or entity (detail with list context) | lists, detail |
| `X` | Toggle row selection | lists |
| Shift+X | Select range | lists |
| Enter | Open focused row / edit focused cell | lists |
| `E` | Edit (focus first field) | detail |
| `H` | History panel | detail |
| `[` / `]` | Previous / next tab | detail |
| ⌘. / Ctrl+. | Toggle left navigation | global |
| ⌘⇧E / Ctrl+Shift+E | Environment switcher | global |
| ⌘⇧C / Ctrl+Shift+C | Copy entity ID | detail |
| Alt+↑ / Alt+↓ | Move block / row (editors, sortable lists) | editors |

### 12.17 Accessibility (WCAG 2.2 AA — release-blocking)

- Semantics: landmarks (`banner`, `navigation`, `main`, `complementary`), one `h1` per page, logical heading order; skip link "Skip to main content".
- Keyboard: every interaction operable by keyboard; visible focus indicator ≥ 2 px with 3:1 contrast (2.4.7, 2.4.11 focus not obscured — sticky save bar and headers must not cover focused elements: scroll-padding applied); no keyboard traps (modals trap focus intentionally and restore focus on close).
- Dragging alternatives (2.5.7): reordering (nav pins, columns, widgets, list sort orders, blocks) always has a keyboard/button alternative ("Move up/down").
- Target size (2.5.8): interactive targets ≥ 24×24 CSS px (icons buttons 32×32 default).
- Contrast: text ≥ 4.5:1, large text/UI components ≥ 3:1 in both themes; status never conveyed by color alone (pills include text, env switcher includes text).
- Forms: labels for all inputs, required indicated in text, errors identified in text and programmatically associated (3.3.1, 3.3.3); redundant entry avoided (3.3.7 — e.g. "Same as billing address"); accessible authentication (3.3.8) handled by F01 (passkeys, paste allowed).
- Consistent help (3.2.6): help menu at the same header location on every page.
- Dynamic content: live regions for toasts, notification arrivals, async validation, job completions; datagrids follow ARIA grid pattern with row/column headers.
- Motion: respects `prefers-reduced-motion` and `ui.reduced_motion`; no auto-playing animation > 5 s.
- Charts: every chart has a data table alternative ("View as table") and text summary.
- Zoom/reflow: usable at 400 % zoom (reflow to single column at 320 CSS px), no horizontal scroll except data tables.
- Testing: automated axe checks in CI for every route + manual screen-reader passes (NVDA+Firefox, VoiceOver+Safari) per release for top 20 flows.

### 12.18 Internationalization

UI localization is owned by **F26** (01 §17, 03 S-11, C-22). F25 hosts the client runtime (slice F26.3) and follows these rules:

- **UI language** = F01 `user_account.dashboard_language`, resolved by F26 §8.1; usable languages come from F26 `ui_locale` (no hard-coded list). `dashboard.context` embeds `ui_i18n.bootstrap` (language, formatting locale, direction, catalog manifest, overrides ETag). Switching language (user menu › Language, F26 §12.2) re-renders without reload and keeps unsaved forms.
- All UI strings, enum labels, nav labels (`label_i18n_key`), alert titles, activity sentences and assistant UI are F26 messages; staff notifications and activity are rendered per viewer from `{message_key, params}` (BR-F26-22). Org terminology overrides (F26 §12.4) apply to nav labels and the command palette.
- **Formatting**: dates, numbers, money via the F26 library in `user_account.locale`; money always with its currency; times in store timezone by default (BR-F25-52).
- **Content locale** (F05 environment locales) is separate: translatable fields show a locale switcher; the translation editor (F05) handles side-by-side editing; the UI never auto-translates merchant content. Content regions carry their own `lang`/`dir`.
- **RTL-ready** (BR-F26-40): logical CSS, mirrored icons, LTR isolation for codes; every route passes `en-XA`/`ar-XB` visual tests. No RTL UI language ships in v1.
- Server errors: show the server-rendered `message`; re-render from `message_key` when the client has the key (F26 BR-F26-54).
- i18n debug mode (F26 §12.7) is available in non-production environments.

### 12.19 Theming & dark mode

- Themes: light, dark, system (`ui.theme`); design tokens (color, spacing, radius, typography, elevation) with semantic names (`bg.surface`, `text.muted`, `status.critical`); both themes meet contrast rules.
- Environment colors (production red dot, staging amber, development blue, sandbox purple) are theme-aware tokens.
- Store branding: store logo (F05 `logo_asset_id` / `logo_dark_asset_id` per theme) in the store switcher; the dashboard chrome itself is not re-branded (white-label is out of scope v1).
- Density: comfortable (row 48 px) / compact (row 36 px) (`ui.density`), per-list override in views.
- App iframes receive `theme` in the handshake and `theme_changed` events (F04 bridge).

### 12.20 Responsive & mobile behaviour

| Breakpoint | Behaviour |
|---|---|
| ≥ 1280 px | Full layout: nav expanded, right rail visible |
| 1024–1279 px | Nav collapsed to icons by default; right rail cards move below main column on detail pages |
| 768–1023 px (tablet) | Nav as overlay drawer; lists show priority columns (registry `priority` 1–3) and a "More columns" horizontal scroll; bulk bar condensed into a menu |
| < 768 px (phone) | Header: hamburger, store/env pill (abbreviated), search icon, bell; lists render as cards (primary field, status pills, 2 secondary fields); detail pages single column with sticky action bar; forms full-width; modals become full-screen sheets |

Mobile-first supported flows (fully functional on phone): Home widgets (read), orders list/detail, fulfilment create (incl. tracking number entry & barcode scan via camera when available), refunds, returns processing, customer lookup, stock adjustments, notification inbox, command palette, assistant panel (full screen). Desktop-oriented editors (datagrids for prices/variants, journey builder, page type schema, translation side-by-side, home customize) show a read-only view with "Best edited on a larger screen" and still allow simple field edits.

### 12.21 App extension mounts (rendering of F04 `app_extension`)

| Mount (F04 catalog) | Where F25 renders it |
|---|---|
| `home.widget` | Home widget catalog "Apps" group; widget card with app icon + name; iframe height from `resize` (bounded by widget h) |
| `navigation.<section>` | Item at the end of the section (app icon + label); opens `/apps/{ns}/{key}` app page or new tab |
| `navigation.apps` | "Apps" nav section |
| `settings.page` | Settings hub "Apps settings" group |
| `command_palette.action` | Palette "Apps" group; `options.aliases` searchable; `options.views` limits to list routes |
| `*.detail.card` | Right rail card below core cards ("{App} · {label}" header, collapse) |
| `*.detail.tab` | Extra tab on the detail page |
| `*.detail.action` | Header "⋯" menu under "Apps" heading |
| `*.list.action` | List header secondary menu |
| `*.list.bulk_action` | Bulk action bar "Apps ▾" menu (disabled with reason when selection > `bulk_max`) |

Rendering rules: sandboxed iframe (`sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-downloads"`, separate origin), lazy-loaded when visible, skeleton until `ready` (timeout 10 s → "App didn't respond [Retry]"), errors isolated per extension, CSP `frame-src` limited to installed apps' origins, bridge per F04 §9.8.4 (handshake token, notify → F25 toasts, redirect validated against route table, confirm → F25 confirm dialog, refresh_view → refetch current entity). Extensions only render for viewers whose permissions satisfy the app's required permissions for that mount.

### 12.22 AI assistant panel

- Opens as right panel (⌘J or ✨ button); on mobile full-screen sheet. Header: "Assistant", conversation title (editable), history menu (list of conversations, new conversation), environment badge (production warning "Actions affect your live store"), close.
- Context chip row above the input: current page context (e.g. "Order #1042", "12 selected products", "Channel: PL") — removable; "Attach current draft" when a form is dirty (BR-F25-43).
- Input: multiline (Shift+Enter newline, Enter send), slash suggestions (example prompts per page), stop button while generating.
- Messages: assistant markdown with entity chips; tool activity rendered as collapsible "Used variant_list (37 results)" rows; **proposed action cards** for write tools: tool label, plain-language summary ("Create voucher 'VIP10' — 10 % off, 1 200 customers"), arguments table with diff vs current values, buttons **Confirm** / **Edit** (opens arguments editor or the relevant dashboard form pre-filled) / **Decline**; typed confirmation input when required (BR-F25-41); after execution, result with link to the affected entity and "Undo" when the operation offers it.
- Errors: tool errors shown with code and the assistant's suggestion; permission errors explain which permission is missing.
- Feedback: thumbs up/down per answer (stored in conversation, used for product quality metrics only).
- Disabled state: when `assistant:use` missing or assistant disabled for the environment: button hidden; when plan quota reached: panel shows upgrade notice.
- Privacy notice link in the panel footer (what data is sent to the model provider).

### 12.23 Setup guide UI

Widget and full page (`/setup`): header "Set up your store" + progress ring (e.g. 5/10); task list ordered as §8.8 — each row: status icon (done ✓ / todo ○ / skipped –), title, one-line description, CTA button ("Add product"), "Skip" (optional tasks), expandable help with docs link and short video. Completed tasks collapse into "Completed (5)". Dismiss "Hide setup guide" (per user; restorable from Help menu). Production vs non-production variants per §8.8.

### 12.24 Error & system pages

- 403 (BR-F25-14), 404 ("This order doesn't exist in Staging — it may be in another environment" with "Search all environments I can access" link that queries `entity.resolve_route` in sibling environments by external_reference/ID prefix), 500 (request id, retry, status page link), maintenance (F02 environment maintenance mode banner/page), plan-gated upsell page (feature description, required plan, "Upgrade" for billing managers, "Ask an admin" otherwise), session expired (re-auth modal preserving unsaved state).

---

## 13. Edge cases & failure modes

| Case | Behaviour |
|---|---|
| User's permissions change while the dashboard is open | `dashboard.context` re-fetched on `role_assignment.changed` (realtime) or on next 403; nav/actions re-render; dirty forms on now-forbidden pages show "Your access changed — changes can't be saved" |
| User removed from org mid-session | All API calls 401/403 → redirect to account page with notice |
| Environment switched to maintenance / being restored | Store dashboard shows maintenance page; switcher marks env unavailable |
| Channel in `context.channel_filter` deleted or (for restricted user) unassigned | Silently dropped; if empty → "All (allowed) channels" |
| Saved view references a removed column/filter key | Loaded with unsupported parts dropped + notice (§5.1.1) |
| Shared view owner leaves | View persists ownerless (BR-F25-22) |
| Two tabs editing the same entity | Second save gets CONFLICT → conflict dialog |
| Realtime connection drops | Fallback polling (notifications count 60 s, jobs 10 s while open); reconnect with backoff; badge "Live updates paused" |
| Notification flood (e.g. 5 000 low-stock events from an import) | Collapsing by group key; router rate-limits per user to 100 notifications/hour per alert type; excess counted into collapsed item |
| Email bounce for staff alerts | Suppressed 7 days + in-app warning (§8.6.2) |
| App widget slow/crashing | Isolated iframe; timeout state; other widgets unaffected |
| App tries to redirect to external URL without `new_tab` | Ignored + console warning in app dev mode |
| Assistant proposes action on entity user cannot modify | F04 returns PERMISSION_DENIED; card shows error; assistant explains |
| Assistant session expired during confirmation | `CONFIRMATION_EXPIRED`; card offers "Propose again" |
| Assistant in production with destructive bulk | Typed confirm required (BR-F25-41) |
| Very large lists (≥ 1 M rows) | Count shows "1 000 000+"; "Select all matching" runs F23 bulk op; export via F23 |
| Locale/UI language missing translations | English fallback per key |
| Browser offline | Offline banner; save disabled with reason; drafts kept in memory (not persisted) |
| Deep link to entity in another environment | 404 page with cross-environment search (§12.24) |
| Layout contains widget the user can't see | Omitted at render; layout unchanged |
| Setup guide detector query fails | Task shows "Couldn't check" state; doesn't block others |

## 14. Non-functional

- **Performance budgets**: initial dashboard load (shell + Home skeleton) < 2.0 s on 4G/mid-range laptop (LCP), JS for shell ≤ 300 KB gzipped (code-split per section); route transitions < 300 ms to first content (skeleton immediately); list page first page p95 < 800 ms end-to-end; command palette first results < 300 ms (stream); `dashboard.context` + `dashboard.navigation` p95 < 200 ms (cached per user/env 60 s, event-invalidated).
- **Realtime**: notification delivery in-app ≤ 5 s after event commit (p95); job progress updates ≤ 2 s.
- **Limits**: preferences ≤ 300 keys/user/env, value ≤ 16 KB; saved views ≤ 50 private per user per resource, ≤ 50 shared per resource; layouts ≤ 40 widgets; notifications retention default 90 days; inbox list page size 30; assistant: 30 messages/10 min/user, ≤ 25 tool calls/message, transcripts ≤ 2 MB.
- **Security**: CSP with strict `script-src` (nonces), `frame-ancestors 'none'` for the dashboard, `frame-src` limited to app origins; all state-changing calls carry CSRF protections appropriate to session auth (F01); no secrets in local storage (session in HttpOnly cookies per F01); clipboard copy of secrets only where explicitly designed (API key creation once).
- **Privacy**: assistant transcripts private to the user, retention configurable, excluded from exports; notification bodies avoid customer PII beyond order number & amount (customer names only for users with `customers:read`).
- **Browser support**: last 2 versions of Chrome, Edge, Firefox, Safari (desktop & iOS/Android mobile).
- **Observability**: client error reporting with request ids; performance telemetry (anonymized) per route.
- **Retention**: `staff_notification` per `store_settings.data_retention.staff_notification_days` (default 90); `assistant_conversation` 90 days default; saved views/preferences until user removal.

## 15. Acceptance criteria

- AC-F25-01 Given a user with only `orders:read` and `customers:read`, when loading the store dashboard, then the nav shows Home, Orders (Orders only, no Draft orders/Returns unless permitted), Customers (Customers, Customer groups, GDPR requests; Wishlists once it is built), and no Products/Marketing/Content/Analytics/Configuration sections except Staff alerts.
- AC-F25-01a Given a user with every permission, then the sidebar has 30 links and each opens a built page; Tags, Vouchers, Stock movements and Message templates are not among them but open from the header of their area and from ⌘K, with the area's link active.
- AC-F25-02 Given a staging environment, then every page shows the non-dismissible amber banner, the tab title starts with `[STAGING]`, and the environment pill reads "Staging".
- AC-F25-03 Given the user is on `/orders?filter=…` in production and switches to staging, then the route `/orders` with the same filter is opened in staging and the channel filter maps by channel slug.
- AC-F25-04 Given a user restricted to channel PL, then the channel filter lists only PL and cannot be cleared to other channels, and the orders list request always includes channel PL.
- AC-F25-05 Given a dirty product form, when the user clicks a nav item, then the unsaved-changes modal appears and navigation happens only after "Discard changes".
- AC-F25-05a Given the brands list, when the user clicks "New brand", then a centred dialog with the full brand form (the same form as editing) opens at `/catalog/brands?item=new` with no `/new` route; on Create it closes and a bottom-right toast lasting 10 s links to the brand, whose sheet opens on click (BR-F25-55).
- AC-F25-05b Given the brands list, when the user clicks a row, then a read-only side sheet with an Edit button opens, and Edit opens the edit dialog with Delete at the bottom left in red; ⌘-click opens `/catalog/brands?item={id}` in a new tab, which shows the same sheet over the list.
- AC-F25-05c Given a product form with unsaved changes, when the user creates a missing entity from one of its fields, then a dialog opens over the page, the route does not change and no tab opens; on save the dialog closes, the new entity is selected in the field and the unsaved changes are kept (BR-F25-56).
- AC-F25-05d Given the same form, when the user opens "Manage values" on an attribute and adds a value, then it happens in a dialog and the value can be chosen in the field right after, without a reload.
- AC-F25-06 Given user A and B load product P (version 5); A saves name; B saves description, then B's save auto-merges (no dialog) and the product has both changes (version 7).
- AC-F25-07 Given A and B both change the name, then B sees the conflict dialog with both names and can choose one.
- AC-F25-08 Given a saved view with `filter.status = ["unfulfilled"]` shared with role "Order manager", then members with that role see it in the Views menu and others do not.
- AC-F25-09 Given a user without `dashboard:manage_shared_views`, when calling `saved_view.create` with `visibility = shared`, then `PERMISSION_DENIED`.
- AC-F25-10 Given ⌘K and query "1042", then the first result is order #1042 (if it exists and the user can read it) within 300 ms.
- AC-F25-11 Given a `payment.dispute.opened` event for a channel the user can access and the user's preference in_app+slack, then within 5 s an unread critical notification exists for the user and a Slack message is sent to the configured target.
- AC-F25-12 Given 30 `stock.low` events within 1 hour for the same warehouse, then the user has 1 unread notification with `occurrence_count = 30` and (immediate email preference) at most 1 email in the 24 h collapse window.
- AC-F25-13 Given the same domain event is delivered twice to the router, then only one notification exists per recipient (idempotency).
- AC-F25-14 Given preference `delivery = daily_digest` for `order.new`, when 12 orders arrive, then no immediate emails are sent and one digest email listing 12 orders is sent at 08:00 user time.
- AC-F25-15 Given a user with personal layout absent and role "Order manager" layout defined, then `dashboard_layout.get` returns the role layout with `resolved_from = role`.
- AC-F25-16 Given a layout with overlapping widgets, then `LAYOUT_OVERLAP`.
- AC-F25-17 Given a widget requiring `analytics:read` and a user without it, then the widget is not rendered and its data endpoint returns `PERMISSION_DENIED`.
- AC-F25-18 Given a new production environment with no data, then the setup guide shows tasks 1–9 and 13 as todo; after creating an active product with a published, priced listing, task 3 becomes done.
- AC-F25-19 Given an import job running, then the job tracker shows progress updates at least every 2 s and a toast appears on completion with result counts.
- AC-F25-20 Given the assistant proposes `voucher_create`, then nothing is created until the user confirms; after confirmation the voucher exists and the audit log entry references the MCP session.
- AC-F25-21 Given the user lacks `discounts:write`, when the assistant tries `voucher_create`, then the tool is not in the session's tool list (or returns PERMISSION_DENIED) and the assistant explains the missing permission.
- AC-F25-22 Given an app with a `order.detail.card` extension, when opening an order, then the card iframe renders in the right rail, receives the handshake with `{order_id}` context, and a `notify` message shows a toast.
- AC-F25-23 Given keyboard-only navigation, then every Home widget can be moved and resized in customize mode without a mouse.
- AC-F25-24 Given dark mode, then all text/background token pairs meet 4.5:1 (automated contrast test).
- AC-F25-25 Given a phone viewport (375 px), then the orders list renders as cards and an order can be fulfilled with tracking number entry.
- AC-F25-26 Given the user's `dashboard_language = pl`, then UI strings are Polish while product names show in the environment default content locale.
- AC-F25-27 Given a production bulk delete of 25 products, then a typed confirmation is required; in staging a simple confirm.
- AC-F25-28 Given a direct URL to `/settings/taxes` without `taxes:read`, then the 403 page is shown and no taxes API call is made.

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F25.1 Shell & routing** | Org & store shells, route model (§8.2), header (store/env switchers, banners), `dashboard.context`, `dashboard.switch_targets`, error pages, theming tokens, i18n framework; `apps/admin` scaffold with React Compiler, the 05 §9 ESLint preset in CI, `apps/admin/CLAUDE.md` and the agent lint hook (05 §13) | F01 (session, user), F02 (orgs/stores/envs, permissions) | AC-F25-02, 03, 28 |
| **F25.2 Navigation & permission-aware UI** | Nav data model, `dashboard.navigation` with badges & plan gating, hide/disable rules library, read-only mode | F25.1, F03 entitlements | AC-F25-01 |
| **F25.3 Org dashboard screens layout** | Org IA pages (layout & navigation; content forms by F01–F04 slices), personal account shell | F25.2, F01/F02/F03/F04 screens | All org routes reachable |
| **F25.4 List page framework** | List registry, table component (virtualized), filter builder & chips, column chooser, density, pagination, bulk bar, inline edit, export link, states | F25.2, F04 API conventions | Orders list stub passes keyboard & a11y tests |
| **F25.5 Saved views & preferences** | `saved_view`, `user_preference`, ops, Views menu UI, pinned nav items, recent items | F25.4 | AC-F25-08, 09 |
| **F25.6 Detail/form framework** | Detail layout, save bar, dirty tracking, unsaved guard, error mapping (§8.11), conflict auto-merge & dialog, history panel (`history.list`), metadata editor | F25.2, F02 audit | AC-F25-05, 06, 07 |
| **F25.7 Shared input components** | Rich text editor, asset picker (F09), address form (F05.1), money input, entity pickers, date pickers, confirm dialogs, detail sheet and create/edit dialog shell (§12.8.1: `Sheet` widths, row-click and `?item=` / `&edit=1` deep links, footer-left Delete, after-create toast, picker hand-off) | F25.6, F09, F05.1 | Component a11y suite green |
| **F25.8 Channel filter context** | Header channel filter, restricted-user rules, list integration, env-switch mapping by slug | F25.4, F05.3 | AC-F25-04 |
| **F25.9 Notification inbox & router** | `staff_notification`, router consuming events with F05 catalog/prefs, collapsing, realtime channel, inbox drawer, email/Slack dispatch, digests, org-level alerts | F25.1, F05.13, F04 event bus, F24 Slack (optional) | AC-F25-11..14 |
| **F25.10 Home & layouts** | `dashboard_layout`, widget framework, customize mode, catalog (widgets backed by module ops; stubs until modules exist), role/env defaults | F25.6, F22 widget data (stub ok) | AC-F25-15..17, 23 |
| **F25.11 Setup guide** | Detectors (§8.8) with module adapters (stub until modules land), widget & page | F25.10, F05, F07, F10, F12, F16, F17, F19, F04 | AC-F25-18 |
| **F25.12 Command palette** | Palette UI, `command.actions` registry, F22 `admin_search.query` integration, recent items, go-to & action modes | F25.2, F22 admin search (fallback: per-module list search) | AC-F25-10 |
| **F25.13 Job tracker & toasts** | `job.list/get/cancel` adapters per source, realtime `jobs:{env}`, tracker UI, toasts system | F25.1, F23 (and others as they land) | AC-F25-19 |
| **F25.14 Activity feed** | `activity.list`, feed page & widget | F02 audit | Feed shows collapsed entries |
| **F25.15 App extension mounts** | Rendering of all F04 mounts, iframe sandbox, bridge host side | F04.21, F25.6, F25.10, F25.12 | AC-F25-22 |
| **F25.16 AI assistant panel** | `assistant_conversation`, assistant ops, streaming UI, proposed action cards & confirmations over F04 MCP (`auth_type=dashboard`), context chips | F04 MCP server & confirmation flow, F25.6 | AC-F25-20, 21 |
| **F25.17 Responsive & mobile flows** | Breakpoint layouts, card lists, mobile fulfilment flow | F25.4, F25.6, F18 | AC-F25-25 |
| **F25.18 Accessibility & i18n hardening** | axe CI, manual SR passes, shortcut help, reduced motion, translations for initial UI languages | all F25 slices | AC-F25-23, 24, 26 |

## 17. Open questions

1. **NEW table** `assistant_conversation` (prefix `asc`) — add to registry; alternatively store transcripts client-side only (no server persistence).
2. **`staff_notification` scope**: org-level notifications need `environment_id NULL` + `organization_id` (registry says E). Confirm the G/O/E mixed scope or introduce a separate `org_notification` table.
3. **NEW permission resources** `dashboard` (`dashboard:manage_shared_views`, `dashboard:manage_layouts`) and `assistant` (`assistant:use`) — add to registry §5 and F02 catalog.
4. **Section naming**: the brief names the catalog section "Products"; F04 mount keys and F07/F08 docs say "Catalog". The dashboard is built with section key `catalog` and label "Catalog"; §12.2 follows it. Confirm the label.
5. **Assistant enablement settings** (BR-F25-42): where do org/env-level toggles live — F02 organization/environment settings (proposed) or F05 `store_settings`?
6. **Org-level alert preferences** stored in `user_preference` key `notifications.org_alerts` rather than F05 `staff_notification_preference` (which is environment-scoped) — confirm.
7. **Model provider & data residency** for the assistant (EU region environments must use an EU-hosted model endpoint?) — platform decision.
8. **Mobile app**: native apps (push notifications for staff alerts) are out of scope v1; web push for staff notifications could be added cheaply — include?
9. **White-labelled dashboard** for agencies (custom domain, logo on dashboard chrome) — out of scope v1; confirm.
