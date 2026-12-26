# @commerce/db

Drizzle schema, migrations and the scoped transaction. Rules: `spec/06-auth-and-tenancy.md` §2–3.

## Using the database

```ts
import { db, runInScope, sql } from '@commerce/db';

await runInScope({ kind: 'environment', organizationId, environmentId }, async () => {
  await db.insert(product).values({ ... });
});
```

- `configureDatabase({ appUrl, platformUrl? })` once at process start; `closeDatabase()` on shutdown.
- `db` throws outside `runInScope` / `runCrossEnv`. Never import `pg` or create a pool in app code (TN-06).
- Nested `runInScope` throws. Keep slow outside calls out of the scope (TN-10); email, HTTP and queue calls that must follow the saved state go in `afterCommit(fn)`, which runs after the commit and never on rollback. A write that takes a lock many transactions share (the audit chain) goes in `beforeCommit(fn)`: last in the transaction, so the lock is held briefly.
- `runCrossEnv(reason, fn)` only with a reason from `src/cross-env.ts` (TN-07).

## Adding a table

1. Add it in `src/schema/<module>.ts` and export it from `src/schema/index.ts`.
2. Environment (E) and organization (O) tables use the helpers in `src/columns.ts`:
   `environmentId()` / `organizationId()`, `standardColumns()`, and `tenantIsolation('environment' | 'organization')`
   in the table's extra config. `environment_id` comes first in every index (01 T-1).
3. `pnpm db:generate`, review the SQL, commit it. Never edit an applied migration.
4. The TN-04 catalog test (`test/scope.test.ts`) fails if an E or O table has no RLS or a wrong policy.

## Reference data

Global tables (class G, no RLS): `country`, `country_subdivision`, `currency` (F05.1). They are seeded by migrations
generated from public datasets; see `reference-data/README.md` for sources and how to release an update.

## Tests

`@commerce/db/testing` starts Postgres 17 in a container, creates the roles and applies all migrations:

```ts
const database = await startTestDatabase(); // beforeAll
configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
// ...
await closeDatabase();
await database.stop(); // afterAll
```

Docker must be running. Add `@testcontainers/postgresql` as a dev dependency of the package under test.

## Roles in staging and production

Create the three roles once per database, with secrets from the platform's secret store, before the
first migration (local and test use `sql/dev-roles.sql`):

| Role                | Attributes                                     | Used by                                                 |
| ------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| `commerce_owner`    | `LOGIN`, owns the database and schema `public` | `pnpm db:migrate` in deploys only (TN-01)               |
| `commerce_app`      | `LOGIN NOBYPASSRLS`, not an owner              | `api`, `worker`, `journeys-worker` (`DATABASE_URL_APP`) |
| `commerce_platform` | `LOGIN BYPASSRLS`                              | `runCrossEnv` only (`DATABASE_URL_PLATFORM`)            |

The baseline migration grants `commerce_app` and `commerce_platform` data access to every table
`commerce_owner` creates later.
