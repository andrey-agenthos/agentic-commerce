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
