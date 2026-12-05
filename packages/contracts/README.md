# @commerce/contracts

The operation registry and everything generated from it. Rules: `spec/04-tech-stack.md` §4.2 and §8, `spec/features/F04-developer-platform.md` §8.18 and §9.3.

## Adding an operation

Define it once in `src/operations/<module>.ts` and import that file in `src/operations/index.ts`:

```ts
import { z } from 'zod';
import { registry } from './registry.js';

export const storeSettingsGet = registry.define({
  name: 'store_settings.get', // <resource>.<verb>; the MCP tool is store_settings_get
  surface: 'admin', // admin | storefront | org
  kind: 'get', // get | list | create | update | delete | action | read_action
  title: 'Get store settings',
  summary: 'Reads the settings of the environment.',
  input: z.object({}),
  output: StoreSettings,
  permissions: ['store_settings:read'],
});
```

An Admin or Org operation that any authenticated principal may call (reference data, catalogs) sets `access: 'authenticated'`
instead of `permissions`. Storefront operations have no permissions. An operation has one surface, so a read exposed on
both is defined twice (`country.list`, `storefront_country.list`); see `operations/reference-data.ts`.

Then bind its code in the module that owns it, from `onModuleInit`:

```ts
handlers.implement(storeSettingsGet, async (input, context) => {
  /* runs inside runInScope(context.scope); use `db` */
});
```

Startup fails if an operation has no handler or the reverse. Never write a route by hand.

## Access modes

`access` defaults to `permissions`: the caller needs the listed permission codes. Org-surface operations may instead declare `authenticated` (any valid session) or `public` (no credential) with no permissions; the gateway runs them in the platform scope. Only the F01 auth operations use these.

## What you get

- **Routes** on `/admin/api` (environment host), `/env/api` (org host with `X-Environment`), `/storefront/api`, `/org/api`. The default binding follows from `kind` (`get` → `GET /{resource}/{id}`, `create` → `POST /{resource}`, …); override with `http`. GET input is the flat query string (use `z.coerce`); other input is the JSON body. Path parameters win over body keys.
- **Validation** with every field error at once (`REQUIRED`, `INVALID`, `TOO_LONG`, `INVALID_FORMAT`, …), the **error envelope**, a **permission check** on `permissions`, **output stripping** (only declared output fields leave the server) and the request's **scope** (06 TN-08).
- **OpenAPI 3.1** at `{base}/openapi.json`, built by `buildOpenApiDocument`; `toJsonSchema` is the shared Zod → JSON Schema conversion for MCP tools and the client generator.

## Failing an operation

Throw `ApiError` with a standard code (`new ApiError({ code: 'CONFLICT', details: { current_version: 4 } })`). A domain code (`INSUFFICIENT_STOCK`) needs `status` and `message` and is documented in the module's spec.

## Lists and optimistic locking (F04.5)

A `*.list` operation takes `listInput({...module fields})` and returns `listOutput(Item)`. The handler validates the generic part once, then pages with the helpers in `apps/api/src/lists`:

```ts
const SPEC = { filters: { status: FILTER_OPS.comparable }, sortable: ['name', 'created_at'] };

handlers.implement(productList, async (input, context) => {
  const list = resolveList(input, SPEC); // validated filter (Predicate), sort (ends with id), first
  const cursorQuery = {
    op: 'product.list',
    filter: input.filter,
    search: list.search,
    channel: input.channel,
    sort: list.sort,
  };
  const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
  const rows = await db.execute(sql`
    select ... from product
    where ${after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`}
    order by ${orderBy(list.sort, COLUMNS)} limit ${list.first + 1}`);
  return buildPage(rows, list, cursorQuery, context.cursors); // + total_count when list.includeTotal
});
```

- The module maps sort fields to columns (`COLUMNS`) and turns `list.filter` (a `Predicate`) into SQL for the fields it declared; only declared fields and operators pass `parsePredicate` (`INVALID`, `field: "filter.<path>"`).
- `id`, `external_reference`, `created_at`, `updated_at` and `metadata.<key>` are filterable on every list.
- Cursors are signed, expire after 24 h and are bound to the query; a mismatch is `INVALID_CURSOR`.
- `evaluatePredicate` runs the same grammar in memory (webhook and MCP filters). `matches` needs an injected RE2 engine.
- An `update` operation gets an optional `expected_version`; `If-Match: W/"<version>"` is read into it. Call `assertExpectedVersion(current, input.expected_version)` in the handler (`CONFLICT`, `details.current_version`). A response with an integer `version` carries `ETag: W/"<version>"`.

## Query cost and rate limits (F04.7)

The gateway charges every Admin and Storefront request a cost (F04 §8.5) against the credential's cost bucket, and every request one token against its request bucket (§8.4). Defaults follow from `kind` (read 1, mutation 10, `bulk: true` 10 + 2 per `input.items`); declare what the estimator cannot know:

```ts
registry.define({
  name: 'product.list',
  // ...
  cost: {
    // base: 50 for an export; callsSyncExtension: true adds 5
    relations: { variants: { connection: true, relations: { media: { connection: true } } } },
  },
});
```

A relation is expanded with `expand` in the input: dotted paths, an array or a comma-separated query string, `variants:100` sizes a connection (default 20). The operation's own schema still validates `expand`. A list's `first` (default 20) and a non-empty `search` count too. Over 1 000 (Storefront 500) is `QUERY_COST_EXCEEDED` before execution and consumes nothing; deeper than 8 (Storefront 6) is `QUERY_TOO_COMPLEX`. After the run the gateway recomputes the cost from the items a list really returned and refunds the difference (`X-Query-Cost`, `X-Query-Cost-Estimated`).
