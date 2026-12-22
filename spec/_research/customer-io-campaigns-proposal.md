# Campaigns (F19): Customer.io review and proposed refinement

**Status:** Accepted 2026-12-22 with all five recommendations of §9 (03 R-29, R-30, R-31). The specs are normative now; this document is the background. · **Changed:** F19, F25, F26, 03, 04, 06, 91, `design/admin-ui`, `tracking/tracks.yaml`

**Basis:** the official docs at docs.customer.io, read on 2026-12-22 (docs only, not the live product), F19 v0.1, and the code on `slice/F18.11-returns-storefront`. Statements about Customer.io come from its docs; recommendations are ours.

---

## 1. Summary

1. **F19 already covers most of Customer.io.** The gap is not missing features. F19 is too large to start with, and its screens are as technical as Customer.io's.
2. **MVP = one-time emails + four ready-made automations + a small step editor**, built on data the platform already has. No browser tracking, no A/B tests, no SMS and no campaign hub yet.
3. **New: a plain-language layer (§4).** Merchants pick sentences such as "Hasn't ordered in the last 90 days". Code, API and database keep the strict grammar. One registered definition links the two, so they cannot drift.
4. **We should be safer than Customer.io by default.** A purchase stops reminders, every skipped email shows a reason, and a missing first name never blocks an email.
5. **Three things block marketing email today**, whatever we build on top: sign-up consent is not saved, the preference page is read-only, and the only email editor is a code editor.

Decisions needed from you are in §9.

---

## 2. Customer.io compared with F19

Naming: Customer.io now calls campaigns **Automations** and newsletters **one-time sends**. Its API still uses the old names.

Stages: **MVP** · **Next** (soon after) · **Later** (kept in the F19 spec, not scheduled now) · **No**.

### 2.1 Automations

| Customer.io | F19 v0.1 | Stage | Our approach |
|---|---|---|---|
| Event trigger with data filters | Yes | MVP | Named commerce moments, not event names |
| Attribute or segment trigger; choice of current or future people | Yes | MVP | Daily check. The choice stays visible afterwards (theirs is not shown again) |
| Important date (birthday, anniversary) | Yes | Next | Birthday automation |
| API, webhook and form triggers | Yes; form via consent event | Later | |
| Object triggers, geofences | No | No | We own carts and orders, so no generic objects are needed |
| Re-entry: once, every time, once per period | Yes | MVP | One setting: "How often can the same customer get this?" |
| Exit conditions | Yes | MVP | "Stop when they place an order" is on by default |
| Goal, window up to 90 days | Yes | MVP | Fixed: placed an order. No setup |
| Time delay | Yes | MVP | |
| True/false branch | Yes | MVP | "Check", with Yes and No |
| Wait until (up to 20 paths) | Yes | Next | Always needs a maximum wait. Theirs can hold a person forever |
| Time window | Yes | MVP as a setting | One "sending hours" setting. Theirs only affects the next step |
| Multi-split, random split, experiments, holdout | Yes | Later | |
| Update person, send event, webhook step | Yes | Later | |
| Query objects and collections, LLM step | No | Later / No | Products and orders are native |
| Hold messages for approval | Yes (`draft_queue`) | Later | Theirs is the default, and a common reason nothing gets sent. Ours stays "send" |
| Edit live with a draft and publish summary | Yes | MVP, reduced | People already inside finish on the old version |

### 2.2 Audiences and data

| Customer.io | F19 v0.1 | Stage | Our approach |
|---|---|---|---|
| Data-driven segments | Yes | MVP | "Audience", calculated when used (§3.3) |
| Manual and snapshot segments | Static only | Next | Hand-picked list, CSV |
| Nested And/Or groups | 4 levels | MVP: one level | "Match all" or "match any" |
| Page and screen views, anonymous people | Yes | Next | Needs tracking (F19.2, F19.26–28) |
| Computed traits, predictions, RFM | More than theirs | Next | F14 already has RFM columns |
| Ad audience sync | Open question | Later | F24 connector |
| Sign-up forms | Storefront operation only | Next | The storefront calls `consent.subscribe` today |

### 2.3 Messages and consent

| Customer.io | F19 v0.1 | Stage | Our approach |
|---|---|---|---|
| Email | **Built** | MVP | |
| Visual editor, reusable parts | F19.10 | MVP, small | Eight blocks (§3.4) |
| One-time send | F19.19 | MVP | Audience → Email → Time → Check and send |
| A/B test, send-rate ramp, recipient time zone | Mostly | Next | One time zone is enough for the first merchant |
| Topics, unsubscribe, consent history | **Built** (API) | MVP | Finish the public page |
| Message limits | **Built** | MVP | On by default |
| SMS | Pipeline **built** | Next | Needs quiet hours screen, opt-in capture and a provider |
| WhatsApp, Viber, push, in-app | F19.23 | Later | Viber first for this region |
| Localization | Yes | MVP | `bs`, `hr`, `sr` |
| Readiness checks, test send | Lint and test send **built** | MVP | |
| Click heatmap, inbox previews | No | Later | |

### 2.4 Results, AI and administration

| Customer.io | F19 v0.1 | Stage | Our approach |
|---|---|---|---|
| Sent, delivered, opened by a person, clicked | **Built** | MVP | One rate basis (delivered), one store time zone |
| Conversions | F19.20 | MVP | Orders and revenue are the main result. At Customer.io, revenue sits in a separate goals feature that is being reworked |
| Per-step counts | Yes | MVP | Under each step |
| Reports, dashboards, SQL | F22 | Later | |
| AI builds segments and automations | MCP composites | Next | Their public API cannot create automations; ours can from day one |
| AI needs permission for live changes | Yes, by permission | MVP | Applies to API, MCP and dashboard alike. Their CLI ignores that setting |
| Campaign hub, calendar, budget | F19.29–33 | Later | They have no equivalent. Useful once there is something to group |

---

## 3. MVP scope

### 3.1 What the merchant gets

*Marketing › Campaigns* with three tabs: **Automations · One-time emails · Audiences**. The Campaigns and Calendar tabs (R-27) arrive with the hub.

1. Turn on a ready-made automation in one short form.
2. Open it in the step editor, or start from an empty one.
3. Send a one-time email to an audience, now or at a set time.
4. See orders and revenue, and the reason for every email not sent.

### 3.2 Ready-made automations

| Automation | Starts when | Default steps | Stops early |
|---|---|---|---|
| **Abandoned cart** | `checkout.abandoned` | Email → wait 1 day → email → wait 2 days → last email, with an optional discount code | Order placed, cart empty |
| **Welcome new subscribers** | `messaging.consent.changed` to subscribed | Email, optional code → wait 3 days → email | Unsubscribed |
| **After a purchase** | `order.fulfillment.delivered` | Wait 3 days → thank you and care tips | Order returned |
| **Win back customers** | Customer joins the "no order in 90 days" audience | Email → wait 7 days → email with an optional code | Order placed |

All four starting signals exist in code, except the daily audience check. Back-in-stock, order and shipping emails are already transactional notifications (F19.12) and are not duplicated.

Cart and checkout abandonment are **one** automation: the built `checkout.abandoned` event does not say which step the shopper reached (§7, item 2). Customer.io needs a `cart_updated` event plus a three-path wait to do the same; our event already means "this cart has been idle".

**Consent limits the reach.** These are marketing emails, so they go only to people who agreed. That is why saving consent (F19.35) comes first. Whether a cart reminder may go out without consent in Bosnia and Herzegovina is a question for the legal review in 90 §K8.

### 3.3 Audiences

- Calculated on demand from Postgres: a live count, 20 sample customers, and "can receive email".
- F14's customer-group rule compiler is built and covers orders, spend, dates, place, language, tags and RFM. F19 uses it through an internal operation instead of a second engine. F19 adds consent, email activity and "bought a product or category".
- No stored membership, except for an audience that starts an automation. A daily job compares it with the previous day.
- Discounts limited to segments (F13) still need the full membership engine (F19.6) and stay out of the MVP.
- Naming: F14 already has **customer groups** (commercial terms such as wholesale). The merchant word for a segment is therefore **Audience**, never "group".

### 3.4 Email editor

Blocks: text, image, button, product, cart items, discount code, divider, footer. The footer with unsubscribe link and address is always present and cannot be deleted from marketing emails.

Personal details are inserted as chips: **First name**, not `{{ customer.first_name }}`. Inserting one asks "If we don't know it, write…" and pre-fills a value. The code editor remains for users who turn on technical details (§4.6).

### 3.5 Step editor

Four steps, in the accepted canvas design (`spec/design/admin-ui` §6):

| Step | Technical type |
|---|---|
| Send an email | `send_email` |
| Wait | `delay`, mode `duration` |
| Check | `condition` |
| Give a discount code | `issue_coupon` |

Everything else is an automation setting: how often a customer can get it, when to stop, sending hours. An empty path simply ends.

### 3.6 Results

- Per automation, step and one-time email: sent, delivered, opened by a person, clicked, orders, revenue, unsubscribed.
- **An order counts when the customer clicked an email up to 5 days earlier.** The last click wins. Opens are not used: mail apps open emails automatically. (BR-F19-110 also credits opens within one day; we propose that as an option, off.)
- The rule is printed on the screen in one sentence. Cancelled orders are removed and refunds deducted.

### 3.7 Explicitly not in the MVP

Tracking SDK and browse abandonment, computed traits, A/B and holdout, recipient time zones, SMS and other channels, webhooks, staff approval, simulation with virtual time, campaign hub, calendar, ad audiences, live migration of people between versions. The specification of these stays in F19.

---

## 4. Plain-language layer (new F19 §12.0 and §8.20)

### 4.1 Principle

> Strict words in code. Everyday words on screen. One definition connects them.

Customer.io asks marketers to build `last_order_at` *is a timestamp before a relative date of 90 days ago*. Our own draft has the same problem: "concurrency key `event.subject.id`", "`not_sent` port toggle", "Lookback exceeds your event retention".

### 4.2 Phrases

A **phrase** is a complete sentence with a few editable slots. The merchant never chooses a field, an operator and a value separately.

```ts
// packages/contracts: automation phrases (sketch)
definePhrase({
  key: 'orders.none_within',
  category: 'orders',                        // section in the picker
  usable_in: ['audience', 'check'],
  message: 'campaigns.phrase.orders_none_within',
  slots: { days: { type: 'integer', min: 1, max: 730, default: 90 } },
  // strict grammar (F19 §8.4), the only thing that is stored
  compile: ({ days }) => all(
    orderAggregate('orders_count', 'gte', 1),
    orderAggregate('days_since_last_order', 'gte', days),
  ),
  // strict grammar → slots, or null
  match: (condition) => …,
});
```

- **Only the strict definition is stored**, never the phrase. The screen finds the phrase with `match`.
- A rule made through the API or MCP that matches no phrase is shown as "Custom rule, made outside this screen". It can be kept or removed, not edited.
- The same catalog drives the picker, the summary under each step, the review page and MCP explanations.

### 4.3 MVP phrases

Bosnian texts are drafts for a native-speaker review.

| English | Bosnian (draft) | Strict definition |
|---|---|---|
| Has ordered at least **[2]** times | Najmanje **[2]** narudžbe | `orders_count gte 2` |
| Has never ordered | Bez ijedne narudžbe | `orders_count eq 0` |
| Ordered in the last **[30]** days | Narudžba u posljednjih **[30]** dana | `last_order_at within_last 30d` |
| Has ordered before, but not in the last **[90]** days | Ranije narudžbe, ali nijedna u posljednjih **[90]** dana | `orders_count gte 1` and `days_since_last_order gte 90` |
| Has spent at least **[500 KM]** in total | Ukupna potrošnja najmanje **[500 KM]** | `total_spent gte 500.00 BAM` |
| Has bought **[product or category]** | Kupljeno: **[proizvod ili kategorija]** | `product_affinity purchased` |
| Has never bought **[product or category]** | Nikad kupljeno: **[proizvod ili kategorija]** | the same, `count eq 0` |
| Became a customer in the last **[30]** days | Kupac tek u posljednjih **[30]** dana | `customer.created_at within_last 30d` |
| Lives in **[place]** | Mjesto: **[mjesto]** | `geography in` |
| Uses the store in **[language]** | Jezik: **[jezik]** | `customer.locale in` |
| Has the tag **[tag]** | Oznaka: **[oznaka]** | `custom.tags contains_any` |
| Is in the customer group **[group]** | Grupa kupaca: **[grupa]** | `customer_group in` |
| Clicked an email in the last **[90]** days | Klik na e-poštu u posljednjih **[90]** dana | `message_activity clicked` |
| Cart is worth at least **[100 KM]** *(check only)* | Vrijednost korpe najmanje **[100 KM]** | `context checkout.total gte` |
| This is their first order *(check only)* | Ovo je prva narudžba | `orders_count eq 1` (order events do not carry `is_first_order` yet) |

"Can receive marketing email" is not a phrase. It is always applied, and shown beside the count: "1,240 customers, 860 can receive email".

### 4.4 Writing rules

1. **Say the time span in the sentence.** Customer.io's "has been performed" means *ever*, while an exit only looks at what happens after entry. Ours says "ever", "in the last 30 days" or "since this automation started".
2. **Say who is included.** Their "not in the past X days" silently skips new customers. We have two separate phrases: "never ordered" and "ordered before, but not in…".
3. **Left is not the same as isn't in.** "Leaves the audience" and "isn't in the audience" are different phrases.
4. **Numbers and dates get real inputs:** a number with days, a date picker, an amount with currency. No formats to learn.
5. **Whole sentences only** (BR-F26-03). Slots are F26 rich tags, so every language can order them freely.
6. **Avoid gendered verbs.** Bosnian, Croatian and Serbian past tense carries gender ("naručio/naručila"). Prefer noun forms: "Bez narudžbe u…".
7. **Errors say what to do**, not what failed.

### 4.5 Word list

This becomes glossary terms in F26 and applies to screens, emails to staff and help texts.

| In code and API | On screen | Customer.io says |
|---|---|---|
| `journey` | Automation | Automation |
| recipe | Ready-made automation | Recipe |
| `broadcast` | One-time email | One-time send |
| `segment` | Audience | Segment |
| trigger | Starts when | Trigger |
| node | Step | Block |
| `condition`, ports `true` / `false` | Check, Yes / No | True/False branch |
| `delay` | Wait | Time delay |
| enrollment | Customer in this automation | Journey |
| `exit_conditions` | Stop early when | Exit conditions |
| `goal`, conversion | Result: placed an order | Conversion criteria |
| `re_entry_policy` | How often can the same customer get this? | Frequency, every re-match |
| `include_current_members` | Include customers who already qualify | Current people and future additions |
| `issue_coupon`, template voucher | Give a discount code | – |
| frequency cap | Most marketing emails per customer | Message limit |
| quiet hours, time window | Sending hours | Time window |
| `topic` | Type of email | Topic |
| suppression | Blocked address | Suppressed |
| hard / soft bounce | Address doesn't work / temporary problem | Hard / soft bounce |
| human open | Opened | Human opened |
| `holdout` *(later)* | Comparison group that gets nothing | Holdout |
| `ab_split` *(later)* | Test two versions | Experiment |
| `webhook` *(later)* | Send to another app | Send and receive data |

**"How often" options:** Only once · Each time, with at least [30] days between · Every time.

**Not-sent reasons** (`drop_reason`), always with a next step:

| Code | On screen |
|---|---|
| `no_consent` | This customer hasn't agreed to marketing emails. |
| `no_address` | We don't have an email address for this customer. |
| `suppressed` | This address is blocked because earlier emails bounced or were marked as spam. |
| `frequency_cap` | This customer already got [4] marketing emails in [7] days. *Change the limit* |
| `render_error` | Something in this email couldn't be filled in. *Open the email* |
| `channel_not_configured` | Email sending isn't set up yet. *Set it up* |
| `sender_unverified` | Your sending address isn't confirmed yet. *Confirm it* |

**Publishing problems** (`JRN_*`):

| Code | On screen |
|---|---|
| `JRN_PORT_REQUIRED` | Choose what happens when the answer is No. |
| `JRN_MISSING_TEMPLATE` | This step has no email yet. |
| `JRN_TEMPLATE_CONTEXT_MISSING` | This email shows cart items, but the automation doesn't start from a cart. |
| `JRN_COUPON_TEMPLATE_INVALID` | This discount is no longer active. Choose another. |

### 4.6 Technical details, for those who want them

A per-user switch, **Show technical details**, off by default. It shows ids, step keys, event names, the JSON definition and the email code editor. It adds information and never becomes the only way to do something.

### 4.7 How we keep it that way

- **Banned words in CI.** All campaign screens use a new message namespace `campaigns.*`. Its messages, except `campaigns.dev.*`, may not contain: event, attribute, node, port, segment, enrollment, payload, webhook, Liquid, JSON, boolean, null, timestamp, trigger, concurrency, suppression, UTM.
- **Contract tests.** For every phrase, `match(compile(slots))` returns the same slots, and no definition matches two phrases.
- **Coverage test.** Each `drop_reason`, `JRN_*` code and MVP step type has a screen text in every supported language.
- **People test.** Before release, three shop owners each set up an abandoned cart automation and a win-back audience without help.

### 4.8 Example

Abandoned cart, as the merchant reads it:

> **Starts when** a customer leaves items in their cart for 1 hour
> **1. Send an email** "You left something behind"
> **2. Wait** 1 day
> **3. Check:** is the cart worth at least 100 KM?
> – **Yes:** give a 10% discount code, valid for 48 hours, then send "A little something for you"
> – **No:** send "Your cart is still here"
> **Stop early when** they place an order · **How often:** each time, with at least 7 days between · **Sending hours:** 08:00–21:00

---

## 5. Proposed rules

Numbers continue from BR-F19-156 and AC-F19-86.

- **BR-F19-157** Every trigger, condition, step, setting, drop reason and validation code offered in the dashboard has a phrase or message in the §4 catalog. An entry without one cannot be offered.
- **BR-F19-158** The strict definition is the only stored form. Phrases are derived when read.
- **BR-F19-159** New marketing automations stop when the customer places an order. Turning this off is allowed. *Welcome* and *After a purchase* have it off.
- **BR-F19-160** Re-check before every send: if the cart was ordered or emptied, or the order was returned, the email is not sent and the automation ends.
- **BR-F19-161** Inserting a personal detail requires a fallback text. A missing value uses the fallback and never causes `render_error`.
- **BR-F19-162** When an audience starts an automation, activation asks whether to include customers who already qualify, shows the number, and records the answer on the automation page. Default: no.
- **BR-F19-163** The seeded limit "Email: at most 4 in 7 days" is active in new environments. Emails above it are skipped with a reason. A one-time email shows before sending how many customers will be skipped.
- **BR-F19-164** Marketing email has sending hours, default 08:00–21:00 store time. Outside them the email waits; it is not skipped.
- **BR-F19-165** MVP publishing affects new customers only. Customers already inside finish on their version (`migration_policy = keep`), or the merchant stops them all.
- **BR-F19-166** An AI agent or API key changes a live automation only with `automations:publish`. The same rule applies on every surface.
- **BR-F19-167** Imported or back-dated activity never starts an automation. (Customer.io warns that imported customers can enter by accident.)

**Acceptance criteria**

- **AC-F19-87** Given a customer in *Abandoned cart* waiting for email 2, when they order, then no further email is sent.
- **AC-F19-88** Given a customer without a first name and the fallback "there", then the email is sent with "Hi there".
- **AC-F19-89** Given the "ordered before, but not in the last 90 days" audience, then a customer who never ordered is not in it.
- **AC-F19-90** Given a rule created through the API that matches no phrase, then the dashboard shows it as a custom rule and saving other changes leaves it intact.
- **AC-F19-91** Given a shopper registers with the marketing box ticked, then email consent is stored with source, text and time; when it is not ticked, nothing is subscribed.
- **AC-F19-92** Given a one-time email to 1,000 customers of whom 150 reached the limit, then the check page says 150 will be skipped and the results list them with that reason.
- **AC-F19-93** Given an email clicked on day 1 and an order on day 4, then the order and its revenue appear for that email; a refund reduces the revenue.
- **AC-F19-94** Given the UI language is Bosnian, then every MVP automation screen contains no banned word and no English text.

---

## 6. Build slices

Existing slices are split into parts, as `tracks.yaml` already allows. **Built:** F19.1, F19.7, F19.8, F19.9, F19.11, F19.12.

| Order | Slice | Contents | Needs |
|---|---|---|---|
| 1 | **F19.35 Ready for marketing** (new) | Save consent from sign-up and checkout; working, branded preference page; consent reset on email change (BR-F19-75); erasure of F19 data (from F19.24); message log screens | F14, F15 |
| 1 | **F19.34 Plain-language layer** (new) | Phrase catalog, word list, `campaigns.*` namespace, banned-word check, coverage tests; rewording of the messaging and template screens already built | F26 |
| 2 | **F19.5 part 1: Audiences** | Audience screens, count and samples, F14 rules, consent, purchases, email activity | F19.34, F14 internal operation, F18 purchase lookup |
| 2 | **F19.10 part 1: Email editor** | Eight blocks, personal-detail chips with fallback, phone and desktop preview | F19.9 |
| 2 | **F19.13–15 part 1: Automation engine** | Versions, entry rules, four steps, waits, stop rules, per-step counts | F19.11 |
| 3 | **F19.19 part 1: One-time emails** | Four-step flow, schedule in store time, pause and cancel | F19.5 p1, F19.10 p1 |
| 3 | **F19.20 part 1: Results** | Last-click orders and revenue, cancellations and refunds | F19.11, F18 |
| 3 | **F19.18 part 1: Step editor** | Canvas with four steps, problems list, test email | F19.13–15 p1, F19.34 |
| 4 | **F19.21 part 1: Four ready-made automations** | Forms, seeded emails in `en`, `bs`, `hr`, `sr` | All above |

Slices with the same order number can run in parallel. One-time emails and automations are independent, so either can ship first.

The message log screens appear to be in progress on `slice/F19-messaging-next`. Coordinate before starting F19.35.

**Next**, in this order: birthday · hand-picked audiences and CSV · wait until · SMS · tracking and browse abandonment · A/B test for one-time emails · reviews and replenishment · Viber · campaign hub.

---

## 7. Problems found in the current spec and code

| # | Finding | Proposed fix |
|---|---|---|
| 1 | **Two engines are specified.** 04 §5.3 runs journeys on Temporal. F19 §5.14 and §8.8 specify Postgres timers and leases. Temporal is not installed | Decision D1 |
| 2 | Built `checkout.abandoned` has no `furthest_step` or `payment_failed`, which F19 R1, R2 and contract C-02 require | One cart automation in the MVP; add the fields later |
| 3 | F19 and C-06 call `voucher_code.issue` with template vouchers. The code has `voucher.issue_personal_code`, which already returns the same code for the same reference | Use the built operation; drop `is_template` from the MVP |
| 4 | Sign-up accepts `accepts_marketing`, but no code saves it | F19.35. Worth fixing before launch even without campaigns |
| 5 | F19 keeps its own order statistics in `customer_profile`, and nothing consumes F14's `customer.stats_updated` | Audiences read F14's statistics |
| 6 | RFM is specified in both F14 and F19 | F14 owns it |
| 7 | F19.5 depends on tracking and computed traits, which delays every audience | Part 1 removes that dependency |
| 8 | Message limits are seeded inactive | BR-F19-163 |
| 9 | F19 §12 describes screens in technical terms throughout | Rewrite with §4.5 |
| 10 | `č ć š ž đ` are outside the basic SMS alphabet, so a text part drops from 160 to 70 characters | When SMS arrives, warn with the price effect and offer to remove the marks |

---

## 8. Spec edits if accepted

| File | Edit |
|---|---|
| F19 | Header baseline; new §1.4 stages; §8.20 phrase catalog; §12.0 language rules and §12 wording; BR-157…167; AC-87…94; §16 parts and new slices; §17 |
| 03 | New contract for F14 rule evaluation (`customer.match_rules`) and F18 purchase lookup (`order.customers_by_purchase`); amend C-02 and C-06 |
| 04 | §5.3, following D1 |
| F26 | Glossary terms and the banned-word check in §8.8 |
| 91, `tracks.yaml` | T4-A reordered as in §6; F19.35 pulled into M3 |

The internal operation names above are proposals.

---

## 9. Decisions

| # | Question | Recommendation |
|---|---|---|
| **D1** | Postgres timers or Temporal for the first version? | **Postgres.** Four step types do not justify running a Temporal cluster with its own database. F19 already specifies the timers, and the worker already runs scheduled jobs. Keep the engine behind an interface so Temporal can replace it. This reverses a "Decided" entry in 04 |
| **D2** | Step editor in the MVP, or only ready-made automations? | **Include it, with four steps.** Dropping it is the biggest possible saving, but merchants could then only change times and texts |
| **D3** | Is SMS needed for the first merchant at launch? | **No, email first.** The sending part is built, so SMS is the natural next channel |
| **D4** | Should email opens count towards revenue? | **No, clicks only.** Smaller but honest numbers |
| **D5** | On-screen names "Automation", "One-time email", "Audience" | **Yes**, with native review of the `bs`, `hr` and `sr` terms |

---

## 10. Sources and limits

Main pages, all under `https://docs.customer.io/messaging/`: `send/automations/` (`triggers`, `exit-conditions`, `conversions`, `edit-live/*`, `troubleshoot/*`), `send/workflows/*`, `send/recipes/cart-abandonment`, `segmentation/` (`data-driven-segments`, `past-x-days-help`, `faq-timestamps`), `objects-data/getting-started-objects-collections`, `send/broadcasts/one-time-sends`, `send/message-limits/overview`, `channels/subscriptions/*`, `channels/message-statuses`, `channels/sms/character-encoding`, `liquid/using-liquid`, `metrics/` (`analytics`, `goals`, `automation-metrics`). Also `/ai/agent/get-started`, `/ai/mcp/get-started`, `/accounts/billing/plan-features`.

- We did not use the live product, so on-screen labels may differ from the docs.
- Customer.io's docs contradict each other in places, for example on default exit rules and on the languages of the subscription page. None of our proposals depend on those points.
- Mobile push, geofences, WhatsApp templates and Design Studio internals were only skimmed, because they are outside the MVP.
