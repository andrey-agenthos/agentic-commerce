# @commerce/messages

F26 slice F26.1: message format and tooling. Every user-facing string of the platform is a **message** declared in code; this package defines how, extracts the declarations for `ui_message`, validates them and keeps string literals out of the UI. The catalogs, the runtimes and the translation console are later F26 slices.

## Declare a message

```ts
import { defineMessage } from '@commerce/messages';

export const refundButton = defineMessage({
  key: 'orders.detail.refund_button', // <namespace>.<area>.<name>, BR-F26-01
  source: 'Refund', // English ICU MessageFormat
  description: 'Button on the order page that opens the refund dialog.', // translator context, mandatory
  ui_element: 'button',
  max_length: 20, // required for button, label, email_subject
});

export const orderCount = defineMessage({
  key: 'orders.list.count',
  source: '{count, plural, one {# order} other {# orders}} for {customer_name}',
  description: 'Summary above the order list. {count} is the number of orders.',
  ui_element: 'label',
  max_length: 60,
  placeholders: [
    { name: 'count', type: 'integer', example: 3 },
    { name: 'customer_name', type: 'string', example: 'Anna' },
  ],
});
```

- Everything in the call is a **literal**: the extractor reads it from the syntax tree and never runs your code.
- Namespaces are the registry in `src/namespaces.ts` (the v1 rows of F26 §5.2, seeded by the migration). A module adds its own in its own slice.
- `override: 'org'` marks a term an organization may rename (Enterprise); `'environment'` is for namespace `storefront`.
- `messageKey('errors.NOT_FOUND')` references a key without rendering it (error envelopes, deferred messages). The check fails when the key is not declared.
- Until the runtimes land (F26.3, F26.4) the descriptor is `{ key, source }`; render the source as it is.

## Check and extract

```bash
pnpm messages:check                       # what CI runs
pnpm messages:extract --out out.json      # the payload for ui_message.sync_from_source
```

`check` scans `apps/*/src` and `packages/*/src` (tests excluded) and fails on: non-static declarations, bad keys, unknown namespaces, duplicate keys, invalid ICU, undeclared, unused or untyped placeholders, tags not in `allowed_tags`, missing translator context or `max_length`, and `messageKey()` of an undeclared key (F26 §8.8 items 3 and 4). Declared-but-unused keys and missing required labels (every standard error code needs `errors.<CODE>`, item 5) are warnings until F26.4 moves the gateway's English error texts into the catalog; pass `--strict-required` to make the labels errors. Item 5 for `ui_visible` enums and permission codes is added when those registries exist.

### The dashboard stand-in

`apps/admin/src/shared/i18n` has its own `defineMessage({ key, source })` until each module moves to this package. `check` reads it like the package's (imports resolved by path, including one-line key-prefix helpers such as ``const m = (key, source) => defineMessage({ key: `taxes.${key}`, source })``), so every dashboard message counts. For these declarations it checks static literals, key format, registered namespaces, ICU syntax, duplicates and use. It does not yet require `description`, `ui_element` or placeholders (reported as one `MESSAGE_CONTEXT_MISSING` warning), and they stay out of the `extract` payload. Namespaces and short keys that predate F26 §5.2 are listed in `LEGACY_NAMESPACES` (`src/namespaces.ts`) and reported as one `KEY_LEGACY_SHAPE` warning; any other unregistered namespace is an error. A message in an object that is indexed (`x[key]`) or enumerated (`Object.values(x)`) counts as used.

On `main`, CI uploads the extraction as the `messages-extraction` artifact.

## Lint rules (F26 §8.8 item 2)

`@commerce/messages/eslint` exports the plugin and a ready config. The React preset (F25.1) spreads it into the UI packages:

```js
import { messagesLint } from '@commerce/messages/eslint';
export default [...base({ tsconfigRootDir }), { files: ['src/**/*.{ts,tsx}'], ...messagesLint }];
```

| Rule                         | Reports                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `messages/no-literal-text`   | text in JSX, string literals as JSX children, text attributes (`title`, `placeholder`, `alt`, `aria-label` …), `toast('…')`    |
| `messages/no-manual-format`  | `toLocaleString()`, `toLocaleDateString()`, `toFixed()` …, `new Intl.NumberFormat()` and the like (use the F26 format library) |
| `messages/no-message-concat` | `+` or a template literal joining the result of `t(...)`, `formatMessage(...)` …                                               |

## Validate a text

`validateText(message, text, locale)` from `@commerce/messages/tooling` is F26 §8.3 for translations and overrides: ICU syntax, same placeholders, plural categories of the locale (from CLDR through `Intl.PluralRules`), allowed tags, rendered length. `validateSource` is the same for the English source plus BR-F26-07/08. A plural that lacks a category its language needs is an error (AC-F26-05), not the warning the §8.3 pseudo-code once said.

## Catalog builds (F26.2)

`@commerce/messages/catalog` is the pure part of F26 §8.5–8.7: what a locale serves (`servableStatuses`, `resolveMessage`), the payload of one namespace (`buildNamespaceCatalog`, which also validates every servable translation and measures completeness), `pseudoAccented` / `pseudoRtl` for `en-XA` and `ar-XB`, the manifest and the object paths. Reading rows, uploading files and `ui_catalog_build` bookkeeping live in `apps/api/src/i18n`.

## Render messages (F26.4)

`@commerce/messages/runtime` is browser-safe and shared by the API and the dashboard:

```ts
import { Translator } from '@commerce/messages/runtime';

const translator = new Translator({
  locale: 'pl', // UI language: plural rules
  formattingLocale: 'de-DE', // numbers, money, dates, lists
  timeZone: 'Europe/Warsaw',
  lookup: (key) => catalog[key],
});
translator.t(refundButton); // declared message; its English source is the last resort
translator.deferred({ message_key, params }); // stored message with typed params (BR-F26-22/23)
```

The formatting library (`formatMoney`, `formatDate`, `formatList`, `parseDecimal`, …) is exported from the same entry. Store deferred messages with `deferred()` and `param.*` from `@commerce/contracts`.
