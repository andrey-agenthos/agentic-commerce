# Shopper-language translations (input of `ui_translation.import`)

`<locale>.json` holds `{ "<message key>": "<ICU text>" }` for the storefront-message locales of the
first merchant (Bosnia and Herzegovina: `bs`, `hr`, `sr` in Latin script). They cover the hosted
checkout (`hosted_checkout.*`), the error texts it shows (`errors.*`) and the labels of the invoice
PDF (`storefront.invoice.*`).

They are machine-quality drafts awaiting native review, so they are imported with status `machine`
(storefront-message locales serve `machine` and above, F26 BR-F26-20):

```bash
pnpm messages:extract --out "$PWD/.local/messages.json"
pnpm --filter @commerce/api i18n sync --version 1.0.0 --payload "$PWD/.local/messages.json"
pnpm --filter @commerce/api i18n import --locale bs --status machine "$PWD/packages/messages/translations/bs.json"
pnpm --filter @commerce/api i18n build --version 1.0.0 --publish
```

A text that fails F26 §8.3 validation against its message is reported and not stored.
