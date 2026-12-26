# F02 — Organizations, Stores, Environments, Members & RBAC, Audit

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-04, R-01, R-17, C-19, C-20, C-21, C-22, C-26; permission catalog reconciled in §11.2.3**. Where they conflict with this doc, 03 wins.

**Layer:** 0 (platform core) · **Dashboard:** Organization · **Status:** Draft v0.1 · **Owner tables:** see §5
**Normative references:** `01-conventions.md` (§1 tenancy, §8 actors/audit, §10 RBAC, §11 API), `02-entity-registry.md` (§2 F02 tables, §5 permission resources).

---

## 1. Summary

### 1.1 Purpose
F02 owns the tenancy backbone and access control of the platform: who the tenant is (organization), what it runs (stores and their isolated environments), who may do what (members, invitations, roles, permission catalog, role assignments with store / environment / channel scope), and the immutable record of what happened (audit log). Every other module asks F02 two questions on every request: *"which environment is this?"* and *"may this principal perform this operation on this resource?"*.

### 1.2 In scope
- Organizations: create, update (name, slug, logo, primary email, default region), security policies (enforce MFA, allowed MFA methods, session lifetimes, IP allowlist, allowed email domains, support access), status lifecycle (active / read_only / suspended / pending_deletion / deleted), multiple orgs per user + org switcher, ownership transfer, deletion with 14-day grace period and restore.
- Stores: CRUD, archive/delete (via environment deletion), default region, branding.
- Environments: types `production | staging | development | sandbox` (exactly one production per store), region & data residency, statuses & state machine (`provisioning`, `active`, `maintenance`, `suspended`, `pending_deletion`, `deleting`, `deleted`, `failed`), create, **clone** with selectable scopes, **reset** (5 modes), **snapshots** (automatic, manual, pre-operation, final) and **restore**, delete with 7-day grace & restore, **configuration promotion** (staging → production) with diff preview and selective apply, platform versions, upgrades, maintenance windows, manual maintenance mode, storefront-traffic kill switch, custom domains with DNS verification and managed TLS.
- Members & invitations: invite by email with roles + scopes, 7-day expiry, resend, revoke, accept flows (new user / existing user / SSO-enforced), suspension, removal, leaving, seat accounting hand-off to F03, internal provisioning ops used by F01 (JIT/SCIM).
- RBAC: full permission catalog for F01–F25 (§11), system roles (5 org-level, 6 store-level) and their permission matrices, custom roles, role assignments scoped to org / store / environment / environment types, channel restrictions, temporary (expiring) assignments, effective-permission resolution, channel-restricted data filtering contract, protections (last owner, no privilege escalation, no self-demotion).
- Audit log: capture contract for all modules, diff format, sensitive-read logging, filters, search, export, retention by plan, streaming to SIEM (HTTPS webhook, S3, GCS, Azure Blob, Datadog, Splunk HEC).
- Organization dashboard screens for all of the above.

### 1.3 Out of scope
- Authentication, sessions, MFA, SSO/SCIM protocol handling, support impersonation mechanics → **F01** (F02 provides policy columns and provisioning ops).
- Plans, entitlements values, usage metering, dunning → **F03** (F02 calls `entitlements.check`, exposes `organization.set_status`).
- API keys, PATs, OAuth, apps, webhooks, CORS, rate limits, gateway → **F04** (F04 consumes F02's resolution algorithm).
- Store-level settings (`store_settings`, channels) → **F05**. Dashboard shell, org switcher placement, saved views → **F25** (F02 specifies screen content).
- Hosting merchant storefronts; region migration of an existing environment in place (v1: clone into a new environment instead, §6.6).
- Field-level permissions; warehouse-scoped staff (see Open questions).

---

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | F01 | `user_account` (id, email, full_name, status, platform_role), `evaluate_org_access`, step-up guard (BR-F01-50/51), sole-owner callback, `support_access_grant` (impersonation context), `security_event` (mirrored into audit) |
| Requires | F03 | `entitlements.check` / `entitlements.get_effective` (stores.max, environments.non_production_per_store.max, staff_seats.max, custom_roles.*, channel_restricted_roles.enabled, custom_domains.max, audit_log.*, backups.retention_days, environments.clone, environments.config_promotion, environments.data_residency_choice, security.*), drives `organization.set_status`, inactivity scanner calls `environment.set_status` / `environment.schedule_deletion` |
| Requires | F04 | Event bus / outbox (`domain_event`), platform mailer hook, API skeleton; F04 enforces maintenance & suspension responses at the gateway using F02 environment status |
| Requires | F25 | Org dashboard shell, org switcher slot, banners slot |
| Consumed by | All modules | `environment` (tenancy key, type, region, status), `authorize()` + channel filter contract (§8.2–8.3), `audit.write()` (§8.12), `EnvironmentDataProvider` registry for clone / reset / promotion (§8.6) |
| Consumed by | F01 | Security-policy columns on `organization`, `organization_member`, `role_assignment` (source/source_ref), internal ops `member.provision`, `member.remove`, `role_assignment.sync`, `organization.owner_count`, `member.reset_mfa` |
| Consumed by | F03 | `organization.status`, member/invitation counts, environment counts & types, `organization.created / deletion_scheduled` events |
| Consumed by | F04 | Effective permissions for API keys (subset checks), org/env status, `environment_domain` (api kind) for gateway routing |
| Consumed by | F05 | `environment` 1:1 `store_settings` bootstrap on provision; channel ids in `role_assignment.channel_ids` |
| Consumed by | F09 | `environment_domain` kind `media` |
| Consumed by | F30 | `environment_domain` kind `checkout` and the platform checkout host (hosted checkout, 03 C-26 a) |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **Organization (org)** | Tenant root: billing, members, roles, SSO, org API keys, audit log. A user may belong to many orgs. |
| **Store** | A brand / business line inside an org. Holds 1 production + 0..N non-production environments. Carries name, branding, default region. |
| **Environment (env)** | Hard-isolated commerce data set (01 §1). Type `production` (live commerce, live payments) or non-production `staging`, `development`, `sandbox` (payments forced to test mode, outbound messaging allow-listed — 01 T-3). |
| **Region** | Data-residency location of an environment (`eu-central`, `us-east`, …). Immutable per environment. |
| **Home region** | Region of the org's control-plane rows (`organization`, members, roles, billing). Chosen at org creation from org default region's jurisdiction (EU → `eu-central`, US → `us-east`). |
| **Member** | `organization_member` row linking a `user_account` to an org. Status `active` or `suspended`. Counts as a **seat** when active. |
| **Invitation** | Pending offer of membership to an email with a pre-defined set of role assignments. Counts as a seat while pending & unexpired. |
| **Permission** | Static catalog entry `<resource>:<action>`; `scope = org` (codes starting `org.`) or `environment` (commerce codes). |
| **Role** | Named set of permissions. **Level** `org` (assigned at organization scope; may contain org codes and environment codes applied to every environment it covers) or `store` (environment codes only). **System roles** are platform-defined and immutable; **custom roles** are org-defined. |
| **Role assignment** | Grants a role to a member at a **scope**: `organization` (all stores), `store` (one store, all its environments), `environment` (one environment); optionally narrowed by `environment_types` and (environment scope only) `channel_ids`; optionally time-boxed (`expires_at`). |
| **Org role** | The single org-level role assignment every member has (Owner, Admin, Billing manager, Developer, Member or a custom org role). |
| **Store access** | 0..N store-level role assignments of a member. |
| **Super access** | Owner and Admin system roles implicitly hold **every environment permission in every environment** of the org (not stored in `role_permission`; computed in §8.1). |
| **Effective permissions** | For a principal + context (org, store?, environment?): map `permission_code → ChannelScope` where ChannelScope is `ALL` or a set of channel ids. |
| **Channel-restricted** | A grant whose ChannelScope ≠ `ALL`. Channel-scoped resources (orders, checkouts, listings…) are filtered to the allowed channels (§8.3). |
| **Privilege escalation** | Granting / creating a role containing permissions (or scope, or channels) the actor does not hold. Always rejected (`PRIVILEGE_ESCALATION`). |
| **Environment operation** | Long-running async job on an environment: provision, clone, reset, snapshot, restore, delete, upgrade, promote_config, maintenance. One mutating operation per environment at a time. |
| **Snapshot** | Point-in-time, region-local, encrypted copy of an environment's data set. Kinds: automatic (daily, production), manual, pre_operation, final (on deletion). |
| **Configuration promotion** | Copy selected configuration changes from a source environment (usually staging) to a target (usually production) of the same store, via a computed diff, with selective apply and automatic pre-apply snapshot. |
| **Entity link** | Mapping source-entity ↔ target-entity across environments created by clone/promotion (`environment_entity_link`), used to match entities in later diffs. |
| **Natural key** | Business identifier used to match entities across environments when no link exists (slug, code, SKU, name — per entity type, §8.7). |
| **Platform release** | Versioned build of the commerce engine (`3.4.2`). Each environment runs one version; patch upgrades automatic within the maintenance window; minor upgrades on demand (production) or automatic (non-production by default). |
| **Maintenance window** | Weekly slot (day, start time UTC, duration) per environment in which the platform may run automatic upgrades. |
| **Maintenance mode** | Environment status `maintenance`: Storefront/Admin/MCP APIs answer `MAINTENANCE` (503) except dashboard sessions of privileged users (BR-F04-14); webhooks paused. |
| **Audit log entry** | Immutable record of an admin mutation, sensitive read, auth event or system action (01 §8). |
| **Audit stream** | Continuous export of audit entries to an external SIEM destination. |

### 3.1 Platform constants (configurable only by platform operators)

| Constant | Value | Used in |
|---|---|---|
| `ORG_DELETION_GRACE_DAYS` | 14 | §6.1 |
| `ENV_DELETION_GRACE_DAYS` | 7 | §6.5 |
| `FINAL_SNAPSHOT_RETENTION_DAYS` | 7 (= env grace) | §6.7 |
| `INVITATION_TTL_DAYS` | 7 | §6.2 |
| `INVITATION_MAX_SENDS` | 5 per invitation | §6.2 |
| `INVITATIONS_PER_ORG_PER_DAY` | 200 | §6.2 |
| `ORGS_OWNED_PER_USER_MAX` | 10 (platform anti-abuse; support can raise) | §6.1 |
| `OWNERS_PER_ORG_MAX` | 5 | §6.1 |
| `OWNERSHIP_TRANSFER_TTL_HOURS` | 72 | §6.1 |
| `MANUAL_SNAPSHOTS_PER_ENV_MAX` | 10 | §6.7 |
| `MANUAL_SNAPSHOT_RETENTION_DAYS` | 30 (Enterprise: contract) | §6.7 |
| `PRE_OPERATION_SNAPSHOT_RETENTION_DAYS` | 7 | §6.7 |
| `CONFIG_PROMOTION_PREVIEW_TTL_HOURS` | 24 | §6.8 |
| `CONFIG_PROMOTION_MAX_ITEMS` | 20 000 | §6.8 |
| `DOMAIN_VERIFICATION_TIMEOUT_DAYS` | 7 | §6.9 |
| `CERT_RENEWAL_BEFORE_DAYS` | 30 | §6.9 |
| `SLUG_ALIAS_DAYS` | 30 (old environment API host keeps serving) | §6.5 |
| `AUDIT_EXPORT_MAX_ROWS` | 1 000 000 per export | §6.11 |
| `AUDIT_DIFF_MAX_BYTES` | 64 KB per entry; single value > 2 KB truncated | §8.12 |
| `AUDIT_STREAM_BATCH` | ≤ 500 entries or 1 MB, flushed ≥ every 30 s | §8.13 |
| `AUDIT_STREAM_MAX_RETRY_HOURS` | 24 | §8.13 |
| `PERMISSION_CACHE_TTL_SECONDS` | 60 (invalidated on change events) | §8.1 |

---

## 4. User stories

**Org owner / admin**
- US-F02-01 As a new user I create my first organization during onboarding (name, region) and land in a store-creation wizard.
- US-F02-02 As an agency user I belong to several orgs and switch between them from the header without signing in again.
- US-F02-03 As an owner I enforce MFA, restrict sessions to 8 h, restrict access to our office/VPN IP ranges, and allow invitations only to `@acme.com`.
- US-F02-04 As an owner I transfer ownership to my colleague when I leave, and stay as Admin.
- US-F02-05 As an owner I delete the organization; I can undo it within 14 days.
- US-F02-06 As an admin I create a second store ("Acme Outlet") in the US region.

**Developer / platform engineer**
- US-F02-10 As a developer I create a `staging` environment by cloning production configuration + catalog (no customers, no orders) so I can test a new checkout integration safely.
- US-F02-11 As a developer I reset a sandbox back to empty or to sample data before a demo.
- US-F02-12 As a developer I review a diff of configuration changes made in staging (new attribute, changed shipping rates, a new journey) and promote only selected items to production.
- US-F02-13 As a developer I take a manual snapshot before a risky import and restore it if the import goes wrong.
- US-F02-14 As a developer I schedule the minor platform upgrade of production into Sunday 02:00 UTC after validating it on staging.
- US-F02-15 As a developer I connect `api.acme.com` to the production API and see DNS instructions and live verification status.
- US-F02-16 As a developer I put staging into maintenance mode while I migrate data.

**Team management**
- US-F02-20 As an admin I invite 10 people at once with an org role and store access (e.g. "Order manager on Acme production, channel PL only").
- US-F02-21 As an admin I give a contractor Catalog manager access to staging only, expiring in 30 days.
- US-F02-22 As an admin I create a custom role "Returns desk" (orders:read, returns:*, customers:read) and assign it to the support team.
- US-F02-23 As an admin I suspend a member temporarily and reactivate them later; their seat is freed while suspended.
- US-F02-24 As a store admin I cannot grant anyone permissions I do not have.

**Security / compliance**
- US-F02-30 As a security officer I search the audit log for every change made by a given user or API key last week, with before/after diffs.
- US-F02-31 As a security officer I stream the audit log to our SIEM (Splunk) and get alerted if the stream fails.
- US-F02-32 As a security officer I export the audit log of Q3 as CSV for an auditor.
- US-F02-33 As a security officer I see every action performed by platform support during an approved support session.

**Support agent (merchant side)**
- US-F02-40 As a support agent restricted to channel `PL – PLN`, I see only PL orders and checkouts; the DE channel does not exist for me.

**AI agent via MCP**
- US-F02-50 As an MCP agent acting for a user I can list environments and read effective permissions (`access_check`) before attempting operations; I never exceed the user's permissions.
- US-F02-51 As an MCP agent I can create a sandbox and clone configuration into it, but destructive operations (delete/reset/promote into production) require a human step-up approval (F01 BR-F01-52).

**Platform operator (internal)**
- US-F02-60 As a platform operator I publish a new platform release, mark an old one deprecated, and the platform schedules upgrades in each environment's maintenance window.

---

## 5. Data model

Conventions: ＋ standard columns (01 §4) = `id`, `created_at`, `updated_at`, `created_by_type/created_by_id`, `updated_by_type/updated_by_id`, `version`, `metadata`, `private_metadata` unless stated. F02 tables are **G** (global) or **O** (organization-scoped, carry `organization_id`); none is environment-scoped (they describe environments, they do not live inside them) — except `audit_log_entry` rows that reference an environment are **physically stored in that environment's region** (§14).

### 5.1 `organization` (G, prefix `org`)

Purpose: tenant root; also holds org-wide security policy read by F01 `evaluate_org_access`.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| name | text | N | | 2–80 chars, trimmed | Display name |
| slug | text | N | | UNIQUE (global, among status ≠ deleted); `^[a-z0-9]+(?:-[a-z0-9]+)*$`, 3–48; not in reserved list (§6.1 BR-F02-03) | Used in dashboard URLs `/o/{slug}` |
| logo_storage_key | text | Y | | platform asset bucket key | Uploaded logo (PNG/JPEG/SVG sanitized/WebP, ≤ 1 MB, rendered 256×256) |
| primary_email | citext | N | | RFC 5322, verified (§6.1) | System, security & suspension notices; billing falls back to it (F03) |
| primary_email_verified_at | timestamptz | Y | | | Set by verification link (pre-filled from creator's verified email ⇒ verified at creation) |
| default_region_code | text | N | | FK → region.code | Default for new stores/environments |
| default_ui_language | text | N | 'en' | ∈ F26 `ui_locale` usable for dashboards | Language for invitations, org emails without a user, and new members' initial UI language (03 C-22) |
| home_region_code | text | N | | FK → region.code; immutable | Control-plane residency for org rows |
| website_url | text | Y | | https URL ≤ 255 | Optional (onboarding) |
| company_size | text | Y | | enum(`1`,`2_10`,`11_50`,`51_200`,`201_1000`,`1000_plus`) | Onboarding info |
| industry | text | Y | | ≤ 64 | Onboarding info |
| status | text | N | `active` | enum(active\|read_only\|suspended\|pending_deletion\|deleted) | §7.1 |
| status_reason | text | N | `none` | enum(none\|billing_past_due\|billing_unpaid\|trial_expired\|plan_limits_exceeded\|abuse\|inactivity\|owner_request\|platform) | Why not active |
| status_changed_at | timestamptz | N | now() | | |
| status_before_deletion | text | Y | | same enum as status | Restored on `organization.cancel_deletion` |
| mfa_required | boolean | N | false | requires entitlement `security.mfa_enforcement` to turn on | Org-enforced MFA (F01 §8.12) |
| mfa_required_since | timestamptz | Y | | | Set when toggled on; grace counted from here |
| mfa_grace_period_days | integer | N | 7 | 0–30 | |
| mfa_allowed_methods | text[] | N | `{totp,webauthn}` | ⊆ {totp, webauthn}; non-empty | `{webauthn}` = phishing-resistant only (resolves F01 OQ) |
| session_idle_timeout_minutes | integer | Y | | 15–10080; requires `security.session_policy` | NULL = platform default 720 |
| session_absolute_lifetime_hours | integer | Y | | 1–2160; requires `security.session_policy`; ≥ idle/60 | NULL = platform default 720 |
| ip_allowlist | text[] | N | '{}' | each a valid IPv4/IPv6 CIDR; ≤ 100; requires `security.ip_allowlist` | Empty = unrestricted |
| allowed_email_domains | text[] | N | '{}' | each lowercase FQDN (IDN punycode); ≤ 50 | Restricts invitations, JIT, SCIM |
| support_access_enabled | boolean | N | true | | If false no `support_access_grant` can be created (F01) |
| ownership_transfer_to_member_id | uuid | Y | | FK → organization_member.id | Pending transfer (§6.1) |
| ownership_transfer_requested_by | uuid | Y | | FK → user_account.id | |
| ownership_transfer_expires_at | timestamptz | Y | | | requested_at + 72 h |
| ownership_transfer_demote_to_role_id | uuid | Y | | FK → role.id (org level, not Owner) | Role the requester gets after acceptance; NULL = stay Owner |
| ownership_transfer_token_hash | bytea | Y | | SHA-256 | Acceptance link token |
| deletion_requested_at | timestamptz | Y | | | |
| deletion_requested_by | uuid | Y | | FK → user_account.id | |
| deletion_reason | text | Y | | ≤ 500 | Optional feedback |
| scheduled_deletion_at | timestamptz | Y | | | requested + 14 d |
| deleted_at | timestamptz | Y | | | Tombstone after purge |
| last_activity_at | timestamptz | Y | | | Max member/API activity (hourly rollup) |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (slug) WHERE status <> 'deleted'`; `(status, scheduled_deletion_at) WHERE status = 'pending_deletion'`; `(ownership_transfer_expires_at) WHERE ownership_transfer_to_member_id IS NOT NULL`; `(home_region_code)`.

Notes: after purge the row is kept as tombstone (`status = deleted`, name → `Deleted organization`, slug → `deleted-<id>`, emails nulled to `deleted+<id>@invalid`, logo removed) so invoices (F03, 10-year retention) and audit references resolve.

### 5.2 `organization_member` (O, prefix `mem`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| user_account_id | uuid | N | | FK → user_account.id | |
| status | text | N | `active` | enum(active\|suspended) | §7.2 |
| source | text | N | | enum(owner_bootstrap\|invitation\|jit\|scim\|platform) | How the membership was created |
| invitation_id | uuid | Y | | FK → invitation.id | When source = invitation |
| scim_external_id | text | Y | | ≤ 255; UNIQUE (organization_id, scim_external_id) when not null | IdP's id for the user (F01 SCIM) |
| invited_by_user_id | uuid | Y | | FK → user_account.id | |
| joined_at | timestamptz | N | now() | | |
| last_active_at | timestamptz | Y | | | Last authenticated request in this org (rolled up ≤ 5 min) |
| suspended_at | timestamptz | Y | | | |
| suspended_by_type / suspended_by_id | actor_ref | Y | | | |
| suspended_reason | text | Y | | ≤ 500 | |
| title | text | Y | | ≤ 100 | Job title shown in members list (optional, editable by self) |
| note | text | Y | | ≤ 1000 | Admin-only note |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (organization_id, user_account_id)`; `(user_account_id, status)` (org switcher); `(organization_id, status, last_active_at DESC)`.

Notes: removal hard-deletes the row (its `role_assignment` rows cascade) after writing audit + `member.removed`; history stays in audit log.

### 5.3 `invitation` (O, prefix `inv`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| email | citext | N | | RFC 5322, ≤ 254; domain ∈ `organization.allowed_email_domains` when non-empty | Invitee |
| token_hash | bytea | N | | SHA-256 of 32-byte random token; UNIQUE | Link token (raw token only in email) |
| status | text | N | `pending` | enum(pending\|accepted\|declined\|revoked\|expired) | §7.3 |
| assignments | jsonb | N | | JSON-schema §5.3.1; ≥ 1 item; exactly one org-level role | Role assignments created on acceptance |
| message | text | Y | | ≤ 500, plain text | Personal note shown in email |
| requires_sso_connection_id | uuid | Y | | FK → sso_connection.id | Set when invitee domain is covered by an enforced SSO connection at send time (re-evaluated at accept) |
| invited_by_user_id | uuid | N | | FK → user_account.id | |
| expires_at | timestamptz | N | now() + 7 d | | |
| send_count | integer | N | 1 | 1–5 | |
| last_sent_at | timestamptz | N | now() | | |
| last_delivery_status | text | Y | | enum(queued\|sent\|delivered\|bounced\|complained) | From platform mailer |
| accepted_at | timestamptz | Y | | | |
| accepted_user_id | uuid | Y | | FK → user_account.id | |
| member_id | uuid | Y | | FK → organization_member.id | Created member |
| revoked_at | timestamptz | Y | | | |
| revoked_by_user_id | uuid | Y | | FK → user_account.id | |
| ＋ standard columns | | | | | (no metadata/private_metadata) |

Indexes: `UNIQUE (organization_id, email) WHERE status = 'pending'`; `(organization_id, status, created_at DESC)`; `(expires_at) WHERE status = 'pending'`; `(email) WHERE status = 'pending'` (pending invitations shown to a user after sign-up).

#### 5.3.1 `assignments` JSON schema (also the input shape of `member.update_roles`)

```json
[
  { "role_id": "rol_01HX…OWN", "scope_type": "organization" },
  { "role_id": "rol_01HX…ORD", "scope_type": "environment", "environment_id": "env_01HX…PRD",
    "channel_ids": ["chn_01HX…PL"], "expires_at": null },
  { "role_id": "rol_01HX…CAT", "scope_type": "store", "store_id": "str_01HX…",
    "environment_types": ["staging", "development", "sandbox"], "expires_at": "2027-01-31T23:59:59Z" }
]
```
Validation: `scope_type ∈ {organization, store, environment}`; org-level roles only with `organization`; `store_id` required iff `store`; `environment_id` required iff `environment`; `environment_types` allowed for `organization`/`store` only, non-empty subset of the 4 types; `channel_ids` allowed only with `environment` scope, 1–50 ids, all channels of that environment; `expires_at` > now + 1 h and ≤ now + 365 d; ≤ 50 items; no duplicate (role, scope) pairs.

### 5.4 `permission` (G, no prefix — `code` is the PK)

Static catalog seeded by platform migrations from §11.2. Read-only for orgs.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| code | text | N | | PK; `^(org\.)?[a-z_]+:[a-z_]+$` | e.g. `orders:refund` |
| resource | text | N | | | e.g. `orders`, `org.members` |
| action | text | N | | | e.g. `refund` |
| scope | text | N | | enum(org\|environment) | `org` iff code starts with `org.` |
| module | text | N | | `^F\d{2}$` | Owning feature module |
| group_key | text | N | | | UI grouping (e.g. `catalog`, `orders`, `marketing`, `developer`, `organization`) |
| name | text | N | | ≤ 80 | Human label "Refund orders" |
| description | text | N | | ≤ 500 | |
| implies | text[] | N | '{}' | each FK → permission.code | Auto-granted codes (e.g. `orders:refund` ⇒ `orders:read`) |
| is_sensitive | boolean | N | false | | Highlighted in role editor; changes need step-up (§6.3) |
| is_channel_scoped | boolean | N | false | | Data under this code is filtered by channel restrictions (§8.3) |
| requires_entitlement | text | Y | | F03 entitlement key | Code is hidden/unusable when org lacks it (e.g. `loyalty:*` ⇒ `loyalty.enabled`) |
| is_grantable_to_users | boolean | N | true | | false ⇒ only API keys/apps (e.g. `inventory:sync`) |
| sort | integer | N | 0 | | Order inside group |
| introduced_in_version | text | N | | FK → platform_release.version | |
| deprecated_at | timestamptz | Y | | | Deprecated codes stay valid for 180 days, hidden in editor |

Indexes: `(module)`, `(group_key, sort)`.

### 5.5 `role` (O, prefix `rol`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | System roles are seeded per org (so ids are org-local) |
| level | text | N | | enum(org\|store) | |
| key | text | Y | | enum(owner\|admin\|billing_manager\|developer\|member\|store_admin\|catalog_manager\|order_manager\|marketing_manager\|customer_support\|read_only); NULL for custom | System role key |
| is_system | boolean | N | false | `is_system = (key IS NOT NULL)` | |
| name | text | N | | 2–64; UNIQUE per org case-insensitive | |
| description | text | Y | | ≤ 500 | |
| color | text | Y | | `^#[0-9a-f]{6}$` | Badge colour |
| has_super_access | boolean | N | false | true only for keys owner, admin | Implicit all env permissions (§8.1) |
| system_version | integer | Y | | | Catalog version of the seeded permission set (system roles) |
| assignment_count | integer | N | 0 | cache | Members holding it |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (organization_id, lower(name))`; `UNIQUE (organization_id, key) WHERE key IS NOT NULL`; `(organization_id, level)`.

### 5.6 `role_permission` (O, no prefix)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| organization_id | uuid | N | | FK → organization.id | Denormalized for RLS |
| role_id | uuid | N | | FK → role.id ON DELETE CASCADE | |
| permission_code | text | N | | FK → permission.code | Stored **as selected**; implied codes are expanded at resolution time |
| created_at | timestamptz | N | now() | | |

PK `(role_id, permission_code)`. Index `(permission_code)` (catalog deprecation sweeps). Constraint (trigger): org-scope codes allowed only on `level = org` roles; `is_grantable_to_users = false` codes rejected.

### 5.7 `role_assignment` (O, prefix `ras`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| member_id | uuid | N | | FK → organization_member.id ON DELETE CASCADE | |
| role_id | uuid | N | | FK → role.id ON DELETE RESTRICT (role delete requires reassignment) | |
| scope_type | text | N | | enum(organization\|store\|environment) | |
| store_id | uuid | Y | | FK → store.id ON DELETE CASCADE; required iff scope_type = store | |
| environment_id | uuid | Y | | FK → environment.id ON DELETE CASCADE; required iff scope_type = environment | |
| environment_types | text[] | Y | | ⊆ {production, staging, development, sandbox}; only for organization/store scope | NULL = all types |
| channel_ids | uuid[] | Y | | only for environment scope; each FK → channel.id (same environment, enforced by trigger/service); ≤ 50 | NULL = all channels (registry §3 fixed FK) |
| expires_at | timestamptz | Y | | > created_at | Temporary access; sweeper deletes on expiry |
| source | text | N | `manual` | enum(manual\|invitation\|jit\|scim\|system) | |
| source_ref | text | Y | | | sso_connection id (jit), scim_group id (scim), invitation id |
| granted_by_user_id | uuid | Y | | FK → user_account.id | |
| ＋ standard columns | | | | | (no metadata) |

Indexes: `(member_id)`; `(organization_id, role_id)`; `(store_id) WHERE store_id IS NOT NULL`; `(environment_id) WHERE environment_id IS NOT NULL`; `(expires_at) WHERE expires_at IS NOT NULL`; `UNIQUE (member_id, role_id, scope_type, coalesce(store_id, '0…0'), coalesce(environment_id, '0…0'), source)`; partial `UNIQUE (member_id) WHERE scope_type = 'organization' AND role_level = 'org'` (enforced by trigger since level lives on `role`: exactly one org-level role per member, §6.3 BR-F02-30).

Notes: when a channel is deleted (F05), F05 calls F02 `role_assignment.on_channel_deleted(channel_id)` which removes the id from arrays; an assignment whose `channel_ids` becomes empty is **deleted** (never widened to "all channels"), audit + `member.role_changed`.

### 5.8 `store` (O, prefix `str`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id | |
| name | text | N | | 2–80 | |
| slug | text | N | | slug rule (01 §3), 2–40; UNIQUE per org among non-deleted | Used in URLs `/o/{org}/s/{store}` and default env slugs |
| description | text | Y | | ≤ 500 | Internal |
| logo_storage_key | text | Y | | | Org-dashboard branding (store-level branding for shoppers lives in F05 `store_settings`) |
| color | text | Y | | `^#[0-9a-f]{6}$` | Avatar colour |
| default_region_code | text | N | | FK → region.code | Default for new environments of this store |
| production_environment_id | uuid | Y | | FK → environment.id DEFERRABLE | Set at creation (convenience) |
| status | text | N | `active` | enum(active\|pending_deletion\|deleted) | Derived from environments: pending_deletion while any env is scheduled for deletion as part of store deletion |
| deletion_requested_at | timestamptz | Y | | | |
| scheduled_deletion_at | timestamptz | Y | | | = max env scheduled_deletion_at |
| deleted_at | timestamptz | Y | | | |
| sort | integer | N | 0 | | Order in org overview |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (organization_id, slug) WHERE status <> 'deleted'`; `(organization_id, status, sort)`.

### 5.9 `environment` (O, prefix `env`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | **The commerce tenant key** (`environment_id` everywhere) |
| organization_id | uuid | N | | FK → organization.id | |
| store_id | uuid | N | | FK → store.id | |
| name | text | N | | 2–64; UNIQUE per store (ci) | e.g. "Production", "Staging" |
| slug | text | N | | `^[a-z0-9]+(?:-[a-z0-9]+)*$`, 3–40; UNIQUE global among non-deleted; not reserved | API hostname label `{slug}.{region}.api.<platform-domain>` |
| previous_slug | text | Y | | | Alias host served until `previous_slug_expires_at` |
| previous_slug_expires_at | timestamptz | Y | | | +30 d |
| type | text | N | | enum(production\|staging\|development\|sandbox) | Immutable except via `environment.change_type` between non-production types |
| region_code | text | N | | FK → region.code; immutable | Data residency (01 T-4) |
| data_plane_cell | text | N | | assigned by scheduler | Shard/cluster id inside region (internal) |
| status | text | N | `provisioning` | enum(provisioning\|active\|maintenance\|suspended\|pending_deletion\|deleting\|deleted\|failed) | §7.4 |
| status_reason | text | N | `none` | enum(none\|manual\|platform_upgrade\|platform_operation\|billing\|inactivity\|abuse\|org_deletion\|store_deletion\|user_request\|provisioning_error) | |
| status_changed_at | timestamptz | N | now() | | |
| status_before_suspension | text | Y | | enum(active\|maintenance) | Restored on resume |
| maintenance_message | text | Y | | ≤ 500 | Returned in `MAINTENANCE` error `details.message` |
| maintenance_started_at | timestamptz | Y | | | |
| maintenance_expected_end_at | timestamptz | Y | | | `Retry-After` hint |
| is_storefront_traffic_allowed | boolean | N | true | | Kill switch: false ⇒ Storefront API returns `STOREFRONT_DISABLED` (401) for anonymous & customer calls; Admin unaffected |
| platform_version | text | N | | FK → platform_release.version | Running version |
| target_platform_version | text | Y | | FK → platform_release.version | Scheduled upgrade target |
| release_channel | text | N | `stable` | enum(stable\|early_access) | early_access only for non-production |
| auto_upgrade_minor | boolean | N | type ≠ production | | Auto-apply minor releases in maintenance window |
| maintenance_window | jsonb | N | `{"day_of_week":"sun","start_time_utc":"02:00","duration_minutes":120}` | schema §5.9.1 | |
| color | text | Y | | `^#[0-9a-f]{6}$` | Env badge colour in store dashboard header (default: production none, staging amber, development blue, sandbox violet) |
| description | text | Y | | ≤ 500 | |
| cloned_from_environment_id | uuid | Y | | FK → environment.id ON DELETE SET NULL | Lineage |
| created_from_snapshot_id | uuid | Y | | FK → environment_snapshot.id ON DELETE SET NULL | |
| has_live_transactions | boolean | N | false | set by F16 on first live-mode transaction | Blocks production reset (BR-F02-62) |
| last_admin_activity_at | timestamptz | Y | | | Rolled up hourly from audit writes (F03 inactivity scanner) |
| last_order_at | timestamptz | Y | | | Updated by F18 `order.created` consumer (hourly rollup) |
| deletion_requested_at | timestamptz | Y | | | |
| deletion_requested_by_type / _id | actor_ref | Y | | | |
| scheduled_deletion_at | timestamptz | Y | | | +7 d |
| deleted_at | timestamptz | Y | | | Tombstone after purge |
| provisioned_at | timestamptz | Y | | | First time `active` |
| ＋ standard columns | | | | | |

Indexes: `UNIQUE (slug) WHERE status <> 'deleted'`; `UNIQUE (store_id) WHERE type = 'production' AND status NOT IN ('deleted')` (exactly one production — see BR-F02-50); `(organization_id, store_id, type)`; `(status, scheduled_deletion_at)`; `(region_code, data_plane_cell)`; `(target_platform_version) WHERE target_platform_version IS NOT NULL`.

Derived (not stored, exposed in API): `api_url = https://{slug}.{region}.api.<platform-domain>` (or primary verified `api` domain), `graphql/rest` endpoints (F04), `dashboard_url = https://<dashboard-host>/o/{org}/s/{store}/e/{env_slug}`, `mcp_url` (F04), `is_production`, `payments_mode = live|test` (live iff production ∧ entitlement `payments.live_mode`), `messaging_mode = unrestricted|allowlist` (allowlist iff non-production, F19).

*Decided in F02.1 (`packages/db/src/schema/tenancy.ts`, migration `0009_core_tenancy`):* `organization` is class G, so it has no RLS policy and is read by slug before a scope exists (06 TN-09); `organization_member`, `store` and `environment` are class O (`organization_id`, one `tenant_isolation` policy). Ids are generated by the application (UUIDv7); the two seed tables use fixed ids. `data_plane_cell` defaults to `primary` until the scheduler (F02.13) assigns a cell; `auto_upgrade_minor` defaults to `false` and the create operation sets `type <> 'production'`. `store.production_environment_id` is a `DEFERRABLE INITIALLY DEFERRED` foreign key added by hand in the migration. Foreign keys to `role`, `invitation` and `environment_snapshot` are plain uuid columns until F02.3, F02.6 and F02.15. Slug and reserved-list rules live in `packages/contracts/src/slug.ts` (`slugify`, `checkSlug`, `generateSlug`); the platform brand names to reserve are passed in by the caller. Seeds: six `region` rows (DR pairs `eu-central`↔`eu-west`, `us-east`↔`us-west`) and `platform_release` `1.0.0`.

*Decided in F02.3 (`packages/db/src/schema/access.ts`, migrations `0015`/`0017`):* `permission` is class G (seeded from this document by `scripts/generate-permission-catalog.mjs`, which also writes `packages/contracts/src/permissions/catalog.generated.ts`: the catalog and the 11 system role matrices; edit §11.2, regenerate, add a migration for later growth). `role` and `role_permission` are class O. Owner and Admin store only their org codes: environment codes come from `has_super_access`. The Developer role stores the org Developer column plus the environment Dev column (BR-F02-32). System roles are seeded by `DatabaseRoles` (`apps/api/src/roles`) inside `organization.create`; the Owner role assignment itself arrives with `role_assignment` in F02.4. A trigger rejects org codes on store-level roles and codes with `is_grantable_to_users = false`; `organization.ownership_transfer_demote_to_role_id` references `role.id`. `dashboard:read` (F25.1) is in the catalog and held by every system role. `role.list` sorts by name with the database collation. Role events (`role.*`) and role mutations belong to the slice that adds `role.create/update/delete`; the F02.3 operations are read-only.

*Decided in F02.4 (`apps/api/src/access`, migrations `0015`–`0018`):* `role_assignment` as §5.7 (no `metadata` columns; the one-org-level-role rule and the `role.assignment_count` cache are triggers; an org-level role needs organization scope, store-level roles may be assigned at organization scope with `environment_types`). `AccessResolver.effectivePermissions` is §8.1 with a 60 s in-process cache keyed by user, organization, store or environment and a per-organization version that `invalidate(organizationId)` bumps; instances other than the writer see a change when their entries expire (a cross-instance bump rides on the `member.*`/`role.*`/assignment events when F02.5 emits them). `authorize()` implements §8.2 steps 2 and 4 (tenancy, status masks and step-up stay in the gateway and F01); `channelPredicate` is the §8.3 list helper. Dashboard sessions name their organization with the header `X-Organization: <org_… id or slug>` (`OrganizationContextAuthenticator` wraps the session authenticator: active member required, else NOT_FOUND; the principal then carries the organization-level codes). Environment-level grants are computed per request with `access.my_permissions` or `AccessResolver`; wiring them into the Admin surface's environment principal replaces the development directory of F25.1. `organization.list_mine` returns `org_role`, `organization.get` returns `owner_count` and `my_permissions`. `owned_organization_count` counts Owner role assignments (plus bootstrap members that have no assignment at all).

#### 5.9.1 `maintenance_window` schema
```json
{ "day_of_week": "sun", "start_time_utc": "02:00", "duration_minutes": 120 }
```
`day_of_week ∈ {mon..sun}`; `start_time_utc` `HH:MM` on 15-min boundaries; `duration_minutes ∈ [60, 480]`, multiple of 30.

### 5.10 `environment_domain` (O, prefix `edm`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id | |
| environment_id | uuid | N | | FK → environment.id ON DELETE CASCADE | |
| hostname | text | N | | lowercase FQDN (punycode), ≤ 253, ≥ 3 labels (no apex), no wildcard, not under platform domain; UNIQUE global among status ≠ removed | e.g. `api.acme.com` |
| kind | text | N | | enum(api\|checkout\|media) | api → F04 gateway; checkout → F30 hosted checkout (fallback: platform host `{env-handle}.checkout.<platform-domain>`, 03 C-26 a); media → F09 delivery |
| is_primary | boolean | N | false | ≤ 1 primary per (environment, kind) among active | Used in generated URLs |
| status | text | N | `pending_verification` | enum(pending_verification\|verifying\|issuing_certificate\|active\|failed\|expired\|removing\|removed) | §7.6 |
| verification_token | text | N | | `plt-verify=` + 32 base62 | Expected TXT value |
| verification_record_name | text | N | | `_platform-verify.{hostname}` | TXT record name |
| dns_target | text | N | | `{env_slug}.{kind}.{region}.edge.<platform-domain>` | Expected CNAME target |
| dns_observed | jsonb | Y | | `{ "cname": [...], "txt": [...], "caa": [...], "checked_at": "…" }` | Last DNS lookup result (shown in UI) |
| check_attempts | integer | N | 0 | | |
| next_check_at | timestamptz | Y | | | Backoff schedule §8.11 |
| verified_at | timestamptz | Y | | | |
| certificate_status | text | N | `none` | enum(none\|pending\|issued\|renewing\|failed\|expired) | |
| certificate_issuer | text | Y | | | e.g. "Let's Encrypt R11" |
| certificate_expires_at | timestamptz | Y | | | |
| certificate_secret_ref | text | Y | | secret store | Private key (never exposed) |
| error_code | text | Y | | enum(DNS_CNAME_MISSING\|DNS_CNAME_WRONG_TARGET\|DNS_TXT_MISSING\|DNS_TXT_MISMATCH\|CAA_FORBIDS_ISSUER\|ACME_CHALLENGE_FAILED\|ACME_RATE_LIMITED\|HOSTNAME_TAKEN\|VERIFICATION_TIMEOUT) | |
| error_message | text | Y | | | Human readable |
| removed_at | timestamptz | Y | | | |
| ＋ standard columns | | | | | (no metadata) |

Indexes: `UNIQUE (hostname) WHERE status <> 'removed'`; `(environment_id, kind)`; `(next_check_at) WHERE status IN ('pending_verification','verifying','issuing_certificate','failed')`; `(certificate_expires_at) WHERE status = 'active'`.

### 5.11 `environment_operation` (O, prefix `eop`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id | |
| store_id | uuid | N | | FK → store.id | |
| environment_id | uuid | N | | FK → environment.id | Target environment |
| source_environment_id | uuid | Y | | FK → environment.id | clone / promote_config source |
| snapshot_id | uuid | Y | | FK → environment_snapshot.id | restore source, or snapshot produced |
| pre_operation_snapshot_id | uuid | Y | | FK → environment_snapshot.id | Safety snapshot taken before destructive ops |
| type | text | N | | enum(provision\|clone\|reset\|snapshot\|restore\|delete\|purge\|upgrade\|promote_config\|maintenance\|change_type) | |
| status | text | N | `pending` | enum(pending\|scheduled\|running\|awaiting_input\|succeeded\|failed\|canceled\|rolled_back) | §7.5 |
| params | jsonb | N | '{}' | per type §5.11.1 | Input |
| steps | jsonb | N | '[]' | `[{ "key": "copy_catalog", "status": "succeeded", "started_at": …, "finished_at": …, "items_done": 1200, "items_total": 1200 }]` | Progress per step |
| progress_percent | integer | N | 0 | 0–100 | |
| result | jsonb | Y | | per type | e.g. counts per entity type, warnings |
| warnings | jsonb | N | '[]' | `[{ "code": "SECRET_STRIPPED", "entity_type": "payment_gateway_config", "entity_id": "pgc_…", "message": "…" }]` | |
| error_code | text | Y | | | |
| error_message | text | Y | | | |
| scheduled_for | timestamptz | Y | | | Upgrades / delayed ops |
| started_at | timestamptz | Y | | | |
| finished_at | timestamptz | Y | | | |
| expires_at | timestamptz | Y | | | `awaiting_input` (promotion preview) expiry |
| requested_by_type / requested_by_id | actor_ref | N | | | |
| idempotency_key | text | Y | | UNIQUE (environment_id, type, idempotency_key) | |
| is_mutating | boolean | N | | true for all except snapshot | Drives concurrency lock |
| ＋ standard columns | | | | | (no metadata) |

Indexes: `(environment_id, created_at DESC)`; `(status, scheduled_for) WHERE status IN ('pending','scheduled')`; partial `UNIQUE (environment_id) WHERE is_mutating AND status IN ('pending','running','awaiting_input')` (one mutating op per env); `(source_environment_id) WHERE status IN ('running','awaiting_input')` (source lock: source cannot be deleted/reset during clone).

#### 5.11.1 `params` per type

```json
// clone (new target env is created by the op; environment_id = new env)
{ "scopes": ["configuration", "catalog", "inventory", "discounts"],
  "include_media_files": true,
  "customers": { "include": false, "anonymize": true },
  "orders": { "include": false, "anonymize": true, "since": "2026-06-01" },
  "channel_ids": null }

// reset
{ "mode": "business_data" }      // business_data | orders_only | catalog_and_business | full | sample_data
{ "mode": "sample_data", "sample_dataset": "fashion_eu" }   // fashion_eu | electronics_us | grocery_pl | b2b_parts

// restore
{ "snapshot_id": "snp_…", "disable_webhooks": true, "disable_apps": true }

// delete
{ "grace_days": 7, "take_final_snapshot": true }

// upgrade
{ "from_version": "3.4.2", "to_version": "3.5.0", "window": "next" }   // next | now | at
{ "from_version": "3.4.2", "to_version": "3.5.0", "window": "at", "at": "2026-12-06T02:00:00Z" }

// promote_config
{ "entity_types": null, "include_deletions": false, "preview_only": false }

// maintenance
{ "action": "enable", "message": "Migrating data", "expected_end_at": "2026-12-02T20:00:00Z" }
```

### 5.12 `audit_log_entry` (O, prefix `aud`, partitioned monthly by `occurred_at`)

Append-only. No standard mutable columns (no `updated_*`, `version`, `metadata`).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK (id, occurred_at) | |
| organization_id | uuid | N | | FK → organization.id (no cascade; purge job) | |
| store_id | uuid | Y | | | NULL for org-level entries |
| environment_id | uuid | Y | | | NULL for org-level entries; determines storage region |
| occurred_at | timestamptz | N | now() | | |
| category | text | N | | enum(mutation\|sensitive_read\|auth\|access\|system\|support) | §6.11 |
| operation | text | N | | API operation name (01 §2) e.g. `product.update`, `member.update_roles`, `auth.sign_in` | |
| action | text | N | | enum(create\|update\|delete\|execute\|read\|login\|logout\|grant\|revoke\|export) | Coarse verb for filters |
| resource_type | text | N | | e.g. `product`, `organization_member` | |
| resource_id | text | Y | | prefixed public id | |
| resource_display | text | Y | | ≤ 256 | Snapshot of name/number at time of action (e.g. "Order #1042") |
| parent_resource_type / parent_resource_id | text | Y | | | e.g. order for an order_line change |
| outcome | text | N | `success` | enum(success\|failure\|denied) | Failures recorded for `denied` (permission) and step-up/validation failures of sensitive ops only |
| error_code | text | Y | | | |
| changes | jsonb | Y | | diff format §8.12; ≤ 64 KB | |
| context | jsonb | N | '{}' | | Extra: `{ "bulk_operation_id": …, "import_job_id": …, "reason": …, "items_count": … }` |
| actor_type | text | N | | enum(user\|app\|api_key\|customer\|system\|automation\|platform_support) | |
| actor_id | uuid | Y | | | |
| actor_display | text | Y | | ≤ 256 | Email / key name snapshot |
| impersonator_user_id | uuid | Y | | FK → user_account.id | Support user (F01) |
| support_access_grant_id | uuid | Y | | FK → support_access_grant.id | |
| session_id | uuid | Y | | FK → user_session.id | |
| api_key_id | uuid | Y | | FK → api_key.id | |
| personal_access_token_id | uuid | Y | | FK → personal_access_token.id | |
| app_id | uuid | Y | | FK → app.id | |
| oauth_client_id | uuid | Y | | FK → oauth_client.id | |
| mcp_session_id | uuid | Y | | FK → mcp_session.id | |
| channel_id | uuid | Y | | | Channel of the affected resource (filter) |
| ip | inet | Y | | | |
| user_agent | text | Y | | ≤ 512 | |
| geo_country | char(2) | Y | | | From IP |
| request_id | text | Y | | | 01 §9 correlation_id |
| hash_prev | bytea | Y | | | SHA-256 chain per (organization_id, region, partition) for tamper evidence (§8.12) |
| hash | bytea | N | | | SHA-256(canonical entry ∥ hash_prev) |

Indexes (per partition): `(organization_id, occurred_at DESC)`; `(organization_id, environment_id, occurred_at DESC)`; `(organization_id, actor_type, actor_id, occurred_at DESC)`; `(organization_id, resource_type, resource_id, occurred_at DESC)`; `(organization_id, operation, occurred_at DESC)`; `(organization_id, impersonator_user_id) WHERE impersonator_user_id IS NOT NULL`; GIN `(context)` optional; trigram on `resource_display` for search.

*Decided in F02.10 (`packages/db/src/schema/audit.ts`, migration `0019_audit_log_entry`, `apps/api/src/audit`):* `audit_log_entry` has one extra column, `region_code` (the storage region of §8.12: the environment's, else the organization's home region), because the hash chain is per (organization, region, month) and must be recomputable from the rows. Foreign keys to `support_access_grant`, `personal_access_token`, `app`, `oauth_client` and `mcp_session` are plain uuid columns (an append-only partitioned table keeps no references that could block a delete or a purge). The migration creates the partition function `create_audit_log_entry_partition(month)`, 25 monthly partitions from the month before it ran, a default partition (all with the `tenant_isolation` policy) and a `BEFORE UPDATE` trigger that rejects every update; the worker keeps 12 months ahead (`ensureAuditPartitions`). `DatabaseAuditWriter` implements the `AuditWriter` port: it takes an advisory lock per chain, reads the head hash, writes strictly after the head's `occurred_at` and inserts in the caller's transaction (E21); `buildDiff`, `verifyChain` and `monthWindow` are exported for F02.11. Every region is one database for now: routing is the column; a database per region swaps the writer. `hash` covers the canonical JSON of every column but the two hashes (`occurred_at` as ISO-8601 UTC), then `hash_prev`.

*Decided in F02.13 (`packages/db/src/schema/tenancy.ts` `environment_operation`, migration `0020_environment_operation`, `apps/api/src/environments`, `apps/api/src/dashboard/database-directory.ts`, `apps/api/src/seed/dev-seed.ts`):* `environment_operation` has three extra columns for the engine, `lease_owner`, `lease_expires_at` and `attempts`, and two partial unique indexes (one non-terminal mutating operation per environment; idempotency key). `ProvisioningEngine` claims an operation with `FOR UPDATE SKIP LOCKED` and a lease, runs the step plan (`allocate_tenant`, `create_search_index`, `create_object_storage_prefix`, `create_kms_key_alias`, one `seed:<provider>` step per `EnvironmentDataProvider` in dependency order, `register_gateway_routes`), retries a failing step up to 3 attempts (10 s / 60 s / 300 s) and then marks the operation and the environment `failed`. It runs inside the API process (module-polled, `PROVISIONING_POLL_MS`, 0 = off) because the providers live in the API app; the worker can host it later without a contract change. Environment hosts are `{environment slug}.{region}.api.{platform domain}`; `scope_resolution.environment_by_host`/`environment_by_id`/`environment_slug_taken`/`switch_targets_of_user` resolve them before a scope exists (06 TN-09), and `DatabaseEnvironmentResolver` replaces `NoEnvironmentResolver`. `environment.list/get` and `environment_operation.list/get` are included next to the create operations because the dashboard needs them. `environment.create` accepts every type but `production`; only standard regions are supported. Plan limits are a port (`PlanLimits`, unlimited until F20 lands). `dashboard.switch_targets` is authenticated-only and follows memberships; `databaseDirectory` is now the default `DashboardDirectory`, with channels empty, plan key `starter` and content locales `['en']` until their modules exist (`developmentDirectory` is kept for the dashboard tests). An environment-scoped request through a session resolves its organization from `X-Environment`, so the SPA needs no `X-Organization`. The provisioning dashboard screen (create store, watch an operation) is not part of this PR.

*Decided in F02.5–F02.9 (`packages/db/src/schema/invitation.ts`, migration `0039_invitations`, `apps/api/src/members`, `apps/admin/src/features/members|roles|security`):* `invitation` is class O (§5.3). Its `member_id` and `requires_sso_connection_id` columns are plain uuids; `organization_member.invitation_id → invitation` (ON DELETE SET NULL) and `invitation.member_id → organization_member` are added by hand in the migration. Pre-scope lookups are `SECURITY DEFINER` functions in `scope_resolution`: `invitation_by_token(bytea)` (the token is 32 random bytes in base62, only its SHA-256 is stored), `pending_invitations_for_email(text)`, `organization_by_ownership_token(bytea)`, `channels_of_environment(uuid, uuid[])` (the `channel` table is class E, so the organization scope cannot validate channel ids) and `organizations_with_expired_assignments/invitations(int)` for the sweeper. Operations with `access: 'authenticated'` or `'public'` (`invitation.preview/accept/decline`, `organization.accept_ownership`) run in the platform scope and call `narrowToOrganization` after resolving the organization through those functions. Operations of the form "self or permission" (`member.leave`, `member.update_profile`, `member.get`) declare `dashboard:read` and check the rest in the handler. Seats are `active members + pending unexpired invitations`, counted under the organization row lock (E1 also covers the last-Owner checks). Extra operation: `organization.get_ownership_transfer` (`org.settings:read`), the dashboard needs the pending transfer. Step-up is a handler-level `StepUp` port (`sessionStepUp(auth)` calls F01 `requireStepUp` for dashboard sessions and, for token-based clients acting for a user, the approval flow of BR-F01-52) because the gateway does not enforce the registry `stepUp` flag. `MfaAdmin` (F01.5–F01.8) deletes the target's factors and recovery codes, revokes their sessions and reports passkeys; `SsoPolicy` reads F01's `SsoDirectory` port (no connection exists until F01.9). Stand-in (91 rule 3): `Entitlements.limit(org, key)` was added to the port (unlimited until F03); mail goes through the F01 `PlatformMailer` with the F26 messages `emails_staff.<template>.subject|body` and is sent **after the commit** of the request or job transaction (`afterCommit` of `@commerce/db`, TN-10): a rolled-back request sends nothing, and a failing mailer is logged and does not fail the committed request. Internal operations of §9.9 (`member.provision`, `role_assignment.sync`, `organization.owner_count`) are TypeScript services (`memberProvisioningFor`), not registry operations. The sweeper (`memberSweeperFor(...).tick()`, hourly: ends expired assignments with a Member-role fallback, expires invitations, sends the 3-day warning) is **scheduled by the worker and run by the API**: the worker cannot import `apps/api`, so `apps/worker/src/jobs` keeps a repeating BullMQ job `members.sweep` (`scheduleJobs` of `@commerce/events`) and `MembersModule` processes it (`startJobProcessor`) in the API process, which has the mailer, audit writer and access cache the sweep needs (the cache is therefore invalidated in-process). Several API instances share the queue, so a tick runs once; the API starts the processor only when `REDIS_URL` is set. The public `invitation.preview` is limited to 30 requests a minute per IP (operation field `ipRateLimitPerMinute`, gateway bucket `public:<operation>:ip:<ip>`, `RATE_LIMITED` with `details.bucket = "ip"`). F01 must pre-verify the email when a sign-up comes from an invitation link (AC-F02-09); the token helpers are in `apps/api/src/members/tokens.ts`. Audit categories: security-policy and ownership entries use `access`, `member.reset_mfa` uses `support`.

### 5.13 `region` (G, no prefix — `code` is the PK) — **NEW — not in registry**

Reference data of deployable regions (seeded by platform operators).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| code | text | N | | PK; `^[a-z]{2,6}-[a-z]+(-\d)?$` | `eu-central`, `eu-west`, `us-east`, `us-west`, `ap-southeast`, `uk-south` |
| name | text | N | | | "EU (Frankfurt)" |
| jurisdiction | text | N | | enum(EU\|US\|UK\|APAC\|CA\|AU) | Residency grouping, used for org home region and invoice seller entity (F03) |
| cloud_location | text | N | | | Internal (e.g. `aws:eu-central-1`) |
| dr_region_code | text | Y | | FK → region.code | Disaster-recovery replica region (same jurisdiction only) |
| status | text | N | `available` | enum(available\|limited\|deprecated\|unavailable) | limited = existing envs only |
| is_standard | boolean | N | false | | Standard regions are selectable by all plans; others need `environments.data_residency_choice` |
| supports_types | text[] | N | `{production,staging,development,sandbox}` | | |
| sort | integer | N | 0 | | |
| created_at / updated_at | timestamptz | N | now() | | |

Seed: `eu-central` (EU, standard), `us-east` (US, standard), `eu-west` (EU), `us-west` (US), `uk-south` (UK), `ap-southeast` (APAC).

### 5.14 `platform_release` (G, prefix `prv`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| version | text | N | | UNIQUE; semver `MAJOR.MINOR.PATCH` | |
| kind | text | N | | enum(major\|minor\|patch) | |
| channel | text | N | `stable` | enum(stable\|early_access) | |
| status | text | N | `preview` | enum(preview\|available\|deprecated\|end_of_life\|withdrawn) | |
| released_at | timestamptz | Y | | | When `available` |
| deprecated_at | timestamptz | Y | | | Upgrades nagged; new envs cannot use it |
| end_of_life_at | timestamptz | Y | | ≥ deprecated_at + 90 d | Forced upgrade after this date (§6.10) |
| min_upgrade_from | text | Y | | semver | Lowest version that may upgrade directly to this |
| has_breaking_changes | boolean | N | false | | Requires explicit opt-in & API version review (F04 dated API versions) |
| expected_downtime_seconds | integer | N | 0 | 0–900 | Shown in scheduler; > 0 ⇒ maintenance mode during upgrade |
| release_notes_url | text | Y | | | |
| highlights | jsonb | N | '[]' | `[{ "title": "…", "module": "F15", "kind": "feature\|fix\|security\|deprecation" }]` | Shown in dashboard |
| is_security_release | boolean | N | false | | Patch auto-applied within 72 h regardless of window (§6.10) |
| created_at / updated_at | timestamptz | N | now() | | |

Index: `(status, channel, version)`.

### 5.15 `environment_snapshot` (O, prefix `snp`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id | |
| store_id | uuid | N | | FK → store.id | |
| environment_id | uuid | N | | FK → environment.id (no cascade: final snapshots outlive the env during grace) | Source environment |
| kind | text | N | | enum(automatic\|manual\|pre_operation\|final) | |
| name | text | Y | | ≤ 100 (manual) | e.g. "Before Black Friday import" |
| status | text | N | `creating` | enum(creating\|available\|failed\|expired\|deleting\|deleted) | |
| contents | text | N | `full` | enum(full) | v1 always full env data set (§6.7 inclusions) |
| platform_version | text | N | | FK → platform_release.version | Restore only into env running ≥ this version (auto-migrated) |
| region_code | text | N | | FK → region.code | Never leaves region |
| size_bytes | bigint | Y | | | |
| storage_ref | text | Y | | internal | Encrypted object location (KMS per org) |
| operation_id | uuid | Y | | FK → environment_operation.id | Producing op |
| taken_at | timestamptz | Y | | | Consistency point |
| expires_at | timestamptz | N | | | per kind & plan (§6.7) |
| created_by_type / created_by_id | actor_ref | N | | | |
| created_at / updated_at | timestamptz | N | now() | | |

Indexes: `(environment_id, kind, taken_at DESC)`; `(expires_at) WHERE status = 'available'`.

### 5.16 `environment_entity_link` (O, no prefix) — **NEW — not in registry**

Cross-environment identity map created by clone and promotion; used to match entities in promotion diffs (§8.7).

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| organization_id | uuid | N | | FK → organization.id | |
| source_environment_id | uuid | N | | FK → environment.id ON DELETE CASCADE | |
| target_environment_id | uuid | N | | FK → environment.id ON DELETE CASCADE | |
| entity_type | text | N | | registered provider entity type (e.g. `attribute`, `shipping_method`) | |
| source_entity_id | uuid | N | | | |
| target_entity_id | uuid | N | | | |
| origin | text | N | | enum(clone\|promotion\|manual) | |
| created_at | timestamptz | N | now() | | |

PK `(target_environment_id, entity_type, target_entity_id, source_environment_id)`; `UNIQUE (source_environment_id, target_environment_id, entity_type, source_entity_id)`. Links are symmetric for lookup (query both directions).

### 5.17 `config_promotion_item` (O, no prefix) — **NEW — not in registry**

One diff row of a `promote_config` operation.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK (exposed as `<op_id>:<seq>`) | |
| organization_id | uuid | N | | FK → organization.id | |
| operation_id | uuid | N | | FK → environment_operation.id ON DELETE CASCADE | |
| seq | integer | N | | UNIQUE (operation_id, seq) | Stable ordering (dependency order) |
| entity_type | text | N | | | |
| group_key | text | N | | §8.7 table | UI grouping (e.g. `catalog_schema`, `shipping`) |
| source_entity_id | uuid | Y | | | NULL for delete |
| target_entity_id | uuid | Y | | | NULL for create |
| natural_key | text | N | | | e.g. `attribute:color`, `shipping_method:PL-Standard/inpost-locker` |
| display_name | text | N | | ≤ 256 | |
| change_type | text | N | | enum(create\|update\|delete\|conflict) | Unchanged items are not stored |
| diff | jsonb | N | | `{ "fields": { "name": {"old": "Kolor", "new": "Color"} }, "children": [ … ] }` (§8.12 format) | |
| depends_on | integer[] | N | '{}' | seqs | Items that must be applied first (e.g. attribute before product type) |
| conflict_reason | text | Y | | enum(target_modified_since_link\|natural_key_collision\|missing_dependency\|secret_required\|not_promotable) | |
| target_version_at_preview | integer | Y | | | Target row `version` at preview time; apply fails item if changed |
| is_selected | boolean | N | true | false by default for `delete` and `conflict` | User selection |
| apply_status | text | N | `pending` | enum(pending\|applied\|skipped\|failed) | |
| apply_error | text | Y | | | |
| created_at | timestamptz | N | now() | | |

Indexes: `(operation_id, seq)`; `(operation_id, group_key)`.

### 5.18 `audit_log_stream` (O, prefix `als`) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| name | text | N | | 2–64, UNIQUE per org | |
| destination_type | text | N | | enum(https\|s3\|gcs\|azure_blob\|datadog\|splunk_hec) | |
| config | jsonb | N | | schema §5.18.1 per type (no secrets) | |
| secret_ref | text | Y | | secret store | HMAC secret / HEC token / API key / cloud credentials (write-only, last 4 shown) |
| format | text | N | `jsonl` | enum(jsonl\|ocsf) | `ocsf` = OCSF 1.1 API Activity / Authentication classes |
| filter | jsonb | N | '{}' | `{ "categories": ["mutation","auth"], "environment_types": ["production"], "store_ids": [], "operations_prefix": [] }` | Empty = all |
| status | text | N | `active` | enum(active\|paused\|failing\|disabled) | §7.7 |
| cursor_occurred_at | timestamptz | Y | | | Last delivered entry per region kept in `cursor_by_region` |
| cursor_by_region | jsonb | N | '{}' | `{ "eu-central": {"occurred_at": "…", "id": "aud_…"} }` | |
| backfill_from | timestamptz | Y | | ≥ now − retention | Optional initial backfill |
| last_delivered_at | timestamptz | Y | | | |
| last_error | text | Y | | | |
| consecutive_failures | integer | N | 0 | | |
| failing_since | timestamptz | Y | | | |
| ＋ standard columns | | | | | (no metadata) |

#### 5.18.1 `config` schemas
```json
// https
{ "url": "https://siem.acme.com/ingest", "headers": { "X-Source": "commerce" }, "compression": "gzip" }
// s3
{ "bucket": "acme-audit", "prefix": "commerce/", "region": "eu-central-1", "role_arn": "arn:aws:iam::123:role/audit-writer", "external_id": "<generated>" }
// gcs
{ "bucket": "acme-audit", "prefix": "commerce/" }            // credentials JSON in secret_ref
// azure_blob
{ "account": "acmeaudit", "container": "commerce", "prefix": "" }   // SAS token in secret_ref
// datadog
{ "site": "datadoghq.eu", "service": "commerce-audit", "tags": ["env:prod"] }   // API key in secret_ref
// splunk_hec
{ "url": "https://splunk.acme.com:8088/services/collector", "index": "commerce", "sourcetype": "commerce:audit" }  // HEC token in secret_ref
```
URL rules: https only, public IP after DNS resolution (SSRF guard, same as F04 webhooks), ≤ 2 KB; header values ≤ 1 KB, ≤ 10 headers, no `Authorization` header (use secret).

### 5.19 ER diagram

```mermaid
erDiagram
  user_account ||--o{ organization_member : "is"
  organization ||--o{ organization_member : has
  organization ||--o{ invitation : has
  organization ||--o{ role : defines
  role ||--o{ role_permission : contains
  permission ||--o{ role_permission : "granted by"
  organization_member ||--o{ role_assignment : holds
  role ||--o{ role_assignment : "assigned as"
  store ||--o{ role_assignment : "scoped to"
  environment ||--o{ role_assignment : "scoped to"
  organization ||--o{ store : owns
  store ||--|{ environment : "has (1 production)"
  region ||--o{ environment : hosts
  region ||--o{ organization : "home/default"
  platform_release ||--o{ environment : runs
  environment ||--o{ environment_domain : serves
  environment ||--o{ environment_operation : undergoes
  environment ||--o{ environment_snapshot : "snapshotted as"
  environment_operation ||--o{ config_promotion_item : "diff rows"
  environment ||--o{ environment_entity_link : "linked (source/target)"
  organization ||--o{ audit_log_entry : records
  organization ||--o{ audit_log_stream : streams
  organization {
    uuid id PK
    text slug UK
    text status
    boolean mfa_required
    text_arr ip_allowlist
  }
  organization_member {
    uuid id PK
    uuid organization_id FK
    uuid user_account_id FK
    text status
    text source
  }
  role_assignment {
    uuid id PK
    uuid member_id FK
    uuid role_id FK
    text scope_type
    uuid store_id FK
    uuid environment_id FK
    uuid_arr channel_ids
    timestamptz expires_at
  }
  environment {
    uuid id PK
    uuid store_id FK
    text type
    text region_code FK
    text status
    text platform_version FK
  }
  audit_log_entry {
    uuid id PK
    uuid organization_id
    uuid environment_id
    text operation
    jsonb changes
  }
```

---

## 6. Business rules & invariants

### 6.1 Organizations
- **BR-F02-01** Only users with `status = active` and a verified email may create organizations. A user may be **Owner** of at most `ORGS_OWNED_PER_USER_MAX` (10) non-deleted orgs (`ORG_LIMIT_REACHED`); membership count is unlimited.
- **BR-F02-02** `organization.create` atomically: inserts org (`home_region_code` = standard region of the jurisdiction of `default_region_code`), seeds the 11 system roles with the current catalog version (§11.3), creates the creator's member (`source = owner_bootstrap`) with org role **Owner**, emits `organization.created` (F03 creates billing account + 14-day trial subscription, BR-F03), and writes audit. Org creation does **not** create a store; onboarding UI chains `store.create`.
- **BR-F02-03** Slugs: auto-generated from name (lowercase ASCII transliteration, `-` separators, collision suffix `-2`, `-3`…). Reserved slugs: `admin, api, app, auth, billing, dashboard, docs, help, internal, login, logout, new, o, org, platform, settings, signup, sign-in, sign-up, sso, status, support, system, www` + any slug containing the platform brand name. Slug change allowed at most once per 30 days; old slug redirects in the dashboard for 30 days.
- **BR-F02-04** `primary_email` change requires verification: new value stored pending (in `private_metadata.pending_primary_email` + `user_token`-style link via F01 mailer, 24 h); until verified the old value remains effective.
- **BR-F02-05** Security policy changes (`organization.update_security_policy`) require `org.settings:manage_security` + step-up (BR-F01-51) and the corresponding F03 entitlement; enabling a policy that would lock the acting user out is rejected: IP allowlist not containing the actor's current IP → `INVALID` field `ip_allowlist` ("Your current IP 203.0.113.7 is not in the list"); `mfa_allowed_methods = {webauthn}` while actor has no passkey → `INVALID`; `allowed_email_domains` not containing the actor's email domain → `INVALID`.
- **BR-F02-06** Enabling `mfa_required` sets `mfa_required_since = now()`, emails every active member without MFA (grace deadline), and from then F01 enforces (F01 §8.12). Changing `allowed_email_domains` does **not** remove existing members; the members list flags "outside allowed domains".
- **BR-F02-07** An org always has ≥ 1 active Owner (`LAST_OWNER`): the last Owner cannot be removed, suspended, demoted, or leave; their account deletion is blocked by F01 (`SOLE_OWNER`). At most `OWNERS_PER_ORG_MAX` (5) owners.
- **BR-F02-08** Ownership transfer: an Owner calls `organization.transfer_ownership(target_member_id, demote_self_to_role_id?)` (step-up). Target must be an **active** member with verified email and (if `mfa_required`) MFA enrolled. Creates a pending transfer (72 h), emails the target an acceptance link; on acceptance the target's org role becomes Owner (previous org role replaced; store assignments kept), and if `demote_self_to_role_id` set the requester's org role becomes that role. Only one pending transfer per org; requester can cancel; expiry clears columns. Granting Owner directly via `member.update_roles` is also allowed for Owners (step-up) without acceptance.
- **BR-F02-09** Organization deletion (`organization.delete`): Owner only (`org.settings:delete`), step-up, confirmation `confirm_slug` must equal slug. Effects at request: `status = pending_deletion`, `status_before_deletion` saved, `scheduled_deletion_at = now + 14 d`; every environment → `suspended` (`status_reason = org_deletion`, storefronts stop); all invitations revoked; API keys / PATs / app tokens disabled (not revoked) by F04 on `organization.deletion_scheduled`; F03 cancels subscription and issues final invoice; all members emailed. During grace only Owners can sign into the org and see a restore screen (+ exports & billing). `organization.cancel_deletion` (Owner, step-up) restores previous statuses (environments back to their pre-suspension statuses unless suspended for another reason) — F03 must reactivate a subscription (UI routes to plan picker if needed).
- **BR-F02-10** After grace, the purge job (per region): deletes all environments' data (`environment` purge path §8.9 with `take_final_snapshot = false`), deletes members, invitations, roles, streams, links, snapshots; keeps `organization` tombstone, F03 invoices (10 y) and audit entries until the end of their retention period computed at deletion time (min(plan retention, 90 d)), then purged. Emits `organization.deleted`.
- **BR-F02-11** `organization.status` transitions are owned here (§7.1); F03 (billing reasons, `plan_limits_exceeded`, `trial_expired`) and platform operators (`abuse`, `platform`) call internal `organization.set_status`. Effects per status are specified in F03 §13.1 and enforced by F04 gateway + F02 `authorize()` (§8.2 step 3). F02 never deletes an org for billing reasons without passing through `pending_deletion` (14 d) — F03 calls `organization.schedule_deletion(reason, grace_days ≥ 14)`.
- **BR-F02-12** Users see orgs where they have an `organization_member` row (any status; suspended shows as disabled with reason) plus orgs with pending invitations for their verified email. Org switcher order: last used (F25 `user_preference.last_organization_id`), then name.
- **BR-F02-13** A member may leave an org (`member.leave`) unless they are the last Owner. Leaving revokes their org-scoped PATs and OAuth grants (F04 consumes `member.removed`).

### 6.2 Members & invitations
- **BR-F02-20** `invitation.create` requires `org.members:invite`; every assignment passes the escalation check (§8.4); emails validated, lowercased, deduplicated; existing active/suspended member → `ALREADY_MEMBER`; pending invitation for same email → `UNIQUE` (use resend); domain not in `allowed_email_domains` (when non-empty) → `EMAIL_DOMAIN_NOT_ALLOWED`; seats: `entitlements.check(org, 'staff_seats.max', delta = n_new_invitations)` → `PLAN_LIMIT_EXCEEDED`; org status must be `active` (`ORG_READ_ONLY` otherwise); ≤ 50 emails per call; ≤ 200 per org per day (`RATE_LIMITED`).
- **BR-F02-21** Invitation token: 32 random bytes base62; only SHA-256 stored; link `https://<dashboard>/invitations/accept?token=…`. Expires 7 days after the latest send. `invitation.resend` regenerates the token (old link invalid), resets `expires_at = now + 7 d`, increments `send_count` (max 5 → `LIMIT_REACHED`), min 10 minutes between sends.
- **BR-F02-22** Accept flow (§8.5): the accepting user's verified email must equal the invitation email (case-insensitive); otherwise `INVITATION_EMAIL_MISMATCH` (UI offers "sign in with a different account"). A new user signing up from the link has the email pre-verified by the token (F01 marks `email_verified_at`). If the invitee's email domain is covered by an **enforced** SSO connection of the inviting org (F01 BR-F01-58), acceptance requires a session authenticated through that connection (`SSO_REQUIRED` with `details.connection_id`); otherwise any login method. Acceptance re-validates: invitation pending & unexpired, org active (or read_only — allowed, seats unaffected), domain allowed, each assignment still valid (deleted store/env/channel/role ⇒ that item dropped; if the org-level role is gone ⇒ `Member` role used) — dropped items listed in the result and in an email to the inviter.
- **BR-F02-23** Decline: invitee may decline (`invitation.decline`) → status `declined`, inviter notified. Revoke: `org.members:invite`; revoked/expired links show a friendly page.
- **BR-F02-24** Seats (F03 contract): seat count = active members + pending unexpired invitations. Suspended members **do not** count; reactivation re-checks seats (`PLAN_LIMIT_EXCEEDED`). Support impersonation never counts.
- **BR-F02-25** Suspension (`member.suspend`, `org.members:write`): immediately blocks access to the org (F01 evaluate_org_access step 2 fails), revokes org-scoped PATs/OAuth tokens (F04), keeps role assignments. SCIM-sourced members may be suspended by admins, but the IdP may reactivate (F01 BR-F01-62, warning in UI). Cannot suspend self (`SELF_DEMOTION`) or the last Owner (`LAST_OWNER`).
- **BR-F02-26** Removal (`member.remove`, `org.members:remove`; step-up when target holds Owner/Admin): deletes member + assignments; content authored remains attributed (audit actor ids). Cannot remove self (use leave) or the last Owner.
- **BR-F02-27** Internal provisioning ops (F01 JIT/SCIM): `member.provision(org, user, source, assignments, source_ref)` creates or reactivates a member with seat check and `allowed_email_domains` check (`EMAIL_DOMAIN_NOT_ALLOWED`); when `assignments` contain no org-level role the system **Member** role is assigned (`source = system`). `role_assignment.sync(member, source, source_ref?, desired[])` replaces only assignments with the same `source` (and `source_ref` when given) — manual assignments untouched; never assigns Owner (F01 BR-F01-54). Escalation checks are skipped for these ops (the IdP configuration was authorized by an admin holding `org.sso:write`/`org.sso:manage_scim`; mapping configuration itself is escalation-checked against that admin when saved).
- **BR-F02-28** `member.reset_mfa(member_id)` (Owner only, step-up, target ≠ self, target not Owner unless ≥ 2 Owners and actor is Owner): calls F01 to remove all MFA factors & recovery codes of that user **only if** the user is a member of no other org with `mfa_required` where the actor is not Owner — otherwise `CONFLICT` (prevents one org disabling security for another); user emailed; audit category `support`.

### 6.3 Roles, assignments & protections
- **BR-F02-30** Every active member has **exactly one** org-level role assignment (scope `organization`). `member.update_roles` must include exactly one org-level role; store-level assignments 0..N.
- **BR-F02-31** System roles (11) are seeded per org, immutable (name, permissions, description) and cannot be deleted; their permission sets are updated by platform migrations when the catalog grows (`system_version` bump; `role.updated` with actor `system`). Custom roles: `org.roles:write`; require entitlement `custom_roles.enabled` and count ≤ `custom_roles.max` (`PLAN_LIMIT_EXCEEDED`/`FEATURE_NOT_IN_PLAN`).
- **BR-F02-32** Custom role contents: `level = org` roles may contain org codes and environment codes (environment codes apply to every environment the assignment covers); `level = store` roles contain environment codes only (`INVALID` otherwise). Codes with `requires_entitlement` the org lacks are rejected (`FEATURE_NOT_IN_PLAN`); codes with `is_grantable_to_users = false` rejected. Implied codes are auto-added in UI but stored as selected.
- **BR-F02-33** **No privilege escalation**: creating/updating a role requires the actor to hold every code of the resulting role with unrestricted channel scope at organization scope (`PRIVILEGE_ESCALATION`, `details.missing_codes`). Assigning a role requires the actor to hold every code of the role at a scope ⊇ the assignment scope and channel scope ⊇ the assignment channels (§8.4). Owner role is assignable only by Owners. Super access (Admin) is assignable only by Owners and Admins.
- **BR-F02-34** **No self-demotion / lock-out**: an actor cannot modify their own role assignments except removing store-level assignments of their own (`SELF_DEMOTION`); cannot edit a custom role they hold if the edit removes `org.roles:write` or `org.members:write` from their own effective set; cannot delete a role they hold. Owners demote themselves only via ownership transfer.
- **BR-F02-35** Role deletion requires no assignments (`DEPENDENCY`, `details.assignment_count`) unless `reassign_to_role_id` given (same level; escalation-checked) — reassignment happens in the same transaction.
- **BR-F02-36** Channel restrictions require entitlement `channel_restricted_roles.enabled` to **create or widen**; after a downgrade existing restrictions stay enforced (fail-safe) and can only be removed or narrowed. Channel ids must belong to the assignment's environment and be non-deleted.
- **BR-F02-37** Expiring assignments: `expires_at` sweeper (every minute) deletes expired assignments, emits `member.role_changed` (reason `expired`), emails the member 3 days before expiry and at expiry. A member whose only org-level role expired gets **Member** (org role can't expire: `INVALID` on org-level items with `expires_at`).
- **BR-F02-38** Permission changes take effect within `PERMISSION_CACHE_TTL_SECONDS` (60 s) worst case; normally immediately (cache invalidation on `member.*`, `role.*` events). API keys, PATs, OAuth tokens and MCP sessions that derive permissions from a user are re-evaluated on every request against the user's current effective permissions (F04).
- **BR-F02-39** Changing assignments that grant or remove Owner/Admin or any `org.*:write` code, or adding `is_sensitive` codes to a role, requires step-up (BR-F01-51); all role/assignment changes email the affected member ("Your access to Acme changed").

### 6.4 Stores
- **BR-F02-40** `store.create` requires `org.stores:write`, org `active`, `entitlements.check('stores.max', +1)`. It creates the store and its **production** environment (`provisioning`) in one request (op `provision`), optionally plus one non-production environment (`with_sandbox: true` default true on Free) — also counted against `environments.non_production_per_store.max`.
- **BR-F02-41** Store slug immutable after any environment becomes `active` except via `store.update` with `slug` + confirmation (used only in dashboard URLs; no API impact).
- **BR-F02-42** Store deletion (`store.delete`, `org.stores:delete` + step-up + `confirm_slug`): schedules deletion of **all** its environments with 7-day grace (production included; production with `has_live_transactions` requires additional `acknowledge_live_data: true`); store status `pending_deletion`; restorable via `store.cancel_deletion` (restores all envs) during grace. After all envs purged → store `deleted` (tombstone).
- **BR-F02-43** A store cannot exist without its production environment: production may be deleted only as part of store deletion (`PRODUCTION_REQUIRED` otherwise).

### 6.5 Environments
- **BR-F02-50** Exactly one non-deleted `production` environment per store (unique partial index). A non-production environment cannot be changed into production; "promote sandbox to production" (Saleor) is replaced by configuration promotion (§6.8) or by **swap** (OQ-F02-05). Non-production types can be changed among themselves (`environment.change_type`).
- **BR-F02-51** `environment.create` (non-production): `org.environments:write`, org active, `entitlements.check('environments.non_production_per_store.max', +1, scope store)`, region: standard regions always; non-standard require `environments.data_residency_choice` (`FEATURE_NOT_IN_PLAN`); `region.status = available` (`REGION_NOT_AVAILABLE`). Optional `source`: empty (default config), `sample_data`, `clone_from_environment_id` (+ scopes), `snapshot_id`. Platform version = latest `available` stable (or early_access if requested and non-production).
- **BR-F02-52** Operations on production environments (update settings, maintenance, domains, upgrades scheduling, reset, restore, snapshot restore) additionally require `org.environments:manage_production`. Deletion requires `org.environments:delete` (+ `manage_production` for production, only through store deletion).
- **BR-F02-53** Concurrency: at most one mutating `environment_operation` per environment (`OPERATION_IN_PROGRESS`, `details.operation_id`); an environment used as **source** of a running clone/promotion cannot be reset, restored, deleted or upgraded until it finishes.
- **BR-F02-54** Environment slug change (`environment.update.slug`): allowed for non-production freely, production with step-up; the previous host keeps serving for 30 days (`previous_slug`), API responses on the old host carry header `Deprecation` + `Link: <new>; rel="successor-version"`; webhooks/apps configured with explicit API URLs are listed as warnings.
- **BR-F02-55** Region is immutable. Moving to another region = clone into a new environment in the target region; **cross-region clone** is restricted to scopes `configuration`, `catalog`, `inventory`, `discounts` (no customers/orders) and requires `acknowledge_cross_region: true` (T-4: personal data never leaves the region); cross-jurisdiction (EU → US) additionally requires Owner.
- **BR-F02-56** Non-production environments: payments forced to test mode (F16), outbound messaging restricted to allow-listed recipients (F19), live carrier label purchase disabled unless carrier sandbox (F17), MCP & webhooks enabled. Enforced by those modules reading `environment.type`.
- **BR-F02-57** Maintenance mode (`environment.set_maintenance`): manual enable/disable with message and expected end; `status = maintenance`, `status_reason = manual`. Effects (F04 BR-F04-14): Storefront/Admin/MCP return `MAINTENANCE` (503, `Retry-After` from expected end, default 300 s) except dashboard sessions of users with `org.environments:write` (non-prod) / `org.environments:manage_production` (prod); async webhook deliveries paused; schedulers (journeys, promotions start/end, abandonment detection) paused — timers catch up on exit; events keep being recorded. Manual maintenance auto-ends after 72 h unless extended (email 1 h before).
- **BR-F02-58** Storefront traffic kill switch (`is_storefront_traffic_allowed = false`): Storefront API rejects anonymous and customer-token calls with `STOREFRONT_DISABLED`; Admin API, webhooks, schedulers unaffected. Allowed in all statuses `active`/`maintenance`.
- **BR-F02-59** Environment deletion (`environment.delete`, non-production): step-up for any env containing customers/orders, confirmation `confirm_slug`; `status = pending_deletion`, `scheduled_deletion_at = now + 7 d`; APIs return `ENVIRONMENT_NOT_ACTIVE` (409/410-style) immediately; webhooks stopped; API keys disabled (not revoked); final snapshot taken (unless `take_final_snapshot = false`) and kept until purge + 7 d; restore during grace (`environment.cancel_deletion`) returns env to `active`. After grace: `deleting` → purge all env-scoped rows in all modules (provider registry `purge(env)`), asset files, search indexes, caches, domains removed, keys revoked → `deleted` tombstone; `environment.deleted`. Restore after purge only from the final snapshot as a **new** environment while it exists.
- **BR-F02-60** Seeding on provision: F05 `store_settings` (from store name, org address if any), default channel (`default-channel`, currency from region jurisdiction EUR/USD/GBP), default warehouse (F10), default tax configuration (F12), system notification settings & templates (F19), seo settings (F21), search settings (F22) — via each module's provider `seed(env)`. Publishable + secret API keys are **not** auto-created (developer creates them in F04), except the dashboard's internal session-based access.

### 6.6 Clone
- **BR-F02-61** Clone always creates a **new** non-production environment (`environment.clone`), never overwrites an existing one (overwriting = restore from snapshot or promotion). Requires `org.environments:write`, entitlement `environments.clone`, env count check; read access to source (`org.environments:read` + for customers/orders scopes `customers:export` on the source environment).
- Scopes (selectable; `configuration` mandatory):

| Scope | Included entity groups (provider `scope_group`) | Default |
|---|---|---|
| `configuration` | Store settings & locales (F05), channels + countries/locales + channel settings (F05/F10/F12/F15/F16/F18), tax classes/rates/config (F12), attribute groups, attributes + values, product types (F06), page types (F21), warehouses (config only) & channel_warehouse (F10), adjustment & return reasons (F10/F18), shipping zones/methods/tiers/rules/packages (F17), payment gateway configs (forced **test** mode, credentials stripped) & channel payment methods (F16), carrier accounts (disabled, credentials stripped) (F17), customer groups (definitions; rule-based only) (F14), customer attribute definitions, subscription topics, frequency caps, notification settings, message templates (+versions), messaging channel configs (disabled, secrets stripped), sender identities (unverified) (F19), journeys (latest published version copied **as draft**, status `draft`), dynamic segments (definitions) (F19), loyalty program/tiers/earn rules/rewards & referral program (F20, if entitled), relation rules & recommendation placements (F11), menus (structure; catalog links kept only if `catalog` included), seo settings & redirects (F21), search settings/synonyms/redirects/merchandising rules (F22), report definitions (F22), import mapping templates (F23), integration connections (status `disabled`, secrets stripped) (F24), image transform presets & media settings (F09), webhooks (endpoint URL + subscriptions, `is_active = false`, **new** secret generated) (F04) | ✔ |
| `catalog` | Categories, collections (+rules, membership), brands, tags (F08), products, variants, translations, listings & prices, price history (no), media links (F07), assets (+ files copied by reference / copy-on-write) (F09), digital content (F07), product relations, bundles (F11), price lists & entries & assignments (F12; assignments to customer groups kept), pages (+translations) (F21) | ☐ |
| `inventory` (requires catalog) | `stock.quantity_on_hand` per variant × warehouse (reservations/allocations never) (F10) | ☐ |
| `discounts` (requires catalog for product predicates) | Promotions (+rules, translations) as `draft`/scheduled preserved, vouchers + codes (usage counters reset to 0), no redemptions (F13) | ☐ |
| `customers` (opt-in; target non-production; same region) | Customers, addresses, groups membership (F14); anonymized by default (§8.6.3) | ☐ |
| `orders` (opt-in; requires customers) | Orders, lines, fulfillments, returns, refunds, invoices (files not copied), payment transactions with PSP references nulled (F16/F18); anonymized by default | ☐ |

- **BR-F02-62** Never cloned: API keys, PATs, app tokens, OAuth grants, installed apps (listed in the result as "reinstall required"), webhook deliveries, domain events, audit log, idempotency records, MCP sessions, environment domains, customer credentials/sessions/identities/tokens, wishlists/reviews (unless customers scope — reviews then included anonymized), checkouts, messages & message events, tracked events, segment memberships, journey enrollments, loyalty members & ledgers, referrals, gift cards, store credit, stock movements, search query logs, analytics rollups, import/export jobs, bulk operations, integration logs/sync jobs.
- **BR-F02-63** Every stripped secret produces a `warnings[]` item `SECRET_STRIPPED`; every disabled object `DISABLED_ON_CLONE`. Clone creates `environment_entity_link` rows (origin `clone`) for every cloned configuration entity (§8.7 promotable types) to support later promotion.
- **BR-F02-64** Clone consistency: source read happens on a consistent snapshot (internally a pre-operation `snapshot` of the source, or a repeatable-read export); source remains fully usable during clone.

### 6.7 Reset, snapshots & restore
- **BR-F02-65** Reset modes (`environment.reset`, `org.environments:write`; production additionally `manage_production`, step-up, and only if `has_live_transactions = false` → else `LIVE_DATA_PROTECTED`):

| Mode | Deletes | Keeps |
|---|---|---|
| `orders_only` | checkouts, orders (+lines, fulfillments, returns, refunds, invoices), payment transactions & disputes, stock reservations & allocations (`quantity_on_hand` is left unchanged; allocated/reserved quantities recomputed to 0), voucher redemptions, gift card usage events, loyalty ledger entries caused by orders, conversion attributions, order number sequence reset | everything else |
| `business_data` | `orders_only` + customers (+addresses, credentials, sessions, groups membership), wishlists, reviews, gift cards, store credit, loyalty members/ledgers/redemptions, referrals, messages & message events, tracked events, visitors, segment memberships, journey enrollments, GDPR requests, stock notification requests, search query logs, analytics rollups | configuration, catalog, inventory levels, discounts, content |
| `catalog_and_business` | `business_data` + catalog (products, variants, categories, collections, brands, tags, assets, relations, bundles, price lists, stock rows, pages), discounts | configuration only |
| `full` | everything env-scoped; then re-seeds defaults (BR-F02-60) | environment identity, slug, region, domains, API keys, webhooks endpoints (kept, deactivated), apps (kept, configuration reset by app), members' access |
| `sample_data` | `full` + loads a curated sample dataset (`fashion_eu`, `electronics_us`, `grocery_pl`, `b2b_parts`) via F23 import | as `full` |

- **BR-F02-66** Every reset, restore and promotion apply takes a **pre-operation snapshot** first (retained 7 days) and runs with the environment in `maintenance` (`status_reason = platform_operation`); failure ⇒ automatic restore from the pre-operation snapshot, op `rolled_back`.
- **BR-F02-67** Snapshots: automatic daily snapshot for **production** at 03:00 in region-local time (retention `backups.retention_days`, F03 entitlement); non-production: automatic weekly (retention 7 days) — retention `0` means none. Manual snapshots: `org.environments:write` (+ `manage_production` for prod), max 10 available per env (`LIMIT_REACHED`), retention 30 days (Enterprise contract override), deletable. Final snapshot on deletion. Snapshots are region-local, encrypted with an org-specific KMS key, never downloadable in v1 (data export is via F23).
- **BR-F02-68** Snapshot inclusions: all env-scoped tables of all modules + asset object versions referenced. Exclusions: `domain_event` older than 7 days, `webhook_delivery(_attempt)`, `integration_log`, `mcp_tool_call`, `search_query_log`, `idempotency_record`, sessions/tokens of customers (customers must sign in again after restore), audit log (org-level, unaffected by restore).
- **BR-F02-69** Restore (`environment.restore`): into the **same** environment (replaces all env data; status `maintenance` during; keys, domains, members unaffected) or into a **new** environment (`environment.create` with `snapshot_id`, same region only). When restoring into a different environment than the source, webhooks and apps are disabled by default (`disable_webhooks`, `disable_apps`) to avoid double side effects (Saleor parity). Snapshot `platform_version` > target version → target upgraded first (op step). Restore into production requires step-up and typing the env slug.

### 6.8 Configuration promotion
- **BR-F02-70** `environment.promote_config.preview(source_env, target_env)`: same store, source ≠ target, both `active`, requires `org.environments:promote` (target production) or `org.environments:write` (target non-production), entitlement `environments.config_promotion`. Creates an `environment_operation(type = promote_config, status = awaiting_input)` holding the diff (`config_promotion_item`), valid 24 h (`expires_at`).
- **BR-F02-71** Only **promotable entity types** (§8.7 table) are diffed; catalog, customers, orders, inventory levels are never promoted. Secret fields are never copied: if the target lacks credentials for a newly created gateway/connector/messaging config, the item is `conflict` with `secret_required` (apply creates it disabled if user selects it anyway → warning).
- **BR-F02-72** Apply (`environment.promote_config.apply(operation_id, selected_item_ids? | selection_rules)`) requires step-up if target is production. Dependencies are auto-selected (selecting a product type selects new attributes it needs; deselecting an attribute deselects dependants — UI shows the cascade). `delete` items are applied only if `include_deletions` was set at preview **and** item selected; deletions blocked by references in the target (`DEPENDENCY`) fail that item without aborting others.
- **BR-F02-73** Apply is executed in dependency order (`seq`) inside per-group transactions; each item re-checks `target_version_at_preview` — if the target changed since preview → item `failed` with `CONFLICT` (other items continue unless they depend on it, then `skipped`). A pre-apply snapshot is always taken. v1 has no partial (configuration-only) rollback: `environment.promote_config.rollback(operation_id)` (within 7 days) restores the **entire** environment from the pre-apply snapshot, requires step-up + typing the env slug, and is offered only while no order has been created in the target since apply (`last_order_at` < apply `finished_at`); otherwise the button is hidden with the explanation "Orders were placed after this promotion — revert individual changes manually or promote again from source".
- **BR-F02-74** Journeys promoted as **draft** versions in target (never auto-published); message templates promoted as new versions (target's published version unchanged until publish); webhooks promoted with `is_active` preserved from target if exists else `false`, secrets regenerated for new endpoints.
- **BR-F02-75** Promotion writes links (origin `promotion`) for created entities and an audit entry per applied item (operation `environment.promote_config.apply`, `context.item`).

### 6.9 Custom domains
- **BR-F02-80** `environment_domain.create`: `org.environments:write` (+ `manage_production` for prod; step-up for prod), entitlement `custom_domains.max` (org-wide count of non-removed domains), hostname rules (§5.10), hostname not used by any other org (`HOSTNAME_TAKEN`) — if taken by the **same** org in another env, it must be removed there first.
- **BR-F02-81** Verification requires **both**: TXT record `_platform-verify.{hostname}` = `verification_token` and CNAME `{hostname}` → `dns_target` (A/AAAA records pointing to edge IPs accepted for `media`/`checkout` when CNAME impossible: list in UI). CAA records, if present, must allow the platform's CA (`CAA_FORBIDS_ISSUER`). Checks per §8.11 backoff; after 7 days unverified → `failed` (`VERIFICATION_TIMEOUT`); user can "Retry".
- **BR-F02-82** TLS: managed ACME certificate issued after verification (TLS-ALPN-01 / HTTP-01 at edge), auto-renew 30 days before expiry; renewal failure → `renewing` with retries every 6 h, email at 21/14/7/3/1 days before expiry; expiry → `expired` (edge serves platform host fallback with 421 for custom host). Bring-your-own certificate: out of scope v1.
- **BR-F02-83** Continuous re-verification every 24 h for active domains: CNAME missing/changed for 72 h → `failed`, email; TXT may be removed after verification (warning only).
- **BR-F02-84** First active domain of a kind becomes primary; `environment_domain.set_primary`. Removing the primary promotes the oldest other active domain or falls back to the platform host; F09/F15 regenerate URLs on `environment.domain.*` events.

### 6.10 Platform versions, upgrades & maintenance windows
- **BR-F02-85** Patch releases: applied automatically to every environment within its next maintenance window after release (zero-downtime rolling); security patches (`is_security_release`) applied within 72 h regardless of window (owners notified 24 h ahead when possible).
- **BR-F02-86** Minor releases: non-production with `auto_upgrade_minor = true` (default) upgraded in the next window ≥ 7 days after release; production upgraded **on demand** (`environment.upgrade` now / next window / at time) by users with `manage_production`. Major releases (breaking): always on demand with acknowledgement of breaking changes, never automatic until EOL.
- **BR-F02-87** Upgrade path: `to_version` must be `available` and `min_upgrade_from ≤ current`; otherwise upgrade chains through intermediate versions automatically (steps). Production upgrade UI warns when no non-production environment of the same store runs `to_version` ("Test on staging first"). Downgrades are impossible (restore a pre-upgrade snapshot instead; offered for 7 days).
- **BR-F02-88** EOL: 60/30/7 days before `end_of_life_at` owners are emailed; at EOL the platform schedules a forced upgrade in the next maintenance window to the lowest supported version.
- **BR-F02-89** Upgrades with `expected_downtime_seconds > 0` put the env in `maintenance` (`status_reason = platform_upgrade`) for the duration; upgrade failure → automatic rollback (snapshot) and `environment.upgraded` not emitted; op `rolled_back`, incident notice to owners.

### 6.11 Audit log
- **BR-F02-90** **What is captured** (every module calls `audit.write`, §8.12):
  - `mutation`: every successful Admin API / MCP mutation of any module, including bulk ops (one entry per bulk op + one per item for ≤ 100 items, beyond that a summary with `context.items_count` and link to F23 `bulk_operation`), imports (one entry per job), automation-initiated changes (actor `automation`), system jobs (actor `system`, e.g. scheduled publish, sweepers) **only** when they change merchant-visible configuration (not stock decrements by orders).
  - `sensitive_read`: reveal of secrets/codes (`webhook_endpoint.reveal_secret`, `gift_card.reveal_code`, `api_key` one-time display), export downloads, customer PII bulk reads (exports, `customer.list` with `include=pii` > 100 rows), `products:read_cost` list queries (one entry per day per actor), any read during support impersonation (sampled 1 per resource type per 5 min, F01 BR-F01-67).
  - `auth`: mirrored F01 `security_event`s for org members that relate to the org (SSO sign-in, step-up, MFA enforced failures, break-glass) — personal sign-ins are not org data except SSO sign-ins via the org's connection.
  - `access`: permission denials (`outcome = denied`) of mutations, and of reads of sensitive codes; rate: max 1 identical (actor, operation, error) per minute.
  - `support`: support access grants/sessions (F01), `member.reset_mfa`.
  - `system`: status changes, plan-driven changes, purge/deletion, upgrades.
- **BR-F02-91** Not captured: storefront API calls, customer actions on their own accounts (those are F14 `customer_event`), plain admin reads (except above), webhook deliveries (F04 logs).
- **BR-F02-92** Entries are immutable; no API to edit/delete; retention purge only. Tamper evidence: hash chain per (organization, region, month) verified by a daily job; mismatch → platform incident + org owners notified.
- **BR-F02-93** Retention = `audit_log.retention_days` (F03: 7/30/90/365/730…) evaluated daily; entries older are purged (batch deletes; whole partitions dropped when older than the platform max). Downgrade reduces retention at next purge run after a 14-day notice (export offered). Streams/exports are the customer's way to keep longer.
- **BR-F02-94** Visibility: `org.audit_log:read` sees all entries of the org; users with only store-level roles cannot read the org audit log, but every entity page in the store dashboard has a "History" tab showing audit entries of that resource to users who can read the resource (`audit_log.list_for_resource`, filtered by the resource's permission & channel restriction). Entries made during support sessions are always visible to `org.audit_log:read`.
- **BR-F02-95** Export (`audit_log.export`, `org.audit_log:export`, entitlement `audit_log.export`): async, CSV or JSONL, filters identical to list, ≤ 1,000,000 rows, download link (signed, 24 h) emailed; the export itself is audited (`sensitive_read`).
- **BR-F02-96** Streaming (`org.audit_log:manage_streaming`, entitlement `audit_log.streaming`, step-up): max 3 streams per org; delivery ≤ 60 s p95 after write; at-least-once with `id` for dedupe; ordered per region; retries with exponential backoff up to 24 h → `failing` (email + `audit_log.stream.failed` + in-app staff notification); after 7 days failing → `disabled` (cursor kept; re-enable resumes from cursor if still within retention, else from oldest retained entry with a gap marker entry).

---

## 7. State machines

### 7.1 `organization.status`

```mermaid
stateDiagram-v2
  [*] --> active : organization.create
  active --> read_only : set_status (F03 past_due grace ended / trial_expired / plan_limits_exceeded)
  read_only --> active : set_status (paid / upgraded / back within limits)
  read_only --> suspended : set_status (F03 unpaid after read-only period)
  active --> suspended : set_status (platform: abuse)
  suspended --> active : set_status (paid / platform lift)
  active --> pending_deletion : organization.delete (owner) / schedule_deletion (F03, platform)
  read_only --> pending_deletion : organization.delete / schedule_deletion
  suspended --> pending_deletion : organization.delete / schedule_deletion
  pending_deletion --> active : cancel_deletion (status_before_deletion = active)
  pending_deletion --> read_only : cancel_deletion (status_before_deletion = read_only)
  pending_deletion --> suspended : cancel_deletion (status_before_deletion = suspended)
  pending_deletion --> deleted : purge job (scheduled_deletion_at passed)
  deleted --> [*]
```

| Transition | Guard | Side effects |
|---|---|---|
| active → read_only | F03 only (`status_reason` billing_past_due / trial_expired / plan_limits_exceeded) | banners (F25), email owners+billing; F04 rejects non-allow-listed mutations `ORG_READ_ONLY` |
| → suspended | F03 (billing_unpaid) or platform (abuse) | all environments: storefront `ENVIRONMENT_SUSPENDED`, webhooks/automations paused; environments keep their own status (org status overrides at gateway) |
| → pending_deletion | owner request (14 d) or F03/platform `schedule_deletion(grace ≥ 14 d)` | BR-F02-09 |
| pending_deletion → previous | `cancel_deletion` by Owner (owner_request) or platform/F03 (billing) | env statuses restored (§7.4 resume rules) |
| → deleted | sweeper | BR-F02-10 purge |

### 7.2 `organization_member.status`

```mermaid
stateDiagram-v2
  [*] --> active : invitation.accept / member.provision / owner bootstrap
  active --> suspended : member.suspend / SCIM active=false
  suspended --> active : member.reactivate (seat check) / SCIM active=true
  active --> [*] : member.remove / member.leave / SCIM DELETE / account deletion
  suspended --> [*] : member.remove
```

### 7.3 `invitation.status`

```mermaid
stateDiagram-v2
  [*] --> pending : invitation.create
  pending --> pending : resend (new token, expiry +7 d)
  pending --> accepted : invitation.accept
  pending --> declined : invitation.decline
  pending --> revoked : invitation.revoke / org deletion / member already joined via SSO-JIT
  pending --> expired : sweeper (expires_at < now)
  expired --> pending : invitation.resend (allowed within 30 d of expiry, send_count < 5)
  accepted --> [*]
  declined --> [*]
  revoked --> [*]
```
Note: when a user with a pending invitation joins the org by JIT/SCIM, the invitation is auto-revoked (`context.reason = superseded`) and its assignments are **not** applied.

### 7.4 `environment.status`

```mermaid
stateDiagram-v2
  [*] --> provisioning : environment.create / store.create / clone / restore-to-new
  provisioning --> active : provision op succeeded
  provisioning --> failed : provision op failed (after 3 retries)
  failed --> provisioning : environment.retry_provision
  failed --> deleting : environment.delete (no grace)
  active --> maintenance : set_maintenance(enable) / platform op (reset, restore, promote apply, upgrade w/ downtime)
  maintenance --> active : set_maintenance(disable) / op finished / auto-end 72 h
  active --> suspended : set_status (inactivity, billing via org, abuse, org_deletion, store_deletion)
  maintenance --> suspended : set_status
  suspended --> active : resume (status_before_suspension) when reason cleared
  suspended --> maintenance : resume (status_before_suspension = maintenance)
  active --> pending_deletion : environment.delete / store.delete / F03 schedule_deletion
  suspended --> pending_deletion : environment.delete / F03 schedule_deletion
  maintenance --> pending_deletion : environment.delete (only manual maintenance)
  pending_deletion --> active : cancel_deletion (if no other suspension reason)
  pending_deletion --> suspended : cancel_deletion (org still suspended)
  pending_deletion --> deleting : sweeper (scheduled_deletion_at passed)
  deleting --> deleted : purge completed
  deleted --> [*]
```

| Status | Storefront API | Admin API / MCP | Webhooks | Schedulers & automations | Dashboard |
|---|---|---|---|---|---|
| provisioning | `ENVIRONMENT_NOT_ACTIVE` | `ENVIRONMENT_NOT_ACTIVE` | — | — | Progress screen |
| active | ✔ (unless kill switch) | ✔ | ✔ | ✔ | ✔ |
| maintenance | `MAINTENANCE` 503 | `MAINTENANCE` except privileged dashboard users | paused | paused (catch up) | Banner; privileged users full access |
| suspended | `ENVIRONMENT_SUSPENDED` 503 | reads ✔, writes `ENVIRONMENT_SUSPENDED` except allow-list (F03 §13.1) | paused | paused | Banner + reason; "Resume" when reason = inactivity |
| pending_deletion | `ENVIRONMENT_NOT_ACTIVE` | reads ✔ for `org.environments:read` (export), writes ✗ | stopped | stopped | Restore screen |
| deleting / deleted | `NOT_FOUND` | `NOT_FOUND` | — | — | Tombstone row in env list for 30 d |
| failed | `ENVIRONMENT_NOT_ACTIVE` | `ENVIRONMENT_NOT_ACTIVE` | — | — | Error + Retry / Delete |

Resume from `inactivity` suspension: any member with `org.environments:write` clicks "Resume" (no billing check) — immediate. Precedence when multiple reasons apply: org-level status (gateway) overrides environment status; `status_reason` records the most severe (abuse > billing > org_deletion > store_deletion > inactivity > manual).

### 7.5 `environment_operation.status`

```mermaid
stateDiagram-v2
  [*] --> pending : created (run now)
  [*] --> scheduled : created with scheduled_for
  scheduled --> pending : scheduled_for reached
  scheduled --> canceled : environment_operation.cancel
  pending --> running : worker lease acquired
  running --> awaiting_input : promote_config preview ready
  awaiting_input --> running : promote_config.apply
  awaiting_input --> canceled : cancel / expires_at passed
  running --> succeeded
  running --> failed : non-recoverable error (no state change needed)
  running --> rolled_back : error after destructive step → restored from pre-operation snapshot
  running --> canceled : cancel (only clone/snapshot before commit step)
  succeeded --> [*]
  failed --> [*]
  rolled_back --> [*]
  canceled --> [*]
```

### 7.6 `environment_domain.status`

```mermaid
stateDiagram-v2
  [*] --> pending_verification : environment_domain.create
  pending_verification --> verifying : DNS check scheduled/run
  verifying --> pending_verification : records not found yet (backoff)
  verifying --> issuing_certificate : TXT + CNAME ok
  verifying --> failed : 7 d timeout / CAA forbids / hostname taken
  issuing_certificate --> active : certificate issued
  issuing_certificate --> failed : ACME failed 5 times
  failed --> verifying : environment_domain.retry
  active --> active : renewal ok
  active --> failed : CNAME broken ≥ 72 h
  active --> expired : certificate expired (renewal failing)
  expired --> issuing_certificate : DNS fixed / retry
  pending_verification --> removing : environment_domain.delete
  active --> removing : environment_domain.delete
  failed --> removing : environment_domain.delete
  expired --> removing : environment_domain.delete
  removing --> removed : edge config purged, cert revoked
  removed --> [*]
```

### 7.7 `audit_log_stream.status`

```mermaid
stateDiagram-v2
  [*] --> active : create (test delivery ok)
  active --> paused : pause
  paused --> active : resume
  active --> failing : 24 h of failed retries
  failing --> active : delivery succeeds
  failing --> disabled : 7 d failing
  disabled --> active : enable (test ok)
  active --> [*] : delete
  paused --> [*] : delete
  failing --> [*] : delete
  disabled --> [*] : delete
```

### 7.8 `environment_snapshot.status`
`creating → available → (expired | deleting → deleted)`; `creating → failed`. `final` snapshots expire at env purge + 7 d; `pre_operation` 7 d; `manual` 30 d; `automatic` per `backups.retention_days`. A snapshot referenced by a running restore cannot be deleted (`OPERATION_IN_PROGRESS`).

---

## 8. Algorithms & computations

### 8.1 Effective permission resolution

```pseudo
type ChannelScope = ALL | Set<channel_id>
type Grant = Map<permission_code, ChannelScope>

function effective_permissions(user_id, org_id, ctx = {store_id?, environment_id?}) -> Grant:
  key = (user_id, org_id, ctx.environment_id ?? ctx.store_id ?? 'org', authz_version(org_id))
  if cache.has(key): return cache.get(key)                    // TTL 60 s; authz_version bumped on member/role/assignment events

  member = organization_member(org_id, user_id)
  if member is null or member.status != 'active': return EMPTY
  env  = ctx.environment_id ? environment(ctx.environment_id) : null
  store_id = env?.store_id ?? ctx.store_id
  grant = {}

  for a in role_assignments(member.id) where a.expires_at is null or a.expires_at > now():
    if not covers(a, store_id, env): continue
    role = role(a.role_id)
    codes = expand_implied(role_permission_codes(role.id))     // closure over permission.implies
    if role.has_super_access and env_ctx_requested(ctx):
      codes ∪= all_environment_codes()                       // Owner/Admin: every env code everywhere
    for code in codes:
      if permission(code).scope == 'org':
        merge(grant, code, ALL)                               // org codes are never channel-restricted
        continue
      if env is null and ctx.store_id is null:
        merge(grant, code, ALL); continue                     // org-wide view (e.g. listing envs): env codes "potentially held"
      scope = (a.channel_ids is null) ? ALL : Set(a.channel_ids)
      merge(grant, code, scope)

  grant = drop_codes_without_entitlement(grant, entitlements(org_id))   // permission.requires_entitlement
  cache.put(key, grant)
  return grant

function covers(a, store_id, env) -> bool:
  switch a.scope_type:
    'organization': ok = true
    'store':        ok = (store_id == a.store_id)
    'environment':  ok = (env != null and env.id == a.environment_id)
  if ok and a.environment_types is not null and env != null:
    ok = env.type ∈ a.environment_types
  if ok and a.environment_types is not null and env == null:
    ok = true            // store/org overview: assignment may apply to some env; per-env checks still run later
  return ok

function merge(grant, code, scope):
  prev = grant.get(code)
  if prev is null: grant[code] = scope
  elif prev == ALL or scope == ALL: grant[code] = ALL
  else: grant[code] = prev ∪ scope
```

Notes:
- **Union semantics**: permissions are only additive; there are no deny rules. The widest channel scope wins for a code (an unrestricted assignment of a role that has `orders:read` overrides a channel-restricted one).
- **Impersonation** (F01 support session): `effective = mask(super_access_codes, BR-F01-66)`, computed by F01 and passed as an override; F02 applies scope limits `grant.store_ids`, `environment_types`.
- **API keys / PATs / OAuth / apps** (F04): `effective(principal) = declared_codes ∩ effective_permissions(owner_user)` for user-bound tokens; org keys: declared codes (validated at creation against creator per §8.4); env restricted keys: declared codes with optional channel scope. F04 calls `authorize()` with the computed Grant.
- **Visible stores / environments** (org dashboard & switchers): store visible iff user has `org.stores:read` or any assignment covering it; environment visible iff `org.environments:read` or any assignment covering it (`covers` with env). Owner/Admin see all.

### 8.2 Authorization check

```pseudo
function authorize(principal, op, input_or_resource, ctx) -> OK | Error:
  // 1. tenancy & status (F01 evaluate_org_access for dashboard users already ran; repeated here for keys)
  org = organization(ctx.org_id)
  if org.status == 'deleted': return NOT_FOUND
  if org.status == 'pending_deletion' and op not in PENDING_DELETION_ALLOWLIST: return ORG_PENDING_DELETION
  if ctx.environment_id:
     env = environment(ctx.environment_id)
     if env.status in ('deleting','deleted'): return NOT_FOUND
     if env.status in ('provisioning','failed','pending_deletion') and op.is_write: return ENVIRONMENT_NOT_ACTIVE
  // 2. permissions
  grant = principal.grant(ctx)                         // §8.1 or F04 derivation
  for code in op.required_codes:                       // declared by owning module, e.g. order.refund → [orders:refund]
     if code not in grant:
        audit.write(category='access', outcome='denied', …) (rate-limited)
        return op.is_read_by_id ? NOT_FOUND : PERMISSION_DENIED(details.missing = code)
  // 3. org / env status write masks (F03 §13.1 allow-lists)
  if op.is_write:
     if org.status == 'read_only'  and op not in READ_ONLY_ALLOWLIST: return ORG_READ_ONLY
     if org.status == 'suspended'  and op not in SUSPENDED_ALLOWLIST: return ORG_SUSPENDED
     if env?.status == 'suspended' and op not in SUSPENDED_ALLOWLIST: return ENVIRONMENT_SUSPENDED
  // 4. channel restriction
  for code in op.required_codes where permission(code).is_channel_scoped:
     scope = grant[code]
     if scope == ALL: continue
     if op.requires_unrestricted_channels: return PERMISSION_DENIED(details.reason='channel_restricted')
     chans = op.channels_of(input_or_resource)          // module-provided extractor; may be multiple
     if op.is_write and not chans ⊆ scope: return PERMISSION_DENIED(details.reason='channel_restricted')
     if op.is_read_by_id and chans ∩ scope == ∅: return NOT_FOUND
  // 5. step-up (F01 §8.13) for ops marked [step-up]
  if op.step_up and not step_up_satisfied(principal): return STEP_UP_REQUIRED
  return OK
```

`PENDING_DELETION_ALLOWLIST` = `organization.cancel_deletion`, `organization.get`, `audit_log.*` reads/exports, F03 billing reads & invoice payment, F23 export ops, `member.list`.

### 8.3 Channel-restricted data filtering (contract for all modules)

Each module declares for each channel-scoped resource a **channel predicate** and a **channel extractor**. List operations append the predicate with the caller's allowed set; detail reads use the extractor (§8.2 step 4).

```pseudo
function list_query(resource, filters, principal, ctx):
  q = base_query(resource, ctx.environment_id, filters)
  scope = principal.grant(ctx)[resource.read_code]
  if scope != ALL:
     q = q.where(resource.channel_predicate(scope))      // e.g. "sales_order.channel_id = ANY(:allowed)"
  return q

// Aggregates (analytics, counts, dashboards) MUST apply the same predicate before aggregation.
// Search indexes store channel_ids per document; queries add filter channel_ids ∩ allowed ≠ ∅.
// Webhook payloads and exports run with the principal's grant (export of orders by restricted staff = only their channels).
```

| Resource (owner) | Predicate (allowed set `A`) | Write rule |
|---|---|---|
| `sales_order`, `order_*` children, draft orders (F18) | `channel_id ∈ A` | create/edit only in `A` |
| `order_return`, `order_refund` (F18) | via order `channel_id ∈ A` | same |
| `checkout` (+lines) (F15) | `channel_id ∈ A` | same |
| `payment_transaction` (F16) | channel of linked checkout/order ∈ `A` | capture/refund only in `A` |
| `product_channel_listing`, `variant_channel_listing` (F07) | `channel_id ∈ A` (products themselves visible to all with `products:read`) | listing writes only in `A`; product-level fields editable (not channel-scoped) |
| `collection_channel_listing` (F08) | `channel_id ∈ A` | same |
| `promotion` (F13) | ∃ `promotion_rule_channel.channel_id ∈ A` | edit only if all its channels ⊆ `A` |
| `voucher` (F13) | ∃ `voucher_channel_listing.channel_id ∈ A` | edit only if all ⊆ `A` |
| `price_list` (F12) | `channel_id ∈ A` | same |
| `shipping_method_channel_listing` (F17) | `channel_id ∈ A` | same; zones visible to all with `shipping:read` |
| `customer` (F14) | has order/checkout in `A` or `signup_channel_id ∈ A` (F14) | write allowed if visible |
| `channel` (F05) | `id ∈ A` | create/delete/currency/countries require unrestricted (BR-F05-18) |
| `loyalty_program`, `recommendation_placement`, `notification_setting`, `search_settings` | channel ∈ `A` (module-defined) | |
| Analytics rollups (F22) | `channel_id ∈ A` | — |
| Gift cards, store credit, warehouses, stock, assets, catalog schema | **not channel-scoped** (visible per permission) | — |

### 8.4 Privilege-escalation check

```pseudo
function can_grant(actor_user, assignment a) -> OK | PRIVILEGE_ESCALATION | PERMISSION_DENIED:
  role = role(a.role_id)
  if role.key == 'owner' and not is_owner(actor_user, org): return PRIVILEGE_ESCALATION
  if role.has_super_access and not (is_owner or is_admin(actor_user)): return PRIVILEGE_ESCALATION
  needed = expand_implied(role_permission_codes(role.id)) ∪ (role.has_super_access ? all_environment_codes() : ∅)
  for each target context T covered by a:                       // enumerate concretely:
      // organization scope ⇒ every non-deleted environment of the org (filtered by environment_types) + 'org'
      // store scope ⇒ every env of the store (filtered) ; environment scope ⇒ that env
      g = effective_permissions(actor_user, org, T)
      for code in needed:
         if code not in g: return PRIVILEGE_ESCALATION(details.missing_codes += code, details.context = T)
         if permission(code).is_channel_scoped and g[code] != ALL:
            if a.channel_ids is null or not Set(a.channel_ids) ⊆ g[code]:
               return PRIVILEGE_ESCALATION(details.reason = 'channel_scope')
  // future environments: org/store-scoped assignment also covers environments created later.
  // Rule: to grant at organization (store) scope the actor must hold the codes via an assignment of
  // equal-or-wider scope (organization / same store) with environment_types ⊇ a.environment_types.
  if not holds_via_scope(actor_user, needed, a.scope_type, a.store_id, a.environment_types):
      return PRIVILEGE_ESCALATION(details.reason = 'scope')
  return OK

function can_save_role(actor_user, role_codes) -> OK | PRIVILEGE_ESCALATION:
  // custom role definitions: actor must hold every code unrestricted at organization scope
  for code in expand_implied(role_codes):
     if not holds_via_scope(actor_user, {code}, 'organization', null, null) : return PRIVILEGE_ESCALATION
  return OK
```
`org.members:write` (assign) / `org.members:invite` (invite) / `org.roles:write` (role edit) are required **in addition** to the escalation check.

### 8.5 Invitation acceptance

```pseudo
function accept_invitation(token, session):
  inv = invitation where token_hash = sha256(token)
  if inv is null: return TOKEN_INVALID
  if inv.status != 'pending': return INVITATION_NOT_PENDING(details.status = inv.status)
  if inv.expires_at < now(): mark expired; return INVITATION_EXPIRED
  user = session.user
  if lower(user.email) != lower(inv.email) or user.email_verified_at is null: return INVITATION_EMAIL_MISMATCH
  org = organization(inv.organization_id)
  if org.status in ('pending_deletion','deleted','suspended'): return ORG_NOT_ACCEPTING(details.status)
  if domain(inv.email) not allowed by org.allowed_email_domains: return EMAIL_DOMAIN_NOT_ALLOWED
  conn = F01.enforced_connection_for(org, user.email)
  if conn and session.sso_connection_id != conn.id: return SSO_REQUIRED(details.connection_id = conn.id, details.redirect = sso_start_url)
  existing = organization_member(org, user)
  if existing: inv.status = 'revoked' (reason already_member); return ALREADY_MEMBER
  tx:
    member = insert organization_member(source='invitation', invitation_id=inv.id, invited_by_user_id=inv.invited_by_user_id)
    dropped = []
    for item in inv.assignments:
       if not still_valid(item): dropped.append(item); continue
       insert role_assignment(item, source='invitation', source_ref=inv.id, granted_by_user_id=inv.invited_by_user_id)
    if not has_org_level_role(member): insert role_assignment(role=Member, scope=organization, source='system')
    inv.status='accepted'; inv.accepted_at=now(); inv.accepted_user_id=user.id; inv.member_id=member.id
    emit member.joined, invitation.accepted; audit
  if dropped: email inviter "Some access could not be granted" (list)
  return { member, dropped }
```
Seat check is **not** repeated on accept (the invitation already reserved the seat).

### 8.6 Environment data providers, clone & reset

Every module that owns environment-scoped tables registers one provider per entity group:

```pseudo
interface EnvironmentDataProvider {
  module: 'F07'
  entity_types: ['product', 'product_variant', 'product_channel_listing', …]
  scope_group: 'configuration' | 'catalog' | 'inventory' | 'discounts' | 'customers' | 'orders' | 'never'
  depends_on: ['F06.attributes', 'F08.categories', 'F05.channels', …]          // provider keys
  secret_fields: { payment_gateway_config: ['credentials_secret_ref'] }
  disable_on_clone: { webhook_endpoint: { is_active: false } }
  pii_fields: { customer: ['email','first_name','last_name','phone','birth_date', …] }   // for anonymization
  seed(env)                                                       // defaults at provisioning / full reset
  export(env, scope_params, snapshot_ts) -> RowStream            // consistent read
  import(target_env, rows, id_map, options) -> ImportReport      // remaps every FK via id_map; returns new ids
  reset(env, mode)                                               // deletes rows for reset modes it participates in
  purge(env)                                                     // hard delete everything (deletion)
  // promotion (configuration providers only)
  natural_key(row) -> text
  diff(source_rows, target_rows, links) -> DiffItem[]
  apply(item, target_env, id_map) -> applied_id
}
```

#### 8.6.1 Clone

```pseudo
function clone(op):
  p = op.params; src = op.source_environment_id; dst = op.environment_id     // dst created in 'provisioning'
  validate_scopes(p)                    // catalog required by inventory/discounts; orders requires customers; cross-region rules
  providers = registry.filter(scope_group ∈ p.scopes).toposort(depends_on)
  provision_empty(dst)                  // schemas/partitions/indexes/search index in dst region (no seed for groups being cloned)
  for prov in registry where prov.scope_group not in p.scopes and prov.scope_group != 'never':
      prov.seed(dst)                    // e.g. no catalog cloned → nothing seeded for catalog; config always cloned
  ts = consistent_snapshot_point(src)
  id_map = IdMap()                      // (entity_type, src_id) → dst_id (new UUIDv7)
  for prov in providers:
      step_start(op, prov.key)
      for batch in prov.export(src, p, ts).batches(1000):
          batch = strip_secrets(batch, prov.secret_fields, op.warnings)
          batch = apply_disable_on_clone(batch, prov.disable_on_clone, op.warnings)
          if prov.scope_group in ('customers','orders') and p[prov.scope_group].anonymize:
              batch = anonymize(batch, prov.pii_fields, seed = dst.id)            // §8.6.3
          report = prov.import(dst, batch, id_map, {mode:'clone'})
          progress(op, report)
      step_done(op, prov.key)
  if 'catalog' in p.scopes and p.include_media_files: F09.copy_on_write_objects(src, dst, id_map)   // storage refs, no byte copy
  write_entity_links(src, dst, id_map, promotable_types_only=true, origin='clone')
  rebuild_derived(dst)                  // search index (F22), collection materialization (F08), rating summaries (F14), price caches (F07)
  dst.status='active'; dst.cloned_from_environment_id=src
  emit environment.cloned, environment.status_changed
```
Failure handling: on any error the destination environment is marked `failed` (no partial env is ever `active`); user may retry (resumes from last completed provider step, idempotent via id_map persisted in op `result.id_map_ref`) or delete it.

#### 8.6.2 Reset

```pseudo
function reset(op):
  env = op.environment
  require not (env.type == 'production' and env.has_live_transactions)            // LIVE_DATA_PROTECTED
  snap = take_snapshot(env, kind='pre_operation'); op.pre_operation_snapshot_id = snap.id
  set_status(env, 'maintenance', reason='platform_operation')
  try:
    for prov in registry.toposort(reverse=true):          // dependants first
        prov.reset(env, op.params.mode)
    if op.params.mode in ('full','sample_data'):
        for prov in registry.toposort(): prov.seed(env)
    if op.params.mode == 'sample_data': F23.import_sample_dataset(env, op.params.sample_dataset)
    reset_sequences(env, op.params.mode)                   // order numbers etc. per module
    rebuild_derived(env)
    restore_status(env); emit environment.reset
  except e:
    restore_from_snapshot(env, snap); op.status='rolled_back'; restore_status(env); raise
```

#### 8.6.3 Anonymization (clone of customers/orders)

| Field class | Rule (deterministic per destination env so relations stay consistent) |
|---|---|
| email | `u_<hmac(dst.id, email)[0:12]>@example.invalid` |
| names | Faker locale of country, seeded by hmac(dst.id, customer_id) |
| phone | `+000` + 9 digits from hmac |
| street_address_1/2, company, vat_id | Faker; postal_code/city/country kept (shipping & tax still testable) |
| birth_date | year kept, month/day → 01-01 |
| IP addresses, user agents, notes, metadata keys matching `/(email|phone|name|address)/i` | removed |
| payment `psp_reference`, card last4/brand | null / `0000` / brand kept |
| marketing consents | all set to `unsubscribed` (non-production never mails real people anyway) |

### 8.7 Configuration promotion diff

Promotable entity types, groups, natural keys and dependencies:

| Group (`group_key`) | Entity type (owner) | Natural key | Depends on |
|---|---|---|---|
| `store_settings` | `store_settings` (F05) singleton | `store_settings` | — |
| `store_settings` | `environment_locale` (F05) | locale | — |
| `channels` | `channel` (F05) + countries/locales + channel settings (F10 `channel_inventory_settings`, F12 `channel_tax_config`, F15 `channel_checkout_settings`, F16 `channel_payment_settings`, F18 `channel_order_settings`) as children | `channel.slug` | locales, warehouses, tax |
| `taxes` | `tax_class`, `tax_class_country_rate`, `tax_configuration` (F12) | tax_class.name; rate: class+country+subdivision | — |
| `catalog_schema` | `attribute_group`, `attribute` (+`attribute_value` children for choice inputs), `product_type` (+ attribute assignments) (F06), `page_type` (F21) | attribute.slug; value.slug; product_type.slug; page_type.slug | attribute ← product_type |
| `inventory_config` | `warehouse` (config fields only), `channel_warehouse`, `inventory_adjustment_reason` (F10) | warehouse.slug (or external_reference) | channels |
| `shipping` | `shipping_zone` (+countries, warehouses, channels), `shipping_method` (+listings, tiers, postal rules), `shipping_package` (F17) | zone.name; method: zone.name + `/` + method.name | channels, warehouses, tax |
| `payments` | `payment_gateway_config` (non-secret fields), `channel_payment_method` (F16) | provider + name | channels |
| `customers_config` | `customer_group` definitions (rule-based) (F14), `customer_type` + `customer_type_attribute` (F14) with their `customer_type` attributes and choice values (F06) (03 C-20), `customer_attribute_definition`, `subscription_topic` (F19) | slug / key | — |
| `messaging` | `message_template` (new version), `notification_setting`, `frequency_cap_policy`, `sender_identity` (unverified if new) (F19) | template.key / event type / channel+window | sender identities |
| `automation` | `segment` (dynamic definitions), `journey` (as draft version) (F19) | slug | templates, segments, topics |
| `loyalty` | `loyalty_program`, `loyalty_tier`, `loyalty_earn_rule`, `loyalty_reward`, `referral_program` (F20) | slug/key | channels |
| `merchandising` | `relation_rule`, `recommendation_placement` (F11) | key | channels |
| `content_structure` | `menu` (+items whose links target promotable/linked entities; links to catalog resolved by natural key slug, unresolved → item skipped with warning) (F21), `seo_settings` | menu.slug | page types |
| `search` | `search_settings`, `search_synonym`, `search_redirect`, `search_merchandising_rule` (F22) | channel slug / set key / query | channels |
| `returns` | `return_reason` (F18) | code | — |
| `developer` | `webhook_endpoint` (+subscriptions; secrets regenerated) (F04), `image_transform_preset` (F09), `import_mapping_template` (F23) | webhook name; preset key | — |
| `integrations` | `integration_connection` (settings only; credentials required) (F24) | definition key + name | — |

```pseudo
function preview(op):
  src, dst = op.source_environment_id, op.environment_id
  items = []; seq = 0
  for prov in registry.promotable().toposort():
     S = prov.export(src, {promotion:true}); T = prov.export(dst, {promotion:true})
     links = entity_links(src, dst, prov.entity_types)
     for s in S:
        t = links.target_of(s) ?? T.find(natural_key == prov.natural_key(s))
        if t is null: items += create(s)
        else:
           d = field_diff(normalize(s), normalize(t), ignore = ids, timestamps, version, secrets, counters, *_cache)
           if d.empty: continue
           if links.has(s,t) and t.updated_at > link_or_last_promotion_time(s,t) and t_changed_fields ∩ d.fields ≠ ∅:
              items += conflict(s, t, d, reason='target_modified_since_link')
           else items += update(s, t, d)
     if op.params.include_deletions:
        for t in T where not matched: items += delete(t)          // is_selected = false by default
     for item in items_from_prov: item.depends_on = seqs_of(dependencies(item)); item.seq = ++seq
  if count(items) > 20000: fail(op, 'TOO_MANY_CHANGES')
  persist(config_promotion_item, items); op.status = 'awaiting_input'; op.expires_at = now + 24h
  op.result = summary_by_group_and_change_type(items)
```
`normalize` maps every FK to the **natural key** of the referenced entity (so `product_type.attribute_ids` compare as slugs), sorts unordered arrays, and drops fields marked `promotion_ignored` by the provider (e.g. `channel.default_country` may be included; `warehouse.address` included; computed fields excluded).

Apply:
```pseudo
function apply(op, selection):
  items = select(op.items, selection) ∪ required_dependencies(selection)     // auto-include deps
  require_step_up_if(op.environment.type == 'production')
  snap = take_snapshot(dst, 'pre_operation'); op.pre_operation_snapshot_id = snap.id
  set_status(dst, 'maintenance', reason='platform_operation')               // seconds; storefront 503 with Retry-After 30
  id_map = links_as_id_map(src, dst)
  for item in items ordered by seq:
     if any dep failed/skipped: item.apply_status='skipped'; continue
     if item.target_entity_id and current_version(item.target) != item.target_version_at_preview:
        item.apply_status='failed'; item.apply_error='CONFLICT'; continue
     try: new_id = provider(item).apply(item, dst, id_map); link(src_id, new_id, 'promotion'); item.apply_status='applied'
     except e: item.apply_status='failed'; item.apply_error=e.code
  restore_status(dst)
  op.status = 'succeeded'; op.result.counts = …
  emit environment.config_promotion.completed (data: counts, failed items)
```
Maintenance during apply is skipped when all selected items belong to groups flagged `hot_applicable` (taxes, messaging, automation, search, developer, returns) — status stays `active`; the snapshot is still taken.

### 8.8 Environment provisioning

```pseudo
function provision(op):
  env = op.environment
  cell = scheduler.pick_cell(env.region_code)                 // capacity-aware
  env.data_plane_cell = cell
  steps: allocate_tenant(cell, env.id)                         // RLS tenant registration, partitions for partitioned tables
         create_search_index(env) ; create_object_storage_prefix(env) ; create_kms_key_alias(org)
         if op.params.source == 'snapshot': restore_snapshot_into(env, snapshot)
         elif op.params.source == 'clone': clone(op)
         else: for prov in registry.toposort(): prov.seed(env)
                if op.params.sample_dataset: F23.import_sample_dataset(env, …)
         register_gateway_routes(env)                          // {slug}.{region}.api host, MCP endpoint (F04)
  retries: each step idempotent, 3 attempts with backoff 10 s / 60 s / 300 s → failed
  env.status = 'active'; env.provisioned_at = now
  emit environment.created (already at request), environment.status_changed(provisioning→active)
  notify requester (in-app + email if op > 2 min)
```
Targets: empty env provisioning p95 < 60 s; clone of 10 k products + 50 k variants + 20 k assets p95 < 15 min.

### 8.9 Deletion sweepers

```pseudo
every 5 min:
  for env in environment where status='pending_deletion' and scheduled_deletion_at <= now():
      env.status='deleting'; enqueue purge(env)
  for org in organization where status='pending_deletion' and scheduled_deletion_at <= now():
      for env in org.environments where status not in ('deleting','deleted'): env.status='deleting'; enqueue purge(env)
      enqueue purge_org(org) after all env purges complete
function purge(env):
  F04.revoke_all_keys(env); remove_gateway_routes(env); domains → removing
  for prov in registry.toposort(reverse=true): prov.purge(env)     // batched hard deletes, partition drops
  F09.delete_objects(env) (excluding objects referenced by available snapshots of other envs)
  drop search index, caches, KMS alias (org key kept)
  env.status='deleted'; env.deleted_at=now; emit environment.deleted
  if store has no non-deleted envs and store.status='pending_deletion': store.status='deleted'
```
Purge is region-local; progress tracked as op `purge`. Final snapshot (if any) expires at purge + 7 d.

### 8.10 Upgrade scheduler

```pseudo
hourly:
  for env in environment where status='active':
     rel_patch = latest_available(env.platform_version.major.minor, kind='patch')
     if rel_patch and (rel_patch.is_security_release and released ≥ 0 h and (in_window(env) or released_at + 72h <= now)):
        schedule(env, rel_patch, 'now')
     elif rel_patch and in_window(env): schedule(env, rel_patch, 'now')
     if env.type != 'production' and env.auto_upgrade_minor:
        rel_minor = latest_available_minor(env, channel=env.release_channel, older_than=7d, kind='minor')
        if rel_minor and in_window(env): schedule(env, rel_minor, 'now')
     if eol(env.platform_version) and now >= eol_at: schedule(env, lowest_supported(), next_window(env))
function in_window(env): now ∈ [next occurrence of env.maintenance_window, + duration]
function schedule(env, rel, when): create environment_operation(type='upgrade', status='scheduled'|'pending', params{from,to,window})
     — skipped if another mutating op is pending/running (retried next hour)
```

### 8.11 Domain verification & certificate lifecycle

```pseudo
backoff schedule for checks while pending_verification: 1 min, 2, 5, 10, 30 min, then hourly up to 7 days
function check_domain(d):
  d.status = 'verifying'
  txt  = dns.resolve_txt('_platform-verify.' + d.hostname)     // via 2 independent public resolvers; both must agree
  cname = dns.resolve_cname(d.hostname); a = dns.resolve_a_aaaa(d.hostname)
  caa  = dns.resolve_caa_climbing(d.hostname)
  d.dns_observed = {txt, cname, a, caa, checked_at: now}
  if d.verification_token not in txt: return retry(d, 'DNS_TXT_MISSING')
  if not (cname == d.dns_target or (d.kind != 'api' and a ⊆ EDGE_IPS)): return retry(d, cname ? 'DNS_CNAME_WRONG_TARGET' : 'DNS_CNAME_MISSING')
  if caa and not caa_allows(caa, PLATFORM_CA): return fail(d, 'CAA_FORBIDS_ISSUER')
  if hostname_active_elsewhere(d.hostname, other_org): return fail(d, 'HOSTNAME_TAKEN')
  d.verified_at = now; d.status = 'issuing_certificate'
  cert = acme.issue(d.hostname)          // TLS-ALPN-01 at edge; up to 5 attempts with backoff; ACME rate-limit → retry after hint
  store cert key in secret store; d.certificate_status='issued'; expires_at = cert.not_after
  edge.bind(d.hostname, env, kind); d.status='active'; emit environment.domain.verified
daily: renew where certificate_expires_at - now <= 30 d ; re-verify CNAME for active domains (BR-F02-83)
```

### 8.12 Audit write & diff builder

```pseudo
function audit.write(ctx, op, resource, before?, after?, extras):
  entry.id = uuidv7(); entry.occurred_at = now()
  entry.{organization_id, store_id, environment_id} = ctx tenancy
  entry.category = extras.category ?? 'mutation'
  entry.operation = op.name; entry.action = op.audit_action      // declared by module (create/update/delete/execute…)
  entry.resource_type/id/display = resource
  entry.actor_* = ctx.actor; entry.impersonator_user_id/support_access_grant_id = ctx.impersonation
  entry.{session_id, api_key_id, personal_access_token_id, app_id, oauth_client_id, mcp_session_id, ip, user_agent, geo_country, request_id} = ctx.request
  entry.channel_id = resource.channel_id ?? null
  entry.changes = build_diff(before, after, schema(resource_type))
  entry.hash_prev = chain_head(org, region); entry.hash = sha256(canonical_json(entry) ∥ entry.hash_prev)
  // the chain head is locked and the row inserted as the last step before commit, so two mutations
  // of one organization do not wait for each other (or deadlock) while they still work
  insert in the SAME transaction as the mutation (region of environment_id, or org home region)
  update last_admin_activity_at (debounced, hourly)

function build_diff(before, after, schema) -> changes:
  changes = {}
  for field in union(keys(before), keys(after)):
     if field in schema.ignored (updated_at, version, *_cache, search vectors): continue
     b, a = before?[field], after?[field]
     if equal(b, a): continue
     if field in schema.secret_fields:          changes[field] = {"redacted": true, "changed": true}
     elif schema.type(field) == 'jsonb':         changes[field] = {"patch": json_patch(b ?? {}, a ?? {})}      // RFC 6902
     elif schema.type(field) in ('uuid[]','text[]') : changes[field] = {"added": a − b, "removed": b − a}      // ids as prefixed public ids
     elif schema.type(field) == 'rich_text':     changes[field] = {"old_hash": h(b), "new_hash": h(a), "old_excerpt": excerpt(b,200), "new_excerpt": excerpt(a,200)}
     else:                                       changes[field] = {"old": truncate(b, 2KB), "new": truncate(a, 2KB)}
  children (e.g. order lines, role permissions): changes["<relation>"] = {"added": [...ids], "removed": [...ids], "updated": {id: {field diff}}}
  if size(changes) > 64 KB: keep top-level keys, replace large values with {"truncated": true, "sha256": …}
  return changes (null for create → store full 'after' snapshot as {"created": {...}} limited 64 KB; delete → {"deleted": {...}})
```

Example entry (API representation):
```json
{
  "id": "aud_2b8Xk…",
  "occurred_at": "2026-12-02T10:15:03.120Z",
  "organization_id": "org_4Fh…", "store_id": "str_9aa…", "environment_id": "env_7Qp…",
  "category": "mutation", "operation": "variant_channel_listing.update", "action": "update",
  "resource": { "type": "product_variant", "id": "var_1Zx…", "display": "Linen Shirt / M / White (SKU LS-M-WHT)" },
  "parent_resource": { "type": "product", "id": "prd_5Lm…" },
  "outcome": "success",
  "actor": { "type": "user", "id": "usr_8Ty…", "display": "anna@acme.com" },
  "via": { "session_id": "ses_…", "api_key_id": null, "app_id": null, "mcp_session_id": "mcs_3Kd…" },
  "impersonation": null,
  "channel_id": "chn_PL…",
  "ip": "203.0.113.7", "user_agent": "Mozilla/5.0 …", "geo_country": "PL",
  "request_id": "req_01HX…",
  "changes": {
    "price_amount": { "old": "199.0000", "new": "179.0000" },
    "compare_at_amount": { "old": null, "new": "199.0000" },
    "metadata": { "patch": [ { "op": "add", "path": "/campaign", "value": "xmas" } ] }
  },
  "context": {}
}
```

### 8.13 Audit stream delivery

```pseudo
worker per (stream, region), loop every ≤ 30 s:
  batch = audit_log_entry where org = stream.org and region = R and (occurred_at,id) > cursor_by_region[R]
          and matches(stream.filter) order by occurred_at, id limit 500 (≤ 1 MB)
  if empty: sleep; continue
  payload = format(batch, stream.format)                 // jsonl: one entry per line (API representation); ocsf: mapped classes
  deliver:
    https: POST url, body gzip, headers: X-Platform-Signature: t=<ts>,v1=hmac_sha256(secret, ts + "." + body), X-Platform-Stream-Id, Content-Type: application/x-ndjson; 2xx = ok; timeout 10 s
    s3/gcs/azure: PUT object  {prefix}{yyyy}/{mm}/{dd}/{hh}/{region}-{first_id}-{last_id}.jsonl.gz
    datadog: POST logs intake (≤ 1000 entries, ≤ 5 MB); splunk_hec: POST /services/collector/event batch
  on success: cursor_by_region[R] = last; last_delivered_at = now; consecutive_failures = 0; status active
  on failure: consecutive_failures++; backoff = min(2^n * 5 s, 15 min); if failing for ≥ 24 h: status = 'failing', notify;
              if failing ≥ 7 d: status = 'disabled'
```

### 8.14 Seat & count checks (calls into F03)

```pseudo
before invitation.create(n):        F03.entitlements.check(org, 'staff_seats.max', n)
before member.reactivate / provision: F03.entitlements.check(org, 'staff_seats.max', 1)
before store.create:                F03.entitlements.check(org, 'stores.max', 1)
before environment.create/clone:    F03.entitlements.check(org, 'environments.non_production_per_store.max', 1, scope{store_id})
before environment_domain.create:   F03.entitlements.check(org, 'custom_domains.max', 1)
before role.create (custom):        F03.entitlements.check(org, 'custom_roles.max', 1)  (+ custom_roles.enabled)
count providers registered by F02:  stores (non-deleted), non-production envs per store (status ∉ {deleted}), seats (BR-F02-24),
                                    custom roles, custom domains (status ≠ removed)
all checks take pg_advisory_xact_lock(hash(org_id, key)) to avoid races (F03 contract)
```

---

## 9. API

All operations are Admin API operations (01 §11) on the **organization surface** (no `environment_id` context, except where noted) and are exposed as MCP tools (`organization_get`, `environment_clone`, …) for user-bound MCP sessions and org API keys. `[step-up]` = BR-F01-50 applies. `[destructive]` = MCP `destructiveHint`. All writes accept `expected_version` and `Idempotency-Key`. All mutations write audit entries (§8.12). Common errors not repeated: `NOT_FOUND`, `INVALID`, `REQUIRED`, `PERMISSION_DENIED`, `CONFLICT`, `RATE_LIMITED`, `ORG_READ_ONLY`, `ORG_SUSPENDED`, `ORG_PENDING_DELETION`.

### 9.1 Organizations

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `organization.list_mine` | `first`, `after` | `[{organization, membership_status, org_role, stores_count, pending_invitation?}]` incl. pending invitations for user's email | authenticated user | — | — |
| `organization.create` | `name`, `slug?`, `default_region_code`, `primary_email?` (default user email), `website_url?`, `company_size?`, `industry?` | Organization | authenticated user, verified email | `organization.created` | `ORG_LIMIT_REACHED`, `UNIQUE` (slug), `REGION_NOT_AVAILABLE` |
| `organization.get` | `id` or `slug` | Organization (+ `effective_entitlements` summary, `owner_count`, `my_permissions`) | member | — | |
| `organization.update` | `id`, `name?`, `slug?`, `logo_upload_id?` / `remove_logo?`, `primary_email?`, `default_region_code?`, `website_url?`, `company_size?`, `industry?` | Organization | `org.settings:write` | `organization.updated` (changes) | `UNIQUE`, `SLUG_CHANGE_TOO_SOON` |
| `organization.update_security_policy` [step-up] | `id`, `mfa_required?`, `mfa_grace_period_days?`, `mfa_allowed_methods?`, `session_idle_timeout_minutes?` (null = default), `session_absolute_lifetime_hours?`, `ip_allowlist?`, `allowed_email_domains?`, `support_access_enabled?` | Organization + `impact: { members_without_mfa: 4, members_outside_domains: 1 }` | `org.settings:manage_security` | `organization.updated` | `FEATURE_NOT_IN_PLAN`, `INVALID` (lock-out, BR-F02-05) |
| `organization.preview_security_policy` | same as above | `impact` (counts + member list ≤ 100) without saving | `org.settings:manage_security` | — | |
| `organization.transfer_ownership` [step-up] | `id`, `target_member_id`, `demote_self_to_role_id?` | `{ pending_until }` | `org.ownership:transfer` (Owner) | `organization.ownership_transfer_requested` | `INVALID` (target not active/verified/MFA), `CONFLICT` (pending exists) |
| `organization.accept_ownership` | `token` | Organization | target user (session) | `organization.ownership_transferred` | `TOKEN_INVALID`, `TOKEN_EXPIRED` |
| `organization.cancel_ownership_transfer` | `id` | Organization | requester or any Owner | — | |
| `organization.get_ownership_transfer` | `id` | `{ transfer: { target_member_id, requested_by_user_id, demote_to_role_id, expires_at } \| null }` | `org.settings:read` | — | |
| `organization.delete` [step-up][destructive] | `id`, `confirm_slug`, `reason?` | Organization (`pending_deletion`, `scheduled_deletion_at`) | `org.settings:delete` (Owner) | `organization.deletion_scheduled` | `INVALID` (confirm mismatch) |
| `organization.cancel_deletion` [step-up] | `id` | Organization | Owner | `organization.deletion_canceled` | `STATE_TRANSITION` |
| `organization.owner_count` (internal) | `id` | `int` | internal (F01) | — | |
| `organization.set_status` (internal) | `id`, `status`, `reason` | Organization | platform / F03 | `organization.status_changed` | `STATE_TRANSITION` |
| `organization.schedule_deletion` (internal) | `id`, `reason`, `grace_days ≥ 14` | Organization | platform / F03 | `organization.deletion_scheduled` | |

### 9.2 Members & invitations

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `member.list` | `organization_id`, filter `{status[], role_ids[], store_id?, environment_id?, source[], has_mfa?, last_active_before?, outside_allowed_domains?}`, `search` (name/email), sort `name\|email\|joined_at\|last_active_at`, pagination | `[Member {id, user {id, email, full_name, avatar_url, has_mfa, sso_linked}, status, source, org_role, store_access[], last_active_at, joined_at}]` | `org.members:read` (members without it: only themselves) | — | |
| `member.get` | `id` | Member + `assignments[]` + `effective_summary` | `org.members:read` or self | — | |
| `member.update_roles` [step-up when BR-F02-39] | `id`, `assignments[]` (§5.3.1, replaces all `manual`/`invitation`/`system` assignments; `scim`/`jit` untouched) | Member | `org.members:write` + §8.4 | `member.role_changed` | `PRIVILEGE_ESCALATION`, `SELF_DEMOTION`, `LAST_OWNER`, `FEATURE_NOT_IN_PLAN` (channel restriction), `INVALID` |
| `member.add_assignment` | `member_id`, assignment | RoleAssignment | `org.members:write` + §8.4 | `member.role_changed` | same |
| `member.remove_assignment` | `assignment_id` | — | `org.members:write` (or self for own store-level assignment) | `member.role_changed` | `LAST_OWNER`, `SELF_DEMOTION`, `INVALID` (only org role; SCIM/JIT-managed) |
| `member.suspend` | `id`, `reason?` | Member | `org.members:write` | `member.suspended` | `LAST_OWNER`, `SELF_DEMOTION` |
| `member.reactivate` | `id` | Member | `org.members:write` | `member.reactivated` | `PLAN_LIMIT_EXCEEDED` |
| `member.remove` [step-up if target Owner/Admin][destructive] | `id` | — | `org.members:remove` | `member.removed` | `LAST_OWNER`, `SELF_DEMOTION` |
| `member.leave` | `organization_id` | — | self | `member.removed` (reason left) | `LAST_OWNER` |
| `member.update_profile` | `id`, `title?`, `note?` | Member | self (title) / `org.members:write` (note) | — | |
| `member.reset_mfa` [step-up] | `id` | — | Owner | `member.mfa_reset` | `CONFLICT` (BR-F02-28) |
| `member.provision` (internal) | `organization_id`, `user_id`, `source`, `assignments[]`, `source_ref?`, `scim_external_id?` | Member | internal (F01) | `member.joined` / `member.reactivated` | `PLAN_LIMIT_EXCEEDED`, `EMAIL_DOMAIN_NOT_ALLOWED` |
| `role_assignment.sync` (internal) | `member_id`, `source`, `source_ref?`, `desired[]` | diff summary | internal (F01) | `member.role_changed` | `INVALID` (Owner) |
| `invitation.create` | `organization_id`, `emails[]` (1–50), `assignments[]`, `message?` | `[Invitation]` + `skipped[] {email, code}` | `org.members:invite` + §8.4 | `invitation.created` each | `ALREADY_MEMBER`, `UNIQUE`, `EMAIL_DOMAIN_NOT_ALLOWED`, `PLAN_LIMIT_EXCEEDED`, `PRIVILEGE_ESCALATION`, `RATE_LIMITED` |
| `invitation.list` | `organization_id`, filter `{status[], invited_by?, email?}`, sort `created_at\|expires_at` | `[Invitation]` | `org.members:read` | — | |
| `invitation.update` | `id`, `assignments?`, `message?` | Invitation | `org.members:invite` + §8.4 | — | `STATE_TRANSITION` |
| `invitation.resend` | `id` | Invitation | `org.members:invite` | `invitation.resent` | `LIMIT_REACHED`, `RATE_LIMITED`, `STATE_TRANSITION` |
| `invitation.revoke` | `id` | Invitation | `org.members:invite` | `invitation.revoked` | `STATE_TRANSITION` |
| `invitation.preview` | `token` | `{ organization {name, logo}, inviter {name}, email_masked, assignments_summary, requires_sso, status, expires_at, user_exists }` | public (rate-limited 30/min/IP) | — | `TOKEN_INVALID` |
| `invitation.accept` | `token` | `{ member, dropped_assignments[] }` | session user | `invitation.accepted`, `member.joined` | `INVITATION_EXPIRED`, `INVITATION_NOT_PENDING`, `INVITATION_EMAIL_MISMATCH`, `SSO_REQUIRED`, `ALREADY_MEMBER`, `EMAIL_DOMAIN_NOT_ALLOWED`, `ORG_NOT_ACCEPTING` |
| `invitation.decline` | `token` | — | session user (email match) or public with token | `invitation.declined` | |

### 9.3 Roles & permissions

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `permission.list` | filter `{scope?, module?, group_key?}` | `[Permission]` (catalog incl. availability per org entitlements: `available: bool`, `requires_entitlement`) | any member | — | |
| `role.list` | `organization_id`, filter `{level?, is_system?}`, `search` | `[Role {…, permission_codes[], assignment_count}]` | `org.roles:read` (others: names only) | — | |
| `role.get` | `id` | Role + permissions + assignments page | `org.roles:read` | — | |
| `role.create` | `organization_id`, `level`, `name`, `description?`, `color?`, `permission_codes[]` | Role | `org.roles:write` + §8.4 `can_save_role` | `role.created` | `FEATURE_NOT_IN_PLAN`, `PLAN_LIMIT_EXCEEDED`, `PRIVILEGE_ESCALATION`, `UNIQUE`, `INVALID` |
| `role.duplicate` | `id`, `name` | Role (custom copy, incl. of system role) | `org.roles:write` + §8.4 | `role.created` | same |
| `role.update` [step-up if adding sensitive] | `id`, `name?`, `description?`, `color?`, `permission_codes?` (replace) | Role + `affected_members` count | `org.roles:write` + §8.4 | `role.updated` | `STATE_TRANSITION` (system role), `PRIVILEGE_ESCALATION`, `SELF_DEMOTION` |
| `role.delete` [destructive] | `id`, `reassign_to_role_id?` | — | `org.roles:write` | `role.deleted` | `DEPENDENCY`, `STATE_TRANSITION` (system) |
| `access.my_permissions` | `organization_id`, `store_id?`, `environment_id?` | `{ codes: [{code, channels: "all" \| [chn_…]}], super_access: bool, org_role, is_owner }` | self | — | |
| `access.check` | `organization_id`, `environment_id?`, `checks: [{code, channel_id?}]` (≤ 50) | `[{code, allowed, reason?}]` | self (MCP agents use before acting) | — | |
| `access.explain` | `member_id`, `environment_id`, `code` | `{ allowed, via: [{assignment_id, role, scope, channels}] }` | `org.members:read` + `org.roles:read` | — | |

### 9.4 Stores

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `store.list` | `organization_id`, filter `{status[]}`, `search` | `[Store {…, environments: [{id, name, type, status, region_code}]}]` (only visible stores §8.1) | member | — | |
| `store.get` | `id` | Store + environments | visible | — | |
| `store.create` | `organization_id`, `name`, `slug?`, `default_region_code?`, `description?`, `with_sandbox? = true`, `production_source? {sample_dataset?}` | Store + production env (+ sandbox) + `operation_ids[]` | `org.stores:write` | `store.created`, `environment.created` ×n | `PLAN_LIMIT_EXCEEDED`, `UNIQUE`, `REGION_NOT_AVAILABLE`, `FEATURE_NOT_IN_PLAN` |
| `store.update` | `id`, `name?`, `slug?`, `description?`, `logo_upload_id?`, `color?`, `default_region_code?`, `sort?` | Store | `org.stores:write` | `store.updated` | `UNIQUE` |
| `store.delete` [step-up][destructive] | `id`, `confirm_slug`, `acknowledge_live_data?` | Store (`pending_deletion`) | `org.stores:delete` + `org.environments:manage_production` | `store.deletion_scheduled`, `environment.deletion_scheduled` ×n | `INVALID`, `LIVE_DATA_ACK_REQUIRED`, `OPERATION_IN_PROGRESS` |
| `store.cancel_deletion` [step-up] | `id` | Store | `org.stores:delete` | `store.deletion_canceled` | `STATE_TRANSITION` |

### 9.5 Environments

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `environment.list` | `organization_id`, filter `{store_id?, type[], status[], region_code[]}` | `[Environment]` (visible) | member | — | |
| `environment.get` | `id` | Environment (+ derived URLs, `current_operation`, `domains[]`, `latest_snapshot`, `available_upgrades[]`) | visible | — | |
| `environment.create` | `store_id`, `name`, `slug?`, `type` (≠ production), `region_code?`, `release_channel?`, `source? { kind: empty\|sample_data\|clone\|snapshot, sample_dataset?, clone_from_environment_id?, clone_params?, snapshot_id? }`, `color?`, `description?` | Environment (`provisioning`) + `operation_id` | `org.environments:write` (+ source read rights) | `environment.created` | `PRODUCTION_ENVIRONMENT_EXISTS`, `PLAN_LIMIT_EXCEEDED`, `FEATURE_NOT_IN_PLAN`, `REGION_NOT_AVAILABLE`, `CROSS_REGION_NOT_ALLOWED` |
| `environment.clone` | `source_environment_id`, `name`, `slug?`, `type`, `region_code?`, `params` (§5.11.1), `acknowledge_cross_region?` | Environment + operation | `org.environments:write` (+ `customers:export` on source if customers/orders) | `environment.created`, later `environment.cloned` | as above + `OPERATION_IN_PROGRESS` (source busy) |
| `environment.update` | `id`, `name?`, `slug?` [step-up prod], `color?`, `description?`, `release_channel?`, `auto_upgrade_minor?`, `maintenance_window?`, `is_storefront_traffic_allowed?` | Environment | `org.environments:write` / `manage_production` | `environment.updated` | `UNIQUE`, `INVALID` |
| `environment.change_type` | `id`, `type` (non-production only) | Environment | `org.environments:write` | `environment.updated` | `INVALID` |
| `environment.set_maintenance` | `id`, `enabled`, `message?`, `expected_end_at?` | Environment | `org.environments:write` / `manage_production` | `environment.maintenance_started` / `_ended` | `STATE_TRANSITION` |
| `environment.resume` | `id` (inactivity suspension only) | Environment | `org.environments:write` | `environment.status_changed` | `STATE_TRANSITION` |
| `environment.reset` [step-up][destructive] | `id`, `mode`, `sample_dataset?`, `confirm_slug` | Operation | `org.environments:write` (+ `manage_production`) | `environment.reset` (on finish) | `LIVE_DATA_PROTECTED`, `OPERATION_IN_PROGRESS` |
| `environment.delete` [step-up if data][destructive] | `id`, `confirm_slug`, `take_final_snapshot? = true` | Environment (`pending_deletion`) | `org.environments:delete` | `environment.deletion_scheduled` | `PRODUCTION_REQUIRED`, `OPERATION_IN_PROGRESS` |
| `environment.cancel_deletion` | `id` | Environment | `org.environments:delete` | `environment.restored` | `STATE_TRANSITION` |
| `environment.retry_provision` | `id` | Operation | `org.environments:write` | — | `STATE_TRANSITION` |
| `environment.upgrade` | `id`, `to_version`, `window: now\|next\|at`, `at?`, `acknowledge_breaking?` | Operation (`scheduled`/`pending`) | `org.environments:write` / `manage_production` | `environment.upgrade_scheduled`, later `environment.upgraded` | `INVALID` (version), `BREAKING_ACK_REQUIRED`, `OPERATION_IN_PROGRESS` |
| `environment.set_status` (internal) | `id`, `status: suspended\|active`, `reason` | Environment | platform / F03 | `environment.status_changed` | |
| `environment.schedule_deletion` (internal) | `id`, `reason`, `grace_days ≥ 7` | Environment | platform / F03 | `environment.deletion_scheduled` | |
| `environment_operation.list` | `environment_id?`, `organization_id`, filter `{type[], status[]}` | `[Operation]` | `org.environments:read` | — | |
| `environment_operation.get` | `id` | Operation (steps, progress, warnings, result) | `org.environments:read` | — | |
| `environment_operation.cancel` | `id` | Operation | same permission as creating it | `environment.operation_canceled` | `STATE_TRANSITION` |
| `platform_release.list` | filter `{status[], channel?}` | `[PlatformRelease]` | member | — | |
| `region.list` | — | `[Region {code, name, jurisdiction, status, is_standard, available_for_org}]` | member | — | |

### 9.6 Snapshots & restore

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `environment_snapshot.list` | `environment_id`, filter `{kind[], status[]}` | `[Snapshot]` | `org.environments:read` | — | |
| `environment_snapshot.create` | `environment_id`, `name` | Snapshot (`creating`) + operation | `org.environments:write` / `manage_production` | `environment.snapshot_created` (on available) | `LIMIT_REACHED`, `OPERATION_IN_PROGRESS` |
| `environment_snapshot.delete` [destructive] | `id` | — | `org.environments:write` / `manage_production` | — | `STATE_TRANSITION` (automatic/final cannot be deleted by users) |
| `environment.restore` [step-up][destructive] | `environment_id`, `snapshot_id`, `confirm_slug`, `disable_webhooks?`, `disable_apps?` | Operation | `org.environments:write` / `manage_production` | `environment.restored_from_snapshot` | `INVALID` (snapshot of other store/region), `OPERATION_IN_PROGRESS` |

### 9.7 Configuration promotion

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `environment.promote_config.preview` | `source_environment_id`, `target_environment_id`, `entity_groups?[]`, `include_deletions? = false` | Operation (`running` → `awaiting_input`) | target prod: `org.environments:promote`; else `org.environments:write`; + `org.environments:read` on source | — | `FEATURE_NOT_IN_PLAN`, `INVALID` (different stores), `TOO_MANY_CHANGES`, `OPERATION_IN_PROGRESS` |
| `environment.promote_config.items` | `operation_id`, filter `{group_key[], change_type[], is_selected?}`, `search`, pagination | `[ConfigPromotionItem]` + `summary` | same as preview | — | |
| `environment.promote_config.select` | `operation_id`, `select: [item ids]`, `deselect: [item ids]` or `{group_key, change_type, value}` rules | `{ selected_count, auto_included: [ids], auto_excluded: [ids] }` | same | — | `INVALID` |
| `environment.promote_config.apply` [step-up if prod] | `operation_id`, `expected_selection_hash` | Operation (`running`) | same | `environment.config_promotion.completed` | `EXPIRED` (preview > 24 h), `CONFLICT` (selection changed) |
| `environment.promote_config.rollback` [step-up][destructive] | `operation_id`, `confirm_slug` | Operation (restore) | same + `manage_production` | `environment.restored_from_snapshot` | `STATE_TRANSITION` (orders since apply, > 7 d) |

### 9.8 Domains

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `environment_domain.list` | `environment_id` or `organization_id` | `[Domain]` (+ DNS instructions) | `org.environments:read` | — | |
| `environment_domain.create` [step-up if prod] | `environment_id`, `hostname`, `kind` | Domain + `dns_records: [{type: "CNAME", name, value}, {type: "TXT", name, value}]` | `org.environments:write` / `manage_production` | `environment.domain.added` | `PLAN_LIMIT_EXCEEDED`, `HOSTNAME_TAKEN`, `INVALID` (apex, platform domain, wildcard) |
| `environment_domain.check_now` | `id` | Domain (status after immediate check; rate 1/min) | same | `environment.domain.verified` / `.failed` | `RATE_LIMITED` |
| `environment_domain.retry` | `id` | Domain | same | — | `STATE_TRANSITION` |
| `environment_domain.set_primary` | `id` | Domain | same | `environment.domain.updated` | `STATE_TRANSITION` (not active) |
| `environment_domain.delete` [destructive] | `id` | Domain (`removing`) | same | `environment.domain.removed` | |

### 9.9 Audit log

| Operation | Input | Output | Permission | Events | Errors |
|---|---|---|---|---|---|
| `audit_log.list` | `organization_id`, filter `{occurred_at: {from, to}, store_ids[], environment_ids[], environment_types[], actor_types[], actor_ids[], api_key_ids[], app_ids[], mcp_session_ids[], operations[] (prefix match e.g. "order."), resource_type?, resource_id?, categories[], outcomes[], channel_ids[], ip?, impersonated_only?, support_access_grant_id?}`, `search` (resource_display, actor_display), sort `occurred_at desc\|asc`, pagination (cursor; max 100) | `[AuditEntry]` | `org.audit_log:read` | — | `INVALID` (range > retention) |
| `audit_log.get` | `id` | AuditEntry (full changes) | `org.audit_log:read` | — | |
| `audit_log.list_for_resource` | `environment_id`, `resource_type`, `resource_id`, pagination | `[AuditEntry]` (changes filtered by caller's read permissions; cost fields redacted without `products:read_cost`) | read permission of the resource | — | |
| `audit_log.export` | `organization_id`, filter (as list), `format: csv\|jsonl`, `include_changes? = true` | `{ export_id, status }`; completion emails link | `org.audit_log:export` | `audit_log.exported` | `FEATURE_NOT_IN_PLAN`, `TOO_MANY_ROWS` |
| `audit_log.export_get` | `export_id` | `{ status, row_count, download_url? (signed 24 h) }` | requester | — | |
| `audit_log.verify_integrity` | `organization_id`, `month` | `{ ok, first_bad_id? }` | `org.audit_log:read` | — | |
| `audit_log.stream.list` | `organization_id` | `[Stream]` (secret masked) | `org.audit_log:read` | — | |
| `audit_log.stream.create` [step-up] | `organization_id`, `name`, `destination_type`, `config`, `secret?`, `format?`, `filter?`, `backfill_from?` | Stream (after successful test delivery) | `org.audit_log:manage_streaming` | `audit_log.stream.created` | `FEATURE_NOT_IN_PLAN`, `LIMIT_REACHED`, `DESTINATION_TEST_FAILED` (details: http status / error) |
| `audit_log.stream.update` [step-up] | `id`, fields…, `secret?` | Stream | same | `audit_log.stream.updated` | `DESTINATION_TEST_FAILED` |
| `audit_log.stream.test` | `id` or full config | `{ ok, latency_ms, response_status?, error? }` (sends one synthetic entry `operation = "audit_log.stream.test"`) | same | — | |
| `audit_log.stream.pause` / `.resume` / `.enable` | `id` | Stream | same | `audit_log.stream.updated` | |
| `audit_log.stream.delete` [destructive] | `id` | — | same | `audit_log.stream.deleted` | |
| `audit.write` (internal) | §8.12 | — | all modules | — | never fails the caller's transaction except DB errors |

### 9.10 MCP specifics
- Tools follow `resource_verb` naming: `organization_get`, `member_list`, `invitation_create`, `role_list`, `access_check`, `store_create`, `environment_list`, `environment_create`, `environment_clone`, `environment_snapshot_create`, `environment_promote_config_preview`, `environment_promote_config_items`, `environment_operation_get`, `audit_log_list`.
- `destructiveHint`: `organization_delete`, `store_delete`, `environment_delete`, `environment_reset`, `environment_restore`, `environment_promote_config_apply` (target production), `environment_promote_config_rollback`, `member_remove`, `role_delete`, `environment_domain_delete`, `audit_log_stream_delete`. These return `STEP_UP_REQUIRED` with `approval_url` for user-bound tokens (BR-F01-52); org API keys may call them only if they hold the code **and** the key has `allow_destructive_org_ops = true` (F04 key option; default false).
- Not exposed via MCP: `organization.transfer_ownership`, `organization.accept_ownership`, `member.reset_mfa`, `audit_log.stream.*` writes, internal ops.
- Composite agentic tools: `environment_wait_for_operation(operation_id, timeout_s ≤ 300)` (long-poll), `access_explain`.

### 9.11 Sync extension points
None. F02 exposes no synchronous webhooks.

### 9.12 Domain error codes (F02)

| Code | HTTP | Meaning |
|---|---|---|
| `LAST_OWNER` | 409 | Operation would leave the org without an active Owner |
| `PRIVILEGE_ESCALATION` | 403 | Grant/role exceeds the actor's own permissions (`details.missing_codes`, `details.context`, `details.reason: codes\|scope\|channel_scope`) |
| `SELF_DEMOTION` | 409 | Actor would reduce/suspend/remove their own access |
| `ORG_LIMIT_REACHED` | 409 | User owns the maximum number of orgs |
| `ORG_READ_ONLY` / `ORG_SUSPENDED` / `ORG_PENDING_DELETION` | 403 / 403 / 403 | Org status blocks the operation (F03 §13.1) |
| `ORG_NOT_ACCEPTING` | 409 | Invitation cannot be accepted in current org status |
| `SLUG_CHANGE_TOO_SOON` | 409 | Org slug changed < 30 days ago (`details.next_allowed_at`) |
| `ALREADY_MEMBER` | 409 | Email/user already a member |
| `EMAIL_DOMAIN_NOT_ALLOWED` | 422 | Email domain not in `allowed_email_domains` |
| `INVITATION_EXPIRED` / `INVITATION_NOT_PENDING` / `INVITATION_EMAIL_MISMATCH` | 410 / 409 / 403 | Invitation state / identity mismatch |
| `LIMIT_REACHED` | 409 | Platform limit (resends, manual snapshots, streams, domains per env) — `details.limit` |
| `PRODUCTION_ENVIRONMENT_EXISTS` | 409 | Store already has production |
| `PRODUCTION_REQUIRED` | 409 | Production can only be deleted with its store |
| `ENVIRONMENT_NOT_ACTIVE` | 409 | Env provisioning/failed/pending deletion |
| `ENVIRONMENT_SUSPENDED` | 503 (storefront) / 403 (admin writes) | Env or org suspended |
| `STOREFRONT_DISABLED` | 401 | Storefront traffic kill switch on |
| `MAINTENANCE` | 503 | Maintenance mode (F04 standard code) |
| `OPERATION_IN_PROGRESS` | 409 | Another mutating op on env / source locked (`details.operation_id`) |
| `LIVE_DATA_PROTECTED` | 409 | Reset of production with live transactions |
| `LIVE_DATA_ACK_REQUIRED` | 422 | Store deletion with live data needs `acknowledge_live_data` |
| `REGION_NOT_AVAILABLE` | 422 | Region unavailable or not allowed for plan |
| `CROSS_REGION_NOT_ALLOWED` | 422 | Cross-region clone with personal-data scopes or without acknowledgement |
| `BREAKING_ACK_REQUIRED` | 422 | Major upgrade without `acknowledge_breaking` |
| `TOO_MANY_CHANGES` | 422 | Promotion diff > 20 000 items (narrow groups) |
| `EXPIRED` | 410 | Promotion preview expired |
| `HOSTNAME_TAKEN` | 409 | Hostname active in another org/env |
| `DESTINATION_TEST_FAILED` | 422 | Audit stream test delivery failed (`details.status`, `details.error`) |
| `TOO_MANY_ROWS` | 422 | Audit export exceeds 1 000 000 rows |
| `TOKEN_INVALID` / `TOKEN_EXPIRED` | 400 / 410 | Invitation / ownership tokens (shared F01 codes) |

---

## 10. Events

All F02 events are **organization-level** (envelope `environment_id = null`, except environment.* which set `environment_id` to the subject env and `store_id`). Consumers: audit (always), platform mailer, F03 (billing/seat gauges), F04 (key disabling, gateway routing, cache invalidation), F01 (session/org access cache), org-level webhooks (OQ-F02-01).

| Event | Trigger | Payload (`data`) notes | Consumers |
|---|---|---|---|
| `organization.created` | create | Organization snapshot | F03, mailer |
| `organization.updated` | update / security policy | snapshot + `changes` (security fields included) | F01 (policy cache), F04 |
| `organization.status_changed` | set_status / delete / cancel | `{ from, to, reason }` | F04, F19, F15, F25 banners, mailer |
| `organization.ownership_transfer_requested` | transfer request | `{ target_member_id, expires_at }` | mailer |
| `organization.ownership_transferred` | acceptance | `{ from_user_id, to_user_id, demoted_to_role_id }` | mailer, F03 (billing contact suggestion) |
| `organization.deletion_scheduled` | delete | `{ scheduled_deletion_at, requested_by, reason }` | F03 (cancel subscription), F04 (disable keys), mailer |
| `organization.deletion_canceled` | cancel_deletion | `{ restored_status }` | F03, F04 |
| `organization.deleted` | purge done | `{ id }` | F03, F01 (support grants cleanup) |
| `member.invited` / `invitation.created` | invitation.create | `{ invitation_id, email, assignments, invited_by }` (`member.invited` alias kept for automation-friendly naming) | F03 seats, mailer |
| `invitation.resent` / `invitation.revoked` / `invitation.expired` / `invitation.declined` | | `{ invitation_id, email }` | F03 seats |
| `invitation.accepted` | accept | `{ invitation_id, member_id, user_id, dropped_assignments }` | mailer (inviter) |
| `member.joined` | accept / provision / bootstrap | `{ member_id, user_id, source, org_role }` | F03 seats, F01 |
| `member.role_changed` | any assignment change | `{ member_id, added: [assignment], removed: [assignment], reason: manual\|expired\|scim\|jit\|channel_deleted\|role_deleted }` | F01/F04 caches, mailer |
| `member.suspended` / `member.reactivated` | | `{ member_id, reason }` | F03 seats, F04 (revoke tokens), F01 |
| `member.removed` | remove / leave / account deletion / SCIM | `{ member_id, user_id, reason: removed\|left\|account_deleted\|scim }` | F03, F04 (revoke PATs/OAuth grants for org), F01 |
| `member.mfa_reset` | reset_mfa | `{ member_id, user_id, by }` | F01, mailer |
| `role.created` / `role.updated` / `role.deleted` | | Role snapshot + `changes.permission_codes {added, removed}` | F01/F04 caches |
| `store.created` / `store.updated` / `store.deletion_scheduled` / `store.deletion_canceled` / `store.deleted` | | Store snapshot | F03, F25 |
| `environment.created` | create/clone/restore-new | Environment snapshot | F03 (gauge), F04 |
| `environment.updated` | update | snapshot + `changes` | F04 (routing on slug change) |
| `environment.status_changed` | any status change | `{ from, to, reason }` | F04, F19, F15, F16, F03, F25 |
| `environment.maintenance_started` / `environment.maintenance_ended` | | `{ message, expected_end_at, reason }` | F04, F19 schedulers |
| `environment.cloned` | clone finished | `{ source_environment_id, scopes, counts, warnings_count }` | mailer |
| `environment.reset` | reset finished | `{ mode, counts }` | F22 (rebuild), F19 |
| `environment.snapshot_created` | snapshot available | `{ snapshot_id, kind }` | — |
| `environment.restored_from_snapshot` | restore finished | `{ snapshot_id, disable_webhooks, disable_apps }` | F04, F22, F19 |
| `environment.deletion_scheduled` / `environment.restored` / `environment.deleted` | | `{ scheduled_deletion_at? }` | F03, F04, mailer |
| `environment.upgrade_scheduled` / `environment.upgraded` | | `{ from_version, to_version, scheduled_for? }` | mailer, F04 (API version notes) |
| `environment.domain.added` / `.verified` / `.failed` / `.updated` / `.removed` | | Domain snapshot (`error_code` on failed) | F04 gateway, F09, F15 |
| `environment.config_promotion.completed` | apply finished | `{ operation_id, source_environment_id, applied, failed, skipped, by_group }` | mailer, F25 |
| `environment.operation_canceled` | cancel | `{ operation_id, type }` | |
| `audit_log.exported` | export ready | `{ export_id, row_count }` | mailer |
| `audit_log.stream.created/updated/deleted/failed` | | Stream (no secret) + `{ last_error }` on failed | mailer, F25 notification |

Example payload (`member.role_changed`):
```json
{
  "id": "evt_01HXA…", "type": "member.role_changed", "schema_version": 1,
  "occurred_at": "2026-12-02T09:12:44Z",
  "organization_id": "org_4Fh…", "store_id": null, "environment_id": null,
  "actor": { "type": "user", "id": "usr_8Ty…" },
  "subject": { "type": "organization_member", "id": "mem_2Kp…" },
  "data": {
    "member_id": "mem_2Kp…", "user_id": "usr_5Qa…",
    "added": [ { "id": "ras_7Bn…", "role": { "id": "rol_…", "key": "order_manager", "name": "Order manager" },
                 "scope_type": "environment", "environment_id": "env_7Qp…", "channel_ids": ["chn_PL…"], "expires_at": null } ],
    "removed": [],
    "reason": "manual"
  },
  "correlation_id": "req_01HX…", "causation_id": null
}
```

Consumed by F02:

| Event | Source | Handling |
|---|---|---|
| `user.deleted` / `user.deletion_requested` | F01 | `member.remove` for all memberships (reason `account_deleted`) |
| `channel.deleted` | F05 | `role_assignment.on_channel_deleted` (§5.7 notes) |
| `order.created` | F18 | `environment.last_order_at` (debounced hourly) |
| `payment.transaction.charged` with `mode = live` | F16 | `environment.has_live_transactions = true` (first time) |
| `entitlements.changed` | F03 | Recompute availability of features; downgrade notices (custom roles over limit stay but cannot be assigned anew; channel restrictions remain; streams disabled when `audit_log.streaming` lost after 14-day notice) |
| `support_access.session_started/ended` | F01 | audit category `support` |

---

## 11. Permissions

### 11.1 Codes introduced by F02

| Code | Description |
|---|---|
| `org.settings:read` | View organization profile, security policy, regions |
| `org.settings:write` | Edit name, slug, logo, primary email, default region |
| `org.settings:manage_security` | Edit security policy (MFA enforcement, allowed methods, session lifetimes, IP allowlist, allowed email domains, support access); manage support access grants (F01); required with `org.sso:write` to enforce SSO |
| `org.settings:delete` | Delete / restore the organization (Owner only) |
| `org.ownership:transfer` | Transfer ownership (Owner only) |
| `org.members:read` | View members, invitations, member security overview (MFA/SSO status) |
| `org.members:invite` | Create, edit, resend, revoke invitations (subject to escalation check) |
| `org.members:write` | Change members' role assignments, suspend/reactivate, admin notes |
| `org.members:remove` | Remove members |
| `org.roles:read` | View roles and their permissions |
| `org.roles:write` | Create/edit/duplicate/delete custom roles |
| `org.stores:read` | View all stores (not only assigned ones) |
| `org.stores:write` | Create/update stores |
| `org.stores:delete` | Delete/restore stores |
| `org.environments:read` | View all environments, operations, snapshots, domains, versions |
| `org.environments:write` | Create/clone/update/reset/snapshot/restore/upgrade **non-production** environments, maintenance mode, domains for non-production, promote config into non-production |
| `org.environments:manage_production` | The same operations on **production** environments (plus store deletion together with `org.stores:delete`); bypass maintenance mode for production in dashboard |
| `org.environments:promote` | Preview/apply/rollback configuration promotion **into production** |
| `org.environments:delete` | Delete/restore non-production environments |
| `org.audit_log:read` | View org audit log, verify integrity, list streams |
| `org.audit_log:export` | Export audit log |
| `org.audit_log:manage_streaming` | Create/update/delete audit streams |

### 11.2 Full permission catalog (F01–F25)

Legend for store-level system roles: **SA** Store admin · **CM** Catalog manager · **OM** Order manager · **MM** Marketing manager · **CS** Customer support · **RO** Read-only. **Dev** = environment codes included in the org-level **Developer** role (apply to all environments). Owner and Admin hold every environment code everywhere (super access). **Ch** ✔ = `is_channel_scoped`. **S** ✔ = `is_sensitive`. `implies`: every `<r>:<action≠read>` implies `<r>:read` unless noted. Codes owned by a module doc are authoritative there; this catalog is the aggregation (reconciliation rule in OQ-F02-02).

#### 11.2.1 Organization codes (scope `org`)

| Code | Module | S | Owner | Admin | Billing mgr | Developer | Member |
|---|---|---|---|---|---|---|---|
| `org.settings:read` | F02 | | ✔ | ✔ | ✔ | ✔ | ✔ |
| `org.settings:write` | F02 | | ✔ | ✔ | | | |
| `org.settings:manage_security` | F02 | ✔ | ✔ | ✔ | | | |
| `org.settings:delete` | F02 | ✔ | ✔ | | | | |
| `org.terminology:read` | F26 | | ✔ | ✔ | ✔ | ✔ | ✔ |
| `org.terminology:write` | F26 | | ✔ | ✔ | | | |
| `org.ownership:transfer` | F02 | ✔ | ✔ | | | | |
| `org.members:read` | F02 | | ✔ | ✔ | ✔ | ✔ | |
| `org.members:invite` | F02 | | ✔ | ✔ | | | |
| `org.members:write` | F02 | ✔ | ✔ | ✔ | | | |
| `org.members:remove` | F02 | ✔ | ✔ | ✔ | | | |
| `org.roles:read` | F02 | | ✔ | ✔ | | ✔ | |
| `org.roles:write` | F02 | ✔ | ✔ | ✔ | | | |
| `org.stores:read` | F02 | | ✔ | ✔ | ✔ | ✔ | |
| `org.stores:write` | F02 | | ✔ | ✔ | | | |
| `org.stores:delete` | F02 | ✔ | ✔ | ✔ | | | |
| `org.environments:read` | F02 | | ✔ | ✔ | ✔ | ✔ | |
| `org.environments:write` | F02 | | ✔ | ✔ | | ✔ | |
| `org.environments:manage_production` | F02 | ✔ | ✔ | ✔ | | | |
| `org.environments:promote` | F02 | ✔ | ✔ | ✔ | | | |
| `org.environments:delete` | F02 | ✔ | ✔ | ✔ | | ✔ | |
| `org.audit_log:read` | F02 | | ✔ | ✔ | ✔ | ✔ | |
| `org.audit_log:export` | F02 | ✔ | ✔ | ✔ | | | |
| `org.audit_log:manage_streaming` | F02 | ✔ | ✔ | ✔ | | | |
| `org.sso:read` | F01 | | ✔ | ✔ | | ✔ | |
| `org.sso:write` | F01 | ✔ | ✔ | ✔ | | | |
| `org.sso:manage_scim` | F01 | ✔ | ✔ | ✔ | | | |
| `org.billing:read` | F03 | | ✔ | ✔ | ✔ | | |
| `org.billing:read_usage` | F03 | | ✔ | ✔ | ✔ | ✔ | |
| `org.billing:write` | F03 | ✔ | ✔ | | ✔ | | |
| `org.billing:manage_subscription` | F03 | ✔ | ✔ | | ✔ | | |
| `org.api_keys:read` | F04 | | ✔ | ✔ | | ✔ | |
| `org.api_keys:write` | F04 | ✔ | ✔ | ✔ | | ✔ | |
| `org.api_keys:delete` | F04 | ✔ | ✔ | ✔ | | ✔ | |

Member role: `org.settings:read` only; implicit capabilities without codes: see own membership, list stores/environments they have assignments for, leave org, manage own profile.

#### 11.2.2 Environment codes (scope `environment`)

| Code | Description | Mod | Ch | S | SA | CM | OM | MM | CS | RO | Dev |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `api_keys:read` | View environment API keys (masked) | F04 | | | ✔ | | | | | | ✔ |
| `api_keys:write` | Create/roll/update keys | F04 | | ✔ | ✔ | | | | | | ✔ |
| `api_keys:delete` | Revoke keys | F04 | | ✔ | ✔ | | | | | | ✔ |
| `apps:read` | View installed apps, extensions | F04 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `apps:install` | Install apps (grants ⊆ installer) | F04 | | ✔ | ✔ | | | | | | ✔ |
| `apps:write` | Configure apps, permissions, extensions, activate/deactivate | F04 | | ✔ | ✔ | | | | | | ✔ |
| `apps:delete` | Uninstall apps | F04 | | ✔ | ✔ | | | | | | ✔ |
| `webhooks:read` | View endpoints, subscriptions, deliveries | F04 | | | ✔ | | | | | ✔ | ✔ |
| `webhooks:write` | Create/update endpoints, reveal/rotate secret, redeliver | F04 | | ✔ | ✔ | | | | | | ✔ |
| `webhooks:delete` | Delete endpoints | F04 | | | ✔ | | | | | | ✔ |
| `developer_logs:read` | API/MCP/webhook request logs (metadata) | F04 | | | ✔ | | | | | | ✔ |
| `developer_logs:read_payloads` | Request/response bodies (may contain PII) | F04 | | ✔ | ✔ | | | | | | ✔ |
| `settings:read` | Store settings, locales, exchange rates | F05 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `settings:write` | Update store settings, locales, exchange rates | F05 | | | ✔ | | | | | | |
| `channels:read` | Read channels (restricted: allowed only) | F05 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `channels:write` | Create (unrestricted)/update/activate channels | F05 | ✔ | | ✔ | | | | | | |
| `channels:delete` | Delete channels (unrestricted) | F05 | ✔ | ✔ | ✔ | | | | | | |
| `translations:read` | Translations, coverage, jobs | F05 | | | ✔ | ✔ | | ✔ | | ✔ | ✔ |
| `translations:write` | Edit translations | F05 | | | ✔ | ✔ | | ✔ | | | |
| `translations:publish` | Publish translations | F05 | | | ✔ | ✔ | | | | | |
| `translations:run_jobs` | Machine translation jobs (quota) | F05 | | | ✔ | ✔ | | | | | |
| `product_types:read` | Product types | F06 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `product_types:write` | Create/update product types | F06 | | | ✔ | ✔ | | | | | |
| `product_types:delete` | Delete product types | F06 | | | ✔ | ✔ | | | | | |
| `attributes:read` | Attributes & values | F06 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `attributes:write` | Create/update attributes & values | F06 | | | ✔ | ✔ | | | | | |
| `attributes:delete` | Delete attributes/values | F06 | | | ✔ | ✔ | | | | | |
| `products:read` | Products, variants, listings (no cost) | F07 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `products:write` | Create/update products & variants, prices | F07 | ✔ | | ✔ | ✔ | | | | | |
| `products:publish` | Publish/unpublish/schedule | F07 | ✔ | | ✔ | ✔ | | | | | |
| `products:delete` | Delete/restore/purge | F07 | | ✔ | ✔ | ✔ | | | | | |
| `products:read_cost` | Cost prices, margins, valuation | F07 | | ✔ | ✔ | | | | | | |
| `categories:read` | Categories | F08 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `categories:write` | Create/update/move categories | F08 | | | ✔ | ✔ | | | | | |
| `categories:delete` | Delete categories | F08 | | | ✔ | ✔ | | | | | |
| `collections:read` | Collections | F08 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `collections:write` | Create/update collections | F08 | ✔ | | ✔ | ✔ | | ✔ | | | |
| `collections:publish` | Publish collections per channel | F08 | ✔ | | ✔ | ✔ | | ✔ | | | |
| `collections:delete` | Delete collections | F08 | | | ✔ | ✔ | | | | | |
| `brands:read` | Brands | F08 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `brands:write` | Create/update/merge brands | F08 | | | ✔ | ✔ | | | | | |
| `brands:delete` | Delete brands | F08 | | | ✔ | ✔ | | | | | |
| `tags:read` | Tags | F08 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `tags:write` | Create/update/merge/assign tags | F08 | | | ✔ | ✔ | | ✔ | | | |
| `tags:delete` | Delete tags | F08 | | | ✔ | ✔ | | | | | |
| `assets:read` | Media library | F09 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `assets:write` | Upload/edit assets & folders | F09 | | | ✔ | ✔ | | ✔ | | | |
| `assets:delete` | Trash/purge assets | F09 | | | ✔ | ✔ | | | | | |
| `assets:read_private` | Signed URLs for private assets (invoices, labels) | F09 | | ✔ | ✔ | | ✔ | | ✔ | | |
| `assets:settings` | Media settings, presets, signing secrets, media domain | F09 | | ✔ | ✔ | | | | | | ✔ |
| `warehouses:read` | Warehouses | F10 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `warehouses:write` | Create/update warehouses | F10 | | | ✔ | | ✔ | | | | |
| `warehouses:delete` | Delete warehouses | F10 | | | ✔ | | | | | | |
| `inventory:read` | Stock, movements, transfers | F10 | ✔ | | ✔ | ✔ | ✔ | | ✔ | ✔ | |
| `inventory:adjust` | Adjust stock, stock rows | F10 | | | ✔ | | ✔ | | | | |
| `inventory:transfer` | Stock transfers | F10 | | | ✔ | | ✔ | | | | |
| `inventory:stocktake` | Stocktakes (count) | F10 | | | ✔ | | ✔ | | | | |
| `inventory:stocktake_approve` | Approve stocktakes, see expected qty | F10 | | | ✔ | | | | | | |
| `inventory:settings` | Channel inventory settings, reasons | F10 | | | ✔ | | | | | | |
| `inventory:sync` | External stock level sync (apps/keys only; `is_grantable_to_users = false`) | F10 | | | | | | | | | |
| `inventory:write_notifications` | Back-in-stock requests | F10 | ✔ | | ✔ | | | ✔ | ✔ | | |
| `merchandising:read` | Relations, rules, placements, bundles config | F11 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `merchandising:write` | Edit relations, rules, placements, bundles | F11 | ✔ | | ✔ | ✔ | | ✔ | | | |
| `merchandising:delete` | Delete relations/rules/placements | F11 | | | ✔ | ✔ | | ✔ | | | |
| `taxes:read` | Tax classes, rates, config, exemptions | F12 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `taxes:write` | Edit tax config, classes, exemptions | F12 | | ✔ | ✔ | | | | | | |
| `price_lists:read` | Price lists & entries | F12 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `price_lists:write` | Create/update price lists, entries, channel price rules | F12 | ✔ | | ✔ | ✔ | | | | | |
| `price_lists:delete` | Delete price lists | F12 | ✔ | | ✔ | ✔ | | | | | |
| `discounts:read` | Promotions, vouchers, codes | F13 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `discounts:write` | Create/update promotions & vouchers, generate codes | F13 | ✔ | | ✔ | | | ✔ | | | |
| `discounts:delete` | Delete promotions/vouchers | F13 | ✔ | | ✔ | | | ✔ | | | |
| `discounts:export_codes` | Export voucher codes | F13 | | ✔ | ✔ | | | ✔ | | | |
| `gift_cards:read` | Gift cards (masked codes) | F13 | | | ✔ | | ✔ | ✔ | ✔ | ✔ | |
| `gift_cards:write` | Issue/edit/activate/deactivate, adjust balance | F13 | | ✔ | ✔ | | | ✔ | | | |
| `gift_cards:delete` | Delete gift cards | F13 | | | ✔ | | | | | | |
| `gift_cards:reveal_code` | Reveal full codes | F13 | | ✔ | ✔ | | | | ✔ | | |
| `store_credit:read` | Store credit accounts & ledger | F13 | | | ✔ | | ✔ | | ✔ | ✔ | |
| `store_credit:write` | Credit/debit store credit (≤ approval threshold) | F13 | | ✔ | ✔ | | ✔ | | ✔ | | |
| `store_credit:approve` | Approve credits above threshold | F13 | | ✔ | ✔ | | | | | | |
| `customers:read` | Customers, addresses, notes, groups | F14 | ✔ | | ✔ | | ✔ | ✔ | ✔ | ✔ | |
| `customers:write` | Create/update customers, groups, notes | F14 | ✔ | | ✔ | | | | ✔ | | |
| `customers:delete` | Soft-delete/restore customers, groups | F14 | ✔ | ✔ | ✔ | | | | | | |
| `customers:merge` | Merge customers | F14 | ✔ | | ✔ | | | | ✔ | | |
| `customers:impersonate` | Log in as customer | F14 | ✔ | ✔ | ✔ | | | | ✔ | | |
| `customers:export` | GDPR exports, customer exports | F14 | ✔ | ✔ | ✔ | | | ✔ | | | |
| `customers:erase` | GDPR erasure | F14 | | ✔ | ✔ | | | | | | |
| `customers:configure` | Customer account settings | F14 | | ✔ | ✔ | | | | | | |
| `reviews:read` | Reviews | F14 | | | ✔ | ✔ | | ✔ | ✔ | ✔ | |
| `reviews:write` | Admin reviews, replies | F14 | | | ✔ | ✔ | | ✔ | | | |
| `reviews:moderate` | Approve/reject reviews | F14 | | | ✔ | ✔ | | ✔ | ✔ | | |
| `reviews:delete` | Delete reviews | F14 | | | ✔ | | | | | | |
| `reviews:configure` | Review settings | F14 | | | ✔ | | | | | | |
| `checkouts:read` | Checkouts/carts | F15 | ✔ | | ✔ | | ✔ | ✔ | ✔ | ✔ | |
| `checkouts:write` | Create/modify checkouts for customers, recovery links | F15 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `checkouts:configure` | Channel checkout settings | F15 | ✔ | | ✔ | | | | | | |
| `payments:read` | Transactions, disputes, gateway configs (masked) | F16 | ✔ | | ✔ | | ✔ | | ✔ | ✔ | ✔ |
| `payments:write` | Gateway configs, channel payment methods & settings | F16 | ✔ | ✔ | ✔ | | | | | | |
| `payments:capture` | Capture/void/cancel authorizations, mark paid | F16 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `payments:refund` | Refund transactions | F16 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `payments:disputes` | Submit dispute evidence | F16 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `shipping:read` | Zones, methods, carriers, labels | F17 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `shipping:write` | Edit zones, methods, packages, carriers | F17 | ✔ | | ✔ | | | | | | |
| `shipping:delete` | Delete zones/methods | F17 | ✔ | | ✔ | | | | | | |
| `shipping:labels` | Purchase/void labels | F17 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `orders:read` | Orders, timeline, fulfillments | F18 | ✔ | | ✔ | | ✔ | ✔ | ✔ | ✔ | |
| `orders:write` | Confirm, notes, addresses, metadata | F18 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `orders:edit` | Edit lines/prices of placed orders | F18 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `orders:fulfill` | Create/approve/ship fulfillments | F18 | ✔ | | ✔ | | ✔ | | | | |
| `orders:cancel` | Cancel orders | F18 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `orders:refund` | Grant refunds | F18 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `orders:import` | Import historical orders | F18 | | ✔ | ✔ | | | | | | |
| `returns:read` | Returns/RMAs | F18 | ✔ | | ✔ | | ✔ | | ✔ | ✔ | |
| `returns:write` | Create/receive returns | F18 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `returns:approve` | Approve/reject returns, resolutions | F18 | ✔ | | ✔ | | ✔ | | | | |
| `draft_orders:read` | Draft orders | F18 | ✔ | | ✔ | | ✔ | | ✔ | ✔ | |
| `draft_orders:write` | Create/update drafts | F18 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `draft_orders:complete` | Complete drafts into orders | F18 | ✔ | | ✔ | | ✔ | | | | |
| `draft_orders:delete` | Delete drafts | F18 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `automations:read` | Journeys, runs, analytics | F19 | | | ✔ | | | ✔ | | ✔ | ✔ |
| `automations:write` | Edit journeys (drafts) | F19 | | | ✔ | | | ✔ | | | |
| `automations:publish` | Publish/pause/stop journeys | F19 | | ✔ | ✔ | | | ✔ | | | |
| `automations:delete` | Delete/archive journeys | F19 | | | ✔ | | | ✔ | | | |
| `segments:read` | Segments, members | F19 | | | ✔ | | | ✔ | | ✔ | |
| `segments:write` | Create/update segments, static imports | F19 | | | ✔ | | | ✔ | | | |
| `segments:delete` | Delete segments | F19 | | | ✔ | | | ✔ | | | |
| `segments:export` | Export segment members (PII) | F19 | | ✔ | ✔ | | | ✔ | | | |
| `messages:read` | Message log, deliveries, consent | F19 | | | ✔ | | ✔ | ✔ | ✔ | ✔ | |
| `messages:send` | Send/resend transactional & one-off messages | F19 | | | ✔ | | ✔ | ✔ | ✔ | | |
| `messages:send_broadcast` | Send broadcasts | F19 | | ✔ | ✔ | | | ✔ | | | |
| `messages:configure` | Providers, sender identities, frequency caps, notification settings, suppression | F19 | | ✔ | ✔ | | | ✔ | | | |
| `templates:read` | Message templates | F19 | | | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ |
| `templates:write` | Edit/publish templates | F19 | | | ✔ | | | ✔ | | | |
| `templates:delete` | Delete templates | F19 | | | ✔ | | | ✔ | | | |
| `loyalty:read` | Loyalty program, members, ledger | F20 | ✔ | | ✔ | | | ✔ | ✔ | ✔ | |
| `loyalty:write` | Program, rules, tiers, rewards | F20 | ✔ | | ✔ | | | ✔ | | | |
| `loyalty:adjust_points` | Manual point adjustments | F20 | | ✔ | ✔ | | | | ✔ | | |
| `loyalty:manage_referrals` | Approve/reject referrals | F20 | | | ✔ | | | ✔ | | | |
| `loyalty:export` | Export members/ledger | F20 | | ✔ | ✔ | | | ✔ | | | |
| `pages:read` | Pages | F21 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `pages:write` | Create/update pages | F21 | | | ✔ | | | ✔ | | | |
| `pages:publish` | Publish/schedule pages | F21 | | | ✔ | | | ✔ | | | |
| `pages:delete` | Delete pages | F21 | | | ✔ | | | ✔ | | | |
| `page_types:read` | Page types | F21 | | | ✔ | ✔ | | ✔ | | ✔ | ✔ |
| `page_types:write` | Create/update page types | F21 | | | ✔ | | | ✔ | | | |
| `page_types:delete` | Delete page types | F21 | | | ✔ | | | | | | |
| `menus:read` | Menus | F21 | | | ✔ | ✔ | | ✔ | | ✔ | ✔ |
| `menus:write` | Edit menus | F21 | | | ✔ | ✔ | | ✔ | | | |
| `menus:delete` | Delete menus | F21 | | | ✔ | | | ✔ | | | |
| `seo:read` | SEO settings, redirects, sitemaps | F21 | | | ✔ | ✔ | | ✔ | | ✔ | |
| `seo:write` | Edit SEO settings, redirects | F21 | | | ✔ | ✔ | | ✔ | | | |
| `analytics:read` | Dashboards & built-in analytics (channel-filtered) | F22 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | |
| `reports:read` | Saved reports & schedules | F22 | ✔ | | ✔ | ✔ | ✔ | ✔ | | ✔ | |
| `reports:write` | Create/update/schedule reports | F22 | ✔ | | ✔ | | | ✔ | | | |
| `reports:delete` | Delete reports | F22 | | | ✔ | | | ✔ | | | |
| `search_settings:read` | Search config, synonyms, rules | F22 | | | ✔ | ✔ | | ✔ | | ✔ | ✔ |
| `search_settings:write` | Edit search config & merchandising rules | F22 | | | ✔ | ✔ | | ✔ | | | |
| `imports:read` | Import jobs, errors, templates | F23 | | | ✔ | ✔ | ✔ | ✔ | | ✔ | ✔ |
| `imports:run` | Run imports & bulk operations (entity write permission also required) | F23 | | ✔ | ✔ | ✔ | ✔ | ✔ | | | |
| `exports:read` | Export jobs | F23 | | | ✔ | ✔ | ✔ | ✔ | | ✔ | |
| `exports:run` | Run exports (entity read permission also required; customers also `customers:export`) | F23 | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | | | |
| `integrations:read` | Connectors, logs (redacted) | F24 | | | ✔ | ✔ | ✔ | ✔ | | ✔ | ✔ |
| `integrations:write` | Install/configure connectors, credentials | F24 | | ✔ | ✔ | | | | | | ✔ |
| `integrations:delete` | Remove connectors | F24 | | ✔ | ✔ | | | | | | ✔ |
| `integrations:run_sync` | Trigger syncs, retry failed items | F24 | | | ✔ | ✔ | ✔ | ✔ | | | ✔ |

F25 saved views/layouts are self-service for the owner; sharing and assistant use are gated by the F25 codes in §11.2.3.

#### 11.2.3 Reconciliation addendum (spec review 2026-12-02)

The module docs were written in parallel. The spec review renamed these codes everywhere to match their owning modules: `payments:configure` → `payments:write`, `payments:manage_disputes` → `payments:disputes` (F16), `shipping:buy_labels` → `shipping:labels` (F17). It also corrected these usages: `inventory:write` → `inventory:adjust` (F10), `imports:write` → `imports:run` (F23), `seo:redirects` → `seo:write` (F21). The codes below were introduced by the module docs and are part of the catalog with these default role grants (same columns as §11.2.2). The owning module doc is authoritative for semantics.

| Code | Description | Mod | Ch | S | SA | CM | OM | MM | CS | RO | Dev |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `api_keys:revoke` | Revoke environment API keys (incl. keys created by others) | F04 | | ✔ | ✔ | | | | | | ✔ |
| `webhooks:replay` | Replay single/bulk webhook deliveries | F04 | | | ✔ | | | | | | ✔ |
| `developer_logs:replay` | Re-send events/requests from developer logs | F04 | | | ✔ | | | | | | ✔ |
| `developer_settings:read` | Read environment developer settings (CORS, storefront traffic, MCP toolsets) | F04 | | | ✔ | | | | | | ✔ |
| `developer_settings:write` | Change environment developer settings | F04 | | ✔ | ✔ | | | | | | ✔ |
| `checkouts:recover` | Send recovery email / copy recovery link | F15 | ✔ | | ✔ | | ✔ | ✔ | ✔ | | |
| `checkouts:delete` | Delete/expire checkouts | F15 | ✔ | | ✔ | | ✔ | | | | |
| `payments:mark_as_paid` | Record manual/offline payments | F16 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `payments:charge_off_session` | Charge a saved payment method without the customer present | F16 | ✔ | ✔ | ✔ | | | | | | |
| `payments:disputes` | Manage disputes & evidence | F16 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `shipping:carriers` | Manage carrier accounts | F17 | | ✔ | ✔ | | | | | | ✔ |
| `shipping:labels` | Buy/void shipping & return labels | F17 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `shipping:tracking_ingest` | Push tracking events (apps/keys) | F17 | | | | | | | | | ✔ |
| `orders:manage_notes` | Add/edit/delete order notes | F18 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `orders:release_hold` | Release risk/fraud holds | F18 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `orders:edit_override` | Edit orders outside the edit window / override re-pricing | F18 | ✔ | ✔ | ✔ | | | | | | |
| `orders:settings` | Channel order settings | F18 | | | ✔ | | | | | | |
| `draft_orders:override_price` | Custom line prices on draft orders | F18 | ✔ | | ✔ | | ✔ | | | | |
| `discounts:apply_manual` | Apply manual discounts to orders/drafts | F18 | ✔ | | ✔ | | ✔ | ✔ | | | |
| `returns:receive` | Receive & inspect returned items | F18 | ✔ | | ✔ | | ✔ | | ✔ | | |
| `returns:override_policy` | Approve returns outside the return window/policy | F18 | ✔ | ✔ | ✔ | | ✔ | | | | |
| `returns:settings` | Return reasons & return settings | F18 | | | ✔ | | | | | | |
| `discounts:publish` | Activate/schedule promotions & vouchers | F13 | ✔ | | ✔ | | | ✔ | | | |
| `discounts:issue_codes` | Issue unique codes (API/automation) | F13 | | | ✔ | | | ✔ | | | ✔ |
| `gift_cards:adjust_balance` | Manually change gift-card balances | F13 | | ✔ | ✔ | | | | | | |
| `gift_cards:export` | Export gift cards incl. codes | F13 | | ✔ | ✔ | | | | | | |
| `taxes:exempt` | Manage tax exemptions | F12 | | ✔ | ✔ | | | | | | |
| `inventory:oversell` | Force allocation beyond available stock | F10 | ✔ | ✔ | ✔ | | | | | | |
| `merchandising:ai` | Run AI relation suggestions (cost-bearing) | F11 | | | ✔ | ✔ | | ✔ | | | |
| `pages:write_html` | Use raw HTML blocks in rich text | F21 | | ✔ | ✔ | | | | | | |
| `exports:schedule` | Create scheduled exports | F23 | | ✔ | ✔ | | | | | | ✔ |
| `integrations:manage_credentials` | Create/rotate connector credentials | F24 | | ✔ | ✔ | | | | | | ✔ |
| `integrations:read_logs` | Read integration logs (redacted) | F24 | | | ✔ | | | | | | ✔ |
| `integrations:read_payloads` | Read full (unredacted where allowed) payloads | F24 | | ✔ | ✔ | | | | | | |
| `automations:manage_enrollments` | Manually enroll/exit people | F19 | | | ✔ | | | ✔ | | | |
| `automations:track_events` | Ingest server-side events (keys/apps) | F19 | | | | | | | | | ✔ |
| `messages:read_content` | Read rendered message bodies (may contain PII) | F19 | | ✔ | ✔ | | | ✔ | ✔ | | |
| `messages:send_transactional` | Trigger transactional messages via API | F19 | | | ✔ | | | | | | ✔ |
| `messages:manage_consent` | Change consent on behalf of a customer (with proof) | F19 | | ✔ | ✔ | | | ✔ | ✔ | | |
| `messages:manage_suppressions` | Add/remove suppressions | F19 | | ✔ | ✔ | | | ✔ | | | |
| `analytics:manage` | Analytics settings (reporting currency, recompute) | F22 | | | ✔ | | | | | | |
| `reports:export` | Export report data | F22 | ✔ | | ✔ | ✔ | ✔ | ✔ | | | |
| `reports:schedule` | Schedule report deliveries | F22 | | | ✔ | | ✔ | ✔ | | | |
| `reports:manage_shared` | Create/edit shared reports | F22 | | | ✔ | | | ✔ | | | |
| `search_settings:reindex` | Trigger full reindex | F22 | | | ✔ | ✔ | | | | | ✔ |
| `dashboard:manage_shared_views` | Create/edit views shared with others | F25 | | | ✔ | ✔ | ✔ | ✔ | | | |
| `dashboard:manage_layouts` | Set default home layouts per role | F25 | | | ✔ | | | | | | |
| `assistant:use` | Use the AI assistant panel (acts with the user's own permissions) | F25 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `dashboard:read` | Open the dashboard shell: `dashboard.context`, `dashboard.switch_targets` (F25.1; the registry needs one permission per operation, S-02) | F25 | | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `layouts:read` | Storefront layouts, revisions, allowed actions, preview links | F27 | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `layouts:write` | Layout content changes: field values, list items, translations | F27 | ✔ | | ✔ | ✔ | | ✔ | | | |
| `layouts:structure` | Layout structure changes: add/remove/reorder sections, layout options, slot block types, restore | F27 | ✔ | | ✔ | | | ✔ | | | |
| `layouts:publish` | Publish layouts | F27 | ✔ | | ✔ | | | ✔ | | | |
| `layouts:delete` | Delete layouts | F27 | ✔ | | ✔ | | | ✔ | | | |
| `layout_definitions:read` | Storefront clients, definition versions, push reports | F27 | | | ✔ | | | | | | ✔ |
| `layout_definitions:write` | Register storefront clients, push definitions (step-up for breaking pushes and client delete in production) | F27 | | ✔ | ✔ | | | | | | ✔ |
| `campaigns:read` | Marketing campaigns, calendar, launch check, results | F19 | ✔ | | ✔ | ✔ | | ✔ | | ✔ | |
| `campaigns:write` | Create/edit/plan/archive campaigns, link items | F19 | ✔ | | ✔ | | | ✔ | | | |
| `campaigns:delete` | Delete campaigns | F19 | ✔ | | ✔ | | | ✔ | | | |

OAuth **scope bundles** in F04 (`admin:read`, `admin:write`, `org:read`, `storefront`, `offline_access`, `profile`) are not permission codes. They expand into codes at consent time (F04 §9).

Implication exceptions: `products:read_cost` implies `products:read`; `assets:read_private` implies `assets:read`; `gift_cards:reveal_code` implies `gift_cards:read`; `orders:refund` implies `orders:read` and `payments:read`; `orders:fulfill` implies `orders:read`, `inventory:read`, `shipping:read`; `customers:impersonate` implies `customers:read`; `draft_orders:complete` implies `draft_orders:read`; `exports:run` implies `exports:read`; `imports:run` implies `imports:read`; `layouts:structure` implies `layouts:write`; `layouts:write` and `layouts:publish` imply `layouts:read`; `layout_definitions:write` implies `layout_definitions:read`; `campaigns:write` implies `campaigns:read`.

`payments:disputes` and `shipping:labels` appear in §11.2.2 under their old meaning and again here after the rename: they are one code each, and its default grants are the union of both rows (sensitive if either row says so).

`dashboard:read` is an environment code that every system role holds, org-level roles included (Billing manager and Member list it explicitly; Owner, Admin and Developer get it from super access or the Dev column), so it is never a reason to hide the dashboard. It implies nothing and nothing implies it.

### 11.3 System role definitions (seed)

| Key | Level | Name | Super access | Summary |
|---|---|---|---|---|
| `owner` | org | Owner | ✔ | Everything incl. deletion, ownership, billing. ≥ 1 per org. |
| `admin` | org | Admin | ✔ | Everything except org deletion, ownership transfer, billing writes. |
| `billing_manager` | org | Billing manager | ✗ | Billing & usage; read org structure. No store data access unless store roles assigned. |
| `developer` | org | Developer | ✗ | Non-production environment lifecycle, org/env API keys, apps, webhooks, logs, config reads in all environments (§11.2 Dev column); no PII. Typically combined with store role "Store admin" restricted to `environment_types = [staging, development, sandbox]` (invitation template "Developer"). |
| `member` | org | Member | ✗ | Base membership; access comes from store roles. |
| `store_admin` | store | Store admin | ✗ | All environment codes (SA column). |
| `catalog_manager` | store | Catalog manager | ✗ | CM column. |
| `order_manager` | store | Order manager | ✗ | OM column. |
| `marketing_manager` | store | Marketing manager | ✗ | MM column. |
| `customer_support` | store | Customer support | ✗ | CS column. |
| `read_only` | store | Read-only | ✗ | RO column (all non-sensitive reads, no developer secrets, no cost). |

Store role templates (offered by *Create role → Start from template*; copied into a custom role, not seeded): **Fulfillment & warehouse** (orders read, fulfillments, returns receive, inventory adjust/transfer), **Content editor** (pages, menus, media, translations, SEO), **Discounts & gift cards** (promotions, vouchers, gift cards), **Pricing & taxes** (price lists, tax classes/config), **Payments & refunds** (transactions, refunds, no catalog writes), **Translator** (translations only), **Automation manager** (journeys, segments, templates, no customer export), **Integrations & apps** (extensions, webhooks, no PII), **Checkout & channels** (channels, checkout settings, shipping zones). Together with the 6 system store roles these cover the permission groups merchants know from Saleor (~20).

Invitation templates (UI presets, not stored roles): **Admin** (org Admin), **Developer** (org Developer + Store admin on non-production of all stores), **Store manager** (Member + Store admin on store X), **Support agent** (Member + Customer support on production of store X, optional channels), **Viewer** (Member + Read-only on all stores).

---

## 12. Dashboard UI

Organization dashboard routes live under `/o/{org_slug}/…` inside the F25 shell (left nav: Overview, Stores, Members, Roles, Audit log, Billing (F03), Developers (F04: org API keys), Settings). All destructive confirmations use the F25 "type to confirm" modal; step-up prompts use the F01 re-auth modal.

### 12.1 Onboarding — Create organization (`/onboarding/organization`)
- Shown after sign-up when the user has no memberships and no pending invitations (pending invitations are listed first with "Accept" buttons).
- Fields: **Organization name** (text, required, 2–80; "Use your company or brand name"), **Organization URL** (slug, prefilled, live availability check with ✓/✗, `/o/` prefix shown), **Data region** (radio cards: EU (Frankfurt) / US (N. Virginia); non-standard regions listed disabled with "Scale plan" badge; helper "Where your stores' data will be stored by default. You can choose per environment later."), **Company size** (select, optional), **Website** (url, optional).
- Submit "Create organization" → `organization.create` → redirect to Create store wizard.
- Validation messages: name empty → "Enter an organization name"; slug taken → "This URL is taken — try acme-shop-2"; slug reserved → "This URL is reserved"; limit → "You already own 10 organizations. Contact support to create more."

### 12.2 Org switcher (header, F25 slot)
- Dropdown: search box (≥ 6 orgs), list of orgs (logo, name, role badge, "Suspended"/"Read-only"/"Scheduled for deletion" pill), "Pending invitations (n)" section with Accept/Decline, footer actions "Create organization", "Organization settings". Keyboard: `⌘K` → "Switch organization…".
- Selecting navigates to `/o/{slug}`; persists `user_preference.last_organization_id` (F25).

### 12.3 Organization overview (`/o/{org}`)
- Header: org logo + name, status banner (F03/F25 banners for read_only/suspended/trial; pending deletion banner with "Restore organization" for owners).
- **Stores grid**: card per visible store: logo/colour avatar, name, environments chips (type colour, status dot, region flag), "Open dashboard" (production) and "…" menu (Open settings, Create environment, Delete store). Empty state: illustration + "Create your first store" (button, requires `org.stores:write`; otherwise "Ask an admin to give you access to a store").
- Side panel: Usage snapshot (F03 widget, needs `org.billing:read_usage`), Members count & pending invitations (link), Recent activity (last 10 audit entries, needs `org.audit_log:read`), Security checklist (MFA enforced? SSO configured? IP allowlist? each with link; only `org.settings:manage_security`).

### 12.4 Create store wizard (modal, 2 steps)
1. **Store details**: Name (required), URL slug (auto), Default region (select from `region.list`, default org default), Description (textarea, optional).
2. **Environments**: Production (always, locked checkbox, "Payments run in live mode once you activate a paid plan"), "Also create a sandbox" (checkbox, default on), Start with: (radio) Empty store / Sample data (select dataset: Fashion (EU), Electronics (US), Grocery (PL), B2B parts) — applies to sandbox only; production always empty.
- Submit → progress view listing environments with provisioning spinners (polls `environment_operation.get`), then "Open store dashboard".
- Errors: plan limit → inline callout "Your plan allows 1 store. Upgrade to Growth to add more." with "Compare plans" link (F03).

### 12.5 Stores list (`/o/{org}/stores`)
- Table columns: Store (avatar + name + slug), Environments (count + type chips), Regions, Created, Status. Sort: name, created. Filter: status. Search: name/slug. Row click → store detail. Bulk actions: none.

### 12.6 Store detail (`/o/{org}/stores/{store}`)
- Tabs: **Environments** (default), **Settings**, **Danger zone**.
- Environments table: Name (+ type badge), Slug / API URL (copy button), Region, Status (dot + text + reason tooltip), Version (+ "Upgrade available" pill), Last activity, Actions menu (Open dashboard, Clone…, Snapshot now, Maintenance mode, Reset…, Delete…). Toolbar: "New environment" (button), "Promote configuration…" (button, enabled when ≥ 2 active envs and entitlement).
- Settings tab form: Name (text), Slug (text with warning "Changes dashboard links only"), Description (textarea), Logo (image upload 256×256, PNG/JPG/SVG/WebP ≤ 1 MB), Colour (swatch picker), Default region (select; helper "Applies to new environments"). Save bar sticky.
- Danger zone: "Delete store" (red) → modal: lists environments with data counts (orders, customers) and live-data warning; checkbox "I understand production data including live orders will be deleted after 7 days" (shown when live data); type store slug; step-up; result banner "Store scheduled for deletion on 9 Dec 2026 — Restore".

### 12.7 New environment (modal from store)
- Fields: **Name** (required), **Type** (segmented: Staging / Development / Sandbox; tooltip explains test-mode payments & allow-listed messaging), **Slug** (auto `{store}-{type}`; shows resulting API host), **Region** (select; default store region; non-standard need plan; cross-region warning when source is in another region), **Start from** (radio): Empty / Sample data (dataset select) / Clone of… (env select → expands clone scope panel §12.8) / Snapshot (select snapshot of this store, same region only), **Release channel** (Stable / Early access), **Colour**.
- Footer: plan usage hint "2 of 3 non-production environments used". Submit → operation progress drawer.

### 12.8 Clone scope panel / Clone wizard (`environment.clone`)
- Step 1 **Source & target**: source env (select), new env name/type/slug/region.
- Step 2 **What to copy**: checkbox list with descriptions and counts from source (fetched via `environment.get` stats):
  - Configuration (locked ✓) — "Settings, channels, taxes, product types & attributes, shipping, payments (test mode, credentials removed), automations (as drafts), templates, webhooks (disabled)…" (expand to see full list).
  - Catalog (12,402 products, 48,210 variants, 9.4 GB media) — sub-toggle "Copy media files" (default on).
  - Inventory levels (requires Catalog).
  - Discounts & vouchers (requires Catalog).
  - Customers (38,112) — disabled with tooltip when target is production or cross-region; when checked shows "Anonymize personal data (recommended)" toggle (default on) and permission note.
  - Orders (102,331) — requires Customers; date filter "Only orders since" (date picker).
- Step 3 **Review**: summary, warnings ("3 payment gateways will be copied in test mode without credentials", "Apps are not copied — 4 apps must be reinstalled"), estimated duration. Button "Clone environment".
- Progress drawer: steps list with per-step progress bars, warnings accordion, "Cancel" (until commit), final "Open environment".

### 12.9 Environment detail (`/o/{org}/environments/{env}`)
Header: name, type badge, status pill, region flag, version, buttons "Open dashboard", "…" (Clone, Snapshot now, Maintenance mode, Upgrade, Reset, Delete). Tabs:
1. **Overview** (reference layout: Saleor Cloud environment page, reviewed 2026-12-02):
   - **Connect** card: rows *Admin API* (GraphQL/REST endpoint, copy button, **"Playground"** button that opens the F04 API explorer authenticated as the current user, 03 C-19), *Storefront API*, *MCP* (URL + "Connect an AI client" instructions), *Dashboard* (URL, copy, primary button **"Open dashboard"**).
   - **Usage** card: orders in this environment this billing period (F03 `orders` meter, environment breakdown) with the footnote "Counted afresh on {period_end}". For sandbox environments, a hint: "API requests count toward the store's plan across all its environments — see Plan and usage" (link to F03).
   - **Requests over time** chart: Admin + Storefront API requests and query cost per bucket (stacked bars; series: requests, query cost; split Admin/Storefront/MCP toggle). Range select: Last 24 hours (hourly) / 7 days / 30 days (default) / 90 days / 12 months (monthly). Source: F04 rate-limit/usage counters aggregated per environment (F03 `api_calls` meter). Empty state: "Nothing counted yet".
   - Status & reason; current operation card; recent operations (5); storefront traffic switch ("Allow storefront traffic" toggle, confirmation when turning off: "Storefront API will reject shopper requests with 401 until re-enabled"); key stats (products, orders 30 d, customers) for users with read perms.
2. **Domains**: table Hostname, Kind (API/Checkout/Media), Status (pill + error tooltip), Certificate (issuer, expires in N days), Primary (star), Actions (Check now, Retry, Set primary, Remove). "Add domain" modal: Hostname (text; validation "Enter a subdomain like api.example.com — apex domains are not supported"), Kind (select). After create: **DNS instructions card** with copyable records table (Type, Name, Value, TTL suggestion 300) and live checklist (TXT ✓/✗, CNAME ✓/✗, CAA ✓/—, Certificate ◌) showing `dns_observed`. Empty state: "Use your own domain for API, hosted checkout and media URLs" + plan badge if 0 allowed.
3. **Operations**: table Type, Status, Requested by, Started, Duration, Result (counts), Warnings count; row → drawer with steps, params, warnings, error, links to snapshot. Filter type/status.
4. **Snapshots**: table Name/kind (Automatic/Manual/Pre-operation/Final), Taken at, Size, Version, Expires, Actions (Restore…, Delete). "Create snapshot" (name input). Restore modal: target (This environment / New environment), toggles "Disable webhooks" / "Disable apps" (default on when target differs), type env slug, step-up; warning "All current data in {env} will be replaced. A safety snapshot is taken first."
5. **Version & maintenance**: current version, release channel select, auto-upgrade minor toggle (disabled for production with tooltip), maintenance window editor (day select, time select 15-min steps in UTC with local-time preview, duration select), Available upgrades list (version, kind, highlights, breaking badge, "Tested on staging ✓" indicator when a sibling env runs it) with "Upgrade…" → modal: when (Now / Next window (date shown) / Pick date-time), expected downtime, breaking-change acknowledgement checkbox; scheduled upgrade card with Cancel. Maintenance mode card: toggle, message (textarea ≤ 500), expected end (date-time picker); while on: banner + "End maintenance".
6. **Settings**: Name, Slug (warning about API host change & 30-day alias), Type (non-production only), Description, Colour.
7. **Danger zone**: Reset (modal: mode radio list with table of what is deleted/kept per mode (§6.7), sample dataset select, type slug, step-up; production with live data → disabled with explanation), Delete environment (modal: data counts, final snapshot checkbox (default on), type slug, step-up; production → "Production can only be deleted together with the store").

### 12.10 Promote configuration wizard (`/o/{org}/stores/{store}/promote`)
- Step 1 **Choose environments**: Source (select, default staging), Target (select, default production), groups (multi-select chips, default all), "Include deletions" toggle (off; warning text). Button "Compare".
- Step 2 **Review changes** (diff view): left sidebar groups with counts by change type (+ create green, ~ update amber, − delete red, ! conflict purple); main list of items: checkbox, change icon, display name, natural key (mono), "depends on" chips; expand row → field-level diff table (Field, Target (current), Source (new)) with JSON patch view for jsonb, child changes nested. Filters: change type, group, selected only; search. Selecting an item auto-selects its dependencies (toast "Also selected 2 required items: Attribute 'Material', Attribute value 'Linen'"); deselecting a dependency shows confirm "3 items depend on this and will be deselected". Conflicts show reason and are unselected by default; secret_required items show "Credentials must be entered in target after promotion".
- Footer: "{n} changes selected" · expiry countdown ("Preview expires in 23 h") · "Apply to production" (primary, danger style when target production) → confirm modal with summary + step-up.
- Step 3 **Result**: per-item status (applied/failed/skipped) with errors; links to target entities; "Rollback" (if allowed) with explanation.
- Empty diff: "Environments are in sync for the selected groups."

### 12.11 Members (`/o/{org}/members`)
- Tabs: **Members**, **Invitations**.
- Members table columns: Member (avatar, name, email, "You" tag), Org role (badge), Store access (summary chips "Acme · Store admin (non-prod)", "+2"), Security (MFA ✓/✗ icon, SSO icon, "outside allowed domains" warning), Source (Invite/SSO-JIT/SCIM icon), Status (Active/Suspended), Last active (relative), Joined. Filters: org role, store, status, MFA (yes/no), source, outside allowed domains. Sort: name, last active, joined. Search: name/email. Bulk actions (checkbox): Change org role…, Add store access…, Suspend, Remove (each escalation-checked per member; partial failures listed). Row menu: View, Edit access, Suspend/Reactivate, Reset MFA (owners), Remove.
- Header button "Invite members" (needs `org.members:invite`); seat usage meter "12 of 15 seats (incl. 2 pending)" + "Add seats" link (F03).
- Invitations table: Email, Org role, Store access, Invited by, Sent (count), Expires (relative; red when < 24 h), Status, Delivery (bounced warning), Actions (Resend, Edit, Revoke — invitation links are never displayed or copyable). Filters: status. Empty state: "No pending invitations".

### 12.12 Invite members modal
- **Emails** (tag input; paste comma/newline separated; validates each; max 50; invalid shown red with reason "Not an allowed domain (acme.com only)", "Already a member", "Already invited").
- **Preset** (select): Admin / Developer / Store manager / Support agent / Viewer / Custom.
- **Organization role** (select of org-level roles; options the actor cannot grant are disabled with tooltip "You can't grant permissions you don't have").
- **Store access** (repeatable rows): Store (select or "All stores") → Environments (select: All / Production only / Non-production only / specific environment) → Role (select store-level roles) → Channels (multi-select, only when a specific environment chosen; plan-gated) → Expires (none / date picker). "Add store access" link.
- **Personal message** (textarea, 500).
- SSO notice when emails match an enforced SSO domain: "These people will join via Acme Okta SSO".
- Submit "Send n invitations" → result toast + list of skipped emails with reasons.

### 12.13 Member detail (`/o/{org}/members/{member}`)
- Header: avatar, name, email, title, status, source, joined, last active.
- Section **Organization role**: select (escalation-checked), Owner badge locked (change via ownership transfer).
- Section **Store access**: table Store, Environments scope, Role, Channels, Expires, Source (Manual/SCIM group "Okta: Support EU"/JIT — managed rows locked with lock icon + tooltip "Managed by your identity provider"), Actions (Edit, Remove). "Add store access".
- Section **Effective permissions** (collapsible): environment select → grouped list of codes with "via" chips (role/assignment) — uses `access.explain`.
- Section **Security**: MFA status, SSO linked, active sessions count (F01; "Sign out everywhere" only for self), "Reset MFA" (owners).
- Section **Admin note** (textarea).
- Danger: Suspend / Reactivate, Remove from organization.

### 12.14 Roles (`/o/{org}/roles`) & role editor
- List: two sections "Organization roles", "Store roles"; columns Name (colour dot), Type (System/Custom), Permissions count, Members count, Actions (View, Duplicate, Edit, Delete). Button "Create role" (gated: plan badge "Growth" when not entitled; counter "3 of 10 custom roles").
- Editor (`/roles/new`, `/roles/{id}`): Name, Description, Colour, Level (Org / Store; immutable after create). Permission matrix grouped by `group_key` (Organization, Catalog, Inventory, Pricing & tax, Discounts, Customers, Orders & fulfillment, Payments, Shipping, Marketing & automation, Loyalty, Content, Analytics, Data (import/export), Developer, Integrations): each group card has rows per resource with checkbox columns per action (Read / Write / Delete / extra actions as named chips), group "select all", sensitive codes marked ⚠ with description tooltip, implied codes auto-checked & greyed with "implied by …". Codes the actor lacks are disabled (escalation). Codes needing an entitlement show plan badge and are disabled. System roles open read-only with "Duplicate to customize".
- Delete modal: if assigned → "Reassign 7 members to:" role select (required).
- Validation: name empty/taken; no permissions selected → "Select at least one permission".

### 12.15 Organization settings
- **General** (`/settings/general`): Logo upload, Name, URL slug (warning once per 30 days), Primary email (with "pending verification" state & resend), Default region (select), Website, Company size, Industry. Read-only: Organization ID (copy), Home region, Created.
- **Security** (`/settings/security`): sections with plan badges and Save per section (each [step-up]):
  - *Multi-factor authentication*: "Require MFA for all members" toggle; grace period (number 0–30 days); allowed methods (checkboxes Authenticator app / Passkeys & security keys; helper "Passkeys only = phishing-resistant"); impact preview "4 members don't have MFA yet — they will be required to set it up by 9 Dec" (link to filtered members list).
  - *Sessions*: idle timeout (select 15 min, 30 min, 1 h, 4 h, 8 h, 12 h (default), 24 h, 3 d, 7 d), absolute lifetime (select 1 h, 8 h, 24 h, 7 d, 14 d, 30 d (default), 90 d); helper "Applies when members access this organization".
  - *IP allowlist*: textarea / tag list of CIDRs with validation per entry ("Not a valid IP range"), "Add my current IP (203.0.113.7)" button, lock-out guard message.
  - *Allowed email domains*: tag input; preview of members outside.
  - *Support access*: toggle "Allow granting temporary access to platform support" + link to F01 support access screen.
  - *Authentication (SSO)*: link card to F01 screen.
- **Danger zone** (`/settings/danger`, Owners): *Transfer ownership* (member select (active, verified, MFA ok), "After transfer, make me" select (Stay owner / Admin / Developer / …), step-up, pending state card with Cancel); *Delete organization* (explains 14-day grace, lists stores/environments and subscription impact, reason textarea, type slug, step-up).
- **Pending deletion screen** (owners during grace): full-page notice with deletion date, "Restore organization" (step-up), "Export audit log", "Billing" links.

### 12.16 Audit log (`/o/{org}/audit-log`)
- Filter bar: date range picker (presets 24 h / 7 d / 30 d / custom; max = retention, older shows upgrade hint), Actor (user picker / API key picker / app picker / "System"), Category (multi), Store, Environment (incl. "Organization-level only"), Operation (autocomplete over known op names with prefix support), Resource type, Resource ID (text), Outcome, IP, "Support sessions only" toggle. Saved views (F25).
- Table columns: Time (local + UTC tooltip), Actor (avatar/key icon + display; impersonation badge "via Support (jane@platform)"), Action (operation, human label e.g. "Updated variant price"), Resource (display + type, link to resource in store dashboard when exists), Environment (badge), Outcome (icon), IP / Country flag. Infinite scroll (cursor). Row → **Detail drawer**: header summary, actor & via details (session, API key name, MCP session, app), request id (copy), changes rendered as field table (Field, Before, After) with JSON patch viewer for jsonb and added/removed chips for arrays, context JSON, raw JSON tab, "Show all changes to this resource" link.
- Toolbar: "Export" (modal: format CSV/JSONL, include changes toggle, current filters summary; plan gate) → toast "We'll email you when the export is ready"; "Streams" link; "Verify integrity" (month select → result).
- Empty state: "No activity matches these filters".
- Resource "History" tab (store dashboard, F25 slot): same table filtered by resource, compact.

### 12.17 Audit streams (`/o/{org}/audit-log/streams`)
- List: Name, Destination (icon + host/bucket), Format, Filter summary, Status (pill; failing shows last error), Last delivered, Actions (Edit, Test, Pause/Resume, Delete). "Create stream" (plan gate; max 3).
- Create/edit form: Name, Destination type (radio cards), type-specific fields (§5.18.1) + Secret (password input, write-only "•••• 4f2a" after save), Format (JSONL / OCSF), Filter (categories multi, environment types multi, stores multi), Backfill from (date picker, ≤ retention). "Send test event" button showing result (status code, latency, error). Save requires successful test + step-up.

### 12.18 Invitation accept page (`/invitations/accept?token=…`)
- Unauthenticated: card with org logo/name, "{inviter} invited you to join {org} as {role summary}", email (masked), buttons: "Create account" (if no user for email → sign-up with email locked) or "Sign in to accept" (existing user); SSO-required → "Continue with {IdP}". "Decline" link.
- Authenticated with matching email: Accept / Decline buttons; after accept → redirect to org overview with toast; dropped assignments listed in a callout.
- Mismatch: "This invitation was sent to j•••@acme.com. You're signed in as anna@gmail.com." Buttons "Switch account", "Sign out".
- Expired/revoked/accepted states: friendly message + "Ask {inviter} to send a new invitation".

### 12.19 Ownership acceptance page (`/ownership/accept?token=…`)
- Card: "{owner} wants to make you the owner of {org}. Owners are responsible for billing and can delete the organization." Accept (step-up) / Decline.

### 12.20 Keyboard & AI affordances
- `⌘K` actions: "Create environment", "Clone production to staging", "Invite member", "Open audit log for <resource>", "Switch organization".
- MCP-backed assistant (F25) can draft invitations and promotion selections; any destructive or step-up action requires the user to click the final confirmation.

### 12.21 Store-dashboard surfaces (03 C-21)

Saleor exposes backups and staff inside the store's Configuration page (reference screenshot, reviewed 2026-12-02). The objects stay org-level (F02 owns them, same ops, same permissions), but the **store dashboard** gets these screens, scoped to the current store and environment, so merchants don't have to switch dashboards. All actions call the ops already defined in §9. No new tables.

**Configuration › Snapshots & data** (`/settings/snapshots`; visible with `org.environments:read`):
- *Automatic backups* card: schedule (daily 03:00 region time for production / weekly for others / "Not included in your plan" with an upgrade link when `backups.retention_days` is 0), retention (`backups.retention_days`), last and next run.
- *Snapshots* table: same as §12.9 tab 4 (kind, taken at, size, version, expires, Restore…, Delete), filtered to this environment; **Create snapshot** (name).
- *Restore*: modal as §12.9 (this environment / new environment, disable webhooks/apps toggles, type the environment slug, step-up).
- *Reset data*: modes table from BR-F02-65 with what is deleted and what is kept; sample-dataset select; type slug; step-up. Production with live transactions → disabled with the reason.
- *Copy this environment*: opens the clone wizard (§12.8) in the org dashboard with this environment preselected as the source.
- *Export everything*: link to F23 full export.
- Running operations appear in the header job tracker and the "Tasks in progress" tray (C-19 e). While one runs, every button shows "Another operation is running" (BR-F02-53).

**Configuration › Staff members** (`/settings/staff`; visible with `org.members:read`):
- Table of members with access to **this store** (`member.list` with `store_id`): Member, Role(s) for this store (from `role_assignment` scoped to the store, or inherited from the org role, badge "Org-wide"), Environments (all / non-production only), Channel restrictions, MFA, Last active, Status.
- **Invite to this store** (`org.members:invite`): the §12.12 invite modal with the store assignment preset; the org role defaults to *Member*.
- **Edit access** drawer: add, change or remove role assignments **for this store only** (escalation check §8.4; `SELF_DEMOTION` rules apply). Org role, suspension and removal from the organization are links to the org member page (§12.13).
- **Remove from store**: deletes this store's assignments only; the person stays an org member (confirm text says so).

**Configuration › Roles & permissions** (`/settings/roles`; Saleor calls these "Permission groups"; visible with `org.roles:read`):
- List of system and custom roles with the number of members holding each role **in this store**; role detail shows the permission matrix (§11.2) read-only, plus channel restrictions on assignments.
- Create/edit custom role (`org.roles:write`, entitlement `custom_roles.enabled`) opens the §12.14 role editor. Banner: "Roles are shared by all stores in {org}. Changes apply everywhere this role is assigned."

---

## 13. Edge cases & failure modes

| # | Situation | Behaviour |
|---|---|---|
| E1 | Two admins remove the last two other Owners concurrently, leaving none | Owner-count check runs under `SELECT … FOR UPDATE` on the org row inside the transaction; second commit fails `LAST_OWNER`. |
| E2 | Invitation accepted after the inviter lost `org.members:invite` or the assigned role was edited to include more permissions | Accept applies the **current** role definition; escalation was checked at send time only (documented). Admins can review via `member.role_changed` notifications. Invitations whose inviter was removed remain valid (OQ-F02-07). |
| E3 | User has pending invitation and also joins via SSO JIT | Invitation auto-revoked (`superseded`), JIT assignments apply; admin notified with the invitation's intended assignments so they can add manually. |
| E4 | Channel deleted that is the only channel in an assignment | Assignment deleted (never widened); member emailed. |
| E5 | Store deleted while a member's only access was to that store | Member keeps org role (Member) — sees empty overview with "You don't have access to any store". |
| E6 | Clone fails mid-way (e.g. storage outage) | Target env `failed`; retry resumes from last completed provider step using persisted id_map; delete removes partial data. Source unaffected. |
| E7 | Source env deleted/reset requested while clone/promotion reading it | Rejected `OPERATION_IN_PROGRESS` (source lock BR-F02-53). |
| E8 | Promotion preview older than 24 h or target modified after preview | Apply rejected `EXPIRED`; per-item version check marks changed items `failed CONFLICT`. |
| E9 | Promotion item depends on an entity deleted in target after preview | Item fails `missing_dependency`; dependants `skipped`. |
| E10 | Natural-key collision (two source attributes map to same target slug after rename) | Item `conflict` (`natural_key_collision`), excluded by default. |
| E11 | Reset of production that never had live payments but has test orders | Allowed (`has_live_transactions = false`) with step-up and slug confirmation. |
| E12 | First live transaction arrives while a production reset is queued | Reset op re-checks `has_live_transactions` at start → fails `LIVE_DATA_PROTECTED`. |
| E13 | Restore of a snapshot taken on an older platform version | Snapshot data migrated to current version during restore (op step `migrate`); snapshots from a **newer** version than target → target upgraded first. |
| E14 | Upgrade window missed because another op was running | Upgrade rescheduled to next window; after 3 misses owners notified; security patches forced within 72 h by pausing non-critical ops queue. |
| E15 | Upgrade fails health checks | Automatic rollback from pre-op snapshot; env stays on old version; incident note on Operations tab. |
| E16 | DNS provider strips TXT after verification | Warning only; CNAME check continues; renewals still work (ACME TLS-ALPN). |
| E17 | Customer points `api.acme.com` CNAME but CAA lists only another CA | `failed CAA_FORBIDS_ISSUER` with instructions to add `0 issue "letsencrypt.org"` (or platform CA list). |
| E18 | Same hostname added by another org (domain takeover attempt) | Second org gets `HOSTNAME_TAKEN` only once the first has it `active`; if first is still pending, the org that first passes TXT verification wins; the other fails. |
| E19 | Audit stream destination down for 3 days | Status `failing` after 24 h; entries keep accumulating; on recovery the backlog is delivered in order from cursor (retention permitting). |
| E20 | Audit retention reduced by downgrade | 14-day notice with export link; then purge to new retention. |
| E21 | Audit write fails (DB error) | The whole mutation transaction rolls back — no unaudited mutation is possible (same transaction). |
| E22 | Very large bulk operation (500 k items) | Single summary audit entry + per-item results in F23 `bulk_operation_item`; audit links to it. |
| E23 | Member suspended while having an active MCP session / PAT | F04 revokes org-scoped tokens on `member.suspended`; in-flight requests finish; next request 403. |
| E24 | User email changed (F01) while invitation pending for old email | Invitation remains bound to old email; user must ask for resend to new email (mismatch error explains). |
| E25 | Org in `read_only` tries to invite | `ORG_READ_ONLY` (invitations blocked per F03 §13.1); member removal still allowed. |
| E26 | Admin edits a custom role they hold, removing `org.members:write` from it, but also hold it via another role | Allowed (effective set unchanged); otherwise `SELF_DEMOTION`. |
| E27 | Org deletion requested while an environment operation is running | Deletion accepted; running op allowed to finish (or canceled if cancelable); new ops blocked by `ORG_PENDING_DELETION`. |
| E28 | Cancel org deletion after F03 already issued final invoice | Org restored to previous status; F03 reactivation flow requires choosing a plan if the subscription is `expired`; org is `read_only (no_active_plan)` until a plan is chosen. |
| E29 | Environment slug changed twice within 30 days | Only the latest previous slug is aliased; the older alias stops immediately (warning in UI). |
| E30 | Region becomes `limited` | Existing envs unaffected; new env creation in that region `REGION_NOT_AVAILABLE`. |
| E31 | IP allowlist set and every owner's IP changes (lock-out) | No self-service bypass (F01 E17/Q5): the `IP_NOT_ALLOWED` page shows the caller's IP and "Contact support"; platform support, after owner identity verification, adds the IP via platform console (`organization.update_security_policy` with actor `platform_support`, audited, all owners emailed). Prevention: BR-F02-05 lock-out guard + UI warning when only one owner's IP range is covered. |
| E32 | `environment_types` restriction on an assignment and a new environment type added later | Assignment applies automatically to new envs of matching types (dynamic). |
| E33 | Custom role over plan limit after downgrade | Existing custom roles keep working; creating new or assigning existing custom roles to more members → `PLAN_LIMIT_EXCEEDED` / `FEATURE_NOT_IN_PLAN`. |
| E34 | Permission catalog adds new code in a release | System roles updated per matrix; custom roles unchanged (UI "New permissions available" badge on role editor). |

---

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Authorization latency | `authorize()` p99 < 2 ms with warm cache; effective-permission computation cold p99 < 20 ms (≤ 50 assignments); cache invalidation propagation p99 < 2 s. |
| Org dashboard APIs | Lists p95 < 300 ms; `audit_log.list` p95 < 500 ms for 30-day window on 50 M-row orgs (index-only scans with cursor). |
| Provisioning | Empty env p95 < 60 s; sample data p95 < 3 min; clone 10 k products / 50 k variants / 20 k assets p95 < 15 min; reset `business_data` 1 M orders p95 < 30 min. |
| Snapshot/restore | Snapshot of 50 GB env p95 < 20 min (online, no downtime); restore p95 < 45 min (maintenance). RPO production: 24 h via snapshots + continuous PITR in data plane (7 days, platform-internal); RTO for restore ≤ 1 h. |
| Promotion | Preview of 5 k items p95 < 60 s; apply p95 < 2 min; maintenance during apply ≤ apply duration (hot groups: none). |
| Domains | DNS check result in UI ≤ 1 min after records propagate (first-hour schedule); certificate issuance p95 < 5 min after verification. |
| Audit | Write overhead < 1 ms per mutation; ingestion into list visible ≤ 2 s; stream delivery ≤ 60 s p95; integrity verification job daily. Partitioned monthly; per-region storage (env entries in env region; org entries in home region). |
| Retention | Audit per plan (F03); `environment_operation` 13 months; `config_promotion_item` 90 days; `environment_entity_link` lifetime of both envs; invitations: non-pending purged after 90 days; tombstones indefinitely (minimal). |
| Security | All F02 mutations audited; destructive & privilege ops step-up; invitation/ownership tokens 256-bit, hashed; no invitation link ever shown in UI or API; SSRF guards for stream destinations; secrets in KMS (`secret_ref`); org-specific KMS keys for snapshots; region isolation enforced in data plane (no cross-region query paths except billing aggregates and the org-level control plane in home region). |
| Privacy | Audit `changes` contain personal data only to the extent the resource does; erasure (F14 GDPR) **does not** rewrite audit entries — instead audit values for erased customers are masked at read time via an erasure registry (`customer_id` list) and fully purged at retention end (documented legal basis: legitimate interest / legal obligation). |
| Availability | Control plane (org/member/role) 99.95 %; authorization path must continue on cached grants for ≤ 10 min if the control-plane DB is unavailable (fail-closed for writes to F02 tables, fail-open with cache for authorization reads). |
| Scale limits | Members per org 5 000 (Enterprise contract higher); stores per org per plan; environments per store 1 + plan; role assignments per member 50; custom roles 200 max (platform); audit streams 3; domains per env 10; snapshots manual 10/env. |
| Accessibility & i18n | WCAG 2.2 AA; all F26 usable UI locales (F01 `dashboard_language`); activity and audit sentences stored as `{message_key, params}` and rendered per viewer (F26 BR-F26-22). |

---

## 15. Acceptance criteria

- **AC-F02-01** Given a verified user with no orgs, When they submit "Create organization" with name "Acme", region EU, Then an org with slug `acme` exists, they are its only Owner, 11 system roles are seeded, F03 shows a 14-day trial subscription, and an audit entry `organization.create` exists.
- **AC-F02-02** Given an org with one Owner, When that Owner tries to change their org role to Admin, Then the request fails with `SELF_DEMOTION`; When another Admin tries to remove the Owner, Then it fails with `LAST_OWNER`.
- **AC-F02-03** Given Owner A requests ownership transfer to member B with "make me Admin", When B accepts within 72 h, Then B's org role is Owner, A's is Admin, both receive emails, and `organization.ownership_transferred` is emitted; When B does not accept within 72 h, Then the transfer expires and nothing changes.
- **AC-F02-04** Given an Admin holding Store admin only on store S1, When they invite a user with Store admin on store S2, Then `PRIVILEGE_ESCALATION` with `details.context` naming S2 is returned and no invitation is created.
- **AC-F02-05** Given a Catalog manager assignment restricted to `environment_types = [staging]`, When the member calls `product.update` in production, Then `PERMISSION_DENIED`; in staging, Then success.
- **AC-F02-06** Given a Customer support assignment on production with `channel_ids = [PL]`, When the member lists orders, Then only orders with channel PL are returned and total counts reflect only PL; When they fetch a DE order by id, Then `NOT_FOUND`; When they call analytics sales summary, Then only PL data is aggregated.
- **AC-F02-07** Given a member has two assignments granting `orders:read` — one restricted to PL, one unrestricted — When resolving, Then `orders:read` is unrestricted.
- **AC-F02-08** Given an org on a plan with `staff_seats.max = 5`, 4 active members and 1 pending invitation, When an admin invites 1 more, Then `PLAN_LIMIT_EXCEEDED` with `details.entitlement_key = staff_seats.max`; When a member is suspended, Then inviting 1 succeeds.
- **AC-F02-09** Given an invitation for `jan@acme.com`, When `anna@acme.com` (signed in) opens the link and accepts, Then `INVITATION_EMAIL_MISMATCH`; When Jan signs up from the link, Then his email is verified without a separate email and he becomes a member with the invited assignments.
- **AC-F02-10** Given an org with enforced SSO for `acme.com`, When Jan accepts an invitation while signed in with password, Then `SSO_REQUIRED` with the connection id, and after SSO sign-in acceptance succeeds.
- **AC-F02-11** Given `allowed_email_domains = [acme.com]`, When inviting `x@gmail.com`, Then that email is skipped with `EMAIL_DOMAIN_NOT_ALLOWED`.
- **AC-F02-12** Given an invitation was resent 5 times, When resend is attempted again, Then `LIMIT_REACHED`; each resend invalidates the previous link.
- **AC-F02-13** Given the security policy screen, When an Owner saves an IP allowlist that excludes their current IP, Then `INVALID` (field `ip_allowlist`) and nothing changes.
- **AC-F02-14** Given a store with production, When a user tries to create a second production environment, Then `PRODUCTION_ENVIRONMENT_EXISTS`.
- **AC-F02-15** Given plan limit 2 non-production envs per store with 2 existing, When creating a third, Then `PLAN_LIMIT_EXCEEDED`.
- **AC-F02-16** Given production with catalog, customers and a Stripe gateway, When cloning into a new staging env with scopes configuration + catalog, Then staging contains the same products/variants/prices/media references, no customers or orders, the gateway exists in test mode without credentials (warning `SECRET_STRIPPED`), webhooks exist inactive with new secrets, apps are not installed, and `environment_entity_link` rows exist for configuration entities.
- **AC-F02-17** Given a clone with customers + orders (anonymize on) into sandbox, Then no customer email in sandbox equals any production email, postal codes/countries are preserved, and order totals equal source totals.
- **AC-F02-18** Given a cross-region clone request including customers, Then `CROSS_REGION_NOT_ALLOWED`.
- **AC-F02-19** Given a sandbox with orders and customers, When reset with mode `business_data`, Then customers/orders/checkouts/messages are gone, catalog & config remain, a pre-operation snapshot exists, and `environment.reset` is emitted.
- **AC-F02-20** Given production with `has_live_transactions = true`, When any reset is requested, Then `LIVE_DATA_PROTECTED`.
- **AC-F02-21** Given a manual snapshot S of staging, When a bad import is done and staging is restored from S, Then all staging data equals the state at S, customers must sign in again, and a pre-operation snapshot of the bad state exists for 7 days.
- **AC-F02-22** Given staging where an attribute "Material" was added and assigned to product type "Shirt", and a shipping rate changed, When previewing promotion to production, Then the diff contains create(attribute Material), update(product_type Shirt: attributes added "material"), update(shipping_method …: price) with field diffs; When only the product type is selected, Then the attribute is auto-selected; When applied, Then production contains both, links are recorded, a pre-apply snapshot exists, and audit entries per item exist.
- **AC-F02-23** Given a promotion preview and a production admin edits the same shipping method after preview, When applying, Then that item fails `CONFLICT` and others apply.
- **AC-F02-24** Given a journey promoted to production, Then it exists as a draft version and is not running.
- **AC-F02-25** Given an environment deletion request, Then status is `pending_deletion` with date +7 d, APIs return `ENVIRONMENT_NOT_ACTIVE`, and cancel within grace returns it to `active` with data intact; after 7 days data is purged and `environment.deleted` emitted.
- **AC-F02-26** Given org deletion requested by the Owner, Then all environments are suspended, storefront returns `ENVIRONMENT_SUSPENDED`, non-owners cannot access the org, and after `organization.cancel_deletion` within 14 days all environments return to their previous statuses.
- **AC-F02-27** Given a custom domain `api.acme.com` added with correct TXT and CNAME, Then within 5 minutes status is `active`, a certificate exists, and the Admin API answers on `https://api.acme.com`; Given CNAME is removed for 72 h, Then status becomes `failed` and owners are emailed.
- **AC-F02-28** Given a staging env with `auto_upgrade_minor = true` and a minor release available 7+ days, When its maintenance window starts, Then an upgrade op runs and the env reports the new version; production is not upgraded automatically.
- **AC-F02-29** Given maintenance mode on staging, Then Storefront API returns `MAINTENANCE` with `Retry-After`, a Developer with `org.environments:write` can use the dashboard, and async webhooks resume after maintenance ends with no lost events.
- **AC-F02-30** Given any product price update via MCP, Then an audit entry exists with actor user, `mcp_session_id`, `changes.price_amount {old,new}`, in the same transaction as the change.
- **AC-F02-31** Given an org on a plan with 30-day audit retention, When listing entries older than 30 days, Then `INVALID` (range beyond retention) and entries older than 30 days are purged by the daily job.
- **AC-F02-32** Given an HTTPS audit stream, When a mutation occurs, Then within 60 s the destination receives a gzip NDJSON batch with a valid `X-Platform-Signature`; Given the destination returns 500 for 24 h, Then the stream becomes `failing` and owners are notified.
- **AC-F02-33** Given a support impersonation session (F01), Then every mutation audit entry has `impersonator_user_id` and `support_access_grant_id`, and the audit log filter "Support sessions only" returns them.
- **AC-F02-34** Given a custom role editor opened by an Admin, Then all codes are selectable; opened by a member with `org.roles:write` but without `orders:refund`, Then `orders:refund` is disabled and an API attempt including it returns `PRIVILEGE_ESCALATION`.
- **AC-F02-35** Given a role assignment with `expires_at` tomorrow, When it expires, Then the assignment is deleted within 1 minute, the member loses access within 60 s, and `member.role_changed` with reason `expired` is emitted.
- **AC-F02-36** Given a channel is deleted (F05), Then assignments restricted only to that channel are deleted (not widened) and affected members are notified.
- **AC-F02-37** Given an org downgraded from a plan with custom roles to one without, Then existing custom roles keep working, and creating a new custom role returns `FEATURE_NOT_IN_PLAN`.

---

## 16. Build slices

| Slice | Scope | Depends on |
|---|---|---|
| **F02.1** Core tenancy schema | Tables `organization`, `organization_member`, `store`, `environment` (status, type, region), `region` seed, `platform_release` seed; RLS/tenancy helpers (`environment_id` context), slug generator, reserved list | F01.1 (user_account) |
| **F02.2** Organization CRUD & switcher | `organization.create/get/update/list_mine`, system role seeding stub, onboarding screen, org switcher, org overview skeleton, `organization.created` event | F02.1, F04 event bus core, F25 shell |
| **F02.3** Permission catalog & roles | `permission` seed (§11.2), `role`, `role_permission`, system role seeding per org with matrices, `permission.list`, `role.list/get`, role editor read-only view | F02.2 |
| **F02.4** Role assignments & resolution | `role_assignment`, §8.1 resolver + cache + invalidation, §8.2 `authorize()` library for all modules, `access.my_permissions/check/explain`, channel-filter contract helpers (§8.3) | F02.3 |
| **F02.5** Members management | `member.list/get/update_roles/add/remove_assignment/suspend/reactivate/remove/leave/update_profile`, escalation & protections (§8.4, BR-F02-30…39), expiry sweeper, members UI, member detail | F02.4, F03.x `entitlements.check` stub |
| **F02.6** Invitations | `invitation` table & ops, accept/decline flows (§8.5) incl. new-user path with F01, SSO-required path, emails, seat checks, invitations UI & accept page | F02.5, F01 sign-up, F01 SSO discovery (for SSO path) |
| **F02.7** Custom roles | `role.create/update/duplicate/delete` with escalation, entitlement gates, editor UI | F02.4, F03 entitlements |
| **F02.8** Internal provisioning ops | `member.provision`, `role_assignment.sync`, `organization.owner_count`, `member.reset_mfa` | F02.5, F01 SCIM/JIT slices consume |
| **F02.9** Security policy & ownership | `organization.update_security_policy` (+preview, lock-out guards), ownership transfer request/accept/cancel, security settings UI | F02.5, F01 step-up |
| **F02.10** Audit write path | `audit_log_entry` partitioned table, `audit.write()` library with diff builder + hash chain, same-transaction contract; regional storage routing | F02.1 |
| **F02.11** Audit UI & export | `audit_log.list/get/list_for_resource/export/verify_integrity`, audit log screen, detail drawer, resource History tab component, retention purge job | F02.10, F23 not required (own export worker) |
| **F02.12** Audit streaming | `audit_log_stream` + delivery workers for https/s3/gcs/azure/datadog/splunk, test endpoint, failure states & notifications, UI | F02.11 |
| **F02.13** Store & environment provisioning | `store.create/update/list/get`, `environment.create` (empty/sample), `environment_operation` engine (leases, steps, progress), provider registry interface (§8.6) + `seed()` orchestration, provisioning UI | F02.4, F05.1 (store_settings seed), F04 gateway routes |
| **F02.14** Environment lifecycle | `environment.update/change_type/set_maintenance/resume/delete/cancel_deletion/retry_provision`, status machine, internal `set_status/schedule_deletion`, deletion & purge sweepers (§8.9), store deletion, org deletion & cancel (§6.1), env detail UI tabs Overview/Settings/Danger | F02.13 |
| **F02.15** Snapshots & restore | `environment_snapshot` ops, automatic schedules, pre-operation snapshots, restore same/new env, Snapshots UI | F02.14, data-plane backup primitives |
| **F02.16** Reset | Reset modes via provider `reset()`, sample datasets (F23 import), production protection | F02.15 (pre-op snapshot), all module providers implementing `reset()` |
| **F02.17** Clone | Clone engine (§8.6.1), scopes, secret stripping, anonymization (§8.6.3), cross-region rules, entity links, clone wizard UI | F02.13, module providers `export/import` (can roll out module by module; missing providers listed as "not cloned yet" warnings) |
| **F02.18** Configuration promotion | Preview/diff engine (§8.7), items API, selection with dependency cascade, apply with version checks, rollback, wizard UI | F02.17 (links), F02.15, providers `natural_key/diff/apply` |
| **F02.19** Custom domains | `environment_domain` ops, DNS checker, ACME issuance/renewal, edge binding, Domains UI | F02.14, F04 gateway/edge |
| **F02.20** Versions & upgrades | `platform_release` admin ops (platform console), upgrade scheduler (§8.10), maintenance windows, EOL handling, Version UI | F02.15 (pre-upgrade snapshot), F02.14 |
| **F02.21** MCP & polish | MCP tool annotations, `environment_wait_for_operation`, ⌘K actions, security checklist widget, overview activity feed | F02.2–F02.20, F04 MCP core |
| **F02.22** Store role templates *(v1.1)* | Template catalog in §11.3 (Fulfillment & warehouse, Content editor, Discounts & gift cards, Pricing & taxes, Payments & refunds, Translator, Automation manager, Integrations & apps, Checkout & channels) as versioned seed data; *Create role → Start from template* in §12.14 (copies into a custom role, editable); `role.list_templates` read op; template permission sets validated against the §11.2 catalog in CI | F02.5 roles, F02.21 |

Parallelism: after F02.4, slices F02.5–F02.9, F02.10–F02.12 and F02.13–F02.14 can be built in parallel; F02.15–F02.20 in parallel after F02.14.

---

## 17. Open questions

| # | Question | Proposed default |
|---|---|---|
| OQ-F02-01 | Org-level events (`organization.*`, `member.*`, `environment.*`, `audit_log.*`, F01 `user.*`/`sso.*`, F03 `billing.*`) have no delivery target: F04 `webhook_endpoint` is environment-scoped. | Add org-level webhook endpoints in F04 (`webhook_endpoint.environment_id NULL` for org scope, permission `org.api_keys:write`), or rely on audit streams for SIEM use cases. Decision needed jointly with F01/F03/F04. |
| OQ-F02-02 | Permission catalog reconciliation: module docs written in parallel may define codes not in §11.2 (or reference codes differently, e.g. F07 mentions `inventory:write` while F10 defines `inventory:adjust`). | Module docs are authoritative for their resource's codes; F02 §11.2 is regenerated from module docs during spec review. **Resolved 2026-12-02:** see §11.2.3. |
| OQ-F02-03 | NEW tables not in registry: `region` (G), `platform_release` (G, `prv`), `environment_snapshot` (O, `snp`), `environment_entity_link` (O), `config_promotion_item` (O), `audit_log_stream` (O, `als`). | Add to 02-entity-registry §2 F02. |
| OQ-F02-04 | Should store-level admins be able to manage staff of their own store (delegated administration) without org-level `org.members:write`? Saleor's MANAGE_STAFF is per instance. | v1: no; add store-scoped `org.members:write` via assignment scope in v2 (assignment `scope_type = store` for org-level codes). |
| OQ-F02-05 | "Promote sandbox to production" (Saleor) / environment **swap** (make staging the new production): useful pre-launch. | v1 not supported (config promotion + catalog clone cover it); v2 `environment.swap_production` allowed only when production `has_live_transactions = false`. |
| OQ-F02-06 | Warehouse-scoped staff (restrict order managers to fulfill only from warehouse X). | Out of v1; model would add `role_assignment.warehouse_ids`. |
| OQ-F02-07 | Should pending invitations be revoked automatically when the inviter is removed or loses `org.members:invite`? | No (business continuity); admins see "Invited by (removed user)". |
| OQ-F02-08 | Snapshot download / BYO backup (export full env dump) for enterprises. | v1 no; F23 exports cover data portability; Enterprise "dump to customer bucket" v2. |
| OQ-F02-09 | Partial (configuration-only) rollback of a promotion. | v1 full-environment restore only (BR-F02-73); v2 inverse-diff rollback using stored before-images in `config_promotion_item`. |
| OQ-F02-10 | Org-level events need an outbox: `domain_event` is environment-scoped (`environment_id` NOT NULL). | **Resolved in F02.2:** `organization_event` (O, `tenantIsolation('organization')`, same columns as `domain_event` minus environment/channel) plus `organization_event_subject_counter`; written by `emitOrganizationEvent` (`@commerce/events`) in the business transaction. Relay and delivery stay open under OQ-F02-01. |
| OQ-F02-11 | F02.2 deviations from §9.1/§12. | (a) `organization.create` accepts only the standard region of a jurisdiction until the entitlement port (F03) exists; other regions answer `REGION_NOT_AVAILABLE`. (b) Slug-change cooldown, previous slug and pending primary email live in `organization.private_metadata` (`slug_changed_at`, `previous_slug`, `previous_slug_expires_at`, `pending_primary_email`); no dedicated columns. (c) Primary-email verification link and logo upload are not built (F01 mailer, F09). (d) Audit writes go through the `AuditWriter` port; `DatabaseAuditWriter` (F02.10) is the default. |
| OQ-F02-10 | Org home region for users in other jurisdictions (UK, APAC) — control plane only in EU/US? | v1: control plane in `eu-central` and `us-east` only; UK/APAC orgs choose one; environment data still regional. |
| OQ-F02-11 | Field-level permissions (e.g. hide customer phone from support). | Out of v1; only `products:read_cost` style dedicated codes. |
| OQ-F02-12 | Audit entries containing PII of erased customers: mask-at-read (proposed) vs rewrite. | Mask-at-read + purge at retention (§14 Privacy); legal review required. |
| OQ-F02-13 | Hosted storefront domains (`storefront` kind) if the platform ever hosts storefronts (Saleor "Engine"). | Reserved enum value in v2; not in v1. |
