# 06 — Auth & Tenancy Implementation

> **Status:** Decided 2026-12-04. **Normative** for `packages/db`, `packages/auth`, `apps/api` and `apps/worker`. It turns two decisions from `04-tech-stack.md` (Postgres RLS in §4.3, Better Auth in §6.1) into rules a slice can build against.
>
> **Amends F01 and F14.** Both were written around a hand-built token system (short-lived access tokens plus rotating refresh tokens). That design is replaced by Better Auth's server-side sessions. §8 lists every section this document overrides. Where F01 or F14 still disagrees with this file, this file wins.
>
> Legend as in 04: **Decided** · **Default** (assumed; change it before the first slice uses it) · **Open** (§9).
>
> Rule IDs are stable: `TN-xx` tenancy, `AU-xx` auth. Evidence for the rules marked *verified* is the test in `_research/better-auth-tenancy-spike/` (16 of 16 checks passed against Better Auth 1.7.29, Drizzle 0.45.4 and Postgres 17).

---

## 1. Summary

| Topic | Decision | Status |
|---|---|---|
| Auth library | Better Auth for staff (F01) **and** shoppers (F14). No hand-built token system. | Decided |
| How we use it | As an engine behind our own operations. Its HTTP routes are not our public API (AU-02). | Decided |
| Staff sessions | Server-side session row, opaque token in an `HttpOnly` cookie. No access or refresh tokens. | Decided |
| Shopper sessions | Server-side session row, opaque token sent as a bearer token. No JWT, no refresh token. | Decided |
| Shopper user pool | One pool per environment: auth tables carry `environment_id`, sit behind RLS, and email is unique per environment. | Decided, verified |
| Tenant isolation | RLS on every environment and organization table, driven by transaction-local settings. | Decided, verified for environment tables |
| Scoped transaction | Every database access runs inside one scoped transaction. The shared `db` object resolves to it and throws outside one. | Decided, verified |
| Per-environment shopper settings | One process-wide shopper Better Auth instance; F14 applies the per-environment password rules and passes each session's lifetimes in when it creates it. | Decided for passwords and sessions (F14.3); social and passkeys open (AT-01) |
| Login identity vs. customer record | Shopper logins live in their own table, `customer_login`, linked 1:1 to `customer`. | Default |

---

## 2. Database roles and table classes

### 2.1 Roles

| Role | Used by | Rights |
|---|---|---|
| `commerce_owner` | Migrations only (drizzle-kit in CI and deploy). Never used by a running service. | Owns every table. RLS does not apply to it. |
| `commerce_app` | `api` and `worker` for all request and job work. | `SELECT/INSERT/UPDATE/DELETE` on tables, no DDL, **not** an owner, `NOBYPASSRLS`. RLS always applies. |
| `commerce_platform` | Cross-environment platform jobs only (TN-07). | `BYPASSRLS`. Separate connection pool and credentials. |

- **TN-01** A running service never connects as `commerce_owner`. Migrations never run from a service process.

### 2.2 Table classes

The scope letters are the ones `02-entity-registry.md` already uses.

| Class | Key column | RLS policy | Examples |
|---|---|---|---|
| **G** global | none | none | `user_account`, `user_session`, reference data, plans |
| **O** organization | `organization_id` | checks `app.organization_id` | `organization_member`, `role`, `store`, `environment`, `audit_log_entry` |
| **E** environment | `environment_id` | checks `app.environment_id` | every commerce table, including the shopper auth tables (§5) |

- **TN-02** Every E and O table has RLS enabled and exactly one isolation policy, created in the same migration as the table:

```sql
ALTER TABLE product ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON product
  USING      (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid))
  WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));
```

  O tables use `organization_id` and `app.organization_id`. `current_setting(…, true)` returns nothing instead of raising an error when the setting is missing, and `nullif` turns an empty value into NULL, so a transaction with no scope matches no rows. The scalar subquery lets Postgres evaluate the setting once per statement instead of once per row.

- **TN-03** Every E table declares `environment_id uuid NOT NULL DEFAULT current_setting('app.environment_id')::uuid` (O tables likewise for `organization_id`). Repositories still pass the value explicitly (04 §4.3). The default exists so that code which does not know the column, such as Better Auth, still writes the right value, and `WITH CHECK` rejects a wrong one. **Default.**
- **TN-04** A CI test reads the Postgres catalog and fails when an E or O table in the Drizzle schema has RLS disabled or has no isolation policy. A second test, run per table class, proves a row written in one scope is invisible and unwritable from another.

---

## 3. The scoped transaction

- **TN-05** All database access goes through one helper in `packages/db`:

```ts
runInScope(scope, fn)
// scope is one of:
//   { kind: 'platform' }                                      – G tables only
//   { kind: 'organization', organizationId }                  – G + that org's O tables
//   { kind: 'environment', organizationId, environmentId }    – G + O + that environment's E tables
```

  It opens a transaction on the `commerce_app` pool, calls `set_config('app.organization_id', …, true)` and `set_config('app.environment_id', …, true)` for the ids the scope carries, stores the transaction in an `AsyncLocalStorage`, and runs `fn`. The third argument `true` makes the setting transaction-local, which is what `SET LOCAL` does, so it is safe behind a transaction-mode pooler. Session-level `SET` stays forbidden (04 §4.3).

- **TN-06** `packages/db` exports one `db` object. It is a proxy that forwards every call to the transaction of the current scope and **throws when there is none**. This is the runtime guard promised in 04 §8 rule 2. Application code never imports a pool or a raw connection. *Verified:* a Better Auth call made outside a scope failed with this error, and 40 concurrent requests across two environments on a shared pool each wrote to the right environment.

- **TN-07** Work that must cross environments (environment clone, billing aggregation, the outbox relay, schedulers and sweepers that scan all tenants) uses `runCrossEnv(reason, fn)` on the `commerce_platform` pool. Each call site is listed in one file in `packages/db` and reviewed. Once a cross-environment job knows which environment a unit of work belongs to, it processes that unit inside `runInScope`.

- **TN-08** **Where the scope comes from.** The API gateway (F04.1) resolves the scope before any module code runs, and never from a value in the request body:

  | Caller | Organization and environment come from |
  |---|---|
  | Dashboard session | The session's user plus the org and environment named in the request, after `evaluate_org_access` (F01 §8.12) and the F02 permission check |
  | API key, app token, PAT, OAuth token | The credential's own row |
  | Storefront request | The publishable key |
  | Background job | The scope stored in the job payload when it was enqueued |

- **TN-09** **Lookups that establish a scope** cannot themselves run in that scope: finding an environment by hostname, an API key or publishable key by hash. These go through `SECURITY DEFINER` functions in a dedicated `scope_resolution` schema that take one value and return only ids and status. They are the only place `commerce_app` reads across tenants. **Default.**

- **TN-10** Keep slow outside calls (payment providers, email, HTTP lookups such as the breached-password check) out of the scoped transaction, because the transaction holds a pooled connection for its whole life. An operation that needs one runs it before the transaction or between two transactions. Password hashing (about 250 ms) is the accepted exception. A lock that many transactions want (the head of the audit chain) is taken in `beforeCommit`, not in the middle of the work.

---

## 4. Better Auth: how it is wired

- **AU-01** **Two configurations, one library.** `packages/auth` builds:
  - the **staff instance**: one process-wide instance on the G tables of F01;
  - the **shopper instance**: one per environment, on the E tables of F14 (§6).

  The two never share tables, cookies or secrets. A staff session is never valid on the Storefront API and a shopper session is never valid on the Admin API.

- **AU-02** **Engine, not API.** F01 and F14 operations (`auth.sign_in_password`, `customer.register`, …) remain the public surface, registered in the operation registry like every other operation (04 §8 rule 1). A handler applies our rules, calls Better Auth in-process (`auth.api.*`), then emits our events and audit entries. Better Auth's own HTTP routes are mounted only for protocol endpoints that a third party must call directly: OAuth and OIDC callbacks, the SAML assertion endpoint, SCIM, and the OAuth authorization server for MCP clients (04 §6.1). Operation names, error codes, events and rate limits in F01 and F14 are unchanged unless §8 says otherwise.

- **AU-03** **Better Auth uses the scoped transaction.** Its Drizzle adapter receives the `db` proxy of TN-06, so every query it makes runs inside the caller's scope. A sign-up, the rows we write next to it and the outbox events commit or roll back together. *Verified.*

- **AU-04** **Split of work.** Better Auth owns password hashing and verification, session creation and lookup, one-time tokens, social and OIDC protocol handling, passkey ceremonies, SAML and SCIM. Our code owns everything F01 and F14 specify beyond that: RBAC (F02), `evaluate_org_access`, lockout and backoff, risk checks, new-device detection, security events, audit, guest-profile claim, and consent. When a business rule has no Better Auth option or hook, the handler implements it around the library call. A slice never patches or forks the library. If a rule cannot be met without doing so, the slice records an open item in §9 first.

- **AU-05** **Table shapes.** A table that Better Auth reads and writes has Better Auth's columns for that model (in the pinned version), mapped to our naming through its model and field name options, plus the F01 or F14 columns that still apply. Ids are UUIDv7 generated by our id function, as everywhere else (01 §3). The mapping is in §5.3 and §6.2. The slice that creates a table fixes the exact column list and writes it back into the feature doc and the registry.

- **AU-06** **Version pinning.** `better-auth` and its adapter are pinned to an exact version. The isolation tests from the spike live in `packages/auth` and run on every upgrade, because TN-06 relies on the adapter calling the `db` object for every query.

- **AU-07** **Legacy password hashes** (F14 imports from other platforms) use Better Auth's custom `hash` and `verify` functions: `verify` recognises the algorithm from the stored hash and the handler re-hashes to argon2id after a successful sign-in. *Verified* that the custom functions are called.

---

## 5. Staff sessions (F01)

### 5.1 Model

- **AU-10** A staff session is one row in `user_session` and one opaque random token. The token travels in an `HttpOnly; Secure; SameSite=Lax` cookie. There are **no access tokens and no refresh tokens**: F01's `ACCESS_TOKEN_TTL`, the `crt` refresh cookie, `auth.refresh`, refresh rotation and the revoked-session deny-list are removed.
- **AU-11** The gateway reads the session row on every dashboard request. Sign-out, revocation, account disable and org policy changes therefore take effect on the next request. No cookie-side or in-memory session cache is enabled at launch. If one is added for performance, its lifetime is at most 60 seconds. **Default.**
- **AU-12** Better Auth's session expiry is the **idle timeout**: it slides forward while the session is used, and only after at least 60 seconds have passed since the last extension. The **absolute lifetime**, org-level stricter timeouts, assurance level, step-up time and device data are F01's own columns on `user_session`. Our session guard enforces BR-F01-40 on them after Better Auth has found the row.
  *Decided in F01.1:* Better Auth's `session.expiresIn` and `updateAge` are both set to the absolute lifetime, so its `expiresAt` is our absolute `expires_at` and Better Auth never slides it. The idle timeout lives only in the guard, which writes the extension to `last_refreshed_at` at most once per 60 s.
- **AU-13** CSRF protection for cookie sessions: every state-changing request needs an allowed `Origin` and the `X-CSRF-Token` header (F04 §9.2.1).
  *Decided in F01.1:* the CSRF token is `HMAC-SHA256(secret, 'csrf:' + session token)`. Sign-in and verify-email return it as `csrf_token`; the dashboard keeps it in memory and sends it as `X-CSRF-Token`.
- **AU-14** *(F01.1)* Operations on the org surface declare an `access` mode (`packages/contracts`): `permissions` (default, F02 permission codes), `authenticated` (any valid session, no organization; `auth.sign_out`) or `public` (no credential; sign-up, verification, sign-in). The last two run in the platform scope because they touch only G tables. The cookie session authenticator (`apps/api/src/identity`) yields a principal without an organization; F04.2 and F02.13 add the organization and environment parts.
- **AU-14** The dashboards and every API host they call must be on the same site (same registrable domain), so the cookie is sent and `SameSite` holds. Cookie scope is open item AT-05.
- **AU-15** Programmatic access is unchanged: API keys, personal access tokens and app tokens (F04). The OAuth 2.1 layer for MCP clients (04 §6.1) issues its own tokens and uses a staff session only for the consent screen and step-up.

### 5.2 What is lost and what replaces it

Refresh-token reuse detection (BR-F01-41, `session.refresh_reuse_detected`) goes away, because there is no token rotation to detect reuse on. The controls that remain against a stolen session are: the `HttpOnly` cookie, new-device detection (BR-F01-46), the suspicious sign-in rules (BR-F01-47), the device list with one-click revocation, and immediate revocation on password change.

The same holds for shopper sessions (§6): F14's refresh reuse detection (BR-F14-24) is gone, and session revocation from the account page and on password change remain.

### 5.3 Table mapping

| Better Auth model | Our table | Notes |
|---|---|---|
| user | `user_account` | F01 columns kept. `password_hash` leaves this table (next row). |
| account | `user_identity` | One row per sign-in method: social and SSO identities as today, plus one `credential` row that holds the password hash. |
| session | `user_session` | Refresh columns removed; F01's lifetime, assurance, device and impersonation columns kept. |
| verification | `user_token` | One-time tokens. Stored hashed (Better Auth's `hashed` identifier option). |
| two-factor, passkey | `user_mfa_factor`, `user_recovery_code` | Open item AT-03. |

---

## 6. Shopper sessions (F14)

### 6.1 Model

- **AU-20** A shopper session is one row in `customer_session` and one opaque random token, returned by every sign-in operation. Storefronts send it with each request as the **customer access token**. That name, used across the feature docs, now means this session token. F04 §9.2.1 defines the header; the gateway passes the token to Better Auth as a bearer token.
- **AU-21** There is **no JWT and no refresh token**. `customer.token_refresh`, the JWKS endpoint, per-environment signing keys and refresh rotation are removed. A session has a sliding lifetime and an absolute cap, set per environment in `customer_account_settings`. Revocation and account disable take effect on the next request.
- **AU-22** A storefront server validates a token by calling `customer.token_verify` or `customer.me`. Local verification without a call to us is open item AT-04.
- **AU-23** **Isolation.** The shopper auth tables are E tables behind RLS. Better Auth looks a user up by email alone; under RLS that lookup only sees the current environment. *Verified:* the same email registered in two environments with different passwords, a duplicate inside one environment was rejected, one environment's password and session token were refused in the other, and the app role with no environment set saw no rows.
- **AU-24** Staff impersonation of a shopper (F14 §6.3) is a normal short-lived `customer_session` with `kind = impersonation` and no sliding extension.

### 6.2 Table mapping

| Better Auth model | Our table | Notes |
|---|---|---|
| user | `customer_login` (**new**, E) | The login identity: email, verified flag, link to `customer`. `UNIQUE (environment_id, email)`. |
| account | `customer_identity` | Social and OIDC identities as today, plus one `credential` row that holds the password hash. |
| session | `customer_session` | Refresh columns removed. |
| verification | `customer_token` | One-time tokens and codes. Stored hashed. |
| passkey | `customer_credential` | Passkeys only. Passwords move to `customer_identity`. |

### 6.3 Login identity and customer record

- **AU-25** `customer` stays the commerce record that F14 owns. A guest profile is a `customer` row with no `customer_login` row. A registered account is a `customer` row with exactly one `customer_login` row (this replaces the test in BR-F14-02). **Default.**

  Reason: Better Auth refuses to create a user whose email already exists. F14 keeps guest profiles and registered accounts in the same table under one unique email, and registers a guest "on" the existing row (F14 §8.9). Keeping the login in its own table lets Better Auth create it without colliding with the guest row.

- **AU-26** `customer.register` and the other sign-up paths run in one scoped transaction: apply the F14 rules (existing registered account, guest claim, settings), let Better Auth create the `customer_login` row and its credential, then create or claim the `customer` row and link the two. `customer.email` and `customer_login.email` are always changed together in the same transaction by F14 operations. Better Auth's own "update user" and "delete user" calls are not used for shoppers.

### 6.4 Per-environment settings

- **AU-27** Each environment can set its own password rules, session lifetimes, enabled methods, social providers and passkey domains (`customer_account_settings`). **Decided by F14.3 for passwords and sessions:** one shopper instance serves every environment (`createShopperAuth` in `packages/auth`). The F14 handlers check the environment's password rules before they call the library, and create each session through `internalAdapter.createSession` with its `expires_at` and `absolute_expires_at` computed from the row, so no option of the instance depends on the environment. Better Auth's HTTP routes are not mounted; the instance is only used in-process (AU-02). Social providers and passkey domains are still open (AT-01, F14.4).

---

## 7. Evidence

`_research/better-auth-tenancy-spike/` holds the test script and its README. It creates Better Auth's four core tables with an `environment_id` column, an RLS policy and a per-environment unique email, connects as a non-owner role, and runs Better Auth through the proxy of TN-06.

**What it proved:** AU-03, AU-07, AU-23, TN-06, and that a bearer session token is issued on sign-in and resolves the session.

**What it did not cover**, and where that is tracked:

| Not covered | Tracked as |
|---|---|
| Per-environment instances; social sign-in and passkeys per environment | AT-01 |
| O tables and `app.organization_id` (same mechanism, different column) | TN-04 tests in slice F02.1 |
| A transaction-mode pooler in front of Postgres | Verify in slice F04.1 |
| Staff instance on the F01 tables; SSO, SCIM, MFA plugins | F01 slices; AT-03 |
| Load behaviour of one transaction per request | F04.1 non-functional tests |

---

## 8. Sections this document overrides

### 8.1 F01 — Identity & Authentication

| F01 section | Change |
|---|---|
| §3 glossary: Session, Refresh token family; §3.1 `ACCESS_TOKEN_TTL` | Replaced by §5.1. |
| §5.1 `user_account.password_hash` | Moves to a `credential` row in `user_identity` (§5.3). |
| §5.3 `user_session` | Refresh columns removed; one session token. |
| §5.4–5.5 MFA factor tables | Unchanged for now; open item AT-03. |
| BR-F01-41, 42, 43 | Rewritten: no rotation, no access-token claims, revocation on the next request. |
| §8.1 `finalize_session`, §8.2 refresh rotation | Rewritten as session creation and per-request validation. |
| §9 token transport, `auth.refresh`, sign-in outputs | Cookie session; `auth.refresh` removed; outputs no longer carry `access_token`. |
| §13 edge cases E6, E7; §14 latency, cryptography, cookies; AC-F01-13, AC-F01-15 | Amended to the session model. |
| Slices F01.1, F01.6 | Scope text amended. |

### 8.2 F14 — Customers

| F14 section | Change |
|---|---|
| §1.2, §3 glossary, US-F14-40 | Session token instead of JWT and refresh token. |
| §5.3–5.6 auth tables | Remapped per §6.2; `customer_login` added. |
| §5.19 `customer_account_settings` | `access_token_ttl_seconds` removed; the two refresh lifetimes renamed to session lifetimes. |
| BR-F14-02, 15, 24, 31 | Rewritten. |
| §8.7 tokens | Rewritten as session issue, validation and revocation. |
| §9.5 `customer.token_refresh`, `TokenPair` | Operation removed; `TokenPair` becomes `SessionToken`. |
| §13 edge cases E6–E9; §14 security; AC-F14-04, AC-F14-05 | Amended. |
| Slice F14.3 | Scope text amended. |

### 8.3 Other documents

`02-entity-registry.md` (session rows, `customer_login`), `04-tech-stack.md` §4.3, §6.1 and §8, F04 §2, §3 and §9.2.1 (the dashboard credential is a session cookie, not a JWT; the customer token is the shopper session token), and `91-delivery-plan.md` ground rule 1.

---

## 9. Open decisions

| # | Question | Default if not decided | Needed by |
|---|---|---|---|
| AT-01 | **Per-environment shopper configuration.** Does one cached Better Auth instance per environment work for social sign-in (each merchant's own provider credentials, callback that must carry the environment) and passkeys (each storefront's own domain)? F14's social operations let the storefront own the redirect and pass us the code, which may not match Better Auth's social flow. | One instance per environment (AU-27). Run a second spike before F14.4 starts. If social does not fit, F14.4 calls the provider's token endpoint itself and uses Better Auth only to link the identity and create the session. | F14.4 (social, passkeys). **Passwords and sessions decided by F14.3:** one process-wide instance, see AU-27. |
| AT-02 | **Session tokens are stored unhashed.** In Better Auth 1.7.29 the session row holds the token as generated, and we found no option to hash it. F01 and F14 require random tokens to be stored as SHA-256 hashes. One-time tokens can be hashed and are. | Accept for launch; restrict read access to the session tables. Alternative: hash on write and on lookup inside our adapter wrapper. | F01.1 **Decided: accept for launch** (F01.1). Read access to `user_session` stays limited to the app role. F14.3 keeps the same for `customer_session.token`; one-time `customer_token` rows store only the SHA-256. |
| AT-03 | **Staff MFA model.** F01 §5.4–5.5 specifies several named factors per user, WebAuthn as a second factor, and a recovery-code table. Better Auth's two-factor plugin appears to keep one TOTP secret and one set of backup codes per user, with passkeys in a separate plugin. | Keep F01's factor tables and verify factors in our own code, creating the Better Auth session only after the second factor passes. Decide after reading the plugin in detail. | F01.5 |
| AT-04 | **Local token verification for storefront servers** (was US-F14-40: verify a JWT against JWKS without calling us). | Not at launch. `customer.token_verify` and `customer.me` are the supported paths. Better Auth's JWT plugin can add short-lived JWTs later without changing the session model. | F14.3 |
| AT-05 | **Staff session cookie scope.** F04 §9.2.1 names the cookie `__Host-session`, which is bound to one host. F04 §9.1 puts the environment Admin API on a per-environment host, where that cookie would not be sent. | Dashboard calls go through `api.{platform}` (the "Admin API via org host" surface with `X-Environment`, extended to accept dashboard sessions), so the cookie stays host-only. Alternative: a cookie scoped to the platform domain. | F04.1 |
