# Better Auth + Postgres RLS tenancy spike

**Date:** 2026-12-04 · **Result:** 16 of 16 checks passed · **Decision it supports:** `../../06-auth-and-tenancy.md`

## Question

Can Better Auth serve a separate shopper pool per environment (F14) while running inside our tenant transaction with Postgres row-level security? Two things were in doubt:

1. Better Auth queries the database on its own. Can every query be made to run inside the request's transaction, the one that sets `app.environment_id`?
2. Better Auth looks users up by email alone and expects email to be globally unique. Can the same email register in two environments?

## Versions

Better Auth 1.7.29 · Drizzle ORM 0.45.4 · node-postgres 8.23.1 · Postgres 17 · Node 22

## Setup in the script

- Better Auth's four core tables (`user`, `session`, `account`, `verification`), each with an extra `environment_id` column that defaults to `current_setting('app.environment_id')`, an RLS policy on that column, and `UNIQUE (environment_id, email)` on `user`.
- Tables are owned by `postgres`. The app connects as `app_user`, which is not the owner, so RLS applies.
- The Drizzle schema given to Better Auth does **not** contain `environment_id`. Better Auth never sees the column.
- `withTenant(environmentId, fn)` opens a transaction, sets `app.environment_id` for that transaction only, and stores the transaction in an `AsyncLocalStorage`.
- Better Auth's Drizzle adapter receives a proxy `db` that forwards every call to the current transaction and throws when there is none.

## Checks

| # | Check | Result |
|---|---|---|
| 1 | Sign up in environment A | pass |
| 2 | Same email signs up in environment B | pass |
| 3 | Duplicate email inside environment A is rejected | pass |
| 4 | Sign in to A with A's password | pass |
| 5 | A's password does not work in B | pass |
| 6 | Sign in to B with B's password | pass |
| 7 | Bearer token issued on sign-in | pass |
| 8 | Bearer token resolves a session in A | pass |
| 9 | A's token is not accepted in B | pass |
| 10 | Better Auth call outside a tenant transaction fails | pass |
| 11 | App role with no environment set sees 0 rows | pass |
| 12 | Database holds 2 rows with the same email, one per environment | pass |
| 13 | 40 concurrent sign-ups across both environments all succeed | pass |
| 14 | Every one of those rows is in the right environment | pass |
| 15 | Every session row is in its user's environment | pass |
| 16 | Custom password hash and verify functions are called (legacy hash import path) | pass |

## Not covered

- One Better Auth instance per environment with different settings; social sign-in; passkeys (06 AT-01).
- Organization-scoped tables and `app.organization_id`.
- A transaction-mode connection pooler (PgBouncer) in front of Postgres. The test used a node-postgres pool directly.
- Better Auth plugins other than `bearer`: two-factor, passkey, SSO, SCIM.
- Performance under load.

## Run it

```bash
docker run -d --rm --name ba-spike-pg -e POSTGRES_PASSWORD=spike -p 127.0.0.1:54399:5432 postgres:17
npm install
PGPORT=54399 node spike.mjs
docker stop ba-spike-pg
```

The script drops and recreates its four tables on each run. Point it only at a throwaway database.
