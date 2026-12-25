# F11 — Cross-sell, Upsell, Bundles & Recommendations

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-01, C-10, C-25**. Where they conflict with this doc, 03 wins.

**Status:** Draft v0.1 · **Owner module:** F11 · **Layer:** 5 Growth · **Dashboard:** Store
**Normative references:** `01-conventions.md` §6 (pricing pipeline), §7 (inventory), §9 (events), §11 (API), §12 (translations); `02-entity-registry.md` F11 tables, permission resource `merchandising`; **F13** (`promotion.type = bundle` bundle offers, near-miss hints, `promotion.offers_for_product`, `promotion.preview_bundle`, predicate grammar §8.2 reused here).

---

## 1. Summary

### 1.1 Purpose

F11 answers three merchant questions:

1. **"What goes with this product?"** — how the platform *defines* and *recognizes* complementary products (a suit → a tie, a shirt, a belt, shoes), as opposed to similar/substitute products (another suit). F11 models this as a typed, directed **relation graph** (`product_relation`) fed by six layered sources: manual curation, merchant rules, co-purchase mining, co-view vs co-buy analysis, AI (embeddings + LLM classifier), and a merchant feedback loop.
2. **"How do I sell more per order?"** — cross-sell (complements, accessories, add-ons, spare parts) and upsell (upgrades, variant upgrades, warranties, quantity upsell, cart-threshold nudges, post-purchase one-click offers) delivered through configurable **placements** with a ranking/blending algorithm, A/B variants, tracking and attribution.
3. **"How do I sell things together?"** — **bundles** in three forms: fixed bundle products (kits) with components, mix-and-match bundle products with choice groups, and **dynamic bundle offers** ("buy suit + tie together ⇒ 5 % off both") which are F13 promotions of type `bundle` that F11 helps create from relations and presents on the storefront ("Buy together and save 5 %").

### 1.2 In scope

- Relation model, types, semantics, bidirectionality, variant targeting, channel/stock filtering.
- Recognition layers 1–6 with data model and algorithms (§8.2–§8.7), final ranking/blending (§8.8).
- Upsell flavors incl. post-purchase one-click upsell (offer lifecycle, payment, inventory, F18 effects).
- Cross-sell placements and the Storefront `recommendations.get` API with reason labels and bundle-offer previews; F19 Liquid helper contract.
- Bundles (fixed, mix-and-match, dynamic offers): data model, price strategies, availability, checkout/order explosion, revenue/tax allocation, fulfillment & returns, analytics; "Create bundle offer from relations" wizard.
- Placement configuration with strategy chains, filters, A/B tests; recommendation event tracking, attribution, metrics.
- Background jobs, scale limits, dashboard UI.

### 1.3 Out of scope

| Topic | Owner |
|---|---|
| Discount math of bundle offers, BXGY, tiers, near-miss computation | F13 |
| Line storage, explosion persistence, price pipeline orchestration | F15 (checkout), F18 (orders) — F11 defines the contract |
| Stock quantities/reservations | F10 |
| Behavioural event ingestion (`product_viewed`, `added_to_cart`, `recommendation_clicked`) | F19 |
| Search ranking & merchandising rules for search results | F22 |
| Email rendering (F11 provides the `recommendations` Liquid helper data source) | F19 |
| LLM/embedding provider connections | F24 (AI provider connector) or platform default |
| Personalized recommendations based on deep-learning user models (session-based recommenders) | future (open question); v1 uses item-to-item + customer history anchors |

---

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F06 | `product_type.kind` (`bundle`, `service`, `gift_card`), attributes & values (attribute matching) |
| Requires | F07 | `product`, `product_variant`, `product_channel_listing`, `variant_channel_listing` (price, cost), media for previews |
| Requires | F08 | categories (tree), collections, brands, tags (selectors, diversity) |
| Requires | F10 | availability per channel (filters), bundle availability, optional offer reservations |
| Requires | F13 | bundle offers (`promotion`), `promotion.offers_for_product`, `promotion.preview_bundle`, near-miss hints, predicate grammar |
| Requires | F18 | orders for co-purchase mining, order edits for post-purchase upsell |
| Requires | F04 | jobs, events, sync extension points |
| Optional | F19 | behavioural events (co-view), customer history anchors, email helper consumer |
| Optional | F16 | off-session charge with saved payment method (post-purchase) |
| Optional | F17 | free-shipping thresholds for cart nudges |
| Optional | F24 | AI provider connection (embeddings, LLM) |
| Optional | F22 | analytics rollups/baselines, search index uses bundle availability |
| Consumed by | F15 | bundle line resolution & explosion, add-on/attribution metadata, cart recommendations |
| Consumed by | F18 | bundle return policy, post-purchase order edits |
| Consumed by | F19 | `recommendations` Liquid helper, relation-based journeys (replenishment via `spare_part`) |
| Consumed by | F22 | relation & bundle data for search facets/"similar items" |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Anchor** | The product(s) a recommendation is computed *for*: the PDP product, the cart's products, the order's products, or a customer's recent products. |
| **Relation (edge)** | Directed, typed link `source → target` between products (optionally specific variants), stored in `product_relation`. |
| **Complement** | A product that is *used together with* the anchor and increases its value (suit → tie). Customers buy complements **in addition**. Complements have *high co-purchase lift* and *different* category/function. |
| **Substitute / alternative** | A product that *replaces* the anchor (navy suit ↔ grey suit). Customers buy one **or** the other. Substitutes have *high co-view, low co-purchase* and the *same* category/function. |
| **Upsell** | A better/higher-value alternative to the anchor (wool suit → premium wool-silk suit), or a bigger/premium variant, or protection add-ons. |
| **Cross-sell** | Any recommendation of a *different* product to buy in addition (complements, accessories, add-ons, spare parts, generic cross-sell). |
| **Origin** | Where an edge came from: `manual`, `rule`, `algorithm` (co-purchase/co-view), `ai` (embeddings/LLM). Detail in `origin_detail`. |
| **Suggestion** | An edge with `status = suggested`, awaiting merchant review in the **suggestions inbox**. |
| **Placement** | A named storefront slot (`pdp_complete_the_look`, `cart_fbt`, `checkout_addons`, `post_purchase`, `email_reco`…) with a strategy chain, filters, limits and optional A/B variants. |
| **Strategy chain** | Ordered list of candidate sources (manual → rules → co-purchase → AI → bestsellers fallback) and how their scores blend. |
| **Bundle product** | A product whose `product_type.kind = bundle`; it is sold as one item but consists of component variants (`bundle_component`). |
| **Choice group** | Part of a bundle product where the shopper picks components ("choose any 3 shirts from collection X"). |
| **Bundle offer** | F13 promotion `type = bundle`: an automatic discount when separately-added items form a set in the cart. |
| **Attach rate** | Share of anchor-containing orders that also contain a recommended complement. |
| **Explosion** | Representation of a bundle line in checkout/order as a parent line + child component lines (`bundle_parent_line_id`). |

### 3.1 Relation types — semantics and placement

| `relation_type` | Meaning ("target is … of source") | Example | Default direction / symmetry | Inverse created when bidirectional | Typical placements | Counts as |
|---|---|---|---|---|---|---|
| `complementary` | Goes with / completes the look; used together; different function | Suit → tie, shirt, belt, shoes | **Symmetric** by default (suit ↔ tie) | `complementary` | PDP "Complete the look", cart "Goes well with", email, post-purchase | Cross-sell |
| `accessory` | Smaller item enhancing the main item; rarely bought alone | Suit → pocket square, cufflinks; camera → bag | Directional (main → accessory) | `complementary` (optional, weak score ×0.5) | PDP "Accessories", cart, checkout add-ons | Cross-sell |
| `add_on` | Service/protection/option attached to the main item | Suit → tailoring, gift wrap, 2-year warranty | Directional | none | Add-to-cart modal, checkout add-ons, line-level "Add tailoring" | Upsell (attach) |
| `spare_part` | Spare part, refill, consumable | Razor → blades; printer → ink; shoes → shoe care | Directional | none | PDP "Parts & refills", account "Reorder", F19 replenishment journeys | Cross-sell |
| `cross_sell` | Generic "you may also like" in a different category without a stronger semantic | Suit → travel garment bag | Directional | none | Any cross-sell placement, fallback | Cross-sell |
| `upsell` | Better/higher-tier alternative replacing the source | Wool suit → wool-silk premium suit | **Directional** (lower → higher tier) | none (downsell is not shown) | PDP "Upgrade to", cart line "Upgrade", checkout | Upsell |
| `alternative` | Substitute: similar, same function | Navy suit ↔ charcoal suit | **Symmetric** | `alternative` | PDP "Similar items", out-of-stock fallback, search "more like this"; **never** in cart cross-sell | Substitute |
| `replacement` | Successor of a discontinued/out-of-stock product | Model 2025 → model 2026 | Directional (old → new) | none | Discontinued PDP banner, back-in-stock fallback, order "buy again" | Substitute |
| `frequently_bought_together` | Statistically co-purchased (mined) | Suit → shirt (lift 4.2) | Stored **directed** (confidence differs per direction); both directions created when thresholds pass | n/a (mined both ways) | PDP & cart "Frequently bought together" with multi-add checkbox UI | Cross-sell |

Rules:
- Complement-class types (cross-sell placements): `complementary`, `accessory`, `add_on`, `spare_part`, `cross_sell`, `frequently_bought_together`.
- Substitute-class types: `alternative`, `replacement`, `upsell` (upsell replaces the anchor).
- A pair can have one edge per type; the same pair having both a complement-class and `alternative` edge is a **conflict** flagged in the inbox (§8.7.3).

### 3.2 Bundle forms — when to use which

| | (a) Fixed bundle product | (b) Mix-and-match bundle product | (c) Dynamic bundle offer (F13) |
|---|---|---|---|
| What the shopper sees | One product "Wedding Suit Set" with its own PDP, price, images | One product "Any 3 shirts for 199 zł" with a configurator on its PDP | Separate products; banner "Buy together and save 5 %" on each; discount appears in cart |
| How it's added to cart | One click (sizes selected via choice groups) | Configurator selects components | Each item added separately (or "Add both" button) |
| Data | `product_type.kind = bundle` + `bundle_definition` + `bundle_component` | same + `bundle_choice_group` | `promotion(type=bundle)` + `promotion_bundle_group` |
| Price | Bundle's own price (fixed / sum − % / sum) | Fixed (e.g. 199) or sum − % | Sum of items − F13 reward |
| Inventory | Components (F10), bundle untracked | Components | Items themselves |
| SEO / merchandising | Own URL, own content, ranks in search | Own URL | No separate URL; promoted on items' PDPs |
| Order lines | Parent + children (explosion) | Parent + children | Normal lines with AppliedDiscount `source=bundle_offer` |
| Returns | Policy per bundle: per component or whole only | Same | Per item; discount share refunded per F13 allocation |
| Best for | Curated kits, gift sets, "the look" outfits sold as a unit, B2B kits | Multi-buy of interchangeable items with choice | Encouraging complements without creating catalog items; seasonal; automatic |
| Created by | Catalog manager | Catalog manager | Marketer (F13 builder or F11 wizard from relations) |

---

## 4. User stories

| # | Persona | Story |
|---|---|---|
| US-F11-01 | Catalog manager | On the suit's product page I open "Related products", add ties and shirts as *Complementary*, drag them into order, and choose the navy tie variant specifically. |
| US-F11-02 | Merchandiser | I define one rule "Suits → Ties, Shirts, Belts, Shoes; same color family; max 12" and every suit (now and in future) gets complements automatically. |
| US-F11-03 | Merchandiser | I open the Suggestions inbox and approve 40 AI-proposed complements in bulk after skimming reasons ("Silk tie in navy matches the suit's navy wool"). |
| US-F11-04 | Merchandiser | I see that "Suit X → Shirt Y" has lift 4.2 from 380 orders and pin it as a frequently-bought-together pair. |
| US-F11-05 | Marketer | From the suit's relations I click "Create bundle offer", pick ties, set 5 %, and the storefront shows "Buy together and save 5 %" with the bundle price preview. |
| US-F11-06 | Catalog manager | I create a "Wedding set" bundle product (suit + shirt + tie + pocket square) priced at sum − 10 %, with size choice for suit and shirt; availability follows component stock; I see live margin. |
| US-F11-07 | Catalog manager | I create "Any 3 shirts from Business Collection for 399 zł" as a mix-and-match bundle. |
| US-F11-08 | Marketer | I configure placements: PDP "Complete the look" (6 items, complements first, then co-purchase, fallback bestsellers in complementary categories), cart "Frequently bought together", checkout add-ons (services only). |
| US-F11-09 | Marketer | I A/B test "manual-first" vs "co-purchase-first" on the PDP placement with 50/50 split and see attach rate and revenue per variant. |
| US-F11-10 | Marketer | I enable post-purchase one-click upsell: after payment, the customer sees "Add a matching belt for 20 % off — one click, no re-entering card" for 10 minutes. |
| US-F11-11 | Shopper | On a suit PDP I see "Complete the look" with a matching tie and shirt, each with a reason ("Matches your navy suit"), and a "Buy together and save 5 %" box with the total. |
| US-F11-12 | Shopper | In the cart I see "Add 30 zł more for free shipping" with relevant low-priced complements. |
| US-F11-13 | Shopper | When adding a suit I'm offered tailoring (+59 zł) and a garment bag in the add-to-cart modal. |
| US-F11-14 | Developer | I call `recommendations.get(placement="pdp_complete_the_look", context={product_id})` and render the response in my Next.js storefront, sending impression/click events with the `request_id`. |
| US-F11-15 | Automation (F19) | A post-purchase journey email renders `{% recommendations placement: "email_post_purchase", order: order.id, limit: 4 %}`. |
| US-F11-16 | AI agent (MCP) | "Find complementary products for all new suits added this week and put them in the inbox" → `merchandising_suggest_complements`. |
| US-F11-17 | Analyst | I see attach rate, recommendation revenue, bundle take rate and upsell acceptance per placement, relation origin and product. |

---
## 5. Data model

All tables environment-scoped (01 T-1/T-2). "＋ standard columns" per 01 §4.

| Table | Prefix | Registry | Purpose |
|---|---|---|---|
| `product_relation` | `rel` | ✔ | Typed directed edges product/variant → product/variant |
| `relation_rule` | `rlr` | ✔ | Rules generating edges |
| `relation_rule_run` | `mjr` | ✔ (generalized, see note) | Execution log of rule materialization **and** all F11 background jobs |
| `copurchase_stat` | — | ✔ (extended with `signal`, `level`) | Pair statistics: co-purchase, co-view, co-cart, view-then-buy |
| `product_embedding` | — | ✔ | Vector embeddings per product/model |
| `bundle_component` | — | ✔ | Bundle variant → component variant or choice group |
| `bundle_choice_group` | `bcg` | ✔ | Mix-and-match choice groups |
| `recommendation_placement` | `rcp` | ✔ | Named slots with strategy chain, filters, A/B variants |
| `recommendation_event` | — | ✔ | Request/impression/click/add-to-cart/purchase log (partitioned) |
| `bundle_definition` | — | **NEW — not in registry** | 1:1 bundle product settings: price strategy, allocation, return policy |
| `bundle_choice_group_translation` | — | **NEW — not in registry** | [T] fields of choice groups (01 §12 pattern) |
| `recommendation_placement_translation` | — | **NEW — not in registry** | [T] title/subtitle of placements |
| `post_purchase_offer` | `ppo` | **NEW — not in registry** | One-click post-purchase upsell offer instances |
| `merchandising_settings` | — | **NEW — not in registry** | 1:1 environment settings (types, weights, thresholds, AI, attribution) |
| `recommendation_daily_stat` | — | **NEW — not in registry** | Daily rollups per placement/variant/origin/type |

### 5.1 `product_relation`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `source_product_id` | uuid | N | | FK → `product.id` ON DELETE CASCADE | Anchor product |
| `source_variant_id` | uuid | Y | | FK → `product_variant.id` ON DELETE CASCADE; must belong to source product | Edge applies only when anchor variant is this one (e.g. navy suit → navy-matching tie) |
| `target_product_id` | uuid | N | | FK → `product.id` ON DELETE CASCADE; ≠ source product unless `relation_type = upsell` with variant targets | Recommended product |
| `target_variant_id` | uuid | Y | | FK → `product_variant.id` ON DELETE CASCADE; must belong to target product | Specific variant to recommend; NULL ⇒ chosen by §8.8.5 |
| `relation_type` | enum(complementary, accessory, add_on, spare_part, cross_sell, upsell, alternative, replacement, frequently_bought_together) | N | | §3.1 | |
| `origin` | enum(manual, rule, algorithm, ai) | N | | precedence manual > rule > ai > algorithm | Dominant origin |
| `origin_detail` | enum(manual, import, api, rule, copurchase, coview, embedding_similarity, llm, inverse) | N | | | `inverse` = auto-created reverse edge of a symmetric/bidirectional edge |
| `origin_scores` | jsonb | N | `'{}'` | `{ "copurchase": 0.81, "llm": 0.74, "rule": 1.0 }` values 0–1 | Per-origin normalized scores when several sources produced the same edge |
| `status` | enum(active, suggested, rejected) | N | | | `rejected` rows are tombstones preventing re-suggestion |
| `score` | numeric(7,6) | N | 0 | 0–1 | Blended edge score (§8.8.2), refreshed by score job |
| `confidence` | numeric(5,4) | Y | | 0–1 | AI/LLM confidence; statistical confidence for co-purchase |
| `sort_order` | integer | Y | | ≥ 0 | Manual position within (source, relation_type); NULL = automatic ordering |
| `is_pinned` | boolean | N | false | | Always shown first in placements (manual curation) |
| `reason_code` | enum(completes_the_look, color_match, same_collection, same_brand, size_compatible, compatible_with, frequently_bought_together, customers_also_viewed, upgrade, premium_version, newer_model, refill, protection, service, similar_style, merchant_pick, ai_suggested) | Y | | | Drives storefront reason label (§8.9.3) |
| `reason_params` | jsonb | N | `'{}'` | e.g. `{ "color": "navy", "collection_id": "col_…" }` | Placeholders for the label |
| `reason_text` | text | Y | | ≤ 500 | Internal explanation (LLM reason, rule name); not storefront |
| `rule_id` | uuid | Y | | FK → `relation_rule.id` ON DELETE SET NULL | Generating rule |
| `job_run_id` | uuid | Y | | FK → `relation_rule_run.id` ON DELETE SET NULL | Job that last wrote the edge |
| `inverse_relation_id` | uuid | Y | | FK → `product_relation.id` ON DELETE SET NULL | Paired reverse edge |
| `channel_ids` | uuid[] | N | `'{}'` | each → `channel.id` | Empty = all channels |
| `valid_from` / `valid_until` | timestamptz | Y | | `valid_until > valid_from` | Seasonal curation |
| `suggested_quantity` | integer | Y | | 1–20 | E.g. "2 shirts", add-on quantity per anchor unit (`add_on`: `per_unit` semantics) |
| `reviewed_by_type` / `reviewed_by_id` | actor_ref | Y | | | Approver/rejecter |
| `reviewed_at` | timestamptz | Y | | | |
| `review_note` | text | Y | | ≤ 500 | Rejection reason (feeds §8.7) |
| `rejection_reason_code` | enum(not_complementary, wrong_style, wrong_size_or_fit, out_of_range_price, substitute_not_complement, low_quality, other) | Y | | | |
| `source_fingerprint` | text | Y | | | Hash of source & target content when the suggestion was made (re-suggest guard) |
| `impressions_30d` | integer | N | 0 | | Cache from `recommendation_daily_stat` |
| `clicks_30d` | integer | N | 0 | | |
| `add_to_carts_30d` | integer | N | 0 | | |
| `purchases_30d` | integer | N | 0 | | |
| `performance_factor` | numeric(6,4) | N | 1 | 0.5–1.5 | Bayesian CTR/attach adjustment (§8.7.2) |

Indexes:
- `UNIQUE (environment_id, source_product_id, coalesce(source_variant_id, '0…0'), target_product_id, coalesce(target_variant_id, '0…0'), relation_type)`
- `(environment_id, source_product_id, relation_type, status, is_pinned DESC, sort_order, score DESC)` — read path
- `(environment_id, target_product_id)` (reverse lookups, cascade cleanup)
- `(environment_id, status, created_at DESC) WHERE status = 'suggested'` — inbox
- `(environment_id, rule_id)`; `(environment_id, origin_detail, status)`

Limits: ≤ 100 active edges per (source product, relation_type) for manual; automated origins ≤ 50 per (source, type); ≤ 5 000 000 edges per environment (plan-dependent).

### 5.2 `relation_rule`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `name` | text | N | | 1–200 | "Suits → Ties, Shirts, Belts" |
| `description` | text | Y | | ≤ 2 000 | |
| `template_key` | enum(category_map, attribute_match, compatibility_table, same_collection_look, product_upgrade, variant_upgrade, add_on_by_price_band, custom) | N | `custom` | | UI template |
| `status` | enum(draft, active, paused) | N | `draft` | | Only `active` materializes |
| `priority` | integer | N | 0 | 0–1000 | Order of edge precedence when two rules produce the same edge (higher wins for reason/score) |
| `relation_type` | enum(… §5.1) | N | | `frequently_bought_together` not allowed (mined only) | Type of produced edges |
| `source_selector` | jsonb | N | | F13 catalogue predicate (F13 §8.2.2) | Which products get edges |
| `target_selector` | jsonb | N | | F13 catalogue predicate | Candidate targets |
| `match_conditions` | jsonb | N | `'[]'` | schema §5.2.1; ≤ 10 conditions | Source↔target pairwise conditions |
| `match_mode` | enum(all_required, weighted) | N | `all_required` | | `weighted`: conditions contribute `weight` to a score; `required: true` ones still mandatory |
| `min_match_score` | numeric(5,4) | N | 0 | 0–1 | For weighted mode |
| `ranking` | jsonb | N | default | schema §5.2.2 | Ordering of candidate targets per source |
| `max_targets_per_source` | smallint | N | 12 | 1–50 | |
| `max_targets_per_category` | smallint | Y | | 1–50 | Diversity within rule output |
| `target_variant_strategy` | enum(product_only, matching_attributes, cheapest_available, default_variant) | N | `product_only` | | Whether edges carry a concrete target variant |
| `variant_match_attributes` | text[] | N | `'{}'` | attribute slugs, ≤ 5 | For `matching_attributes` (e.g. `["color_family"]`) and variant-level sources |
| `apply_per_source_variant` | boolean | N | false | | Create variant-level edges (one per source variant) — needed for "tie matching suit color" when suit color is a variant attribute |
| `bidirectional` | boolean | N | false | forced true for `alternative` | Also create inverse edges |
| `output_status` | enum(active, suggested) | N | `active` | | Rule edges go live directly or into the inbox |
| `channel_ids` | uuid[] | N | `'{}'` | | Edge channel scope |
| `reason_code` | enum(§5.1) | Y | | | Label for produced edges |
| `last_run_id` | uuid | Y | | FK → `relation_rule_run.id` | |
| `last_materialized_at` | timestamptz | Y | | | |
| `edge_count` | integer | N | 0 | | Cache |

Index `(environment_id, status, priority DESC)`; `(environment_id, relation_type)`.

#### 5.2.1 `match_conditions` schema & semantics

```json
[
  { "kind": "attribute_equal", "source_attribute": "color_family", "target_attribute": "color_family", "required": true, "weight": 0.4 },
  { "kind": "attribute_compatible", "source_attribute": "color", "target_attribute": "color",
    "map": { "navy": ["navy", "burgundy", "silver", "light-blue"], "charcoal": ["black", "burgundy", "silver"] }, "required": false, "weight": 0.3 },
  { "kind": "attribute_contains", "source_attribute": "model_code", "target_attribute": "compatible_models", "required": true },
  { "kind": "numeric_compare", "source": "price", "target_attribute": "max_covered_price", "op": "gte", "required": true },
  { "kind": "price_ratio", "min": 0.05, "max": 0.5, "required": false, "weight": 0.1 },
  { "kind": "same_brand", "required": false, "weight": 0.1 },
  { "kind": "different_brand", "required": false },
  { "kind": "same_collection", "collection_ids": ["col_LOOK_WINTER_2026"], "required": false, "weight": 0.2 },
  { "kind": "size_compatible", "table": { "50": ["M", "L"], "52": ["L"], "54": ["L", "XL"] }, "source_attribute": "suit_size", "target_attribute": "shirt_size", "required": false },
  { "kind": "same_attribute_group_value", "attribute": "occasion", "required": false, "weight": 0.2 },
  { "kind": "not_same_leaf_category", "required": true }
]
```

| `kind` | True when | Notes |
|---|---|---|
| `attribute_equal` | Any value of source attr ∈ values of target attr (by `attribute_value.slug`; numeric by value) | Product- or variant-level per availability; with `apply_per_source_variant` uses variant values |
| `attribute_compatible` | Any target value ∈ `map[source value]` | Color harmony tables, fit tables |
| `attribute_contains` | Source value ∈ target multiselect values | Compatibility lists (printer ↔ cartridge) |
| `numeric_compare` | `target_attr op source.field` (`price` = source base price in channel; or a numeric attribute) | Warranty bands |
| `price_ratio` | `min ≤ target_price / source_price ≤ max` (per channel; evaluated in channel of placement at read time when channel-dependent) | |
| `same_brand` / `different_brand` | brand ids equal / different | |
| `same_collection` | Both in one of the listed collections (or any shared collection if list empty) | "Same look" collections |
| `size_compatible` | Target size ∈ table[source size] | |
| `same_leaf_category` | Source and target have the same primary category | Product upgrades |
| `same_product_type` | Source and target have the same product type | Product upgrades |
| `next_value` | The target is a variant of the **same product** with the next higher value of `attribute` that the product has, in the order of `values` (value slugs, lowest first, 2–100) | `variant_upgrade` only: `relation_type = upsell`, not bidirectional, at most one per rule, always required; turns `apply_per_source_variant` on. Of the variants with that value, the one that shares the most other attribute values with the source wins |
| `same_attribute_group_value` | Shared value of attribute | e.g. occasion = "wedding" |
| `not_same_leaf_category` | Different leaf categories | Guard against substitutes in complement rules |

`match_score = Σ weight_i × [condition_i true] / Σ weight_i` (weighted mode); edge `origin_scores.rule = match_score` (1.0 in all_required mode).

#### 5.2.2 `ranking` schema

```json
{ "order_by": [ { "key": "match_score", "dir": "desc" }, { "key": "bestseller_rank_30d", "dir": "asc" },
                { "key": "price_proximity", "dir": "asc", "target_ratio": 0.15 }, { "key": "newest", "dir": "desc" } ] }
```
Keys: `match_score`, `bestseller_rank_30d` (F22 units sold), `revenue_30d`, `rating` (F14 summary), `price` (asc/desc), `price_proximity` (|target/source − target_ratio|), `newest` (published_at), `margin_pct` (requires cost), `copurchase_lift` (if stat exists), `random_seeded` (stable per source).

### 5.3 `relation_rule_run`

Registry: "execution log of rule materialization". **Generalized** (owner decision) to log every F11 job; `rule_id` NULL for non-rule jobs.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `job_type` | enum(rule_materialization, copurchase_mining, coview_mining, embedding_refresh, ai_complement_suggestion, ai_category_map, score_refresh, relation_pruning, bundle_price_sync) | N | | | |
| `rule_id` | uuid | Y | | FK → `relation_rule.id` ON DELETE CASCADE | |
| `trigger` | enum(manual, schedule, rule_change, product_change, settings_change, api) | N | | | |
| `scope` | jsonb | N | `'{}'` | `{ "product_ids": [...], "category_ids": [...], "full": true }` | |
| `status` | enum(queued, running, completed, failed, cancelled) | N | `queued` | | |
| `progress` | numeric(5,2) | N | 0 | 0–100 | |
| `stats` | jsonb | N | `'{}'` | `{ "sources": 812, "edges_created": 4210, "edges_updated": 120, "edges_removed": 33, "suggestions": 0, "skipped_rejected": 4 }` | |
| `cost` | jsonb | N | `'{}'` | `{ "llm_calls": 40, "input_tokens": 182000, "output_tokens": 21000, "embedding_tokens": 0, "estimated_usd": "0.84" }` | AI usage (feeds F03 meter `ai_tokens` if billed) |
| `error` | text | Y | | | |
| `started_at` / `completed_at` | timestamptz | Y | | | |
| `created_at` | timestamptz | N | now() | | |
| `created_by_type` / `created_by_id` | actor_ref | Y | | | |

Index `(environment_id, job_type, created_at DESC)`; `(environment_id, rule_id, created_at DESC)`. Retention 90 days.

### 5.4 `copurchase_stat`

Registry: "pair statistics from orders". **Extended** with `signal` (co-purchase, co-view, co-cart, view-then-buy) and `level` (product or category) to support layers 3–4 without new tables.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK part | |
| `signal` | enum(co_purchase, co_view, co_cart, view_then_buy) | N | | PK part | |
| `level` | enum(product, category) | N | `product` | PK part | Category level for cold start |
| `antecedent_id` | uuid | N | | PK part; product or category id per level | A |
| `consequent_id` | uuid | N | | PK part | B |
| `window_days` | smallint | N | | PK part; 30 or 365 (configurable) | |
| `channel_id` | uuid | Y | | PK part via coalesce; NULL = all channels | |
| `pair_count` | numeric(14,4) | N | | | Time-decayed co-occurrence weight n(A,B) |
| `pair_count_raw` | integer | N | | | Raw baskets/sessions with both |
| `antecedent_count` | numeric(14,4) | N | | | n(A) |
| `consequent_count` | numeric(14,4) | N | | | n(B) |
| `total_count` | numeric(16,4) | N | | | N (baskets or sessions) |
| `support` | numeric(10,8) | N | | | n(A,B)/N |
| `confidence` | numeric(7,6) | N | | | n(A,B)/n(A) |
| `lift` | numeric(12,4) | N | | | confidence / (n(B)/N) |
| `score` | numeric(7,6) | N | | 0–1 | §8.4.3 |
| `seasonal_factor` | numeric(6,4) | Y | | 0.5–2 | lift_30 / lift_365 clipped |
| `substitution_index` | numeric(10,4) | Y | | | §8.5 (co-view vs co-buy) |
| `classification` | enum(complement, substitute, ambiguous, noise) | Y | | | §8.5.2 |
| `computed_at` | timestamptz | N | | | |

PK `(environment_id, signal, level, antecedent_id, consequent_id, window_days, coalesce(channel_id,'0…0'))`; index `(environment_id, signal, level, antecedent_id, score DESC)`. Only the top 200 consequents per antecedent per signal/window are stored. Retention: replaced on each recompute.

### 5.5 `product_embedding`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK part | |
| `product_id` | uuid | N | | PK part; FK → `product.id` ON DELETE CASCADE | |
| `model` | text | N | | PK part; e.g. `text-embed-v3@1024` | Model id incl. dimension |
| `kind` | enum(text, image, multimodal) | N | `text` | PK part | |
| `dims` | smallint | N | | 64–3072 | |
| `vector` | vector(dims) | N | | pgvector-compatible; one partial HNSW index per (model) | Normalized (L2 = 1) |
| `source_hash` | text | N | | sha256 of embedding input text / image checksums | Skip recompute when unchanged |
| `input_tokens` | integer | Y | | | |
| `status` | enum(ok, stale, failed) | N | `ok` | | `stale` when product changed and recompute pending |
| `error` | text | Y | | | |
| `computed_at` | timestamptz | N | now() | | |

Index: HNSW (cosine) on `vector` per `(environment_id, model, kind)` partition/partial index; `(environment_id, status)`.

### 5.6 `bundle_definition` — **NEW — not in registry**

1:1 with a product whose type has `kind = bundle`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | (`id` not exposed; addressed by product id) |
| `product_id` | uuid | N | | UNIQUE, FK → `product.id` ON DELETE CASCADE; product type kind = bundle | |
| `bundle_kind` | enum(fixed, mix_and_match) | N | `fixed` | `mix_and_match` requires ≥ 1 choice group | |
| `price_strategy` | enum(fixed_price, sum_of_components, sum_minus_percent, sum_minus_amount) | N | `fixed_price` | | §8.10.2 |
| `discount_percent` | numeric(7,4) | Y | | 0 < v < 100; required for `sum_minus_percent` | |
| `discount_amounts` | jsonb | N | `'{}'` | `{ "<channel_id>": "50.00" }`; required per channel for `sum_minus_amount` | |
| `price_rounding` | enum(none, to_99, to_95, to_whole) | N | `none` | | Psychological rounding of computed prices |
| `allocation_method` | enum(list_price, cost, manual_weight) | N | `list_price` | | Revenue/tax allocation to components §8.10.4 |
| `return_policy` | enum(per_component, whole_bundle_only) | N | `per_component` | | F18 return validation |
| `ship_together` | boolean | N | true | | F18 hint: fulfill all children in one fulfillment |
| `show_components_on_documents` | boolean | N | true | | Invoices/packing slips list children |
| `discountable` | boolean | N | true | | Whether F13 promotions may discount the bundle line (catalogue predicates still decide) |
| `components_count_cache` | smallint | N | 0 | | |
| `min_margin_percent` | numeric(7,4) | Y | | | Warning threshold in editor |
| `price_managed` | boolean | N | false | true for non-fixed strategies | F11 maintains bundle variant listing prices (§8.10.2) |

### 5.7 `bundle_component`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK | |
| `environment_id` | uuid | N | | | |
| `bundle_variant_id` | uuid | N | | FK → `product_variant.id` ON DELETE CASCADE; variant of a bundle product | |
| `component_variant_id` | uuid | Y | | FK → `product_variant.id` ON DELETE RESTRICT; not a bundle (no nesting), not a gift card | Fixed component |
| `choice_group_id` | uuid | Y | | FK → `bundle_choice_group.id` ON DELETE CASCADE | Shopper-selected component |
| `quantity` | integer | N | 1 | 1–100 | Units per one bundle unit (for choice groups: units **per chosen option**) |
| `is_optional` | boolean | N | false | | Shopper may deselect (price adjusts for sum strategies; for fixed price, optional components need `optional_price_delta`) |
| `default_selected` | boolean | N | true | | For optional components |
| `optional_price_deltas` | jsonb | N | `'{}'` | `{ "<channel_id>": "-49.00" }` | Price change when deselected (fixed_price strategy) |
| `allocation_weight` | numeric(12,4) | Y | | > 0; required when `allocation_method = manual_weight` | |
| `sort_order` | integer | N | 0 | | |
| `created_at` / `updated_at` | timestamptz | N | now() | | |

CHECK exactly one of `component_variant_id`, `choice_group_id`. Unique `(environment_id, bundle_variant_id, component_variant_id) WHERE component_variant_id IS NOT NULL`; unique `(environment_id, bundle_variant_id, choice_group_id) WHERE choice_group_id IS NOT NULL`. Index `(environment_id, component_variant_id)` (reverse: bundles containing a variant). Max 30 components per bundle variant.

### 5.8 `bundle_choice_group`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `bundle_product_id` | uuid | N | | FK → `product.id` ON DELETE CASCADE | Groups belong to the bundle product and are referenced by its variants' components |
| `name` [T] | text | N | | 1–120 | "Choose your shirt" |
| `description` [T] | text | Y | | ≤ 500 | |
| `option_source` | enum(variants, product_variants, selector) | N | `variants` | | `variants`: explicit list; `product_variants`: all variants of `option_product_id` (size choice); `selector`: catalogue predicate |
| `option_variant_ids` | uuid[] | N | `'{}'` | each → `product_variant.id`; ≤ 500 | |
| `option_product_id` | uuid | Y | | FK → `product.id` | "Pick your suit size" |
| `option_selector` | jsonb | Y | | F13 catalogue predicate; materialized at read, the first 100 matching variants (never bundles or gift cards) | "Any shirt from collection X" |
| `min_choices` | smallint | N | 1 | 1–20 | |
| `max_choices` | smallint | N | 1 | ≥ min, ≤ 20 | |
| `allow_duplicates` | boolean | N | true | | Same variant chosen multiple times |
| `option_surcharges` | jsonb | N | `'{}'` | `{ "<variant_id>": { "<channel_id>": "20.00" } }` | Premium options in fixed-price bundles |
| `sort_order` | integer | N | 0 | | |

Index `(environment_id, bundle_product_id, sort_order)`.

### 5.9 `bundle_choice_group_translation`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `bundle_choice_group_id` | uuid | N | | PK part, FK → `bundle_choice_group.id` ON DELETE CASCADE | |
| `locale` | text | N | | PK part | |
| `name` | text | Y | | ≤ 120 | |
| `description` | text | Y | | ≤ 500 | |
| `translated_by` | enum(human, machine) | N | `human` | | |
| `status` | enum(draft, published) | N | `published` | | |
| `source_hash` | text | N | | | |
| `updated_at` | timestamptz | N | now() | | |

### 5.10 `recommendation_placement`

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `key` | text | N | | unique per env, slug `[a-z0-9_]{2,64}` | Used by storefront & Liquid helper |
| `name` | text | N | | 1–120 | Internal |
| `title` [T] | text | Y | | ≤ 80 | "Complete the look" |
| `subtitle` [T] | text | Y | | ≤ 160 | |
| `surface` | enum(pdp, cart, checkout, post_purchase, email, category, search, home, account, custom) | N | | | |
| `context_type` | enum(product, cart, order, customer, none) | N | | must match surface defaults (pdp→product, cart/checkout→cart, post_purchase→order, email→order|customer|product) | Required context in API calls |
| `status` | enum(active, paused) | N | `active` | | Paused ⇒ API returns empty list with `paused = true` |
| `relation_types` | text[] | N | per surface default | subset of relation types | Which edge types this placement may use |
| `strategy` | jsonb | N | | schema §5.10.1 | Strategy chain |
| `filters` | jsonb | N | default | schema §5.10.2 | Business filters |
| `diversity` | jsonb | N | `{ "max_per_category": 2, "max_per_brand": 3 }` | | |
| `min_items` | smallint | N | 1 | 0–50 | Return empty when fewer survive |
| `max_items` | smallint | N | 8 | 1–50 | |
| `include_bundle_offers` | boolean | N | true | | Attach F13 bundle offer previews |
| `include_reason_labels` | boolean | N | true | | |
| `channel_ids` | uuid[] | N | `'{}'` | | Empty = all |
| `experiment` | jsonb | Y | | schema §5.10.3 | A/B variants |
| `cache_ttl_seconds` | integer | N | 300 | 0–86 400 | Response cache (non-personalized contexts) |
| `attribution_click_days` | smallint | Y | | 1–30 | Override settings |
| `attribution_view_hours` | smallint | Y | | 0–168 | |

Indexes: `UNIQUE (environment_id, key)`; `(environment_id, surface, status)`.

Seeded placements per environment (editable, deletable): `pdp_complete_the_look`, `pdp_similar`, `pdp_fbt`, `pdp_upgrade`, `pdp_bundle_offer`, `add_to_cart_addons`, `cart_fbt`, `cart_threshold_fillers`, `checkout_addons`, `post_purchase_upsell`, `email_post_purchase`, `email_abandoned_cart`, `account_reorder_parts`, `oos_alternatives`.

#### 5.10.1 `strategy` schema

```json
{
  "mode": "weighted_blend",                 // weighted_blend | chain_fill
  "overfetch": 3,                           // candidates fetched = max_items × overfetch (1–10)
  "steps": [
    { "source": "manual",          "weight": 1.00, "max": 8, "relation_types": ["complementary", "accessory"] },
    { "source": "rules",           "weight": 0.85, "max": 12 },
    { "source": "copurchase",      "weight": 0.75, "max": 12, "params": { "window_days": 365, "min_lift": 1.5 } },
    { "source": "ai_complements",  "weight": 0.60, "max": 8 },
    { "source": "ai_similarity",   "weight": 0.40, "max": 8, "params": { "same_category": false, "category_map": true } },
    { "source": "bestsellers_in_complementary_categories", "weight": 0.20, "max": 12, "fallback_only": true },
    { "source": "external_app",    "weight": 0.50, "max": 10, "params": { "app_id": "app_…" } }
  ],
  "boosts": [ { "if": { "field": "tag", "op": "any_of", "value": ["tag_NEW"] }, "add": 0.05 },
              { "if": { "field": "on_sale", "op": "eq", "value": true }, "add": 0.03 } ],
  "personalize": { "exclude_purchased_days": 180, "boost_viewed": 0.05 }
}
```
Sources: `manual`, `rules`, `copurchase`, `coview` (alternatives), `ai_complements`, `ai_similarity`, `relations_any` (all active edges of allowed types), `bestsellers_in_category`, `bestsellers_in_complementary_categories`, `trending` (F22 views growth), `recently_viewed` (customer), `buy_again` (customer past purchases of `spare_part` targets), `promotion_offers` (items completing F13 bundle offers), `threshold_fillers` (cart nudges §8.11.3), `external_app` (sync extension §9.8), `manual_list` (static list of products in `params.product_ids`).

#### 5.10.2 `filters` schema

```json
{
  "in_stock": "any_variant",               // any_variant | anchor_matching_variant | ignore
  "allow_backorder": false,
  "exclude_in_cart": true,
  "exclude_anchor_product": true,
  "exclude_purchased_within_days": 180,     // except relation types spare_part, add_on
  "price_band": { "min_ratio": 0.05, "max_ratio": 1.0 },   // target price / anchor price (cart: largest line unit price); null = off
  "absolute_price": { "by_currency": { "PLN": ["0", "500.00"] } },
  "margin_floor_percent": 20,               // (price − cost)/price ≥ 20 %; items without cost pass when "require_cost": false
  "require_cost": false,
  "exclude_selector": { "field": "tag", "op": "any_of", "value": ["tag_NO_RECO"] },
  "include_selector": null,
  "product_kinds": ["standard", "bundle", "service"],
  "min_rating": null,
  "exclude_gift_cards": true
}
```

#### 5.10.3 `experiment` schema

```json
{
  "status": "running",                      // draft | running | stopped
  "started_at": "2026-12-01T00:00:00Z",
  "assignment": "visitor",                  // visitor | customer | session
  "variants": [
    { "key": "A", "weight": 50, "label": "Manual first" },
    { "key": "B", "weight": 50, "label": "Co-purchase first", "strategy": { /* full strategy override */ }, "max_items": 6 }
  ],
  "primary_metric": "attach_rate",          // attach_rate | revenue_per_impression | ctr | add_to_cart_rate
  "winner": null
}
```
Assignment: `bucket = murmur3_32(placement_id + ":" + subject_id) mod 10 000`; variant = first whose cumulative weight × 100 > bucket. Weights sum to 100. Stable across sessions for the same subject.

### 5.11 `recommendation_placement_translation` — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | | |
| `recommendation_placement_id` | uuid | N | | PK part, FK ON DELETE CASCADE | |
| `locale` | text | N | | PK part | |
| `title` | text | Y | | ≤ 80 | |
| `subtitle` | text | Y | | ≤ 160 | |
| `translated_by` / `status` / `source_hash` / `updated_at` | | | | 01 §12 | |

### 5.12 `recommendation_event` (partitioned monthly)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `id` | uuid | N | | PK (with `occurred_at` for partitioning) | |
| `environment_id` | uuid | N | | | |
| `occurred_at` | timestamptz | N | | partition key | |
| `event_type` | enum(request, impression, click, add_to_cart, purchase, dismiss, offer_shown, offer_accepted, offer_declined) | N | | | |
| `request_id` | text | N | | `rrq_` + 22 base62 | Groups one API response's items |
| `placement_id` | uuid | Y | | FK → `recommendation_placement.id` ON DELETE SET NULL | |
| `placement_key` | text | N | | snapshot | |
| `ab_variant` | text | Y | | | |
| `channel_id` | uuid | N | | | |
| `position` | smallint | Y | | 0-based | |
| `anchor_product_id` | uuid | Y | | | |
| `recommended_product_id` | uuid | Y | | NULL for `request` | |
| `recommended_variant_id` | uuid | Y | | | |
| `relation_id` | uuid | Y | | FK → `product_relation.id` ON DELETE SET NULL | |
| `source` | text | Y | | strategy source that contributed most | |
| `relation_type` | text | Y | | | |
| `visitor_id` | uuid | Y | | FK → `visitor.id` (F19) | |
| `customer_id` | uuid | Y | | FK → `customer.id` ON DELETE SET NULL | |
| `session_id` | text | Y | | | |
| `checkout_id` | uuid | Y | | | |
| `order_id` | uuid | Y | | | |
| `order_line_id` | uuid | Y | | | |
| `quantity` | integer | Y | | | add_to_cart/purchase |
| `revenue_amount` | numeric(19,4) | Y | | | purchase: line total after discounts (net of tax if channel net) |
| `currency` | char(3) | Y | | | |
| `attribution` | enum(click_through, view_through, direct_add) | Y | | | purchase/add_to_cart |
| `items_count` | smallint | Y | | | request: number of items returned |
| `latency_ms` | integer | Y | | | request |
| `metadata` | jsonb | N | `'{}'` | | |

Indexes: `(environment_id, occurred_at)`; `(environment_id, request_id)`; `(environment_id, visitor_id, occurred_at)`; `(environment_id, customer_id, occurred_at)`; `(environment_id, placement_id, occurred_at)`. Retention: 13 months raw (configurable down to 3), aggregates kept 25 months. `request` events are sampled at `merchandising_settings.request_log_sample_rate` (default 0.1); impressions are not sampled.

### 5.13 `post_purchase_offer` — **NEW — not in registry** (prefix `ppo`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| ＋ standard columns | | | | | |
| `order_id` | uuid | N | | FK → `sales_order.id` | Original order |
| `placement_id` | uuid | Y | | FK → `recommendation_placement.id` ON DELETE SET NULL | |
| `request_id` | text | N | | | Recommendation request |
| `status` | enum(created, shown, accepted, processing, completed, declined, expired, failed) | N | `created` | §7.3 | |
| `items` | jsonb | N | | schema §8.11.5 | Offered variants, quantities, prices |
| `currency` | char(3) | N | | | |
| `offer_subtotal_amount` | numeric(19,4) | N | | | Items after offer discount |
| `discount_amount` | numeric(19,4) | N | 0 | | Offer discount (recorded as AppliedDiscount `source = promotion` when backed by an F13 code-gated promotion, else `manual` with reason `post_purchase_offer`) |
| `promotion_id` | uuid | Y | | FK → `promotion.id` | Optional F13 promotion backing the discount |
| `accept_mode` | enum(order_edit, linked_order) | Y | | set on accept | |
| `charged_amount` | numeric(19,4) | Y | | | Incl. tax & shipping delta |
| `payment_transaction_id` | uuid | Y | | FK → `payment_transaction.id` | Off-session charge (F16) |
| `linked_order_id` | uuid | Y | | FK → `sales_order.id` | When a new order was created |
| `expires_at` | timestamptz | N | | | Offer window |
| `shown_at` / `responded_at` / `completed_at` | timestamptz | Y | | | |
| `access_token_hash` | text | N | | | Storefront access (derived from order token) |
| `failure_reason` | enum(payment_declined, authentication_required, out_of_stock, order_not_editable, price_changed, expired, internal) | Y | | | |

Index `(environment_id, order_id)`; `(environment_id, status, expires_at)`. At most one non-terminal offer per order.

### 5.14 `merchandising_settings` — **NEW — not in registry** (1:1 environment)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK | |
| `relation_types` | jsonb | N | defaults §3.1 | schema below | Per type: `enabled`, `symmetric_default`, `inverse_type`, `inverse_score_factor`, `labels {locale: text}` |
| `reason_labels` | jsonb | N | defaults | `{ "color_match": { "en": "Matches your {{color}} {{anchor_type}}", "pl": "Pasuje do koloru {{color}}" } }` | Storefront reason labels per reason_code & locale (documented deviation: settings-scoped translations in jsonb) |
| `origin_weights` | jsonb | N | `{ "manual": 1.0, "rule": 0.85, "copurchase": 0.75, "llm": 0.6, "embedding_similarity": 0.4, "coview": 0.35 }` | 0–1 | Default blend weights |
| `copurchase` | jsonb | N | `{ "window_days": 365, "recent_window_days": 30, "half_life_days": 90, "min_pair_orders": 3, "min_confidence": 0.02, "min_lift": 1.5, "max_basket_size": 50, "merge_customer_orders_hours": 24, "top_k": 50, "auto_status": "active", "schedule": "daily" }` | | |
| `coview` | jsonb | N | `{ "enabled": true, "window_days": 60, "session_gap_minutes": 30, "max_views_per_session": 50, "min_pair_sessions": 5 }` | | |
| `ai` | jsonb | N | `{ "enabled": false, "provider_connection_id": null, "embedding_model": "platform-default", "llm_model": "platform-default", "suggestion_min_confidence": 0.6, "auto_approve_min_confidence": null, "max_suggestions_per_product": 8, "monthly_budget_usd": "50.00", "run_on_product_publish": true }` | | AI is opt-in |
| `feedback` | jsonb | N | `{ "adaptive_thresholds": true, "min_decisions": 30, "raise_step": 0.05, "resuggest_after_days": 90 }` | | |
| `attribution` | jsonb | N | `{ "click_days": 7, "view_hours": 24, "model": "last_touch" }` | | |
| `post_purchase` | jsonb | N | `{ "enabled": false, "window_minutes": 10, "max_items": 3, "default_discount_percent": 10, "accept_mode": "order_edit_or_linked_order", "require_saved_method": true, "reserve_inventory": true }` | window 2–60 | |
| `cart_nudges` | jsonb | N | `{ "enabled": true, "filler_price_slack": 1.5, "max_fillers": 6 }` | | |
| `request_log_sample_rate` | numeric(4,3) | N | 0.1 | 0–1 | |
| `default_cache_ttl_seconds` | integer | N | 300 | | |
| `updated_at` / `updated_by` / `version` | | | | | |

### 5.15 `recommendation_daily_stat` — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| `environment_id` | uuid | N | | PK part | |
| `stat_date` | date | N | | PK part (store tz) | |
| `channel_id` | uuid | N | | PK part | |
| `placement_id` | uuid | N | | PK part | |
| `ab_variant` | text | N | `''` | PK part | |
| `source` | text | N | `''` | PK part | strategy source |
| `relation_type` | text | N | `''` | PK part | |
| `requests` | integer | N | 0 | | (unsampled estimate) |
| `impressions` | integer | N | 0 | | |
| `clicks` | integer | N | 0 | | |
| `add_to_carts` | integer | N | 0 | | |
| `purchases` | integer | N | 0 | | lines |
| `orders_with_reco` | integer | N | 0 | | |
| `revenue_amount` | numeric(19,4) | N | 0 | | attributed |
| `view_through_revenue_amount` | numeric(19,4) | N | 0 | | |
| `currency` | char(3) | N | | | |
| `updated_at` | timestamptz | N | now() | | |

Retention 25 months. Feeds dashboards and `product_relation` performance caches.

### 5.16 ER diagram

```mermaid
erDiagram
    product ||--o{ product_relation : "source"
    product ||--o{ product_relation : "target"
    product_variant ||--o{ product_relation : "variant source/target"
    relation_rule ||--o{ product_relation : "generates"
    relation_rule ||--o{ relation_rule_run : "runs"
    relation_rule_run ||--o{ product_relation : "wrote"
    product ||--o{ product_embedding : "embedded"
    product ||--o| bundle_definition : "bundle settings"
    product ||--o{ bundle_choice_group : "choice groups"
    bundle_choice_group ||--o{ bundle_choice_group_translation : ""
    product_variant ||--o{ bundle_component : "bundle variant"
    product_variant ||--o{ bundle_component : "component"
    bundle_choice_group ||--o{ bundle_component : "chosen"
    recommendation_placement ||--o{ recommendation_placement_translation : ""
    recommendation_placement ||--o{ recommendation_event : "tracked"
    recommendation_placement ||--o{ recommendation_daily_stat : "rollup"
    product_relation ||--o{ recommendation_event : "attributed"
    sales_order ||--o{ post_purchase_offer : "upsell"
    promotion ||--o{ post_purchase_offer : "backs discount"

    product_relation {
        uuid id PK "rel_"
        uuid source_product_id FK
        uuid source_variant_id FK
        uuid target_product_id FK
        uuid target_variant_id FK
        text relation_type
        text origin
        text status
        numeric score
    }
    relation_rule {
        uuid id PK "rlr_"
        text relation_type
        jsonb source_selector
        jsonb target_selector
        jsonb match_conditions
    }
    relation_rule_run {
        uuid id PK
        text job_type
        text status
    }
    copurchase_stat {
        text signal PK
        uuid antecedent_id PK
        uuid consequent_id PK
        numeric confidence
        numeric lift
    }
    product_embedding {
        uuid product_id PK
        text model PK
        vector vector
    }
    bundle_definition {
        uuid product_id PK
        text price_strategy
        text allocation_method
    }
    bundle_component {
        uuid id PK
        uuid bundle_variant_id FK
        uuid component_variant_id FK
        uuid choice_group_id FK
        int quantity
    }
    bundle_choice_group {
        uuid id PK "bcg_"
        uuid bundle_product_id FK
        int min_choices
        int max_choices
    }
    recommendation_placement {
        uuid id PK "rcp_"
        text key
        text surface
        jsonb strategy
    }
    recommendation_event {
        uuid id PK
        text event_type
        text request_id
        uuid recommended_product_id
    }
    post_purchase_offer {
        uuid id PK "ppo_"
        uuid order_id FK
        text status
        timestamptz expires_at
    }
```

---
## 6. Business rules & invariants

### 6.1 Relations

- **BR-F11-01** One edge per `(source product, source variant|∅, target product, target variant|∅, relation_type)`. When several origins produce the same edge, the row keeps the highest-precedence `origin` (manual > rule > ai > algorithm), merges `origin_scores`, and is never downgraded (an algorithm run cannot change a manual edge's status, order or pinning).
- **BR-F11-02** Self-edges (`source_product_id = target_product_id`) are allowed only for `upsell` between two variants of the same product (variant upgrade); otherwise `INVALID`.
- **BR-F11-03** Symmetric types (`complementary`, `alternative`) create the inverse edge automatically when created manually (`origin_detail = inverse`, same status, `inverse_relation_id` linked both ways) unless the request sets `create_inverse = false`. Deleting/rejecting one side asks (UI) / accepts parameter `cascade_inverse` (API, default true).
- **BR-F11-04** Directional types (`upsell`, `replacement`, `add_on`, `spare_part`, `accessory`) never auto-create inverses except `accessory` → `complementary` when `merchandising_settings.relation_types.accessory.inverse_type = complementary` (score × `inverse_score_factor`, default 0.5).
- **BR-F11-05** `source_variant_id` / `target_variant_id` must belong to the respective product (`INVALID`).
- **BR-F11-06** `frequently_bought_together` edges are produced only by co-purchase mining; manual creation of that type is rejected (`INVALID`, hint: use `complementary` + pin).
- **BR-F11-07** A `rejected` edge is never returned by placements and is never re-created by the same `origin_detail` unless (a) `source_fingerprint` changed (product content materially changed) **and** (b) `feedback.resuggest_after_days` elapsed since `reviewed_at`. Manual creation of a rejected pair turns it into `active` manual.
- **BR-F11-08** Deleting an automated edge from the UI converts it to `rejected` (tombstone) so it doesn't come back on the next job; deleting a manual edge hard-deletes it.
- **BR-F11-09** Edges to unpublished/archived/deleted products: deleted products cascade; unpublished/out-of-stock targets are **kept** but filtered at read time (F07/F10 state can change back).
- **BR-F11-10** A pair cannot be both complement-class and `alternative` *active* simultaneously; the second activation is allowed but flags `conflict` in the inbox and the placement read path suppresses the complement-class edge in cart placements (substitutes never cross-sold in cart).
- **BR-F11-11** `channel_ids` on an edge restricts where it is used; empty = all channels. `valid_from/valid_until` outside window ⇒ filtered.

### 6.2 Rules

- **BR-F11-12** Rule materialization is idempotent: the set of edges owned by a rule (`rule_id = R`, origin rule) after a run equals the rule's evaluation result; edges no longer produced are deleted (unless promoted to manual by an edit — any manual edit of a rule edge converts it to `origin = manual`, `rule_id` kept for provenance).
- **BR-F11-13** Rule output never overwrites `rejected` edges (BR-F11-07) and never modifies manual edges.
- **BR-F11-14** Rules of type `alternative` are forced `bidirectional`; complement-class rules automatically include condition `not_same_leaf_category` unless explicitly disabled (warning shown).
- **BR-F11-15** Max 200 active rules per environment; a rule may produce at most `max_targets_per_source` edges per source and at most 2 000 000 edges total (`PLAN_LIMIT_EXCEEDED`).

### 6.3 Bundles

- **BR-F11-16** Bundle products: `product_type.kind = bundle`; each variant must have ≥ 1 component (or ≥ 1 choice group reference) before it can be published — F07's publish gate calls F11 `bundle.has_components` and fails with `BUNDLE_HAS_NO_COMPONENTS` (F07 BR-F07-56).
- **BR-F11-17** No nesting: a component may not be a bundle variant; components may not be gift-card or `service` kinds unless `is_optional` (services like tailoring may be optional components).
- **BR-F11-18** Bundle variants have `track_inventory = false` (F07 enforced when kind = bundle); availability is derived (§8.10.3).
- **BR-F11-19** All component variants must be published and purchasable in every channel where the bundle is published; otherwise the bundle is *unavailable* in that channel (warning in editor; storefront `is_available_for_purchase = false`).
- **BR-F11-20** Price strategy `fixed_price` uses the bundle variant's own `variant_channel_listing.price_amount`. For other strategies `bundle_definition.price_managed = true` and F11 writes the bundle variant's listing price for the **default selection** (system actor) whenever component prices change; merchants cannot edit that price manually (F07 shows it read-only).
- **BR-F11-21** In checkout/order, a bundle unit is represented by one **parent line** (the bundle variant) and child lines per component with `bundle_parent_line_id`. Children quantities = component quantity × parent quantity. Customer-facing quantity changes are allowed only on the parent; children follow.
- **BR-F11-22** Price/discount/tax contract (F15/F18 must implement): F13 evaluates the **parent** as the unit; the parent's final total (after discounts) is allocated to children by `allocation_method` (§8.10.4) with 01 §6.1 rounding; **taxes are computed per child** (component tax class); order totals sum **leaf lines only** (children + non-bundle lines) — the parent's amounts are informational aggregates equal to Σ children.
- **BR-F11-23** Stock is reserved/allocated/deducted on children (F10). Fulfillment is per child line; parent fulfillment state is derived (fulfilled when all children fulfilled).
- **BR-F11-24** Returns: `per_component` ⇒ children returnable individually, refund = child's allocated paid amount per unit; `whole_bundle_only` ⇒ F18 requires all children of a parent unit in the same return (`BUNDLE_RETURN_INCOMPLETE`).
- **BR-F11-25** Changing components of a bundle never affects existing checkouts' resolved children until the next line mutation, and never affects orders.

### 6.4 Placements & recommendations

- **BR-F11-26** Recommendation responses never include: unpublished products in the channel, products not available for purchase (unless placement filter allows backorder/preorder), the anchor itself, items already in cart (when `exclude_in_cart`), rejected edges, gift cards (unless explicitly allowed), products restricted by channel.
- **BR-F11-27** Substitute-class edges (`alternative`, `replacement`) are only used by placements whose `relation_types` include them (PDP similar, OOS alternatives); `upsell` only by upsell placements.
- **BR-F11-28** Responses are deterministic for the same (placement version, context, A/B variant, catalogue/stock state, minute): ties broken by `(score DESC, target_product_id ASC)`; `random_seeded` ranking uses seed = hash(anchor, date).
- **BR-F11-29** Every response carries a `request_id`; storefronts must send it with impression/click/add-to-cart events to get attribution. Missing request ids are accepted but unattributed.
- **BR-F11-30** Personalized responses (customer/visitor context) are never served from shared caches.

### 6.5 Post-purchase offers

- **BR-F11-31** Offers are created only when the order is `paid` (F18 `charge_status = full`) or authorized with a stored payment method permitting off-session use (`customer_payment_method` with off-session consent, F16), the channel's post-purchase setting is enabled, and the order is not yet fulfilled.
- **BR-F11-32** An offer is valid until `expires_at` (window 2–60 min); one active offer per order; acceptance after expiry ⇒ `POST_PURCHASE_OFFER_EXPIRED`.
- **BR-F11-33** Acceptance never re-asks for card data: it either (a) **edits the order** (F18 `order.edit` add lines, origin `post_purchase`) and charges the delta off-session (F16), or (b) creates a **linked order** (`sales_order.original_order_id = order`, origin `api`, metadata `post_purchase_offer_id`) paid off-session. Strategic default: (a) when F18 edit window allows and the order is unfulfilled; else (b).
- **BR-F11-34** If the off-session charge requires customer authentication (SCA) or fails, the offer goes to `failed` with `authentication_required`/`payment_declined`; the storefront may fall back to a regular checkout prefilled with the items at the offer price (code-gated promotion), never silently dropping the customer intent.
- **BR-F11-35** While an offer is `created|shown|processing` and `reserve_inventory = true`, F18 must hold fulfillment of the original order until offer terminal state or `expires_at` (whichever first) so accepted items ship together (F18 `fulfillment_hold_until`, proposed).

---

## 7. State machines

### 7.1 Relation status

```mermaid
stateDiagram-v2
    [*] --> suggested : rule (output_status=suggested) / ai / algorithm (auto_status=suggested)
    [*] --> active : manual create / rule (output_status=active) / algorithm (auto_status=active)
    suggested --> active : approve
    suggested --> rejected : reject (reason)
    active --> rejected : reject / delete of automated edge (tombstone)
    rejected --> active : manual re-create / un-reject
    rejected --> suggested : re-suggest [fingerprint changed and resuggest_after_days elapsed]
    active --> [*] : delete (manual edge) / source or target deleted
    suggested --> [*] : job no longer produces it (auto-cleanup)
```

### 7.2 Relation rule & job run

Rule: `draft → active` (activate: validates selectors/conditions, enqueues full materialization) · `active ⇄ paused` (pause keeps edges; option `remove_edges = true` deletes them) · any → deleted (edges owned by rule deleted, manual-converted kept).

Job run: `queued → running → completed | failed | cancelled` (cancel allowed while queued/running; partial results of materialization are rolled back per batch boundary — edges written in finished batches remain, consistent per source product).

### 7.3 Post-purchase offer

```mermaid
stateDiagram-v2
    [*] --> created : order paid & eligible & items found
    created --> shown : storefront fetched offer (offer_shown)
    created --> expired : expires_at passed
    shown --> accepted : customer accepts
    shown --> declined : customer declines
    shown --> expired : expires_at passed
    accepted --> processing : stock re-check ok, price locked
    processing --> completed : order edit + charge succeeded / linked order paid
    processing --> failed : payment declined / SCA required / out of stock / order not editable
    completed --> [*]
    declined --> [*]
    expired --> [*]
    failed --> [*]
```

On any terminal state: release reservations; clear F18 fulfillment hold; emit event.

### 7.4 Placement experiment

`draft → running` (start: weights validated) → `stopped` (stop; optional `winner` promoted: winner's strategy copied into placement.strategy and experiment cleared).

---

## 8. Algorithms & computations

### 8.1 Overview — how complementarity is defined and recognized

Complementarity is never a single boolean; it is an **evidence-weighted edge** in the relation graph. Six layers add or adjust evidence:

```
             ┌───────────────┐   explicit, highest trust
 Layer 1 ───►│ Manual edges  │──────────────────────────┐
             └───────────────┘                          │
             ┌───────────────┐   merchant knowledge      │
 Layer 2 ───►│ Rules         │  (category maps,         │
             │               │   attribute matching,    │
             └───────────────┘   compatibility tables)  │
             ┌───────────────┐   behavioural evidence    ├──►  product_relation (typed, scored, status)
 Layer 3 ───►│ Co-purchase   │  (support/confidence/lift)│         │
             └───────────────┘                          │         ▼
             ┌───────────────┐   complement vs substitute│   §8.8 ranking & blending per placement
 Layer 4 ───►│ Co-view vs    │  separation              │   (filters, diversity, variant choice)
             │ co-buy        │                          │         │
             └───────────────┘                          │         ▼
             ┌───────────────┐   semantic evidence       │   storefront / email / post-purchase
 Layer 5 ───►│ AI: embeddings│  (similar ⇒ alternative; │
             │ + LLM judge   │   LLM ⇒ complement w/     │
             └───────────────┘   reason & confidence)   │
             ┌───────────────┐   human & shopper feedback│
 Layer 6 ───►│ Feedback loop │  (approve/reject, CTR,   ─┘
             └───────────────┘   attach rate → thresholds & weights)
```

Decision principle (used by layers 3–5 to type an edge):

| Evidence | Complement | Substitute |
|---|---|---|
| Co-purchase lift (same basket) | high (≥ 1.5) | low / < 1 (customers pick one) |
| Co-view (same session) | moderate | high |
| View-then-buy-other (viewed A, bought B instead) | low | high |
| Category relation | different leaf categories, often a known complement map (Suits → Ties) | same leaf category / same product type |
| Embedding similarity | low–medium (different item kinds) | high |
| Attributes | harmonizing (color family, occasion, collection "look", compatible sizes/models) | near-identical attributes with different variant values |
| Price | accessory: 5–50 % of anchor; complement: 10–120 % | similar band (±40 %); upsell 110–200 % |

### 8.2 Layer 1 — manual relations

```
relation.create(source, target, type, …):
   validate BR-F11-02/05/06
   upsert edge (origin=manual, origin_detail=manual|import|api, status=active, sort_order = max+1 unless given)
   if type symmetric and create_inverse: upsert inverse edge (origin=manual, origin_detail=inverse)
   if existing edge with lower-precedence origin: promote to manual (keep origin_scores)
   invalidate recommendation cache for source (and target if inverse)
   emit merchandising.relation.created
relation.reorder(source, type, ordered_ids[]): set sort_order 0..n-1 (manual edges only; automated edges placed after unless pinned)
```

Imports (F23 `import_job` entity `product_relation`, columns: `source` (id/sku/ext), `source_variant_sku?`, `target`, `target_variant_sku?`, `type`, `sort?`, `pinned?`, `channels?`, `valid_from?`, `valid_until?`) create `origin_detail = import`.

### 8.3 Layer 2 — rules

#### 8.3.1 Templates

| Template | What the merchant fills | Generated rule |
|---|---|---|
| **Category complement map** (`category_map`) | Matrix: rows = source categories, columns = target categories, cells = relation type + max per cell | One rule per source row, relation type and cell max (a rule has one type and one max per category): `source_selector = category in_tree X`, `target_selector = OR(category in_tree Y_i)`, `max_targets_per_category` = cell max, condition `not_same_leaf_category` |
| **Attribute match** (`attribute_match`) | Source & target selectors + attribute pairs (equal / compatible map) | `match_conditions` of kinds `attribute_equal`, `attribute_compatible` |
| **Compatibility table** (`compatibility_table`) | Source attribute (model code) ↔ target multiselect (compatible models) | `attribute_contains` |
| **Same look / collection** (`same_collection_look`) | Collections representing looks/outfits | `same_collection` + not same leaf category |
| **Product upgrade** (`product_upgrade`) | Scope selector, price ratio band (e.g. 1.1–1.8), optionally a numeric "tier" attribute and a min rating | `relation_type = upsell`, conditions: same leaf category, same product type, `price_ratio [1.1, 1.8]`; the merchant adds `numeric_compare tier > source.tier` when the catalogue has such an attribute |
| **Variant upgrade** (`variant_upgrade`) | Attribute to climb (e.g. `storage`, `size_pack`), order of values | `upsell` variant→variant within same product, `apply_per_source_variant`, `next_value` (next value up) |
| **Add-on by price band** (`add_on_by_price_band`) | Service product (warranty) whose variants have `max_covered_price` | `add_on`, `numeric_compare max_covered_price ≥ price`, `target_variant_strategy = cheapest_available` among matching variants |

Example — "Suits → Ties, Shirts, Belts, Shoes; matching color family; same occasion preferred":
```json
{
  "name": "Suits complete-the-look",
  "template_key": "category_map",
  "relation_type": "complementary",
  "source_selector": { "field": "category", "op": "in_tree", "value": ["cat_SUITS"] },
  "target_selector": { "or": [
      { "field": "category", "op": "in_tree", "value": ["cat_TIES"] },
      { "field": "category", "op": "in_tree", "value": ["cat_SHIRTS"] },
      { "field": "category", "op": "in_tree", "value": ["cat_BELTS"] },
      { "field": "category", "op": "in_tree", "value": ["cat_DRESS_SHOES"] } ] },
  "match_mode": "weighted", "min_match_score": 0.3,
  "match_conditions": [
      { "kind": "not_same_leaf_category", "required": true },
      { "kind": "attribute_compatible", "source_attribute": "color", "target_attribute": "color",
        "map": { "navy": ["navy", "burgundy", "silver", "light-blue", "white"], "charcoal": ["black", "burgundy", "silver", "white"], "beige": ["brown", "green", "white"] },
        "required": false, "weight": 0.5 },
      { "kind": "same_attribute_group_value", "attribute": "occasion", "required": false, "weight": 0.3 },
      { "kind": "price_ratio", "min": 0.03, "max": 0.6, "required": true },
      { "kind": "same_brand", "required": false, "weight": 0.2 } ],
  "ranking": { "order_by": [ { "key": "match_score", "dir": "desc" }, { "key": "bestseller_rank_30d", "dir": "asc" } ] },
  "max_targets_per_source": 12, "max_targets_per_category": 3,
  "apply_per_source_variant": true, "target_variant_strategy": "matching_attributes", "variant_match_attributes": ["color"],
  "bidirectional": true, "output_status": "active", "reason_code": "completes_the_look"
}
```

#### 8.3.2 Materialization

```
materialize_rule(R, scope = full | product_ids):
   S = products matching R.source_selector (scope-limited)            # F13 predicate SQL compiler
   T = products matching R.target_selector, published in ≥ 1 channel of R.channel_ids, not deleted
   pre-index T by leaf category, brand, collection, attribute values used in conditions
   for s in S (batches of 500):
      sources = R.apply_per_source_variant ? variants(s) : [s]
      for src in sources:
         cands = T minus {s}
         cands = filter required conditions using indexes (e.g. attribute_compatible: only targets whose value ∈ map[src.value])
         for t in cands: ms = match_score(R, src, t); if R.match_mode=weighted and ms < R.min_match_score: drop
         rank cands by R.ranking; apply max_targets_per_category, max_targets_per_source
         for t in top: tv = choose_target_variant(R.target_variant_strategy, src, t)
             upsert edge(src, t, tv, R.relation_type, origin=rule, rule_id=R, status=R.output_status unless existing manual/rejected,
                         origin_scores.rule = ms, reason_code=R.reason_code, reason_params=matched values)
             if R.bidirectional: upsert inverse
      delete edges with rule_id = R and source = s that were not produced (and not manual-converted)
   record relation_rule_run stats; emit merchandising.job.completed
```

Incremental triggers: `product.created/updated/published` (product as source: re-run R for it; as target: re-evaluate sources in R whose current edge count < max or whose lowest-ranked target scores below the new product — bounded: re-run R for up to 500 sources in the product's matching source categories, else defer to nightly full run), category, attribute value, brand, tag and collection changes (see "as built"), `rule change` (full). Nightly full re-materialization of all active rules (staggered).

`choose_target_variant`:
```
product_only → null
default_variant → product.default_variant_id (F07) 
cheapest_available → cheapest variant available in ≥ 1 rule channel matching all variant-level numeric conditions
matching_attributes → variant of t maximizing count of variant_match_attributes equal/compatible with src's values; tie → in-stock first, then sort order
```

### 8.4 Layer 3 — co-purchase mining

#### 8.4.1 Baskets

```
baskets(window_days):
   orders O with created_at ≥ now − window_days, status ∉ {draft, cancelled, expired}, channel optional
   if merge_customer_orders_hours: merge orders of same customer (id or normalized email) placed within that many hours into one basket
   items(o) = distinct product ids of lines where not is_gift, product_kind ≠ gift_card, bundle parents (not children), 
              quantity_ordered − quantity_returned > 0 (fully returned lines removed)
   drop baskets with |items| < 2 or > max_basket_size (B2B bulk noise)
   w(b) = 0.5 ^ (age_days(b) / half_life_days)
```

#### 8.4.2 Statistics

```
N = Σ_b w(b)
n(A) = Σ_{b ∋ A} w(b)
n(A,B) = Σ_{b ∋ A,B} w(b)                      # computed by pair enumeration per basket: O(Σ |b|²) with |b| ≤ 50
raw(A,B) = count of baskets containing both
for each ordered pair (A,B), A≠B, raw(A,B) ≥ min_pair_orders:
   support = n(A,B)/N
   confidence = n(A,B)/n(A)                    # P(B | A)
   lift = confidence / (n(B)/N)                # > 1 ⇒ positively associated
   keep if confidence ≥ min_confidence and lift ≥ min_lift
```

Implementation: incremental daily job maintains per-day partial counts (`n(A)`, `n(A,B)` per day bucket in a working store, not a registry table) for the last `window_days`; the decayed sums are recomputed from buckets (`Σ_day count_day × 0.5^(age/half_life)`). Full recompute weekly.

#### 8.4.3 Score, seasonality and edge creation

```
score(A,B) = clamp01( confidence_norm × lift_norm × reliability )
   confidence_norm = min(1, confidence / 0.25)                       # 25 % conditional probability ⇒ max
   lift_norm       = min(1, ln(lift) / ln(10))                        # lift 10 ⇒ max
   reliability     = 1 − exp(−raw(A,B) / 10)                          # few observations ⇒ discounted
seasonal_factor = clip( lift_30d(A,B) / lift_365d(A,B), 0.5, 2.0 )   # when both windows exist
final_copurchase_score = clamp01(score × seasonal_factor)

classification (§8.5.2) must be 'complement' or 'ambiguous' to create a cross-sell edge
top_k per antecedent by final score →
   upsert product_relation(A → B, type = frequently_bought_together, origin = algorithm, origin_detail = copurchase,
                           status = settings.copurchase.auto_status, origin_scores.copurchase = final score,
                           confidence = confidence, reason_code = frequently_bought_together,
                           reason_params = { "orders": raw(A,B) })
   if a manual/rule complement edge A→B exists: only update its origin_scores.copurchase (evidence) — no new FBT row
   remove FBT edges (origin algorithm) not in this run's top_k
category level: same computation with items = leaf category ids of the basket's products → copurchase_stat(level=category)
```

Example (illustrative): N = 10 000 baskets; n(Suit) = 400; n(Tie) = 900; n(Suit,Tie) = 120 ⇒ confidence(Suit→Tie) = 0.30, lift = 0.30 / 0.09 = 3.33, raw 120 ⇒ score = 1 × 0.52 × 1 = 0.52 → strong complement.

### 8.5 Layer 4 — co-view vs co-buy (complement vs substitute)

#### 8.5.1 Session statistics

```
sessions from F19 tracked_event (product_viewed, added_to_cart, order linkage) over coview.window_days:
   session = same visitor_id (or customer_id) with gaps < session_gap_minutes; cap views per session
co_view:       pairs of distinct products viewed in the same session (each pair counted once per session)
co_cart:       pairs of products added to cart in the same session
view_then_buy: A viewed in session, B purchased in an order created within 24 h after the session, A ∉ that order, B ≠ A
statistics as §8.4.2 with sessions as baskets (no time decay unless configured)
```

#### 8.5.2 Classification

```
SI(A,B) = conf_coview(A,B) / (conf_copurchase(A,B) + 0.01)                 # substitution index
VTB(A,B) = conf_view_then_buy(A,B)
same_kind = same leaf category OR same product_type
classify(A,B):
   if copurchase lift ≥ min_lift and not same_kind:                       → complement
   if copurchase lift ≥ min_lift and same_kind:                           → ambiguous   (e.g. 2 shirts; multi-buy of variety) → becomes 'cross_sell' candidate only with merchant review
   if (SI ≥ 5 or VTB ≥ 0.05) and same_kind:                               → substitute  → candidate 'alternative' edge (origin algorithm, origin_detail coview, status per settings, default suggested)
   if SI ≥ 5 and not same_kind:                                          → ambiguous
   if max(conf) < tiny thresholds:                                        → noise (discard)
```
Substitute pairs are **never** written as complement-class edges; complement pairs never as `alternative`. `ambiguous` pairs go to the inbox as `suggested` with an explanation.

### 8.6 Layer 5 — AI-assisted

#### 8.6.1 Embeddings (similarity ⇒ alternatives; style signal for complements)

```
embedding_input(product, locale = default) =
   "{name} | {category path names} | brand: {brand} | type: {product type} | " +
   "{key attributes as 'attr: value' (filterable+visible attributes, ≤ 20)} | " +
   "{description plaintext truncated to 600 chars}"
source_hash = sha256(embedding_input + model)
refresh on product.created/updated/published (debounce 10 min) when source_hash changed; batch 100 products/call
optional image embedding (kind image) from primary image rendition 512px when ai.image_embeddings = true
```

Similarity retrieval:
```
similar(A, k=50, filters):  ANN cosine top-k over product_embedding(model) where product published in channel
alternatives(A) = similar(A) ∩ same leaf category (or same product type) with cosine ≥ 0.80, price within ±40 %
   → candidate 'alternative' edges (origin ai, origin_detail embedding_similarity, origin_scores.embedding_similarity = cosine)
style_affinity(A, B) = cosine of embeddings of "style projection" text ("{color} {material} {occasion} {collection}") — used as a feature
                      for complement candidate ranking, not as complement evidence by itself
```

#### 8.6.2 LLM complement classifier

Candidate generation (bounded, deterministic):
```
complementary_categories(A) =
   targets of category_map rules for A's categories
   ∪ top category-level co-purchase consequents of A's leaf category (copurchase_stat level=category, lift ≥ 1.5)
   ∪ LLM category map (§8.6.3) approved entries
   (max 8 categories)
candidates(A) = for each complementary category C: top 8 products in C by
                  (0.4·rule match_score if any + 0.3·style_affinity + 0.2·popularity_norm + 0.1·price_fit) 
                  filtered: published in ≥ 1 channel of A, in stock somewhere, not rejected for A, not already active edge
                → ≤ 40 candidates
```

Prompt (system + user; temperature 0; JSON mode; model from settings):
```
SYSTEM:
You are a senior merchandiser for an online store. Decide which candidate products are COMPLEMENTARY to the anchor
product: items a shopper would buy IN ADDITION to the anchor and use together with it (e.g. suit → tie, shirt, belt).
Do NOT select substitutes (items bought INSTEAD of the anchor, e.g. another suit) or unrelated items.
Consider style, color harmony, occasion, compatibility, size/fit and price appropriateness.
Return only JSON matching the schema. Use only candidate ids provided. Be conservative: confidence < 0.5 if unsure.

USER:
Store locale: {{locale}}. Currency: {{currency}}.
Anchor: {"id":"{{A.id}}","name":"…","category":"Men > Suits > Wool suits","brand":"…","price":"1299.00",
         "attributes":{"color":"navy","material":"wool","occasion":"business, wedding","fit":"slim"},"description":"…(≤400 chars)"}
Candidates: [{"id":"prd_…","name":"…","category":"Men > Accessories > Ties","price":"149.00","attributes":{…}}, … ≤ 40]
Merchant guidance (optional): {{merchant_style_notes}}
Approved examples for this category pair (few-shot, ≤ 5): [{"anchor":"…","complement":"…","reason":"…"}]
Rejected examples (≤ 5): [{"anchor":"…","candidate":"…","rejection_reason":"wrong_style"}]
Return at most {{max_suggestions}} items.
```
Output schema:
```json
{
  "type": "object", "required": ["complements"],
  "properties": {
    "complements": { "type": "array", "maxItems": 12, "items": {
      "type": "object", "required": ["candidate_id", "relation_type", "confidence", "reason"],
      "properties": {
        "candidate_id": { "type": "string" },
        "relation_type": { "enum": ["complementary", "accessory", "add_on", "spare_part"] },
        "confidence": { "type": "number", "minimum": 0, "maximum": 1 },
        "reason": { "type": "string", "maxLength": 300 },
        "reason_code": { "enum": ["completes_the_look", "color_match", "same_collection", "compatible_with", "refill", "protection", "service", "similar_style"] },
        "reason_params": { "type": "object" },
        "suggested_variant_hint": { "type": "object", "description": "attribute→value hints, e.g. {\"color\":\"burgundy\"}" }
      } } },
    "rejected_as_substitutes": { "type": "array", "items": { "type": "string" } }
  }
}
```
Post-processing & guardrails:
```
drop items whose candidate_id ∉ candidates (hallucination guard); drop confidence < ai.suggestion_min_confidence (adaptive §8.7)
target variant = choose_target_variant(matching_attributes using suggested_variant_hint)
status = (ai.auto_approve_min_confidence and confidence ≥ it) ? active : suggested
upsert edge (origin ai, origin_detail llm, origin_scores.llm = confidence, reason_text = reason, reason_code, source_fingerprint)
rejected_as_substitutes with same_kind → optional 'alternative' suggestions (status suggested)
cost accounting into relation_rule_run.cost; stop job when monthly_budget_usd reached (status failed: AI_BUDGET_EXHAUSTED)
PII: prompts include only catalogue data; never customer data
```

#### 8.6.3 LLM category complement map

Job `ai_category_map`: send the category tree (names + paths + product counts, ≤ 500 leaf categories, chunked by top-level) and ask for complement pairs `[{source_category_id, target_category_id, relation_type, confidence, reason}]`; results land as **draft** `category_map` rules (status `draft`) for the merchant to review in the rules builder ("AI proposed 34 category pairs — review"). Never auto-activated.

### 8.7 Layer 6 — feedback loop

#### 8.7.1 Explicit feedback (inbox decisions)

```
bucket = (origin_detail, relation_type, source_leaf_category, target_leaf_category)
on approve/reject: stats[bucket].approved/rejected += 1 (rolling last 200 decisions)
adaptive thresholds (if feedback.adaptive_thresholds):
   for llm buckets with ≥ min_decisions:
      reject_rate = rejected / (approved + rejected)
      if reject_rate > 0.5: bucket.min_confidence = min(0.95, bucket.min_confidence + raise_step)
      if reject_rate < 0.1 and approved ≥ 50: propose auto-approve for bucket (dashboard prompt; merchant opt-in)
   for copurchase/coview buckets: if reject_rate > 0.5: bucket.auto_status = suggested (route to inbox instead of active)
few-shot memory: last 5 approved & 5 rejected (with reason codes) per category pair feed §8.6.2 prompts
rejection_reason_code = substitute_not_complement ⇒ also write/approve an 'alternative' suggestion for the pair
```
Buckets are not stored: they are counted from the reviewed relations themselves when a run needs them (the latest 20 000 decisions, up to 200 per bucket).

#### 8.7.2 Implicit feedback (shopper behaviour)

```
performance_factor(edge) = clip( (posterior_attach / prior_attach), 0.5, 1.5 )
   posterior_attach = (add_to_carts_30d + α · prior_attach) / (impressions_30d + α)      # α = 200 impressions of prior strength
   prior_attach     = placement-level average add-to-cart rate for that relation_type
recomputed nightly by score_refresh from recommendation_daily_stat/recommendation_event
edges with impressions_30d ≥ 2 000 and performance_factor ≤ 0.55 for 60 days → flagged "underperforming" in inbox (never auto-rejected)
```

#### 8.7.3 Conflict detection

Inbox shows conflicts: (a) pair has active complement-class and active `alternative` edges; (b) complement-class edge where `copurchase_stat.classification = substitute`; (c) symmetric pair where one side rejected and the other active.

### 8.8 Final ranking & blending (read path)

#### 8.8.1 Pseudo-code

```
recommend(placement_key, context, channel, locale, limit?, customer?, visitor?):
   P = placement(placement_key); if P.status = paused or channel ∉ P.channel_ids(if set): return empty
   variant = assign_ab(P, subject = customer ?? visitor ?? session)              # §5.10.3
   strategy = variant.strategy ?? P.strategy; max_items = min(limit ?? variant.max_items ?? P.max_items, 50)
   anchors = derive_anchors(P.context_type, context):
       product  → [(product_id, variant_id?, weight 1)]
       cart     → cart lines (non-gift, parents only): weight = line_total / Σ line_totals
       order    → order lines: weight as cart
       customer → last 5 purchased products (weight 0.6, decayed) + last 10 viewed (0.4) from F19/F18
   cache_key = (P.id, P.version, variant.key, anchors, channel, locale, minute bucket) unless personalized
   C = {}                                                                        # candidate → features
   for step in strategy.steps (in order):
       if step.fallback_only and count(eligible(C)) ≥ max_items: continue
       for (a, w_a) in anchors:
           items = SOURCE[step.source](a, step.params, P.relation_types, channel, limit = step.max × overfetch)
           for it in items:                                                      # it: product, variant?, raw_score∈[0,1], relation, reason
               c = C[it.product]
               c.signals[step.source] = max(c.signals[step.source], w_a × it.raw_score)
               c.relations ∪= it.relation; c.reasons ∪= it.reason
               c.pinned |= it.relation.is_pinned; c.manual_rank = min(c.manual_rank, it.relation.sort_order)
       if strategy.mode = chain_fill and count(eligible(C)) ≥ max_items × overfetch: break
   for c in C:
       base = Σ_s weight_s × c.signals[s]                       # weights from step.weight (default settings.origin_weights)
       base = base / Σ_s weight_s(present in strategy)           # normalize to [0,1]
       c.score = base × performance_factor(best relation) × (1 + Σ boosts matched) × seasonal_factor(copurchase, if any)
       if personalize.boost_viewed and viewed_recently(c): c.score += 0.05
   E = [c for c in C if passes_filters(c, P.filters, anchors, context)]           # §8.8.3
   order E by (pinned DESC, manual_rank ASC NULLS LAST, score DESC, product_id ASC)
   R = diversify(E, P.diversity, max_items)                                        # §8.8.4
   if |R| < P.min_items: return { items: [], reason: "insufficient_candidates" }
   for r in R: r.variant = choose_display_variant(r, anchors)                     # §8.8.5
               r.reason_label = render_reason(r, locale)                          # §8.9.3
               r.bundle_offer = P.include_bundle_offers ? F13.offers_for_product(anchor, r) : null
   log request event (sampled); return response §9.2.1 with request_id
```

#### 8.8.2 Source scoring (`raw_score` per source)

| Source | raw_score |
|---|---|
| `manual` | 1.0 (pinned/sort respected separately) |
| `rules` | `origin_scores.rule` (match score) |
| `copurchase` | `origin_scores.copurchase` (§8.4.3) or live from `copurchase_stat.score` |
| `coview` | `copurchase_stat(signal=co_view).score` (used for alternatives) |
| `ai_complements` | `origin_scores.llm` (only `status = active` edges) |
| `ai_similarity` | cosine similarity mapped: `(cos − 0.6)/0.4` clipped |
| `relations_any` | edge `score` |
| `bestsellers_in_category` / `…_complementary_categories` | `1 − rank/(k+1)` over 30-day units in the category set |
| `trending` | normalized 7-day view growth |
| `recently_viewed` | recency decay `0.5^(hours/24)` |
| `buy_again` | `spare_part` targets of past purchases: `min(1, days_since_purchase / expected_cycle_days)` (cycle from attribute `replenish_days` or median repurchase interval) |
| `promotion_offers` | 0.9 for products completing a live F13 bundle offer with the anchor, else 0 |
| `threshold_fillers` | §8.11.3 |
| `external_app` | app-provided score clipped to [0,1] |

Stored edge `score` (nightly): `score = Σ_o w_o × origin_scores[o] / Σ_o w_o` over present origins with `settings.origin_weights`.

#### 8.8.3 Filters

```
passes_filters(c, F, anchors, ctx):
   product published in channel and available_for_purchase_at ≤ now                       (BR-F11-26)
   relation types of c ∩ P.relation_types ≠ ∅ (for relation-based sources); substitute types only if allowed (BR-F11-27)
   F.in_stock: any_variant → ∃ variant available > 0 in channel warehouses (or backorder allowed and F.allow_backorder)
               anchor_matching_variant → the chosen display variant is available
   F.exclude_in_cart: product ∉ cart; F.exclude_anchor_product
   F.exclude_purchased_within_days: customer has not purchased product within N days (skip for spare_part/add_on)
   F.price_band: ratio = c.price / anchor_ref_price ∈ [min_ratio, max_ratio]   (anchor_ref_price: PDP product price; cart: max line unit price)
   F.absolute_price, F.margin_floor_percent (needs cost; F.require_cost decides missing-cost behaviour)
   F.exclude_selector false; F.include_selector true (if set); product_kind ∈ F.product_kinds; rating ≥ F.min_rating
   edge valid window & channel_ids
   F.exclude_gift_cards
```

#### 8.8.4 Diversity

```
diversify(E, D, n):
   out = []; per_cat = {}; per_brand = {}
   for c in E:
      if c.pinned: out.append(c); continue                       # pinned ignore diversity
      cat = leaf category; br = brand
      if per_cat[cat] ≥ D.max_per_category or per_brand[br] ≥ D.max_per_brand: deferred.append(c); continue
      out.append(c); per_cat[cat]++; per_brand[br]++
      if |out| = n: break
   if |out| < n: out += deferred[: n − |out|]                     # relax rather than return too few
   return out
```

#### 8.8.5 Display variant selection

```
choose_display_variant(c, anchors):
   if relation.target_variant_id and available: return it
   if relation.source_variant_id matched anchor variant and rule had variant_match_attributes: pick variant matching those attributes
   if anchor has a variant: prefer variant sharing size-system attributes (size_compatible tables) / color family
   else product default variant if available, else first available by variant sort
```

### 8.9 Upsell flavors

#### 8.9.1 Catalogue

| Flavor | Mechanism | Data | Placement / UX |
|---|---|---|---|
| Product upgrade | `upsell` edges (manual or `product_upgrade` rule) | price ratio 1.1–2.0, same function | PDP "Upgrade to Premium Wool-Silk (+400 zł)": side-by-side compare card (key attributes diff from F06 comparable attributes); cart line action "Upgrade" (F15 `checkout.replace_line`) |
| Variant upgrade | `upsell` variant→variant within product (`variant_upgrade` rule) | e.g. 3-pack → 6-pack, 128 GB → 256 GB | PDP variant selector hint "Only +20 zł for 6-pack (save 15 %)"; cart line "Upgrade to 6-pack" |
| Add-ons & warranties | `add_on` edges to `product_type.kind = service` products; `add_on_by_price_band` rule picks the right warranty tier | `suggested_quantity` per anchor unit | Add-to-cart modal, cart line "Add tailoring", checkout add-ons placement; added line carries metadata `_attached_to_line_id` (F15 keeps it; F18 shows grouping; removal of anchor line prompts removal of attached add-ons) |
| Quantity upsell | F13 `tiered` (quantity) promotions surfaced via `promotion.offers_for_product` | tiers | PDP "Buy 3 save 10 %", cart line "Add 1 more to save 10 %" (F13 hint `quantity_threshold`) |
| Cart-threshold nudges | F13 near-miss hints + F17 free-shipping thresholds + `threshold_fillers` source | §8.11.3 | Cart/mini-cart progress bar + filler products |
| Post-purchase one-click | `post_purchase_offer` | §8.11.4 | Thank-you page offer |

#### 8.9.2 Upgrade presentation data

`recommendations.get` for upsell placements returns `comparison: { price_delta, attributes: [{ attribute, anchor_value, target_value }] (≤ 6, from the key specifications of the product types (F06 `is_key_spec`) or used in the conditions of the edge's relation rule), rating_delta }`. When the two products have none of those, every attribute they show on the storefront counts. An attribute with `visible_in_storefront` off never appears.

#### 8.9.3 Reason labels

```
render_reason(c, locale):
   code = best relation's reason_code (priority: merchant_pick(pinned/manual) > completes_the_look > color_match > same_collection > compatible_with > frequently_bought_together > upgrade > …)
   template = settings.reason_labels[code][locale] ?? [default_locale]
   params = reason_params ∪ { anchor_name, anchor_type = anchor leaf category singular name, orders: count rounded down to 10s }
   if code = frequently_bought_together and params.orders < 20: use generic "Often bought together" (no numbers)
   return render(template, params)
```
Default labels (en): `completes_the_look` "Completes the look", `color_match` "Matches your {{color}} {{anchor_type}}", `same_collection` "From the same collection", `frequently_bought_together` "Frequently bought together", `customers_also_viewed` "Customers also viewed", `upgrade` "Upgrade for {{price_delta}} more", `refill` "Refills & spare parts", `protection` "Protect your purchase", `service` "Add a service", `merchant_pick` "Our pick", `similar_style` "Similar style", `compatible_with` "Compatible with your {{anchor_name}}", `bestseller` "Bestseller" (items of the bestsellers sources, which have no relation).

### 8.10 Bundles

#### 8.10.1 Resolution (F15 hook `bundle.resolve_line`)

```
resolve_line(bundle_variant_id, quantity, bundle_choices, channel):
   # bundle_choices = F15 input [{choice_group_id, variant_ids[]}] (a variant id repeated = chosen twice);
   # optional components are toggled with items { "optional_component_id": "<bundle_component id>", "selected": false }
   # (proposed extension of the F15 bundle_choices shape; absent ⇒ default_selected)
   selections = normalize(bundle_choices)                                       # → { group_id: [{variant_id, quantity}] , optional: {component_id: bool} }
   def = bundle_definition(product of variant); comps = bundle_component of variant
   children = []
   for comp in comps ordered by sort_order:
      if comp.is_optional and not selected(comp, selections): continue
      if comp.component_variant_id: children.append({variant: comp.component_variant_id, qty_per_bundle: comp.quantity})
      else group = comp.choice_group_id; chosen = selections[group]               # [{variant_id, quantity}]
           validate: min_choices ≤ Σ chosen.quantity ≤ max_choices; allow_duplicates; each option ∈ options(group)
           for ch in chosen: children.append({variant: ch.variant_id, qty_per_bundle: comp.quantity × ch.quantity, choice_group: group})
   validate every child published & purchasable in channel                       → BUNDLE_COMPONENT_UNAVAILABLE
   unit_price = bundle_unit_price(def, variant, children, channel, selections)   # §8.10.2
   weights = allocation_weights(def, children, channel)                           # §8.10.4
   return { parent: { variant_id, unit_price, price_source: "bundle" }, children: [{variant_id, quantity = qty_per_bundle × quantity, weight}] }
```
Errors: `BUNDLE_CHOICES_REQUIRED` (missing group), `BUNDLE_CHOICES_INVALID` (count/option), `BUNDLE_COMPONENT_UNAVAILABLE`, `BUNDLE_INSUFFICIENT_STOCK`.
F15 persists the normalized `bundle_choices` on the parent line and `bundle_component_ref {bundle_component_id, bundle_choice_group_id, allocation_weight}` on each child (F15 §5), so re-resolution is deterministic. F15 maps resolution errors to its line problems `BUNDLE_CHOICES_INVALID` / `BUNDLE_INCOMPLETE`.

#### 8.10.2 Price strategies

```
component_price(v, channel) = F15 step-1 base price for v (price list aware for the customer) — NOT catalogue-discounted
Σ = Σ_children component_price(child) × qty_per_bundle
bundle_unit_price:
   fixed_price        : vcl(bundle variant).price + Σ option_surcharges(selected) + Σ optional_price_deltas(deselected optional comps)
   sum_of_components  : Σ
   sum_minus_percent  : round_minor(Σ × (1 − discount_percent/100)) then price_rounding
   sum_minus_amount   : max(0, Σ − discount_amounts[channel]) then price_rounding
price_rounding: to_99 → floor(x) + 0.99 if ≥ 1 (never above x: if floor(x)+0.99 > x then floor(x)−0.01); to_95 analog; to_whole → floor(x)
listing price sync (price_managed): job bundle_price_sync on variant.price_changed of any component → recompute default-selection price per channel
   → F07 variant_channel_listing.price_amount (system actor) + compare_at = Σ (shows "You save X")
```
Margin (editor & API): `margin = bundle_price_net − Σ child cost × qty` (cost from `variant_channel_listing.cost_amount`, requires `products:read_cost`); warning when `< min_margin_percent`.

#### 8.10.3 Availability (F10 contract)

```
bundle_available_qty(bundle_variant, channel, selections?):
   for fixed comp c: avail_c = F10.available(c.variant, channel) ; q_c = floor(avail_c / c.quantity)
   for choice group g with given selections: per chosen option as fixed
   for choice group g without selections (listing): q_g = number of bundles purchasable if shopper picks best options =
        floor( Σ_{options o} min(avail_o, cap) / (min_choices × comp.quantity) )   with allow_duplicates; else requires ≥ min_choices options with avail ≥ comp.quantity
   return min over components (∞ ignored for untracked components)
is_in_stock = bundle_available_qty ≥ 1
```
Cached per (bundle variant, channel) 60 s; invalidated by `stock.updated` of any component (reverse index `bundle_component.component_variant_id`). F22 search and F07 storefront availability fields call this op for kind = bundle.

#### 8.10.4 Revenue & tax allocation

```
allocation_weights(def, children, channel):
   list_price   : w_i = component_price(child_i) × qty_i
   cost         : w_i = cost(child_i) × qty_i      (fallback list_price if any cost missing)
   manual_weight: w_i = comp.allocation_weight × qty_i
allocate parent final line total T (after F13 discounts) to children: a_i = round_half_up(T × w_i / Σw); remainder → largest w (01 §6.1)
child unit price (for display/refunds) = a_i / child.quantity (kept at 4 decimals; child line total = a_i exactly)
F12 computes tax per child with the child's tax class on a_i; parent tax = Σ child taxes (informational)
```
Example: Wedding set (sum − 10 %): suit 1 299, shirt 249, tie 149, pocket square 59 → Σ = 1 756, price = 1 580,40. Allocation (list_price): suit 1 169,10; shirt 224,10; tie 134,10; square 53,10 (Σ = 1 580,40). Tax at 23 % per child (all same class here).

#### 8.10.5 Fulfillment, returns, analytics

- Fulfillment (F18): children allocated & fulfilled; `ship_together` ⇒ F18 suggests one fulfillment containing all children; packing slip groups children under parent name when `show_components_on_documents`.
- Returns: BR-F11-24; refund per child = child line paid amount per unit × qty returned (+ proportional order discount allocations already on child lines).
- Analytics (F22): bundle revenue = Σ parent line totals; component revenue counted in component products' metrics with flag `via_bundle = true`; F11 metric **bundle take rate** = orders containing bundle product / orders containing any of its components (fixed bundles) — and for offers §8.12.

#### 8.10.6 Mix-and-match vs F13 mix-and-match offers

| Need | Use |
|---|---|
| "Any 3 shirts for 199 zł" with a dedicated landing product & configurator | Bundle product, `bundle_kind = mix_and_match`, `fixed_price` 199, choice group min=max=3, selector collection X |
| Same offer applied automatically when the shopper adds 3 shirts separately | F13 promotion `bundle` (single group quantity 3, `fixed_instance_price` 199) |
| Both | Both may coexist; F13 promotions exclude `product_kind = bundle` lines by default in this template to avoid double discounts |

#### 8.10.7 Dynamic bundle offers — creation from relations ("Create bundle offer" wizard)

```
wizard(anchor_product | anchor_category, relation_types = [complementary, accessory, frequently_bought_together]):
   step 1 Anchor group: product only | product's category (in_tree) | collection   → group A selector
   step 2 Partners: list active edges from anchor(s) grouped by target leaf category with counts & attach rates
          merchant picks: specific targets (→ selector product in [...]) or whole target categories (→ category in_tree)
          → group B (and optionally C…) selectors, each quantity 1, role both
   step 3 Reward: % off all items (default 5 %), % off partner items only (roles: A qualifier, B reward), fixed bundle price per channel,
          preview table: for top 5 anchor/partner combos (by co-purchase) shows items total, discount, new total, margin after discount
   step 4 Channels, schedule, limits, combinability (defaults: combines with catalogue = false to protect margin on sale items)
   step 5 Storefront: label ("Buy together and save 5 %"), placements to show (pdp_bundle_offer, cart_fbt)
   submit → F13 promotion.create(type=bundle, template_key=bundle_percent|bundle_fixed_price,
            metadata.created_from = { "module": "F11", "relation_ids": [...], "anchor": … }, activate per choice)
```

Storefront display ("Buy together and save 5 %"):
```
pdp_bundle_offer placement:
   offers = F13.promotion.offers_for_product(anchor)                     # live bundle/BXGY offers containing anchor
   for each offer: for each other group G: pick partner = top recommendation among products matching G
                     (prefer active complement edges from anchor; else bestsellers in G; respect filters/stock)
   preview = F13.promotion.preview_bundle(offer, [anchor default/selected variant, partner display variants])
   response item kind "bundle_offer": { promotion_id, label, items[], items_total, discount, total, savings_percent, ends_at }
add all: storefront calls F15 checkout.lines_add([...], recommendation_placement_id, metadata._rec {request_id}) → F13 matches the offer in cart (F13 §8.5)
```

### 8.11 Placements in practice

#### 8.11.1 Surface defaults

| Placement key | Surface/context | Relation types | Default strategy | Notes |
|---|---|---|---|---|
| `pdp_complete_the_look` | pdp / product | complementary, accessory | manual → rules → copurchase → ai_complements → bestsellers_in_complementary_categories (fallback) | 4–8 items, reasons on |
| `pdp_fbt` | pdp / product | frequently_bought_together, complementary | copurchase → manual → rules | 2–3 items with checkboxes + "Add all" and bundle offer preview |
| `pdp_similar` | pdp / product | alternative | manual → coview → ai_similarity → bestsellers_in_category | exclude complements |
| `pdp_upgrade` | pdp / product | upsell | manual → rules | 1–2 items with comparison |
| `pdp_bundle_offer` | pdp / product | — | promotion_offers | F13 offers |
| `add_to_cart_addons` | pdp / product | add_on, accessory | manual → rules | shown in add-to-cart modal |
| `cart_fbt` | cart / cart | frequently_bought_together, complementary, accessory, spare_part | copurchase → manual → rules → ai_complements | anchors weighted by line value |
| `cart_threshold_fillers` | cart / cart | complement-class | threshold_fillers | §8.11.3 |
| `checkout_addons` | checkout / cart | add_on | manual → rules | services, gift wrap; max 3 |
| `post_purchase_upsell` | post_purchase / order | complementary, accessory, upsell(variant) | manual → copurchase → rules | §8.11.4 |
| `email_post_purchase` | email / order | complementary, spare_part | copurchase → manual → buy_again | F19 helper |
| `email_abandoned_cart` | email / cart | complementary | manual → copurchase | |
| `account_reorder_parts` | account / customer | spare_part | buy_again | |
| `oos_alternatives` | pdp / product | alternative, replacement | manual → coview → ai_similarity | shown when anchor unavailable |

#### 8.11.2 F19 Liquid helper contract

```liquid
{% recommendations placement: "email_post_purchase", order: order.id, limit: 4 as recs %}
{% for item in recs.items %}
  <a href="{{ item.url | append: '?utm_source=email&rrq=' | append: recs.request_id }}">{{ item.name }} – {{ item.price | money }}</a>
  {% if item.reason_label %}<small>{{ item.reason_label }}</small>{% endif %}
{% endfor %}
```
F19 calls `recommendations.get` server-side at render time with `context` from the template variables (`product`, `cart`/checkout id, `order`, `customer`), channel & locale of the message; `request_id` embedded in links (`rrq` param) lets the storefront report clicks (`recommendation_clicked` with `request_id`). Email impressions are recorded at send time (event `impression`, `metadata.medium = email`) and opens are not counted as impressions.

#### 8.11.3 Cart-threshold nudges (`threshold_fillers` source)

```
threshold_fillers(cart, channel):
   gaps = F13 hints (kind subtotal_threshold|free_shipping_threshold from F15 checkout.discount_hints) sorted by missing ASC
   g = first gap; if none: return []
   target_min = g.missing_amount; target_max = g.missing_amount × cart_nudges.filler_price_slack
   cands = complement-class targets of cart anchors (relations_any) ∪ bestsellers_in_complementary_categories
   keep c with target_min ≤ price(c, display variant, after catalogue discount) ≤ target_max
   raw_score(c) = 0.6 × relation_score + 0.4 × (1 − |price − target_min| / target_min)
   return top cart_nudges.max_fillers with reason "Add {{missing}} for {{reward}}"
```
Response also returns `progress { kind, threshold, current, missing, reward_label }` so the storefront can render a progress bar.

#### 8.11.4 Post-purchase one-click upsell

```mermaid
sequenceDiagram
    participant SF as Storefront (thank-you page)
    participant F11
    participant F18 as F18 Orders
    participant F16 as F16 Payments
    participant F10 as F10 Inventory
    SF->>F11: post_purchase.get_offer(order_id, order_token)
    F11->>F11: eligibility (BR-F11-31), recommend(placement post_purchase_upsell, order)
    F11->>F10: reserve offer items (optional, TTL = window)
    F11->>F18: set fulfillment hold until expires_at
    F11-->>SF: offer {items, offer prices, expires_at}
    SF->>F11: post_purchase.accept(offer_id, selections)
    F11->>F11: re-check expiry, stock, price lock
    alt order editable & unfulfilled
        F11->>F18: order.edit(add lines, discount AppliedDiscount, origin post_purchase)
        F18->>F16: charge delta off-session (saved method)
    else
        F11->>F18: create linked order (original_order_id) from offer items
        F18->>F16: charge off-session
    end
    F16-->>F11: success / failure (SCA required, declined)
    F11->>F18: release fulfillment hold
    F11-->>SF: result (completed | failed + fallback checkout url)
```

Offer construction:
```
eligible(order): BR-F11-31; channel post_purchase.enabled; customer not opted out (metadata); order total ≥ min_order? (setting)
items = recommend(post_purchase_upsell, order).items[: post_purchase.max_items]
for item: offer_unit_price = round_minor(price × (1 − default_discount_percent/100)) (or placement-level discount; or F13 code-gated promotion price)
reserve: F10.reserve_for_reference(reference = ppo_id, variant, qty, ttl = window)   (proposed F10 op; else check at accept)
expires_at = now + window_minutes
```
Accept:
```
lock offer; if now ≥ expires_at → expired error
re-check stock (reservation or live) → out_of_stock failure
compute delta via F18 order edit preview (lines + F13 discount + F12 tax + F17 shipping delta (usually 0 when ships with original))
charge via F16 using order's payment method token (off-session) → success: F18 commit edit; status completed
failure authentication_required → status failed; return fallback { checkout_url } where F15 checkout is pre-filled with items and an auto-applied personal code for the offer price
```
F18 effects: order edit adds lines with `metadata.origin = post_purchase_offer`, `order_event` "post-purchase items added", invoice re-issue per F18 rules; linked order references original; analytics attribute revenue to placement `post_purchase_upsell` (event `offer_accepted` + `purchase` with `attribution = direct_add`).

#### 8.11.5 `post_purchase_offer.items` schema

```json
[ { "variant_id": "var_BELT_BROWN_95", "product_id": "prd_BELT", "quantity": 1,
    "unit_price": "199.00", "offer_unit_price": "159.20", "discount_percent": "20",
    "relation_id": "rel_…", "reason_label": "Completes the look", "reservation_id": "…" } ]
```

### 8.12 Tracking, attribution & metrics

#### 8.12.1 Event flow

| Event | Producer | How |
|---|---|---|
| `request` | F11 | server-side, sampled |
| `impression` | Storefront → F19 `events.track("recommendation_viewed", {request_id, placement, product_ids[], positions[]})` (batched, when ≥ 50 % of item visible ≥ 1 s) | F11 consumes F19 ingestion stream |
| `click` | Storefront → `recommendation_clicked` {request_id, product_id, position} | |
| `dismiss` | `recommendation_dismissed` | |
| `add_to_cart` | F15 `checkout.lines_add` with `added_from`, `recommendation_placement_id` (F15 line columns) and line metadata `_rec: { request_id, position, relation_id? }` → F19 `added_to_cart` | F11 consumes; `attribution = direct_add` if from the widget, else `click_through` if clicked in window |
| `purchase` | F11 consumes `order.created`: for each order line, find attribution (below) | |
| `offer_*` | F11 | post-purchase |

#### 8.12.2 Attribution model (last-touch)

```
attribute(order_line):
   subject = order.customer_id ?? visitor (via checkout → visitor link)
   if line.recommendation_placement_id present (F15/F18 line column; request id in metadata _rec) → direct_add
   else if ∃ click on line.product by subject within attribution.click_days before order → click_through (latest click)
   else if ∃ impression of line.product by subject within attribution.view_hours → view_through (latest impression)
   else none
   write purchase event with revenue = line total after discounts (net of tax in net channels; gross in gross channels, flagged)
   cancelled/refunded orders: negative purchase adjustment events on order.cancelled / order.refunded (line share)
```

#### 8.12.3 Metrics (per placement, A/B variant, source, relation type, product)

| Metric | Definition |
|---|---|
| CTR | clicks / impressions |
| Add-to-cart rate | add_to_carts (attributed) / impressions |
| Conversion rate | purchases (click_through + direct_add) / clicks |
| Recommendation revenue | Σ revenue of attributed purchases (click_through + direct_add); view-through reported separately |
| Revenue per 1 000 impressions (RPM) | revenue / impressions × 1 000 |
| **Attach rate** (product A, placement) | orders containing A **and** ≥ 1 product recommended for A (attributed) / orders containing A |
| Natural attach rate | orders with A and any of A's complement targets (attributed or not) / orders with A — measures relation quality independent of placement |
| **Bundle take rate** (offer) | orders where the F13 bundle offer applied / orders containing ≥ 1 item of any offer group (from F13 `order_discount` + order lines) |
| Fixed bundle take rate | orders with bundle product / orders with any of its components |
| **Upsell acceptance** | post-purchase: accepted / shown; PDP upgrade: upgrade-target purchases attributed / upgrade impressions |
| AOV lift | AOV of orders with ≥ 1 attributed reco line vs AOV of orders without (same period/channel); A/B: AOV per variant |
| Experiment significance | two-proportion z-test on primary metric per variant pair; dashboard shows p-value & minimum detectable effect; winner suggested at p < 0.05 and ≥ 1 000 impressions per variant |

### 8.13 Background jobs & scale limits

| Job | Trigger / schedule | Scope & limits | Target duration |
|---|---|---|---|
| `rule_materialization` | rule activate/edit (full), product changes (incremental, debounce 2 min), nightly 02:00 full (staggered) | ≤ 200 rules; ≤ 500 sources/batch; ≤ 2 M edges total | 100 k products × 1 rule ≤ 10 min |
| `copurchase_mining` | daily 03:00 incremental; weekly full | ≤ 5 M orders in window; baskets ≤ 50 items | ≤ 30 min for 1 M orders |
| `coview_mining` | daily | ≤ 50 M view events in window | ≤ 30 min |
| `embedding_refresh` | product change (debounce 10 min), model change (full, throttled) | provider rate limits; batch 100 | 100 k products ≤ 2 h (provider-bound) |
| `ai_complement_suggestion` | on product publish (if enabled), weekly for products with < 3 active complements, manual | budget-capped; ≤ 1 LLM call per product per 7 days | — |
| `ai_category_map` | manual | ≤ 500 leaf categories | — |
| `score_refresh` | nightly 04:00 | all edges; updates `score`, `performance_factor`, 30 d caches | ≤ 20 min for 5 M edges |
| `relation_pruning` | weekly | delete suggested edges older than 180 d without decision; delete edges whose target archived > 90 d | |
| `bundle_price_sync` | `variant.price_changed` of components, base price only (queued; the API job `merchandising.bundle_prices` runs the queue every minute) | bundles with `price_managed` | seconds |
| Recommendation cache warm | after score_refresh | top 1 000 products × PDP placements | |

Read-path performance: p95 ≤ 60 ms cached / ≤ 200 ms uncached for `recommendations.get` (≤ 3 anchors, ≤ 7 steps); per-request candidate cap 500; per-environment rate limit (storefront) 50 req/s burst 200 (plan-dependent).

---
## 9. API

Conventions per 01 §11. MCP tool names = op names with `_`.

### 9.1 Admin API

#### 9.1.1 Relations

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `relation.list` | filter `{ source_product_id, target_product_id, relation_type[], origin[], origin_detail[], status[], rule_id, source_category_id, target_category_id, channel_id, pinned, conflict: bool, min_score, created_from/to }` (a category includes its subcategories), sort `sort_order|score|created_at|performance_factor`, pagination | page of Relation (with source/target product summary and `conflicts[]`: `complement_and_alternative`, `substitute`, `inverse_rejected`) | `merchandising:read` | — | — |
| `relation.get` | `id` | Relation + evidence (`copurchase_stat` rows for the pair, rule, LLM reason, performance) | `merchandising:read` | — | `NOT_FOUND` |
| `relation.list_for_product` | `product_id`, `channel_id?`, `include_suggested`, `include_rejected`, `group_by_type: true` | `{ by_type: { complementary: [...], ... }, counts }` | `merchandising:read` | — | |
| `relation.create` | `{ source_product_id, source_variant_id?, target_product_id, target_variant_id?, relation_type, sort_order?, is_pinned?, channel_ids?, valid_from?, valid_until?, suggested_quantity?, reason_code?, create_inverse? }` | Relation (+ inverse) | `merchandising:write` | `merchandising.relation.created` | `INVALID` (BR-F11-02/05/06), `UNIQUE` (exists → `details.existing_id`), `PLAN_LIMIT_EXCEEDED` |
| `relation.bulk_create` | `items[] ≤ 100` (same shape) | per-item results | `merchandising:write` | per item | per item |
| `relation.update` | `id`, `expected_version`, `{ sort_order, is_pinned, target_variant_id, channel_ids, valid_*, suggested_quantity, reason_code, relation_type }` | Relation | `merchandising:write` | `merchandising.relation.updated` | `CONFLICT` |
| `relation.reorder` | `source_product_id`, `relation_type`, `ordered_ids[]` | ordered list | `merchandising:write` | `merchandising.relation.updated` (batched) | `INVALID` (ids not of this source/type) |
| `relation.delete` | `id`, `cascade_inverse = true` | `{ deleted | tombstoned }` | `merchandising:delete` | `merchandising.relation.deleted` | |
| `relation.approve` | `ids[] ≤ 500`, or a `relation.list` `filter` (up to 500 suggested relations per call) | results, `remaining` (still matching; call again while it falls) | `merchandising:write` | `merchandising.relation.updated` | `STATE_TRANSITION` (not suggested) |
| `relation.reject` | `ids[]`, `rejection_reason_code`, `note?`, `create_alternative?: bool` | results | `merchandising:write` | same | |
| `relation.review_stats` | — | `{ sources: [{ origin_detail, suggested, approved, rejected }], held_buckets }` | `merchandising:read` | — | |
| `merchandising_health.get` | — | `{ products, with_complements, without_relations, unrelated: [{ product, units_30d }], opportunities: [{ source_category, target_category, lift, orders, products, covered }], orders }` (§12.9) | `merchandising:read` | — | |
| `relation.unreject` | `ids[]` | results | `merchandising:write` | | |
| `relation.evidence` | `source_product_id`, `target_product_id` | `{ copurchase: {...}, coview: {...}, classification, rules_matching: [...], embedding_cosine, llm: {confidence, reason} }` | `merchandising:read` | — | |
| `relation.export` | filter | F23 export job | `merchandising:read` + `exports:run` | — | |
| `relation.import` | `asset_id`, mode | F23 import job | `merchandising:write` + `imports:run` | per row | |

#### 9.1.2 Rules & jobs

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `relation_rule.list` / `get` | filters `{status, relation_type, template_key}` | RelationRule (+ `edge_count`, last run) | `merchandising:read` | — | |
| `relation_rule.create` / `update` | §5.2 fields, `expected_version` | RelationRule | `merchandising:write` | `merchandising.relation_rule.created/updated` | `INVALID` (selector/condition validation with paths), `PLAN_LIMIT_EXCEEDED` |
| `relation_rule.delete` | `id`, `keep_edges_as_manual = false` | | `merchandising:delete` | `merchandising.relation_rule.deleted` | |
| `relation_rule.activate` / `pause` | `id`, `remove_edges?` | RelationRule + job run | `merchandising:write` | `…updated` | `STATE_TRANSITION` |
| `relation_rule.preview` | rule body (unsaved OK), `sample_source_product_ids[] ≤ 10` or `sample_size ≤ 10`, `channel_id` | `{ sources_matched, estimated_edges, samples: [{source, targets: [{product, match_score, conditions: [{kind, result}]}]}] }` | `merchandising:read` | — | `INVALID` |
| `relation_rule.run` | `id`, `scope?` | RelationRuleRun | `merchandising:write` | `merchandising.job.started` | `CONFLICT` (already running) |
| `merchandising_job.list` / `get` / `cancel` | filters `{job_type, status, rule_id}` | RelationRuleRun | `merchandising:read` / `merchandising:write` | | |
| `merchandising.copurchase.run` | `full: bool` | run | `merchandising:write` | | |
| `merchandising.copurchase.stats` | `product_id`, `signal`, `window_days`, `limit ≤ 100` | top pairs with support/confidence/lift/classification | `merchandising:read` | — | |
| `merchandising.embeddings.refresh` | `product_ids[]? | full` | run | `merchandising:ai` | | `AI_NOT_ENABLED` |
| `merchandising.suggest_complements` | `product_ids[] ≤ 500 | filter`, `max_per_product`, `relation_types[]` | run (async) | `merchandising:ai` | `merchandising.relation.suggested` (on completion, summary) | `AI_NOT_ENABLED`, `AI_BUDGET_EXHAUSTED` |
| `merchandising.generate_category_map` | `category_ids? | all` | run → draft rules | `merchandising:ai` | | |
| `merchandising.similar_products` | `product_id`, `k ≤ 50`, `same_category?` | `[ {product, cosine} ]` | `merchandising:read` | — | `EMBEDDING_MISSING` |

#### 9.1.3 Bundles

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `bundle.get` | `product_id` | `{ definition, choice_groups[], variants: [{variant_id, components[]}], computed: {prices per channel, availability per channel, margin per channel} }` | `products:read` (margin needs `products:read_cost`) | — | `NOT_FOUND`, `INVALID` (not a bundle) |
| `bundle.update_definition` | `product_id`, definition fields | definition | `products:write` | `bundle.updated` | `INVALID` |
| `bundle.set_components` | `bundle_variant_id`, `components[] {component_variant_id | choice_group_id, quantity, is_optional, default_selected, optional_price_deltas, allocation_weight, sort_order}` (replace) | components | `products:write` | `bundle.updated` | `BUNDLE_NESTING_NOT_ALLOWED`, `INVALID` (gift card component), `PLAN_LIMIT_EXCEEDED` (> 30) |
| `bundle.choice_group.create` / `update` / `delete` | §5.8 fields | group | `products:write` | `bundle.updated` | `DEPENDENCY` (referenced by components) |
| `bundle.price_preview` | `bundle_variant_id`, `selections`, `channel_id`, `customer_id?` | `{ unit_price, compare_at (Σ components), savings, allocation: [{variant_id, amount}], margin? }` | `products:read` | — | `BUNDLE_CHOICES_*` |
| `bundle.availability` | `bundle_variant_id`, `channel_id`, `selections?` | `{ available_quantity, limiting_component }` | `products:read` | — | |
| `bundle.resolve_line` *(internal, F15/F18)* | §8.10.1 | §8.10.1 | internal | — | §8.10.1 errors |
| `bundle.list_containing` | `variant_id` | bundles containing component | `products:read` | — | |
| `bundle.has_components` *(internal, F07 publish gate)* | `bundle_variant_ids[]` | `{ variant_id: bool }` | internal | — | |

#### 9.1.4 Placements, analytics, settings, post-purchase

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `placement.list` / `get` | filters `{surface, status}` | Placement | `merchandising:read` | — | |
| `placement.create` / `update` | §5.10 fields, translations | Placement | `merchandising:write` | `merchandising.placement.created` / `updated` | `UNIQUE` (key), `INVALID` (strategy schema, weights) |
| `placement.delete` | `id` | | `merchandising:delete` | | `DEPENDENCY` (referenced by F19 template versions — warning only; API returns empty for missing keys) |
| `placement.preview` | `placement_id` or unsaved body, `context` (product/cart lines/order/customer), `channel_id`, `locale`, `ab_variant?`, `explain: true` | recommendation response + per-item `explain: {signals per source, filters passed, diversity decisions, final score}` + `filtered_out: [{product, reason}]` | `merchandising:read` | — | |
| `placement.experiment_start` / `experiment_stop` / `experiment_promote_winner` (F11.8 names) | `id`, `winner?` | Placement | `merchandising:write` | `merchandising.placement.updated` | `STATE_TRANSITION`, `INVALID` (weights ≠ 100) |
| `merchandising.analytics` | `from`, `to`, `channel_id?`, `group_by: [placement, ab_variant, source, relation_type, product, day]`, metrics[] | rows §8.12.3 | `merchandising:read` + `analytics:read` | — | |
| `merchandising.product_insights` | `product_id`, period | attach rates per complement, top FBT, bundle take rates, upsell acceptance | `merchandising:read` | — | |
| `merchandising_settings.get` / `update` | patch | settings | `merchandising:read` / `merchandising:write` (+ `merchandising:ai` for `ai.*`) | `merchandising.settings.updated` | `INVALID` |
| `post_purchase_offer.list` / `get` | filters `{status, order_id, from, to}` | Offer | `merchandising:read` + `orders:read` | — | |

### 9.2 Storefront API

#### 9.2.1 `recommendations.get`

Input:
```json
{
  "placement": "pdp_complete_the_look",
  "channel": "pl",
  "locale": "pl-PL",
  "context": {
    "product_id": "prd_SUIT", "variant_id": "var_SUIT_NAVY_50",     // product context
    "checkout_id": null,                                               // cart context (uses lines of that checkout)
    "lines": null,                                                     // alternative cart context: [{variant_id, quantity}]
    "order_id": null, "order_token": null,                             // order context (post-purchase, account)
    "exclude_product_ids": []
  },
  "limit": 6,
  "visitor_id": "vis_…",                                               // optional; customer from access token
  "include": ["bundle_offers", "reasons", "comparison", "progress"]
}
```

Output:
```json
{
  "request_id": "rrq_6sV9dJ2kq1x0aB7mZ3nP4c",
  "placement": { "key": "pdp_complete_the_look", "title": "Skompletuj stylizację", "subtitle": null, "surface": "pdp" },
  "ab_variant": "A",
  "items": [
    {
      "position": 0,
      "kind": "product",
      "product": { "id": "prd_TIE_SILK", "name": "Krawat jedwabny", "slug": "krawat-jedwabny", "url_path": "/p/krawat-jedwabny",
                   "thumbnail": { "url": "https://…/thumb_300.webp", "alt": "…" }, "rating": { "average": 4.7, "count": 128 } },
      "variant": { "id": "var_TIE_SILK_BURGUNDY", "name": "Bordowy", "sku": "TIE-SLK-BRG",
                   "attributes": [ { "slug": "color", "value": "burgundy", "label": "Bordowy" } ] },
      "pricing": { "price": { "amount": "149.00", "currency": "PLN" }, "discounted_price": { "amount": "149.00", "currency": "PLN" },
                   "prior_price": null, "on_sale": false },
      "availability": { "in_stock": true, "available_quantity_hint": "many" },
      "relation": { "type": "complementary", "origin": "rule", "relation_id": "rel_…" },
      "reason": { "code": "color_match", "label": "Pasuje do granatowego garnituru" },
      "suggested_quantity": 1,
      "bundle_offer": {
        "promotion_id": "prm_SUIT_TIE", "label": "Kup razem, oszczędź 5 %",
        "items": [ { "variant_id": "var_SUIT_NAVY_50", "unit_price": "1299.00", "discounted_unit_price": "1234.05" },
                   { "variant_id": "var_TIE_SILK_BURGUNDY", "unit_price": "149.00", "discounted_unit_price": "141.55" } ],
        "items_total": { "amount": "1448.00", "currency": "PLN" },
        "discount": { "amount": "72.40", "currency": "PLN" },
        "total": { "amount": "1375.60", "currency": "PLN" },
        "ends_at": "2026-12-31T22:59:59Z"
      }
    }
  ],
  "bundle_offers": [],                      // kind=bundle_offer cards for pdp_bundle_offer placement (same shape as item.bundle_offer + "partner_items")
  "comparison": null,                       // upsell placements: { price_delta, attributes[], rating_delta }
  "progress": null,                         // threshold placements: { kind, threshold, current, missing, reward_label }
  "cache": { "hit": true, "ttl_seconds": 300 },
  "empty_reason": null                      // paused | insufficient_candidates | invalid_context
}
```
Errors: `PLACEMENT_NOT_FOUND`, `INVALID_CONTEXT` (missing required context for `context_type`), `RATE_LIMITED`. A paused placement returns `items: []`, `empty_reason: "paused"` (200).

Other storefront operations:

| Operation | Input | Output | Notes |
|---|---|---|---|
| `recommendations.get_batch` | `requests[] ≤ 5` | responses[] | one round trip for PDP with several placements |
| `bundle.configurator` | `product_id`, `channel`, `locale` | `{ definition (public fields), choice_groups: [{id, name, description, min, max, allow_duplicates, options: [{variant, price, surcharge, available}]}], fixed_components[], optional_components[] }` | bundle PDP |
| `bundle.price` | `bundle_variant_id`, `selections`, `channel` | `{ unit_price, compare_at, savings, available, errors[] }` | live price while configuring |
| `post_purchase.get_offer` | `order_id`, `order_token` | `{ offer_id, items[], expires_at, seconds_left, total_preview {subtotal, tax, shipping, total}, payment_method_summary {brand, last4} }` or `{ offer: null }` | creates offer lazily (status created → shown) |
| `post_purchase.accept` | `offer_id`, `order_token`, `items[] {variant_id, quantity}` (subset allowed), `idempotency_key` | `{ status: completed | failed, order (updated) | linked_order, failure_reason?, fallback_checkout_id? }` | `POST_PURCHASE_OFFER_EXPIRED`, `POST_PURCHASE_OUT_OF_STOCK`, `POST_PURCHASE_PAYMENT_FAILED`, `POST_PURCHASE_AUTH_REQUIRED` |
| `post_purchase.decline` | `offer_id`, `order_token` | `{ status: declined }` | |
| Event tracking | via F19 `events.track` (`recommendation_viewed`, `recommendation_clicked`, `recommendation_dismissed`) | — | request_id required for attribution |

#### 9.2.2 `storefront_bundle.get`

`GET /bundle/{id}` (Storefront, channel-scoped, publishable key). `id` is the bundle product id or slug, as in F07 `storefront_product.get`; `channel` and `locale` as there. A product that is not visible in the channel is `NOT_FOUND`; a visible product that is not a bundle is `INVALID` (`not_a_bundle`).

Output: `product_id`, `bundle_kind`, `price_strategy`, and per bundle variant:
- `price`: the default selection's `unit_price`, `compare_at` (Σ components), `savings` and `currency` in the channel (§8.10.2); null when a component has no price there;
- `components`: fixed and optional components in order, each with `quantity`, `is_optional`, `default_selected`, the component `product` (`id`, `name`, `slug`, first image) and `variant` (`id`, `name`, `unit_price`, `purchasable`) as F07 shows them in the channel and locale; `product` is null when the component is not visible in the channel;
- `choice_groups`: `id`, `name`, `min_choices`, `max_choices` and the `options` (variant id, product and variant name, unit price) that are visible in the channel.

Availability is the bundle variant's own (`storefront_product.get`, derived by F10 from the components, §8.10.3). The cart explosion and `bundle_choices` are the F15 hook (F11.14, F15 build notes).

#### 9.2.3 `storefront_bundle.price`

`POST /bundle/{id}/price` (Storefront, channel-scoped, publishable key), for the storefront configurator: the price of one bundle variant for the shopper's choices, so the add-to-cart button shows what the cart will charge. Input: `id` (product id or slug, as §9.2.2), `variant_id` (optional, the product's first visible variant otherwise), `selections` (the §8.10.1 list that `lines_add` takes as `bundle_choices`; empty = the default selection), `channel`, `locale`. Output: `currency`, `unit_price`, `compare_at`, `savings` as `price` in §9.2.2 (null amounts when a component has no price in the channel). Errors as `storefront_bundle.get`, plus `BUNDLE_CHOICES_REQUIRED` / `BUNDLE_CHOICES_INVALID` (422, field `selections`). The price is the listing-based price of §8.10.2, the one F15 step 1 uses for a line with choices.

### 9.3 MCP specifics

Composite agentic tools:
- `merchandising_suggest_complements` — `{ product_filter | product_ids, auto_approve_min_confidence? }` → starts AI job, returns run id + summary when finished (long-running tool with progress notifications).
- `merchandising_explain_recommendations` — `{ placement, context }` → `placement.preview` with `explain` rendered as text ("Tie X ranked #1: rule 'Suits complete-the-look' (match 0.8), co-purchase lift 3.3 …").
- `merchandising_create_bundle_offer_from_relations` — wizard §8.10.7 in one call (returns draft promotion for confirmation; activation via `promotion_activate`).
- `merchandising_review_inbox` — paginated suggestions with evidence for agent-assisted review; approve/reject via `relation_approve`/`relation_reject` (`destructiveHint` on reject).

### 9.4 Sync extension points (F04)

| Name | When | Request | Response | Timeout / fallback |
|---|---|---|---|---|
| `recommendations.external_strategy` | Placement step `source = external_app` | `{ placement_key, anchors, channel, locale, customer_ref (hashed), limit }` | `[ { product_id, variant_id?, score 0–1, reason_code? } ]` (ids validated, filters still applied) | 300 ms; fail-open (step skipped, `explain` notes `EXTERNAL_TIMEOUT`) |
| `merchandising.embedding_provider` | Embedding refresh when env uses app-provided embeddings | `{ items: [{product_id, text}] }` | `{ vectors: [{product_id, vector}] , model }` | 30 s per batch; retry with backoff |

---

## 10. Events

### 10.1 Emitted

| Event | Trigger | Payload notes |
|---|---|---|
| `merchandising.relation.created` / `updated` / `deleted` | relation CRUD (manual & automated; automated jobs emit **batched** summary events instead of per-edge when > 100 edges change: `merchandising.relations.bulk_changed {job_run_id, created, updated, removed, product_ids (≤ 1000)}`) | Relation snapshot |
| `merchandising.relation.suggested` | AI/algorithm job finished with new suggestions | `{ job_run_id, count, product_ids (≤ 1000) }` → staff notification "40 new suggestions" |
| `merchandising.relation_rule.created` / `updated` / `deleted` | | rule |
| `merchandising.job.started` / `completed` / `failed` | job runs | `{ job_run_id, job_type, stats, cost }` |
| `bundle.updated` | definition, components or choice groups changed | `{ product_id, variant_ids, changes }` — F22 reindex, F07 cache |
| `bundle.availability_changed` | derived availability crosses 0 ↔ >0 per channel | `{ bundle_variant_id, channel_id, available }` — mirrors `variant.out_of_stock/back_in_stock` semantics for bundles (F19 back-in-stock) |
| `merchandising.placement.created` | placement created (F11.8) | placement |
| `merchandising.placement.updated` | placement CRUD / experiment state | placement |
| `merchandising.placement.deleted` | placement deleted (F11.8) | placement |
| `merchandising.post_purchase_offer.created` / `accepted` / `declined` / `expired` / `failed` / `completed` | offer lifecycle | offer snapshot (order id, items, amounts) |
| `merchandising.settings.updated` | settings change | changes |

### 10.2 Consumed

| Event | Action |
|---|---|
| `product.created/updated/deleted`, `product.published/unpublished` (F07) | incremental rule materialization; embedding refresh; cache invalidation; delete cascades handled by FK |
| `variant.created/updated/deleted`, `variant.price_changed` (F07) | bundle price sync; rule `price_ratio` re-eval (nightly); cache invalidation |
| `stock.updated`, `variant.out_of_stock/back_in_stock` (F10) | bundle availability recompute; recommendation cache invalidation for affected targets |
| `category.updated` (tree moves), `collection.*`, attribute value changes (F06/F08) | re-materialize rules referencing them |
| `order.created` (F18) | purchase attribution; co-purchase incremental counts |
| `order.cancelled`, `order.refunded`, `order.return.completed` (F18) | negative attribution adjustments; co-purchase basket correction |
| `checkout.completed` (F15) | close open recommendation sessions (attribution helper) |
| `product_viewed`, `added_to_cart`, `recommendation_viewed/clicked/dismissed` (F19 ingestion) | `recommendation_event`, co-view sessions |
| `promotion.started/ended/updated` (F13) | invalidate bundle-offer previews in caches |
| `payment.transaction.charged/failed` (F16) for post-purchase charges | offer completion/failure |

---

## 11. Permissions

| Code | Description | Default roles |
|---|---|---|
| `merchandising:read` | View relations, rules, jobs, placements, analytics, suggestions | Store admin, Catalog manager, Marketing manager, Read-only |
| `merchandising:write` | Create/edit relations, approve/reject suggestions, rules, placements, experiments, settings | Store admin, Catalog manager, Marketing manager |
| `merchandising:delete` | Delete relations, rules, placements | Store admin, Catalog manager |
| `merchandising:ai` | Run AI jobs (embeddings, suggestions, category maps), change AI settings (incurs cost) | Store admin |
| `products:write` (F07) | Bundle definitions, components, choice groups | Catalog manager, Store admin |
| `products:read_cost` (F07) | See bundle/recommendation margins | Store admin |

Creating a bundle offer via the wizard additionally requires `discounts:write` (+ `discounts:publish` to activate) from F13.

---

## 12. Dashboard UI

Navigation: **Catalog → Products → product detail → "Related products" card** and **"Bundle" tab** (bundle products); **Marketing → Merchandising** → *Overview*, *Suggestions inbox*, *Relation rules*, *Placements*, *Analytics*, *Settings*.

### 12.1 Product page — "Related products" card

Location: product detail page, right column under Organization (collapsible), also full-width tab "Related" for products with > 10 relations.

- Header: "Related products" + counts by type + buttons **Add**, **Suggest with AI** (if enabled; runs `merchandising_suggest_complements` for this product, shows spinner, results appear as suggested), ⋯ (*Import*, *View evidence*, *Preview placements*).
- Body grouped by relation type sections (order: Complementary, Frequently bought together, Accessories, Add-ons, Spare parts, Upsell, Alternatives, Replacement, Cross-sell); each section collapsible with count.
- Each row: drag handle (manual ordering; drag disabled for automated unless pinned), thumbnail, product name (link) + target variant chip (e.g. "Burgundy"), price per selected channel, stock badge (In stock / Low / Out), origin badge (Manual / Rule: *name* / Co-purchase lift 3.3 / AI 0.82 / Inverse), score bar, performance mini-stat (CTR, attach 30 d), pin toggle, channel chips (if restricted), validity dates (if set), ⋯ menu (*Change type*, *Choose variant*, *Set channels*, *Set validity*, *Convert to manual*, *Remove* — automated rows show "Remove & don't suggest again").
- **Suggested** sub-list per section (amber background): rows with reason text ("AI: Silk tie in burgundy harmonizes with the navy suit; same 'business' occasion") and **Approve** ✓ / **Reject** ✗ (reject opens reason popover with reason codes), plus "Approve all in section".
- **Add modal**: product/variant search (thumbnail, SKU, category, price, stock), multi-select; relation type select (default Complementary); "Create the reverse link too" checkbox (checked for symmetric types, disabled for directional types with tooltip); target variant selector per product (optional); channels multi-select; validity range; **Add**. Validation messages: "A product can't be related to itself", "Already related as Complementary", "Frequently bought together is computed automatically — use Complementary and pin it".
- Empty state: "No related products yet" + three buttons: *Add manually*, *Create a rule for this category*, *Suggest with AI* (+ tip: "Complements are items customers buy *together with* this product, like a tie for a suit").
- Conflict banner if conflicts (§8.7.3) exist for this product.

### 12.2 Bundle tab (product type kind = bundle)

- **Definition** card: Bundle kind (Fixed / Mix & match), Price strategy (radio with formula explanation: *Fixed price*, *Sum of items*, *Sum minus %*, *Sum minus amount*), discount % or per-channel amounts table, price rounding select, allocation method select (with tooltip), return policy radio, ship together toggle, show components on documents toggle, allow promotions toggle, min margin %.
- **Components** editor per bundle variant (variant switcher tabs if multiple variants): table rows: drag handle, component (variant picker with thumbnail/SKU, or choice group chip), quantity stepper, optional toggle (+ default selected, + price delta per channel for fixed price), allocation weight (manual method), remove. "Add component", "Add choice group".
- **Choice groups** panel: list of groups with name [T], option source (explicit variants / all variants of product / selector builder with live "312 options"), min/max choices, allow duplicates, surcharges table (premium options).
- **Live summary** (sticky right): per channel: components total (Σ list prices), bundle price, savings % vs components, cost (if permission), margin % with color (red under min), availability (available bundles, limiting component link), warnings (component not published in channel X, component out of stock, price managed note).
- Validation: "Add at least one component", "Bundles can't contain other bundles", "Gift cards can't be bundle components", "Choose an amount for each channel", "Max choices must be ≥ min choices".

### 12.3 Suggestions inbox

- Tabs: *All suggestions*, *AI*, *Co-purchase*, *Co-view (alternatives)*, *Rules (review mode)*, *Conflicts*, *Underperforming*.
- Table columns: Source product (thumb + name), → , Target (thumb + name + variant), Type (editable select), Origin & confidence (badge + bar), Evidence (lift / orders / cosine; hover card with full evidence), Reason (truncated, expandable), Created, Actions (Approve, Reject, Change type).
- Grouping toggle: by source product (accordion with all its suggestions) — default for AI.
- Filters: origin, type, confidence ≥, source category, target category, created date, channel.
- Bulk actions: Approve selected, Reject selected (reason modal), Change type, Approve all ≥ confidence X (with count preview).
- Keyboard: `a` approve, `r` reject, `j/k` move, `space` select, `e` evidence.
- Header insights: approval rate by origin, current adaptive thresholds, AI budget used this month (progress), "Enable auto-approve for buckets with > 90 % approval" prompts.
- Empty state: "No suggestions to review" + buttons "Run AI suggestions", "Recompute co-purchase".

### 12.4 Relation rules

List: Name, Template, Type, Status, Sources matched, Edges, Output status (Active/Suggested), Last run (status, time, duration), Priority. Filters: status, type, template. Bulk: Activate, Pause, Run now, Delete. Row actions: Edit, Duplicate, Run, View edges, View runs.

Builder (page):
1. **Template picker**: *Create rule* opens a dialog with the §8.3.1 templates; the picked one opens the builder filled in (`/merchandising/rules/new?template=…`). "AI-proposed category map" comes with F11.11.
2. **Category map editor** (for `category_map`): matrix grid — rows = source categories (tree picker to add), columns = target categories; each cell has a relation type select (Complementary / Accessory / Add-on / Spare part / —) and a max; "AI propose map" button fills cells as dashed suggestions to accept.
3. **Selectors**: Source products & Target products condition builders (shared F13 predicate builder component with live counts).
4. **Matching conditions**: list of condition cards by kind with editors: attribute pickers; compatibility map editor (two-column table source value → target values multi-select with color swatches); size compatibility table editor; price ratio slider (range); required toggle; weight slider (weighted mode).
5. **Ranking**: ordered list of ranking keys (drag), direction.
6. **Output**: relation type, max per source, max per category, target variant strategy (+ attributes), per-variant sources toggle, bidirectional, output status (Active / Send to inbox), channels, reason code.
7. **Preview** panel: pick sample source products (or random 5) → shows targets with match score and per-condition ✓/✗; estimated total edges.
Header: Save draft, Activate (confirmation shows estimated edges & job duration), Run now.

### 12.5 Bundle offer wizard ("Create bundle offer from relations")

Entry points: product Related card ⋯ "Create bundle offer", Merchandising overview, F13 promotion builder "Create from product relations".
Steps (stepper modal, full screen):
1. *Anchor*: this product / its category / a collection (radio) with match count.
2. *Partners*: list of related target categories/products with evidence (attach rate, lift, count); checkboxes; "Use whole category" vs "Only these products"; add group button (up to 4 groups total).
3. *Reward*: preset buttons (5 % off all, 10 % off all, 20 % off partner item, fixed bundle price); per-channel values; **preview table**: top 5 combinations with items total, discount, total, margin after discount (cost permission), warnings for negative/low margin.
4. *Schedule & limits*: channels, start/end, max per order, budget, combinability (defaults protecting sale items).
5. *Storefront*: label [T], placements to show (checkboxes), preview of PDP widget mock.
6. *Review*: summary + "Save as draft" / "Activate" (requires F13 permissions) → link to F13 promotion.

### 12.6 Placements

List: Key, Name, Surface, Status, Strategy summary (chain chips), Max items, Experiment (status + variants), CTR / attach rate 30 d, Revenue 30 d. Actions: Edit, Duplicate, Pause, Preview.

Editor:
- **General**: key (immutable after creation, with copy button & code snippet for storefront/Liquid), name, title [T], subtitle [T], surface, context type, channels, status, min/max items, cache TTL.
- **Strategy chain**: ordered cards (drag to reorder) per source with weight slider, max, params (window, thresholds), "fallback only" toggle, relation types chips; mode radio (Blend / Fill in order); boosts editor (condition builder + boost value); personalization toggles.
- **Filters**: in-stock mode, backorder, exclude in cart / anchor / purchased within N days, price band slider (ratio), absolute price per currency, margin floor %, include/exclude selectors, product kinds, min rating.
- **Diversity**: max per category, max per brand.
- **Display**: bundle offers, reasons, comparison (upsell), progress (threshold).
- **Experiment**: variants table (key, label, weight, overrides via "Edit strategy for variant"), primary metric, start/stop, results panel (per variant: impressions, CTR, add-to-cart rate, attach rate, revenue/1000 impr., p-value, winner badge), "Promote winner".
- **Preview** (right pane): context picker — product search (PDP), sample cart builder (cart), order number (post-purchase), customer (customer) — channel & locale; renders a storefront-like card grid with reason labels, bundle offer box; toggle **Explain** shows per item signals, score and filtered-out list with reasons.

### 12.7 Merchandising analytics

- KPI tiles: Recommendation revenue, share of total revenue, CTR, add-to-cart rate, attach rate (avg), bundle take rate, upsell acceptance, post-purchase revenue.
- Charts: revenue by placement (stacked area), CTR by source, attach rate trend.
- Tables: placements performance; top relations (source → target with impressions, CTR, attach, revenue, performance factor); top bundles (fixed: units, revenue, take rate; offers: applications, discount cost, take rate); A/B experiments summary; post-purchase funnel (eligible → shown → accepted → completed, failure reasons breakdown).
- Product-level insights drawer (from product page): "Customers who buy this also buy" (co-purchase top 10 with lift), natural attach rates per complement, recommendations performance.
- Filters: period, channel, placement, source, relation type; export CSV.

### 12.8 Merchandising settings

Sections: *Relation types* (enable/disable, symmetric default, inverse type & factor, storefront labels per locale), *Reason labels* (per reason code × locale table with placeholder chips), *Blend weights* (sliders), *Co-purchase* (window, half-life, thresholds, basket cap, auto status, schedule, "Recompute now"), *Co-view*, *AI* (enable toggle with cost notice, provider connection select (F24), models, min confidence, auto-approve, budget, run on publish; data-sharing notice: "Only catalog data is sent"), *Feedback* (adaptive thresholds), *Attribution* (click days, view hours), *Post-purchase upsell* (enable, window, max items, discount %, accept mode, reserve inventory; prerequisite checklist: saved payment methods enabled in F16, order edits allowed F18), *Cart nudges*.

### 12.9 Overview page

Health checklist: % of active products with ≥ 3 complements; products with zero relations (list, top sellers first) with quick actions; inbox count; last job runs with status; AI budget; experiments running; top opportunities ("Suits have 4.2× lift with Shirts but only 12 % have a Shirt relation — create rule").

---

## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E1 | Target product unpublished/out of stock | Edge kept; filtered at read; PDP card shows "hidden on storefront: out of stock" |
| E2 | Source product deleted | Edges cascade-deleted; bundle components referencing it: `ON DELETE RESTRICT` blocks deletion of a component variant (`DEPENDENCY` listing bundles) |
| E3 | Rule produces > max edges for very broad selectors | Truncated by `max_targets_per_source`; run stats `truncated_sources` |
| E4 | Two rules produce same edge with different reasons | Higher `priority` rule owns reason & `rule_id`; both scores merged (max) |
| E5 | Manual edit of a rule edge | Converted to manual (BR-F11-12); rule no longer deletes it |
| E6 | Co-purchase of variants of the same product (bought 2 sizes) | Product-level dedupe ⇒ not a pair; size bracketing handled by F18 returns analytics |
| E7 | New product with no history (cold start) | Rules + category-level co-purchase + AI; strategy chain falls back to bestsellers in complementary categories |
| E8 | Very small store (< 500 orders) | Co-purchase thresholds rarely pass; dashboard shows "Not enough data for co-purchase — use rules/AI" |
| E9 | LLM returns unknown ids or malformed JSON | Dropped/retried once with repair prompt; failure logged in run; no partial garbage edges |
| E10 | AI provider down / budget exhausted | Job `failed` with code; placements unaffected (use existing edges) |
| E11 | Embedding model change | All embeddings `stale`; similarity source uses old vectors until refreshed (model-tagged; mixing models prevented) |
| E12 | Bundle component price change | `bundle_price_sync` updates managed price; carts re-price on next mutation (`price_hash` change) |
| E13 | Bundle component out of stock | Bundle unavailable (`bundle.availability_changed`); checkout line problem `BUNDLE_INSUFFICIENT_STOCK` |
| E14 | Bundle definition changed while in cart | Existing children kept until line mutation (BR-F11-25); at `complete`, F15 re-resolves: if components changed → `CHECKOUT_LINE_CHANGED` problem requiring confirmation |
| E15 | Return of one component in `whole_bundle_only` bundle | F18 rejects `BUNDLE_RETURN_INCOMPLETE` (staff override with `returns:write` + reason) |
| E16 | Bundle line discounted by F13 order promotion | Allocated to parent then to children (BR-F11-22) |
| E17 | Post-purchase accept twice (double click) | Idempotency key; second returns first result |
| E18 | Post-purchase off-session charge requires 3DS | `failed: authentication_required` + fallback checkout with code-gated price |
| E19 | Original order cancelled during offer window | Offer → `expired` immediately; reservations released |
| E20 | Offer accepted but order fulfilled meanwhile (hold not supported by warehouse integration) | Linked order mode instead of edit |
| E21 | A/B weights changed mid-experiment | Allowed only when stopped; otherwise `STATE_TRANSITION` |
| E22 | Placement key referenced by email template deleted | Helper returns empty list; F19 template lint warns |
| E23 | Recommendation for anonymous visitor without visitor id | Non-personalized response (cacheable); attribution only via request_id metadata on add-to-cart |
| E24 | Cart context with 200 lines | Anchors limited to top 10 lines by value |
| E25 | Same product recommended by several anchors | Single item, aggregated signals (§8.8.1) |
| E26 | Channel restricted staff | See relations for products in their channels; edits limited to edges whose `channel_ids` ⊆ their channels or empty (empty requires all-channel access) |
| E27 | Environment clone | Relations, rules, placements, bundles, settings cloned; stats, events, embeddings, offers not cloned (embeddings recomputed lazily) |
| E28 | GDPR erasure | `recommendation_event.customer_id` nulled, visitor link removed; offers anonymized |

---

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Read latency | `recommendations.get` p95 ≤ 60 ms (cache hit) / ≤ 200 ms (miss); `get_batch` ≤ 250 ms; bundle availability ≤ 20 ms cached |
| Throughput | 1 000 recommendation requests/s per region (horizontal); event ingestion 5 000 events/s |
| Caching | Response cache per (placement version, variant, anchors, channel, locale) with TTL; invalidated by relation/placement/stock/promotion events affecting the anchor or items |
| Limits | §5 limits; placements ≤ 100 per env; strategy steps ≤ 10; rules ≤ 200; manual relations ≤ 100 per source/type; bundles ≤ 30 components, ≤ 20 choice groups, ≤ 500 options per group |
| AI cost control | Monthly budget enforced per env; usage recorded to F03 usage meter (`ai_tokens`); per-product suggestion frequency cap |
| Privacy | AI prompts contain catalogue data only; no customer PII leaves the platform; recommendation events follow F19 consent (no behavioural tracking without analytics consent; non-personalized recommendations still served) |
| Determinism | §BR-F11-28 |
| Retention | `recommendation_event` 13 months; daily stats 25 months; job runs 90 days; rejected tombstones kept until product deleted |
| Observability | Metrics: latency per placement, cache hit rate, empty-response rate, job durations, AI cost, suggestion approval rate |
| Accessibility (dashboard) | Drag-and-drop ordering has keyboard alternative (move up/down buttons) |

---

## 15. Acceptance criteria

- **AC-F11-01** Given a manual `complementary` relation Suit → Tie created with default options, then an inverse Tie → Suit edge exists with `origin_detail = inverse`, both linked via `inverse_relation_id`.
- **AC-F11-02** Given an `upsell` relation created manually, then no inverse is created.
- **AC-F11-03** Given an attempt to create `frequently_bought_together` manually, then `INVALID` with a hint to use `complementary`.
- **AC-F11-04** Given the "Suits complete-the-look" rule (§8.3.1) active, when a new navy suit is published, then within 5 minutes it has ≤ 12 complementary edges to ties/shirts/belts/shoes with ≤ 3 per category, tie edges prefer burgundy/silver/navy variants, and `reason_code = completes_the_look`.
- **AC-F11-05** Given a rule edge later edited manually (sort order), when the rule re-runs and no longer produces it, then the edge remains (now `origin = manual`).
- **AC-F11-06** Given an automated edge removed in the UI, then it becomes `rejected` and the next co-purchase run does not recreate it.
- **AC-F11-07** Given 10 000 baskets where Suit appears in 400, Tie in 900, both in 120 (no decay), then `copurchase_stat` Suit→Tie has confidence 0.30, lift ≈ 3.33 and an FBT edge is created with score ≈ 0.52.
- **AC-F11-08** Given two suits in the same leaf category with high co-view and near-zero co-purchase, then they are classified `substitute` and only an `alternative` suggestion is produced — never a complement edge.
- **AC-F11-09** Given AI enabled and a suit with 40 candidates, when the LLM returns an id not in the candidate list, then it is discarded; valid items with confidence ≥ threshold appear as `suggested` with reason text.
- **AC-F11-10** Given 30 rejections out of 40 LLM decisions for (llm, complementary, Suits, Socks), then that bucket's min confidence increases by 0.05.
- **AC-F11-11** Given placement `pdp_complete_the_look` with a pinned manual tie and other candidates, then the pinned tie is at position 0 regardless of score.
- **AC-F11-12** Given filters `exclude_in_cart` and a cart containing the tie, when `recommendations.get` with cart context runs, then the tie is not returned.
- **AC-F11-13** Given `max_per_category = 2` and 5 high-scoring ties, then at most 2 ties appear unless fewer than `max_items` candidates remain in other categories.
- **AC-F11-14** Given an A/B experiment 50/50, then the same visitor always receives the same variant, and variant share across 10 000 visitors is 50 % ± 2 %.
- **AC-F11-15** Given a live F13 bundle offer Suit + Tie 5 %, when `recommendations.get(pdp_bundle_offer, suit)` is called, then a bundle offer card with items total 1 448,00, discount 72,40, total 1 375,60 PLN is returned, and adding both to cart yields the same discount in checkout.
- **AC-F11-16** Given the bundle offer wizard completed with "5 % off all" for anchor category Suits and partner category Ties, then an F13 promotion `type = bundle` with two groups (role both) is created with `metadata.created_from.module = "F11"`.
- **AC-F11-17** Given a fixed bundle (sum − 10 %) of suit 1 299, shirt 249, tie 149, square 59, then its managed listing price is 1 580,40 and allocation to children is 1 169,10 / 224,10 / 134,10 / 53,10.
- **AC-F11-18** Given a bundle line added to checkout with quantity 2, then F15 holds 1 parent and 4 child lines with quantities 2 each, stock reservations on children, and order totals equal Σ children.
- **AC-F11-19** Given a component with 3 units available and quantity 2 per bundle, then bundle availability is 1; when stock drops to 1, `bundle.availability_changed` (available=false) is emitted.
- **AC-F11-20** Given `return_policy = whole_bundle_only`, when a return request includes only the tie of a bundle unit, then F18 rejects it with `BUNDLE_RETURN_INCOMPLETE`.
- **AC-F11-21** Given a mix-and-match bundle "any 3 shirts for 399", when selections contain 2 shirts, then `BUNDLE_CHOICES_INVALID`.
- **AC-F11-22** Given cart subtotal 170 PLN and free shipping at 200 PLN, then `cart_threshold_fillers` returns complements priced 30–45 PLN with `progress.missing = 30.00`.
- **AC-F11-23** Given a paid order with a saved off-session payment method and post-purchase enabled, when the shopper accepts the offer within the window, then the order gains the line(s) with `origin = post_purchase_offer`, a new charge transaction exists for the delta, and the offer is `completed`.
- **AC-F11-24** Given an accept after `expires_at`, then `POST_PURCHASE_OFFER_EXPIRED` and no charge occurs.
- **AC-F11-25** Given the off-session charge returns authentication required, then the offer is `failed`, and the response contains a fallback checkout id prefilled with the offer items at the offer price.
- **AC-F11-26** Given a click on a recommended product and a purchase of it 3 days later (click window 7 days), then a `purchase` event with `attribution = click_through` and revenue equal to the line total after discounts is recorded.
- **AC-F11-27** Given an add-to-cart from the widget (line `recommendation_placement_id` + metadata `_rec.request_id`), then the purchase is attributed `direct_add` to that placement and request.
- **AC-F11-28** Given `placement.preview` with `explain = true`, then each returned item lists its per-source signals and final score, and `filtered_out` lists removed candidates with reasons (e.g. `out_of_stock`, `in_cart`, `price_band`).
- **AC-F11-29** Given the F19 Liquid helper with placement `email_post_purchase`, then the email contains ≤ limit items, each link carries the `rrq` request id, and an `impression` event with `medium = email` is recorded per item.
- **AC-F11-30** Given identical inputs and catalogue state, then two `recommendations.get` calls return identical item order (determinism).

---

## 16. Build slices

| Slice | Scope | Depends on | Done when |
|---|---|---|---|
| **F11.1** Data model & settings | All F11 tables (§5) migrations, settings defaults, seeded placements | F07, F08, F13.1 (predicate lib types) | Migrations, repos, seeds |
| **F11.2** Manual relations API | relation CRUD, inverse logic, reorder, approve/reject/tombstones, list_for_product, import/export (F23 adapters), events | F11.1 | AC-F11-01–03, 06 |
| **F11.3** Related products UI | Product page card, add modal, drag ordering, suggestions sub-list | F11.2, F25 | UI e2e |
| **F11.4** Rules engine | rule CRUD, templates, match conditions, materialization (full + incremental), preview, job runs | F11.2, F13.2 (predicate compiler) | AC-F11-04, 05 |
| **F11.5** Rules UI | rules list/builder incl. category map matrix, condition editors, preview | F11.4 | UI e2e |
| **F11.6** Co-purchase & co-view mining | basket building, decayed counts, stats, classification, FBT/alternative edges, category level | F11.2, F18 orders, F19 tracked events | AC-F11-07, 08 |
| **F11.7** Recommendation read path | `recommendations.get/get_batch`, strategy chain, scoring, filters, diversity, variant choice, reason labels, caching, determinism, `placement.preview` explain | F11.2, F10 availability, F07 pricing | AC-F11-11–13, 28, 30 |
| **F11.8** Placements admin & A/B | placement CRUD, translations, experiments, assignment, UI editor with preview | F11.7 | AC-F11-14 |
| **F11.9** Tracking & attribution | F19 event consumption, `recommendation_event`, attribution on orders, daily stats, performance_factor, analytics API & dashboard | F11.7, F19 ingestion, F18 events | AC-F11-26, 27 |
| **F11.10** AI: embeddings & similarity | embedding refresh, ANN similarity source, alternatives suggestions | F11.2, F24 AI connector (or platform default) | similar_products works |
| **F11.11** AI: LLM complements & category map | candidate generation, prompt, guardrails, budget, suggestions, category map drafts | F11.10, F11.4 | AC-F11-09 |
| **F11.12** Suggestions inbox & feedback loop | inbox UI, bulk ops, conflicts, adaptive thresholds, few-shot memory | F11.6, F11.11 | AC-F11-10 |
| **F11.13** Bundles core | bundle definition/components/choice groups APIs, resolve_line, price strategies, managed price sync, availability, allocation weights | F07, F10, F11.1 | AC-F11-17, 19, 21 |
| **F11.14** Bundle checkout/order integration | Storefront bundle read (§9.2.2, built first), F15 explosion contract, F18 fulfillment/returns policy hooks, bundle UI tab, storefront configurator ops | F11.13, F15, F18 | AC-F11-18, 20 |
| **F11.15** Bundle offers UX | `pdp_bundle_offer` source (F13 offers_for_product + preview), wizard UI/API, MCP composite | F11.7, F13.6, F13.4 | AC-F11-15, 16 |
| **F11.16** Cart nudges & upsell flavors | threshold_fillers, progress, upgrade comparison, add-on attachment metadata, buy_again | F11.7, F13.11 hints, F17 | AC-F11-22 |
| **F11.17** Post-purchase one-click upsell | offers, storefront ops, reservations, F18 edit/linked order, F16 off-session charge, fallback | F11.7, F16, F18, F10 | AC-F11-23–25 |
| **F11.18** Email helper & overview page | Liquid helper data source for F19, overview health page, settings UI | F11.7, F19 | AC-F11-29 |

Parallel tracks after F11.2: {F11.4→F11.5}, {F11.6}, {F11.7→F11.8→F11.9}, {F11.10→F11.11→F11.12}, {F11.13→F11.14}; F11.15–F11.17 after F11.7 and their external deps.

**Build status of F11.1, F11.2 and the F11.7 MVP (as built, for web-shop-app B1A.7 and B1A.9):** migration 0096 adds `product_relation` (§5.1, the edge unique on `coalesce(variant, nil uuid)`; `rule_id` and `job_run_id` carry no foreign key until F11.4), `recommendation_placement` with `recommendation_placement_translation` (§5.10–5.11) and `merchandising_settings` (§5.14; a missing row means the defaults). The other §5 tables arrive with their slices (rules and runs F11.4, co-purchase stats F11.6, embeddings F11.10, bundles F11.13, recommendation events and daily stats F11.9, post-purchase offers F11.17). Operations: `relation.list/get/list_for_product/create/bulk_create/update/reorder/delete/approve/reject/unreject` with events `merchandising.relation.created/updated/deleted` and audit entries; `relation.list_for_product` is `GET /product/{product_id}/relations`; `relation.update` takes the optional `expected_version` of every update; the admin product summary of a relation is `{ id, name, slug, status }` (thumbnail with F11.3). `relation.evidence`, `relation.export` and `relation.import` arrive with F11.6 and F23; `relation.approve` takes `ids[]` only (filter + `select_all` with F11.12). Products and variants are read through the `MerchandisingProducts` port (F07 adapter in `products/`), channels through `MerchandisingChannels` (F05 adapter in `channels/`). `recommendations.get` (`GET /recommendations`, `context` as an object or JSON text) answers product (`product_id`) and cart (`lines`) contexts; `checkout_id`, `order_id` and customer contexts answer `INVALID_CONTEXT` until F11.16/F11.17. A placement without its own row reads the §8.11.1 defaults of `pdp_complete_the_look`, `pdp_fbt`, `pdp_similar`, `pdp_upgrade`, `add_to_cart_addons`, `cart_fbt`, `checkout_addons` and `oos_alternatives` (`DEFAULT_PLACEMENTS`); placement CRUD is F11.8. The relation-backed sources (`manual`, `rules`, `copurchase`, `coview`, `ai_complements`, `ai_similarity`, `relations_any`) are blended by step weight (§8.8.1) and ordered pinned, manual order, score, product id; visibility in the channel and kinds (gift cards out) come from F07 `storefront_product.list`, stock (`filters.in_stock` other than `ignore`) from the F10 availability engine through the `MerchandisingStock` port (F07's own `in_stock` filter means buyable, not stocked). Each item is `{ position, kind: product, product (the storefront product summary), variant_id (the edge's target variant, else the default, else the first by sort; with the stock filter the first available one, and a product with none is left out, §8.8.5), relation, reason { code, label, message_key }, suggested_quantity, score }`: the label is the store's `merchandising_settings.reason_labels` text, else the English source of the F26 message `merch.reason.<code>` that the storefront translates. Not yet: A/B variants, caching (`cache.hit` is always false), diversity, price bands, comparison, progress and bundle offers (F11.8–F11.16). (The rest of F11.7 is in the F11.7 note below.)

**F11.3 related products UI as built (part 1).** Until the product page takes the §12.1 card (an F07 page), the card's content is its own page *Catalog › Products › More › Bundles & relations* (F25 §12.2; `/merchandising/relations`, `merchandising:read`): pick a product, then its relations from `relation.list_for_product` (with suggestions) in the §12.1 section order, each section with its active count. Rows: target product (link), target variant, origin badge (`origin_detail`); with `merchandising:write` the pin switch (`relation.update`), Move up / Move down (`relation.reorder`, instead of drag) and the suggested sub-list with Approve, Approve all in section and Reject (reason select, `relation.reject`); with `merchandising:delete` Remove, or *Remove & don't suggest again* for automated rows (`relation.delete`, with confirmation). The conflict banner lists BR-F11-10 conflicts. **Add** modal: product multi-select, relation type (manual types), *Create the reverse link too* (only for symmetric types), `relation.bulk_create` with each failed item named. Not yet: thumbnails, prices, stock and performance per row, score bar, change type / variant / channels / validity from the row menu, Suggest with AI, Import, View evidence, Preview placements, the full-width Related tab.

**F11.13 bundles core as built (MVP part).** The migration adds `bundle_definition`, `bundle_component` and `bundle_choice_group` with every §5.6–5.8 column. `bundle_choice_group_translation` (§5.9) came with F11.14 (migration 0128).

- **Admin operations (§9.1.3):**
  - `bundle.get` (`GET /product/{product_id}/bundle`): definition, choice groups, the components of every variant and the default-selection price per channel.
  - `bundle.update_definition` (`PATCH /product/{product_id}/bundle`), `bundle.set_components` (`PUT /variant/{id}/bundle-components`, replace), `bundle.price_preview`, `bundle.availability` and `bundle.list_containing` (`GET /variant/{id}/bundles`).
  - The choice group operations are named `bundle_choice_group.create/update/delete` (an operation name has two parts); ids `bcg_…`, components `bco_…`.
  - Selections are `[{ choice_group_id, variant_ids[] } | { optional_component_id, selected }]` (§8.10.1). Surcharges, deltas and discount amounts are keyed by the public channel id (`chn_…`) and option variant id (`var_…`).
  - Every write emits `bundle.updated`, with audit.
  - The bundle product must have a product type of kind `bundle` (else `INVALID`).
  - A component cannot be a bundle (`BUNDLE_NESTING_NOT_ALLOWED`) or a gift card (`INVALID`). A bundle variant has at most 30 components (`PLAN_LIMIT_EXCEEDED`).
  - Products, variants and listing prices are read with F07 `product.get` / `variant.get`.
- **Choice groups:** `option_source` `variants`, `product_variants` and `selector`.
  - `option_selector` is an F13 catalogue predicate, checked like the selectors of relation rules (`INVALID` with the issues). It must be there for `selector` and is dropped for the other sources.
  - Its options are the variants that match in the first channel they are published in, in catalogue order, at most 100. Bundles, gift cards and unpublished products are left out. The storefront keeps the list for a minute; the dashboard reads it fresh.
  - The checkout checks only the variants the shopper chose against the predicate.
  - `bundle.list_containing` finds selector groups too.
- **Group translations (§5.9):** `translations` in `bundle_choice_group.create/update` replaces the stored ones (at most 100, one per locale). Reads add `is_outdated` when the default-language name or description changed since. The storefront shows the published translation of its locale, field by field, else the default text; its groups also have `description`.
- **Resolution (§8.10.1) and prices (§8.10.2):** `resolveBundleLine` in `apps/api/src/merchandising/bundles.ts` computes the children, the unit price per strategy with `price_rounding`, and the §8.10.4 allocation (`list_price`; `cost` falls back to `list_price`; `manual_weight`). Its errors are `BUNDLE_CHOICES_REQUIRED`, `BUNDLE_CHOICES_INVALID` and `BUNDLE_COMPONENT_UNAVAILABLE`.
  - `bundle.price_preview` exposes the price and allocation (AC-F11-17).
  - The F15 hook is built as the port `CheckoutBundles` (`merchandising/checkout-bundles.ts`, F11.14): F15 asks for a bundle variant's composition and gets the children (fixed components and selected optional ones) with their §8.10.4 weights; F15 explodes it into parent and child lines (F15 build notes, bundle lines). The line's `bundle_choices` (§8.10.1 selections) pick the options of choice groups and switch optional components; `resolveChildren` checks them (`BUNDLE_CHOICES_REQUIRED` / `BUNDLE_CHOICES_INVALID`, field `lines.N.bundle_choices`) and the port returns them normalized for F15 to keep on the parent. `unitPrice` gives the §8.10.2 price of a line with choices from its components' listing prices (fixed price: the bundle's own price plus option surcharges and optional deltas of the channel); F15 uses it in step 1.
  - Component prices are the channel listing prices (`price`). Price lists and the customer come with F15 step 1.
- **Managed price (BR-F11-20):** after `update_definition` or `set_components`, a bundle whose strategy is not `fixed_price` gets `price_managed = true`. F11 writes the default-selection price of each channel where every component has a price, with `compare_at` = Σ components, through F07 `variant.update_channel_listings`. When a component's base price changes, the consumer `recommendations` queues the managed bundles that can contain the variant (fixed item, listed option, option product, or any selector group) as one `relation_rule_run` of job type `bundle_price_sync` per environment, merged while it is queued. The job writes the new prices as the system and counts `bundles` and `prices_updated`. A price change of a bundle itself queues nothing. In the F07 editor the price and compare-at of a managed bundle are read-only.
- **Availability (§8.10.3):** F11 implements the F10 port `BundleComponents` (required fixed components and their quantities, and the bundles containing a variant). Choice-group components need a selection and are not counted yet. F10 `inventory.availability` already derives a bundle's availability from it, and `bundle.availability` returns that with the limiting component (AC-F11-19, availability part). The event `bundle.availability_changed` is not built: F10 has no availability change event yet.
- **F07 publish gate (BR-F07-56):** the `bundlesWithoutComponents` hook in the F07 module still answers none; wiring it to F11 is an F07 change.
- **Orders (F11.14):** F18 asks the port `OrderBundles` (`merchandising/order-bundles.ts`) for `ship_together` and `return_policy` of the bundle products of an order.
  - `ship_together` ⇒ a fulfillment takes whole bundles (BR-F18-41, `BUNDLE_INCOMPLETE`), unless `allow_partial_bundle`.
  - `whole_bundle_only` ⇒ a return takes whole bundles (BR-F11-24, `BUNDLE_RETURN_INCOMPLETE`), unless staff overrides the return policy.
  - The rules are read from the bundle as it is now, not as it was when the order was placed.
- **Dashboard (F11.14):** the §12.5 bundle tab is a card *Bundle contents* in the F07 product editor, shown for product types of kind `bundle` (`features/merchandising`, `BundleCard`). It saves on its own through dialogs over the page (BR-F25-56) and does not touch unsaved product input.
  - **Items:** product variant picker, quantity, optional and its price change per channel. **Choices:** name, minimum and maximum, options and surcharges. **Settings:** price strategy, allocation, `ship_together`, return policy.
  - Summary per channel: the default-selection price, the sum of the items, the saving and, with `products:read_cost`, the margin over the variants' channel costs. Stock with the limiting item.
  - After a write that moves a managed price, the pricing table shows the new price and keeps what the user typed in other cells.
  - A choice group can also take its options from a condition (*Products that match conditions*, the F13 condition builder), and has a *Translations* section with the store's other languages.
- **Not built:** a default selection that changes because a product starts or stops matching a selector is priced at the next price change or bundle edit, not at once.

**F11.4 rules engine as built (part 1).** Migration 0118 adds `relation_rule` (§5.2) and `relation_rule_run` (§5.3, every column, public id `mjr_…`), and the foreign keys of `product_relation.rule_id` and `job_run_id` (`ON DELETE SET NULL`).

- **Operations (§9.1.2):** `relation_rule.list/get/create/update/delete/activate/pause/preview/run` and `merchandising_job.list/get/cancel`, with audit entries. Events: `merchandising.relation_rule.created/updated/deleted`, `merchandising.job.started` (a run is queued), `merchandising.job.completed` and `merchandising.job.failed` (§10; §8.3.2 said `relation_rule.run_completed`, now `job.completed`). A run that changes more than 100 edges emits one `merchandising.relations.bulk_changed`; otherwise one relation event per edge.
- **Lifecycle:** `create` always makes a draft. `activate` and changes to an active rule that affect its edges queue a full run. `pause` cancels queued runs; with `remove_edges` it deletes the rule's edges. `delete` deletes the rule's edges, or makes them manual with `keep_edges_as_manual`. `run` needs an active rule and answers `CONFLICT` while a run of the rule is queued or running. `merchandising_job.cancel` cancels a queued run, or stops a running one (rules and co-purchase mining): the run is one transaction, looks at its row between steps and before it finishes, and rolls back when the row is `cancelled`, so the edges stay as they were. That also frees a rule whose run died with its process.
- **Validation:** selectors go through F13 `validatePredicate` (catalogue kind) and the ids they name must exist (`INVALID` with the predicate path). At most 10 conditions, ranking keys per §5.2.2, `matching_attributes` needs `variant_match_attributes`. BR-F11-14: `alternative` rules are always bidirectional; `frequently_bought_together` is refused. A complement-class rule without `not_same_leaf_category` gets it as a required condition. To allow targets in the source's leaf category, the merchant keeps `{ "kind": "not_same_leaf_category", "disabled": true }` in the conditions; the rule then carries the warning `same_leaf_category_allowed`. BR-F11-15: the 201st active rule is refused at `activate` (`PLAN_LIMIT_EXCEEDED`); a run that would give one rule more than 2 000 000 edges fails with `PLAN_LIMIT_EXCEEDED`.
- **Catalogue reads:** F11 reads F13 predicates and catalogue facts through the port `MerchandisingCatalogue` (adapter `discounts/merchandising-links.ts`), and the first publication date through the F07 `MerchandisingProducts` port.
- **Materialization (§8.3.2):** one pass over the catalogue finds the sources and the targets (published in a rule channel, or in any channel when `channel_ids` is empty). A product matches a selector when one of its variants does. The selector, `price` and `price_ratio` are evaluated in the rule's first channel; with no rule channels, in the first channel (by id) where the product is published. A product's price is the lowest listing price of its matching variants in that channel. The leaf category is the primary category. Attribute values are compared by value slug, numbers by value; a product-level unit holds the values of all its matching variants. In `weighted` mode a condition without `weight` counts 1 when optional and 0 when required. All §5.2.1 condition kinds, `max_targets_per_category` (by the target's primary category), `max_targets_per_source`, the four `target_variant_strategy` values, `apply_per_source_variant`, `bidirectional` (inverse edges with `origin_detail = inverse`, linked), `output_status`, `channel_ids`, `reason_code` and `reason_params` (the matched values, e.g. `{ "color": "navy" }`) are built. Edges carry `origin = rule`, `rule_id`, `job_run_id`, `origin_scores.rule`, and `reason_text` = the rule name. A run sets `edge_count`, `last_run_id` and `last_materialized_at` and records §5.3 stats (`sources`, `targets`, `edges_created`, `edges_updated`, `edges_removed`, `suggestions`, `skipped_rejected`, `skipped_manual`, `truncated_sources`).
- **Ownership (BR-F11-12/13):** a rule owns its edges with `origin = rule`; a run deletes the owned edges it no longer produces and never touches manual or rejected edges (a hand edit already makes an edge manual, F11.2). An approved suggestion stays active. When two rules produce one edge, the higher priority owns it and the scores merge (E4); a rule takes over algorithm and AI edges (precedence manual > rule > ai > algorithm).
- **Ranking:** `match_score`, `price`, `price_proximity` (`target_ratio` defaults to 1), `newest` (first publication, else creation) and `random_seeded` (hash of source and target). `bestseller_rank_30d` and `revenue_30d` read the F22 daily product statistics of the last 30 store-local days, `rating` the F07 rating summary, `margin_pct` the price and cost of the rule's channels, `copurchase_lift` the F11.6 co-purchase statistic of the pair. Targets without the data come last in either direction. Ties go by target product id.
- **Runs:** `relation_rule_run` rows are the queue. The API job `merchandising.rules` (every 15 s, worker schedule) claims queued runs (`for update skip locked`) and runs each in one transaction. It also queues a full run of every active rule that had none in the last 24 hours (the nightly pass, spread by activation time). The worker consumer (key `recommendations`, the F11 entry of the F04 §9.9.3 catalog) turns product and variant events into a queued run per active rule with the product as a source, merged into a queued run of up to 500 products.
- **Preview:** scans at most 20 000 products (`truncated`); `estimated_edges` = average targets of the samples × sources (× 2 when bidirectional).
- **Upgrades.** `next_value` (§5.2.1) is the only condition that links variants of one product; every other rule skips a target that is the source's own product. `exclude_anchor_product` (§5.6) removes the anchor product except for such an upgrade of the anchor's own variant.
- **Incremental runs.** A product change re-runs the changed products as sources and up to 500 other sources they are a target for; a rule with more than 2 000 000 source × target pairs leaves the new targets to the nightly run. `collection.products_changed` re-runs the products of the change (a full run above 500) for the rules that mention a collection. `category.moved/deleted`, `attribute.value.updated` (when the slug changed), `attribute.value.deleted`, `attribute.values_merged`, `brand.merged` and `tag.merged` queue a full run of every active rule. A queued full run absorbs product runs.
- **Edges per environment (§5.1):** a rule or mining run whose new edges would pass 5 000 000 fails with `PLAN_LIMIT_EXCEEDED` (`reason: environment_edges`) and changes nothing.
- **Runs stay one transaction,** so there are no batch-level commits; progress is 0 while running and 100 % when completed.

**F11.5 rules UI as built (part 1).** *Catalog › Relation rules* (`/merchandising/rules`, nav key `relation_rules`, `merchandising:read`), the builder at `/merchandising/rules/new` (`merchandising:write`) and `/merchandising/rules/{id}`.

- **List (§12.4):** Name (link to the builder), Template, Type, Status, Output (Live / To inbox), Sources matched (of the last run over the whole catalogue), Edges, Last run (status, time and duration), Priority, with the `same_leaf_category_allowed` warning as a badge; filters status, type and template in the URL. Row menu: Edit, Activate (draft or paused, with confirmation), Pause (dialog with *Also remove the edges this rule created* → `remove_edges`), Run now (`scope.full`), View runs (opens the Jobs tab filtered by the rule), View edges (a side panel with `relation.list` by `rule_id`, best score first), Duplicate (saves *Copy of …* as a draft and opens it), Delete (`merchandising:delete`, dialog with *Keep its edges as manual relations* → `keep_edges_as_manual`). Bulk: rows are ticked and Activate, Pause, Run now or Delete runs on the ones it applies to (Pause and Run now: active rules; Activate: the others), one call per rule after one confirmation; a failure does not stop the rest and the toast says how many were done with the first error. API errors (e.g. `PLAN_LIMIT_EXCEEDED`, `CONFLICT`) show as toasts.
- **Jobs tab:** `merchandising_job.list` with a status filter and the rule filter; a row opens a side panel (`merchandising_job.get`: trigger, scope, progress, times, error, the §5.3 stats) with *Cancel job* for a queued or running job (`merchandising_job.cancel`, with confirmation).
- **Builder:** basics (name, description, priority); source and target selectors with the F13 catalogue condition builder (`PredicateBuilder`, exported from the discounts feature; an empty selector is sent as `is_published = true`), each with the live count of matching products (`relation_rule.preview` without conditions, a moment after the last change; *At least …* when the catalogue is larger than the preview scans); matching conditions: all-required or weighted mode with minimum score, a card per condition with an editor for each §5.2.1 kind (attribute pickers by name that keep the slug, number attributes only for the numeric comparison; value maps and size tables as source value → target values, picked from the attribute's values with their colour swatches; what was typed can also be used as it is, for attributes without a value list; numeric comparison against the source price or a source attribute, price ratio range, collections picker, the `not_same_leaf_category` switch *Allow targets from the same leaf category* that sends `disabled: true` and shows the BR-F11-14 warning), required switch, weight in weighted mode, at most 10 (the add menu turns off at the cap); ranking keys with direction, `target_ratio` for `price_proximity`, move up/down, 1–6 keys; output: relation type (no `frequently_bought_together`), reason code, caps, target variant strategy with variant attributes, per-source-variant, bidirectional (forced on for `alternative`), output status, channels. Save validates in the client (the checks of F11.4 plus the contract `RelationRuleBodySchema`) and lists the problems; create makes a draft and opens it, update sends `expected_version`. Header: Save, Activate (its confirmation states the estimated edges of the last preview), Pause, Run now, Delete.
- **Preview:** sample source products (up to 10) or 5 picked by the API; shows sources, targets and estimated edges, `truncated`, warnings, and per sample source its targets with match score and each condition ✓/✗ (required marked).
- **Templates (§8.3.1).** *Create rule* (rules list and overview) opens the template dialog. A template sets the relation type, conditions, ranking, limits and reason code; the merchant adds the selectors, attributes and values. The template of a rule is read-only in the builder.
- **List filters.** Several filters of a list go to the API as `{ "and": [...] }` (F04 §8.10 takes one key per level); the rules, jobs, suggestions and placements lists sent them side by side and were refused.
- **Category map (§12.4 step 2).** `/merchandising/rules/new?template=category_map`: rows and columns are added with category pickers (a missing category is created in a dialog), a cell holds the relation type and the max (1–50, default 3), one output choice for the whole map. *Create rules* makes one draft per source category, relation type and max, named *Suits → Ties, Belts*, and opens the list on them. When one fails, the created ones leave the table and the rest stay with the error. The map is a generator: later edits are made on the single rules.
- **As-built controls:** the price ratio is two number fields and ranking keys move with up/down buttons, instead of a slider and drag.
- **Not built:** "AI propose map" (F11.11), run scope by products from the UI (`relation_rule.run` takes it), and translations of the `merch.rules.*` messages (English source only, like the other dashboard messages).


**F11.6 co-purchase mining as built (part 1).** Migration 0119 adds `copurchase_stat` (§5.4, unique on the pair with `coalesce(channel_id, nil uuid)` instead of a primary key) and the working store `copurchase_order` (not a registry entity). Mining runs are F11.4's `relation_rule_run` rows (`mjr_…`) with `job_type = copurchase_mining` and `rule_id` null; 0119 adds a partial unique index so an environment has at most one queued or running `copurchase_mining` (or `coview_mining`) run.

- **Inputs.** The F11 worker consumer `recommendations` (`apps/worker/src/consumers/merchandising.ts`, the one F11.4 added for product events) also keeps one `copurchase_order` row per order from F18 events; F11 never reads F18 tables.
  - Snapshot events (`order.created/updated/confirmed/paid/fulfilled/cancelled/expired/reactivated`) replace the row's lines unless the stored `order_version` is newer. Cancelled and expired orders are void; drafts and test orders are not stored.
  - Each line keeps its quantities and an `excluded` flag (gift, gift card, bundle child).
  - `order.lines_cancelled`, `order.refunded` (lines that are not `is_cancellation`) and `order.return.completed` (`quantity_received`) add a correction keyed by event id, so a redelivered event changes nothing.
  - The customer is a SHA-256 key of the customer id, else of the normalized email; the email is not stored.
  - Co-view sessions come through the port `MerchandisingSessions` (sessions with viewed, carted and bought-within-24 h products, F19 session ids per R-25). F19 tracked event ingestion is not built, so the default adapter returns no sessions (91 rule 3) and co-view, co-cart and view-then-buy statistics stay empty until F19 adds its adapter.
- **Job.** `merchandising.copurchase` runs every 5 minutes in the API (`MerchandisingModule`, next to F11.4's `merchandising.rules` on the same connection). It runs a queued run, or creates a scheduled one when the last finished run is older than `copurchase.schedule`: `daily` (default), `weekly`, or `manual` (never scheduled). It does not wait for 03:00.
  - Every run recomputes the whole window from the stored orders; the per-day partial counts of §8.4.2 are not built.
  - One run (`job_type = copurchase_mining`) computes co-purchase and co-view together, since the classification needs both; `coview_mining` runs are not used.
  - Orders older than the window (plus the merge hours) are purged from the working store.
  - A failed run rolls back, keeps the previous statistics and edges and is marked `failed` with `error = internal`. A run still `running` after 2 hours is failed by the next tick.
- **Statistics (§8.4.1–8.4.3, §8.5).**
  - Baskets: one customer's orders within `merge_customer_orders_hours` of the basket's first order are one basket. Items are distinct products of lines that are not excluded and have units left. Removed units = cancelled + the larger of returned and (refunded − cancelled), so a refund of cancelled units does not count twice. Baskets with fewer than 2 or more than `max_basket_size` items are dropped.
  - Weights and scores: `half_life_days = 0` means no decay. The score, seasonality (`recent_window_days` against `window_days`), substitution index and classification are as specified; pairs that match no §8.5.2 rule are `noise`.
  - `same_kind` uses the product's primary category as its leaf category, and its product type, read through `MerchandisingProducts.kinds` (F07 adapter).
  - `copurchase_stat` keeps every pair with `raw ≥ min_pair_orders` (or `min_pair_sessions` for session signals), the top 200 per antecedent, replaced on each run:
    - `co_purchase` per window, with classification and substitution index on the long window;
    - `co_purchase` at category level (primary categories);
    - `co_view` (with classification), `co_cart` and `view_then_buy` over `coview.window_days`.
  - The thresholds `min_confidence` and `min_lift` gate edges only, so the evidence of weaker pairs stays readable. Statistics are environment-wide (`channel_id` null, open question 8).
- **Edges (§8.4.3, §8.5.2).** Both products must exist; at most `top_k` per source and type.
  - `complement` pairs above the thresholds give `frequently_bought_together` (`origin = algorithm`, `origin_detail = copurchase`, status `copurchase.auto_status`, `reason_params.orders`).
  - `ambiguous` co-purchase pairs (same kind) give a `suggested` `cross_sell` with `reason_params.classification = ambiguous`.
  - `substitute` pairs give `alternative` (`origin_detail = coview`, `reason_code = customers_also_viewed`, status `coview.auto_status`, default `suggested`). Ambiguous co-view-only pairs give no edge.
  - Existing edges:
    - A manual or rule complement-class edge for the pair only gets `origin_scores.copurchase` (no FBT row).
    - An edge of another origin with the same key only gets its `origin_scores` entry (BR-F11-01).
    - A rejected tombstone is skipped (`stats.skipped_rejected`).
    - Mined edges (active or suggested) that a run no longer produces are deleted.
  - The edge score is the §8.8.2 blend of its `origin_scores` with `origin_weights`. Mined alternatives are not linked as inverses.
- **Idempotence.** A re-run on the same data and clock changes no edge and no evidence (`edges_created/updated/removed = 0`).
- **Events.**
  - F11.4's `merchandising.job.started` (when a run is queued: by `copurchase.run` or the schedule), `merchandising.job.completed` and `merchandising.job.failed`, with `job_type = copurchase_mining`, `rule_id` null and the stats.
  - Per-edge `merchandising.relation.created/updated/deleted` up to 100 changes, else one `merchandising.relations.bulk_changed` (F11.4's event).
  - `merchandising.relation.suggested` (new with F11.6) when a run created suggestions.
  - Edge changes made by the job carry no audit entries; `copurchase.run` is audited.
- **Operations (§9.1.2; the registry's operation names have two parts).**
  - `copurchase.run` (`POST /copurchase/run`, `merchandising:write`) queues a run; `CONFLICT` with `details.job_run_id` while one is queued or running. `full` is accepted, and every run is full.
  - `copurchase.stats` (`GET /product/{product_id}/copurchase-stats`, `signal`, `window_days` default the long window of the signal, `limit ≤ 100`).
  - Runs are listed, read and cancelled (while queued) with F11.4's `merchandising_job.list/get/cancel`; filter `job_type = copurchase_mining`.
  - `relation.evidence` (`GET /relation-evidence`) returns the long-window co-purchase, co-view, co-cart and view-then-buy rows and the classification. `rules_matching` has the rules whose edges link the pair (F11.12 part 2). `embedding_cosine` and `llm` are empty: embeddings and the LLM judge come with F11.10 and F11.11.
- **Not built.** The F19 session adapter; per-channel statistics; per-day incremental buckets and the separate weekly full run; BR-F11-07 re-suggestion after a fingerprint change.

**F11.7 recommendation read path as built.** Builds on the MVP above (same `recommendations.get` contract, only fields added) in `apps/api/src/merchandising/recommend.ts` (pipeline and handlers), `recommend-rank.ts` (pure ordering, diversity, variant and reason choice) and `recommend-cache.ts`.

- **Operations.**
  - `recommendations.get` (`GET /recommendations`), unchanged input. Items gain `source` (the step that contributed most, for F11.9 events) and `reason.params`.
  - `recommendations.get_batch` (`POST /recommendations/batch`, Storefront): `channel`, `locale` and `requests[]` (1–5, each `placement`, `context`, `limit`). The answer is `responses[]` in request order, each `{ placement, response, error }`. A request that fails (`PLACEMENT_NOT_FOUND`, `INVALID_CONTEXT`, `INVALID`) gets the error item it would have had alone; the others still answer.
  - `placement.preview` (admin, `POST /placement/preview`, `merchandising:read`, MCP tool `placement_preview`): `placement` (key), `channel_id`, `locale`, `context`, `limit`, `explain` (default true). Optional `relation_types`, `strategy`, `filters`, `diversity`, `min_items` and `max_items` override the stored placement (an unsaved edit; invalid values answer `INVALID` with the path). It ignores `status` and `channel_ids` and is never cached.
  - Each item has `explain`: weighted signal per source, `base_score`, `performance_factor`, `boost`, `final_score`, `pinned`, `manual_rank`, `relation_ids`, `filters_passed`, the diversity decision (`pinned`, `kept`, `relaxed`) and `variant_choice` (`relation`, `anchor_match`, `default`, `first_available`).
  - `filtered_out` lists `{ product_id, reason, relation_ids }`. Reasons: `excluded`, `anchor`, `in_cart`, `substitute_in_cart`, `not_visible`, `not_available_yet`, `gift_card`, `product_kind`, `out_of_stock`, `price_band`, `absolute_price`, `min_rating`, `diversity`.
  - `steps` reports per strategy step its weight, how many candidates it touched, and `skipped` (`fallback_not_needed`, `chain_filled`, `source_not_available`) (AC-F11-28).
  - The `merchandising_explain_recommendations` composite (§9.3) is not built; `placement_preview` is the generated tool.
- **Placements.** Placement CRUD is F11.8: a key with a `recommendation_placement` row reads it; the §8.11.1 keys without a row read `DEFAULT_PLACEMENTS`. Strategy, filters and diversity are parsed with the contract schemas `PlacementStrategySchema`, `PlacementFiltersSchema` and `PlacementDiversitySchema` (§5.10.1–5.10.2; a stored value that does not parse reads as the defaults). Defaults: weighted blend, overfetch 3, diversity 2 per category and 3 per brand. Filter defaults: `in_stock = any_variant`, `exclude_in_cart`, `exclude_anchor_product`, `exclude_gift_cards`; `product_kinds` null (every kind); price band and rating off. Translated titles come from `recommendation_placement_translation`.
- **Anchors (§8.8.1).**
  - Product context: the product, and its variant when `context.variant_id` is one of its variants. `context.lines` may come with a product context; they only feed `exclude_in_cart`.
  - Cart context: the lines by product, weighted by line total (quantity × the product's storefront price) over the sum of line totals. When an anchor has no price, lines weigh by quantity.
  - `checkout_id`, order and customer contexts still answer `INVALID_CONTEXT` (F11.16/F11.17).
- **Strategy chain.**
  - Steps run in order. A step's weight defaults to `merchandising_settings.origin_weights` of its source (§5.14 defaults).
  - A step reads at most `(max ?? max_items) × overfetch` edges per anchor, ordered pinned, manual order, raw score, target id. Step `relation_types` narrow the placement's types.
  - An edge made for another source variant (`source_variant_id`) is skipped when the anchor's variant is known.
  - `fallback_only` steps run only while fewer than `max_items` candidates pass the filters. `chain_fill` stops reading further steps once `max_items × overfetch` pass.
  - Candidates are capped at 500 per request.
  - `bestsellers_in_category` takes the bestsellers of the product's own leaf categories; `bestsellers_in_complementary_categories` those of the categories its category's products (at most 500) have complements in, the 10 most frequent ones. The order is F07 `storefront_product.list` `best_selling`; only products sold in the last 30 days count, the score is `1 − rank/(k+1)`. These items have `relation: null` and the reason `bestseller` (`merch.reason.bestseller`, "Bestseller"). The §8.11.1 defaults `pdp_complete_the_look` and `pdp_similar` run them as `fallback_only` steps with weight 0.2.
  - `trending`, `recently_viewed`, `external_app` and `manual_list` are reported as `source_not_available`.
- **Scoring (§8.8.1–8.8.2).**
  - A source also reads the evidence F11.4 and F11.6 add to other edges: `rules` reads `origin = rule` or `origin_scores.rule`; `copurchase`, `coview`, `ai_complements` and `ai_similarity` read their `origin_detail` or their `origin_scores` entry. So a manual complement with `origin_scores.copurchase` scores on both.
  - Raw scores: manual 1, `relations_any` the stored score, the others their `origin_scores` entry (co-purchase already includes the seasonal factor, §8.4.3), else the stored score.
  - The score is Σ weight × (anchor weight × raw, the best per source) / Σ step weights, × the best edge's `performance_factor`, × (1 + Σ boosts). The best edge is a manual one, else the highest stored score.
  - Boosts match `on_sale` (eq) and `brand` / `category` (eq, any_of, public ids). Tag boosts and `personalize` are not built.
  - Order: pinned, manual order, score, product id (BR-F11-28).
- **Filters (§8.8.3).**
  - Visibility, `available_for_purchase_at`, kind, rating and prices come from F07 `storefront_product.list` (pages of 100); stock from F10 through `MerchandisingStock`.
  - A product's price is its lowest discounted, else listed, price in the channel. The price band reference is the PDP product's price, or the highest cart line price.
  - Exclusions, cart, anchors and BR-F11-10 substitutes are dropped before scoring. The other filters run page by page in rank order until `max_items × overfetch` pass (all candidates when boosts are set or when explaining).
  - `exclude_purchased_within_days` (or `personalize.exclude_purchased_days`, the longer of the two) leaves out what the signed-in customer bought, reason `purchased`; candidates of a `spare_part` or `add_on` edge stay. Purchases are the last 10 orders of the `MerchandisingPurchases` port (F11.16).
  - `margin_floor_percent` compares (price − cost) / price in the channel, reason `margin`. A product without a cost passes unless `require_cost`.
  - `exclude_selector` / `include_selector` came with F11.8. Not built: `personalize.boost_viewed` and `allow_backorder` (the stock port answers available or not).
- **Diversity (§8.8.4).** As specified, by the storefront primary category and brand. Pinned items ignore the caps and do not count against them. Deferred items fill up at the end (`relaxed`) when fewer than `max_items` remain (AC-F11-13).
- **Display variant (§8.8.5).**
  1. The edges' target variants, those made for the anchor's variant first.
  2. Else, when the anchor's variant is known, the variant sharing the most variant-level attribute values with it. These come from F13 catalogue facts through `MerchandisingCatalogue.forProducts`, for the first 100 eligible candidates.
  3. Else the default variant; else the first available one.
  - With `in_stock = anchor_matching_variant` a product whose matching variant is not available is left out (`out_of_stock`). Size-system tables and colour families are not used.
- **Reasons (§8.9.3).**
  - The code is the best by the §8.9.3 priority over the candidate's edges (`merchant_pick` for pinned or manual edges without a code). Defaults by type: FBT `frequently_bought_together`, spare part `refill`, add-on `service`, upsell `upgrade`, alternative `similar_style` (co-view `customers_also_viewed`), AI `ai_suggested`.
  - Params: the edge's `reason_params`, plus `anchor_name` and `anchor_type` (the anchor's category name). `orders` is rounded down to tens and dropped below 20 for FBT.
  - The label is the store's `reason_labels[code][locale]` (`{{name}}` placeholders), else the English source of the F26 message `merch.reason.<code>` (ICU `{name}`), which the storefront translates by `message_key` with `params`.
  - New messages: `color_match`, `compatible_with`, `same_brand`, `size_compatible`, `premium_version`, `newer_model`, `ai_suggested`. A `color_match` / `compatible_with` label without its values falls back to `completes_the_look`.
  - `include_reason_labels = false` answers `reason: null`.
- **Caching and determinism (§8.8.1, BR-F11-28/30, AC-F11-30).**
  - An in-process cache per API instance (at most 2 000 answers, no new dependency). The key holds the environment, placement key and version (row id, version and `updated_at`), the settings version, the A/B slot (the variant key since F11.8), channel, locale, the context (product, variant, sorted lines and exclusions), `limit`, a fingerprint of the anchors' edges in both directions (count, latest `updated_at`, Σ version) and the minute.
  - Relation, placement and settings changes therefore miss at once. Stock and price changes show within the minute or the TTL.
  - Entries live `cache_ttl_seconds` (placement; defaults: `default_cache_ttl_seconds`); 0 turns caching off.
  - A hit gets a new `request_id`, `cache.hit = true` and the surrogate tags the first answer rendered (F04.15 shared cache, `s-maxage` capped at the placement TTL). A request with a customer token is neither cached nor shared.
  - Event-driven purging of the shared cache on relation, stock or promotion events (§10.2) is not built.
- **Tests.** `apps/api/test/merchandising-recommendations.test.ts` covers AC-F11-11, 12, 13, 28 and 30, the fallback and chain-fill steps, evidence blending, reason params and store labels, and `get_batch`. Pure tests cover ordering, diversity, variant choice and reasons.
- **Not built.** A/B assignment (`ab_variant` stays null, F11.8); request event logging and sampling (`recommendation_event`, F11.9); bundle offers, `comparison` and `progress` (F11.15/F11.16); the sources `trending`, `recently_viewed`, `external_app` and `manual_list`; and the §8.13 cache warm job.

**F11.8 placements admin & A/B as built.** No migration: `recommendation_placement` and its translation table (0096) already hold every §5.10–5.11 column; the experiment is the `experiment` jsonb. Contracts in `packages/contracts/src/operations/merchandising-placement.ts`; handlers in `apps/api/src/merchandising/placement.handlers.ts`; assignment in `placement-assign.ts`.

- **Operations** (`merchandising:read` / `write`, delete `merchandising:delete`; all generated as MCP tools).
  - `placement.list` (`GET /placement`, filters `surface`, `status`, `key`; sort `key`, `name`, `created_at`), `placement.get`, `placement.create`, `placement.update` (every field but `key`, with `expected_version`), `placement.delete`.
  - §9.1.4's experiment operations are named `placement.experiment_start`, `placement.experiment_stop` (optional `winner`) and `placement.experiment_promote_winner` (`winner`, else the one chosen at stop), at `POST /placement/{id}/experiment-start|experiment-stop|experiment-promote-winner` (registry names are `resource.verb`).
  - A placement carries `translations[]` (`locale`, `title`, `subtitle`, `status`, `translated_by`, `is_outdated`) and `built_in` (its key is a §8.11.1 default). A body's `translations` replaces the whole set; `is_outdated` compares a hash of the base title and subtitle with the one stored at translation time.
  - At most 100 placements per environment (`PLAN_LIMIT_EXCEEDED`). A body for a built-in key takes the `DEFAULT_PLACEMENTS` values for the fields it leaves out; other keys take surface defaults (relation types per surface, steps manual → rules → co-purchase).
  - Events `merchandising.placement.created`, `.updated` (with `changed_fields`) and `.deleted` through the outbox; audit entries of resource type `recommendation_placement`.
- **Validation** (field paths in bracket form).
  - `context_type` must suit the surface (`SURFACE_CONTEXT_TYPES`: pdp → product, cart/checkout → cart, post_purchase → order; the open surfaces take any) → `context_type` `surface_mismatch`.
  - Step `relation_types` must be a subset of the placement's (`strategy.steps[i].relation_types`), `min_items ≤ max_items`, `channel_ids` must exist.
  - `exclude_selector` / `include_selector` are F13 catalogue predicates, validated with the F13 port and stored with internal ids (returned with public ids). The read path now applies them, with the new `filtered_out` reason `selector`.
  - Experiment: 2–10 variants, unique keys (`[A-Za-z0-9_-]{1,32}`), integer weights summing to 100, each variant's own `strategy` checked like the placement's.
- **Experiments (§5.10.3, §7.4).**
  - States draft → running → stopped, then promote. A new or reshaped experiment is a draft. While running, variants, weights, strategies, `max_items` and assignment cannot change and the experiment cannot be removed (`STATE_TRANSITION`, E21); labels and the metric can. Promote copies the winner's strategy and `max_items` into the placement and removes the experiment.
  - Assignment: `murmur3_32(placement_id + ":" + subject) mod 10000` over the raw row uuid; the first variant whose cumulative weight × 100 exceeds the bucket. Subject by `assignment`: `visitor` the request's new `visitor_id` (else the customer), `customer` the customer (else the visitor), `session` the session (else the visitor).
  - `recommendations.get` and `get_batch` take `visitor_id`; with a running experiment and a subject, the answer's `ab_variant` is the variant key and its strategy / `max_items` apply. Without a subject the base placement answers with `ab_variant: null`. The cache key's A/B slot is the variant key.
  - `placement.preview` takes `ab_variant` to preview one variant (an unknown key → `ab_variant` `unknown`).
- **Admin UI** (*Catalog › Placements*, `/merchandising/placements`, nav key `placements`). The list shows key, name, surface, status, strategy chips, max items and the experiment, with a row menu (edit, duplicate, pause / activate, delete), plus the built-in keys without a row (*Customize* opens the editor from the defaults). The editor at `/merchandising/placements/new` and `/{id}` has sections for general, translations, strategy chain, filters (selectors with the F13 predicate builder), diversity, display and the experiment (variants, own strategy per variant, start / stop with winner / promote). A preview pane runs `placement.preview` with the unsaved form for a chosen product or cart lines, channel, locale and variant, with explain.
- **Tests.** `apps/api/test/merchandising-placements.test.ts` (assignment vectors and split, CRUD, translations, events, audit, validation, selectors, experiment lifecycle and E21, `ab_variant` on the read path and in preview) and `apps/admin/test/placements.test.tsx`.
- **Not built.** CTR, attach rate and revenue columns and experiment results (F11.9 tracking); a check that translation locales are enabled store locales (format only); preview for order and customer contexts (F11.16/F11.17); the `merchandising_explain_recommendations` composite.


**F11.15 bundle offers as built.** No migration. Contracts: the additive recommendation fields in `packages/contracts/src/operations/recommendations.ts`; the wizard operations in `merchandising-bundle-offer.ts`. Code: `apps/api/src/merchandising/bundle-offers.ts` (cards), `bundle-offer.handlers.ts` (wizard) and `commerce-links.ts`, which calls other modules' operations in-process and fails open.

- **`pdp_bundle_offer`** is a new `DEFAULT_PLACEMENTS` key: pdp, product context, no relation types, one `promotion_offers` step, max 3.
  - The step reads F13 `promotion.offers_for_product` for the anchor and keeps the `bundle` and `buy_x_get_y` offers. For each other group it picks one partner: an active complement of the anchor first (by edge score), else the group's preview order. The partner must be visible, buyable and in stock, with a display variant.
  - The card is priced by F13 `discount.simulate` on exactly the "Add all" lines (the anchor's display variant plus the partners at their group quantity). It is the response's `bundle_offers[]` item (`kind: bundle_offer`, `promotion_id`, `type`, `label`, `items[]` with role anchor / partner, `unit_price`, `discounted_unit_price`, `items_total`, `discount`, `total`, `savings_percent`, `ends_at`, `partner_items[]` with the storefront product summary).
  - The card's discount is the engine's `scope = line` records of the offer on those lines (F13.6 line offers); an offer the engine does not apply to them gives no card. The local fallback that priced the offer's reward while F13.6 was missing is gone. The checkout half of AC-F11-15 is tested: the card's items put in a checkout give the same discount and total.
  - Any other product placement with *Display › bundle offers* (`include_bundle_offers`, default on) sets `item.bundle_offer` on an item that completes a two-group offer with the anchor.
  - The spec's `promotion.preview_bundle` does not exist, so `discount.simulate` stands in for it. Quantity tiers are not shown as cards.
- **Wizard operations** (§8.10.7, §12.5):
  - `merchandising.bundle_offer_partners` (`POST /merchandising/bundle-offer/partners`, `merchandising:read`): the anchor (product, category with subcategories, collection; scanned through the F13 catalogue port, at most 20 000 products, `truncated`), its active relations of the chosen types grouped by the target's primary category. Evidence (attach rate, lift, orders with both) comes from `copurchase_stat`, using the widest window, product level, all channels.
  - `merchandising.bundle_offer_preview` (`POST …/preview`, `merchandising:read`): the top 5 combinations by score, at the default variants' listing prices in the channel. Warnings `no_price` and `no_discount`. `margin_after_discount` is null, because cost is not readable yet.
  - `merchandising.create_bundle_offer_from_relations` (`POST /merchandising/bundle-offer`, `merchandising:write` + `discounts:write`; the §11 MCP composite `merchandising_create_bundle_offer_from_relations`) creates the F13 promotion by invoking `promotion.create`:
    - `type: bundle`, one `item_discount` rule.
    - Rewards: `percent_all` → percentage with every group `role: both`. `percent_partner` → anchor `qualifier`, partners `reward`. `fixed_price` → `bundle_reward_mode: fixed_instance_price` with per-channel `bundle_price_amount`.
    - Groups are labelled; partner labels default to product names, and a category or collection group needs a label.
    - `combines_with_catalogue` defaults to false (protects sale items). `show_on_storefront: true`.
    - `metadata.created_from = { module: "F11", anchor, relation_ids (≤ 200), placements }`.
    - The promotion stays a draft unless `activate`; the spec's composite returns a draft and activates through `promotion_activate`.
    - Placements are recorded only in the metadata: `pdp_bundle_offer`, `pdp_fbt` and `cart_fbt` show every live offer anyway.
- **Admin:** *Create bundle offer* on the related products of a product, on the Merchandising overview and on *New promotion* (template choice and the bundle type), where it opens the created promotion (`BundleOfferButton`, `apps/admin/src/features/merchandising/components/bundle-offer-wizard.tsx`, messages `merch.bundle_offer.*`). It is a five-step dialog over the page (anchor this product / its category / a collection; without a starting product any product, category or collection, partners per group with whole category or only these products, reward with the preview table, storefront label / placements / channels / combinability, review with start, end, most times in one order and budget per channel → *Save as draft* / *Activate*). With no channel checked the wizard sends every channel of the store, because a promotion runs only in the channels it names. Without `discounts:write` the last step explains the missing permission.
- **Tests:** `apps/api/test/merchandising-bundle-offers.test.ts` (AC-F11-15 card and `item.bundle_offer`, partners, preview, AC-F11-16, permissions, MCP name) and `apps/admin/test/merch-bundle-offer.test.tsx`.
- **Not built:**
  - The PDP widget mock.
  - A recommendation cache purge on promotion changes: the cached answer lives out its TTL.

**F11.16 cart nudges as built.** Pure helpers in `apps/api/src/merchandising/nudges.ts`; the pipeline in `recommend.ts`.

- **`threshold_fillers`** (§8.11.3) is a new source; `cart_threshold_fillers` is a new `DEFAULT_PLACEMENTS` key (cart, complementary / accessory / FBT / spare part / add-on, min 1, max 6).
  - The gap is the smallest missing amount among the F13 near-miss hints (`discount.simulate` on the cart lines; subtotal thresholds) and F17 `shipping.free_shipping_threshold` (channel slug, the cart's discounted subtotal).
  - Candidates are the cart's relations priced in `[missing, missing × filler_price_slack]`. Candidates outside the window are filtered with the new reason `threshold_price`.
  - Score is `0.6 × relation score + 0.4 × closeness`. The reason is `threshold_filler` (`merch.reason.threshold_filler`, "Add {missing} for {reward}").
  - The answer's `progress` is `{ kind, source_id, threshold, current, missing, ratio, reward_label, message_key }`, with `merch.nudge.free_shipping` or `merch.nudge.a_discount` for the reward.
  - No gap: the step is skipped with `no_gap` and there is no progress.
  - Settings: `merchandising_settings.cart_nudges` (`enabled`, `filler_price_slack` 1.5, `max_fillers` 6) caps the placement.
  - When relations give fewer fillers than the placement shows, bestsellers of the complementary categories priced in the window follow, at half their bestseller score.
- **Upgrade comparison** (§8.9.2): every `upsell` item gets `comparison { target_product_id, price_delta, attributes ≤ 6, rating_delta }`, and the response's `comparison` is the first one.
  - Attributes are those the anchor and target display variants have, differing ones first, named by slug, read from the F13 catalogue facts. The `MerchandisingProducts.storefrontAttributes` port says which of them the product types show on the storefront and which are key specifications (F06).
  - `rating_delta` is target minus anchor, from the F14 averages on the products; null while one of the two has no rating.
- **Add-on attachment** (§8.9.1): every `add_on` item gets `attachment { anchor_product_id, anchor_variant_id, anchor_line_id, quantity_per_anchor_unit, line_metadata }`.
  - Cart lines take an optional `line_id`; with one, `line_metadata` is `{ _attached_to_line_id }` for the cart line the storefront adds. The cache key includes the line ids.
- **`buy_again`** source and the customer context:
  - `account_reorder_parts` is a new `DEFAULT_PLACEMENTS` key (account, customer context, spare parts, max 8).
  - A customer context needs the signed-in customer (`INVALID_CONTEXT`, reason `customer_required`). Any context with a customer adds `buy_again`.
  - Purchases come from F18 `order.list` / `order.get` through the `MerchandisingPurchases` port: the last 10 placed, not cancelled orders. The last 5 purchased products are the customer-context anchors.
  - `buy_again` takes the `spare_part` edges from purchased products, scored by the share of the replenish cycle elapsed. The cycle is the product's `replenish_days` attribute, else its median repurchase interval, else 30 days.
  - Without a customer the step is skipped with `no_customer`.
  - The co-purchase mining run writes the intervals to `product_repurchase` (migration 0127): the median days between two purchases of the product by one customer, for products with at least 5 such intervals.
- **Admin:** the placement preview names the new skip and filter reasons.
- **Tests:** `apps/api/test/merchandising-nudges.test.ts` (helpers, AC-F11-22 with an F17 method `free_above 200.00`, qualified cart, comparison, attachment, customer context).

**Merchandising page as built (with F11.15/F11.16).** `/merchandising` is one page with tabs, following the F25 short-sidebar pattern: *Overview* · *Relation rules* (§12.4) · *Placements* (§12.6); related products stay under Products › More (§12.1 on its own page until the product page takes the card). The Overview is §12.9 without the AI budget; its health checklist came with F11.18 part 2. It shows active and suggested relation counts (`relation.list` with `include_total`), rules and placements with how many are active and how many experiments run, the five latest job runs, and links to create a rule or a placement. With it `merchandising` is no longer `planned`.

Not built yet:
- The Underperforming tab of the §12.3 suggestions inbox (see the F11.12 note below).
- §12.7 merchandising analytics (F11.9, needs F19 event tracking).
- The §12.8 sections the engine does not read yet (see the F11.18 note below).
- The AI budget of §12.9 (F11.11).

**F11.18 part 1 as built: merchandising settings.** No migration: `merchandising_settings` (0096) holds every §5.14 column. Contracts are in `packages/contracts/src/operations/merchandising-settings.ts`, handlers in `apps/api/src/merchandising/settings.handlers.ts`, and the page in `apps/admin/src/features/merchandising/pages/settings-page.tsx`.

- **Operations.** `merchandising_settings.get` (`GET /merchandising-settings`) and `merchandising_settings.update` (`PATCH`).
  - `get` answers the effective settings: the defaults (`DEFAULT_MERCHANDISING_SETTINGS`, the §5.14 values) filled in key by key under the stored row. It also returns `version`, which is 0 while the environment has no row.
  - `update` replaces each section it is given whole and leaves the rest. It takes the optional `expected_version`, creates the row on the first save, and validates the ranges of the contract.
  - `copurchase.recent_window_days` may not exceed `window_days` (`INVALID`).
  - A save that changes nothing writes no version, event or audit entry.
  - The engine's own defaults (`COPURCHASE_DEFAULTS`, `COVIEW_DEFAULTS`, `ORIGIN_WEIGHT_DEFAULTS` in `copurchase.ts`) are now the contract's, so the page and the engine show the same values.
- **Sections in this part.** Only the sections the built engine reads:
  - `reason_labels` (recommend.ts);
  - `origin_weights` and `default_cache_ttl_seconds` (recommend.ts);
  - `copurchase` and `coview` (mining.ts), including co-view's `auto_status` (default `suggested`, §8.5.2), which the engine already had;
  - `cart_nudges` (F11.16).
- **Added with F11.12 part 2.** `feedback` with `adaptive_thresholds` and `min_decisions` (5–200), read by mining.
- **Sections not in this part.** `relation_types`, `ai`, `attribution`, `post_purchase` and `request_log_sample_rate` join the operation with the slices that read them: inverse types with BR-F11-04, F11.10/11 for AI (also the `merchandising:ai` permission, which does not exist yet), F11.9 and F11.17.
- **Event and audit.** `merchandising.settings.updated` (subject: the environment) carries `{ changed_sections, version }`, with `changes` as [old, new] per section. The audit entry has the before and after rows.
- **Page.** `/merchandising/settings` is a tab of the Merchandising page (navigation child `merchandising_settings`) on the shared settings layout. It has sections for:
  - blend weights;
  - co-purchase, with *Run now* (`copurchase.run`);
  - co-view;
  - learning from reviews (`feedback`);
  - cart nudges;
  - the recommendation cache;
  - reason labels as a reason × content locale table. An empty field uses the built-in F26 text, and a locale the store no longer shows keeps its label.

  Saving sends only the changed sections with the version read. The page is read-only without `merchandising:write`.
- **Not built (part 2).** The F19 email helper (BR-F11-29/AC-F11-29) waits for F19.

**F11.18 part 2 as built: overview health (§12.9).** No migration. `merchandising_health.get` (`GET /merchandising-health`, `apps/api/src/merchandising/health.handlers.ts`) is computed on read.

- **Coverage.** Active products with at least 3 different complements. Only active relations between two active products count; F07 answers the active products and their primary category (`MerchandisingProducts.active`).
- **Without related products.** The count, and ten of them, best sellers of the last 30 days first (F22 sales), each with a link to its related products.
- **Opportunities.** Up to five category pairs from the category-level co-purchase statistics with a lift of at least `copurchase.min_lift`, where fewer than half of the source products link a product of the target category. A pair counts once, in its stronger direction. *Create rule* opens the category map with the pair filled in, over `source_category` and `target_category` in the URL. Category names come through the F08 port `MerchandisingCategories`.
- **Small store (E8).** Under 500 orders in the last completed co-purchase run, the page says there is little to learn from yet.


**F11.12 part 1 as built: suggestions inbox.** Admin only: no new operation, migration or event. It is `apps/admin/src/features/merchandising/pages/suggestions-page.tsx` over `relation.list`, `relation.approve`, `relation.reject` and `copurchase.run`.

- **Place.** `/merchandising/suggestions` is the *Suggestions* tab of the Merchandising page (navigation child `merchandising_suggestions`, before *Relation rules*). The overview's "Suggestions to review" tile links to it.
- **Tabs.** Each tab is the `source` in the URL, and each shows `status = suggested`:
  - *All suggestions*;
  - *Co-purchase* (`origin_detail = copurchase`);
  - *Co-view (alternatives)* (`origin_detail = coview`);
  - *Rules (review mode)* (`origin = rule`);
  - *AI* (`origin = ai`, empty until F11.10/F11.11).
- **Filters.** Relation type and score at least 0.25, 0.5 or 0.75. Rows are ordered by score, highest first, 50 per page with *Show more*.
- **Columns.** Product, suggested product, type, origin and score, and when it was suggested.
- **Actions.**
  - Row actions are Approve and Reject; Reject opens a dialog for the rejection reason (BR-F11-07 tombstones).
  - Bulk: Approve selected and Reject selected (one call, up to the 500 ids an operation takes).
  - The toast counts what went through and names the first refusal.
- **Empty and read-only.** The empty state offers *Recompute co-purchase*. Without `merchandising:write` there are no checkboxes or actions.

**F11.12 part 2 as built: conflicts, evidence and feedback.** No migration.

- **Conflicts.** `conflicts` on every relation, computed on read, and the `conflict` filter:
  - `complement_and_alternative`: active as a complement type and active as an alternative, in either direction;
  - `substitute`: a complement type whose co-purchase classification is `substitute` (not rejected);
  - `inverse_rejected`: active, symmetric, and rejected the other way.

  The *Conflicts* tab lists them in any status with the reasons. A live link can only be rejected there.
- **Evidence.** Row button (or `e`) opens a dialog over the page: orders and visits with both products, share, lift, the classification, and how many relation rules link the two.
- **Approve all.** For the tab and filters, after a confirmation with the count. The page repeats `relation.approve` with the filter while `remaining` is above 0 and something still goes through.
- **Type.** The type of a suggestion is a select in its row (`relation.update`). *Bought together* stays only where mining set it (BR-F11-06).
- **Filters.** Also product category, suggested product category, and suggested in the last 1, 7 or 30 days. *Group by product* puts the loaded rows under their source product.
- **Keyboard.** With a row in focus: `j`/`k`, `a`, `r`, `space`, `e`. Keys typed in a control of the row belong to the control.
- **Reject as substitute.** With `substitute_not_complement` the dialog offers to link the pair as alternatives (`create_alternative`, on by default): it creates, approves or revives the `alternative` relation of the pair.
- **Feedback (§8.7.1).** Mining counts the reviewed co-purchase and co-view edges per bucket. With at least `feedback.min_decisions` decisions and more than half rejected, new edges of the bucket start as `suggested` even when `auto_status` is `active`; edges that exist keep their status.
- **Header insights.** Share approved per source and how many buckets are held (`relation.review_stats`).
- **Not built.**
  - Underperforming tab (needs F11.9 tracking); channel filter.
  - AI thresholds, few-shot memory, auto-approve prompts and the AI budget (F11.10/F11.11).

---

## 17. Open questions

1. **NEW tables** need registry entries: `bundle_definition`, `bundle_choice_group_translation`, `recommendation_placement_translation`, `post_purchase_offer` (prefix `ppo`), `merchandising_settings`, `recommendation_daily_stat` (could move to F22 ownership).
2. **Registry semantics extended**: `relation_rule_run` generalized to all F11 jobs (`job_type`); `copurchase_stat` extended with `signal` and `level`; `product_relation` adds `origin_detail`. Confirm.
3. **F15 contract** (largely matched by F15 draft: `line_kind` bundle_parent/bundle_component, `bundle_component_ref`, `bundle_choices`, `recommendation_placement_id`): **resolved in spec review**: F15 Step 5b allocates the parent's final total to children before F12 tax, and totals sum leaf lines only (03-cross-module-contracts C-01). Still to confirm, `_rec.request_id` metadata, `_attached_to_line_id` for add-ons, `checkout.replace_line` for upgrades.
4. **F18 contract**: `fulfillment_hold_until` on `sales_order` (post-purchase window), order edit origin `post_purchase_offer`, `BUNDLE_RETURN_INCOMPLETE` validation, linked orders via `original_order_id` (registry column exists) for post-purchase.
5. **F10**: reservation not tied to a checkout line (`reserve_for_reference(reference_type, id)`) for post-purchase offers; otherwise no reservation in v1.
6. **F07**: allow system-managed listing prices for bundle variants (`price_managed_by = bundle`, read-only in UI); enforce `track_inventory = false` for bundle kind; storefront availability fields for bundles call F11.
7. **F16**: off-session charge for an existing order using the order's payment method (requires the customer's consent at checkout: `store_payment_method = off_session` or one-time post-purchase mandate). Which PSPs support this generally?
8. Should co-purchase mining be per channel by default (different markets buy differently)? v1: environment-wide with optional per-channel stats.
9. Session-based / personalized deep recommenders and image-based "shop the look" detection: future modules or app integrations via `external_app` source?
10. Should `ambiguous` multi-buy pairs (2 shirts of different colors) feed F13 quantity-tier suggestions ("customers often buy 2 — create a 2-for offer")? Nice-to-have insight.
