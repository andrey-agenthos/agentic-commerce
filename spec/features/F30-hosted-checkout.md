# F30 — Hosted Checkout

> **Spec review (2026-12-03):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **C-26, R-28**. Where they conflict with this doc, 03 wins.

> **Status:** Draft v0.1 · **Layer:** 4 Transactions (after F15, F16, F18; ships in **v1.1**, track T6-D) · **Dashboard:** Store · **Owner tables:** `hosted_checkout_settings`, `hosted_checkout_settings_translation`, `hosted_checkout_channel_settings`
> Follows `01-conventions.md` (normative) and `02-entity-registry.md` (normative). Section order per 01 §16.
>
> **Numbering.** F28 and F29 stay reserved for subscriptions and line-item options (90 §B1, §B2), which are still undecided. Hosted checkout takes F30.
>
> **Decisions behind this doc (user, 2026-12-03, 90 §B4):** hosted checkout is offered, optional next to the headless Checkout API · built by us on the public APIs only (C11), no private endpoints · merchant-configurable return URLs · **guest checkout plus optional sign-in**; hosted account pages (order history, returns, profile) are not part of it · **simple branding** (logo, colors, font, corner style); no layouts, CSS or scripts · ships **after launch, in v1.1**.

---

## 1. Summary

### 1.1 Purpose

Building a checkout is the hardest and riskiest page of a headless store: payments with redirects and 3-D Secure, VAT, shipping rules, discount codes, stock races, legal wording and accessibility. Many merchants who want our platform have a website (their own build, WordPress, Webflow, a landing page) but no developer able or willing to build that page.

F30 lets them skip it. Their site keeps the product pages and the cart. When the shopper presses **Checkout**, the site sends them to a checkout page **we host and run**, on the merchant's own subdomain (for example `checkout.acme.com`) and in the merchant's branding. The shopper enters contact details, address and delivery, pays and sees a confirmation. They are then returned to the merchant's site, or stay on our confirmation page.

```
merchant site (any)                     hosted checkout (F30, run by us)                  merchant site
┌──────────────────────┐   redirect    ┌───────────────────────────────────────────┐  return   ┌──────────────┐
│ product → add to cart│ ───────────▶  │ contact → delivery → payment → confirmation│ ───────▶ │ thank you /  │
│ (Storefront API cart)│   handoff URL │ checkout.acme.com/c/chk_…                  │  link or  │ continue     │
└──────────────────────┘   or permalink└───────────────────────────────────────────┘  redirect │ shopping     │
                                                                                               └──────────────┘
```

Everything the page does goes through the same Storefront API operations a merchant's own checkout would call: F15 checkout, F16 payments, F14 sign-in, F18 order read. F30 adds configuration, the handoff between the merchant's site and our page, cart links for sites without a cart, the page itself, and a hosted confirmation page.

### 1.2 Entry points

| Merchant has                                                                   | Entry                                                                                              | Notes                                                                     |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A storefront on our Storefront API (own build or reference storefront, 90 §B5) | `hosted_checkout.url_create` → redirect to the returned **handoff URL**                            | Carries visitor, consent, signed-in customer and return URL across (§8.2) |
| Same, but no time for the SDK call                                             | Plain link `https://{host}/c/{checkout_id}`                                                        | Works for guest checkouts only; no visitor or customer continuity         |
| A website without a cart (landing page, blog, Instagram bio, email)            | **Cart permalink** `https://{host}/cart/{channel}?items=…` or the dashboard's "Buy button" snippet | Creates a checkout and opens it (§8.7)                                    |
| An abandoned-cart email (F19)                                                  | Recovery link on the checkout host                                                                 | When the channel's recovery links target hosted checkout (§8.10)          |

### 1.3 In scope

1. Environment-level enablement with a readiness check, and per-channel switches.
2. **Checkout host** per channel: a verified `checkout`-kind custom domain (F02), else the environment's platform host.
3. **Handoff**: signed, single-use, 10-minute token that opens a checkout on the host and carries the signed-in customer, visitor/session/consent context, locale and return URL.
4. **Cart permalinks** and a buy-button snippet for sites without a cart.
5. The **hosted checkout page**: one page with three sections (contact, delivery, payment), order summary, discount codes, gift cards, store credit and loyalty (when the shopper is signed in), terms, captcha, express wallets (Apple Pay, Google Pay, PayPal) where the gateway supports them.
6. **Optional sign-in** using the login methods the merchant enabled in F14, to prefill addresses and use store credit and loyalty. Guest checkout stays possible if the channel allows it (F15 `allow_guest_checkout`).
7. Payment with every F16 method, including redirect and asynchronous methods (BLIK, Przelewy24, PayU, bank redirects, 3-D Secure), with the return handled on the host.
8. **Confirmation**: our hosted order page (default), or a redirect to a merchant URL with the order token.
9. **Simple branding**: logo, icon, nine colors with contrast checks, a font from a closed list, corner style, header alignment and a short translatable notice. Defaults come from F05 store branding.
10. Localization of every platform text (F26 namespace `hosted_checkout`), merchant text overrides through F26 storefront messages, and product content in the checkout locale (F05).
11. Analytics continuity: the Storefront API calls of the page carry the visitor, session and consent context, so F19 auto-capture and F22 sessions see one journey across both domains.
12. Admin API, MCP tools, and the dashboard settings page with live preview and a link builder.

### 1.4 Out of scope

| Item                                                                              | Where / when                                                                                                                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hosted customer account pages** (order history, returns, address book, profile) | Not decided; §17 Q1. The hosted order page shows one order by token, nothing more                                                                 |
| Custom CSS, HTML, fonts files, merchant JavaScript, tracking pixels on the page   | Never in v1: PCI DSS script control on payment pages (§14) and accessibility guarantees. Ad platforms receive events server-side (F22 forwarding) |
| Layout changes (field order, extra steps, custom fields)                          | v2 at the earliest; F27-style sections were considered and rejected for v1.1 (decision 2026-12-03)                                                |
| Hosted cart page, mini-cart widget, product pages                                 | The merchant's site owns browsing and the cart. A drop-in cart widget is §17 Q3                                                                   |
| Post-purchase upsell on the confirmation page                                     | F11 post-purchase upsell is built for custom checkouts first; §17 Q4                                                                              |
| Payment links for draft orders / unpaid orders                                    | F18 owns them; they may reuse the checkout host later (§17 Q5)                                                                                    |
| Subscriptions, line-item options                                                  | F28 / F29 when decided                                                                                                                            |
| A/B tests of the checkout                                                         | Later                                                                                                                                             |

---

## 2. Dependencies

### 2.1 Requires

| Module | What F30 needs                                                                                                                                                                                                         |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F02    | `environment_domain` of kind `checkout` (verification, TLS, primary per environment, `environment.domain.*` events); the environment's **platform checkout host** (C-26 a); audit (S-01)                               |
| F04    | Storefront API gateway, publishable keys, a **managed publishable key** per environment (C-26 b), operation registry (Admin, Storefront, MCP), outbox, rate limits, bot-protection config (C-11), surrogate cache tags |
| F05    | Channels, channel locales, `channel.url_templates`, `allowed_origins`, store branding (`logo_asset_id`, `icon_asset_id`, `brand_colors`), `legal_links`, `legal_name`, content translations                            |
| F09    | Logo and icon assets and their delivery URLs; `asset_usage.sync` (S-06)                                                                                                                                                |
| F14    | Login methods and `customer.token_create`; **token exchange** for the handoff (C-26 d)                                                                                                                                 |
| F15    | All checkout Storefront operations (§9.2 of F15), `channel_checkout_settings`, problems catalog (§8.6), recovery tokens (§8.11), automatic completion (§8.9), express checkout (§8.13)                                 |
| F16    | `payment.methods_list`, `payment.gateway_initialize`, `payment.transaction_initialize` / `transaction_process`; return URL allow-list (C-26 c); wallet domain registration (C-26 e)                                    |
| F18    | `order.get_by_token` for the hosted order page                                                                                                                                                                         |
| F19    | Auto-capture from Storefront API headers `X-Visitor-Id`, `X-Session-Id`, `X-Consent` (BR-F19-140); recovery messages                                                                                                   |
| F26    | Message namespace `hosted_checkout`, storefront message overrides (BR-F26-61), formatting                                                                                                                              |

### 2.2 Consumed by

| Module         | Usage                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------- |
| Merchant sites | Send shoppers to the host; receive them back                                                  |
| F15            | Recovery URLs point at the host when the channel's recovery target is hosted checkout (§8.10) |
| F19            | Recovery and transactional emails link to the host and the hosted order page                  |
| F25            | Setup guide task _Connect your storefront_ accepts hosted checkout; settings navigation       |
| F22            | Checkout funnel reports include the `surface = hosted` dimension (§10.3)                      |
| MCP clients    | Configure hosted checkout, build cart permalinks for campaigns                                |

---

## 3. Concepts & glossary

| Term                        | Definition                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hosted checkout**         | The checkout web page we run for an environment. It is a platform-operated client of the public Storefront API, like any merchant storefront, with no privileged access.            |
| **Checkout host**           | The hostname the page is served on for a channel: the channel's chosen `checkout` domain, else the environment's primary `checkout` domain, else the platform checkout host (§8.1). |
| **Platform checkout host**  | `{env-handle}.checkout.<platform-domain>`, assigned by F02 to every environment. Always works, needs no DNS.                                                                        |
| **Handoff**                 | Moving a shopper from the merchant's site to the host for one checkout. Done with a **handoff URL** that carries a signed **handoff token** in the URL fragment.                    |
| **Handoff token**           | `hco1.` signed token: checkout ID, optional customer, visitor/session/consent context, locale, return URL; 10 minutes; single use.                                                  |
| **Cart permalink**          | A URL that names variants and quantities. Opening it creates a new checkout and shows it. For sites without a cart.                                                                 |
| **Store URL**               | Where "Return to store" and the logo link go.                                                                                                                                       |
| **Cart URL**                | Where "Back to cart" goes. If unset, the link is not shown, because the hosted page does not edit the cart's product choice beyond quantities and removal.                          |
| **Return URL**              | Per-visit override from the handoff (`return_to`), used for "Continue shopping" after the order. Must be on an allowed origin.                                                      |
| **Hosted order page**       | `/o/{order_token}` on the host: confirmation right after payment, and the page linked from the order confirmation email when the merchant has no order page of their own.           |
| **Managed publishable key** | A publishable key F30 creates for the environment and uses for all page traffic. Merchants can see it but cannot revoke it while hosted checkout is enabled.                        |
| **Readiness**               | The conditions an environment must meet before hosted checkout can be enabled (§8.11).                                                                                              |

---

## 4. User stories

### 4.1 Merchant admin

- **US-F30-01** I don't have a developer. I enable hosted checkout, add `checkout.mybrand.pl` as a domain, upload my logo, and put "Buy now" buttons generated by the dashboard on my WordPress site. Shoppers can pay the same day.
- **US-F30-02** Before enabling, I see what is missing (no payment method in the `PL – PLN` channel, no privacy policy link) and fix it from the checklist.
- **US-F30-03** I pick colors and a font and see the checkout update in the preview on desktop and mobile. If the button text is unreadable on my accent color, the dashboard tells me and won't save it.
- **US-F30-04** After payment I want shoppers back on my own thank-you page, so I set a redirect URL with the order number in it.
- **US-F30-05** My `DE – EUR` channel sells under another brand domain, so it uses `checkout.mybrand.de`.

### 4.2 Developer

- **US-F30-10** My Next.js storefront keeps its own cart. On "Checkout" I call `getHostedCheckoutUrl(checkoutId, { returnTo })` from the SDK and redirect. A signed-in customer stays signed in on the hosted page; analytics show one session.
- **US-F30-11** I can switch a channel back to my own checkout later without changing data: the checkout object is the same.

### 4.3 Shopper

- **US-F30-20** I go from the shop to a checkout that looks like the shop, on the shop's domain, in my language and currency.
- **US-F30-21** I can buy as a guest, or sign in with a code sent to my email to use my saved address and store credit.
- **US-F30-22** I pay with BLIK. If my bank app takes a while or I close the browser, the order is still created and I get the confirmation email.
- **US-F30-23** I can use the whole checkout with a keyboard and a screen reader.

### 4.4 Marketer

- **US-F30-30** I put a link in an Instagram bio and a newsletter that opens checkout with the bundle and a discount code already applied.
- **US-F30-31** Abandoned-cart emails bring the shopper straight back to their checkout on the hosted page.

### 4.5 AI agent via MCP

- **US-F30-40** "Make a checkout link for 2 × the navy tie and 1 × the pocket square in the PL channel with code WELCOME10." The agent calls `hosted_checkout_permalink_build` and returns the URL; nothing is created until a shopper opens it.
- **US-F30-41** "Is hosted checkout ready to turn on?" The agent calls `hosted_checkout_readiness` and lists what is missing.

---

## 5. Data model

All tables are environment-scoped (E), carry the standard columns of 01 §4 unless noted, and are created by F30 migrations.

### 5.1 `hosted_checkout_settings` (1:1 environment)

| Column                              | Type        | Null | Default       | Constraints / FK                                                                                     | Description                                                                   |
| ----------------------------------- | ----------- | ---- | ------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `environment_id`                    | uuid        | N    |               | PK; FK → `environment.id` ON DELETE CASCADE                                                          |                                                                               |
| `status`                            | text        | N    | 'disabled'    | enum(disabled\|enabled)                                                                              | §7.2. Enabling runs the readiness check (§8.11)                               |
| `enabled_at`                        | timestamptz | Y    |               |                                                                                                      | Last enable                                                                   |
| `publishable_key_id`                | uuid        | Y    |               | FK → `api_key.id`; key type `publishable`, `managed_by = 'hosted_checkout'`                          | Created on first enable (C-26 b)                                              |
| **Branding**                        |             |      |               |                                                                                                      |                                                                               |
| `logo_asset_id`                     | uuid        | Y    |               | FK → `asset.id` (image, ≥ 120 px high)                                                               | NULL → F05 `store_settings.logo_asset_id` → store name as text                |
| `logo_height_px`                    | smallint    | N    | 32            | 20–64                                                                                                | Rendered logo height (desktop)                                                |
| `icon_asset_id`                     | uuid        | Y    |               | FK → `asset.id` (square ≥ 192 px)                                                                    | Favicon. NULL → F05 `icon_asset_id`                                           |
| `colors`                            | jsonb       | N    | `{}`          | keys ⊆ {background, surface, text, muted_text, accent, accent_text, header, header_text, error}; each `^#[0-9A-Fa-f]{6}$` | Missing keys inherit (§8.8)                                                   |
| `font`                              | text        | N    | 'system_sans' | enum(system_sans\|system_serif\|inter\|work_sans\|lora\|source_serif\|barlow)                          | Self-hosted on the host; no third-party font requests                         |
| `corner_style`                      | text        | N    | 'rounded'     | enum(sharp\|rounded\|pill)                                                                           | Inputs and buttons: 0 / 8 / 999 px radius                                     |
| `header_alignment`                  | text        | N    | 'center'      | enum(left\|center)                                                                                   |                                                                               |
| `notice` [T]                        | text        | Y    |               | ≤ 280 chars; inline markdown: bold, italic, links (https)                                            | Shown above the order summary (e.g. "Orders before 2 pm ship today")          |
| `summary_on_mobile`                 | text        | N    | 'collapsed'   | enum(collapsed\|expanded)                                                                            | Order summary on narrow screens (§8.4.1)                                          |
| `show_express_checkout`             | boolean     | N    | true          |                                                                                                      | Show wallet buttons when F16 offers them                                      |
| **Links & pages**                   |             |      |               |                                                                                                      |                                                                               |
| `cart_permalinks_enabled`           | boolean     | N    | false         |                                                                                                      | §8.7                                                                          |
| `permalink_max_lines`               | smallint    | N    | 20            | 1–50                                                                                                 | Also bounded by F15 `max_lines`                                               |
| `order_page_enabled`                | boolean     | N    | true          |                                                                                                      | `/o/{order_token}` available (§8.6)                                           |
| `order_page_ttl_days`               | smallint    | N    | 90            | 1–365                                                                                                | After this the page answers "This link has expired" (order data stays in F18) |
| `version`                           | integer     | N    | 1             |                                                                                                      | Optimistic concurrency                                                        |
| `updated_at`                        | timestamptz | N    | now()         |                                                                                                      |                                                                               |
| `updated_by_type` / `updated_by_id` | actor_ref   | Y    |               |                                                                                                      |                                                                               |

Row created on first read or write (lazy) with defaults. Not cloned to other environments except by F02 configuration promotion (§17 Q6).

### 5.2 `hosted_checkout_settings_translation`

Per 01 §12. One row per (environment, locale).

| Column           | Type        | Null | Default | Constraints / FK                                                          | Description |
| ---------------- | ----------- | ---- | ------- | ------------------------------------------------------------------------- | ----------- |
| `environment_id` | uuid        | N    |         | PK part; FK → `hosted_checkout_settings.environment_id` ON DELETE CASCADE |             |
| `locale`         | text        | N    |         | PK part; must be a content locale of the environment (F05)                |             |
| `notice`         | text        | Y    |         | as §5.1                                                                   |             |
| `updated_at`     | timestamptz | N    | now()   |                                                                           |             |

### 5.3 `hosted_checkout_channel_settings` (1:1 channel)

| Column                              | Type        | Null | Default       | Constraints / FK                                                                                                                                                              | Description                                                                                                                            |
| ----------------------------------- | ----------- | ---- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `channel_id`                        | uuid        | N    |               | PK; FK → `channel.id` ON DELETE CASCADE                                                                                                                                       |                                                                                                                                        |
| `environment_id`                    | uuid        | N    |               |                                                                                                                                                                               |                                                                                                                                        |
| `enabled`                           | boolean     | N    | true          |                                                                                                                                                                               | Effective only while the environment is `enabled`                                                                                      |
| `domain_id`                         | uuid        | Y    |               | FK → `environment_domain.id` ON DELETE SET NULL; same environment; kind `checkout`                                                                                            | NULL → environment's primary checkout domain → platform host (§8.1)                                                                    |
| `store_url`                         | text        | Y    |               | https, ≤ 2048                                                                                                                                                                 | NULL → F05 channel storefront base URL → `store_settings.storefront_url`. If all are NULL the "Return to store" link is hidden         |
| `cart_url`                          | text        | Y    |               | https, ≤ 2048                                                                                                                                                                 | NULL → no "Back to cart" link                                                                                                          |
| `confirmation_mode`                 | text        | N    | 'hosted_page' | enum(hosted_page\|redirect)                                                                                                                                                   | §8.6                                                                                                                                   |
| `success_url_template`              | text        | Y    |               | required iff `confirmation_mode = redirect`; https; placeholders `{order_token}`, `{order_number}`, `{checkout_id}`, `{locale}` (F05 §5.2.1 syntax); origin ∈ allowed origins | Merchant thank-you page                                                                                                                |
| `allowed_return_origins`            | text[]      | N    | '{}'          | ≤ 20 https origins (scheme + host + optional port)                                                                                                                            | Extra origins for `return_to` and the success URL. The origins of `store_url`, `cart_url` and F05 `allowed_origins` are always allowed |
| `recovery_target`                   | text        | N    | 'auto'        | enum(auto\|storefront\|hosted_checkout)                                                                                                                                       | §8.10                                                                                                                                  |
| `version`                           | integer     | N    | 1             |                                                                                                                                                                               |                                                                                                                                        |
| `updated_at`                        | timestamptz | N    | now()         |                                                                                                                                                                               |                                                                                                                                        |
| `updated_by_type` / `updated_by_id` | actor_ref   | Y    |               |                                                                                                                                                                               |                                                                                                                                        |

Row created by the `channel.created` consumer and lazily for existing channels.

### 5.4 Not stored

- **Handoff tokens** are stateless (HMAC, per-environment key in the secret store, rotated with F15's recovery key schedule). Single use is enforced with the token's `jti` in Redis for 15 minutes.
- **Previews** (§9.1 `hosted_checkout.preview_create`) are kept in Redis for 1 hour.
- The page keeps no shopper data of its own: the checkout, customer and order stay in F15, F14 and F18. Its cookie holds only the redeemed context (§8.3).

### 5.5 ER diagram

```mermaid
erDiagram
    environment ||--o| hosted_checkout_settings : configures
    hosted_checkout_settings ||--o{ hosted_checkout_settings_translation : "notice per locale"
    hosted_checkout_settings }o--o| api_key : "managed publishable key"
    hosted_checkout_settings }o--o| asset : "logo / icon"
    channel ||--o| hosted_checkout_channel_settings : "per channel"
    hosted_checkout_channel_settings }o--o| environment_domain : "checkout host"
```

---

## 6. Business rules & invariants

### 6.1 Enablement & access

- **BR-F30-01** Hosted checkout serves a channel only when `hosted_checkout_settings.status = enabled` **and** `hosted_checkout_channel_settings.enabled` **and** the channel is active. Otherwise every page on the host for that channel answers with the "Checkout unavailable" page (HTTP 503 for the page, `HOSTED_CHECKOUT_DISABLED` for API ops), showing the store URL if known.
- **BR-F30-02** Enabling requires every readiness check of §8.11 marked _blocking_ to pass (`HOSTED_CHECKOUT_NOT_READY {missing[]}`). Warnings do not block.
- **BR-F30-03** All page traffic uses the managed publishable key. It is channel-unrestricted inside its environment, cannot be revoked or deleted by members while the status is `enabled` (`API_KEY_MANAGED`), and is rotated by the platform without downtime (old and new keys overlap 24 h).
- **BR-F30-04** The page calls only public Storefront operations. It holds no secret key, app token or Admin permission (C11). Any feature that would need one is out of scope for F30 and needs a public operation first.
- **BR-F30-05** Disabling does not touch checkouts. In-flight payments still finish through F15 automatic completion (§8.9 of F15) and the shopper is told by email.

### 6.2 Host

- **BR-F30-10** A channel's `domain_id` must reference an `active` domain of kind `checkout` in the same environment (`DOMAIN_INVALID`). When that domain leaves `active`, the channel falls back to the next host in §8.1 and a warning appears in settings.
- **BR-F30-11** A request whose host does not belong to the environment of the checkout, or to the channel's host set (custom domain, primary, platform host), is answered with 404. The platform host always resolves, so links already sent stay valid when a domain is added or removed.
- **BR-F30-12** Non-production environments are served only on their platform host, show a persistent "Test checkout: no real payments" banner, and send `X-Robots-Tag: noindex` (production sends it too, on every page).

### 6.3 Handoff

- **BR-F30-20** `hosted_checkout.url_create` is authorized exactly like `checkout.get` (F15 BR-F15-12): publishable key of the checkout's environment and channel; customer token when the checkout is attached to a customer.
- **BR-F30-21** A handoff token is valid for 10 minutes and once. Replays answer `HANDOFF_ALREADY_USED`. The page drops the fragment from the address bar (`history.replaceState`) after redemption, so reloads use the cookie, not the token.
- **BR-F30-22** If the token names a customer, redemption issues a customer token for that customer only when the checkout is still attached to the same customer (`CHECKOUT_OWNED_BY_OTHER_CUSTOMER` otherwise). The issued session has `auth_method = token_exchange`, audience = the checkout host, access TTL from F14 settings, and a refresh TTL of at most 2 hours. It cannot be exchanged again.
- **BR-F30-23** `return_to` must be an absolute https URL whose origin is allowed (§5.3 `allowed_return_origins` plus implicit origins), else `RETURN_URL_NOT_ALLOWED`. No open redirects: every redirect the page performs goes to the store URL, cart URL, an allowed `return_to`, the rendered success URL, or a PSP action URL returned by F16.
- **BR-F30-24** A plain link `/c/{checkout_id}` without handoff works for **guest** checkouts only. A customer-owned checkout opened that way shows the sign-in panel and nothing else until the shopper signs in as that customer (F15 BR-F15-12 holds: no data is shown first).

### 6.4 Checkout behaviour

- **BR-F30-30** The page offers what F15 settings allow and nothing more: guest checkout per `allow_guest_checkout`, fields per `require_phone`, `company_field`, `vat_id_field`, billing address per `require_billing_address`, gift message and gift wrap, PO number, terms mode, number of codes and gift cards, store credit. F30 adds no checkout setting of its own.
- **BR-F30-31** Line editing on the page is limited to quantity changes and removal. Adding products is only possible through permalinks and F11 placements are not shown (§17 Q4).
- **BR-F30-32** Every F15 problem (§8.6 of F15) has a placement and message on the page (§8.4). Blocking problems disable the pay button and point to the field that fixes them.
- **BR-F30-33** The pay button label follows the jurisdiction of the channel's default country where the law requires explicit wording: message key `hosted_checkout.pay_button.obligation` ("Order with obligation to pay", DE `Zahlungspflichtig bestellen`) for DE/AT, `hosted_checkout.pay_button.default` ("Place order", true for cash on delivery as well as for a card) elsewhere. Merchants can override the text per locale (F26) but not remove the obligation wording in DE/AT (`MESSAGE_OVERRIDE_REQUIRED_WORDING`).
- **BR-F30-34** Legal links in the footer come from F05 `legal_links` (terms, privacy, returns, shipping, imprint, withdrawal form) in the checkout locale. Terms acceptance follows F15 `terms_mode`.
- **BR-F30-35** Express wallets appear only when F16 offers the method for the checkout **and** the checkout host is registered with the gateway for that wallet (C-26 e). Otherwise they are hidden; no error is shown to the shopper.

### 6.5 Sign-in

- **BR-F30-40** The sign-in panel offers the methods enabled in F14 customer account settings, in this order: email code (OTP), magic link, passkey, password, social providers. Signing in calls `customer.token_create` (or the passwordless equivalents) with `checkout_id`, so F15 attaches the checkout and applies its merge rules.
- **BR-F30-41** Sign-up is not offered on the page. A guest can tick "Create an account with this email" when F14 allows post-purchase account claim; F14 sends the claim email after the order.
- **BR-F30-42** Signing out on the page detaches the checkout (F15 `checkout.customer_detach`) and clears the host cookie. It does not sign the shopper out of the merchant's site.

### 6.6 Confirmation & return

- **BR-F30-50** After completion the page either shows the hosted order page or redirects (303) to the rendered `success_url_template`. If the rendered URL's origin is no longer allowed, it shows the hosted order page instead and records a settings warning.
- **BR-F30-51** The hosted order page reads the order with `order.get_by_token` (F18). Addresses are masked unless the visitor is the shopper who just paid (cookie bound to the completed checkout) or a signed-in owner. It never shows other orders.
- **BR-F30-52** When `order_page_enabled` and the channel has no F05 `order_status` URL template, F05 resolves `order_status` to `https://{host}/o/{order_token}` (C-26 f), so confirmation emails always contain a working link.

### 6.7 Branding & content

- **BR-F30-60** Saved colors must pass the contrast rules of §8.8 (`CONTRAST_TOO_LOW {pair, ratio, minimum}`). Inherited F05 colors that fail are replaced at render time by the platform's neutral pair and listed as a warning.
- **BR-F30-61** Merchants cannot add scripts, styles, iframes or HTML. The notice accepts only the inline markdown of §5.1; links open in a new tab with `rel="noopener noreferrer"`.
- **BR-F30-62** Logo and icon assets are registered with F09 `asset_usage.sync` (owner `hosted_checkout_settings`, fields `logo`, `icon`). Deleting a used asset follows F09 rules (blocked or detached with warning).

### 6.8 Links

- **BR-F30-70** Cart permalinks work only when `cart_permalinks_enabled`. They never attach a customer and never apply anything a shopper could not apply themselves: a `code` goes through `checkout.promo_code_add` with all its F13 rules.
- **BR-F30-71** Each permalink open creates a **new** checkout, unless the visitor already has an active checkout created from the same permalink in the last 30 minutes (same normalized items and code, same visitor cookie), which is reused. This stops reload loops from creating carts.

---

## 7. State machines

### 7.1 Shopper flow on the host

```mermaid
stateDiagram-v2
    [*] --> Opening : handoff URL / plain link / permalink / recovery link
    Opening --> Unavailable : disabled, wrong host, expired or completed by someone else
    Opening --> SignInRequired : customer-owned checkout without session
    SignInRequired --> Checkout : signed in as owner
    Opening --> Checkout : context ready
    state Checkout {
        [*] --> Contact
        Contact --> Delivery : email or customer set
        Delivery --> Payment : address + delivery valid (or no shipping)
        Payment --> Delivery : edit
        Delivery --> Contact : edit
    }
    Checkout --> Paying : Pay (no blocking problems)
    Paying --> PspAction : redirect / 3DS / wallet / BLIK confirm
    PspAction --> Processing : return to host
    Paying --> Processing : immediate result
    Processing --> Confirmation : order created
    Processing --> Checkout : payment failed or problems (message shown)
    Processing --> PendingNotice : still pending after 60 s
    PendingNotice --> Confirmation : order created later (email + order page)
    Confirmation --> [*] : continue shopping / redirect
```

Sections are on one page; the state names the section that is open. Completed sections collapse into a summary with an "Edit" link.

### 7.2 Environment status

```mermaid
stateDiagram-v2
    [*] --> disabled
    disabled --> enabled : hosted_checkout.enable (readiness passes)
    enabled --> disabled : hosted_checkout.disable
    enabled --> enabled : settings update
```

When a blocking readiness check fails while enabled (for example the last payment method of a channel is removed), the status stays `enabled`, the affected channel shows "Checkout unavailable" for new visits, and a dashboard problem is raised (F25 notifications) instead of switching the whole environment off.

---

## 8. Algorithms & computations

### 8.1 Checkout host resolution

```
host_for(channel):
  cs = hosted_checkout_channel_settings(channel)
  if cs.domain_id and domain(cs.domain_id).status = 'active': return domain.hostname
  p = primary active environment_domain(env, kind='checkout')
  if p: return p.hostname
  return F02.platform_host(env, kind='checkout')          # {env-handle}.checkout.<platform-domain>

hosts_for(channel) = { host_for(channel), F02.platform_host(env, 'checkout') } ∪ { cs.domain hostname if active }
```

The host map (hostname → environment, channel set) is cached at the edge of the hosted checkout service and purged on `environment.domain.*`, `hosted_checkout.*` and `channel.*` events.

### 8.2 Handoff URL creation

```
hosted_checkout.url_create(checkout_id, return_to?, locale?, request):
  c = F15.checkout_get_authorized(checkout_id, request)            # BR-F30-20; NOT_FOUND on mismatch
  s = settings(env); cs = channel_settings(c.channel_id)
  if s.status != 'enabled' or !cs.enabled:  error HOSTED_CHECKOUT_DISABLED
  if c.status = 'completed':                error CHECKOUT_ALREADY_COMPLETED
  if c.status = 'expired':                  error CHECKOUT_EXPIRED
  if count(c.lines) = 0:                     error CHECKOUT_EMPTY
  if return_to and origin(return_to) ∉ allowed_origins(cs): error RETURN_URL_NOT_ALLOWED
  claims = {
    v: 1, env: env.id, ch: c.channel_id, c: c.id,
    cu: request.customer_token ? c.customer_id : null,
    vid: header X-Visitor-Id, sid: header X-Session-Id, cn: header X-Consent,
    rt: return_to, lc: locale ?? c.locale,
    jti: random(128 bits), iat: now, exp: now + 10 min }
  token = "hco1." + b64url(json(claims)) + "." + b64url(HMAC_SHA256(env.handoff_key, header.payload))
  return { url: "https://" + host_for(c.channel_id) + "/c/" + c.id + "#h=" + token, expires_at: claims.exp }
```

The token is in the **fragment**, so it never reaches server logs, proxies or `Referer` headers. The SDK helper `getHostedCheckoutUrl(checkoutId, opts)` wraps the call.

### 8.3 Handoff redemption (on the host)

```
on GET /c/{checkout_id}:
  page loads; script reads fragment h; if present:
    POST /api/handoff { checkout_id, token: h }        # same-origin route of the hosted checkout service
      → Storefront op hosted_checkout.handoff_redeem(token) with managed key
      verify signature, v, exp            → INVALID_TOKEN / TOKEN_EXPIRED
      claims.c == checkout_id and claims.env == env(host)   else INVALID_TOKEN
      SETNX handoff:{jti} TTL 15 min      → HANDOFF_ALREADY_USED
      c = checkout(claims.c); require active
      customer_token = null
      if claims.cu:
         require c.customer_id == claims.cu                   # BR-F30-22
         customer_token = F14.customer_token_exchange(claims.cu, audience = host, source = 'hosted_checkout_handoff')
      return { checkout_id, customer_token?, context: {vid, sid, cn, rt, lc} }
    set cookie hco_{checkout_id} = sealed(context + customer_token)   # HttpOnly, Secure, SameSite=Lax, host-only, path=/
    history.replaceState(drop fragment)
  else if cookie present: use it
  else: anonymous context (new visitor id per F19 SDK rules, consent unknown → F19 default consent mode)

every Storefront call from the page carries:
  publishable key = managed key, Authorization = customer token (if any),
  X-Visitor-Id = context.vid, X-Session-Id = context.sid, X-Consent = context.cn, X-Sdk = hosted-checkout/<version>
```

If consent is unknown (plain link or permalink), the page shows **no consent banner of its own**: it sends no `X-Consent` header and F19 applies the environment's default consent mode for that visitor (BR-F19-12). The merchant's site remains responsible for asking.

### 8.4 Section and problem mapping

```
open_section(c):
  if c.status = 'completed':                                   return confirmation
  if !c.email and (!c.customer_id or EMAIL_REQUIRED ∈ problems): return contact
  if c.is_shipping_required and (!c.shipping_address or !valid(c.delivery)): return delivery
  if billing_required(c) and !c.billing_address:               return payment      # billing block sits in payment
  return payment
```

| F15 problem (§8.6 of F15)                                                                                                                                                                                                       | Shown in                                                                       | Pay button                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| `EMPTY_CHECKOUT`                                                                                                                                                                                                                | Whole page: "Your cart is empty" + Return to store                             | Hidden                                |
| `INSUFFICIENT_STOCK`, `PREORDER_LIMIT_REACHED`, `VARIANT_NOT_AVAILABLE`, `VARIANT_DELETED`, `EARLY_ACCESS_REQUIRED`, `QUANTITY_LIMIT_EXCEEDED`, `PRICE_UNAVAILABLE`, `GIFT_UNAVAILABLE`, `BUNDLE_INCOMPLETE`, `NOT_DELIVERABLE` | Order summary, on the line, with "Remove" / "Set to N" where applicable        | Disabled                              |
| `PRICE_CHANGED`                                                                                                                                                                                                                 | Order summary banner; "Accept new prices" when policy requires acknowledgement | Disabled until accepted (if required) |
| `EMAIL_REQUIRED`, `LOGIN_REQUIRED`, `CUSTOMER_DISABLED`                                                                                                                                                                         | Contact section (sign-in panel for login)                                      | Disabled                              |
| `SHIPPING_ADDRESS_REQUIRED`, `SHIPPING_ADDRESS_INCOMPLETE`, `ADDRESS_INVALID`, `PHONE_REQUIRED`, `COUNTRY_NOT_SERVED`                                                                                                           | Delivery section, field errors in the address form                             | Disabled                              |
| `DELIVERY_METHOD_REQUIRED`, `DELIVERY_METHOD_INVALID`, `PICKUP_POINT_REQUIRED`, `EXTERNAL_SHIPPING_UNAVAILABLE`                                                                                                                 | Delivery section, method list                                                  | Disabled                              |
| `BILLING_ADDRESS_REQUIRED`, `TERMS_NOT_ACCEPTED`, `PO_NUMBER_REQUIRED`                                                                                                                                                          | Payment section, on the field                                                  | Disabled                              |
| `VOUCHER_INVALIDATED`, `GIFT_CARD_INVALIDATED`, `STORE_CREDIT_UNAVAILABLE`, `LOYALTY_POINTS_REDUCED`                                                                                                                            | Under the code / tender field, with the F13 or F20 hint                        | Per problem severity                  |
| `MINIMUM_ORDER_AMOUNT_NOT_REACHED`, `MAXIMUM_ORDER_AMOUNT_EXCEEDED`                                                                                                                                                             | Order summary banner with the amount missing or over                           | Disabled                              |
| `TAX_CALCULATION_FAILED`                                                                                                                                                                                                        | Payment section banner "We can't calculate tax right now" + retry              | Disabled                              |
| `TAX_ESTIMATED`                                                                                                                                                                                                                 | Small note next to the tax total                                               | Unaffected                            |
| `PAYMENT_PENDING`, `PAYMENT_INSUFFICIENT`, `PAYMENT_EXCEEDS_TOTAL`                                                                                                                                                              | Payment section (§8.5 handles the flow)                                        | Per problem severity                  |
| `CAPTCHA_REQUIRED`                                                                                                                                                                                                              | Captcha widget above the pay button                                            | Enabled after solving                 |

Unknown problem codes (added later in F15) render a generic banner using the problem's `message` and disable the pay button if `severity = blocking`.

#### 8.4.1 Step by step

The sections are numbered steps in one column: contact, delivery (left out when nothing is shipped) and payment. One step is open at a time.

- **Which step is open:** `open_section(c)`, unless the shopper pressed _Edit_ on a finished step. A step that has not been reached shows only its number and name.
- **Finished step:** a check in place of the number, what was entered (email; name, phone, address, delivery method and price) and _Edit_. Its fields stay on the page but cannot be focused.
- **Contact** has the email and _Continue_.
- **Delivery** has the address and _Continue to payment_. The delivery methods appear once the address is saved. When the address has exactly one method it is chosen with the address and the step is finished; with several the shopper picks one, and the step stays open until _Continue to payment_. An address that did not change is not saved again.
- **Payment** has the payment methods, the purchase order number, the gift message and the terms when the channel asks for them, and the list of what still blocks the order.
- **Errors** of a step are shown in the step, those of the summary under the control that caused them.
- **Pay button:** one on the page, in the order summary, disabled until the payment step is open and nothing blocks. The amount stands above or beside it.
- **Order summary, wide screens:** a panel in the header colors beside the steps: lines with picture, quantity and price, _I have a discount code or gift card_ (opens those fields; codes and cards already on the order are always listed), loyalty, store credit, sums and the pay button.
- **Order summary, narrow screens:** `summary_on_mobile = collapsed`: a bar fixed to the bottom with the number of items, the total and the pay button; pressing it opens the summary above it. It starts open when a line has a problem or prices changed. `expanded`: the whole panel stands under the steps and there is no bar.
- **Movement:** a finished step folds while the next one opens, the number turns into a check, a chosen option and new delivery methods ease in, the bar slides up, and a changed total is marked for a moment. Each lasts at most 0.4 s, nothing waits for it, and it is CSS only. With `prefers-reduced-motion` nothing moves.
- **Focus** goes to the heading of the step that opened.

Pictures come from `variant.thumbnail_asset_id` of the checkout lines, read in one `media.assets` call.

### 8.5 Payment

```
on Pay:
  if c.amount_due = 0:                         goto complete
  m = selected method from payment.methods_list(c)
  r = payment.transaction_initialize(c, method = m, amount = c.amount_due,
        return_url = "https://" + host + "/c/" + c.id + "/return",          # allowed by C-26 c
        idempotency_key = "hco:" + c.id + ":" + c.version)
  switch r.action.type:
    redirect      → window.location = r.action.url
    three_ds|sdk  → run PSP SDK in page → payment.transaction_process(r.transaction_id, sdk_result)
    app_push      → show "Confirm in your bank app" (BLIK) and poll checkout every 2 s up to 120 s
    display_info  → offline method: complete immediately (F15 counts pending offline charge for sufficiency)
    none          → goto complete

on GET /c/{id}/return?…:                        # bank or PSP brings the shopper back
  payment.transaction_process(transaction from query/cookie, data = query params)
complete:
  res = checkout.complete(c.id, expected_total_gross = c.total_gross, accept_terms?, captcha_token?,
                          Idempotency-Key = "hco:" + c.id + ":" + last_transaction_id)
  on PAYMENT_PENDING: poll checkout.get every 2–5 s up to 60 s; then PendingNotice
  on CHECKOUT_PRICE_CHANGED / CHECKOUT_HAS_PROBLEMS / INSUFFICIENT_STOCK: back to Checkout with the F15 reaction (§9.2 of F15)
  on success: §8.6
```

If the shopper never returns from the bank, F15 automatic completion creates the order when F16 reports payment, and F19 sends the confirmation email with the hosted order page link (BR-F30-52).

**Failed and pending results on the page.**

- _Failed_ (a `*_failure` event, a cancelled 3-D Secure challenge, or no transaction cookie on return): the shopper is back on the checkout with a notice and can pay again. The notice names the reason when the failure event carries a `failure_code` (F16 §5.6.2), grouped so the shopper knows what to do:

  | `failure_code`                                     | Notice                                                           |
  | -------------------------------------------------- | ---------------------------------------------------------------- |
  | `insufficient_funds`                               | Not enough funds; try another card or method                     |
  | `expired_instrument`, `invalid_instrument`         | Card expired or details invalid; check them or use another card  |
  | `authentication_required`, `authentication_failed` | The bank's verification (3-D Secure) did not complete; try again |
  | `canceled_by_customer`                             | Payment cancelled; pay again when ready                          |
  | `limit_exceeded`                                   | Card limit reached; try another card or method                   |
  | anything else, or none                             | Generic: did not go through, try again or choose another method  |

  The return route carries the group in the query (`?payment=failed&reason={group}`); the code itself is not shown.

- _Pending_ (`PAYMENT_PENDING` from the return or from `checkout.complete`): the page shows the waiting view instead of the form, so there is no Pay button and no second payment while the first is unresolved. The view reads `checkout.get` every 3 s; when the checkout is completed or its `payment` covers the amount it calls `checkout.complete` (idempotent on a completed checkout) and moves to §8.6. After 60 s it calls `checkout.complete` once: `CHECKOUT_NOT_FULLY_PAID` means the payment failed meanwhile, and an F15 reaction such as `CHECKOUT_PRICE_CHANGED` needs the shopper too (both: back to the checkout with the generic failed notice); `PAYMENT_PENDING` turns the view into the PendingNotice (an email follows, BR-F30-52), which keeps reading `checkout.get` every 15 s while open and moves to §8.6 when the order exists.

### 8.6 Confirmation and return

```
after_complete(order, c, context, cs):
  if cs.confirmation_mode = 'redirect':
     url = render(cs.success_url_template, {order_token, order_number, checkout_id: c.id, locale})
     if origin(url) ∈ allowed_origins(cs): 303 → url ; return
     record settings warning RETURN_ORIGIN_NOT_ALLOWED                                 # BR-F30-50
  303 → "/o/" + order.token          # hosted order page; cookie marks this visitor as the buyer

GET /o/{order_token}:
  require s.order_page_enabled and order.created_at > now − order_page_ttl_days  else "link expired" page
  o = order.get_by_token(order_token, email = buyer_email_if_cookie_matches)
  render: number, status, lines, totals, delivery, payment instructions (F16 display_info for offline methods),
          "Continue shopping" → context.rt ?? cs.store_url (hidden if none)
```

The order page has the theme and header of the checkout: a check that draws itself, the thanks, the order number and the address the confirmation goes to, the lines with pictures and the sums, then delivery, delivery method and payment. On phones the check, the thanks and the lines under it are centered.

### 8.7 Cart permalinks

```
GET https://{host}/cart/{channel_slug}?items=REF:QTY[,REF:QTY…]&code=CODE&email=EMAIL&locale=LC
  REF = variant id (var_…) | "sku:" + url-encoded SKU
  require settings.cart_permalinks_enabled                      else 404
  require channel(channel_slug) in env and served by this host  else 404
  parse items: 1 ≤ n ≤ min(permalink_max_lines, F15 max_lines); QTY integer 1..F15 max_quantity_per_line
  key = hash(normalized items, code); if cookie hco_pl_{key} → checkout active & < 30 min: 303 → /c/{id}   # BR-F30-71
  c = checkout.create(channel, lines = resolved items, email = valid(EMAIL) ? EMAIL : null, locale = LC)
        with X-Visitor-Id from host cookie (create one if absent)
  per-line failures (not found, not available) → skipped list in a notice on the page
  if code: checkout.promo_code_add(c, code)     # inactive codes stay visible with their F13 hint
  if no line was added: page "These products are not available" + Return to store
  set cookie hco_pl_{key} = c.id (30 min); 303 → /c/{c.id}
```

The dashboard link builder (§12.3) produces permalinks and an HTML button snippet:

```html
<a
  href="https://checkout.acme.com/cart/pl-pln?items=sku:TIE-NAVY:2,sku:PSQ-01:1&code=WELCOME10"
  class="buy-button"
  >Buy now</a
>
```

### 8.8 Branding resolution and contrast

```
theme(s, store):
  logo   = s.logo_asset_id ?? store.logo_asset_id            # else store_name as text
  icon   = s.icon_asset_id ?? store.icon_asset_id
  colors:
    background  = s.colors.background  ?? store.brand_colors.background ?? '#FFFFFF'
    surface     = s.colors.surface     ?? mix(background, text, 4 %)
    text        = s.colors.text        ?? store.brand_colors.text       ?? '#111827'
    muted_text  = s.colors.muted_text  ?? mix(text, background, 35 %)
    accent      = s.colors.accent      ?? store.brand_colors.primary    ?? '#111827'
    accent_text = s.colors.accent_text ?? store.brand_colors.button_text ?? best_of('#FFFFFF', '#000000' vs accent)
    header      = s.colors.header      ?? surface            # header, order summary, bottom bar
    header_text = s.colors.header_text ?? (s.colors.header ? best_of('#FFFFFF', '#000000' vs header) : text)
    error       = s.colors.error       ?? '#B91C1C'

contrast rules (WCAG 2.2), checked on save for explicit colors and at render for inherited ones:
  text / background ≥ 4.5      text / surface ≥ 4.5      muted_text / background ≥ 4.5
  muted_text / surface ≥ 4.5   accent_text / accent ≥ 4.5   error / background ≥ 4.5   error / surface ≥ 4.5
  header_text / header ≥ 4.5
```

The theme becomes CSS custom properties rendered server-side; focus indicators are always visible (2 px outline in `text`, in `header_text` on the header colors, offset 2 px).

`background` is the page, `surface` the steps on it. The accent only fills buttons and the number of the open step, always under `accent_text`; selected options, checks and focus use `text`. So a light brand color (yellow) works on a light page, and the accent has no rule against the background. Secondary text on the header colors is `header_text` mixed with `header`, as far as 4.5 allows. A header color of its own lets a logo with white letters stand on a light page.

Font `barlow` is Barlow for text and Barlow Condensed, in capitals, for headings and the total. Its files are served by the host (BR-F30-61).

### 8.9 Locale and currency

```
locale(c, context, query):
  lc = context.lc ?? query.locale ?? c.locale ?? channel.default_locale
  if lc ∉ channel_locales(channel): lc = channel.default_locale
  if lc != c.locale: checkout.details_update(c, locale = lc)        # product names, emails follow
UI messages: F26 namespace hosted_checkout in lc → F26 fallback chain (BR-F26-20); env overrides (BR-F26-61) first
Currency: always the channel currency (01, C2); amounts formatted with F26 formatting for lc
```

A language switcher in the footer lists the channel's locales.

Build note: the page loads its texts on the server with F26 `storefront_messages.get` (namespaces `hosted_checkout` and `errors`, the latter for checkout problems and error codes, shown by code with the server's message as fallback) and passes them to its client components. Before the checkout is read (handoff, expired order link) the visitor's `Accept-Language` decides. The footer language switcher and the customer note and gift message of the `details_update` call of the pseudo-code are not built yet (the purchase order number and terms acceptance are, see below).

Formatting as built (review of 25. 12. 2026): amounts, numbers and country names are formatted in the locale the texts resolved to (`locale_resolved`), not the checkout's raw locale, so text and numbers never disagree. Browsers ship ICU without some languages and silently format them in English: Chromium has no Bosnian data (`bs` formats 69 BAM as `BAM 69.00`, 1500 as `1,500`, BA as `Bosnia & Herzegovina`), while Node has it, so server and browser would differ. The page therefore formats Bosnian with the Croatian rules of Bosnia and Herzegovina (`hr-BA`: `1.234,50 KM`, `Bosna i Hercegovina`) and Serbian without a script in Latin (`sr-Latn`), as the bs/hr/sr catalogs are (`lib/translate.ts` `formattingLocale`). Checkout problems arrive from F15 with English messages (`checkout.problem.*` is a dashboard namespace), so the page carries its own shopper texts of the F15 §8.6 codes (`hosted_checkout.problem.<CODE>`, translated in bs/hr/sr), then `errors.<CODE>`, then the server's message.

### 8.10 Recovery links

```
F15.checkout.recovery_url(c, source):
  cs = hosted_checkout_channel_settings(c.channel_id)
  target = cs.recovery_target
  if target = 'auto': target = F05 channel.url_templates.cart_recovery exists ? 'storefront' : 'hosted_checkout'
  if target = 'hosted_checkout' and hosted checkout serves the channel:
     return "https://" + host_for(c.channel_id) + "/r/" + F15.recovery_token(c, source)
  else: existing F15 behaviour (F05 template)

GET /r/{token}: checkout.recover(token) → per F15 §8.11 (guest restore, sign-in requirement, copy for customer checkouts)
                → 303 /c/{id}
```

### 8.11 Readiness

| Check                  | Severity | Passes when                                                                                                                                                                                                                                                                              |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Store legal name       | blocking | F05 `legal_name` set (BR-F05-03)                                                                                                                                                                                                                                                         |
| Legal links            | blocking | F05 `legal_links.terms` and `legal_links.privacy` set; `returns` and `withdrawal_form` required too when a served channel's country is in the EU                                                                                                                                         |
| Payment                | blocking | Every enabled channel has ≥ 1 active F16 payment method                                                                                                                                                                                                                                  |
| Delivery               | blocking | Every enabled channel that sells shippable products has ≥ 1 available F17 method for at least one country, or only digital/service products are listed                                                                                                                                   |
| Taxes                  | blocking | F12 tax configuration valid for every enabled channel                                                                                                                                                                                                                                    |
| Support contact        | warning  | F05 `support_email` set (shown in the page footer)                                                                                                                                                                                                                                       |
| Store URL              | warning  | A store URL resolves for every enabled channel (else no "Return to store")                                                                                                                                                                                                               |
| Custom domain          | warning  | A `checkout` domain is active (else the platform host is used)                                                                                                                                                                                                                           |
| Logo                   | warning  | A logo resolves (else store name as text)                                                                                                                                                                                                                                                |
| Contrast               | warning  | No inherited color pair fails §8.8                                                                                                                                                                                                                                                       |
| Wallet domains         | warning  | Each enabled wallet is registered for each host (C-26 e)                                                                                                                                                                                                                                 |
| PSP domain declaration | warning  | For gateways that bind payments to declared web domains and have no registration API (Monri, F24 §9.9.1), every checkout host in use is listed and a member confirmed it was declared with the PSP. Undeclared hosts fail 3-D Secure, so this warning is shown on the status card in red |
| Translations           | warning  | Every channel locale is servable for namespace `hosted_checkout` (F26)                                                                                                                                                                                                                   |

---

## 9. API

### 9.1 Admin operations

| Operation                                        | Input                                                                                                                                                | Output                                                                                           | Permission                                                     | Events                             | Errors                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `hosted_checkout_settings.get`                   | —                                                                                                                                                    | Settings + resolved theme + per-channel hosts + warnings                                         | `checkouts:read`                                               |                                    |                                                                                            |
| `hosted_checkout_settings.update`                | patch of §5.1 branding & links fields, `expected_version`                                                                                            | Settings                                                                                         | `checkouts:configure`                                          | `hosted_checkout.settings_updated` | VERSION_CONFLICT, CONTRAST_TOO_LOW, ASSET_INVALID                                          |
| `hosted_checkout_settings.translation_update`    | `locale`, `notice`                                                                                                                                   | Translation                                                                                      | `checkouts:configure`                                          | `hosted_checkout.settings_updated` | LOCALE_NOT_ENABLED                                                                         |
| `hosted_checkout.readiness`                      | —                                                                                                                                                    | `{ ready: bool, checks: [{key, severity, passed, message, fix_link}] }`                          | `checkouts:read`                                               |                                    |                                                                                            |
| `hosted_checkout.enable` [step-up if production] | —                                                                                                                                                    | Settings                                                                                         | `checkouts:configure`                                          | `hosted_checkout.enabled`          | HOSTED_CHECKOUT_NOT_READY {missing[]}                                                      |
| `hosted_checkout.disable` [destructive]          | `reason?`                                                                                                                                            | Settings                                                                                         | `checkouts:configure`                                          | `hosted_checkout.disabled`         |                                                                                            |
| `hosted_checkout_channel_settings.list`          | —                                                                                                                                                    | `[ChannelSettings + resolved host]`                                                              | `checkouts:read` (channel-restricted roles see their channels) |                                    |                                                                                            |
| `hosted_checkout_channel_settings.update`        | `channel_id`, patch of §5.3, `expected_version`                                                                                                      | ChannelSettings                                                                                  | `checkouts:configure`                                          | `hosted_checkout.settings_updated` | DOMAIN_INVALID, URL_TEMPLATE_UNKNOWN_PLACEHOLDER, RETURN_URL_NOT_ALLOWED, VERSION_CONFLICT |
| `hosted_checkout.preview_create`                 | `channel_id`, `locale`, `section` (contact\|delivery\|payment\|confirmation), `device` (desktop\|mobile), `branding_override?` (unsaved form values) | `{ url, expires_at }` — sample cart, no real checkout, no payments, 1 h                          | `checkouts:read`                                               |                                    | CONTRAST_TOO_LOW (warning only)                                                            |
| `hosted_checkout.permalink_build`                | `channel_id`, `items[{variant_id \| sku, quantity}]`, `code?`, `locale?`                                                                             | `{ url, html_snippet, warnings[] }` (unpublished variants, code not active in channel)           | `checkouts:read`                                               |                                    | PERMALINKS_DISABLED, TOO_MANY_LINES                                                        |
| `hosted_checkout.url_create_admin`               | `checkout_id`, `return_to?`                                                                                                                          | `{ url, expires_at }` — for support staff sending a shopper a link to an existing guest checkout | `checkouts:recover`                                            |                                    | as §9.2                                                                                    |

### 9.2 Storefront operations

| Operation                        | Input                                                                                       | Output                                                                                                                                              | Auth                                                                   | Errors                                                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `hosted_checkout.url_create`     | `checkout_id`, `return_to?`, `locale?`; headers `X-Visitor-Id`, `X-Session-Id`, `X-Consent` | `{ url, expires_at }`                                                                                                                               | publishable key; customer token if the checkout is customer-owned      | NOT_FOUND, HOSTED_CHECKOUT_DISABLED, CHECKOUT_ALREADY_COMPLETED, CHECKOUT_EXPIRED, CHECKOUT_EMPTY, RETURN_URL_NOT_ALLOWED |
| `hosted_checkout.config_get`     | `channel`, `locale`                                                                         | Public config: resolved theme, logo/icon URLs, notice, legal links, store/cart URL, support email, enabled wallets, login methods (F14 public list) | publishable key; cacheable 5 min, surrogate tag `hco_<environment_id>` | HOSTED_CHECKOUT_DISABLED                                                                                                  |
| `hosted_checkout.handoff_redeem` | `token`                                                                                     | `{ checkout_id, customer_token?, context }`                                                                                                         | **managed key only**                                                   | INVALID_TOKEN, TOKEN_EXPIRED, HANDOFF_ALREADY_USED, CHECKOUT_OWNED_BY_OTHER_CUSTOMER, HOSTED_CHECKOUT_KEY_REQUIRED        |

The page also calls existing operations only: F15 §9.2 (checkout), F16 storefront ops, F14 sign-in ops, F18 `order.get_by_token`, F19 consent-aware tracking headers.

### 9.3 SDK

`@platform/sdk-storefront` gains:

```ts
getHostedCheckoutUrl(checkoutId: string, opts?: { returnTo?: string; locale?: string }): Promise<{ url: string; expiresAt: string }>
redirectToHostedCheckout(checkoutId: string, opts?): Promise<never>   // browser helper: create + location.assign
```

Both add the identity headers automatically (F19 §9.15). The reference storefront (90 §B5) gets a channel setting-driven switch between its own checkout and hosted checkout, so both paths stay tested.

### 9.4 MCP specifics

Tools are generated from §9.1. Annotations: `hosted_checkout_disable` is `destructiveHint`; `hosted_checkout_permalink_build`, `hosted_checkout_readiness` and `hosted_checkout_settings_get` are `readOnlyHint`. Composite tool **`hosted_checkout_launch`** (F04.19 pattern): runs readiness, returns the fix list, and with `confirm = true` enables. Colors set through MCP go through the same contrast rules; the dry-run preview returns the `preview_create` URL.

---

## 10. Events

### 10.1 Emitted

| Event                              | When                                    | Payload                                                          | Consumers                                      |
| ---------------------------------- | --------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------- |
| `hosted_checkout.enabled`          | enable                                  | `{ environment_id }`                                             | F25 setup guide, webhooks                      |
| `hosted_checkout.disabled`         | disable                                 | `{ environment_id, reason? }`                                    | webhooks                                       |
| `hosted_checkout.settings_updated` | any settings or channel settings change | `{ scope: environment\|channel, channel_id?, changed_fields[] }` | cache purge (`hco_<environment_id>`), webhooks |

All three are audited (S-01) with before/after values. No per-shopper events are added: checkout, payment and order events stay in F15, F16 and F18.

### 10.2 Consumed

| Event                                                                  | Action                                                                                                                                                                 |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `channel.created` / `channel.deleted`                                  | Create default channel settings row / cascade                                                                                                                          |
| `environment.domain.verified`, `.updated`, `.removed`, `.failed` (F02) | Refresh host map; fallback per BR-F30-10; register or unregister wallet domains (C-26 e)                                                                               |
| `store_settings.updated` (F05)                                         | Purge config cache (inherited branding, legal links)                                                                                                                   |
| `shipping.method.*`, `shipping.zone.*` (F17)                           | Re-run readiness for affected channels; raise dashboard problem if a blocking check fails while enabled (§7.2)                                                         |
| _(no event)_ F16 payment configuration, F12 tax configuration          | F16 and F12 emit no configuration events, so a scheduled job re-runs readiness for enabled environments every 15 minutes (and on every `hosted_checkout_settings.get`) |
| `environment.deleted`                                                  | Cascade; revoke managed key (F04)                                                                                                                                      |

### 10.3 Analytics dimension

Server-side auto-captured checkout events (F19 §8.2.7) and F22 sessions get `surface = hosted_checkout` when the request carries `X-Sdk: hosted-checkout/*`, so funnel reports can compare hosted and custom checkouts.

---

## 11. Permissions

No new permission codes. F30 reuses F15's codes:

| Code                  | In F30                                                         |
| --------------------- | -------------------------------------------------------------- |
| `checkouts:read`      | Read settings, readiness, previews, build permalinks           |
| `checkouts:configure` | Update settings, enable, disable                               |
| `checkouts:recover`   | Create handoff links for existing checkouts from the dashboard |

The managed publishable key appears in F04's key list with the badge _Managed by hosted checkout_; members with `api_keys` permissions can view it but not revoke it while enabled (BR-F30-03).

---

## 12. Dashboard UI

### 12.1 Settings › Hosted checkout (`/settings/checkout/hosted`)

Two-column layout per F25 detail pattern: form on the left, **live preview** on the right (sticky, desktop/mobile toggle, section picker Contact / Delivery / Payment / Confirmation, locale picker). The preview is an iframe of `preview_create` with the unsaved form values.

1. **Status card**: big toggle _Hosted checkout_ with state pill. When disabled, the **readiness checklist** (§8.11) with ✓/✕ per check and a _Fix_ link to the right settings page. _Enable_ stays disabled until all blocking checks pass. When enabled: _Open checkout_ (a sample link on the platform host in non-production, a permalink to the first published product in production with a "test order" warning).
2. **Domain**: per-channel resolved host in a small table. If no `checkout` domain exists: callout "Use your own domain, e.g. checkout.yourstore.com" with _Add domain_ (opens F02 domain modal with kind pre-set to Checkout).
3. **Branding**: logo upload (F09 picker), logo height slider, icon, colors (nine swatches with hex inputs; _Inherited from store branding_ hint and a _Reset_ link per color; contrast badge per pair: AA ✓ or ratio in red), font select with sample, corner style segmented control, header alignment, notice (rich-text-lite input with translations button opening the F05 translation drawer), mobile summary default, express checkout toggle.
4. **After the order**: per channel (accordion when > 1 channel): store URL, cart URL, confirmation (radio _Show our confirmation page_ / _Redirect to my page_), success URL template with placeholder chips and a _Test_ button that renders an example, allowed return origins (tag input).
5. **Links**: cart permalinks toggle, max lines, order page toggle and TTL, recovery links target per channel (_Automatic_, _My storefront_, _Hosted checkout_).
6. **Developer snippet**: tabs _SDK_ (code from §9.3) and _Plain link_, copy buttons.

Validation errors inline per field; save bar per F25 form framework with optimistic version conflict handling.

**Implementation note (2026-12-24).** The form uses stacked settings sections, the shared `ColorPicker` and `ImageField`, and the floating save bar.

### 12.2 Channel checkout settings (F15 §12.3)

Adds a card _Hosted checkout_ with this channel's state, host, and a link to §12.1. F15 field settings (phone, company, terms…) stay on the F15 page; a note says they apply to the hosted checkout too.

### 12.3 Link builder (`/settings/checkout/hosted/links`, also a dialog from product detail _More › Checkout link_)

Channel select, variant picker (F25 shared input) with quantities, optional code (validated live against F13 for the channel), locale. Output: URL, _Copy_, HTML button snippet with a style choice (solid/outline, uses saved accent), and warnings. From a product's detail page the variant is pre-filled.

### 12.4 Setup guide & navigation

F25 setup guide task 9 _Connect your storefront_ also counts as done when hosted checkout is enabled, and its card offers _Use hosted checkout_ as a second action. Settings navigation gains _Hosted checkout_ after _Payments_, with a warning icon when a channel fails a blocking readiness check.

### 12.5 Empty and error states

- No channels: "Create a channel first" with link.
- Enabled but a channel fails a blocking check: red banner on §12.1 and a F25 notification "Hosted checkout unavailable in PL – PLN: no payment method".
- Domain removed: amber banner "checkout.acme.com was removed; shoppers now use {platform host}".

---

## 13. Edge cases & failure modes

| Case                                                                         | Behaviour                                                                                                                                                                   |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Handoff link opened after 10 minutes (shopper left the tab)                  | Guest checkout: opens normally without visitor/customer context. Customer checkout: sign-in panel (BR-F30-24)                                                               |
| Handoff link shared or opened twice                                          | Second redemption `HANDOFF_ALREADY_USED`; same as above                                                                                                                     |
| Checkout completed in another tab                                            | Opening it shows "This order was already placed" with the hosted order page link only if the cookie belongs to the buyer; else store link                                   |
| Checkout expired                                                             | "Your cart expired" + _Return to store_; for permalinks the shopper can reopen the permalink                                                                                |
| Shopper edits cart on the merchant site while the hosted page is open        | The page refetches on focus (`checkout.get`) and shows changed lines; `PRICE_CHANGED` rules apply                                                                           |
| Price, stock or tax change during payment                                    | F15 completion errors; payment stays authorized and is released by F16 policy if abandoned (F15 §9.2 reaction table)                                                        |
| Bank redirect returns after the cookie expired (new device / in-app browser) | `/c/{id}/return` still processes by transaction reference; completion proceeds; confirmation shows without address details (BR-F30-51)                                      |
| In-app browsers (Instagram, Facebook) blocking third-party cookies           | No third-party cookies are used: all cookies are host-only on the checkout host                                                                                             |
| Merchant site and checkout host on different registrable domains             | Works; only analytics continuity depends on the handoff (§8.3)                                                                                                              |
| Channel disabled mid-checkout                                                | New page loads show "Checkout unavailable"; pending payments complete automatically (BR-F30-05)                                                                             |
| Custom domain certificate expires                                            | F02 status `expired` → fallback to next host (BR-F30-10); old links on that hostname fail until renewed. Readiness warning ahead of expiry                                  |
| Wallet domain registration fails at the PSP                                  | Wallet buttons hidden on that host; readiness warning (BR-F30-35)                                                                                                           |
| Checkout host not declared at Monri (MVP PSP)                                | Card payments fail 3-D Secure on that host. Readiness lists the host until a member confirms the declaration; adding a new `checkout` domain re-opens the item (F24 §9.9.1) |
| Permalink with a variant from another channel or unpublished                 | Line skipped with notice; if none remain, "not available" page                                                                                                              |
| Permalink abuse (bots creating carts)                                        | F15 rate limits and captcha modes apply to `checkout.create`; host rate limit 30 permalink opens / min / IP                                                                 |
| Success redirect URL template renders an invalid URL (missing order number)  | Fallback to hosted order page; warning in settings                                                                                                                          |
| A locale enabled in the channel has no `hosted_checkout` translations        | F26 fallback chain; readiness warning                                                                                                                                       |
| Impersonation (staff acting as a customer)                                   | Not supported on the hosted page; staff use the F15 dashboard tools                                                                                                         |
| Two channels share one custom domain                                         | Allowed; channel is part of every URL path or comes from the checkout, so routing is unambiguous                                                                            |

---

## 14. Non-functional

| Area           | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosting        | `apps/hosted-checkout` (Next.js App Router, server-rendered), its own Railway service in the environment's region; static assets and fonts from the platform CDN. Custom hostnames and TLS through the edge chosen in 04 TS-07                                                                                                                                                                                                  |
| Availability   | 99.95 % monthly for page loads and the operations it calls; checkout outages page the on-call                                                                                                                                                                                                                                                                                                                                   |
| Performance    | p75 LCP ≤ 2.0 s and INP ≤ 200 ms on a mid-range phone over 4G; JavaScript of a page ≤ 165 KB gzipped, checked in CI (React and the Next.js runtime are about 133 KB of it, so the earlier 120 KB is out of reach on this stack); PSP SDKs loaded only when their method is selected and not counted; `config_get` served from cache                                                                                                                                                                                                                                             |
| Accessibility  | WCAG 2.2 AA (European Accessibility Act applies to e-commerce checkouts): full keyboard path, visible focus, errors announced via live regions and linked to fields, autocomplete attributes on every address and contact field, no time limits except PSP ones, respects `prefers-reduced-motion`, 200 % zoom without horizontal scroll. Automated axe checks in CI plus a manual screen-reader pass per release               |
| Security / PCI | Card data only in PSP-hosted fields or redirects (SAQ A, F16). Because we serve the page that embeds them: strict CSP with nonces, allow-listed script sources per gateway, Subresource Integrity where the PSP supports it, an inventory of every script with its justification (PCI DSS 4.0.1 req. 6.4.3), and change/tamper detection on payment pages with alerting (req. 11.6.1). No merchant code on the page (BR-F30-61) |
| Headers        | HSTS, `X-Frame-Options: DENY` (except the preview route, framed only by the dashboard origin), `Referrer-Policy: strict-origin-when-cross-origin`, `X-Robots-Tag: noindex`                                                                                                                                                                                                                                                      |
| Cookies        | Host-only, `Secure`, `HttpOnly`, `SameSite=Lax`, sealed (AES-GCM, rotated key). Lifetime = checkout lifetime capped at 7 days                                                                                                                                                                                                                                                                                                   |
| Privacy        | No new personal data stored by F30. Page logs exclude query strings of `/cart` and `/r/` paths except item refs; tokens never logged                                                                                                                                                                                                                                                                                            |
| Rate limits    | Inherit F15/F14 limits; `url_create` 60/min per checkout; `handoff_redeem` 10/min per IP                                                                                                                                                                                                                                                                                                                                        |
| Limits         | 20 allowed return origins per channel; notice 280 chars; permalink ≤ 50 lines                                                                                                                                                                                                                                                                                                                                                   |
| Observability  | Sentry with `environment_id`, `channel_id`, `checkout_id` tags (no PII); funnel drop-off dashboard per environment from F19/F22 data                                                                                                                                                                                                                                                                                            |

---

## 15. Acceptance criteria

- **AC-F30-01** Given an environment missing a privacy link and a payment method in `PL – PLN`, When `hosted_checkout.enable` is called, Then it fails with `HOSTED_CHECKOUT_NOT_READY` listing both, and the status stays `disabled`.
- **AC-F30-02** Given readiness passes, When enabled, Then a managed publishable key exists, `hosted_checkout.enabled` is emitted and audited, and the key cannot be revoked (`API_KEY_MANAGED`).
- **AC-F30-03** Given no `checkout` domain, Then `host_for(channel)` returns the platform host; When `checkout.acme.com` becomes active, Then new URLs use it and old platform-host links still open.
- **AC-F30-04** Given a guest checkout with 2 lines and `return_to = https://acme.com/shop`, When `url_create` is called with `X-Visitor-Id = v1`, Then the URL is on the channel host with the token in the fragment, and every Storefront call made by the page after redemption carries `X-Visitor-Id = v1`.
- **AC-F30-05** Given `return_to = https://evil.example`, Then `url_create` fails with `RETURN_URL_NOT_ALLOWED`.
- **AC-F30-06** Given a customer-owned checkout and a handoff with the customer, When redeemed, Then the page is signed in as that customer (session `auth_method = token_exchange`), saved addresses are offered, and a second redemption fails with `HANDOFF_ALREADY_USED`.
- **AC-F30-07** Given a customer-owned checkout opened by plain link without a session, Then only the sign-in panel is shown and no checkout data is returned before sign-in.
- **AC-F30-08** Given `allow_guest_checkout = false`, Then the contact section requires sign-in and Pay stays disabled until signed in.
- **AC-F30-09** Given a BLIK payment, When the shopper confirms in the bank app and closes the browser, Then the order is created by F15 auto-completion and the confirmation email links to `https://{host}/o/{order_token}`.
- **AC-F30-10** Given a 3-D Secure card payment, When the challenge succeeds, Then the page completes the checkout once (idempotency) and shows the hosted order page.
- **AC-F30-11** Given `confirmation_mode = redirect` and template `https://acme.com/thanks?o={order_number}`, When the order is created, Then the browser receives 303 to that URL with the order number.
- **AC-F30-12** Given an `INSUFFICIENT_STOCK` problem appears after the shopper opened payment, Then the affected line shows the problem with _Remove_ and _Set to N_, and Pay is disabled until fixed.
- **AC-F30-13** Given `cart_permalinks_enabled` and `?items=sku:TIE-NAVY:2&code=WELCOME10`, When opened, Then a checkout with 2 × TIE-NAVY and the code applied is shown; reloading within 30 minutes reuses it.
- **AC-F30-14** Given a permalink with one unavailable SKU and one available, Then the checkout contains the available line and a notice names the skipped one.
- **AC-F30-15** Given `accent = #FFEB3B` and `accent_text = #FFFFFF`, When saving, Then `CONTRAST_TOO_LOW {pair: accent_text/accent, ratio: 1.3, minimum: 4.5}`.
- **AC-F30-16** Given channel `DE – EUR` with default country DE, Then the pay button reads "Zahlungspflichtig bestellen" in German, and an override removing that wording is rejected.
- **AC-F30-17** Given `recovery_target = auto` and no F05 `cart_recovery` template, Then F15 recovery URLs point at `https://{host}/r/{token}` and open the restored checkout.
- **AC-F30-18** Given hosted checkout disabled for a channel, When a shopper opens a link for it, Then the "Checkout unavailable" page shows the store link, and a payment already pending still produces an order.
- **AC-F30-19** Given the checkout page in production, Then an automated axe run reports no WCAG 2.2 A/AA violations, the page sends the CSP of §14, and no script outside the inventory is loaded.
- **AC-F30-20** Given an MCP session with `checkouts:read`, When `hosted_checkout_permalink_build` is called with two variants and a code, Then a URL is returned and no checkout is created.
- **AC-F30-21** Given a guest checkout without email, Then only the contact step is open; When the email is saved, Then contact shows the email with _Edit_, delivery is open and has focus, and Pay is disabled.
- **AC-F30-22** Given an address with exactly one delivery method, When the address is saved, Then the method is chosen and payment is open; Given several, Then delivery stays open until one is chosen and _Continue to payment_ is pressed.
- **AC-F30-23** Given `accent = #FBCC00` on `background = #E9E9E6`, When saving, Then it is accepted; Given `header = #0D0E10` and `header_text = #333333`, Then `CONTRAST_TOO_LOW {pair: header_text/header}`.

---

## 16. Build slices

| Slice                               | Scope                                                                                                                                                                                       | Depends on                                           | Done when                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------- |
| **F30.1** Settings core             | Tables §5, Admin ops get/update/translation/channel settings, contrast validation, audit, events, F09 asset usage                                                                           | F15.13, F05, F09 core                                | AC-F30-15; settings via API and MCP                            |
| **F30.2** Hosts, keys & readiness   | Host resolution §8.1 incl. F02 platform host (C-26 a), managed key (C-26 b), readiness §8.11, enable/disable, `config_get` with cache tags                                                  | F30.1, F02.14–F02.20 (domains), F04 publishable keys | AC-F30-01, 02, 03                                              |
| **F30.3** Hosted app shell          | `apps/hosted-checkout`, host routing, theme rendering, fonts, F26 namespace and locale resolution §8.9, legal footer, unavailable/expired pages, security headers & CSP, edge/TLS per TS-07 | F30.2, F26.8 (storefront messages)                   | Branded empty shell on platform and custom hosts; CSP in place |
| **F30.4** Handoff                   | `url_create`, `handoff_redeem`, F14 token exchange (C-26 d), cookie, identity headers, plain-link rules, SDK helpers §9.3                                                                   | F30.2, F14 auth, F15.3                               | AC-F30-04, 05, 06, 07                                          |
| **F30.5** Contact & delivery        | Contact (email, sign-in panel per F14 methods, guest rules), addresses with F15 validation and autocomplete, delivery methods incl. pickup points and click & collect, problem mapping §8.4 | F30.3, F30.4, F15.6, F15.7                           | AC-F30-08, 12                                                  |
| **F30.6** Codes, tenders & summary  | Order summary, quantity/remove, promo codes, gift cards, store credit, loyalty (signed in), gift options, notice, price-change acknowledgement                                              | F30.5, F15.5                                         | Summary parity with F15 totals on the AC-F15 fixtures          |
| **F30.7** Payment                   | Method list, transaction initialize/process for card, redirect, BLIK push, offline; return route; completion & pending handling §8.5; return URL allow-list (C-26 c)                        | F30.6, F16.3, F16.4, F15.9                           | AC-F30-09, 10                                                  |
| **F30.8** Confirmation & order page | §8.6, redirect mode, hosted order page, F05 `order_status` fallback (C-26 f)                                                                                                                | F30.7, F18.16                                        | AC-F30-11, 18                                                  |
| **F30.9** Links                     | Cart permalinks §8.7, recovery links §8.10 (F15 change), link builder op                                                                                                                    | F30.5, F15.10                                        | AC-F30-13, 14, 17                                              |
| **F30.10** Express wallets          | Apple Pay / Google Pay / PayPal via F15 express ops; wallet domain registration per host (C-26 e)                                                                                           | F30.7, F15.11                                        | Wallet purchase on a custom host in sandbox                    |
| **F30.11** Dashboard                | §12.1–12.5: settings page with live preview (`preview_create`), link builder, F15 card, setup guide, MCP composite `hosted_checkout_launch`                                                 | F30.1–F30.9, F25                                     | UI per §12; AC-F30-20                                          |
| **F30.12** Hardening & compliance   | Pay-button wording per jurisdiction, WCAG 2.2 AA audit, PCI script inventory and change detection, performance budget in CI, analytics `surface` dimension (§10.3), E2E suite across PSPs   | F30.8, F30.10                                        | AC-F30-16, 19; Lighthouse budgets green                        |

Parallelization: after F30.2, slices F30.3 and F30.4 in parallel; F30.9 and F30.10 in parallel after F30.7; F30.11 can start with F30.1 data and stub previews. One F30 writer per slice set touching the tables (F30.1, F30.2); the app slices touch only `apps/hosted-checkout`.

---

**F30.1, F30.2, F30.4 as built, MVP server part (phase 1B).** What the first hosted checkout branch builds, and what it leaves to later slices (91 rule 3):

- **Settings (F30.1):** the three §5 tables with every column. `hosted_checkout_settings` and `hosted_checkout_channel_settings` rows are created on first read with the §5 defaults; `hosted_checkout_settings_translation` exists, its operation comes with F30.11. Admin ops `hosted_checkout_settings.get/update` (`expected_version`), `hosted_checkout_channel_settings.list/update`; contrast validation of §8.8 (`HOSTED_CHECKOUT_CONTRAST_TOO_LOW`, warnings where a fallback colour applies); audit on every write; events `hosted_checkout.settings_updated`, `.enabled`, `.disabled`. Logo, favicon and background are stored as asset references; the F09 asset-usage record waits for an F09 usage port.
- **Hosts (F30.2):** neither custom checkout domains (F02.14–F02.20) nor the `{env-handle}.checkout.<platform-domain>` host of C-26 a exist yet. Until they do, the platform host is path based: `{HOSTED_CHECKOUT_URL}/{environment public id}` (API setting `HOSTED_CHECKOUT_URL`, default `http://localhost:3300`); `url_create`, `config_get` and the order-page fallback use it, and the domain columns stay null.
- **Managed key (C-26 b):** `hosted_checkout.enable` creates a publishable key through F04 `api_key.create` and keeps its id on the settings row; `handoff_redeem` accepts only that key (`HOSTED_CHECKOUT_KEY_REQUIRED`). The F04 column `api_key.managed_by` and its revoke protection are not built; `disable` revokes nothing.
- **Managed key scope:** the key is created with every channel of the environment at that moment (`channel_ids`, F04 requires them for a publishable key); `hosted_checkout_settings.get` returns its id as `publishable_key_id`, and `api_key.get` shows its token for the page's configuration. A channel created after enable is not on the key until the key is updated (`api_key.update`); keeping the scope in step comes with `managed_by`.
- **Readiness (§8.11):** store settings, an active channel, at least one channel payment method and one shipping method. The taxes check waits for F23 readiness. `enable` answers `HOSTED_CHECKOUT_NOT_READY` with the failed checks.
- **Handoff (F30.4):** an HMAC-signed `hco1.` token (10 minutes) whose single use is a Redis `SET NX` nonce (in-process without Redis). F14 `customer.token_exchange` (C-26 d) is built as an internal port of the customers module that F30 receives at wiring: a session of at most 2 hours with `auth_method = token_exchange` and `customer.signed_in`; it issues a session token, not a refresh pair, because F14 sessions have no refresh tokens yet.
- **Not in this branch:** previews, permalinks and recovery links (F30.9), express wallets (F30.10), the dashboard (F30.11), the F26 catalog of namespace `hosted_checkout`, F19/F22 `surface`, wallet domain registration (C-26 e), the F05 `order_status` fallback (C-26 f).

**F30.3, F30.5, F30.7, F30.8 as built, MVP app part (phase 1B).** `apps/hosted-checkout` (Next.js App Router, port 3300): one page per checkout at `/{environment id}/c/{checkout_id}` and the order page at `/{environment id}/o/{order_token}`, matching the path-based host of the server part. The fragment `#h=` is posted to the same-origin route `/api/handoff`, redeemed with the managed key of that environment (`HOSTED_CHECKOUT_KEYS`, a JSON object of environment id → key, until F02 hosts carry it) and kept in an httpOnly HMAC-sealed cookie `hco_{checkout_id}` (2 hours, `HOSTED_CHECKOUT_COOKIE_SECRET`); the address bar drops the fragment. Sections: contact (email), shipping address, delivery method, payment method and summary; offline methods (cash on delivery, bank transfer) pay through `payment.transaction_initialize` and then `storefront_checkout.complete`. Card payments with redirect and 3-DS (the rest of F30.7) come with the Monri connector (F24). Confirmation follows §8.6: `redirect` mode renders `success_url_template` (`{order_token}`, `{order_number}`, `{checkout_id}`, `{locale}`) on an allowed origin, otherwise the hosted order page. Theme colours and corner style come from `hosted_checkout.config_get`; fonts, logo and the legal footer follow with F30.11. Every response is `noindex`; `/healthz` answers for deployments. The page texts are F26 messages of namespace `hosted_checkout` (registered with hand-written SQL in the F30 migration, keys `hosted_checkout.<page|form|summary|order>.<name>`) declared in the app; until their bs/sr/hr catalog exists the page shows the English source. The text fields are the app's own `shared/ui` Input and the country list its `shared/ui` Select, a styled native select (FE-48a, with this exception recorded here): the page loads no Radix or other third-party code. The country list holds the channel's countries (`storefront_channel.get`), the channel's default country preselected for a new address. Address errors (`ADDRESS_INVALID` `details.field_errors`, `COUNTRY_NOT_SERVED`) are shown next to their field (§9 table), not only in the page banner. The order page shows the number, lines and total; the shopper status label waits for its F26 enum labels.

**F15 operations the page calls (port onto main, 2026-12-18).** `storefront_checkout.get` and `storefront_checkout.complete`; `checkout.email_update`, `checkout.shipping_address_update` (with `billing_same_as_shipping`) and `checkout.set_delivery` (`option_id`; a method with `requires_phone` gets the delivery address's phone) as POST; the delivery list is `checkout.delivery_options` (only available options, `price` as `{amount, currency}`, null while not quoted). F15 runs `prepare_for_payment` inside F16 `payment.transaction_initialize` (F15.9), so the page calls no extra step; its refusals (CHECKOUT_NOT_READY_FOR_PAYMENT with the problems) are shown with the other errors. Completing an already completed checkout (F15 auto-completion after a payment) returns its order, so the page confirms the same way. A local phone number (no `+` or `00`) is sent with the address country's calling code (F05 `storefront_country.get` `phone_prefix`), the form F14 `normalize_phone` accepts.

**F15.12 terms and purchase order number, F18.16 order page (rebase onto main, 2026-12-18).** The page reads both from the checkout's blocking problems. `TERMS_NOT_ACCEPTED` (channel `terms_mode = checkbox_required`) shows a terms checkbox (the page's button pattern with `role="checkbox"`, FE-48a) and a link to `details.terms_url`; paying with it ticked first records the acceptance with `checkout.details_update` (`accept_terms: true`), so the problem is gone before `payment.transaction_initialize` and before the return route completes the checkout. `PO_NUMBER_REQUIRED` (or a number already set) shows the purchase order number field, saved with `checkout.details_update` (`purchase_order_number`; `PO_NUMBER_INVALID` is shown with the other errors). An optional purchase order number (`po_number_mode = optional`) is not offered yet: the storefront has no read of the channel's checkout settings. The order page uses F18's own `order.get_by_token` (`GET /orders/by-token/{token}`); its output gained `customer_locale` so the page renders in the order's language. Reorder and self-cancellation are not on the hosted page.

**F30.7 card payment and F30.11 branding as built, MVP part (phase 1C).** Card payments follow §8.5 with the PSP redirect: `payment.transaction_initialize` gets `return_url` = `HOSTED_CHECKOUT_PUBLIC_URL` + `/{environment}/c/{checkout}/return` (https only, as F16 requires; a local http service sends none and the gateway's own return applies), idempotency key `hco:{checkout}:{version}:{method}`. A `redirect` action goes to its https URL (GET), or as a form built in the browser when F16 returns `data.method = POST` and `data.fields` (Monri WebPay redirect mode, F24 §9.9.1); the transaction id is kept in the httpOnly cookie `hcp_{checkout}` (1 hour). The return route (GET or POST) passes the query and form fields to `payment.transaction_process`, which asks the gateway (the shopper's data is never trusted); `*_success` completes the checkout and confirms per §8.6, a failure or no final result goes back to the page with a notice (`?payment=failed|pending`). `display_info` and no action complete at once (offline methods). In-page SDK actions (Monri Components, 3-DS frames, BLIK push) answer "method not available on this page" until the page loads PSP scripts under the CSP of §11; Monri gateways for the hosted checkout therefore use `mode: redirect`. Tests run the steps against a fake Monri gateway behind the Storefront API; the Monri sandbox keys (open item K3 of the Olymp delivery plan) are still to come. Branding: the theme of `config_get` becomes CSS properties on the page (colours, corners, `--hc-font` as a local font stack, no web fonts are downloaded, BR-F30-61), and the logo is read with the Storefront operation `media.asset` (the page shows the title text while the asset is not public or not ready); `config_get` itself still returns the asset id, not URLs. Storefront operations answer only on the environment's own API host (F04 §9.1), so one service serving several stores maps each environment to its host: `HOSTED_CHECKOUT_API_URLS` (JSON, environment id → API URL) beside `HOSTED_CHECKOUT_KEYS`, with `COMMERCE_API_URL` for any environment it does not name; with F02 checkout domains the host follows from the environment handle. Billing (MVP): saving the delivery address sets `billing_same_as_shipping` on F15 `checkout.shipping_address_update` (BR-F15-14); the separate billing form of the payment section (§8.4) is a follow-up. Blocking problems are listed under the pay button in F15's own problem messages until each has its place of §8.4.

**F30.11 dashboard as built, MVP part.** Settings › Hosted checkout (`/settings/checkout/hosted`, nav item after Payments, `checkouts:read`; writes need `checkouts:configure`): status with the readiness checks and enable/disable; branding of the environment (logo and icon from the asset picker, the seven colours with the §8.8 contrast check shown before saving and `CONTRAST_TOO_LOW` from the API, font, corners, header alignment, mobile summary, notice, express checkout) saved with `hosted_checkout_settings.update` and `expected_version`, with a live preview; one card per channel (on/off, store and cart URL, confirmation mode with the thank-you URL, other return origins, recovery target) saved with `hosted_checkout_channel_settings.update`. Only explicitly set colours are sent, so the others keep inheriting the store branding. The page applies them through `hosted_checkout.config_get` (theme, notice). Previews are not built (notice translations and the link builder: part 2 below).

**F30.6 order summary as built, MVP part.** The summary of the hosted page calls F15 directly, one Storefront operation per action, as a server action of the page:

- **Lines:** quantity − and + call `checkout.lines_update`, and Remove calls `checkout.lines_delete`. Gift and bundle component lines show no controls (F15 `LINE_NOT_EDITABLE`).
- **Line problems (§8.4):** each line's blocking problems are listed under it, with Remove.
- **`PRICE_CHANGED`:** shows a summary banner with "Accept new prices", which calls `checkout.acknowledge_price_changes`.
- **Promo codes:** a field and Apply call `checkout.promo_code_add`. Applied codes are listed with their discount and a Remove action (`checkout.promo_code_remove`). An `inactive` code shows its F13 `error_code` text from the `errors` catalog.
- **Gift cards:** code and an optional PIN call `checkout.gift_card_add`. Attached cards are listed by their last four characters with the applied amount or the inactive reason, and Remove calls `checkout.gift_card_remove`. `GIFT_CARD_INVALID` is shown under the field.
- **Store credit:** a switch, shown only when the checkout belongs to a signed-in customer, calls `checkout.store_credit_set` with `use`. The page asks for no amount, so F15 applies as much as it can.
- **Amount due:** when gift cards or store credit pay part of the total, the summary shows them and the amount due (`totals.amount_due`). The card payment is for the amount due.
- **Sums (review of 25. 12. 2026):** as the shop cart shows them (shop spec 01 §4.6 #7). F15 line totals and its subtotal are after order discounts, so each line shows its amount before them (`undiscounted_total` − `line_discount`: its own line offers taken off), the subtotal is before them, and each order discount (promotion, code, loyalty points) is one row by name under the subtotal. Subtotal + delivery − discounts = total. The applied points row of the loyalty section shows the points only; their amount is the discount row.
- **Hosted order page (§8.6):** under the total it shows what gift cards and store credit paid and the amount left to pay (F18 StorefrontOrder `payment.gift_card_tender`, `store_credit_tender`, `amount_due`).
- **Every action reloads the page's checkout.** Errors are shown under the control that caused them.
- **Loyalty points (F20.9):** for a checkout of a signed-in customer the page reads `checkout.loyalty_quote`. An eligible member sees the balance, a points field prefilled with `max_points`, the range and step, and "Use points" (`checkout.loyalty_points_apply`). The page checks range and step before calling. Points in use are listed with their discount and Remove (`checkout.loyalty_points_remove`); the balance is hidden while they are held. A member who cannot use points now sees why for `below_minimum_order`, `not_enough_points` and `points_debt`. Guests, non-members and stores without an active program see nothing. The discount itself is part of `discount_total` (`source: loyalty`).
- **Loyalty rewards (F20.9 part 2):** under the points, the rewards of the quote that are on the order (Remove), can be used (Apply, with a choice of product when a free product has several), or only miss points or a larger order (the line says so). Rewards of other tiers, sold out or used up are not listed. The gift line of a reward has no controls; it goes with the reward.
- **Gift choice:** when a gift rule lets the shopper choose, its gift line has a select of the gifts available now (`checkout.gift_options`); a choice calls `checkout.gift_select`. With one gift there is no control.
- **Gift message (BR-F30-30):** its own section, shown only when the channel offers it (`checkout.gift_options` `message`), saved with `checkout.details_update`; an empty field clears it. The order keeps it and the dashboard shows it on the order page (F18 `gift_message`).
- **Not built:** gift wrap (F15.12 has no gift wrap lines yet). Declining a gift and the minimum order banner: part 2 below.

**F30.9 links as built, MVP part.**

- **Permalink route:** the cart permalink of §8.7 is `GET /{environment id}/cart/{channel slug}?items=…` on the path-based host.
  - The route reads `cart_permalinks_enabled` and `permalink_max_lines` from `hosted_checkout.config_get`. Both are now part of its public configuration.
  - It creates an empty checkout (`storefront_checkout.create` with the visitor id of the host cookie `hco_vid`, the email when valid and the locale), then adds each line on its own with `checkout.lines_add`. A line that fails is skipped, and the page names how many were skipped (AC-F30-14).
  - The code is added last. An inactive code stays on the checkout with its F13 hint.
  - When no line was added, the page shows the empty-checkout message.
  - The cookie `hco_pl_{key}` (30 minutes) brings the same link back to the same active checkout (BR-F30-71).
- **References are variant ids only.** The Storefront API has no SKU lookup, so a `sku:` reference in a link is skipped. The admin operation `hosted_checkout.permalink_build` (`POST /hosted-checkout/permalink`, `checkouts:read`) resolves SKUs to variant ids with F07 `variant.list`. It returns the URL, an HTML button snippet with the F26 label `hosted_checkout.permalink.button`, and warnings `VARIANT_NOT_FOUND` and `VARIANT_NOT_PURCHASABLE` (not purchasable in the channel). Its errors are `PERMALINKS_DISABLED` and `TOO_MANY_LINES`.
- **Not yet checked by the link builder:** whether the code is active in the channel. That waits for an F13 read operation.
- **Recovery route:** `GET /{environment id}/r/{token}` restores the cart with F15 `checkout.recover` and answers 303 to its page. An invalid or expired token, or a checkout that needs sign-in first, is a 404.
- **F15 `checkout.recovery_url` does not point at this route yet.** The §8.10 switch on `recovery_target` belongs in F15, the module of another track, and is open item Z for that track. Until then, recovery links follow the channel's F05 `cart_recovery` template.

**F30 part 2 as built (dashboard, support link, page, headers).**

- **Notice translations (§5.2):** `hosted_checkout_settings.translation_update` (`PUT /hosted-checkout/settings/translations/{locale}`, `checkouts:configure`) sets or (with `notice: null`) removes the notice of one active locale of the environment (F05 `environment_locale.list`; LOCALE_NOT_ENABLED otherwise), with audit and `hosted_checkout.settings_updated` (`changed_fields: ['notice']`). `hosted_checkout_settings.get` lists them as `translations`. `config_get` with `locale` returns the notice of that locale, else of its language, else the base notice. Dashboard: _Translations (n)_ under the notice opens a dialog with one field per other language (§12.1); the F05 translation drawer is not used.
- **Link builder (§12.3):** `/settings/checkout/hosted/links` (_Build a checkout link_ in the page header): channel (when more than one), products from the variant picker with quantities, an optional code, then `hosted_checkout.permalink_build`; the URL and the HTML button with Copy, and the warnings by product name. Not built: the dialog from the product detail page, the snippet style choice, the locale, and the live code check (waits for an F13 read operation, as the operation itself).
- **Support link (§9.1):** `hosted_checkout.url_create_admin` (`POST /hosted-checkout/support-url`, `checkouts:recover`) reads the checkout with F15 `checkout.get` and makes the same §8.2 URL as `url_create`, with no customer in the token: a customer-owned checkout opens on the sign-in panel. It is an MCP tool; the button on the F15 checkout detail page belongs to that module's dashboard.
- **Page (F30.6):** a gift line (`is_gift` with `gift_promotion_rule_id`) shows _Free gift_ and _No thanks_, which calls `checkout.gift_decline`. `MINIMUM_ORDER_AMOUNT_NOT_REACHED` shows a summary banner with the minimum and the missing amount (`details.minimum`, `details.missing`).
- **Headers (§14, part of F30.12):** `src/proxy.ts` sets a nonce-based CSP on every page (`script-src 'self' 'nonce-…' 'strict-dynamic'`, no third-party scripts; `style-src 'self' 'unsafe-inline'` because the theme is applied as CSS properties; `img-src 'self' https: data: blob:`; `form-action 'self' https:` for the PSP redirect form of §8.5; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'none'`); Next.js puts the nonce on its scripts. `next.config.ts` adds HSTS (2 years, subdomains), `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff` and a Permissions-Policy. The static 404 page carries no nonce, so its scripts do not run; it needs none. The script inventory, change detection, axe checks and size budget are below (F30.12).

**Step by step design as built (§8.4.1, §8.6, §8.8).**

- **Why:** the page had plain sections one under another. The new design is the one chosen from three proposals on 25. 12. 2026.
- **Theme:** color keys `header` and `header_text` and the font `barlow` (migration 0131 widens the font check). Without a header color the header and the summary keep the surface color, so existing logos stay readable.
- **Barlow** comes from `@fontsource/barlow` and `@fontsource/barlow-condensed` (OFL), built into the app; a browser loads the files only when the store uses the font. The other named fonts are still local stacks.
- **Pictures:** F15 checkout lines have `variant.thumbnail_asset_id`; the F18 storefront order has `thumbnail_asset_id` on its lines and `channel_id` (for the theme and the store link). Both are additions that show data these modules already keep.

**F30.12 as built (accessibility, scripts, budget).**

- **Script inventory (PCI DSS 6.4.3):** `src/lib/script-inventory.ts` lists every script the pages may load, why, and what guarantees its integrity. Today these are only the page's own scripts and the inline page data of Next.js. A PSP script is added there by the slice that brings it, with SRI where the PSP supports it.
- **Check of the built pages:** `pnpm check:scripts` (CI, `pnpm check`) starts the production build, opens the checkout and the order page and fails on a script outside the inventory, a script without the nonce of the CSP, or more than 165 KB of gzipped JavaScript (checkout page now 158 KB, order page 134 KB). LCP and INP are not measured in CI: Lighthouse is not used.
- **Change detection (PCI DSS 11.6.1):** the CSP has `report-uri /api/csp-report`; a blocked script becomes a `csp_violation` line in the service's log with the directive, the blocked origin and the kind of page, never the page address (it holds ids and tokens). The alert on that line is set up with log monitoring at deployment.
- **Accessibility:** axe (WCAG 2.2 A/AA) runs in the tests over the checkout page with every section, an empty checkout, a pending payment and an unreadable checkout. Contrast is not part of it, because the colors are checked when they are saved (§8.8, AC-F30-15). The document has the language of the shopper's texts, a level-one heading and a `main` landmark. The manual screen-reader pass per release stays open.
- **Pay button (BR-F30-33):** the obligation wording shows when the channel's default country or the shipping address is in DE or AT. Not built: the German text (F26.11) and refusing an override that removes the wording (`MESSAGE_OVERRIDE_REQUIRED_WORDING`).

**Failures as built (§13).**

- **The API does not answer** (no connection, no answer within 15 s for a read and 40 s for a write, 429 or 5xx): the page says that the store is not answering, with _Try again_. The same page shows when the delivery methods, payment methods or countries cannot be read, so the page never claims that nothing can be delivered or paid. Loyalty, gifts, logo and pictures are left out instead.
- **A step fails:** the message stands at the step and what the shopper typed stays, also when the shopper's own connection drops.
- **Payment whose result is not known:** completing is asked again once (it gives the same order, F15 §8.8), then the waiting view of §8.5 takes over. The shopper is never told that a payment failed because the API did not answer. After 60 s the waiting view asks the gateway for the result (`payment.transaction_process`) before it tries the completion. When the order exists but the channel settings cannot be read, the hosted order page confirms it.
- **Completed or expired checkout:** "This order was already placed" with _View the order_ only in the browser that paid it (cookie `hcp_{checkout}`), or "Your cart has expired"; both with _Return to store_. A step refused because the checkout is closed reads the page again.
- **Links that open no checkout** (§8.7, §8.10) go to `/{environment}/link`, which says that the link is not valid, or offers another try when only the API failed. Before, the browser showed its own 404 page.
- **Texts:** the `bs`, `hr` and `sr` texts of `packages/messages/translations` are built into the service and used for keys that F26 does not answer.

## 17. Open questions

1. **Hosted customer account pages** (order history, returns, address book): not decided. Recommendation: wait for demand from hosted-checkout merchants; the order page by token covers confirmation emails.
2. **Pricing**: is hosted checkout included in every plan, or an F03 entitlement on higher plans? Recommendation: included, because it lowers the barrier for the merchants who most need it; custom checkout domains already count toward `custom_domains.max`.
3. **Cart widget**: a drop-in JS cart (button + drawer) for sites that have no cart at all, beyond permalinks. Would need a public script and its own consent handling.
4. **Post-purchase upsell and F11 placements** on the hosted page: later, once F11 post-purchase upsell exists for custom checkouts.
5. **Payment links for draft and unpaid orders (F18)** on the same host: likely cheap to add (`/p/{order_token}`), needs F18 to expose the order-payment flow publicly.
6. **Configuration promotion** (F02): should hosted checkout settings be part of staging → production promotion? Recommendation: yes for branding and links, never for `status`.
7. **Additional fonts / uploaded fonts**: closed list in v1.1; uploads raise licensing and performance questions.
