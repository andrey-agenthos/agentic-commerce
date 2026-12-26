# F26 — UI Localization (multi-language dashboards & platform text)

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. This module defines **S-11 (UI localization)**. Contracts and decisions that amend this doc: **C-22, R-23, C-26, R-31**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Owner module:** F26 · **Layer:** 0 Platform core · **Dashboards:** Org + Store + Platform console · **Normative references:** `01-conventions.md` §11, §12, §17; `02-entity-registry.md` (F26 tables); `03-cross-module-contracts.md` S-11, C-22, R-23
>
> Tables owned: `ui_locale`, `ui_namespace`, `ui_message`, `ui_translation`, `ui_glossary_term`, `ui_catalog_build`, `ui_message_override`.

---

## 1. Summary

**Purpose.** Every piece of text the platform itself shows to people — both dashboards, sign-in pages, staff emails, notifications, activity and audit sentences, API error messages, enum labels, permission names, plan names, connector and app catalog texts — must be available in several languages, and the platform must be able to add a language without changing code. F26 is the core service that makes this possible. It owns:

1. The **UI locale registry**: which languages the platform UI speaks, how complete each one is, its text direction, plural rules and fallback chain.
2. **Message catalogs**: every UI string has a stable **message key** with an English **source text** in ICU MessageFormat, translator context and placeholder types; translations per locale; compiled, versioned catalog builds served from the CDN per platform release.
3. **Runtime resolution** for the dashboard (client) and for the server (API errors, emails, deferred messages): language negotiation, fallback chain, formatting of numbers, dates, money, units and lists by the user's **formatting locale**.
4. **Deferred rendering**: anything shown later (notifications, activity, audit, job results, problems) is stored as `message_key + params`, never as rendered text, so each viewer sees it in their own language.
5. **Overrides**: organizations may rename selected UI terms (terminology overrides, e.g. "Products" → "Items"); environments may override **storefront-facing error messages** for any of their content locales.
6. **Translation management**: platform-console tooling for translators (import/export XLIFF/JSON/PO, TMS connector, glossary, review, completeness gates per release), pseudo-locales for QA, CI rules that keep the codebase localizable.

**In scope.** UI language of the Organization dashboard, the Store dashboard, the platform console, auth pages, platform-originated emails to platform users (staff), staff notifications and digests, server-generated messages (errors, validation, warnings, job results), system labels (enums, permissions, system roles, navigation, settings cards, plan/feature names, alert catalog, event-type descriptions), app & connector catalog texts, the AI assistant's reply language, storefront-facing error messages returned by the Storefront API.

**Out of scope.**

| Not here | Owner |
|---|---|
| Merchant content translation (product names, descriptions, pages, SEO, menus …) — **content locales** | F05 (translation model), owning modules (`*_translation` tables) |
| Customer-facing messages (order confirmation, abandoned cart, marketing) — written by merchants per content locale | F19 templates |
| The merchant's own storefront UI | Merchant (headless); F26 only provides the `storefront_messages` catalog for API error texts |
| Developer documentation & API reference language | English only in v1 (docs site) |
| MCP tool names/descriptions | English only (R-23: LLM tool selection is more reliable with one language); MCP *error messages* follow the user's language |
| Shipping an RTL UI language | Not in v1 — but the dashboards must be **RTL-ready** (BR-F26-40) so adding Arabic/Hebrew is a translation task, not a refactor |

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F01 | `user_account.dashboard_language` (UI language), `user_account.locale` (formatting locale), `date_format`, `timezone`; pre-auth pages; staff email sending uses F26 rendering (C-22) |
| Requires | F02 | `platform_release` (catalog builds are per release), `organization.default_ui_language` (C-22), audit for override changes, platform-staff roles for the console |
| Requires | F03 | Entitlement `ui.terminology_overrides` (org overrides), `ui.storefront_message_overrides.max` |
| Requires | F04 | Operation registry, `Accept-Language` handling in the gateway, error envelope (`message_key`, `params`), app manifest `locales`, iframe context token, MCP exposure |
| Requires | F09 | CDN/object storage for compiled catalogs and translator screenshots |
| Consumed by | **all modules** (S-11) | Every module registers its namespace and keys, uses keys for every user-facing string and enum label, returns error `message_key` + `params`, stores deferred messages as key + params |
| Consumed by | F25 | Client runtime: catalog loading, language switching without reload, `lang`/`dir` attributes, formatting helpers, i18n debug mode |
| Consumed by | F24, F04 | Localized connector-definition texts and marketplace listings |
| Consumed by | F19 | Staff-facing notification texts (not customer templates) |

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **UI language** | The language of platform UI text for one user: `user_account.dashboard_language` (F01). Must be a `ui_locale` with status `beta` or `ga` (or `alpha`/pseudo when allowed). |
| **Formatting locale** | The CLDR locale used to format and parse numbers, dates, times, money, units and lists for one user: `user_account.locale` (F01). Independent of the UI language (e.g. English UI with Polish formats `1 249,00 zł`, `02.12.2026`). Any CLDR locale is allowed. |
| **Content locale** | A language of merchant content in an environment (F05). Never affected by the UI language. |
| **Source locale** | `en`. Every message is authored in English first. |
| **Message key** | Stable identifier of one UI string, e.g. `orders.detail.refund_button`. Format in BR-F26-01. |
| **Namespace** | First key segment; one per module or shared area (`shell`, `orders`, `errors`, …). Catalogs are split and lazy-loaded by namespace. |
| **Source text** | English ICU MessageFormat string for a key, e.g. `{count, plural, one {# order} other {# orders}}`. |
| **Translation** | Text of one key in one locale, with a workflow status. |
| **Catalog build** | Compiled, immutable JSON bundle of one namespace × locale × platform release, served from the CDN with a content hash. |
| **Fallback chain** | Ordered list of locales tried when a key is missing, e.g. `pt-BR → pt → en`, `de-AT → de → en`. Always ends with `en`. |
| **Deferred message** | A message rendered at read time from `message_key + params` (notifications, activity, job results), so each viewer sees their own language. |
| **Terminology override** | An org-level replacement of an **overridable** key's text in one locale ("Products" → "Items"). |
| **Storefront message** | Text of a shopper-facing error returned by the Storefront API (`storefront.errors.*`); overridable per environment and content locale. |
| **Pseudo-locale** | Generated test locale: `en-XA` (accented, +35 % length, bracketed — finds hard-coded and truncated strings) and `ar-XB` (right-to-left mirrored — finds RTL layout bugs). |
| **Completeness** | Share of active keys of a namespace with an accepted translation in a locale (§8.6). |
| **Locale status** | `planned → alpha → beta → ga → deprecated` (§7.1). |

## 4. User stories

**Staff (any dashboard user)**
- US-F26-01 As a staff member I choose Polish as my dashboard language and every screen, toast, validation message, email and notification I receive is in Polish.
- US-F26-02 As a staff member in Germany using an English UI, I set my formats to German so dates read `02.12.2026` and prices `1.249,00 €`, and I can type `1249,5` into a price field.
- US-F26-03 As a staff member I switch language from the user menu and the dashboard re-renders instantly without losing my unsaved form.
- US-F26-04 As a staff member I open the login page from an invitation and it is already in my organization's default language; I can change it in the footer.
- US-F26-05 As a staff member I see "New order #1042 from Anna" in my notification inbox in Polish while my colleague sees the same notification in English.
- US-F26-06 As a staff member using a Beta language I see a "Beta" badge in the language picker and any untranslated string appears in English, never as a raw key.

**Organization owner / admin**
- US-F26-10 As an org admin I set the organization default language to Polish so invitations, billing emails and new members start in Polish.
- US-F26-11 As an org admin on an Enterprise plan I rename "Customers" to "Clients" and "Products" to "Items" in English and Polish for my whole team.
- US-F26-12 As an org admin I see which of my renamed terms became outdated after a platform release and fix them.

**Merchant / developer**
- US-F26-20 As a developer of a headless storefront I receive Storefront API error messages in the shopper's language (`locale=cs-CZ`) and can override "Only {available} left in stock" per language for my brand voice.
- US-F26-21 As an app developer I ship my app's name, permission explanations and dashboard extension labels in several languages via the manifest and receive the user's UI language and formatting locale in the iframe context.
- US-F26-22 As an app developer I switch my user preference to the pseudo-locale `en-XA` to see whether my extension's layout survives long translations.

**Platform localization team (platform console)**
- US-F26-30 As a localization manager I see completeness per language and namespace before a release and which new keys still need translation.
- US-F26-31 As a translator I translate keys in context (translator note, screenshot, placeholders, max length, glossary hints) and the editor rejects broken ICU or missing plural forms.
- US-F26-32 As a localization manager I sync strings with our TMS (Crowdin/Lokalise/Phrase) and publish catalogs without a code deployment.
- US-F26-33 As a localization manager I promote Dutch from Beta to GA once it passes the completeness and review gates.

**AI agent (MCP)**
- US-F26-40 As an AI agent acting for a Polish user, I receive error messages in Polish (from the user's OAuth identity) while tool descriptions stay English.

## 5. Data model

All F26 tables are **global (G)** except `ui_message_override` (O, optional `environment_id`). Global tables are written only by the platform (release pipeline, platform console); tenants read compiled catalogs, not these tables.

### 5.1 `ui_locale` (G, PK `code`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `code` | text | N | | PK; BCP-47 (`en`, `pl`, `de`, `pt-BR`, `en-XA`, `ar-XB`) | |
| `english_name` | text | N | | ≤ 64 | "Polish" |
| `native_name` | text | N | | ≤ 64 | "Polski" — shown in pickers |
| `direction` | enum(ltr\|rtl) | N | `ltr` | | Sets `<html dir>` |
| `status` | enum(planned\|alpha\|beta\|ga\|deprecated) | N | `planned` | §7.1 | |
| `fallback_chain` | text[] | N | `'{en}'` | each ∈ `ui_locale.code`; last element `en`; no cycles; ≤ 4 | |
| `plural_categories` | text[] | N | | ⊆ {zero, one, two, few, many, other}; contains `other`; from CLDR | Used to validate plural branches (pl: one, few, many, other) |
| `ordinal_categories` | text[] | N | | as above | `selectordinal` validation |
| `surfaces` | text[] | N | `'{dashboard,emails,api_messages}'` | ⊆ {dashboard, emails, api_messages, storefront_messages, platform_console} | Where this locale may be used. `storefront_messages` locales may exist without a dashboard (e.g. `cs`, `uk`) |
| `is_pseudo` | boolean | N | false | | `en-XA`, `ar-XB` |
| `visibility` | enum(everyone\|opt_in\|internal) | N | `internal` | | `opt_in` = shown when user enables "Show test languages" (pseudo-locales); `internal` = platform staff only |
| `completeness` | jsonb | N | `'{}'` | `{namespace: decimal 0..1}` + `"_dashboard"`, `"_overall"` | Cache, recomputed on catalog build (§8.6) |
| `reviewed_completeness` | jsonb | N | `'{}'` | same shape | Share with status `reviewed`/`approved` |
| `ga_since_version` | text | Y | | FK → `platform_release.version` | |
| `deprecated_at` | timestamptz | Y | | | |
| `deprecation_target` | text | Y | | FK → `ui_locale.code` | Users are moved here when removed |
| `help_center_base_url` | text | Y | | https | Localized help center; NULL → English help |
| `sort` | smallint | N | 100 | | Picker order |
| `created_at`, `updated_at` | timestamptz | N | now() | | |

Seed (v1): `en` (ga, source), `bs`, `hr`, `sr` (user decision 2026-12-22, 90 D8), `pl`, `de`, `fr`, `es`, `it`, `nl`, `pt-BR`, `ja` (target: ga at launch for `bs`, `hr`, `sr`, `pl`, `de`; beta for others until gates pass — §6.6), pseudo `en-XA`, `ar-XB` (opt_in). Storefront-message-only locales: `cs`, `sk`, `uk`, `hu`, `ro`, `sv`, `da`, `fi`, `nb`, `lt`, `lv`, `et`, `pt`, `el`, `bg`, `sl` (surfaces `{storefront_messages}`; machine-translated + reviewed core set).

| `code` | `english_name` | `native_name` | `fallback_chain` | `plural_categories` | `ordinal_categories` | `sort` |
|---|---|---|---|---|---|---|
| `bs` | Bosnian | Bosanski | `{en}` | one, few, other | other | 3 |
| `hr` | Croatian | Hrvatski | `{en}` | one, few, other | other | 4 |
| `sr` | Serbian (Latin) | Srpski (latinica) | `{en}` | one, few, other | other | 5 |

All three have the surfaces `{dashboard, emails, api_messages, storefront_messages}`. A missing text falls back to English, never to one of the other two languages. `sr` is Serbian in **Latin** script; Serbian in Cyrillic would be a separate locale `sr-Cyrl` (OQ-F26-07). The storefront messages of all three are already built (F26.8 part, `beta` for the first merchant); the dashboard surfaces and `ga` come with F26.5.

### 5.2 `ui_namespace` (G, PK `key`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `key` | text | N | | PK; `^[a-z][a-z0-9_]{1,31}$` | `orders` |
| `owner_module` | text | N | | `F01`…`F26` | Module responsible for the strings |
| `surface` | enum(dashboard\|emails\|api_messages\|storefront_messages\|platform_console\|shared) | N | | | Drives which locales must cover it |
| `load` | enum(eager\|route\|on_demand) | N | `route` | | `eager` = in the shell bundle (`shell`, `errors`, `enums_core`) |
| `description` | text | Y | | | |

Registered namespaces (v1): `shell` (F25), `home` (F25, the home page and its widgets), `errors` (shared error codes, F04), `enums_core` (shared enum labels), `auth` (F01), `org` (F02), `billing` (F03), `developers` (F04), `settings` (F05), `attributes` (F06), `products` (F07), `catalog` (F08), `media` (F09), `inventory` (F10), `merch` (F11), `pricing` (F12), `discounts` (F13), `customers` (F14), `checkout` (F15), `payments` (F16), `shipping` (F17), `orders` (F18), `automation` (F19), `campaigns` (F19, merchant-facing campaign screens in plain language, F19 §8.20), `loyalty` (F20), `content` (F21), `analytics` (F22), `data` (F23), `integrations` (F24), `i18n` (F26), `emails_staff` (platform emails to staff, all modules), `notifications` (staff alerts, F05/F25), `activity` (activity & audit sentences, F02/F25), `assistant` (F25), `storefront` (storefront-facing API messages, all modules), `console` (platform console), `hosted_checkout` (F30 hosted checkout page, added with F30.3).

### 5.3 `ui_message` (G, PK `key`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `key` | text | N | | PK; BR-F26-01 | `orders.detail.refund_button` |
| `namespace` | text | N | | FK → `ui_namespace.key`; = first segment of `key` | |
| `source_text` | text | N | | valid ICU (§8.3); ≤ 4 000 | English text |
| `source_hash` | text | N | | sha256 of normalized `source_text` + `placeholders` | Detects outdated translations |
| `description` | text | N | | 10–1 000 chars | **Translator context** (mandatory): where it appears, what the placeholders mean, tone |
| `placeholders` | jsonb | N | `'[]'` | `[{name, type, example}]`; `type` ∈ (string, number, integer, money, date, time, datetime, relative_time, unit, list, enum_ref, plural, select, tag) | Typed arguments; translations must use exactly these |
| `allowed_tags` | text[] | N | `'{}'` | ⊆ {b, i, code, link, br, kbd} | Rich text tags (§8.3); rendered as components, never raw HTML |
| `max_length` | smallint | Y | | 1–4 000 | UI constraint (buttons, tabs); validated on translations and overrides (rendered length with example params) |
| `ui_element` | enum(button\|label\|title\|heading\|tooltip\|placeholder\|message\|toast\|email_subject\|email_body\|enum_label\|aria\|other) | N | `other` | | Shown to translators |
| `is_overridable` | boolean | N | false | | Org terminology overrides allowed (nav labels, entity nouns, page titles, empty-state texts) |
| `override_scope` | enum(none\|org\|environment) | N | `none` | `environment` only for namespace `storefront` | |
| `screenshot_asset_url` | text | Y | | https (platform CDN) | Captured by the visual test pipeline |
| `status` | enum(active\|deprecated\|removed) | N | `active` | | `deprecated` still shipped; `removed` excluded from builds |
| `introduced_in_version` | text | N | | FK → `platform_release.version` | |
| `deprecated_in_version` | text | Y | | | |
| `invalidate_on_change` | boolean | N | false | | When the source changes meaningfully but the key is kept (discouraged): translations stop being served until updated |
| `created_at`, `updated_at` | timestamptz | N | now() | | |

Indexes: `(namespace, status)`, trigram on `source_text` (console search), `(introduced_in_version)`.

### 5.4 `ui_translation` (G)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `message_key` | text | N | | PK part; FK → `ui_message.key` ON DELETE CASCADE | |
| `locale` | text | N | | PK part; FK → `ui_locale.code`; ≠ `en`; not pseudo | |
| `text` | text | N | | valid ICU; same placeholders; plural branches cover `ui_locale.plural_categories`; ≤ max_length (rendered) | |
| `status` | enum(machine\|draft\|translated\|reviewed\|approved) | N | `draft` | §7.2 | |
| `source_hash` | text | N | | = `ui_message.source_hash` at translation time | Mismatch ⇒ **outdated** |
| `origin` | enum(human\|machine\|tms\|import) | N | | | |
| `translator_ref` | text | Y | | platform staff id or vendor/TMS user handle | |
| `reviewer_ref` | text | Y | | | |
| `tms_external_id` | text | Y | | | |
| `comment` | text | Y | | ≤ 1 000 | Translator ↔ reviewer notes |
| `updated_at` | timestamptz | N | now() | | |

Indexes: `(locale, status)`, `(locale, message_key)` covering `source_hash`.

### 5.5 `ui_glossary_term` (G, prefix `ugt`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `term` | text | N | | ≤ 120 | English term: "fulfillment", "voucher", "channel" |
| `locale` | text | N | | FK → `ui_locale.code` | |
| `translation` | text | Y | | ≤ 120; NULL iff `do_not_translate` | "realizacja", "kod rabatowy", "kanał" |
| `do_not_translate` | boolean | N | false | | "Saleor", "MCP", "API", "SKU", "Webhook" |
| `part_of_speech` | text | Y | | | |
| `notes` | text | Y | | ≤ 1 000 | |
| UNIQUE `(lower(term), locale)` | | | | | |

### 5.6 `ui_catalog_build` (G, prefix `ucb`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `platform_version` | text | N | | FK → `platform_release.version` | |
| `locale` | text | N | | FK → `ui_locale.code` | |
| `namespace` | text | N | | FK → `ui_namespace.key` | |
| `revision` | integer | N | 1 | | Re-publishing translations for the same release creates a new revision (no code deploy) |
| `content_hash` | text | N | | sha256 | Part of the URL |
| `url` | text | N | | `https://cdn…/i18n/{version}/{locale}/{namespace}.{hash}.json` | Immutable |
| `message_count` | integer | N | | | Active keys in namespace |
| `translated_count` | integer | N | | | Served from this locale (not fallback) |
| `completeness` | numeric(5,4) | N | | | |
| `status` | enum(building\|published\|superseded\|failed) | N | `building` | | |
| `error` | jsonb | Y | | | Validation failures |
| `built_at`, `published_at` | timestamptz | | | | |

UNIQUE `(platform_version, locale, namespace, revision)`. A **manifest** per `(platform_version, locale)` lists the latest published build per namespace (`/i18n/{version}/{locale}/manifest.json`, cached 60 s).

### 5.7 `ui_message_override` (O, optional E; prefix `umo`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | uuidv7 | PK | |
| `organization_id` | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| `environment_id` | uuid | Y | | FK → environment.id ON DELETE CASCADE; NOT NULL iff message `override_scope = environment` | Storefront messages are per environment |
| `locale` | text | N | | org scope: `ui_locale` with surface `dashboard`; env scope: any content locale enabled in that environment (F05) | |
| `message_key` | text | N | | FK → `ui_message.key`; `is_overridable` / `override_scope` must match scope (`NOT_OVERRIDABLE`) | |
| `text` | text | N | | validated like a translation (§8.3), plus `≤ max_length × 1.5` | |
| `source_hash_at_override` | text | N | | | Outdated detection |
| `status` | enum(active\|outdated\|invalid) | N | `active` | §7.3 | |
| `created_by`, `updated_by` | uuid | N | | FK → user_account.id | |
| `created_at`, `updated_at` | timestamptz | N | now() | | |
| `version` | integer | N | 1 | | Optimistic locking |

UNIQUE `(organization_id, coalesce(environment_id, '00000000-…'), locale, message_key)`. Indexes `(organization_id, locale, status)`, `(environment_id, locale)`.
Limits: ≤ 2 000 org-scope overrides per org (entitlement `ui.terminology_overrides` required); ≤ 5 000 env-scope overrides per environment (all plans). Env-scope rows follow S-04 (clone, reset `full` keeps them? — **kept** like configuration; promotable as `storefront_config`, C-22).

### 5.8 Columns owned by other modules (C-22)

| Table.column | Owner | Definition |
|---|---|---|
| `user_account.dashboard_language` | F01 | text NOT NULL default resolved at sign-up (§8.1); FK-like check ∈ `ui_locale.code` with surface `dashboard` and status ∈ (alpha if internal, beta, ga) or pseudo when `show_test_languages` |
| `user_account.locale` | F01 | Formatting locale; any valid CLDR locale; default = `dashboard_language` + browser region |
| `user_account.show_test_languages` | F01 (NEW) | boolean default false; shows `opt_in` pseudo-locales in the picker |
| `user_account.numbering_system` | F01 (NEW) | enum(locale_default\|latn) default `locale_default` |
| `organization.default_ui_language` | F02 (NEW) | text NOT NULL default `en`; ∈ GA/beta dashboard locales; used for invitations, org-wide emails without a user, new members' initial language |
| `app.manifest.locales` | F04 | `{ "<locale>": { "name", "description", "permissions_reason": {code: text}, "extensions": {key: label} } }` |
| `integration_definition` texts | F24 | `name_key`, `summary_key`, `description_key` (namespace `integrations`) for platform-curated definitions; custom definitions keep plain text |

### 5.9 ER diagram

```mermaid
erDiagram
    ui_namespace ||--o{ ui_message : contains
    ui_message ||--o{ ui_translation : "translated as"
    ui_locale ||--o{ ui_translation : "in"
    ui_locale ||--o{ ui_glossary_term : "glossary"
    ui_locale ||--o{ ui_catalog_build : "built for"
    ui_namespace ||--o{ ui_catalog_build : "built for"
    platform_release ||--o{ ui_catalog_build : "per release"
    organization ||--o{ ui_message_override : "terminology"
    environment |o--o{ ui_message_override : "storefront messages"
    ui_message ||--o{ ui_message_override : "overridden"
    ui_locale ||--o{ user_account : "dashboard_language"
    ui_locale ||--o{ organization : "default_ui_language"
```

## 6. Business rules & invariants

### 6.1 Authoring (S-11, applies to every module)

- **BR-F26-01** Key format `^[a-z][a-z0-9_]{1,31}(\.[a-z0-9_]+){0,4}\.([a-z0-9_]+|[A-Z][A-Z0-9_]*)$`: `<namespace>.<area>.<name>[.<qualifier>…]`, three to six segments, e.g. `orders.list.empty_title`, `customers.enum.customer_status.disabled`, `storefront.errors.INSUFFICIENT_STOCK`. Error codes keep their UPPER_SNAKE spelling as the last segment, and only in namespace `errors` the key may have two segments (`errors.INSUFFICIENT_STOCK`). *(Amended in F26.1: the earlier pattern `{2,5}` rejected `errors.<CODE>` and upper-case codes.)* Keys are never computed at runtime from user data; they may be computed from **enum values** only via the enum label convention (BR-F26-05).
- **BR-F26-02** **No hard-coded user-facing strings** in dashboard code, server responses, emails, PDFs or notifications. CI lint fails the build on string literals in JSX/templates outside an allow-list (test ids, CSS classes, URLs, keyboard key names) (§8.8).
- **BR-F26-03** **No concatenation** of translated fragments and no plural logic in code. Whole sentences are one message with ICU arguments; lists use the `list` placeholder type (Intl.ListFormat); counts use `plural`.
- **BR-F26-04** **Meaning is immutable per key.** A change in meaning requires a new key (old one deprecated). Wording fixes keep the key; `source_hash` changes, translations become **outdated** but remain served (unless `invalidate_on_change`), and appear in the translator queue.
- **BR-F26-05** **Enum labels.** Every enum value visible in a UI has a key `<ns>.enum.<enum_name>.<value>` (e.g. `orders.enum.payment_status.partially_refunded`). APIs return enum **codes**; dashboards localize them. CI checks that every enum in the operation registry (F04) that is marked `ui_visible` has labels for all values.
- **BR-F26-06** **Permission & role labels.** Every permission code has `org.permission.<resource>.<action>.label` and `.description`; system roles have `org.role.<key>.name/.description`. Custom role names are merchant text and never translated.
- **BR-F26-07** **Translator context is mandatory**: `description` ≥ 10 chars, every placeholder has an example, `ui_element` set, `max_length` set for `button`, `tab`, `label`, `email_subject` (≤ 78).
- **BR-F26-08** Placeholders are **named** (`{customer_name}`, never `{0}`) and **typed**; money is a single `money` argument (`{amount}` rendered with its currency), never "amount + currency symbol" in text.
- **BR-F26-09** User-provided values in placeholders (names, product titles) are inserted as plain text (escaped); only `allowed_tags` are rendered as components; `link` tags receive their `href` from code, never from the translation.

### 6.2 Language & locale resolution

- **BR-F26-10** **Dashboard UI language** (authenticated) = first match of: `user_account.dashboard_language` if usable (status beta/ga, or alpha for platform staff, or pseudo with `show_test_languages`) → `organization.default_ui_language` → `en`. If the user's language is deprecated, they are moved to `deprecation_target` on the next sign-in and see a notice.
- **BR-F26-11** **Pre-auth pages** (sign-in, sign-up, invitation accept, password reset, SSO errors): `?lang=` query → `ui_lang` cookie → the invitation's/token's stored language (org default at send time) → RFC 4647 *lookup* of `Accept-Language` against usable locales → `en`. The language chosen at sign-up becomes `dashboard_language`.
- **BR-F26-12** **Formatting locale** = `user_account.locale` (any CLDR locale). Defaults at sign-up to `dashboard_language` + region from `Accept-Language` (e.g. `pl-PL`). **For `sr` the default always names the script: `sr-Latn-<region>`** (e.g. `sr-Latn-BA`, also when the region is unknown: `sr-Latn`), because CLDR formats plain `sr` in Cyrillic (`22. децембар 2026.`, `КМ`). A code path that derives a formatting locale from the UI language, such as `ui_i18n.bootstrap` or a server-rendered text without a user, applies the same mapping. `date_format` preference overrides the date pattern; `numbering_system = latn` forces Latin digits. Timezone is separate (F01/F25).
- **BR-F26-13** **Server-rendered text language** for a request: dashboard session → the user's UI language (the dashboard sends `Accept-Language` explicitly); OAuth/MCP token → the token user's UI language unless `Accept-Language` is sent; secret API keys and app tokens → `Accept-Language` if present else `en`; Storefront API → `locale` argument → `Accept-Language` → the channel's default content locale (F05) → `en`, resolved against `storefront_messages` locales and environment overrides.
- **BR-F26-14** **Emails to platform users** (F01 auth emails, invitations, staff alerts and digests, billing emails to a member) are rendered in the recipient's `dashboard_language`; emails to an address without a user account (invitations, billing contact) use `organization.default_ui_language` (invitations may choose a language in the invite modal). Subject and body come from namespace `emails_staff`.

### 6.3 Fallback & rendering

- **BR-F26-20** **Resolution order for a key** in locale L for org O (and environment E for storefront messages): active override (E then O scope as applicable) → translation in L with status ∈ servable(L) → same for each locale in L's `fallback_chain` → English source. Servable statuses: GA/beta locales serve `translated`, `reviewed`, `approved` (outdated ones included, BR-F26-04); alpha locales also serve `machine` and `draft`; storefront-message-only locales serve `machine` and above (machine text for shoppers is better than English; merchants can override it, §12.5).
- **BR-F26-21** **Raw keys are never shown** in production builds. Missing everywhere (should be impossible after CI) → English source compiled into the shell bundle as last resort; a `i18n.missing_key` telemetry event is sampled (1 %).
- **BR-F26-22** **Deferred messages.** Anything stored now and shown later — staff notifications (F25), activity feed and audit sentences (F02/F25), job results and warnings (F02 operations, F23 imports, F22 report runs), app problems (F04), integration logs (F24), import row errors (F23), order/customer timeline entries generated by the system (F14/F18) — is stored as `{message_key, params}` with **typed params**, never as rendered text. Rendering happens at read time in the viewer's language and formatting locale. Merchant-written text (notes, custom messages) is stored as-is.
- **BR-F26-23** Deferred params: `string` (raw user content, not translated), `number`, `money {amount, currency}`, `date/datetime` (ISO 8601 UTC; rendered in viewer timezone), `enum_ref {enum: "orders.payment_status", value}` (rendered via BR-F26-05 label), `entity_ref {type, id, label}` (rendered as a link with the stored label snapshot), `message_ref {key, params}` (nested, max depth 2), `list` of any of these.
- **BR-F26-24** **API error envelope** (01 §11, amended): `{ code, field?, message, message_key, params?, details? }`. `message` is rendered server-side in the request language (BR-F26-13). Clients may re-render from `message_key + params`. `code` is the stable contract; `message` text may change at any release.
- **BR-F26-25** **Seeded merchant content** (default shipping zone names, default page types, return reasons, subscription topics, default email templates, sample data, default saved views names, system customer groups) is created from F26 seed keys **in the environment's default content locale at creation time** (fallback `en`) and is merchant content afterwards (translated via F05, never re-rendered).
- **BR-F26-26** **Exports & machine output** (F23 CSV/XLSX, webhooks, API payloads) always use canonical formats (ISO dates, `.` decimal, codes). F23 "human-readable export" option renders headers and enum labels in the requesting user's UI language and numbers/dates in their formatting locale.
- **BR-F26-27** **Staff-facing documents** (pick lists, stock-take sheets, internal reports PDFs) use the requesting user's UI language; **customer-facing documents** (invoices, packing slips, return labels) use the order's content locale (F18) — never the staff UI language.
- **BR-F26-28** **AI assistant** replies in the user's UI language and formats numbers in their formatting locale; quoted merchant content is not translated unless asked.

### 6.4 Formatting & input

- **BR-F26-30** All formatting goes through the F26 formatting library (wrapping CLDR/Intl): `format_number`, `format_money(amount, currency, {display: symbol|code|narrow})`, `format_date/time/datetime(value, style|skeleton, tz)`, `format_relative`, `format_unit(value, unit)` (weights, dimensions, F06 units), `format_list`, `format_percent`, `format_bytes`, `format_duration`. Direct `toString`/`toFixed`/manual patterns are lint errors.
- **BR-F26-31** **Number/money input parsing** accepts the formatting locale's decimal and grouping separators (`1 249,50` in pl, `1.249,50` in de, `1,249.50` in en) and always the canonical `.` decimal; ambiguous input (e.g. `1.234` in a `de` locale field with 2 decimals) is interpreted per locale and echoed formatted on blur. Stored values are canonical.
- **BR-F26-32** Money is always shown with its own currency (no silent conversion); converted values are marked "≈" (BR-F25-53). Currency symbol placement and spacing follow the formatting locale (`1 249,00 zł`, `PLN 1,249.00`).
- **BR-F26-33** Week start, first day in calendars and 12/24-hour clocks follow the formatting locale; store-level report weeks follow F05 `week_starts_on`.
- **BR-F26-34** Lists of **localized labels** (enum filters, country names, permission lists, settings cards) are sorted with the UI language collator; lists of **merchant data** are sorted by the server's data collation (F22/F04 list library), not the UI language.
- **BR-F26-35** Country, currency, language and timezone **names** are rendered from CLDR in the UI language (not from `ui_message`).

### 6.5 Layout, RTL, accessibility

- **BR-F26-40** **RTL readiness**: dashboards use logical CSS properties only (`margin-inline-start`, never `left`), mirror direction-dependent icons (arrows, chevrons, progress) via a registry, and keep LTR isolation (`<bdi>`, `dir="ltr"`) for IDs, codes, SKUs, emails, URLs, phone numbers, money amounts and code snippets. Every route passes visual tests under `ar-XB` before release.
- **BR-F26-41** **Text expansion**: layouts must tolerate +40 % (strings ≤ 10 chars: +100 %); no fixed-width text containers; truncated text has a tooltip with full text; tested with `en-XA`.
- **BR-F26-42** `<html lang>` = UI language; merchant content regions carry `lang` and `dir` of their content locale (F25 editors).
- **BR-F26-43** Keyboard shortcuts are defined on physical keys where letters are used (layout-independent `KeyboardEvent.code`), and the shortcut help shows localized key names.
- **BR-F26-44** No text in images or icons-as-text; illustrations' alt texts are messages.

### 6.6 Locale lifecycle & release gates

- **BR-F26-50** **beta** requires ≥ 80 % completeness of every `dashboard` namespace and 100 % of `shell`, `errors`, `auth`, `emails_staff` (human-translated, ≥ `translated`). Beta locales show a "Beta" badge in pickers; missing strings fall back per chain.
- **BR-F26-51** **ga** requires ≥ 98 % completeness of every dashboard namespace, 100 % of `shell`, `errors`, `auth`, `emails_staff`, `notifications`, `enums_core`, ≥ 90 % `reviewed`/`approved`, glossary for the top 200 terms, and a passed linguistic QA of the top 20 flows (F25 AC list). Promotion is a platform-console action recorded in the platform audit log.
- **BR-F26-52** After GA, each platform release must keep GA locales ≥ 98 %; new keys may ship untranslated (fallback) for at most **14 days** (localization SLA). Falling below 95 % for 30 days flags the locale for review (no automatic demotion).
- **BR-F26-53** **Catalog publishing is decoupled from code deployment**: translations for an existing release can be republished (`revision + 1`) at any time; dashboards pick up the new manifest within 60 s (next navigation) without reload of unsaved forms.
- **BR-F26-54** **Version skew**: the dashboard loads catalogs for the platform version it was built for; server messages are rendered from the server's catalogs. A new key unknown to an older client is rendered from `message` (server-rendered) instead of `message_key`.
- **BR-F26-55** Deprecation: a locale is deprecated with ≥ 2 releases notice in What's new; users are migrated to `deprecation_target`; storefront overrides in that locale stay (storefront locales are content locales, not UI locales).

### 6.7 Overrides

- **BR-F26-60** Org terminology overrides require entitlement `ui.terminology_overrides` (`FEATURE_NOT_IN_PLAN`), permission `org.terminology:write`, a key with `is_overridable = true` and `override_scope = org` (`NOT_OVERRIDABLE`), and a locale with surface `dashboard`. They apply to all members of the org in that locale, in both dashboards and staff emails.
- **BR-F26-61** Storefront message overrides require `settings:write` in the environment, a key in namespace `storefront` with `override_scope = environment`, and a locale enabled as a content locale in that environment (F05) (`LOCALE_NOT_ENABLED`). Available on all plans.
- **BR-F26-62** Overrides are validated like translations (ICU syntax, same placeholder set, plural categories for the locale, allowed tags, rendered length ≤ `max_length × 1.5`). They never change the API `code` or the English `message` for other locales.
- **BR-F26-63** When the source of an overridden key changes (`source_hash` ≠ `source_hash_at_override`), the override becomes `outdated` but is still served; when the key is removed or its placeholders change incompatibly, it becomes `invalid` and is **not** served (fallback to translation). Both states notify org admins (F25 notification `i18n.overrides_need_attention`, digest).
- **BR-F26-64** Override changes are audited (S-01) with before/after text, and take effect for active sessions within 60 s.

## 7. State machines

### 7.1 `ui_locale.status`

```mermaid
stateDiagram-v2
    [*] --> planned
    planned --> alpha: first catalog build (internal)
    alpha --> beta: BR-F26-50 gates pass (console action)
    beta --> ga: BR-F26-51 gates pass (console action)
    beta --> alpha: quality issue (console action)
    ga --> deprecated: deprecation announced
    beta --> deprecated
    deprecated --> [*]: removed after 2 releases
```

### 7.2 `ui_translation.status`

```mermaid
stateDiagram-v2
    [*] --> machine: MT pre-fill
    [*] --> draft: translator saves
    machine --> draft: edited
    draft --> translated: translator submits
    machine --> translated: translator accepts as-is
    translated --> reviewed: reviewer accepts
    reviewed --> approved: language lead sign-off (GA gate sample)
    translated --> draft: reviewer rejects (comment)
    reviewed --> draft: reviewer rejects
    approved --> draft: source changed + invalidate_on_change
```

"Outdated" is not a status: it is `translation.source_hash ≠ message.source_hash`, shown as a flag in the console.

### 7.3 `ui_message_override.status`

```mermaid
stateDiagram-v2
    [*] --> active
    active --> outdated: source text changed
    outdated --> active: admin saves again / confirms
    active --> invalid: key removed or placeholders changed
    outdated --> invalid: same
    invalid --> active: admin fixes text (if key still exists)
    invalid --> [*]: auto-deleted 90 days after key removal
```

## 8. Algorithms & computations

### 8.1 Language negotiation

```
resolve_ui_language(user?, org?, request):
    usable(l) = l.surfaces ∋ 'dashboard' and (
                  l.status in (beta, ga)
               or (l.status == alpha and request.principal.is_platform_staff)
               or (l.is_pseudo and l.visibility == opt_in and user?.show_test_languages))
    if user and usable(user.dashboard_language): return user.dashboard_language
    if user and user.dashboard_language.status == deprecated: return migrate(user)
    if org and usable(org.default_ui_language): return org.default_ui_language
    return 'en'

resolve_preauth_language(request, token?):
    for cand in [request.query.lang, request.cookie.ui_lang, token?.language]:
        if cand and usable(cand): return cand
    return rfc4647_lookup(parse(request.headers['Accept-Language']), usable_locales()) or 'en'
    # lookup: 'pt-PT,pt;q=0.8' → no pt-PT → 'pt' not usable → next range … → 'en'
```

### 8.2 Message resolution

```
resolve(key, locale, org_id?, env_id?):
    m = catalog.message(key)                       # compiled; includes source
    if m.override_scope == environment and env_id:
        o = overrides(env_id, locale).get(key); if o and o.status != invalid: return o.text
    if m.override_scope == org and org_id and entitled(org_id, 'ui.terminology_overrides'):
        o = overrides(org_id, locale).get(key); if o and o.status != invalid: return o.text
    for l in [locale] + ui_locale(locale).fallback_chain:
        if l == 'en': return m.source_text
        t = catalog(l).get(key)
        if t and servable(t, l) and not (m.invalidate_on_change and t.outdated): return t.text
    return m.source_text
```

Client side the same algorithm runs on compiled bundles: `{key: compiled_icu}` per locale, plus an override map fetched from `ui_i18n.overrides` (ETag). The compiled bundle for locale L already contains fallback texts merged in at build time (§8.5), so the client resolves with one lookup + override check.

### 8.3 ICU validation (translations & overrides)

```
validate(message, text, locale):
    ast = icu_parse(text)                           # ICU MessageFormat v1 subset
        on error → ICU_SYNTAX_ERROR {position}
    src_args = args(icu_parse(message.source_text)); tr_args = args(ast)
    if names(tr_args) != names(src_args) or types differ → PLACEHOLDER_MISMATCH {missing, extra}
    for node in plural nodes of ast:
        required = ui_locale(locale).plural_categories        # pl: one, few, many, other
        if 'other' not in node.branches → PLURAL_CATEGORY_MISSING {category:'other'}
        if any(c not in node.branches for c in required if c != 'other') → PLURAL_CATEGORY_MISSING {category}   # AC-F26-05, §5.4
    for node in selectordinal nodes: same with ordinal_categories
    tags = rich_tags(ast); if tags ⊄ message.allowed_tags → TAG_NOT_ALLOWED
    if unbalanced tags → ICU_SYNTAX_ERROR
    if message.max_length:
        rendered = render(ast, message.placeholders[*].example, locale)
        if len(rendered) > limit (translation: max_length; override: max_length*1.5) → TEXT_TOO_LONG
    glossary_check(text, locale) → warnings (term translated differently / DNT term translated)
    return ok + warnings
```

Allowed ICU features: `{arg}`, `{arg, number[, ::skeleton]}`, `{arg, date|time, ::skeleton}`, `{arg, plural, …}` with `offset`, `=n`, `#`, `{arg, select, …}`, `{arg, selectordinal, …}`, rich tags `<b>…</b>` from `allowed_tags`. Not allowed: `choice`, nested quotes beyond `''`, arbitrary HTML.

### 8.4 Server-side rendering & caching

```
render_server(key, params, ctx):
    locale = ctx.language; fmt = ctx.formatting_locale; tz = ctx.timezone
    text = resolve(key, locale, ctx.org_id, ctx.env_id)
    compiled = icu_cache.get((key, hash(text), locale))  # LRU, compiled AST
    typed = coerce(params, catalog.message(key).placeholders)   # money→{amount,currency}, enum_ref→label(...)
    return compiled.format(typed, fmt, tz)

label(enum_ref, ctx) = render_server(f"{ns(enum_ref.enum)}.enum.{name(enum_ref.enum)}.{enum_ref.value}", {}, ctx)
```

### 8.5 Catalog build (per platform release and on republish)

```
build(version, locales):
    keys = ui_message where status != removed and introduced_in_version <= version
    ci_checks(keys)                                   # §8.8; failure → build failed
    for l in locales, ns in namespaces(surface covers l):
        entries = {}
        for m in keys(ns):
            t = best_servable(m, l)                   # §8.2 without overrides
            entries[m.key] = precompile(t or fallback_text(m, l))
        payload = {meta: {version, locale: l, ns, plural_rules: cldr(l), direction}, messages: entries}
        if l.is_pseudo: payload = pseudo_transform(source payload, l)   # §8.7
        upload(cdn, f"/i18n/{version}/{l}/{ns}.{sha}.json", payload, cache='public, max-age=31536000, immutable')
        record ui_catalog_build(..., translated_count, completeness)
    write manifest per (version, l); update ui_locale.completeness
```

### 8.6 Completeness

```
completeness(l, ns) = count(m in active keys(ns) where servable_translation_exists(m, l) and not outdated)
                      / count(active keys(ns))
_dashboard = weighted average over namespaces with surface dashboard (weight = key count)
```

Outdated translations count as **not** complete for gates but are still served.

### 8.7 Pseudo-localization

```
en-XA:  for each source text: keep ICU structure & placeholders; map Latin letters to accented look-alikes
        (a→á, e→é, …); pad by 35 % (≥ 2 chars) with '~'; wrap in '［' … '］' to reveal truncation and concatenation
ar-XB:  same text, wrapped with U+202E (RLO) … U+202C, direction rtl, mirrored icons — reveals RTL layout bugs
```

### 8.8 CI rules (codebase & catalogs)

1. Extraction: message declarations (`defineMessage({key, source, description, placeholders, max_length})`) are extracted from code into `ui_message` on merge to main; deleted declarations → `deprecated` (removed after 2 releases).
2. Lint: string literals in JSX/text nodes/template outputs, `toLocaleString`/manual date patterns, string concatenation with translated values, `+` between message results → **error**.
3. Every key used in code exists; every declared key is used (unused → warning).
4. Every source message passes ICU validation; descriptions and examples present (BR-F26-07).
5. Every `ui_visible` enum and every permission code have labels (BR-F26-05/06); every error code in F04's registry has `errors.<CODE>` or `<ns>.errors.<CODE>`.
6. Every route is screenshot-tested in `en`, `en-XA`, `ar-XB` (visual diff, overflow detector, mirrored-icon check) — the screenshots also feed translator context (`screenshot_asset_url`).
7. Approved translations in GA locales must validate; failures block the catalog build for that locale only (previous revision stays).
8. **Plain language (03 R-31):** a namespace can declare banned words and an exempt prefix. English source messages that contain a banned word (whole word, any case) are an **error**. First user: `campaigns`, exempt prefix `campaigns.dev.` (word list: F19 §8.20.6). Merchant terms for technical words are glossary terms (§5.5, F19 §12.0.1).

### 8.9 TMS synchronization (platform console)

```
on ui_message changed (create/update/deprecate):   push source to TMS project (key, source, context, screenshot, max_length)
on TMS webhook translation.updated(key, locale):   validate (§8.3) → upsert ui_translation(origin=tms, status per TMS state)
                                                   → invalid: mark in TMS with error comment, do not store
nightly: full reconciliation (hash compare) both ways; conflicts: console wins if edited after TMS
```

## 9. API

### 9.1 Dashboard & Admin operations (any authenticated principal unless noted)

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `ui_i18n.locales` | `surface?` (default dashboard) | `[{code, native_name, english_name, direction, status, is_beta, completeness_dashboard, is_pseudo}]` usable by the caller | authenticated (also anonymous for pre-auth pages) | — | — |
| `ui_i18n.bootstrap` | `locale?` (default resolved §8.1) | `{ui_language, formatting_locale, timezone, numbering_system, direction, platform_version, manifest_url, overrides: {etag, url}, fallback_chain}` — also embedded in F25 `dashboard.context` | authenticated | — | `LOCALE_NOT_SUPPORTED` |
| `ui_i18n.overrides` | `locale`, `scope (org\|environment)`, `if_none_match?` | `{etag, messages: {key: text}}` (active + outdated only) | member of org / env access | — | — |
| `ui_i18n.render` | `message_key`, `params`, `locale?` | `{text}` — for apps and integrations that receive deferred messages | authenticated | — | `MESSAGE_KEY_UNKNOWN`, `PLACEHOLDER_MISMATCH` |
| `ui_message.search` | `locale`, `query` (matches source, translation or override text), `namespace?`, `overridable_only` (default true), `scope`, pagination | `[{key, namespace, source_text, translated_text, override?, placeholders, max_length, description, ui_element}]` | `org.terminology:read` (org scope) / `settings:read` (env scope) | — | — |
| `ui_message_override.list` | `scope`, `locale?`, `status[]?`, `search?`, pagination | page of overrides with `default_text` (current translation) | `org.terminology:read` / `settings:read` | — | — |
| `ui_message_override.upsert` | `scope`, `environment_id?`, `locale`, `message_key`, `text`, `expected_version?` | Override + validation warnings | `org.terminology:write` (+ entitlement) / `settings:write` | `ui_message_override.changed` | `NOT_OVERRIDABLE`, `ICU_SYNTAX_ERROR`, `PLACEHOLDER_MISMATCH`, `PLURAL_CATEGORY_MISSING`, `TAG_NOT_ALLOWED`, `TEXT_TOO_LONG`, `LOCALE_NOT_ENABLED`, `FEATURE_NOT_IN_PLAN`, `OVERRIDE_LIMIT_EXCEEDED`, `CONFLICT` |
| `ui_message_override.delete` | `id` | `{deleted}` (reverts to default) | as write | `ui_message_override.changed` | — |
| `ui_message_override.bulk_import` | `scope`, `locale`, file (CSV `key,text` / XLIFF 2.0 / JSON), `dry_run` | `{created, updated, unchanged, errors[{key, code}]}` | as write | `ui_message_override.changed` (batched) | per row |
| `ui_message_override.export` | `scope`, `locale`, `format`, `include_defaults` | file URL | as read | — | — |
| `ui_message_override.preview` | `message_key`, `locale`, `text`, `params?` | `{rendered, per_plural_category: {one, few, many, other}, warnings}` | as read | — | validation codes |

F01 `user_account.update_profile` accepts `dashboard_language`, `locale`, `date_format`, `numbering_system`, `show_test_languages` (C-22). F02 `organization.update` accepts `default_ui_language`.

### 9.2 Storefront API

| Operation | Input | Output | Notes |
|---|---|---|---|
| `storefront_messages.get` | `locale`, `namespace?` (`storefront` default, `hosted_checkout` for the F30 page, or `errors` for error codes and checkout problems), `keys[]?` | `{locale_resolved, namespace, messages: {key: icu_text}, plural_rules: {cardinal[], ordinal[]}}` (overrides applied) | Lets headless storefronts render the same texts client-side; cacheable 5 min, ETag. `locale_resolved` is the requested locale when it is usable for `storefront_messages` (status beta or ga), else `en`; `messages` holds the published catalog of that locale (fallback chain already merged), empty while none is published — the caller then shows its compiled English sources |
| (all Storefront operations) | `locale` arg / `Accept-Language` | errors carry `message` rendered per BR-F26-13 and `message_key`, `params` | Shopper-facing codes only (e.g. `INSUFFICIENT_STOCK`, `VOUCHER_EXPIRED`, `ADDRESS_POSTAL_CODE_INVALID`) |

### 9.3 Platform console operations (platform staff only; not exposed to tenants or MCP)

| Operation | Permission | Notes |
|---|---|---|
| `ui_message.sync_from_source(version, extraction_payload)` | `platform.i18n:publish` (CI service identity) | Upserts messages, deprecates removed ones (§8.8) |
| `ui_message.update_context(key, description?, max_length?, screenshot?)` | `platform.i18n:review` | Context only; source text changes come from code |
| `ui_translation.list(locale, filter {status[], outdated, namespace, missing, search})` | `platform.i18n:translate` | Translator queue |
| `ui_translation.upsert(key, locale, text, status)` | `platform.i18n:translate` (`reviewed`/`approved` need `platform.i18n:review`) | §8.3 validation |
| `ui_translation.import(locale, format xliff2\|json\|po, file, status_on_import)` / `.export(locale, filter, format)` | `platform.i18n:translate` | Vendor hand-off |
| `ui_translation.machine_prefill(locale, keys[]?)` | `platform.i18n:review` | Status `machine`; never served in beta/GA |
| `ui_glossary_term.*` | `platform.i18n:review` | |
| `ui_locale.create / update / set_status` | `platform.i18n:publish` | Gates BR-F26-50/51 checked; override with recorded reason |
| `ui_catalog.build(version, locales[])` / `ui_catalog.publish(build_ids)` | `platform.i18n:publish` | Republish without deployment (BR-F26-53) |
| `ui_i18n.coverage_report(version)` | `platform.i18n:translate` | Completeness matrix, outdated counts, SLA breaches |

### 9.4 MCP specifics

- Tool **descriptions and names are English** (R-23). Tool **error messages** and any human-readable result fields are rendered in the MCP session user's UI language (BR-F26-13).
- Tools exposed: `ui_i18n_locales`, `ui_message_search`, `ui_message_override_list`, `ui_message_override_upsert` (destructiveHint false, requires confirmation in the assistant), `ui_message_override_delete` (destructiveHint true).

### 9.5 Apps & extensions (F04 contract, C-22)

- Manifest `locales` map (§5.8); the dashboard picks app texts by §8.2 fallback against the app's provided locales, else the app's default strings.
- Extension iframe context token (F04 §9.8.4) adds `ui_language`, `formatting_locale`, `timezone`, `direction`, `numbering_system`; the bridge emits `localeChanged {ui_language, formatting_locale, direction}` when the user switches.
- Apps may call `ui_i18n.render` to display platform deferred messages they receive in webhooks.

## 10. Events

### 10.1 Emitted

| Event | Scope | Trigger | Data | Consumers |
|---|---|---|---|---|
| `ui_message_override.changed` | O / E | upsert, delete, bulk import | `{scope, environment_id?, locale, keys[], actor}` | F25 (invalidate override cache in open sessions), audit, W (org-level webhook) |
| `ui_i18n.overrides_need_attention` | O | override → outdated/invalid after a catalog build | `{organization_id, counts {outdated, invalid}, locales[]}` | F25 staff notification to `org.terminology:write` holders (digest) |
| `ui_locale.status_changed` | G (internal) | console status change | `{code, from, to, version}` | F25 What's new entry ("Dashboard now available in Dutch"), F01 (migrate users of deprecated locales) |
| `ui_catalog.published` | G (internal) | publish | `{version, locale, namespaces[], revision}` | CDN purge of manifests, F25 sessions refresh manifest |

### 10.2 Consumed

| Event | From | Reaction |
|---|---|---|
| `platform_release.published` | F02 | Build and publish catalogs for all non-planned locales; recompute completeness; evaluate overrides' `source_hash` (→ outdated/invalid) |
| `environment.created` / `environment.cloned` | F02 | Seeded content uses the env default content locale (BR-F26-25); env-scope overrides copied on clone (S-04) |
| `user_account.updated` (`dashboard_language`) | F01 | No server state; dashboard re-bootstraps |

## 11. Permissions

| Code | Scope | Grants | Default roles |
|---|---|---|---|
| `org.terminology:read` | Org | List/search terminology overrides | Owner, Admin, Billing manager (read), Member (read) |
| `org.terminology:write` | Org | Create/update/delete/import terminology overrides; set `organization.default_ui_language` (with `org.settings:write`) | Owner, Admin |
| `settings:read` / `settings:write` (existing, F05) | Env | Read/write storefront message overrides | per F02 §11.2 |
| `platform.i18n:translate` | Platform staff | Translate, import/export | Localization team, vendors (scoped to locales) |
| `platform.i18n:review` | Platform staff | Review/approve, glossary, context, machine pre-fill | Language leads |
| `platform.i18n:publish` | Platform staff | Locale status, builds, publish | Localization manager, release CI identity |

Changing one's own `dashboard_language`/`locale` needs no permission (own profile, F01).

## 12. Dashboard UI

### 12.1 Account › Language & region (`/account/language`, both dashboards; F01 profile section)

| Field | Editor | Behaviour |
|---|---|---|
| Dashboard language | select with native names ("Polski", "Deutsch", "Nederlands · Beta"), completeness tooltip for beta ("92 % translated — missing text appears in English") | Applies instantly: catalogs for the new locale load, UI re-renders, unsaved forms keep their values; toast in the new language "Language changed to Polski" with **Undo** |
| Formats (region) | searchable select of CLDR locales ("Polish (Poland)", "English (Germany)") | **Live preview** card: date `2 grudnia 2026`, short date `02.12.2026`, time `14:05`, number `1 249,5`, money `1 249,00 zł` / `€1,249.00`, percent, relative time "3 hours ago", first day of week |
| Date format | radio: Locale default / ISO (2026-12-02) / US (12/02/2026) / EU (02/12/2026) | |
| Digits | radio: Locale default / Latin (0–9) — shown only when the formats locale uses non-Latin digits | |
| Timezone | (F01) | |
| Show test languages | toggle (under "Developer options") | Adds `en-XA` "Pseudo (long)" and `ar-XB` "Pseudo (right-to-left)" to the language select |

### 12.2 Quick switch

User menu › **Language** submenu: current language, up to 5 usable languages, "More languages and formats…" → §12.1. Command palette action "Change language".

### 12.3 Pre-auth language picker

Footer of sign-in, sign-up, invitation and reset pages: globe icon + native name; selecting sets `?lang` and the `ui_lang` cookie (1 year). Invitation emails include `?lang=` of the language the invite was sent in.

### 12.4 Organization › Settings › Language & terminology (`/o/{org}/settings/language`)

- **Default language** card: select (GA/beta dashboard locales) — "Used for invitations, organization emails and new members. Members can choose their own language." (`org.settings:write`).
- **Terminology** card (entitlement `ui.terminology_overrides`; otherwise upsell card "Rename platform terms for your team — available on Enterprise"):
  - Language select (tabs for languages that have overrides + "Add language").
  - Search box: searches English source, current translation and your text.
  - Toggle "Show only customized".
  - Table: **Where** (namespace + ui element chip, e.g. "Navigation · label"), **Default text** (current translation in the selected language, placeholders as chips), **Your text** (inline edit), **Status** (Customized / Outdated — "The default text changed in version 2027.03" with diff / Invalid), **Updated** (who, when), row actions Preview, Reset to default.
  - Editor drawer: ICU-aware text field with placeholder chips (insertable, not editable), plural editor that shows one field per plural category of the language (pl: one/few/many/other) with example counts (1, 2, 5, 22), live preview with example params, length meter vs `max_length × 1.5`, validation messages inline ("Keep the placeholder {count}", "Add the 'many' form, e.g. 5 produktów").
  - Suggested set: "Common terms" chips (Products, Customers, Orders, Collections, Channels, Vouchers) jump to the nav-label and entity-noun keys.
  - Import / Export (CSV, XLIFF) with dry-run report.
  - Footer note: "Changes apply to all members within a minute."

### 12.5 Store › Configuration › Storefront messages (`/settings/storefront-messages`)

- Language tabs = environment content locales (F05), each with coverage chip ("Platform text: 100 % · Your overrides: 12").
- Table: Error code (e.g. `INSUFFICIENT_STOCK`), Default text in that language (or "English fallback" chip when the platform has no translation), Your text, Status, Updated.
- Editor drawer as §12.4 with example storefront context ("Shown when a shopper adds more than available stock").
- Copy-from-language action ("Start from English"), import/export, "Preview API response" showing the JSON error with `message`.
- Developer hint card: `storefront_messages.get` snippet for client-side use.

### 12.6 Platform console › Localization (internal)

- **Overview**: matrix locales × namespaces with completeness (colour scale), reviewed %, outdated count, SLA breaches; per-locale status and gate checklist (BR-F26-50/51) with "Promote to Beta/GA" button.
- **Translate**: queue filtered by locale/namespace/status/outdated/missing; side-by-side editor: source, translator note, screenshot (highlighted element), placeholders with examples, max length, glossary hits, MT suggestion, history, comments; keyboard `⌘↵` submit & next.
- **Glossary**, **Builds** (per release, revisions, failures), **TMS sync** status, **Imports/Exports**.

### 12.7 i18n debug mode (any dashboard, opt-in)

Enabled by user preference `ui.i18n_debug` or `?i18n_debug=1` (non-production environments and platform staff only): hovering text shows key, locale served, source (override / translation / fallback-locale / English) and status; fallback strings are underlined in amber; "Copy key" and "Report translation issue" (opens feedback with key, locale, route, screenshot).

### 12.8 Validation & messages (examples, en)

- "This text can’t be changed for your team." (`NOT_OVERRIDABLE`)
- "Keep the placeholder {placeholder} — it’s replaced with real data." (`PLACEHOLDER_MISMATCH`)
- "Add the “{category}” plural form for {language}." (`PLURAL_CATEGORY_MISSING`)
- "This text is {length} characters; keep it under {max} so it fits." (`TEXT_TOO_LONG`)
- "{language} isn’t enabled in this environment. Add it in Languages first." (`LOCALE_NOT_ENABLED`)

## 13. Edge cases & failure modes

| Case | Handling |
|---|---|
| CDN unreachable for a non-English catalog | Shell bundle contains `shell`, `errors`, `enums_core` for the user's language (inlined at login) + English for all; route namespaces fall back to English with a dismissible banner "Some text is shown in English"; retry with backoff |
| User's language deprecated while signed in | Keep it until next sign-in; then migrate (BR-F26-10) and show What's new notice |
| Two members see the same notification | Rendered per viewer at read time (BR-F26-22) — each in their own language |
| Email queued, then the user changes language | Rendered at send time in the then-current language |
| Translation contains a placeholder the source dropped in a new release | Build marks translation outdated + invalid → not served for that key in that locale (fallback); TMS notified |
| Override of a nav label longer than the sidebar | Validation by `max_length × 1.5`; sidebar truncates with tooltip; i18n debug flags it |
| Formatting locale with non-Latin digits (e.g. `ar-EG`) and numeric input | Parser accepts both native and Latin digits; display honours `numbering_system` |
| Polish plurals in counts (1 zamówienie, 2 zamówienia, 5 zamówień, 22 zamówienia) | CLDR plural rules for `pl`: one/few/many/other; editor forces all forms |
| Gendered languages and user names | Messages avoid gender agreement with user names (style guide); `select` on a `gender` param is allowed only for platform-user objects with known pronoun preference (not collected in v1) → neutral constructions |
| Mixed-direction content in an LTR UI (Hebrew product name in an English table) | `<bdi>` isolation around merchant content; editors set `dir` per content locale |
| App provides no translations | App texts shown in the app's default language; no error |
| API key client sends `Accept-Language: xx` (unsupported) | Lookup falls back to `en`; response header `Content-Language` states the language used |
| Storefront requests `locale=cs` but environment has no `cs` override and the platform has machine-only `cs` | Machine text served (storefront locales allow `machine`); overrides recommended in §12.5 coverage chip |
| Server returns a key newer than the client's catalog (version skew) | Client uses server-rendered `message` (BR-F26-54) |
| Terminology override and a search for the term in the command palette | Palette matches overridden labels, default labels and English aliases |
| Exports opened in Excel with decimal comma locale | Canonical CSV stays `.`; "human-readable" XLSX export writes typed numeric cells (locale-agnostic) |

## 14. Non-functional

- **Bundle budgets**: eager namespaces ≤ 60 KB gzipped per locale; each route namespace ≤ 40 KB gzipped; total catalog per locale ≤ 1.5 MB uncompressed. Messages precompiled (no runtime ICU parser in the dashboard bundle; ≤ 6 KB runtime formatter on top of Intl).
- **Language switch** without reload: < 500 ms p95 on a warm CDN.
- **Server rendering**: compiled-message LRU per process; p99 overhead < 1 ms per error message; overrides cached per org/env with 60 s TTL and event-based invalidation.
- **Caching**: catalog files immutable for 1 year; manifests 60 s; overrides with ETag.
- **Security**: overrides and translations are text, rendered with escaping; only allow-listed tags; `link` hrefs supplied by code; override content is never executed or interpreted as markup. Overrides cannot inject text into other orgs (scoped) and cannot alter `code` values or API semantics. Translator vendors get console access scoped to their locales.
- **Accessibility**: `lang` and `dir` correct on every page; screen-reader texts (`aria-*`) are messages like any other.
- **Retention**: override history in the audit log (org retention); translations history kept 2 years in the console.
- **Scale**: ~25 000 keys at v1 (≈ 1 000 per module); 9 dashboard locales + 2 pseudo + ~17 storefront-message locales.

## 15. Acceptance criteria

- **AC-F26-01** Given a user with `dashboard_language = pl`, When they open any store dashboard route, Then every visible string, validation message, toast and enum label is Polish or (for beta strings missing) English, and no raw message key appears anywhere.
- **AC-F26-02** Given a user with UI `en` and formats `de-DE`, When they view an order of 1249.5 EUR placed 2026-12-02 14:05 UTC with store timezone Europe/Warsaw, Then the total shows `1.249,50 €` and the date `02.12.2026, 15:05`; When they type `1249,5` in a price field, Then `1249.5000` is saved.
- **AC-F26-03** Given an unsaved product form, When the user switches language from the user menu, Then the UI re-renders in the new language within 500 ms and the unsaved values and dirty state remain.
- **AC-F26-04** Given an order notification created while the viewer's language was English, When a Polish colleague opens the inbox, Then the same notification renders in Polish with Polish number formatting (stored as key + params).
- **AC-F26-05** Given a Polish translation `{count, plural, one {# zamówienie} few {# zamówienia} other {# zamówień}}` missing `many`, When a translator submits it, Then it is rejected with `PLURAL_CATEGORY_MISSING` and the editor shows the `many` field with example 5.
- **AC-F26-06** Given an Enterprise org overriding `shell.nav.customers` in `en` to "Clients", When any member using English opens the dashboard within 60 s, Then the sidebar, page titles and command palette show "Clients"; members using Polish still see "Klienci"; an audit entry records the change.
- **AC-F26-07** Given a non-Enterprise org, When an admin calls `ui_message_override.upsert` with org scope, Then `FEATURE_NOT_IN_PLAN` is returned.
- **AC-F26-08** Given a storefront request with `locale=cs-CZ` adding 5 units of a variant with 2 available, Then the error has `code = INSUFFICIENT_STOCK`, `message_key = storefront.errors.INSUFFICIENT_STOCK`, `params.available = 2`, and `message` in Czech; When the environment overrides that key in `cs`, Then the override text is returned.
- **AC-F26-09** Given a GA locale at 98.5 % and a release adding 300 untranslated keys, When the release ships, Then the new strings render in English for that locale, the console shows an SLA countdown of 14 days, and no build fails.
- **AC-F26-10** Given CI, When a developer adds `<Button>Save</Button>` (string literal), Then the lint step fails with the file and line.
- **AC-F26-11** Given pseudo-locale `ar-XB`, When visual tests run for every route, Then no element overflows its container, direction-dependent icons are mirrored and IDs/SKUs/emails render LTR.
- **AC-F26-12** Given an app manifest with `locales.pl.extensions.order_details_tab = "Faktury"`, When a Polish user opens an order, Then the extension tab reads "Faktury" and the iframe context contains `ui_language = pl` and `formatting_locale`.
- **AC-F26-13** Given an invitation sent by an org with `default_ui_language = de`, When the invitee opens the link, Then the email and the accept page are German and the account is created with `dashboard_language = de` unless they change it in the footer picker.
- **AC-F26-14** Given an MCP session of a user with UI language `pl`, When a tool call fails with `VOUCHER_NOT_APPLICABLE`, Then the error `message` is Polish and the tool descriptions listed by `tools/list` are English.
- **AC-F26-15** Given a terminology override whose source text changes in a new release, When catalogs are published, Then the override status becomes `outdated`, it is still served, and org admins receive the "Terminology needs attention" notification.
- **AC-F26-16** Given a translation republish for the current release, When the localization manager publishes revision 2, Then open dashboards use the new texts on their next navigation without a code deployment.
- **AC-F26-17** Given a user with `dashboard_language = sr` and no formatting locale chosen, When they open an order placed on 22 December 2026 for 1,249.50 BAM, Then every text, date and amount is in Latin script (`22. decembar 2026.`, `1.249,50 KM`), and nothing falls back to Bosnian or Croatian.

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F26.1** Message format & tooling | `ui_namespace`, `ui_message` schema; message declaration API; extractor; ICU validator (§8.3); lint rules (§8.8 2–5); CI wiring | F04.1 (repo/CI skeleton) | AC-F26-10; extraction runs on main |
| **F26.2** Locale registry & catalog builds | `ui_locale`, `ui_translation`, `ui_catalog_build`; build & publish (§8.5); manifests on CDN; completeness (§8.6); seed `en` + pseudo-locales | F26.1, F02.1 (`platform_release`), F09 storage/CDN | Catalogs served per release; pseudo builds |
| **F26.3** Client runtime | Dashboard i18n runtime: bootstrap, lazy namespaces, fallback, override merge, formatting & parsing library (§6.4), language switch without reload, `lang`/`dir`, i18n debug mode | F26.2, F25.1 | AC-F26-01, 02, 03 (en + pseudo) |
| **F26.4** Server runtime & error envelope | Server rendering (§8.4), `Accept-Language` negotiation in F04 gateway, error envelope `message_key/params`, deferred-message helper (key + typed params) used by F25/F02/F23/F04, `ui_i18n.render` | F26.2, F04.1 | AC-F26-04, 14 |
| **F26.5** User & org language settings | F01 columns & profile UI §12.1–12.3, pre-auth negotiation, F02 `default_ui_language`, staff email rendering per recipient; `ui_locale` rows for `bs`, `hr`, `sr` (§5.1) and the `sr` → `sr-Latn` formatting default (BR-F26-12); the profile form reads its languages from `ui_i18n.locales` instead of a fixed list | F26.3, F26.4, F01.x, F02.x | AC-F26-13, 17 |
| **F26.6** Translation management console | Console §12.6, translator queue, editor, glossary, import/export (XLIFF/JSON/PO), MT pre-fill, gates & locale status, TMS connector (§8.9) | F26.2 | AC-F26-05, 09, 16 |
| **F26.7** Organization terminology overrides | `ui_message_override` (org scope), ops, UI §12.4, entitlement, outdated/invalid processing, notifications, audit | F26.3, F26.4, F03 entitlements | AC-F26-06, 07, 15 |
| **F26.8** Storefront messages | `storefront` namespace conventions, storefront error rendering, `storefront_messages.get`, env-scope overrides, UI §12.5, S-04 clone/promotion | F26.4, F05 locales | AC-F26-08 |
| **F26.9** Apps & connectors localization | Manifest `locales`, iframe context fields + `localeChanged`, F24 definition text keys, marketplace listing locales | F26.3, F04 apps, F24 | AC-F26-12 |
| **F26.10** RTL & expansion hardening | Logical-CSS lint, icon mirroring registry, `ar-XB`/`en-XA` visual test suite on all routes | F26.3, F25 routes | AC-F26-11 |
| **F26.11** Launch translations | Professional translation + review of all namespaces for `bs`, `hr`, `sr` (first, for the first merchant), `pl`, `de` (GA) and `fr`, `es`, `it`, `nl`, `pt-BR`, `ja` (beta→GA), storefront-message locales core set, glossary | F26.6, content-complete modules | Gates BR-F26-50/51 met for launch locales |

**F26.2 as built** (decisions the implementation made where this doc was open; `apps/api/src/i18n`, `packages/messages/src/catalog`):

- **Catalog format.** `precompile` (§8.5) is validate-and-normalize: payload values are ICU MessageFormat strings (`meta.format = "icu"`), so the runtime keeps `i18next-icu` (04 §9). The payload `meta` carries `version`, `locale`, `namespace`, `direction` and the CLDR `plural_rules` of the locale. Bytes are canonical (sorted keys), so identical content gives an identical hash and republishing it writes no new revision.
- **`ui_catalog_build.status`.** `building` is a build whose file is in storage and that has not been published yet; `ui_catalog.publish` makes it `published` and the previous revision `superseded`. A `failed` row has no file (`url` and `content_hash` empty) and `error` says why: `SOURCE_INVALID` (§8.8 item 4, any locale) or `TRANSLATION_INVALID` (a servable translation of a `ga`/`deprecated` locale fails §8.3; the previous revision stays published). In `alpha` and `beta` locales an invalid translation is rejected, English or the fallback is served and the rejected keys are listed in `error.rejected_translations` of the successful build.
- **Which locales build.** All locales whose status is not `planned` (§10.2). `pl` … `ja` and the storefront-message locales are seeded `planned` and become `alpha` when the console starts their first build (F26.6).
- **Storage.** `CatalogStorage` is a port: `FileCatalogStorage` (a directory behind any static host) until F09's R2 binding exists. Objects: `i18n/{version}/{locale}/{namespace}.{sha256[:16]}.json` (immutable) and `i18n/{version}/{locale}/manifest.json` (`max-age=60`). The manifest lists the latest published build per namespace with its URL, hash, revision and counts.
- **Operations.** `ui_i18n.locales` is registered (Admin, any authenticated principal; it lists `beta`/`ga` locales of the surface until F26.5 adds staff and pseudo opt-in to the usable rule). The platform-console operations of §9.3 (`ui_catalog.build`, `ui_catalog.publish`, `ui_i18n.coverage_report`) are implemented as `CatalogService` methods and a CLI (`pnpm --filter @commerce/api i18n …`); they become registry operations in F26.6, because the registry has no platform-staff surface and these must not be offered to tenants or MCP. `ui_i18n.bootstrap`, `render`, `overrides` belong to F26.3/F26.4/F26.7.
- **Events and audit.** `ui_catalog.published` and `ui_locale.status_changed` are *global* events; the outbox of F04.8 is environment-scoped and has no platform scope yet, so they are not emitted in F26.2, nor is the platform audit entry (F02). Both come with F26.6 once a platform-scope outbox and audit log exist.

**F26.4 as built** (`packages/messages/src/runtime`, `apps/api/src/i18n`, `packages/contracts/src/deferred-message.ts`):

- **One renderer for server and dashboard.** `@commerce/messages/runtime` (browser-safe) holds `Translator`, which formats ICU texts with `intl-messageformat` (the library `i18next-icu` wraps, 04 §3) and the formatting library of §6.4. Plural rules follow the UI language; numbers, money, dates and lists follow the formatting locale and time zone (BR-F26-12). Typed deferred params (BR-F26-23) are coerced there: `money`, `date`/`datetime`, `enum_ref` (label key `<ns>.enum.<enum_name>.<value>`), `entity_ref` (its label), `message_ref` (depth ≤ 2) and `list`. The discriminator of a param is `kind` (the spec's `entity_ref.type` would collide with it, so the entity type is `entity_type`). Tags render their children as plain text on the server.
- **Deferred messages.** `DeferredMessageSchema`, `DeferredParamSchema`, `deferred()` and `param.*` in `@commerce/contracts` are the one way to store `{message_key, params}` (BR-F26-22). Rendering: `ServerMessages.render` (server) or `Translator.deferred` (client).
- **Error envelope.** The 51 standard error messages are declared as F26 messages `errors.<CODE>` in `packages/contracts/src/error-messages.ts` (English sources; `ERROR_MESSAGES` is derived from them and stays the compiled-in last resort of BR-F26-21). The gateway negotiates `Accept-Language` per RFC 4647 lookup against the locales usable for `api_messages` (`beta`/`ga`; staff and pseudo opt-in arrive with F26.5), renders `message` from `message_key` + `params`, and leaves `code`, `message_key` and `params` untouched. Any catalog problem returns the English envelope. MCP tool errors use the `Accept-Language` of the request that opened the session; the token user's stored language joins in with F26.5 (BR-F26-13). The Storefront `locale` argument and environment overrides belong to F26.8, organization overrides to F26.7; `ServerMessages` is the place both plug in.
- **Catalog access.** The API reads the manifest and namespace files of `PLATFORM_VERSION` from the catalog storage (`I18N_CATALOG_DIR`, `I18N_CATALOG_BASE_URL`; absent means English sources only). Manifests are cached for 60 s (AC-F26-16), immutable namespace files by hash.
- **`ui_i18n.render`** is registered (Admin, any authenticated principal): `message_key`, typed `params`, optional `locale` → `{text, locale}`; `MESSAGE_KEY_UNKNOWN` (404) and `PLACEHOLDER_MISMATCH` (422) are domain codes with messages `errors.MESSAGE_KEY_UNKNOWN` / `errors.PLACEHOLDER_MISMATCH`. Not yet: emails (`emails_staff`, no sender exists), `ui_i18n.bootstrap` and `overrides` (F26.3 / F26.7).

**F26.3 as built** (`apps/admin/src/shared/i18n`, `ui_i18n.bootstrap` in `apps/api/src/i18n`):

- **`ui_i18n.bootstrap`** (Admin, any authenticated principal) resolves the language (`locale` if usable for the dashboard surface, else the `Accept-Language` lookup of §8.1, else `en`) and returns `{ui_language, formatting_locale, timezone, numbering_system, direction, platform_version, manifest_url, overrides, fallback_chain}`. Until F26.5 the user's and the organization's language are not part of the resolution, `formatting_locale` equals the UI language and `timezone` is `null` (the dashboard keeps the user's or store's own). `overrides` is `null` until F26.7. The F25 `dashboard.context.i18n` field is unchanged; the shell calls this operation itself (`LanguageSync` in `StoreShell`), because Admin operations need an environment and the organization shell has none, so org pages stay English until F26.5 gives the organization a language.
- **Runtime.** `I18nRuntime` (framework-free) loads the manifest, the eager namespaces (`shell`, `errors`, `enums_core`) and any namespace a screen asks for (`useNamespaces`, `ensureNamespaces`), merges overrides over the catalog (§8.2) and swaps language, direction, formats and texts in one step (`apply`); a failed fetch keeps the previous language, a namespace that does not load shows English sources, a message the catalog lacks shows its compiled-in English source and reports `i18n.missing_key` sampled at 1 % (BR-F26-21). Rendering uses the shared `Translator` of F26.4, so a text that does not fit its params falls back to the stub's `{name}` filling instead of throwing. `<html lang dir>` follow the language.
- **Switch without reload.** `useSwitchLanguage` fetches the bootstrap of the chosen locale and applies it; components stay mounted, so unsaved forms keep their values (AC-F26-03). The choice is saved by F26.5; until then the next bootstrap decides again.
- **Pseudo-locales** are served as catalogs (`en-XA`, `ar-XB`); a string the catalog lacks is pseudo-localized on the fly (`pseudoLocalize`), so uncatalogued text is visible in visual tests. Pseudo-locales become selectable with F26.5's `show_test_languages`.
- **Formatting library** (BR-F26-30/31): `useFormat()` binds `formatNumber/Money/Date/Time/DateTime/Relative/List/Unit/Bytes/Duration/Percent` and `parseDecimal` (typed input to the canonical `.` decimal) to the formatting locale and time zone; the functions live in `@commerce/messages/runtime` and are shared with the server. The lint rule banning `toFixed`/manual patterns (§8.8) is not part of this slice.
- **Debug mode** (§12.7): `setDebug` prefixes each text with its key (`⟦key⟧ …`) in development builds; `originOf(key)` tells override, translation or English. The hover card, amber underline and "Report translation issue" are not built.
- **Bundle.** The runtime ships `intl-messageformat` (the ICU parser) instead of precompiled messages, as F26.2 decided; the ≤ 6 KB formatter budget of §14 does not hold and is revisited when bundles are measured.
- **F25 messages.** The dashboard's own `defineMessage` (`shared/i18n/messages.ts`, descriptor `{key, source, description?}`) is unchanged and still the API F25 code uses; moving those declarations to `@commerce/messages` (translator context, `ui_element`) is the F25 modules' follow-up. Until then the extractor does not see them, so their catalogs are empty and the dashboard renders English.

**Build note (hosted checkout in the shoppers' languages, ahead of F26.6/F26.8).** Built so the F30 page is not English-only for the first merchant:
- `storefront_messages.get` (§9.2) with the `namespace` input (`storefront`, `hosted_checkout`, `errors`). It serves the published catalog of the resolved locale; environment overrides (§12.5), the ETag and the 5-minute cache headers come with the rest of F26.8.
- Hand-written SQL in the F30 migration (`ui_namespace` row `hosted_checkout`; `ui_locale` rows): `bs` and `sr` added, `hr`, `bs` and `sr` set to `beta` with surfaces `{storefront_messages}` (§5.1 seed above).
- The `i18n` CLI of the API gained `sync` (`ui_message.sync_from_source` from the `pnpm messages:extract` payload, §8.8 item 1) and `import` (the JSON form of `ui_translation.import`, origin `import`, §8.3 validation per text). The console, XLIFF/CSV and TMS sync stay in F26.6.
- `packages/messages/translations/<locale>.json` holds the `bs`/`hr`/`sr` texts of the hosted checkout and of the errors it shows (the checkout problems of F15 are namespace `checkout`, served in English until that namespace joins `storefront_messages.get`), imported as `machine` until a native speaker reviews them.

Parallelization: F26.1 → F26.2 are M0 (platform foundation). F26.3 and F26.4 run in parallel in M0/M1; every other module's slices depend only on the F26.1 declaration API (stubbed English runtime is acceptable until F26.3/4 land). F26.5–F26.10 are parallel in M1–M4. F26.11 runs continuously, gating launch.

## 17. Open questions

| # | Question | Proposal |
|---|---|---|
| OQ-F26-01 | Launch languages: is `pl` + `en` GA at launch enough, with `de`, `fr`, `es`, `it`, `nl`, `pt-BR`, `ja` in beta? Add `cs`, `uk` dashboards? | **Decided 2026-12-22 (90 D8):** `bs`, `hr`, `sr` (Latin) join `en`, `pl`, `de` as GA targets at launch; the beta set stays. No `cs` or `uk` dashboard in v1 |
| OQ-F26-02 | Should terminology overrides be per **store** (different brands in one org) rather than per org? | v1 org-level; per-store overrides later if requested |
| OQ-F26-03 | Professional vendor vs community translation (merchants suggesting improvements)? | Vendor + internal review in v1; "Suggest a better translation" feedback from i18n debug mode only |
| OQ-F26-04 | Ship one RTL dashboard language (Arabic or Hebrew) in v1.x? | Not in v1; RTL readiness enforced so it's a translation project |
| OQ-F26-05 | Developer docs and API reference in Polish? | No; English only |
| OQ-F26-06 | Should merchants be able to add a dashboard language the platform doesn't offer (self-translated via overrides of every key)? | No in v1 (quality & support burden); revisit with a "custom locale" Enterprise feature |
| OQ-F26-07 | Serbian dashboard in Cyrillic (`sr-Cyrl`), as also used in Republika Srpska? | Not in v1; generate it from the reviewed Latin texts by transliteration when a merchant asks |
