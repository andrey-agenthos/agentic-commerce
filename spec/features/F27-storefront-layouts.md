# F27 — Storefront Layouts: Developer-Defined Sections, Merchant-Arranged Content

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-24, R-26**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 2 (core, after F05/F07/F08/F09 read APIs) · **Dashboard:** Store · **Owner tables:** `storefront_client`, `layout_definition_version`, `storefront_layout`, `storefront_layout_revision`, `storefront_layout_translation`
> Follows `01-conventions.md` (normative) and `02-entity-registry.md` (normative). Section order per 01 §16.
>
> **MVP marker.** Items marked **[MVP]** ship before the end of M3. Items marked **[Later]** are designed here so the MVP leaves room for them, but they are built after launch. The rule for MVP: *include it if the storefront's code or the stored data would have to change to add it later.*

---

## 1. Summary

### 1.1 Purpose

Merchants run a custom Next.js storefront (or any headless client) and want to change what appears on a page, such as which promotion, products or categories, and in which arrangement, without a developer and without being able to break the design.

F27 splits the work in two:

- **Developers define the building blocks in code.** They define *section types* (Hero, Product row, Category tiles…), the *layout options* each section allows (`1+2`, `3×2`, `full`), what may go into each *slot*, field limits, and *page templates* with *zones* (which sections a zone accepts, and how many). The storefront pushes these definitions to the platform from CI.
- **Merchants arrange content inside those rules.** They pick sections a zone allows, reorder them, choose one of the allowed layout options, choose an allowed block type for each slot, and fill in fields. They cannot set colors, fonts, spacing, custom grids or HTML.

The platform stores the arrangement as a **layout document**. It validates every write against the definitions on every write path: dashboard, Admin API, MCP and import. It publishes immutable revisions and serves them to the storefront through the Storefront API.

### 1.2 Why the core is MVP

The reference storefront (90 §B5) is built alongside M1–M3. If its pages are hard-coded, adding layouts later means rewriting how every page renders, migrating content and re-testing the whole storefront. The parts that fix the contract between storefront code and platform data must therefore exist before the storefront is built:

| Must exist before the storefront is built | Why it cannot be added later cheaply |
|---|---|
| Definition format + push from CI | The storefront's components are organized around it |
| Layout document shape with stable node IDs | Translations, analytics and the later visual editor address nodes by ID; changing the shape later is a data migration |
| Server-side validation on every write path | Data written before validation existed may already break the rules |
| Content vs. structure permission split | Role grants are seeded once; splitting a code later changes every custom role |
| Draft/published separation + immutable revisions | Revision history cannot be reconstructed afterwards |
| Translation model (shared structure, per-locale field values) | Changing it later migrates every layout |
| Target and channel resolution order | The storefront's data fetching depends on it |
| Renderer contract (skip unknown types, isolate errors, preview annotations) | Every page template in the storefront depends on it |

Everything that is only a UI or an addition to the data, such as the form editor, the visual editor, scheduling and shared sections, is **[Later]**. Until the form editor ships, layouts are edited through the Admin API and **MCP**, for example asking Claude to swap the hero product. Template defaults from code cover first launch.

### 1.3 In scope

**[MVP]**
1. Storefront clients (a Next.js site, a mobile app) registered per environment, each serving a set of channels.
2. Versioned **definition sets** pushed by the client's CI: field types, block types, section types with layout options and slots, templates with zones, style *variants* (named, developer-defined).
3. **Layouts** per (client, target, channel): home, custom placements, and default or per-entity layouts for products, categories, collections, brands and pages.
4. Draft editing via full-document update and granular operations (MCP-friendly), with content/structure classification and permission checks.
5. Publish, immutable revisions, restore to draft, preview tokens.
6. Translations of fields marked translatable.
7. Storefront read API with resolution, localization, reference filtering, optional expansion and cache tags.
8. Compatibility check on push (breaking vs non-breaking), deprecation, "needs attention" state.
9. Next.js SDK: `defineBlock/defineSection/defineTemplate`, `layouts check|push` CLI, `<LayoutZone>` renderer, draft-mode helpers.

**[Later]**: dashboard form editor (F27.9), visual click-to-edit editor (F27.11), reference index and "used in" (F27.10), scheduled layout publishing and per-section visibility windows/audiences (F27.12), shared sections and saved presets (F27.13), environment promotion and import/export (F27.14), automatic migrations for renamed types and fields (F27.15).

### 1.4 Out of scope

- **Free-form design by merchants:** colors, fonts, spacing, custom CSS, custom grids, raw HTML, merchant-created section types. Styling is only reachable through developer-defined `variants` (e.g. `light | dark`).
- Hosting or rendering storefront HTML (headless; F27 stores data, the storefront renders).
- A/B testing of layouts (90-gaps).
- Long-form content: blog bodies and rich articles remain F21 pages. F27 arranges *sections* around and on those pages.

---

## 2. Dependencies

### 2.1 Requires

| Module | What F27 needs |
|---|---|
| F02 | Tenancy, RBAC (channel-restricted roles), audit (S-01), environment type |
| F04 | API gateway, operation registry (Admin/Storefront/MCP), outbox events, publishable keys, Storefront caching & surrogate tags (F04.15), API keys for CI pushes |
| F05 | `channel`, `channel_locale`, default locale, translation core (S-08) |
| F09 | Asset lookups (kind, dimensions, visibility), `asset_usage.sync` (S-06) |
| F07 / F08 | Read APIs for products, variants, categories, collections, brands: existence, visibility per channel, public summaries for `expand`; product → product type slug |
| F21 | `F21.1` rich-text library (field type `rich_text`); later `page` targets (page → page type slug) and URL patterns for `href` resolution (C-24) |
| F26 | Message keys for every platform-authored string (S-11). Labels inside definitions are developer content (§8.1), not platform messages |

### 2.2 Consumed by

| Module | Usage |
|---|---|
| Storefronts (reference storefront, 90 §B5) | Render every page template through `<LayoutZone>` |
| F21 | Pages and page types get layouts via `target_type = page` (C-24) |
| F25 | Navigation entries and editor screens (§12) |
| F19 / F22 | Later: section-level impression/click analytics keyed by node ID |
| MCP clients | Edit layouts in MVP before the form editor exists |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Storefront client** | A rendering application (Next.js site, mobile app) registered in an environment. It owns one active definition set and serves a set of channels. Layouts belong to a client, because different clients have different components. |
| **Definition set** | JSON produced by the SDK from code: field types, block types, section types, templates. Pushed from CI; stored as an immutable **definition version**. |
| **Block type** | A leaf component that fills a slot (Promo tile, Product card, Category tile, Newsletter form). Has fields. |
| **Section type** | A horizontal band of a page (Hero, Product row). Has fields, optional style `variants`, and one or more **layout options**. |
| **Layout option** | A named grid arrangement of a section (`1+2`, `3x2`, `full`), expressed as CSS grid areas per breakpoint, with **slots**. |
| **Slot** | A named area in a layout option. Holds exactly one block of an accepted type, or is empty. |
| **Template** | The shape of a page kind (`home`, `product`, `landing`). Declares the **targets** it can be used for and its **zones**. |
| **Zone** | An ordered list of sections inside a template. Declares accepted section types, `min`/`max`, a **mode** (`open`, `content_only`, `fixed`) and default sections. |
| **Target** | What a layout is for: `home`, `custom` (named placement such as `cart_drawer`, `announcement_bar`, `not_found`), or an entity type (`product`, `category`, `collection`, `brand`, `page`) with an optional entity ID or group key. |
| **Layout** | The stored arrangement for one (client, target, channel): which sections are in which zones, which layout option each uses, which blocks are in which slots, and the field values. |
| **Node** | A section or block instance inside a layout, with a stable server-generated ID. |
| **Structure change** | Any change to which nodes exist, their order, their type, a section's layout option or variant, or which node sits in which slot. Needs `layouts:structure`. |
| **Content change** | A change to field values only, including adding, removing or reordering items of a `list` field, and translations. Needs `layouts:write`. |
| **Revision** | An immutable published snapshot of a layout's document and translations. The storefront reads the current revision. |
| **Needs attention** | A layout whose draft no longer validates against the client's active definition version, usually after a breaking push. Its published revision keeps being served. |

---

## 4. User stories

### 4.1 Developer
- **US-F27-01** I define a *Hero* section in code with layout options `1+2`, `3x2` and `full`, say slot `a` of `1+2` takes only a *Promo* block, and run `layouts push` in CI. The platform now offers exactly these choices to merchants.
- **US-F27-02** When I remove a section type that is still used on the live home page, the push fails in CI and lists the affected layouts, before anything breaks.
- **US-F27-03** My home, category and product templates render `<LayoutZone>` for each zone. If no layout exists yet, the template defaults from my code render.
- **US-F27-04** I fetch the page's layout in one Storefront call with products already expanded with channel prices, and I get cache tags so publishing revalidates exactly that page.

### 4.2 Marketer
- **US-F27-10** I change the hero from "1 large + 2 small" to "3 × 2", put two categories and four products into the slots, and publish. I could not pick a layout or block type the developer didn't allow.
- **US-F27-11** I make a different home page for the `PL – PLN` channel than for `DE – EUR`.
- **US-F27-12** I translate the hero headline into Polish and German. Untranslated fields fall back to the default language.
- **US-F27-13** I preview my draft on the real storefront with a link before publishing, and restore last week's version if I made a mistake.

### 4.3 Catalog manager
- **US-F27-20** I edit texts and swap products in sections, but I cannot add, remove or reorder sections (no `layouts:structure`).
- **US-F27-21** I give one hero product a custom layout below its details, while all other products use the product-type default.

### 4.4 Shopper
- **US-F27-30** If a product featured on the home page is unpublished, its tile disappears instead of showing a broken card.

### 4.5 AI agent via MCP
- **US-F27-40** "Replace the hero products with this week's best sellers in the PL channel." The agent calls `storefront_layout_allowed_actions`, then `storefront_layout_set_slot_block`. The platform enforces the same rules and permissions as for the user the agent acts for, and the change stays a draft until someone with `layouts:publish` publishes it.

---

## 5. Data model

All tables are environment-scoped (**E**); `environment_id` leads every index (01 T-1). "＋ standard columns" per 01 §4. All five tables are **[MVP]**.

### 5.1 `storefront_client` (prefix `sfc`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `key` | text | N | | `[a-z][a-z0-9_-]{1,47}`, unique per env | Used by the SDK and Storefront API (`web`, `ios_app`) |
| `name` | text | N | | 1–128 | |
| `channel_ids` | uuid[] | N | `'{}'` | each FK → `channel.id` (validated); empty = all channels | Channels this client renders |
| `preview_url_template` | text | Y | | https URL ≤ 2048 (`http` only for `localhost` and `*.localhost`) with `{path}` and `{token}` placeholders | E.g. `https://shop.example.com/api/draft?token={token}&path={path}` |
| `active_definition_version_id` | uuid | Y | | FK → `layout_definition_version.id` | NULL until the first successful push |
| `last_pushed_at` | timestamptz | Y | | | |

**Indexes:** UNIQUE `(environment_id, key)`; GIN `(channel_ids)`.

### 5.2 `layout_definition_version` (prefix `ldv`), immutable

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `storefront_client_id` | uuid | N | | FK → `storefront_client.id` ON DELETE CASCADE | |
| `number` | integer | N | | monotonic per client, from 1 | |
| `definitions` | json | N | | §8.1 meta-schema; ≤ 1 MiB | Normalized definition set. `json` keeps the order of keys, which is the order of fields in the editor (`jsonb` does not) |
| `definitions_hash` | char(64) | N | | sha256 of canonical JSON | Idempotent push (BR-F27-02) |
| `sdk_name` / `sdk_version` | text | N | | ≤ 64 each | Client library that produced it |
| `source` | jsonb | N | `'{}'` | `{git_sha?, branch?, ci_run_url?}` ≤ 4 KB | Shown in push history |
| `compatibility_report` | jsonb | N | | §8.6 report | Changes vs. the previous active version and affected layouts |
| `applied_with_breaking` | boolean | N | false | | True if pushed with `allow_breaking` |
| `created_at` | timestamptz | N | now() | | |
| `created_by` | actor_ref | N | | | Usually an API key from CI |

**Indexes:** UNIQUE `(environment_id, storefront_client_id, number)`; `(environment_id, storefront_client_id, definitions_hash)`.
Only applied pushes are stored; rejected and dry-run pushes return their report without writing a row.

### 5.3 `storefront_layout` (prefix `lay`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | `version` is the optimistic lock for draft writes |
| `storefront_client_id` | uuid | N | | FK → `storefront_client.id` ON DELETE CASCADE | |
| `target_type` | enum(home\|custom\|product\|category\|collection\|brand\|page) | N | | | §3 Target |
| `target_id` | uuid | Y | | entity of `target_type` (validated, same env); only for entity types | Per-entity override |
| `target_key` | text | Y | | ≤ 64 | `custom`: placement key (required). `product`: product type slug. `page`: page type slug (group defaults). NULL otherwise |
| `channel_id` | uuid | Y | | FK → `channel.id` ON DELETE CASCADE; must be served by the client | NULL = all channels of the client |
| `template_key` | text | N | | key in active definitions; `target_type` ∈ template `targets` | |
| `draft_document` | jsonb | N | | §8.3; ≤ 512 KB | Default-locale draft |
| `draft_definition_version_id` | uuid | N | | FK → `layout_definition_version.id` | Version the draft last validated against |
| `has_unpublished_changes` | boolean | N | true | | |
| `published_revision_id` | uuid | Y | | FK → `storefront_layout_revision.id` | NULL = never published |
| `attention_state` | enum(ok\|needs_attention) | N | `ok` | | BR-F27-05 |
| `attention_reasons` | jsonb | N | `'[]'` | `[{code, path, message_key, params}]` ≤ 100 | Rendered via F26 at read time |
| `preview_secret` | text | N | | random 32 bytes base62 | Part of preview-token HMAC; rotating it revokes links |
| `draft_restored_from_revision_id` | uuid | Y | | FK → `storefront_layout_revision.id` ON DELETE SET NULL | Set by `restore_revision`, cleared by publish and discard; the next publish copies it to `restored_from_revision_id` |

Exactly one of `target_id` / `target_key` / neither, according to `target_type` (CHECK): `home` → neither; `custom` → `target_key`; `product`, `page` → `target_id` or `target_key` or neither; `category`, `collection`, `brand` → `target_id` or neither.

**Indexes:** UNIQUE `(environment_id, storefront_client_id, target_type, coalesce(target_id, '00000000-0000-0000-0000-000000000000'), coalesce(target_key, ''), coalesce(channel_id, '00000000-0000-0000-0000-000000000000'))`; `(environment_id, target_type, target_id) WHERE target_id IS NOT NULL`; `(environment_id, attention_state) WHERE attention_state = 'needs_attention'`.

### 5.4 `storefront_layout_revision` (prefix `lrv`), immutable

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `storefront_layout_id` | uuid | N | | FK → `storefront_layout.id` ON DELETE CASCADE | |
| `number` | integer | N | | monotonic per layout | |
| `document` | jsonb | N | | §8.3, without `unplaced` | Published default-locale document |
| `translations` | jsonb | N | `'{}'` | `{locale: {node_id: {path: value}}}` (published translations only) | Snapshot at publish time |
| `definition_version_id` | uuid | N | | FK → `layout_definition_version.id` | |
| `restored_from_revision_id` | uuid | Y | | FK → `storefront_layout_revision.id` | Set when published from a restored draft |
| `published_at` | timestamptz | N | now() | | |
| `published_by` | actor_ref | N | | | |

**Indexes:** UNIQUE `(environment_id, storefront_layout_id, number)`.
Retention: all revisions from the last 365 days, and at least the last 20 per layout regardless of age (BR-F27-22).

### 5.5 `storefront_layout_translation`

PK `(environment_id, storefront_layout_id, locale)`. **Deviation from 01 §12:** the translatable fields are defined in storefront code, not in this schema. Values are therefore a map keyed by node ID and field path instead of one column per field. `source_hash` is kept per value, so "outdated" is detected per field. Registered with F05 (S-08) as a dynamic-field translation source.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `storefront_layout_id` | uuid | N | | FK → `storefront_layout.id` ON DELETE CASCADE | |
| `locale` | text | N | | enabled locale ≠ default | |
| `values` | jsonb | N | `'{}'` | `{node_id: {path: {value, source_hash, translated_by: human\|machine}}}` ≤ 512 KB | Draft translations |
| `status` | enum(draft\|published) | N | `draft` | | Published translations are snapshotted into revisions |
| `updated_at` | timestamptz | N | now() | | |
| `updated_by` | actor_ref | Y | | | |

**Index:** `(environment_id, locale, status)` (S-08).

### 5.6 ER diagram

```mermaid
erDiagram
  storefront_client ||--o{ layout_definition_version : "pushes"
  storefront_client ||--o| layout_definition_version : "active"
  storefront_client ||--o{ storefront_layout : "owns"
  storefront_layout ||--o{ storefront_layout_revision : "published as"
  storefront_layout ||--o| storefront_layout_revision : "current"
  storefront_layout ||--o{ storefront_layout_translation : "per locale"
  storefront_layout }o--|| layout_definition_version : "draft validated against"
  storefront_layout_revision }o--|| layout_definition_version : "published against"
  storefront_layout }o--o| channel : "scoped to"
```

---

## 6. Business rules & invariants

### 6.1 Definitions [MVP]
- **BR-F27-01** A definition set must validate against the meta-schema (§8.1). Keys match `[a-z][a-z0-9_]{0,47}` (layout option keys also allow `+` and `x`). Limits: ≤ 50 templates, ≤ 100 section types, ≤ 200 block types, ≤ 8 layout options per section, ≤ 12 slots per layout option, ≤ 10 zones per template, ≤ 40 fields per block/section, `list` nesting depth 1. Violations → `LAYOUT_DEFINITIONS_INVALID` with JSON paths.
- **BR-F27-02** Push is atomic and idempotent. If `definitions_hash` equals the active version's hash, no version is created and the existing version is returned with `unchanged: true`.
- **BR-F27-03** Every push is compared with the client's active version (§8.6). A push containing **breaking** changes that affect existing layouts is rejected with `LAYOUT_DEFINITIONS_BREAKING` and the report, unless `allow_breaking: true`. Non-breaking changes and warnings apply immediately. `dry_run: true` returns the report without applying.
- **BR-F27-04** Field types are a closed set (§8.2). There is no color, font, spacing, CSS or HTML field type. The only styling hook is a section's `variants` (developer-named, ≤ 8), and the merchant picks one.
- **BR-F27-05** After a push with `allow_breaking`, every affected layout gets `attention_state = needs_attention` with reasons. Its **published revision keeps being served unchanged**, and its draft cannot be published until it validates. The SDK renderer skips node types the code no longer has (BR-F27-40). When a later push or edit makes the draft valid again, the state returns to `ok`.
- **BR-F27-06** `deprecated: true` on a block type, section type, layout option or template means it can no longer be **newly** used. Existing uses keep validating and rendering, and the editors and MCP flag them. Deprecate first, migrate content, then remove: this is the supported removal path that never needs `allow_breaking`.
- **BR-F27-07** Pushing requires `layout_definitions:write`. Production pushes with `allow_breaking: true` by a user session require step-up re-auth (S-02). API keys used in CI are exempt from step-up but are audited with `applied_with_breaking = true`.

### 6.2 Layouts [MVP]
- **BR-F27-10** Every draft write, through dashboard, Admin API, MCP or import, is validated against the client's **active** definition version (§8.4). Writes are all-or-nothing, and errors carry the document path (`zones.top[0].slots.b`). Unknown keys are rejected, not stripped.
- **BR-F27-11** Each write is classified as a content or structure change (§8.5). Content changes need `layouts:write`. Structure changes need `layouts:write` + `layouts:structure`. Otherwise → `PERMISSION_DENIED` with `details.change = structure`.
- **BR-F27-12** Zone modes:
  - `open`: sections may be added, removed and reordered within `accepts`, `min` and `max`.
  - `content_only`: the zone's sections are the template's `default` sections, created with the layout. Only field values (and `list` items) change. Structure writes → `ZONE_STRUCTURE_LOCKED`.
  - `fixed`: the zone is rendered from code. It is never stored, and writes to it → `ZONE_FIXED`.
- **BR-F27-13** Node IDs are 10-char base62, generated by the server, unique within a layout and stable for the node's lifetime. Moving a section keeps its ID. Replacing a slot's block with another block **type** creates a new node, and translations of the old node are dropped. Client-supplied IDs on new nodes are ignored.
- **BR-F27-14** Switching a section's layout option keeps the blocks whose slot key exists in the new option and whose type that slot accepts. Other blocks move to the section's `unplaced` list (kept in the draft, never published or served). Unplaced blocks can be dropped into a compatible slot or deleted. Switching is a structure change.
- **BR-F27-15** References: entity references (`product`, `category`, `collection`, `brand`, `page`, `link` with `entity:`) must exist in the environment at write time. Unpublished targets are allowed with a warning. Asset fields must reference existing, non-private, non-trashed assets that meet the field's `kinds`, `aspect_ratio` (±2 %) and minimum dimensions → `ASSET_CONSTRAINT`. Every draft write and publish calls F09 `asset_usage.sync` (S-06) for the draft and the current revision.
- **BR-F27-16** Publishing requires `layouts:publish`, a draft that validates against the active definition version, all `required` fields and slots filled (a required `product_list` with a manual choice needs at least one product), and zone `min` counts met. It creates a revision with the published translations, sets `published_revision_id`, clears `has_unpublished_changes`, emits `storefront_layout.published` and purges cache tag `lay_<id>`.
- **BR-F27-17** Only fields with `translatable: true` can be translated. Structure is shared across locales. A missing translation falls back to the default locale. Editing a default-locale value changes its source hash, which marks that field's translations *outdated* (shown in UI and MCP, still served).
- **BR-F27-18** `channel_id` must be a channel the client serves. A user restricted to channels may write only layouts whose `channel_id` is in their channels. Layouts with `channel_id = NULL` need an unrestricted role (S-02 channel extractor).
- **BR-F27-19** At most one layout per (client, target_type, target_id, target_key, channel). Creating a layout seeds every non-`fixed` zone with the template's `default` sections and field defaults.
- **BR-F27-20** Deleting a layout (`layouts:delete`) makes the storefront fall back per §8.7. Deleting the target entity deletes its per-entity layouts when the entity is purged (soft-deleted entities: the layouts stay, invisible because the entity is not visible). Deleting a channel deletes its channel-scoped layouts (FK cascade).
- **BR-F27-21** Draft writes take `expected_version`. Concurrent edits produce `CONFLICT`, and the client re-reads.
- **BR-F27-22** Revisions are immutable. `restore_revision` copies a revision's document and translations into the draft (a structure change). Retention per §5.4.

### 6.3 Storefront reads [MVP]
- **BR-F27-30** Resolution order is fixed (§8.7). The response names the layout that matched (`resolved_from`), so storefronts can debug fallbacks.
- **BR-F27-31** The published content is never rewritten at read time, except for: applying translations, filtering unavailable references, `hide_when_empty`, adding `href`/expansions, and dropping `fixed` zones. A referenced entity not visible in the request channel is handled by the block's `on_unavailable` (`hide_block` default, or `keep_empty`, which returns the block with `available: false`). Out-of-stock is **not** unavailable unless the field sets `exclude_out_of_stock`.
- **BR-F27-32** Node types that the client's active definitions no longer contain are still returned. Skipping them is the renderer's job (BR-F27-40), so a CI rollback restores them without touching data.
- **BR-F27-33** Drafts are returned only with a valid preview token (§9.3), which binds layout, channel, locale and expiry (60 s – 24 h, default 1 h) and always shows the **latest** draft. Preview responses are `private, no-store`.
- **BR-F27-34** Published responses carry surrogate tags `lay_<id>`, every referenced entity's tag (`prd_…`, `cat_…`, `col_…`, `brd_…`, `pag_…`, `ast_…`) and list tags for `product_list` sources (`list:product:<channel>`, `col_<id>`, `cat_<id>`). Purging is driven by F04's purge consumer (C-24).

### 6.4 Renderer contract (SDK) [MVP], normative for the reference storefront
- **BR-F27-40** The renderer never fails a page because of layout data. Unknown node types are skipped (with a development warning). Each section renders inside its own error boundary. A section whose required data is missing is skipped.
- **BR-F27-41** Every storefront template renders every zone it declares, in code order. When the API returns `null`, the template's code defaults render.
- **BR-F27-42** In preview (draft) mode only, the renderer adds `data-lay-node`, `data-lay-type` and `data-lay-zone` attributes to each node's root element. The later visual editor (F27.11) relies on them, and they are never emitted in production mode.
- **BR-F27-43** Deploy order: `layouts push` runs in CI **before** the new build goes live. Additive changes are safe in either order. `layouts check` fails the build on breaking changes unless the pipeline passes `--allow-breaking`.

---

## 7. State machines

### 7.1 Layout publication (computed state)

```mermaid
stateDiagram-v2
  [*] --> Draft : create (seeded from template defaults)
  Draft --> Published : publish / storefront_layout.published
  Published --> Changed : draft write
  Changed --> Published : publish (new revision)
  Changed --> Published : discard_draft
  Published --> Changed : restore_revision
  Draft --> [*] : delete
  Published --> [*] : delete / storefront_layout.deleted
  Changed --> [*] : delete
```

Stored as `published_revision_id` + `has_unpublished_changes`. *Draft* = never published, *Published* = no pending changes, *Changed* = published with pending draft changes. `attention_state` is an independent flag over any state (BR-F27-05). Scheduled publishing is **[Later]** (F27.12) and adds a *Scheduled* state without changing these.

---

## 8. Algorithms & computations

### 8.1 Definition set (what `layouts push` sends) [MVP]

```json
{
  "format": 1,
  "blocks": {
    "promo": {
      "label": { "en": "Promo tile", "pl": "Kafelek promocji" },
      "fields": {
        "image":    { "type": "asset", "kinds": ["image"], "aspect_ratio": ["4:5", "16:9"], "min_width": 1200, "required": true, "translatable": true },
        "headline": { "type": "text", "max": 60, "required": true, "translatable": true },
        "cta":      { "type": "link", "allow": ["entity", "path"], "label": "required", "label_max": 24 }
      }
    },
    "product_card":  { "label": { "en": "Product" },  "fields": { "product": { "type": "product", "required": true } }, "on_unavailable": "hide_block" },
    "category_tile": { "label": { "en": "Category" }, "fields": { "category": { "type": "category", "required": true }, "image": { "type": "asset", "kinds": ["image"] } } }
  },
  "sections": {
    "hero": {
      "label": { "en": "Hero" },
      "fields": { "heading": { "type": "text", "max": 60, "translatable": true } },
      "variants": ["light", "dark"],
      "default_layout": "1+2",
      "hide_when_empty": true,
      "layouts": {
        "1+2": {
          "label": { "en": "1 large + 2 small" },
          "areas": { "desktop": ["a b", "a c"], "mobile": ["a", "b", "c"] },
          "slots": {
            "a": { "accepts": ["promo"], "required": true },
            "b": { "accepts": ["product_card", "category_tile"] },
            "c": { "accepts": ["product_card", "category_tile"] }
          }
        },
        "3x2": {
          "label": { "en": "3 × 2 grid" },
          "areas": { "desktop": ["a b c", "d e f"], "mobile": ["a", "b", "c", "d", "e", "f"] },
          "slots": { "*": { "accepts": ["product_card", "category_tile", "promo"] } }
        },
        "full": { "areas": { "desktop": ["a"] }, "slots": { "a": { "accepts": ["promo"], "required": true } } }
      }
    }
  },
  "templates": {
    "home": {
      "label": { "en": "Home page" },
      "targets": ["home"],
      "zones": [
        { "key": "top",  "accepts": ["hero"], "min": 1, "max": 1, "mode": "open",
          "default": [ { "type": "hero", "layout": "1+2" } ] },
        { "key": "body", "accepts": ["product_row", "category_tiles", "promo_strip"], "max": 8, "mode": "open" },
        { "key": "brand_story", "mode": "fixed" }
      ]
    },
    "product": { "targets": ["product"], "zones": [ { "key": "below_details", "accepts": ["product_row", "promo_strip"], "max": 4 } ] },
    "cart_drawer": { "targets": ["custom"], "custom_keys": ["cart_drawer"], "zones": [ { "key": "upsell", "accepts": ["product_row"], "max": 1 } ] }
  }
}
```

Rules checked on push, beyond JSON shape:
- `areas` use CSS `grid-template-areas` syntax. Every area is a rectangle, and every slot key appears in `desktop`. A `mobile`/`tablet` area list, when given, contains exactly the slot keys. When missing, slots stack in declaration order.
- `"*"` in `slots` applies to every area name not listed explicitly.
- `accepts` reference declared block types (slots) or section types (zones). `default` sections must validate as documents.
- `label` maps a locale to text (≤ 64 chars) and must include `en`. Dashboards show the viewer's UI language when present, else `en`. These are developer content, not F26 messages.
- A template's `targets` ⊆ target types. `custom_keys` are required for and only allowed with `custom`.
- Optional `help` (≤ 200 chars per locale) on any field, block, section or zone.

### 8.2 Field types (closed set) [MVP]

| Type | Configuration | Stored value | Translatable |
|---|---|---|---|
| `text` | `max` (≤ 2 000), `multiline`, `pattern?`, `default` | string | optional |
| `rich_text` | `blocks` ⊆ F21 catalog minus `html`, `columns`, `accordion`, `product_grid`, `custom:*`; `max_bytes` ≤ 64 KB | F21 block document | optional |
| `number` | `min`, `max`, `step`, `integer`, `default` | number | no |
| `boolean` | `default` | boolean | no |
| `select` | `options: [{value, label}]` (≤ 50), `default` | option value | no |
| `date_time` | `min?`, `max?` (ISO) | ISO 8601 UTC | no |
| `asset` | `kinds` (F09 asset kinds), `aspect_ratio?` (one or a list), `min_width?`, `min_height?`, `alt: optional\|required` (`required` means `alt_override` is required) | `{asset_id, alt_override?}` | optional (whole value per locale, e.g. images containing text) |
| `link` | `allow: [entity, path, url]`, `entity_types?`, `label: none\|optional\|required` (a string; per-locale labels are the value's `label`, not the field's common `label` map), `name` (the field's label map in the dashboard, because `label` is taken), `label_max` | `{href, label?, open_in_new_tab}`; `href` ∈ `entity:<type>/<id>`, `/path`, `https://…` | label only |
| `product` | `allow_variant` | `{product_id, variant_id?}` | no |
| `product_list` | `sources ⊆ [manual, collection, category]`, `min`, `max` (≤ 24), `sorts?`, `exclude_out_of_stock` | `{source, product_ids?, collection_id?, category_id?, limit, sort?}` | no |
| `category` / `collection` / `brand` | — | `{id}` | no |
| `page` | `page_types?` | `{id}` | no |
| `list` | `item: {fields…}` (no nested `list`), `min`, `max` (≤ 50) | `[{id, …fields}]`, where each item has a stable server-generated `id` | per sub-field |

Common options: `required`, `label`, `help`, `translatable` (where allowed), `deprecated`. `link` rejects schemes other than `https`, `http`, `mailto` and `tel` (`LINK_SCHEME_FORBIDDEN`). Field paths used by translations and errors: `heading`, `cta.label`, `items.<item_id>.question`.

### 8.3 Layout document [MVP]

```json
{
  "format": 1,
  "zones": {
    "top": [
      {
        "id": "n7Kp2xQa9L", "type": "hero", "layout": "1+2", "variant": "light",
        "fields": { "heading": "Winter sale" },
        "slots": {
          "a": { "id": "b1Xy8RtQ0p", "type": "promo", "fields": { "image": { "asset_id": "ast_…" }, "headline": "Up to 40% off", "cta": { "href": "entity:collection/col_…", "label": "Shop now" } } },
          "b": { "id": "b2Zr7UvW1m", "type": "product_card", "fields": { "product": { "product_id": "prd_…" } } },
          "c": { "id": "b3Ab6CdE2n", "type": "category_tile", "fields": { "category": { "id": "cat_…" } } }
        },
        "unplaced": []
      }
    ],
    "body": []
  }
}
```

The default-locale values live in the document. Other locales live in `storefront_layout_translation.values[node_id][path]`. An empty slot is absent from `slots`. `unplaced` exists only in drafts.

### 8.4 Draft validation [MVP]

```
validate(doc, defs, layout, actor):
  t = defs.templates[layout.template_key]                     ?? INVALID TEMPLATE_UNKNOWN
  require layout.target_type ∈ t.targets                       ?? TEMPLATE_TARGET_MISMATCH
  for zone_key in doc.zones:
    z = t.zones[zone_key]                                      ?? ZONE_UNKNOWN
    if z.mode == fixed: error ZONE_FIXED
    require z.min ≤ len(doc.zones[zone_key]) ≤ z.max            ?? ZONE_LIMIT (min checked at publish only)
    for s in doc.zones[zone_key]:
      st = defs.sections[s.type]; require s.type ∈ z.accepts    ?? SECTION_TYPE_NOT_ALLOWED
      if st.deprecated and s.id is new: error SECTION_DEPRECATED
      lo = st.layouts[s.layout]                                 ?? LAYOUT_OPTION_UNKNOWN
      require s.variant ∈ st.variants ∪ {null}
      validate_fields(s.fields, st.fields)
      for slot_key, b in s.slots:
        sl = lo.slots[slot_key] ?? lo.slots["*"] (only if slot_key ∈ lo.areas) ?? SLOT_UNKNOWN
        require b.type ∈ sl.accepts                              ?? SLOT_TYPE_NOT_ALLOWED
        validate_fields(b.fields, defs.blocks[b.type].fields)
      required slots: checked at publish (SLOT_REQUIRED)
  validate_fields: type check per §8.2, limits, references (BR-F27-15), required → at publish
  enforce sizes: ≤ 512 KB JSON, ≤ 300 nodes, ≤ 30 sections per zone
  assign ids to new nodes and list items; drop client ids on new nodes
```

Required fields, required slots and zone `min` are checked **at publish**, so a marketer can save a half-finished draft. Everything else is checked on every write.

### 8.5 Change classification [MVP]

```
classify(old, new):                     # both default-locale drafts
  for each zone: if [n.id for n in old.zone] != [n.id for n in new.zone]   → structure
  for each section present in both:
    if type, layout, variant differ                                        → structure
    if {slot_key: node.id} differs or unplaced differs                      → structure
    if a block's type differs                                              → structure
  any other difference (field values, list items add/remove/reorder)       → content
  translation writes                                                       → content
```

Granular operations (§9.1) have a fixed class: `set_fields` and `translate` are content, and every other granular operation is structure.

### 8.6 Compatibility check on push [MVP]

For each difference between the active and the pushed definitions, find affected layouts. "Uses" means any layout draft or current published revision in the client that contains the item.

| Change | Class | When used by layouts |
|---|---|---|
| Add template, zone, section, block, layout option, variant, optional field, field with `default` | non-breaking | — |
| Labels, help, `deprecated: true` | non-breaking | — |
| Add a required field without `default` to a used type | breaking | Drafts fail at publish → needs attention |
| Remove a template, zone, section type, block type, layout option or variant | breaking if used | Nodes unrenderable → needs attention |
| Narrow `accepts` (zone or slot), lower `max`, raise `min` | breaking if violated | Needs attention |
| Change a field's `type`, or `translatable` true→false | breaking if values exist | Needs attention |
| Remove a field | warning | Values ignored by the renderer and dropped on next save |
| Tighten field constraints (`max`, aspect ratio, `kinds`) | warning | Existing values stay valid in revisions; the next edit must comply |
| Zone `mode` change | breaking if `open → content_only/fixed` and content differs from defaults | Needs attention |

Report: `{ from_version, to_version, changes: [{kind, path, class}], affected: [{layout_id, target, channel, reasons[]}], counts }`. Breaking with affected layouts → reject unless `allow_breaking`. When applied, affected layouts get `needs_attention` (BR-F27-05), and every other layout is revalidated lazily on its next write.

### 8.7 Storefront resolution & read pipeline [MVP]

```
storefront_layout.get(client_key, target, channel, locale, preview_token?, expand?):
  client = storefront_client(key)                 ?? NOT_FOUND STOREFRONT_CLIENT_UNKNOWN
  require client.channel_ids empty or channel ∈ client.channel_ids   ?? CHANNEL_NOT_SERVED
  candidates =
    home                → [(home, -, -)]
    custom(key)         → [(custom, -, key)]
    product(id)         → [(product, id, -), (product, -, product_type_slug(id)), (product, -, -)]
    page(id)            → [(page, id, -), (page, -, page_type_slug(id)), (page, -, -)]
    category|collection|brand(id) → [(type, id, -), (type, -, -)]
  for c in candidates:                             # entity first, then group, then type default
    for ch in [channel, NULL]:                     # channel-specific before all-channels
      lay = find(client, c, ch)
      if lay and (preview_token ? true : lay.published_revision_id): goto found
  return null                                      # renderer uses code defaults (BR-F27-41)
found:
  if preview_token: verify(lay, channel, locale); doc = lay.draft_document; tr = draft translations
  else:              rev = lay.published_revision; doc = rev.document; tr = rev.translations
  drop zones that are fixed in the active definitions; drop unplaced
  apply tr[locale] per node/path, else default locale
  for each reference: visible = owner.is_visible(entity, channel)   # F07/F08/F21 public visibility
    not visible → on_unavailable (hide_block | keep_empty with available=false)
  product_list: evaluate source (manual ids filtered | collection/category query), sort, limit, visibility
  sections with hide_when_empty whose blocks were all filtered out → removed
  links: return target {type, id, slug}; add href when F21 URL patterns are available (C-24)
  expand (optional: products, categories, collections, brands, pages, assets):
    attach owners' public summaries (F07 PublicProductSummary with channel price, F09 PublicAsset …)
  return { layout_id, revision (number|draft), resolved_from, template, zones, cache tags (BR-F27-34) }
```

Target lookups are ≤ 6 indexed reads, served from a per-client in-memory index refreshed on `storefront_layout.*` events.

---

## 9. API

Errors follow 01 §11. Domain codes: `LAYOUT_DEFINITIONS_INVALID`, `LAYOUT_DEFINITIONS_BREAKING`, `STOREFRONT_CLIENT_UNKNOWN`, `CHANNEL_NOT_SERVED`, `TEMPLATE_UNKNOWN`, `TEMPLATE_TARGET_MISMATCH`, `ZONE_UNKNOWN`, `ZONE_FIXED`, `ZONE_STRUCTURE_LOCKED`, `ZONE_LIMIT`, `SECTION_TYPE_NOT_ALLOWED`, `SECTION_DEPRECATED`, `LAYOUT_OPTION_UNKNOWN`, `SLOT_UNKNOWN`, `SLOT_TYPE_NOT_ALLOWED`, `SLOT_REQUIRED`, `ASSET_CONSTRAINT`, `REFERENCE_NOT_FOUND`, `LINK_SCHEME_FORBIDDEN`, `NEEDS_ATTENTION` (publish blocked), `INVALID_PREVIEW_TOKEN`. Added by F27.1: `BLOCK_UNKNOWN`, `SECTION_TYPE_UNKNOWN`, `BLOCK_DEPRECATED`, `LAYOUT_OPTION_DEPRECATED` (a deprecated block or layout option cannot be newly used, like `SECTION_DEPRECATED`, BR-F27-06) and the warning `REFERENCE_UNPUBLISHED` (a referenced product or category exists but is not published; the draft saves, publishing is checked again). `LAYOUT_DEFINITIONS_INVALID` carries one item per issue: `field` is `definitions.<path>`, `details.issue` the validator code.

### 9.1 Admin operations [MVP]

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `storefront_client.create` / `update` | `key`, `name`, `channel_ids`, `preview_url_template?` | StorefrontClient | `layout_definitions:write` | `storefront_client.created/updated` | `UNIQUE`, `INVALID` |
| `storefront_client.list` / `get` | — / `id\|key` | (connection of) StorefrontClient incl. active version summary | `layout_definitions:read` | | |
| `storefront_client.delete` | `id`, `confirm` | ok (cascades layouts) | `layout_definitions:write` (step-up in production) | `storefront_client.deleted` | `CONFIRMATION_REQUIRED` (with layout counts) |
| `layout_definition.push` | `client_key`, `definitions`, `sdk_name`, `sdk_version`, `source?`, `dry_run?`, `allow_breaking?` | `{ version (number, id) \| null, unchanged, report }` | `layout_definitions:write` | `layout_definition.pushed`, `storefront_layout.attention_changed` × n | `LAYOUT_DEFINITIONS_INVALID`, `LAYOUT_DEFINITIONS_BREAKING` |
| `layout_definition.list` / `get` | `client_key` / `id` | versions (with reports) / full definitions | `layout_definitions:read` | | |
| `storefront_layout.list` | `filter {client_key, target_type, target_id, target_key, channel_id, attention_state, has_unpublished_changes, template_key}`, sort | connection | `layouts:read` | | |
| `storefront_layout.get` | `id`, `locale?` (find by target through `list` filters; with `locale` the response adds that locale's `translation` with its outdated paths, or null) | Layout (draft, current revision summary, attention, computed state) | `layouts:read` | | |
| `storefront_layout.create` | `client_key`, `target {type, id?, key?}`, `channel_id?`, `template_key` | Layout (seeded draft) | `layouts:write` + `layouts:structure` | `storefront_layout.created` | `UNIQUE`, `TEMPLATE_TARGET_MISMATCH` |
| `storefront_layout.update` | `id`, `draft_document`, `expected_version` | Layout + `warnings[]` + `change_class` | per §8.5 | `storefront_layout.updated` | §8.4 codes, `CONFLICT`, `PERMISSION_DENIED` |
| `storefront_layout.add_section` | `id`, `zone`, `type`, `layout?`, `position?`, `expected_version` | Layout + new node id | structure | `storefront_layout.updated` | `ZONE_LIMIT`, `SECTION_TYPE_NOT_ALLOWED` |
| `storefront_layout.move_section` | `id`, `node_id`, `zone`, `position` | Layout | structure | ″ | `ZONE_*` |
| `storefront_layout.remove_section` | `id`, `node_id`, `expected_version` | Layout (the section's unplaced blocks go with it) | structure | ″ | `ZONE_FIXED`, `ZONE_STRUCTURE_LOCKED` (zone `min` is a publish check, §8.4) |
| `storefront_layout.set_section_layout` | `id`, `node_id`, `layout`, `variant?` | Layout (+ moved-to-unplaced list) | structure | ″ | `LAYOUT_OPTION_UNKNOWN` |
| `storefront_layout.set_slot_block` | `id`, `section_node_id`, `slot`, `type` \| `null` (clear) \| `unplaced_node_id`, `fields?` | Layout | structure | ″ | `SLOT_TYPE_NOT_ALLOWED` |
| `storefront_layout.set_fields` | `id`, `node_id`, `fields` (partial, merged) | Layout | `layouts:write` | ″ | field errors |
| `storefront_layout.targets` | — | Clients (key, name, served channels, `can_preview`) with the templates of their active definitions (label, `targets`, `custom_keys`); what a layout can be created for, readable without `layout_definitions:read` | `layouts:read` | | |
| `storefront_layout.allowed_actions` | `id`, `node_id?` | For the caller's permissions: allowed section types per zone with remaining capacity, layout options (with `areas` for thumbnails), accepted block types per slot, field schemas, translatable paths, outdated translations | `layouts:read` | | |
| `storefront_layout.validate` | `id`, `draft_document?`, `for_publish?` | `{ valid, errors[], warnings[], change_class }` | `layouts:read` | | |
| `storefront_layout.translate` | `id`, `locale`, `values {node_id: {path: value \| null}}`, `status?`, `translated_by?` | Translation + outdated paths | `layouts:write` + `translations:write` | `storefront_layout.translation.updated` | `INVALID` (non-translatable path) |
| `storefront_layout.publish` | `id`, `expected_version` | `{ layout, revision, warnings[] }` (`STATE_TRANSITION` when a published layout has no unpublished changes) | `layouts:publish` | `storefront_layout.published` | `REQUIRED`, `SLOT_REQUIRED`, `ZONE_LIMIT`, `NEEDS_ATTENTION` |
| `storefront_layout.discard_draft` | `id` | Layout (draft = current revision) | `layouts:write` | `storefront_layout.updated` | `STATE_TRANSITION` (never published) |
| `storefront_layout.revisions` | `id`, `first/after` | revision summaries | `layouts:read` | | |
| `storefront_layout.restore_revision` | `id`, `revision_id`, `expected_version` | LayoutWriteResult (draft replaced, node ids kept) | `layouts:write` + `layouts:structure` | `storefront_layout.updated` | `NOT_FOUND` |
| `storefront_layout.preview_token` | `id`, `channel_id`, `locale?`, `ttl_s?` (60–86 400, default 3 600) | `{ token, preview_url (client template with target path; null while the path is unknown), expires_at }` | `layouts:read` | — (audit) | `CHANNEL_NOT_SERVED`, `INVALID` (`channel_mismatch`) |
| `storefront_layout.rotate_preview_secret` | `id` | `{ id, rotated }` | `layouts:write` | — (audit) | |
| `storefront_layout.delete` | `id` | ok | `layouts:delete` | `storefront_layout.deleted` | |

Preview token = `base64url(layout_id | exp | channel | locale | HMAC_SHA256(env_preview_key ‖ layout.preview_secret, payload))`, the same construction as F21 page previews.

### 9.2 Storefront API [MVP]

| Operation | Input | Output |
|---|---|---|
| `storefront_layout.resolve` (named so because operation names are unique across surfaces and the Admin read is `storefront_layout.get`) | `client` (key), target sent flat as `target_type`, `target_id` \| `target_slug`, `target_key` (so the read is a cacheable GET), `channel?`, `locale?`, `preview_token?`, `expand?` (comma list) | `{ layout: null \| { layout_id, revision (number \| "draft"), resolved_from {target, channel_id}, template, locale, zones: {zone_key: [section…]} } }` per §8.7 (a bare JSON `null` body is avoided). Each section has `id, type, layout, areas, variant, fields, slots`, each block `id, type, fields, available`; references return `{type, id, slug, available, href}` plus the owner summary (`product`, `category`, `collection`, `brand`) when expanded |

Publishable key + `channel` as for every Storefront op (F04). Cacheable as an F04 Storefront read when there is no preview token. `target.slug` lets a catch-all route skip a separate lookup.

### 9.3 MCP specifics [MVP]

- All Admin operations are tools (`storefront_layout_set_fields`, `storefront_layout_publish`, …). Destructive: `storefront_layout_delete`, `storefront_client_delete`. `layout_definition_push` is not in the `essentials` toolset (R-02), because definitions come from CI.
- `storefront_layout_allowed_actions` is the agent's entry point: it lists only the choices the caller may make, so agents do not guess at keys. Its output includes an ASCII thumbnail per layout option (rendered from `desktop` areas) for chat display.
- Agents edit drafts. Publishing needs `layouts:publish` on the user the session acts for, and follows F04 confirmation rules for writes.

---

## 10. Events

### 10.1 Emitted [MVP]

| Event | Trigger | Payload notes |
|---|---|---|
| `storefront_client.created` / `updated` / `deleted` | CRUD | snapshot |
| `layout_definition.pushed` | applied push | `{ client_key, version_number, version_id, report.counts, applied_with_breaking }` |
| `storefront_layout.created` / `updated` / `deleted` | CRUD, draft writes (`updated` coalesced ≤ 1 per 10 s per layout) | snapshot without document if > 256 KB; `change_class` on updated |
| `storefront_layout.published` | publish | `{ layout_id, revision_id, revision_number, client_key, target, channel_id }`. Storefronts use it to call `revalidateTag` |
| `storefront_layout.translation.updated` | translate | `{ layout_id, locale, paths: [{node_id, path}] }` |
| `storefront_layout.attention_changed` | push or edit changes `attention_state` | `{ layout_id, state, reasons }` |

### 10.2 Consumed [MVP]

| Event | Action |
|---|---|
| `product.purged`, `category.deleted`, `collection.deleted`, `brand.deleted`, `page.deleted` (purge phase) | Delete per-entity layouts of that entity (BR-F27-20), emitting `storefront_layout.deleted`. Consumer key `layout_cleanup` |
| `channel.deleted` (F05) | FK cascade deletes channel-scoped layouts. Remove the channel from `storefront_client.channel_ids` |
| `channel.locale_removed` (F05) | Drop that locale's translation rows of the channel's layouts (all-channel layouts keep theirs: other channels may still use the locale) |
| `asset.purged` (F09) | Layouts whose draft or current revision uses it get `needs_attention` (`ASSET_DELETED`), emitting `attention_changed` |

---

## 11. Permissions [MVP]

Columns as F02 §11.2.2 (Ch = channel-restrictable, S = step-up, SA Store admin, CM Catalog manager, OM Order manager, MM Marketing manager, CS Customer support, RO Read-only, Dev Developer).

| Code | Grants | Ch | S | SA | CM | OM | MM | CS | RO | Dev |
|---|---|---|---|---|---|---|---|---|---|---|
| `layouts:read` | View layouts, revisions, allowed actions, preview links | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `layouts:write` | Content changes: field values, list items, translations, discard draft | ✔ | | ✔ | ✔ | | ✔ | | | |
| `layouts:structure` | Structure changes: add/remove/reorder sections, layout options, variants, slot block types, create layouts, restore revisions | ✔ | | ✔ | | | ✔ | | | |
| `layouts:publish` | Publish layouts | ✔ | | ✔ | | | ✔ | | | |
| `layouts:delete` | Delete layouts | ✔ | | ✔ | | | ✔ | | | |
| `layout_definitions:read` | Storefront clients, definition versions, push reports | | | ✔ | | | | | | ✔ |
| `layout_definitions:write` | Register clients, push definitions (incl. `allow_breaking`) | | ✔ | ✔ | | | | | | ✔ |

Implications: `layouts:structure` implies `layouts:write`; `layouts:write` and `layouts:publish` imply `layouts:read`; `layout_definitions:write` implies `layout_definitions:read`. Step-up for `layout_definitions:write` applies only to `storefront_client.delete` and `allow_breaking` pushes by user sessions in production (BR-F27-07).

---

## 12. Dashboard UI

The Admin API and MCP cover everything below as well; the screens only call the operations of §9.1. Labels and help of templates, sections, blocks, fields and options are shown in the viewer's UI language, else `en` (§8.1); a missing label falls back to the key with its underscores as spaces.

- **12.1 Storefronts** (`/settings/storefronts`, F27.8, `layout_definitions:read`): the registered clients with served channels, active definition version, last push and the number of layouts that need attention. A row opens a side sheet with these facts, the push history (version, time, SDK, git reference, counts of the compatibility report; a version opens its changes and affected layouts) and the layouts that need attention, with links. Create and edit (key only on create, name, channels, preview URL template) are a dialog (F25 §12.8.1). Removing a channel that layouts use and deleting a client answer `CONFIRMATION_REQUIRED`: the dialog shows the number of layouts and asks again.
- **12.2 Layouts list** (`/layouts`, F27.9, `layouts:read`): grouped by client; each row names its target (Home page, a placement, "All products", a product type, one product…), the channel, the computed state and an attention badge, with filters for client, state and attention. The home page and every placement of the active templates that have no layout yet are listed as "Shows the shop's own version", with **Edit**, which creates the layout from the template's defaults and opens it. **New layout** opens a dialog: storefront, target, channel (all by default), template when more than one fits.
- **12.3 Layout form editor** (`/layouts/{id}`, F27.9):
  - Two columns: the zones with their sections, and the form of the selected section. The selected node is in the URL (`?section=`). Below 1024 px one column shows either the zones or the form, with a way back.
  - Zones are cards with an "Add section" menu limited to `can_add`; they show how many sections they hold and may hold. Sections are rows with up, down and drag within the zone, and remove with a confirmation. `fixed` zones are listed as "part of the shop's code", `content_only` zones have no structure controls.
  - The form of a section: layout options as thumbnails drawn from `areas.desktop`, the variant, the fields of the section, then each slot with the block it holds (its type is chosen from the accepted ones, or empty) and the block's fields, then the tray of unplaced blocks (put into a slot that accepts them, or delete).
  - Forms are generated from the field schemas (§8.2), with a counter for texts with a limit (`42/60`). Every field that points to a product, category, collection, brand or page is a search field that shows names; categories, collections and brands can be created in a dialog over the editor (BR-F25-56).
  - Structure changes are saved at once (granular operations). Field values are kept in the page and saved together by **Save draft** (one `storefront_layout.update`, so the save is all-or-nothing); a structure change keeps the unsaved values. An error of the API is shown at its field. Leaving the page with unsaved values asks first.
  - A `CONFLICT` shows "Somebody else changed this layout": the page loads the current draft and keeps the unsaved values on top of it.
  - "To finish before publishing" lists what `storefront_layout.validate` with `for_publish` reports, each line opening its section.
  - **Publish** saves first when there are unsaved values. Also: **Preview** (link for a channel and a time, copy, revoke), **Discard draft**, **Revisions** (list, restore into the draft), **Delete**.
  - Language select: the texts of `translatable_paths` side by side with the default language, outdated ones marked, saved as draft or ready for the next publish.
  - Users without `layouts:structure` see the same screen without structure controls; without `layouts:write` it is read-only.
- **12.4 Visual editor** (F27.11): the storefront in an iframe with the preview token; click-to-select using the `data-lay-*` annotations (BR-F27-42); sidebar = 12.3 controls for the selected node; unsaved edits sent to the iframe via `postMessage` for instant preview.

---

## 13. Edge cases & failure modes

| Case | Behavior |
|---|---|
| Storefront deploys new code but CI push failed | New components have no data yet and render code defaults. Old types keep rendering. Nothing breaks (BR-F27-41, 43) |
| Rollback of storefront code after a breaking push | Published revisions still contain the old nodes (BR-F27-32), so the rolled-back code renders them again. Re-push the old definitions to clear attention |
| Two marketers edit the same layout | Second write gets `CONFLICT`, re-read and retry. The form editor (Later) shows a "changed by X" banner |
| Featured product unpublished in one channel only | Hidden in that channel only (BR-F27-31) |
| Hero `min: 1` but the only hero's required promo is removed | Saving the draft is allowed. Publishing is blocked with `SLOT_REQUIRED` at the path |
| Product layout override for a product that changes product type | Entity override still wins. The group default now resolves via the new type slug |
| Channel removed from a client's `channel_ids` | Its channel-scoped layouts stay but cannot resolve. `storefront_client.update` warns with the count and requires `confirm` |
| Staging and production use different code versions | Each environment has its own clients and pushes. Definitions are never copied between environments |
| Very large `product_list` from a category | Capped by field `max` (≤ 24) and evaluated at read time with caching. List tags purge it |
| A locale is added to a channel | Translations are empty and fall back to the default locale. F05 translation jobs can fill translatable paths |
| An agent submits a whole document with invented keys | Rejected with paths (BR-F27-10). `allowed_actions` is the recommended entry point |

---

## 14. Non-functional

- **Limits:** ≤ 10 storefront clients per environment; definitions ≤ 1 MiB; layout document ≤ 512 KB, ≤ 300 nodes, ≤ 30 sections per zone; ≤ 5 000 layouts per client (per-entity overrides count); translations ≤ 512 KB per locale per layout. Plan overrides per F03.
- **Performance:** `storefront_layout.get` p95 < 150 ms cached and < 300 ms uncached with `expand=products` for 24 products. Push with compatibility check < 5 s for 5 000 layouts (affected-layout scan runs over a per-client index of used keys, maintained on write).
- **Retention:** revisions per §5.4; definition versions kept while any layout's draft or revision references them, plus the last 50 per client.
- **Security:** no HTML or CSS from merchants; links scheme-checked; assets must be public; preview tokens HMAC-signed and revocable per layout; definitions accepted only from principals with `layout_definitions:write`. Labels and help text from definitions are rendered as plain text in dashboards.
- **Audit:** every write (S-01), including pushes with their report counts.
- **Environment data (S-04):** `seed` (none), `export`/`import` (clients, definition versions, layouts, revisions, translations), `reset`, `purge`. Promotion diff/apply is Later (F27.14).

---

## 15. Acceptance criteria

- **AC-F27-01** Given a client `web` with no versions, when CI pushes a valid definition set, then version 1 becomes active. When the same set is pushed again, then no version is created and `unchanged = true`.
- **AC-F27-02** Given the published home layout uses section `hero`, when a push removes `hero`, then it is rejected with `LAYOUT_DEFINITIONS_BREAKING` listing that layout. With `allow_breaking`, then the push applies, the layout is `needs_attention`, and `storefront_layout.get` still returns the published hero.
- **AC-F27-03** Given a user with `layouts:write` but not `layouts:structure`, when they change the hero headline, then it saves. When they reorder two sections, then `PERMISSION_DENIED` with `details.change = structure`.
- **AC-F27-04** Given slot `a` of hero `1+2` accepts only `promo`, when a `product_card` is set there, then `SLOT_TYPE_NOT_ALLOWED` at `zones.top[0].slots.a`.
- **AC-F27-05** Given zone `body` with `max: 8` containing 8 sections, when a 9th is added, then `ZONE_LIMIT`.
- **AC-F27-06** Given a `content_only` zone, when a section is added, then `ZONE_STRUCTURE_LOCKED`. When a field in it is edited, then it saves. Writing to a `fixed` zone returns `ZONE_FIXED`.
- **AC-F27-07** Given a hero `1+2` with blocks in a, b, c, when its layout becomes `full`, then the promo stays in `a`, the blocks from b and c are in `unplaced`, and the published response never contains unplaced blocks.
- **AC-F27-08** Given an asset field with `aspect_ratio: 16:9`, when a 4:3 image is set, then `ASSET_CONSTRAINT`. Given `text max 60`, when 61 characters are sent, then `INVALID` at the field path.
- **AC-F27-09** Given a valid draft, when it is published, then revision n+1 exists, `storefront_layout.published` is emitted, tag `lay_<id>` is purged, and the next Storefront read returns the new content.
- **AC-F27-10** Given unpublished draft changes, when the Storefront API is called without a token, then the published revision is returned. With a valid preview token, then the latest draft is returned with `no-store`. With an expired token, then `INVALID_PREVIEW_TOKEN`.
- **AC-F27-11** Given a product-type default layout for `suit` and an override for product X in channel PL, when product X is requested in PL, then the override resolves. In DE, then the `suit` default resolves. For a product of another type with no type default, then `null`.
- **AC-F27-12** Given a home layout whose product card references a product unpublished in PL, when read in PL, then that block is omitted. If it was the only block of a `hide_when_empty` section, then the section is omitted.
- **AC-F27-13** Given a translatable headline translated to `pl`, when read with `locale=pl`, then the Polish text is returned. When the default-locale headline changes, then the `pl` value is reported outdated but still served. `locale=de` without a translation returns the default-locale text.
- **AC-F27-14** Given revisions 1–5, when revision 3 is restored, then the draft equals revision 3 and the published content is unchanged until publish, whose new revision has `restored_from_revision_id = rev 3`.
- **AC-F27-15** Given a user restricted to channel PL, when they edit a layout with `channel_id = NULL`, then `PERMISSION_DENIED`. Editing the PL-scoped layout succeeds.
- **AC-F27-16** Given an MCP session acting for a Catalog manager, when it calls `storefront_layout_allowed_actions`, then structure actions are absent. A `set_fields` call succeeds and is audited with actor `agent` and the user.
- **AC-F27-17** Given a response containing a section type the SDK's registry lacks, when `<LayoutZone>` renders, then that section is skipped and the others render. Given a section component that throws, then only that section is missing.
- **AC-F27-18** Given draft mode, then node roots carry `data-lay-node`, `data-lay-type` and `data-lay-zone`. In production mode, then they do not.
- **AC-F27-19** Given a product with an override layout is purged, then its override layout is deleted. Given a channel is deleted, then its channel-scoped layouts are deleted.
- **AC-F27-20** Given the reference storefront, when no layout exists for home, then the home template renders its zone defaults from code, and `layouts check` in CI passes.

---

## 16. Build slices

| Slice | MVP | Scope | Depends on | Done when |
|---|---|---|---|---|
| **F27.1** Definitions & document library | **MVP** | Meta-schema (§8.1), field types (§8.2), document validator (§8.4), change classifier (§8.5), compatibility checker (§8.6). Published as a language-neutral JSON-schema + conformance fixtures shared by server and SDK (`packages/layouts/schema/definitions.schema.json`, `packages/layouts/fixtures/*.json`; patches are RFC 6902) | F21.1 (rich-text subset), F04 core | Conformance suite green on server and SDK; AC-F27-04–08 at library level |
| **F27.2** Storefront clients & definition push | **MVP** | `storefront_client`, `layout_definition_version`, push (dry run, breaking gate, idempotency), list/get, events, audit, permissions | F27.1, F05.3 (channels), F02 permission catalog | AC-F27-01, 02 (push part) |
| **F27.3** Layouts core | **MVP** | `storefront_layout`, create/seed, update, granular ops, `allowed_actions`, `validate`, permission classification incl. channel extractor, reference checks (F07/F08 reads), assets (F09 + `asset_usage.sync`), attention state, S-04 export/import/reset/purge, consumed delete events | F27.2, F07.1, F08.1, F09 core | AC-F27-03–08, 15, 16, 19 |
| **F27.4** Publish, revisions & preview | **MVP** | `storefront_layout_revision`, publish, discard, revisions, restore, preview tokens, retention job | F27.3 | AC-F27-09, 10 (admin part), 14 |
| **F27.5** Translations | **MVP** | `storefront_layout_translation`, translate, outdated detection, revision snapshot, F05 registry (S-08) | F27.3, F05.9 | AC-F27-13 |
| **F27.6** Storefront API | **MVP** | `storefront_layout.get`: resolution, localization, reference filtering, `product_list` evaluation, expansion, cache tags, F04 purge mapping (C-24) | F27.4, F27.5, F04.15, F07/F08 storefront reads | AC-F27-10, 11, 12 |
| **F27.7** Next.js SDK & CLI | **MVP** | `defineBlock/defineSection/defineTemplate`, `layouts check\|push`, `<LayoutZone>` with error isolation and preview annotations, draft-mode route helper, typed props from definitions. The reference storefront renders home, category, product and cart drawer through zones | F27.2, F27.6 | AC-F27-17, 18, 20 |
| **F27.8** Dashboard: storefronts | Later (M4) | §12.1 | F27.2, F25 | Clients and their push history are managed without the API |
| **F27.9** Dashboard: layout form editor | Later (M4) | §12.2–12.3 | F27.4, F27.5, F09.14 (AssetPicker), F25 | The home page is edited, previewed, published and rolled back from the dashboard |
| **F27.10** Reference index & "used in" | Later (M4) | `storefront_layout_reference` (to register), "used in" on product/category/asset screens, delete warnings | F27.3 | |
| **F27.11** Visual editor | Later (M5) | §12.4, `postMessage` protocol in SDK | F27.9 | |
| **F27.12** Scheduling & section visibility | Later (M5) | Scheduled revision publish/unpublish; per-section date window and customer-group audience | F27.4, F14 groups | |
| **F27.13** Shared sections & saved presets | Later (v1.1) | One section instance reused across layouts; saved section presets | F27.3 | |
| **F27.14** Promotion & import/export | Later (v1.1) | S-04 `natural_key/diff/apply` for layouts; F23 handlers (S-07) | F27.4, F02 promotion, F23 | |
| **F27.15** Definition migrations | Later (v1.1) | `renamed_from` on types, fields and layout options, with automatic data migration on push | F27.2 | |

Parallelism: F27.1 first; then F27.2; F27.3 → (F27.4 ∥ F27.5) → F27.6; F27.7 starts against stubs after F27.2 and finishes after F27.6. One F27 writer at a time (91 ground rule 4) except F27.7, which lives in the SDK repository.

Implementation notes (F27.3):
- **Write result.** Every draft write returns `LayoutWriteResult { layout, change_class, warnings[], node_id?, moved_to_unplaced? }`; validation errors are one `ApiError` item per issue with `field` = the document path (`zones.top[0].slots.a.fields.headline`).
- **Permission split.** A write classified `structure` (§8.5) without `layouts:structure` fails `PERMISSION_DENIED` with `details.change = 'structure'`. A channel-restricted caller (`api_key.channel_ids`) reads null-channel layouts and its own channels but writes only its own channels' layouts.
- **`set_slot_block` modes:** `unplaced_node_id` moves an unplaced block into the slot (a current occupant goes to `unplaced`); `type: null` clears the slot; the same type keeps the node and merges `fields`; a different type creates a new node. `move_section` takes `expected_version` like every granular op.
- **Coalescing.** `storefront_layout.updated` is emitted at most once per 10 s per layout, tracked in `storefront_layout.updated_event_at`; every write is still audited with its `change_class`.
- **References.** Until C-24(b) `is_visible` predicates are exposed as operations, the reference directory reads the owners' tables read-only (product `active`, category/brand visible, collection with a published listing, page `published`).
- **Assets.** Usage entity `storefront_layout` (prefix `lay`), fields `layout.draft` (F27.3) and `layout.revision` (F27.4), synced through `asset_usage.sync`.
- **Environment data (S-04).** `exportLayoutsData` / `importLayoutsData` / `resetLayoutsData` / `purgeLayoutsData` exist; the F02 provider interface currently calls only `seed`, so the provider `F27.layouts` seeds nothing.
- `allowed_actions.outdated_translations` is `[]` until F27.5.

Implementation notes (F27.4):
- **Publish** validates the draft in the publish phase against the active definitions (required fields and slots, zone `min`), checks references (unpublished ones are warnings), stores `publishedForm` (no `unplaced`) as revision `max + 1` and syncs asset usage field `layout.revision`. Publishing a published layout without unpublished changes is `STATE_TRANSITION`. The cache purge of `lay_<id>` is F04's mapping of `storefront_layout.published` (C-24 a); F27 only emits the event. Revision `translations` stay `{}` until F27.5.
- **Discard** copies the current revision (document and its definition version) into the draft, emits `storefront_layout.updated` with the change class, and leaves `attention_state` as it is.
- **Restore** goes through the normal draft write as a structure change, with the revision's node ids treated as known (BR-F27-13), and sets `draft_restored_from_revision_id`.
- **Preview keys.** `env_preview_key = HMAC_SHA256(PREVIEW_SIGNING_KEY, "preview:" ‖ environment_id)`; `PREVIEW_SIGNING_KEY` is API configuration (required in production, a development key otherwise) and F21 reuses it. The token is `base64url("lay_…|exp_unix|chn_…|locale|" ‖ base64url(HMAC))`; `verifyPreviewToken` (`apps/api/src/layouts/preview.ts`) is what F27.6 calls. The channel must be served by the client and match a channel-scoped layout. `preview_url` is filled for `home` (`/`) only until F21.4 URL patterns give target paths. Issuing a token is audited (`execute`), rotating the secret too.
- **Retention** (BR-F27-22) runs in the worker's hourly maintenance (`layout_revision_retention`): revisions older than 365 days that are not among the last 20 of their layout and not the current one are deleted.

Implementation notes (F27.6):
- **Operation.** `storefront_layout.resolve`, `GET /storefront/api/layout` (§9.2). Handler `apps/api/src/layouts/storefront-resolve.ts`; the channel and locale are resolved as in F07 storefront reads (explicit `channel`, or the key's only channel; locale matched against the channel's locales, else its default). Moves onto the shared F04.15 layer when that lands.
- **Owner reads (C-24 b).** Visibility, slugs and summaries come from the owners' own Storefront operations (`storefront_product.list` by ids/slugs, `storefront_category.get`, `storefront_collection.get`, `storefront_brand.get`, `storefront_collection.products`, `storefront_category.products`, `media.assets`) through the `LayoutStorefrontReads` port (`storefront-reads.ts`), so no F07/F08/F09 table is read. Pages come from `storefront_page.get`: a reference to a page answers its `path` as `href`, and a page target resolves by the page, then its page type, then the type default.
- **Targets.** A product, category, collection or brand target that is not visible in the channel is `NOT_FOUND` (field `target_id`/`target_slug`). `custom` needs `target_key` (`REQUIRED`).
- **Preview.** The token's layout is returned (latest draft and draft translations of the token locale, else the request locale) when it belongs to the client, is a candidate of the requested target and the token channel equals the request channel; otherwise `INVALID_PREVIEW_TOKEN` with `reason` `layout`, `target`, `channel`, `signature`, `expired` or `malformed`. Preview responses are `private, no-store` without surrogate keys.
- **Unavailable references.** A block whose direct reference (`product`, `category`, `collection`, `brand`, `page`, entity `link`) is not visible follows `on_unavailable`; references inside `list` items and section fields are returned with `available: false`. `product_list` keeps only visible products (in stock with `exclude_out_of_stock`); a `sort` the owner operation does not know falls back to the source's default order. `hide_when_empty` removes a section whose blocks were all filtered out; a section published without blocks (its content in fields) has lost nothing and is returned.
- **Values.** `asset` → `{asset_id, alt, asset?}` (`asset` with `expand=assets`); `link` → `{href, label, open_in_new_tab, target}` (`href` is the category `url_path` for category links, null for other entity links until F21.4); field values of node types or fields the definitions do not know are returned as stored (BR-F27-32). Field specs come from the document's own definition version; fixed zones and `areas` from the active one.
- **Cache tags (BR-F27-34).** `lay_<id>`, `chn:<chn_id>`, the public id of every referenced entity and asset (visible or not), `col_<id>`/`cat_<id>` + `list:product:<chn_id>` for list sources, and `layoutTargetTag(client_key, target, channel_id)` (`lay:t:<16 hex>`, `@commerce/layouts`) for every resolution candidate checked up to the match. F04's purge consumer purges `lay_<id>` and the layout's own target tag on `storefront_layout.published` / `.deleted`, so a newly published, more specific layout also refreshes pages that fell back past it (F04 §8.16). `s-maxage=60`.
- The per-client in-memory index of §8.7 is not built: resolution is one indexed query over the candidates.

Implementation notes (F27.5):
- **Values.** `values` stores `{node_id: {path: {value, source_hash, translated_by}}}`; `source_hash` is sha256 of the canonical JSON of the default-locale value at translation time. A text value must be a string within the field's `max` (a link label within `label_max`, default 64); other translatable types take the default value's JSON shape. Paths that are not translatable, or whose node left the draft, are `INVALID` (`not_translatable`) at `values.<node_id>.<path>`. Values of nodes that left the draft are dropped on the next write and ignored when reading and snapshotting (BR-F27-13).
- **Locales.** The locale must be active in the environment and not its default (`INVALID` at `locale`, `default_locale` / `not_enabled`). Until F05 exposes a locale read, F27 reads `environment_locale` read-only (03 C-24 d).
- **Status and publish.** `status: published` marks a published layout as having unpublished changes; the next publish snapshots the published locales into the revision (`{locale: {node_id: {path: value}}}`), outdated values included. `restore_revision` writes the revision's snapshot back as published translations, hashed against the restored document.
- **Open:** registering `storefront_layout_translation` with the F05 translation registry (S-08) is not done: F05's registry (`apps/api/src/translations/registry.ts`) is column-based and has no dynamic-field source yet. F05 needs that extension (03 C-24 d); until then translations are managed through `storefront_layout.translate` and `storefront_layout.get` with `locale`.

Implementation notes (F27.7):
- **Package.** `packages/sdk-storefront` (`@commerce/sdk-storefront`, 04 §2). It lives in this monorepo, not in a separate SDK repository; it can be published from here later. Entry points:
  - `.`: `defineBlock`/`defineSection`/`defineTemplate`/`defineLayouts`, the `FieldValues`/`FieldsOf` types, `createLayoutClient` and `zoneDefaults`.
  - `./react`: `<LayoutZone>`, `createLayoutRegistry`, `SectionProps<typeof def>`/`BlockProps<typeof def>`, and the `gridStyle`/`slotStyle` helpers.
  - `./next`: `createDraftModeRoute` and `previewTokenOf`.
  - `./cli`: `checkDefinitions` and `pushDefinitions`, plus the `layouts` binary.
- **Definitions.** `define*` return their argument with literal types. They do not validate: `layouts check` runs the `@commerce/layouts` validator (BR-F27-01) locally. With `COMMERCE_API_URL` and `COMMERCE_LAYOUTS_API_KEY` set, it also runs a `layout_definition.push` dry run, and it fails on a breaking report unless `--allow-breaking` is passed. `layouts push` applies the set. Both send `sdk_name`/`sdk_version`.
- **Layout client.** `getLayout` calls `storefront_layout.resolve` with the publishable key. It returns null on any failure (network, non-2xx) after calling `onError`, so a page always renders: from the layout, or from the code defaults (BR-F27-41). A preview read is `cache: 'no-store'`.
- **`<LayoutZone>` (BR-F27-40–42).** It is server-component safe and uses no hooks.
  - Each section and block renders inside a `NodeBoundary` client error boundary, so a throwing node disappears alone.
  - An unknown section or block type is skipped, with a `console.warn` outside production.
  - With `layout: null`, the zone renders the template's zone `default` sections, resolved into the response shape (ids `default-<n>`) with field defaults filled in.
  - In preview mode each node is wrapped in a `display: contents` element that carries `data-lay-node`/`-type`/`-zone`. The SDK does not clone the component's root, so components need no ref or prop plumbing.
- **Draft mode.** `createDraftModeRoute({ draftMode })` handles `/api/draft?path=&token=`.
  - It enables Next.js draft mode, stores the token in the `commerce_layout_preview` http-only cookie and redirects to `path`. Only same-site absolute paths are accepted, so the route cannot be used as an open redirect.
  - `?disable` clears the cookie and draft mode.
  - The token is verified by the API on every read, not by the route.
- **Reference storefront.** `apps/storefront`, Next.js 16 App Router. Home, category, product and the cart drawer (`custom` key `cart_drawer`, rendered in the root layout) render only through `<LayoutZone>`. The definitions are in `src/layouts/definitions.ts`; `pnpm --filter @commerce/storefront layouts:check|push` runs the CLI on them.
  - Pages are `force-dynamic`, so the build never reads the API. Without `COMMERCE_API_URL`, every page renders its code defaults.
  - Visible text comes only from layout fields or catalog data. There are no JSX literals (01 §17).
  - Catalog grids, product details and the cart itself are not part of F27. They come with the storefront slices of F07/F12.

Implementation notes (F27.8, F27.9):
- **Routes.** `/layouts` and `/layouts/{id}` like the other content pages (`/pages`, `/menus`), navigation item `layouts` under Content and `storefronts` in Settings.
- **For the editor** `allowed_actions` also answers the `label` and `help` of the sections in the draft and the `help` of block types; `storefront_layout.targets` is new.
- **Rich text.** The dashboard editor writes paragraphs, headers, lists, quotes and dividers. A value that holds other blocks (images, videos, tables) is shown read-only, so nothing is lost; it is edited through the API.
- **Not there yet:** the "used in" links (F27.10), a preview address for targets other than the home page (F21.4 patterns), machine translation of layout texts (F05 dynamic-field source, see F27.5).

---

## 17. Open questions

1. **Mobile apps:** should a native app be a separate client with its own definitions (current design), or share a client with the web storefront and ignore unknown types? Separate clients is safer; shared means one layout serves both.
2. ~~**Per-customer-group layouts** (B2B home page)~~ **Decided 2026-12-03:** not needed at launch. Layout resolution has no `customer_group` dimension; group-specific content comes later through per-section audiences (F27.12).
3. **Section analytics** (impressions and clicks per node ID) for F22: in scope for v1.1?
4. **Definitions in the dashboard:** should developers be able to edit definitions in the dashboard for quick fixes? Proposed: no. Definitions only come from code, so the UI never drifts from the components.
