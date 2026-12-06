# F01 — Identity & Authentication (platform / dashboard users)

> **Spec review (2026-12-02):** all modules implement platform interfaces S-01…S-11 in `../03-cross-module-contracts.md`. Contracts and decisions that amend this doc: **S-01…S-11, C-22**. Where they conflict with this doc, 03 wins.

> **Amended 2026-12-04 by `../06-auth-and-tenancy.md`:** staff sessions are Better Auth server-side sessions with one opaque token in a cookie. Access tokens, refresh tokens, refresh rotation, `auth.refresh` and the revoked-session deny-list are removed. The affected text below is already rewritten and marked *(amended)*; 06 §8.1 lists it. Where this doc and 06 conflict, 06 wins.

> **Module:** F01 · **Layer:** 0 Platform core · **Dashboard:** Organization (auth screens, personal account, org SSO settings) · **Status:** Draft v0.1
> **Normative references:** `01-conventions.md`, `02-entity-registry.md` (§2 F01 tables, §5 resources). Shared contract with F02/F03: organization security-policy columns, `evaluate_org_access`, error codes, permission codes, events (all repeated here where used).

---

## 1. Summary

### 1.1 Purpose
F01 gives **platform users** (merchant staff, agency developers, platform support staff) a secure identity used across the Organization dashboard, the Store dashboard, the CLI and MCP clients (via F04 personal access tokens / OAuth, which reference `user_account`). It owns how a person proves who they are, how long that proof is valid, which second factors they hold, how organizations federate identity to their IdP (SSO/SCIM), and how platform support may act on an org's behalf with consent.

### 1.2 In scope
| Area | Capabilities |
|---|---|
| Sign-up & sign-in | Email + password; passwordless magic link; social OAuth (Google, GitHub, Microsoft/Entra ID personal+work); SSO discovery by email domain; invitation-driven sign-up (token from F02) |
| Email | Verification on sign-up, re-send, email change (verify new + notify old, revert link) |
| Passwords | Policy (length, entropy score, no-reuse of last 5), breached-password check (HIBP k-anonymity), reset flow, set password for social/SSO-only users |
| Abuse protection | Rate limiting per IP / per account / per email, progressive backoff, account lockout, credential-stuffing detection, generic error messages, CAPTCHA hook (provider-agnostic, rendered by the dashboard; never solved by agents) |
| MFA | TOTP (RFC 6238), WebAuthn security keys & passkeys (also usable as passwordless primary factor), recovery codes (10 × one-time), SMS backup factor (optional, off by default), org-enforced MFA with grace period |
| Sessions | Device list with metadata, revoke one / all others / all, idle & absolute lifetimes (platform + org policy), server-side sessions with immediate revocation (06 §5), step-up re-authentication for sensitive operations |
| Enterprise identity | Per-org SSO connections (SAML 2.0, OIDC), verified email domains (DNS TXT), "enforce SSO" with owner break-glass, JIT provisioning with attribute/group → role mapping, SCIM 2.0 `/Users` + `/Groups` provisioning mapped to F02 roles |
| Profile | Full name, phone, avatar, locale, timezone, dashboard language, date/number format preference, connected login providers |
| Account lifecycle | Disable (platform), self-deletion (blocked while sole owner of any org), deletion grace & anonymization |
| Support impersonation | Org-granted, time-boxed (1–72 h), scope read-only or full, reason required, banner in UI, every action audited with impersonator |
| Security telemetry | `security_event` log, new-device sign-in email, suspicious activity detection (impossible travel, new country), user-visible "Security activity" |

### 1.3 Out of scope
- Shopper (storefront customer) authentication → **F14** (`customer_credential`, `customer_session`, …).
- API keys, personal access tokens, OAuth 2.1 authorization server for MCP/third-party clients → **F04** (they *consume* F01 sessions for user consent and step-up).
- Organization membership, roles, invitations, permission evaluation, audit log storage → **F02** (F01 calls into F02 for membership & role assignment when JIT/SCIM provisions).
- Plan gating values → **F03** (F01 checks entitlement keys `security.sso`, `security.scim`, `security.mfa_enforcement`, `security.ip_allowlist`, `security.session_policy`, `support_access.enabled`).
- Platform-internal admin console UI (platform staff tooling) except the impersonation contract.

---

## 2. Dependencies

| Direction | Module | What |
|---|---|---|
| Requires | — | F01 is the first module built; it needs only platform infrastructure: KMS/secret store (`secret_ref`), platform mailer (transactional email, not F19), object storage (avatars), a low-latency counter store for rate limiting, DNS resolver for TXT verification |
| Requires (soft, later slices) | F02 | `organization` (security-policy columns), `organization_member`, `role`, `role_assignment`, `invitation`, `audit_log_entry`. Slices F01.1–F01.6 work without F02 (user-only); F01.7+ need F02 |
| Requires (soft) | F03 | `entitlements.check(org, key)` for SSO/SCIM/MFA enforcement/IP allowlist/support access gating |
| Consumed by | F02 | `user_account`, `evaluate_org_access`, step-up guard, "sole owner" check callback, JIT/SCIM provisioning calls F02 `member.provision` |
| Consumed by | F04 | `user_account` as principal of PATs & OAuth grants; session-based consent screens; step-up for key creation/reveal; MCP sessions acting for a user inherit `evaluate_org_access` |
| Consumed by | F25 | Auth screens are rendered inside the shell; `user_account.dashboard_language`, `timezone`, `locale`; header user menu; impersonation banner |
| Consumed by | all store modules | `actor_ref` with `type=user` resolves to `user_account.id`; display name/avatar for timelines |

---

## 3. Concepts & glossary

| Term | Definition |
|---|---|
| **User** | A row in `user_account`. Global (not org-scoped). One email = one user. A user may belong to many orgs (F02). |
| **Credential / login method** | A way to prove identity: `password` (the `credential` row in `user_identity`, 06 §5.3), `magic_link` (via `user_token`), `oauth:<provider>` / `saml` / `oidc` (via `user_identity`), `passkey` (via `user_mfa_factor` of type `webauthn` with `is_passwordless=true`). |
| **Identity** | Link between a user and an external IdP subject (`user_identity`): `(provider, provider_subject)` unique. |
| **Primary authentication (AAL1)** | First factor completed (password, magic link, social, SSO). |
| **MFA / AAL2** | Second factor completed in the same session: TOTP, WebAuthn, recovery code, SMS. A passkey sign-in (user-verifying authenticator) counts as AAL2 on its own. SSO sign-in counts as AAL2 only if the IdP asserts MFA (`amr` contains `mfa`/`otp`/`hwk`, or SAML `AuthnContextClassRef` in the configured MFA list) and `sso_connection.trust_idp_mfa = true`. |
| **Session** | `user_session` row = one signed-in browser/device. Server-side: the browser holds one opaque session token in an `HttpOnly` cookie and the API reads the row on every request (06 §5). There are no access or refresh tokens. |
| **Session token** | Random opaque value that identifies one session. It travels only in the session cookie. Revoking the session row invalidates it on the next request. |
| **Idle timeout / absolute lifetime** | Session ends if it is not used within the idle timeout, or once `authenticated_at + absolute` passes. Platform default 12 h idle / 30 d absolute; orgs may impose stricter values (F02 columns) evaluated per org at access time. |
| **Step-up** | Re-proving identity (password, passkey, TOTP, or SSO re-auth) within the last `STEP_UP_MAX_AGE` = 10 min before a sensitive operation. Recorded as `user_session.reauthenticated_at`. |
| **SSO connection** | Org-owned SAML 2.0 or OIDC IdP configuration (`sso_connection`). An org may have up to 5 (e.g. two subsidiaries' IdPs). |
| **Verified domain** | `sso_domain` proven by DNS TXT `_commerce-verification.<domain>` = `commerce-domain-verification=<token>`. One domain can be verified by exactly one org. Drives SSO discovery and enforcement. |
| **Enforce SSO** | `sso_connection.enforcement = required`: members with emails in that connection's verified domains (or all members if `applies_to_all_members`) can only access the org via that connection. |
| **Break-glass** | Owners can bypass enforced SSO with password + MFA when `allow_owner_bypass = true` (default true); each use emails all owners and logs `security_event`. |
| **JIT provisioning** | Creating user + org membership + role assignments at first SSO sign-in based on mapping rules. |
| **SCIM** | System for Cross-domain Identity Management 2.0 (RFC 7643/7644); IdP pushes users & groups to `/scim/v2/{sso_connection}`; groups map to F02 roles. |
| **Support access grant** | Org consent (`support_access_grant`) allowing platform support users to open an **impersonation session** in that org for a limited time and scope. |
| **Platform role** | `user_account.platform_role`: `none` (all merchants), `support`, `support_admin`, `platform_admin` (internal staff only; assigned out-of-band, never via API). |
| **Security event** | Immutable security log row (`security_event`), user-visible (own events) and org-visible (events of members in the org context). |

### 3.1 Platform constants (configurable only by platform operators)

| Constant | Value | Notes |
|---|---|---|
| `SESSION_UPDATE_AGE` | 60 s | minimum time between two idle-timeout extensions of one session (06 AU-12) |
| `SESSION_IDLE_DEFAULT` | 720 min (12 h) | overridden stricter by org `session_idle_timeout_minutes` |
| `SESSION_ABSOLUTE_DEFAULT` | 720 h (30 d) | overridden stricter by org `session_absolute_lifetime_hours` |
| `REMEMBER_DEVICE_OFF_IDLE` | 120 min | when user unticks "Keep me signed in" |
| `STEP_UP_MAX_AGE` | 10 min | |
| `MFA_PENDING_TTL` | 10 min | time to complete MFA after first factor |
| `EMAIL_VERIFY_TTL` | 24 h | |
| `PASSWORD_RESET_TTL` | 60 min | |
| `MAGIC_LINK_TTL` | 15 min | |
| `EMAIL_CHANGE_TTL` | 24 h (confirm), revert link valid 7 d | |
| `WEBAUTHN_CHALLENGE_TTL` | 5 min | |
| `OAUTH_STATE_TTL` | 10 min | |
| `SAML_REQUEST_TTL` | 10 min | `InResponseTo` tracking |
| `PASSWORD_MIN_LENGTH` / `MAX` | 12 / 128 | |
| `PASSWORD_HISTORY` | 5 | |
| `RECOVERY_CODE_COUNT` | 10 | format `xxxxx-xxxxx` base32-crockford |
| `MAX_SESSIONS_PER_USER` | 50 | oldest idle evicted |
| `MAX_MFA_FACTORS` | 10 webauthn + 1 totp + 1 sms | |
| `ACCOUNT_DELETION_GRACE` | 14 d | |
| `SECURITY_EVENT_RETENTION` | 400 d | |
| `SESSION_RETENTION_AFTER_END` | 180 d | for new-device detection & history |

---

## 4. User stories

| # | Persona | Story |
|---|---|---|
| US-F01-01 | New merchant | I sign up with email + password (or Google/GitHub/Microsoft) and verify my email so I can create my first organization. |
| US-F01-02 | Invited staff | I open an invitation link, and the sign-up form is pre-filled with my invited email; my email is considered verified by the invitation token. |
| US-F01-03 | Returning user | I sign in with a magic link when I don't remember my password. |
| US-F01-04 | Any user | I enable TOTP and/or a passkey, store recovery codes, and can sign in passwordless with my passkey. |
| US-F01-05 | Any user | I see all devices where I'm signed in (browser, OS, approximate location, last active) and revoke any of them. |
| US-F01-06 | Any user | I get an email when someone signs in from a new device or my password/MFA changes, with a "This wasn't me" link that locks the account. |
| US-F01-07 | Any user | I change my email; the new address must be confirmed and the old one is notified with a revert link. |
| US-F01-08 | Org owner | I require MFA for all members with a 7-day grace period. |
| US-F01-09 | Org security admin | I configure Okta via SAML (or Entra via OIDC), verify `acme.com` via DNS TXT, test the connection, then enforce SSO. |
| US-F01-10 | Org security admin | I connect SCIM so that people added to the Okta group "Commerce-Catalog" get the Catalog manager role on store "Acme EU", and are removed when deprovisioned. |
| US-F01-11 | Org owner | If our IdP is down, I can still sign in (break-glass) with password + MFA. |
| US-F01-12 | Org admin | I grant platform support read-only access for 24 h to debug an issue; I see their session and can revoke it. |
| US-F01-13 | Support engineer | I open an impersonation session for an org that consented, always see a banner, cannot exceed the grant scope, and everything is audited. |
| US-F01-14 | Any user | I set my name, phone, avatar, locale, timezone and dashboard language. |
| US-F01-15 | Any user | I delete my account; I'm told I must transfer ownership of orgs where I'm the sole owner first. |
| US-F01-16 | Developer / AI agent via MCP | My MCP client (F04) acts as me; when it attempts a sensitive operation it receives `STEP_UP_REQUIRED` and I approve on the dashboard. |
| US-F01-17 | Org admin | I see security events of my members in the org (sign-ins to the org, SSO failures, MFA enrollment status). |

---

## 5. Data model

Scope legend per registry: **G** global, **O** organization-scoped. F01 tables are global except SSO/SCIM/support tables (org-scoped). None carry `environment_id`.
Standard columns (01 §4) apply where "＋ standard" is written: `id`, `created_at`, `updated_at`, `created_by` (actor_ref), `updated_by` (actor_ref), `version`. F01 tables do **not** carry `metadata`/`private_metadata` except `user_account` (private_metadata only, for platform use).

### 5.1 `user_account` (G, prefix `usr`)
Platform user. Email is the login identifier; case-insensitive.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| email | citext | N | | UNIQUE (partial `WHERE status <> 'deleted'`), ≤ 254, RFC 5321 syntax, lowercase-normalized, IDN → punycode domain | Login email |
| email_verified_at | timestamptz | Y | | | NULL = unverified |
| full_name | text | Y | | 1–128 chars, no control chars | Display name; required to finish onboarding |
| phone | text | Y | | E.164 | Personal phone (profile, optional; separate from SMS MFA factor) |
| avatar_url | text | Y | | https URL on platform CDN | Uploaded avatar (or IdP picture copied once); NULL → initials avatar |
| avatar_storage_key | text | Y | | | Object-storage key for uploaded avatar |
| locale | text | N | 'en' | BCP-47 | Formatting locale (numbers, dates) |
| dashboard_language | text | N | resolved at sign-up (F26 §8.1) | ∈ F26 `ui_locale.code` usable for the dashboard (status beta/ga; pseudo only with `show_test_languages`) — no hard-coded list (03 C-22) | UI language |
| show_test_languages | boolean | N | false | | Shows F26 pseudo-locales `en-XA`, `ar-XB` in the language picker (developer option) |
| numbering_system | enum(locale_default\|latn) | N | 'locale_default' | | Force Latin digits for locales with native digits |
| timezone | text | N | 'UTC' | IANA tz name | Display timezone for org dashboard (store dashboard uses store timezone with optional "show in my timezone" toggle, F25) |
| date_format | enum(locale\|iso\|us\|eu) | N | 'locale' | | |
| status | enum(pending_verification\|active\|disabled\|deleted) | N | 'pending_verification' | | See §7.1 |
| status_reason | text | Y | | ≤ 500 | e.g. `locked_by_user_report`, `platform_abuse` |
| disabled_at | timestamptz | Y | | | |
| password_hash | text | Y | | argon2id PHC string | NULL = no password set (social/SSO/passkey-only). *(amended, 06 §5.3)* The hash is stored in the `credential` row of `user_identity`, not on this table; the other password columns stay here |
| password_set_at | timestamptz | Y | | | |
| password_history | text[] | N | '{}' | ≤ 5 argon2id hashes | Previous hashes for no-reuse rule |
| password_breach_checked_at | timestamptz | Y | | | Last successful HIBP check (sign-in re-checks every 30 d) |
| must_change_password | boolean | N | false | | Set when password found breached at sign-in or by platform |
| mfa_enabled | boolean | N | false | | Cache: true iff ≥ 1 active factor of type totp/webauthn/sms |
| mfa_default_factor_id | uuid | Y | | FK → user_mfa_factor.id ON DELETE SET NULL | Preferred factor on challenge screen |
| failed_login_count | integer | N | 0 | ≥ 0 | Consecutive failures (reset on success) |
| locked_until | timestamptz | Y | | | Temporary lockout end |
| last_login_at | timestamptz | Y | | | |
| last_login_ip | inet | Y | | | |
| last_active_at | timestamptz | Y | | | Updated at most every 5 min |
| platform_role | enum(none\|support\|support_admin\|platform_admin) | N | 'none' | not writable via public API | Internal staff only |
| terms_accepted_at | timestamptz | Y | | | Platform ToS acceptance |
| terms_version | text | Y | | | |
| marketing_opt_in | boolean | N | false | | Platform product-news emails |
| onboarding_completed_at | timestamptz | Y | | | |
| signup_source | enum(direct\|invitation\|oauth_google\|oauth_github\|oauth_microsoft\|sso_jit\|scim\|magic_link) | N | 'direct' | | |
| deletion_requested_at | timestamptz | Y | | | Self-deletion request (grace 14 d) |
| deleted_at | timestamptz | Y | | | Set when anonymized |
| private_metadata | jsonb | N | '{}' | | Platform-internal |
| ＋ standard (created_at, updated_at, created_by, updated_by, version) | | | | | |

Indexes: `ux_user_account_email (email) WHERE status <> 'deleted'`; `ix_user_account_status (status)`; `ix_user_account_deletion (deletion_requested_at) WHERE deletion_requested_at IS NOT NULL`; `ix_user_account_platform_role (platform_role) WHERE platform_role <> 'none'`.
Notes: on deletion, email is replaced by `deleted+<id>@invalid.local`, names/phone/avatar nulled (see §8.14).

### 5.2 `user_identity` (G, prefix `uid`)

> *(amended, 06 §5.3)* This is Better Auth's account table. Besides federated identities it holds one `credential` row for each user who has a password; that row carries the password hash.
Federated identities linked to a user.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| user_account_id | uuid | N | | FK → user_account.id ON DELETE CASCADE | |
| provider | enum(credential\|google\|github\|microsoft\|saml\|oidc) | N | | | *(amended, F01.1)* `credential` is the user's password row (`provider_subject` = the user id) |
| password_hash | text | Y | | argon2id PHC string | *(amended, F01.1)* Only on the `credential` row; NULL elsewhere. Written by F01.1 sign-up and by the password-change flows |
| sso_connection_id | uuid | Y | | FK → sso_connection.id ON DELETE CASCADE; required iff provider ∈ (saml, oidc) | |
| provider_subject | text | N | | ≤ 512 | Google `sub`, GitHub numeric id, Microsoft `oid`+`tid`, SAML NameID (persistent), OIDC `sub` |
| provider_email | citext | Y | | | Email asserted by provider at last sign-in |
| provider_email_verified | boolean | N | false | | Google `email_verified`; GitHub primary+verified; Microsoft: true only for work accounts with `xms_edov` / verified domain |
| profile | jsonb | N | '{}' | ≤ 16 KB | Last raw claims subset (name, picture, groups, tenant) — no tokens |
| scim_external_id | text | Y | | | IdP `externalId` when provisioned via SCIM |
| last_used_at | timestamptz | Y | | | |
| ＋ standard | | | | | |

Indexes: `ux_user_identity_subject (provider, coalesce(sso_connection_id,'00000000-0000-0000-0000-000000000000'), provider_subject)` UNIQUE; `ix_user_identity_user (user_account_id)`; `ux_user_identity_user_provider (user_account_id, provider) WHERE provider IN ('google','github','microsoft')` (one per social provider per user); `ux_user_identity_user_connection (user_account_id, sso_connection_id) WHERE sso_connection_id IS NOT NULL`.
Notes: provider access/refresh tokens are **not** stored (we only need sign-in).

### 5.3 `user_session` (G, prefix `ses`)
One signed-in device/browser. *(amended, 06 §5.3)* This is Better Auth's session table: its session columns under our names, plus the F01 columns below.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | Public `ses_…` shown in device list |
| user_account_id | uuid | N | | FK → user_account.id ON DELETE CASCADE | |
| status | enum(mfa_pending\|active\|revoked\|expired) | N | 'active' | | §7.2 |
| token | text | N | | UNIQUE | Opaque session token (random). How it is stored is open item 06 AT-02 |
| auth_method | enum(password\|magic_link\|oauth_google\|oauth_github\|oauth_microsoft\|saml\|oidc\|passkey\|invitation_signup\|impersonation) | N | | | Primary method |
| sso_connection_id | uuid | Y | | FK → sso_connection.id ON DELETE SET NULL | Set for saml/oidc; used by enforce-SSO checks |
| aal | smallint | N | 1 | ∈ {1,2} | Assurance level reached |
| mfa_verified_at | timestamptz | Y | | | When 2nd factor completed (or IdP-asserted MFA / passkey) |
| mfa_method | enum(totp\|webauthn\|recovery_code\|sms\|idp\|passkey) | Y | | | |
| authenticated_at | timestamptz | N | now() | | Primary authentication time (absolute lifetime anchor) |
| reauthenticated_at | timestamptz | Y | | | Last step-up |
| last_refreshed_at | timestamptz | N | now() | | Idle-timeout anchor: last time the idle timeout was extended (at most once per `SESSION_UPDATE_AGE`) |
| idle_timeout_minutes | integer | N | 720 | 15–10080 | Effective at creation (platform/remember-me) |
| expires_at | timestamptz | N | | | authenticated_at + absolute. *(amended, F01.1)* Better Auth's `expiresAt` maps here and is the absolute lifetime; the idle timeout is enforced by the session guard from `last_refreshed_at` + `idle_timeout_minutes` (BR-F01-40; 06 AU-12) |
| is_remembered | boolean | N | true | | "Keep me signed in" |
| device_id | uuid | N | | | Long-lived first-party cookie `cdid` (HttpOnly, 2 y); used for new-device detection |
| device_name | text | Y | | ≤ 100 | User-editable label |
| user_agent | text | Y | | ≤ 1024 | |
| ua_browser | text | Y | | | Parsed, e.g. "Chrome 131" |
| ua_os | text | Y | | | "macOS 15" |
| ua_device_type | enum(desktop\|mobile\|tablet\|cli\|unknown) | N | 'unknown' | | |
| created_ip | inet | N | | | |
| last_ip | inet | N | | | |
| last_country | char(2) | Y | | | GeoIP |
| last_city | text | Y | | | GeoIP (approximate) |
| last_active_at | timestamptz | N | now() | | Updated at most every 60 s |
| active_organization_id | uuid | Y | | FK → organization.id ON DELETE SET NULL | Last org context (org switcher) |
| impersonator_user_id | uuid | Y | | FK → user_account.id | Set (= support user) for impersonation sessions; see note below |
| support_access_grant_id | uuid | Y | | FK → support_access_grant.id | Impersonation session's grant |
| revoked_at | timestamptz | Y | | | |
| revoked_reason | enum(user_signout\|user_revoked\|revoke_all\|password_changed\|mfa_reset\|admin_revoked\|org_policy\|account_disabled\|account_deleted\|grant_revoked\|grant_expired\|scim_deprovisioned\|evicted) | Y | | | |
| revoked_by | actor_ref | Y | | | |
| ＋ created_at, updated_at | | | | | |

Impersonation note: an impersonation session belongs to the **support user** (`user_account_id` = support user, `auth_method = impersonation`, `impersonator_user_id` = support user as well for query convenience) and acts inside exactly one org (`active_organization_id` = grant org) with the grant's scope. We never mint sessions *as* a merchant user; the actor in audit is the support user with `support_access_grant_id`. (Shared contract §K.)

Indexes: `ix_user_session_user_status (user_account_id, status, last_active_at DESC)`; `ux_user_session_token (token)`; `ix_user_session_device (user_account_id, device_id)`; `ix_user_session_grant (support_access_grant_id) WHERE support_access_grant_id IS NOT NULL`; `ix_user_session_expiry (status, expires_at)` (sweeper).
Retention: rows kept 180 d after `revoked_at`/expiry, then hard-deleted.

### 5.4 `user_mfa_factor` (G, prefix `mfa`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| user_account_id | uuid | N | | FK → user_account.id ON DELETE CASCADE | |
| type | enum(totp\|webauthn\|sms) | N | | | |
| status | enum(pending\|active\|disabled) | N | 'pending' | | `pending` until first successful verification (TOTP/SMS) or registration finish (WebAuthn) |
| name | text | N | | 1–64 chars | "YubiKey 5C", "iPhone passkey", "Authenticator app" |
| totp_secret_ref | text | Y | | secret_ref (KMS); required iff type=totp | 160-bit secret |
| totp_algorithm | enum(sha1\|sha256) | Y | 'sha1' | | SHA1 for authenticator-app compatibility |
| totp_digits | smallint | Y | 6 | | |
| totp_period_seconds | smallint | Y | 30 | | |
| totp_last_used_step | bigint | Y | | | Replay protection: last accepted time-step counter |
| webauthn_credential_id | bytea | Y | | UNIQUE when not null; required iff webauthn | |
| webauthn_public_key | bytea | Y | | COSE key | |
| webauthn_sign_count | bigint | Y | 0 | | Clone detection |
| webauthn_aaguid | uuid | Y | | | Authenticator model → friendly icon/name |
| webauthn_transports | text[] | Y | | ⊆ {usb,nfc,ble,internal,hybrid} | |
| webauthn_backup_eligible | boolean | Y | | | BE flag (synced passkey capable) |
| webauthn_backed_up | boolean | Y | | | BS flag |
| webauthn_user_handle | bytea | Y | | 32 random bytes per user (same for all a user's credentials) | |
| is_passwordless | boolean | N | false | | Resident/discoverable credential with UV → may be used as primary sign-in ("passkey") |
| sms_phone | text | Y | | E.164; required iff sms | |
| last_used_at | timestamptz | Y | | | |
| last_used_ip | inet | Y | | | |
| ＋ standard | | | | | |

Indexes: `ix_user_mfa_factor_user (user_account_id, status)`; `ux_user_mfa_factor_cred (webauthn_credential_id) WHERE webauthn_credential_id IS NOT NULL`; `ux_user_mfa_factor_one_totp (user_account_id) WHERE type='totp' AND status='active'`; `ux_user_mfa_factor_one_sms (user_account_id) WHERE type='sms' AND status='active'`.
Pending factors older than 30 min are deleted by sweeper.

### 5.5 `user_recovery_code` (G, no prefix)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| user_account_id | uuid | N | | FK → user_account.id ON DELETE CASCADE | |
| batch_id | uuid | N | | | All codes of one generation share it; regenerating deletes the previous batch |
| code_hash | text | N | | argon2id (low cost: m=19 MiB, t=2) of normalized code | |
| used_at | timestamptz | Y | | | |
| used_ip | inet | Y | | | |
| created_at | timestamptz | N | now() | | |

Indexes: `ix_user_recovery_code_user (user_account_id, used_at)`.
Notes: normalization = uppercase, strip spaces and hyphens, map O→0, I/L→1 (Crockford). Verification iterates the user's ≤ 10 unused codes (constant-time compare per code).

### 5.6 `user_token` (G, no prefix)
One-time tokens. Raw token only in the emailed URL; DB stores SHA-256.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| user_account_id | uuid | Y | | FK → user_account.id ON DELETE CASCADE | NULL only for `signup_email_verification` before account creation is not used (accounts created first) — kept nullable for `webauthn_challenge` of discoverable sign-in |
| purpose | enum(email_verification\|password_reset\|magic_link\|email_change\|email_change_revert\|account_unlock\|report_not_me\|account_deletion_confirm\|webauthn_challenge\|mfa_pending\|step_up_link) | N | | | |
| token_hash | bytea | N | | UNIQUE | SHA-256(token) where token = 32 random bytes base64url. *(amended, F01.1)* This table is ours, not Better Auth's `verification` table; the emailed link carries the raw token (`{DASHBOARD_BASE_URL}/verify-email?token=`) |
| email | citext | Y | | | Target email (new email for `email_change`, old for revert) |
| payload | jsonb | N | '{}' | ≤ 4 KB | e.g. `{ "challenge": "...", "rp_id": "...", "type": "authentication" }`, `{ "old_email": "...", "new_email": "..." }`, `{ "redirect_to": "/org/…" }` |
| session_id | uuid | Y | | FK → user_session.id ON DELETE CASCADE | Binds magic link / mfa_pending / challenge to the browser that requested it (same `device_id` required, see BR-F01-18) |
| requested_ip | inet | Y | | | |
| expires_at | timestamptz | N | | | |
| consumed_at | timestamptz | Y | | | |
| attempts | smallint | N | 0 | ≤ 5 for OTP-style use | |
| created_at | timestamptz | N | now() | | |

Indexes: `ux_user_token_hash (token_hash)`; `ix_user_token_user_purpose (user_account_id, purpose, created_at DESC)`; `ix_user_token_expiry (expires_at)` (sweeper deletes rows 7 d after expiry/consumption).
*(amended, F01.3)* Emailed links carry the raw token as `?token=` on the platform auth domain: `/verify-email`, `/reset-password`, `/magic-link`, `/confirm-email-change`, `/revert-email-change`, `/unlock`, `/report-not-me`. `report_not_me` (7 d) is the "This wasn't me" link of password-changed emails. An `email_change` token binds the requesting `session_id`, which confirmation keeps alive.
Rule: issuing a new token of purpose ∈ {password_reset, magic_link, email_verification, email_change} invalidates (sets `consumed_at`) unconsumed tokens of the same purpose for that user.

### 5.7 `sso_connection` (O, prefix `sso`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| name | text | N | | 1–80, unique per org | "Okta – Acme" |
| protocol | enum(saml\|oidc) | N | | immutable | |
| status | enum(draft\|testing\|active\|inactive) | N | 'draft' | | §7.3 |
| enforcement | enum(optional\|required) | N | 'optional' | `required` only when status=active and ≥ 1 verified domain or applies_to_all_members | |
| applies_to_all_members | boolean | N | false | | Enforce for every member regardless of email domain (except break-glass owners) |
| allow_owner_bypass | boolean | N | true | | Break-glass: owners may use password+MFA while enforced |
| trust_idp_mfa | boolean | N | true | | Count IdP-asserted MFA as AAL2 |
| saml_idp_entity_id | text | Y | | ≤ 1024; required for saml active | |
| saml_idp_sso_url | text | Y | | https | HTTP-Redirect or HTTP-POST binding endpoint |
| saml_idp_slo_url | text | Y | | https | Optional single logout |
| saml_idp_certificates | jsonb | Y | '[]' | array of `{ pem, fingerprint_sha256, not_after }`, 1–3 entries | Signing certs (rotation overlap) |
| saml_idp_metadata_url | text | Y | | https | If set, metadata refreshed daily |
| saml_name_id_format | enum(email\|persistent\|unspecified) | Y | 'email' | | |
| saml_sign_authn_request | boolean | N | true | | SP signs AuthnRequest |
| saml_want_assertions_encrypted | boolean | N | false | | SP encryption cert published in metadata |
| saml_mfa_authn_contexts | text[] | N | '{}' | | AuthnContextClassRef values meaning MFA |
| oidc_issuer | text | Y | | https; required for oidc active | Discovery at `/.well-known/openid-configuration` |
| oidc_client_id | text | Y | | ≤ 256 | |
| oidc_client_secret_ref | text | Y | | secret_ref | write-only; last4 shown |
| oidc_token_auth_method | enum(client_secret_basic\|client_secret_post\|private_key_jwt) | Y | 'client_secret_basic' | | |
| oidc_scopes | text[] | N | '{openid,email,profile}' | must include `openid` | |
| oidc_pkce | boolean | N | true | | |
| attribute_mapping | jsonb | N | see below | JSON schema §5.7.1 | Claim/attribute names for email, names, groups |
| jit_enabled | boolean | N | true | | Create members on first sign-in |
| jit_role_mappings | jsonb | N | '[]' | §5.7.2 | Rules → F02 role assignments |
| jit_default_role_id | uuid | Y | | FK → role.id ON DELETE SET NULL | Applied when no rule matches; NULL + no match ⇒ sign-in rejected (`NOT_PROVISIONED`) |
| jit_update_roles_on_login | boolean | N | true | | Re-sync JIT-sourced role assignments on every login |
| scim_enabled | boolean | N | false | requires entitlement `security.scim` | |
| scim_token_hash | bytea | Y | | SHA-256 of bearer token | |
| scim_token_last4 | text | Y | | | |
| scim_token_created_at | timestamptz | Y | | | |
| scim_token_expires_at | timestamptz | Y | | | Optional (NULL = no expiry) |
| scim_last_request_at | timestamptz | Y | | | |
| scim_deprovision_action | enum(suspend\|remove) | N | 'suspend' | | What `active=false` / DELETE does to the F02 membership |
| sp_entity_id | text | N | generated | `https://auth.<platform>/saml/sp/<sso_id>` | Read-only |
| acs_url | text | N | generated | `https://auth.<platform>/saml/acs/<sso_id>` | Read-only |
| oidc_redirect_uri | text | N | generated | `https://auth.<platform>/oidc/callback/<sso_id>` | Read-only |
| sp_signing_key_ref | text | Y | | secret_ref | Per-connection SP key pair (cert public) |
| sp_certificate_pem | text | Y | | | |
| last_tested_at | timestamptz | Y | | | |
| last_test_result | jsonb | Y | | | `{ ok, error_code, claims_preview }` |
| last_login_at | timestamptz | Y | | | |
| activated_at | timestamptz | Y | | | |
| ＋ standard | | | | | |

Indexes: `ux_sso_connection_org_name (organization_id, lower(name))`; `ix_sso_connection_org_status (organization_id, status)`; `ux_sso_connection_scim_token (scim_token_hash) WHERE scim_token_hash IS NOT NULL`.

#### 5.7.1 `attribute_mapping` JSON schema (defaults)
```json
{
  "email": "email",                 // SAML: attribute name or "NameID"; OIDC: claim
  "first_name": "given_name",
  "last_name": "family_name",
  "full_name": "name",
  "groups": "groups",               // multi-valued attribute/claim; SAML default "http://schemas.microsoft.com/ws/2008/06/identity/claims/groups" for Entra template
  "phone": null
}
```
Validation: `email` required; values are strings ≤ 256; unknown keys rejected.

#### 5.7.2 `jit_role_mappings` JSON schema
Ordered list; **all** matching rules apply (union of assignments), duplicates collapsed.
```json
[
  {
    "id": "map_01",                                   // client-generated stable id
    "match": { "attribute": "groups", "operator": "contains", "value": "Commerce-Admins" },
    "assignments": [ { "role_id": "rol_…admin", "scope_type": "organization" } ]
  },
  {
    "id": "map_02",
    "match": { "attribute": "groups", "operator": "contains", "value": "Commerce-Catalog-EU" },
    "assignments": [
      { "role_id": "rol_…catalog_manager", "scope_type": "store", "store_id": "str_…eu",
        "channel_ids": ["chn_…pl", "chn_…de"] }
    ]
  }
]
```
`operator ∈ {equals, contains, starts_with, regex, any}`; `attribute` must be a key in `attribute_mapping` or a raw claim name prefixed `raw:`. `scope_type ∈ {organization, store, environment}` with `store_id` / `environment_id` per F02 `role_assignment`. Max 50 rules × 10 assignments. Org-scoped roles may only be org roles; store/env scopes only store roles (F02 rule). A mapping may not assign the **Owner** role (BR-F01-54).

### 5.8 `sso_domain` (O, prefix `sdm`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| sso_connection_id | uuid | Y | | FK → sso_connection.id ON DELETE SET NULL | Connection used for discovery/enforcement of this domain; NULL = verified but unassigned |
| domain | citext | N | | lowercase FQDN, punycode, ≤ 253, not a public suffix (PSL check), not a free-mail domain list (gmail.com, outlook.com, …) | |
| status | enum(pending\|verified\|failed\|expired) | N | 'pending' | | §7.4 |
| verification_token | text | N | random 32 chars base62 | | TXT value `commerce-domain-verification=<token>` |
| verification_record_name | text | N | `_commerce-verification.<domain>` | | |
| verified_at | timestamptz | Y | | | |
| last_checked_at | timestamptz | Y | | | |
| check_attempts | integer | N | 0 | | |
| next_check_at | timestamptz | Y | | | Backoff schedule §8.11 |
| failure_reason | text | Y | | | `TXT_NOT_FOUND`, `TXT_MISMATCH`, `DNS_ERROR`, `DOMAIN_ALREADY_CLAIMED` |
| consecutive_failures | integer | N | 0 | | Failed re-checks of a verified domain since last success |
| first_failure_at | timestamptz | Y | | | Start of current failure streak |
| ＋ standard | | | | | |

Indexes: `ux_sso_domain_verified (domain) WHERE status = 'verified'` (globally one verifier); `ux_sso_domain_org_domain (organization_id, domain)`; `ix_sso_domain_next_check (status, next_check_at)`.

### 5.9 `security_event` (G, no prefix; partitioned monthly by `occurred_at`)

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK (id, occurred_at) | |
| occurred_at | timestamptz | N | now() | | |
| user_account_id | uuid | Y | | FK → user_account.id (no cascade; anonymized on deletion) | NULL for unknown-email failures |
| email_attempted | citext | Y | | | For failures on non-existing accounts (stored hashed after 30 d: `sha256:`) |
| organization_id | uuid | Y | | | Org context when relevant (org access, SSO, SCIM, support) |
| session_id | uuid | Y | | | |
| type | text | N | | ∈ catalog §5.9.1 | |
| severity | enum(info\|warning\|critical) | N | 'info' | | |
| outcome | enum(success\|failure) | N | 'success' | | |
| auth_method | text | Y | | | |
| failure_code | text | Y | | | Error code |
| ip | inet | Y | | | |
| country | char(2) | Y | | | |
| city | text | Y | | | |
| user_agent | text | Y | | ≤ 1024 | |
| device_id | uuid | Y | | | |
| actor_type | enum(user\|system\|platform_support\|scim\|idp) | N | 'user' | | |
| actor_id | uuid | Y | | | |
| support_access_grant_id | uuid | Y | | | |
| details | jsonb | N | '{}' | ≤ 8 KB, no secrets | |

Indexes: `ix_security_event_user (user_account_id, occurred_at DESC)`; `ix_security_event_org (organization_id, occurred_at DESC)`; `ix_security_event_ip (ip, occurred_at DESC)`; `ix_security_event_type (type, occurred_at DESC)`.
Retention 400 d (drop partitions). Append-only; no updates except anonymization.

#### 5.9.1 Security event types
| Type | Severity | Visible to user | Visible to org admins (org context) |
|---|---|---|---|
| `login.succeeded` / `login.failed` | info / warning | ✔ | ✔ (if org_id) |
| `login.locked` / `login.unlocked` | warning | ✔ | ✔ |
| `login.new_device` | warning | ✔ | — |
| `login.suspicious` (impossible travel, new country, TOR) | critical | ✔ | ✔ |
| `mfa.challenge_failed` | warning | ✔ | ✔ |
| `mfa.factor_added` / `mfa.factor_removed` | warning | ✔ | ✔ |
| `mfa.recovery_code_used` / `mfa.recovery_codes_regenerated` | warning | ✔ | ✔ |
| `password.changed` / `password.reset_requested` / `password.reset` / `password.breached_detected` | warning | ✔ | — |
| `email.change_requested` / `email.changed` / `email.change_reverted` | warning | ✔ | ✔ |
| `session.revoked` | info | ✔ | — |
| `step_up.succeeded` / `step_up.failed` | info / warning | ✔ | — |
| `identity.linked` / `identity.unlinked` | warning | ✔ | — |
| `org_access.denied` (IP, SSO, MFA) | warning | ✔ | ✔ |
| `sso.login_succeeded` / `sso.login_failed` | info / warning | ✔ | ✔ |
| `sso.break_glass_used` | critical | ✔ | ✔ |
| `sso.connection_changed` / `sso.enforcement_changed` | warning | — | ✔ |
| `sso.domain_verified` / `sso.domain_unverified` | info / warning | — | ✔ |
| `scim.request_failed` / `scim.token_rotated` | warning | — | ✔ |
| `support_access.granted/revoked/expired/session_started/session_ended` | warning | — | ✔ |
| `account.deletion_requested` / `account.deletion_canceled` / `account.deleted` / `account.disabled` | critical | ✔ | — |
| `account.reported_compromised` ("This wasn't me") | critical | ✔ | ✔ |

### 5.10 `support_access_grant` (O, prefix `sag`) — **NEW — not in registry**
Org consent for platform-support impersonation.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| scope | enum(read_only\|full) | N | 'read_only' | | `full` additionally allows writes allowed to Admin role, never: billing changes, ownership transfer, org deletion, member/role/SSO changes, API key reveal, payouts/refunds (BR-F01-60) |
| store_ids | uuid[] | N | '{}' | FK semantics → store.id | Empty = all stores |
| environment_types | text[] | N | '{production,staging,development,sandbox}' | ⊆ env types | Allow restricting to non-production |
| reason | text | N | | 10–1000 chars | Merchant-entered or support-requested reason |
| support_ticket_ref | text | Y | | ≤ 128 | External ticket id |
| requested_by_user_id | uuid | Y | | FK → user_account.id | Support user who requested (request flow) or NULL (merchant-initiated) |
| status | enum(requested\|active\|revoked\|expired\|declined) | N | 'active' | | §7.5 |
| granted_by_member_id | uuid | Y | | FK → organization_member.id | Member with `org.settings:manage_security` |
| granted_at | timestamptz | Y | | | |
| starts_at | timestamptz | Y | | | |
| expires_at | timestamptz | Y | | ≤ starts_at + 72 h; ≥ starts_at + 1 h | |
| revoked_at | timestamptz | Y | | | |
| revoked_by | actor_ref | Y | | | |
| allowed_support_user_ids | uuid[] | N | '{}' | | Empty = any user with platform_role ∈ (support, support_admin) |
| session_count | integer | N | 0 | | |
| last_session_at | timestamptz | Y | | | |
| ＋ standard | | | | | |

Indexes: `ix_support_access_grant_org (organization_id, status, expires_at)`; `ix_support_access_grant_active (status, expires_at) WHERE status = 'active'`.

### 5.11 `scim_group` (O, prefix `scg`) — **NEW — not in registry**
SCIM Group resources pushed by an IdP; mapped to F02 role assignments.

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| id | uuid | N | uuidv7 | PK | SCIM `id` returned to IdP = `scg_…` |
| organization_id | uuid | N | | FK → organization.id ON DELETE CASCADE | |
| sso_connection_id | uuid | N | | FK → sso_connection.id ON DELETE CASCADE | |
| external_id | text | Y | | ≤ 256; unique per connection when not null | IdP `externalId` |
| display_name | text | N | | 1–256; unique per connection (case-insensitive) | |
| role_mappings | jsonb | N | '[]' | array of assignments (same shape as `jit_role_mappings[].assignments`), ≤ 20 | Set by org admins in dashboard; groups with empty mappings grant nothing |
| member_count | integer | N | 0 | | Cache |
| last_synced_at | timestamptz | Y | | | |
| ＋ standard | | | | | |

Indexes: `ux_scim_group_conn_name (sso_connection_id, lower(display_name))`; `ux_scim_group_conn_ext (sso_connection_id, external_id) WHERE external_id IS NOT NULL`.

### 5.12 `scim_group_member` (O, no prefix) — **NEW — not in registry**

| Column | Type | Null | Default | Constraints / FK | Description |
|---|---|---|---|---|---|
| scim_group_id | uuid | N | | FK → scim_group.id ON DELETE CASCADE; PK part | |
| user_account_id | uuid | N | | FK → user_account.id ON DELETE CASCADE; PK part | |
| organization_id | uuid | N | | FK → organization.id | Denormalized for scoping |
| added_at | timestamptz | N | now() | | |

PK `(scim_group_id, user_account_id)`; index `ix_scim_group_member_user (organization_id, user_account_id)`.

### 5.13 Columns used from F02 (read/written via F02 operations; defined in F02)
- `organization`: `status`, `mfa_required`, `mfa_required_since`, `mfa_grace_period_days`, `session_idle_timeout_minutes`, `session_absolute_lifetime_hours`, `ip_allowlist`, `allowed_email_domains`, `support_access_enabled`.
- `organization_member`: `status enum(active|suspended)`, `source enum(owner_bootstrap|invitation|jit|scim|platform)`, `scim_external_id`, `last_active_at`.
- `role_assignment`: `source enum(manual|invitation|jit|scim|system)`, `source_ref` (`sso_connection.id` for JIT, `scim_group.id` for SCIM).
- `audit_log_entry`: `impersonator_user_id`, `support_access_grant_id`, `session_id`.

### 5.14 ER diagram

```mermaid
erDiagram
    user_account ||--o{ user_identity : "has"
    user_account ||--o{ user_session : "signs in"
    user_account ||--o{ user_mfa_factor : "owns"
    user_account ||--o{ user_recovery_code : "owns"
    user_account ||--o{ user_token : "receives"
    user_account ||--o{ security_event : "subject of"
    user_session ||--o{ user_token : "binds"
    organization ||--o{ sso_connection : "configures"
    organization ||--o{ sso_domain : "verifies"
    sso_connection ||--o{ sso_domain : "discovers/enforces"
    sso_connection ||--o{ user_identity : "federates"
    sso_connection ||--o{ scim_group : "provisions"
    scim_group ||--o{ scim_group_member : "contains"
    user_account ||--o{ scim_group_member : "member of"
    organization ||--o{ support_access_grant : "consents"
    support_access_grant ||--o{ user_session : "impersonation sessions"
    organization ||--o{ organization_member : "F02"
    user_account ||--o{ organization_member : "F02"
    user_account {
        uuid id PK
        citext email
        text status
        text password_hash
        boolean mfa_enabled
        text platform_role
    }
    user_identity {
        uuid id PK
        uuid user_account_id FK
        text provider
        uuid sso_connection_id FK
        text provider_subject
    }
    user_session {
        uuid id PK
        uuid user_account_id FK
        text status
        text token
        smallint aal
        uuid support_access_grant_id FK
    }
    user_mfa_factor {
        uuid id PK
        uuid user_account_id FK
        text type
        bytea webauthn_credential_id
    }
    sso_connection {
        uuid id PK
        uuid organization_id FK
        text protocol
        text status
        text enforcement
    }
    sso_domain {
        uuid id PK
        uuid organization_id FK
        uuid sso_connection_id FK
        citext domain
        text status
    }
    support_access_grant {
        uuid id PK
        uuid organization_id FK
        text scope
        text status
        timestamptz expires_at
    }
    scim_group {
        uuid id PK
        uuid sso_connection_id FK
        text display_name
        jsonb role_mappings
    }
```

---
## 6. Business rules & invariants

### 6.1 Accounts & email
- **BR-F01-01** Email is unique across non-deleted users (case-insensitive, Unicode NFC, domain punycode). Plus-addressing is preserved (no alias folding).
- **BR-F01-02** A user in `pending_verification` may sign in but can only: verify email, resend verification, edit profile, accept an invitation, sign out. All org/env operations return `EMAIL_NOT_VERIFIED`. Accounts created via invitation token, verified social provider email (`provider_email_verified=true`), SSO JIT/SCIM (domain verified by org) are created `active` with `email_verified_at = now()`.
- **BR-F01-03** Unverified accounts with no sign-in for 30 days and no org membership are hard-deleted by sweeper (email freed).
- **BR-F01-04** Email change requires step-up, a confirmation link sent to the **new** address (24 h) and a notice with a 7-day revert link to the **old** address. On confirm: email updated, all other sessions revoked, `user_identity` social links whose `provider_email` equals the old email remain linked (identity is by subject, not email). Revert restores old email, revokes all sessions, forces password reset, and sets `security_event account.reported_compromised`.
- **BR-F01-05** Email change is rejected with `UNIQUE` if the new email belongs to another non-deleted user, and with `SSO_REQUIRED` if the **new** domain is verified by an org where the user is a member and that connection enforces SSO and the user is SCIM-managed (IdP owns email). SCIM-provisioned users cannot change their email in the dashboard (`PERMISSION_DENIED`, message "Managed by your identity provider").
- **BR-F01-06** Avatar upload: PNG/JPEG/WebP/GIF(first frame), ≤ 2 MB, ≥ 64×64, re-encoded server-side to 256×256 WebP + 64×64; EXIF stripped.

### 6.2 Passwords
- **BR-F01-10** Length 12–128 Unicode code points (NFKC normalized before hashing); no composition rules; zxcvbn-style score ≥ 3 (computed server-side with user-specific dictionary: email local part, name, "commerce", org names); must not equal any of the last 5 passwords; must not be found in breach corpus (§8.4). Errors: `PASSWORD_POLICY` (details `{ reasons: ["too_short","too_weak","reused","contains_email"] }`), `PASSWORD_BREACHED` (details `{ breach_count }`).
- **BR-F01-11** Hash: argon2id, m = 64 MiB, t = 3, p = 1, 16-byte salt; parameters re-hashed on next successful login when policy upgrades.
- **BR-F01-12** If HIBP is unreachable (timeout 1.5 s), sign-up/change **proceeds** (fail-open) and the check is re-queued; at next sign-in a positive result sets `must_change_password = true`.
- **BR-F01-13** Password change requires current password (or step-up via another factor if the user has none set), revokes all other sessions, emails the user.
- **BR-F01-14** Password reset: request always returns success (no enumeration). Reset link 60 min, single use; completing a reset revokes all sessions, clears lockout, and **does not** bypass MFA: if MFA is enabled the user must still complete MFA at next sign-in (reset sign-in is not automatic).
- **BR-F01-15** Users without a password (social/SSO/passkey-only) can "Set password" after step-up with their existing method.

### 6.3 Sign-in, magic link, social
- **BR-F01-16** All sign-in failures for primary credentials return the same `INVALID_CREDENTIALS` message regardless of whether the email exists, is locked (lock revealed only via email), or has no password. Timing equalized (dummy argon2 verify for unknown emails).
- **BR-F01-17** Social sign-in links to an existing account only if (a) the provider email is verified **and** (b) the existing account's email is verified **and** (c) the existing account does not have SSO enforcement applying to it; otherwise the user is asked to sign in with the existing method first and link from Settings ("Connected accounts"). Unverified provider email never auto-links (`IDENTITY_ALREADY_LINKED` / pre-account-takeover protection).
- **BR-F01-18** Magic links are bound to the requesting browser's `device_id` when available: opening the link on a different device shows "Approve sign-in on the other device?" which signs in the **original** device after the click (cross-device confirmation), never the new one. Single use, 15 min.
- **BR-F01-19** GitHub sign-in uses the primary verified email (`/user/emails`); if none verified → `EMAIL_NOT_VERIFIED`. Microsoft: multi-tenant `common` endpoint; email from `email` claim only if verified domain else `preferred_username` is treated as unverified.
- **BR-F01-20** A user cannot remove their last login method (password, social identity, SSO identity, passwordless passkey) → `LAST_LOGIN_METHOD`.

### 6.4 Rate limiting & lockout
- **BR-F01-21** Limits (sliding window, counters in fast store; exceeding → `RATE_LIMITED` with `details.retry_after_seconds` and a `Retry-After` header; *(amended, F01.2)* a refused attempt is not counted, so waiting always helps):

| Bucket | Limit |
|---|---|
| Sign-in attempts per IP | 30 / 5 min, 200 / day |
| Sign-in attempts per email (exists or not) | 10 / 15 min |
| Password-reset / magic-link / verification email requests per email | 3 / 15 min, 10 / day |
| …per IP | 20 / hour |
| Sign-up per IP | 10 / hour |
| MFA verification attempts per session (mfa_pending) | 5 / token (then token burned), 20 / hour per user |
| Step-up attempts per session | 10 / 15 min |
| SCIM requests per connection | 600 / min |
| Domain verification manual "check now" | 10 / hour per domain |
- **BR-F01-22** Progressive lockout per account on consecutive primary failures: 5 → 1 min, 10 → 5 min, 15 → 30 min, 20+ → 24 h (`locked_until`); emailed "unlock" link (`account_unlock` token) unlocks immediately. A successful password reset clears lockout. Lockout never blocks SSO sign-ins (IdP is authority) nor passkey sign-ins (phishing-resistant).
- **BR-F01-23** Credential-stuffing signal: > 50 distinct emails failing from one IP in 10 min → IP enters "challenge" mode for 1 h (dashboard must render CAPTCHA widget; API returns `RATE_LIMITED` with `details.challenge_required = true` until a valid challenge token is provided).

### 6.5 MFA
- **BR-F01-30** TOTP: RFC 6238, SHA-1, 6 digits, 30 s, accepts steps t−1, t, t+1; a step ≤ `totp_last_used_step` is rejected (replay). Enrollment requires verifying one code; secret shown once (QR `otpauth://totp/Commerce:<email>?secret=…&issuer=Commerce`).
- **BR-F01-31** WebAuthn: RP ID = platform auth domain (e.g. `commerce.example`); `userVerification = preferred` for 2FA keys, `required` for passkeys; attestation `none`; algorithms ES256, EdDSA, RS256; `sign_count` must increase if non-zero, else factor flagged `security_event mfa.clone_suspected` and verification fails.
- **BR-F01-32** Recovery codes are generated (10) when the first MFA factor becomes active; shown once; regenerating requires step-up and invalidates all previous codes. Using a recovery code emails the user and shows a banner "N codes left"; when ≤ 2 left, prompt to regenerate.
- **BR-F01-33** SMS factor is disabled platform-wide by default (`PLATFORM_SMS_MFA_ENABLED=false`); if enabled it can only be a **backup** (requires another active factor) and never satisfies org-enforced MFA when org setting `phishing_resistant_only` (future, Open question).
- **BR-F01-34** Removing an MFA factor requires step-up with a **different** factor or password+current factor; removing the last factor of a user who is member of an org with `mfa_required` and past grace → blocked `MFA_ENROLLMENT_REQUIRED` (message "Your organization <name> requires MFA").
- **BR-F01-35** Org-enforced MFA (`organization.mfa_required`): members without an active factor are allowed in until `max(mfa_required_since, member.joined_at) + mfa_grace_period_days` with a persistent banner; after that `MFA_ENROLLMENT_REQUIRED` (redirect to enrollment). Toggling on requires the toggling user to have MFA. Requires entitlement `security.mfa_enforcement`. Platform support impersonation sessions always require the support user's own MFA (WebAuthn only).
- **BR-F01-36** Platform users with `platform_role ≠ none` must have an active WebAuthn factor; sessions for them always require AAL2 via WebAuthn.

### 6.6 Sessions
- **BR-F01-40** A session is valid iff `status = active` AND `now < expires_at` AND `now < last_refreshed_at + idle_timeout_minutes` AND user `status ∈ (active, pending_verification)`. Org policies (stricter idle/absolute) are evaluated per org in `evaluate_org_access` and produce `SESSION_REAUTH_REQUIRED` for that org only (the session remains valid for other orgs).
- **BR-F01-41** *(amended, 06 §5)* A session has one opaque token for its whole life; nothing rotates. Using the session extends its idle timeout (`last_refreshed_at = now`) at most once per `SESSION_UPDATE_AGE`. Refresh-token reuse detection no longer exists; the remaining controls against a stolen session are listed in 06 §5.2.
- **BR-F01-42** *(amended)* There are no access tokens and no token claims. The gateway loads the `user_session` row on each request and takes `aal`, `auth_method`, `authenticated_at` and the impersonation grant from it. Permissions are resolved per request by F02 with a ≤ 30 s cache keyed by `(user, org, roles_version)`.
- **BR-F01-43** *(amended)* Session revocation (any reason) takes effect on the next request, because the session row is read on every request. No session cache is enabled at launch; if one is added, its lifetime is ≤ 60 s (06 AU-11).
- **BR-F01-44** Events that revoke **all other** sessions: password change/reset, email change, MFA factor removal, recovery-code regeneration (other sessions only), "sign out everywhere". Events that revoke **all** sessions: account disabled, deletion, email revert, "This wasn't me".
- **BR-F01-45** Max 50 active sessions per user; creating the 51st evicts the least-recently active (`evicted`).
- **BR-F01-46** New-device detection: a successful sign-in where no session (incl. ended within 180 d) has the same `device_id` → `login.new_device` security event + email "New sign-in to your account" (browser, OS, approx. location, time, IP, "This wasn't me" link). Not sent for the very first sign-in after sign-up or for SSO sign-ins when the org disables it (always sent for owners).
- **BR-F01-47** Suspicious sign-in: country differs from all sessions in 90 d AND IP reputation poor, or "impossible travel" (> 900 km/h between consecutive sign-ins) → require MFA if enrolled (even if device remembered) or email verification code (6 digits, 10 min) if no MFA; event `login.suspicious`.

### 6.7 Step-up re-authentication
- **BR-F01-50** Operations marked **[step-up]** require `session.reauthenticated_at` (or `authenticated_at` if more recent) within `STEP_UP_MAX_AGE` (10 min); otherwise `STEP_UP_REQUIRED` with `details: { max_age_seconds: 600, methods: ["password","webauthn","totp","sso"] }`. Step-up method must be at least as strong as the user's strongest: if the user has MFA, step-up requires a second factor (TOTP/WebAuthn) — password alone is insufficient; SSO-enforced users step up via SSO re-auth with `prompt=login` / `ForceAuthn=true`.
- **BR-F01-51** Sensitive operations (normative list; owning modules mark them in their API sections):

| Module | Operation(s) |
|---|---|
| F01 | `me.change_password`, `me.set_password`, `me.change_email`, `me.mfa.totp_enroll_start`, `me.mfa.webauthn_register_start`, `me.mfa.remove_factor`, `me.recovery_codes.regenerate`, `me.identity.unlink`, `me.delete_account`, `me.sessions.revoke_all`, `sso_connection.update` (when changing certs/issuer/secret), `sso_connection.set_enforcement`, `sso_connection.rotate_scim_token`, `sso_connection.delete`, `sso_domain.delete`, `support_access_grant.create` |
| F02 | `organization.update_security_policy`, `organization.transfer_ownership`, `organization.delete`, `organization.cancel_deletion`, `member.update_roles` (when granting Owner/Admin or any `org.*:write`), `member.remove` (of an Admin/Owner), `role.update` (system-level permissions added), `environment.delete`, `environment.reset`, `environment.promote_config` (into production), `environment_domain.create` for production, `audit_log.stream.create/update` |
| F03 | `billing.payment_method.add`, `billing.payment_method.set_default`, `subscription.change_plan` (downgrade), `subscription.cancel`, `billing_account.update` (tax ID / billing email) |
| F04 | `api_key.create` (secret/restricted), `api_key.roll`, `personal_access_token.create`, `oauth_client.create` (confidential), `webhook_endpoint.reveal_secret`, `app.install` (with `*:write` permissions), MCP consent granting write scopes |
| F14 | `customer.impersonate` (staff "log in as customer"), `customer.erase` |
| F16/F18 | `payment_gateway_config.update` (live credentials), `order.refund` above channel threshold (F18 decides threshold) |
| F23 | `export.run` for `customers` |
- **BR-F01-52** Non-interactive principals (API keys, app tokens) are not subject to step-up. PAT/OAuth tokens acting for a user (F04) on a step-up operation receive `STEP_UP_REQUIRED` with `details.approval_url`; the user approves in a dashboard session (step-up performed there), which records a one-time approval (`user_token purpose=step_up_link`, 10 min, bound to operation name + input hash) the client retries with header `Step-Up-Approval: <token>`.

### 6.8 SSO & domains
- **BR-F01-54** JIT mappings and SCIM group mappings can never assign the system **Owner** role (validation error `INVALID`, field `assignments[].role_id`); Owner is only granted via F02 `organization.transfer_ownership` / owner bootstrap.
- **BR-F01-55** SSO requires entitlement `security.sso` (F03); SCIM requires `security.scim`. Losing entitlement (downgrade) sets connections `inactive` after 14-day notice (F03 downgrade validation lists it); enforcement is lifted, owners notified.
- **BR-F01-56** A domain can be **verified** by only one org globally; a second org may add it as `pending` but verification fails with `DOMAIN_ALREADY_CLAIMED` while the first holds it. Re-verification runs every 7 days; 3 consecutive failures over ≥ 72 h → `expired`, enforcement on connections relying only on that domain falls back to `optional`, admins emailed.
- **BR-F01-57** `enforcement = required` requires: connection `active`, a successful test login by the acting admin through this connection within the last 24 h (`last_test_result.ok`), and either ≥ 1 verified domain assigned or `applies_to_all_members`. The acting admin must themselves be able to sign in via the connection (prevents lock-out).
- **BR-F01-58** Enforcement scope: applies to org members whose `user_account.email` domain matches a verified domain assigned to the connection (or all members if `applies_to_all_members`). Members from other domains (agencies) keep normal methods. Owner break-glass: if `allow_owner_bypass`, Owners may access with password/passkey **and** AAL2; each use → `sso.break_glass_used`, email to all owners.
- **BR-F01-59** SSO discovery on sign-in screen: when the email's domain is verified and assigned to an **active** connection, the UI shows "Continue with SSO" (and hides password if enforced and user is not a bypass-eligible owner). Discovery API reveals only `{ sso: true, connection_id }` for verified domains (domain verification is public by DNS anyway); unknown domains return `{ sso: false }` with identical timing.
- **BR-F01-60** JIT: on SSO sign-in for a user not yet a member: if `jit_enabled` and email domain ∈ `organization.allowed_email_domains` (when non-empty) and (email domain verified by this org OR connection `applies_to_all_members`) → create user (if absent) + member (`source = jit`) + role assignments from mappings; if no mapping matches and `jit_default_role_id` is NULL → reject `NOT_PROVISIONED` (shown as "Your account hasn't been granted access. Contact your administrator."). Seat limit (`staff_seats.max`) exceeded → `PLAN_LIMIT_EXCEEDED`, admins emailed.
- **BR-F01-61** An existing user (signed up with password) whose email domain is verified by an org can sign in via that org's SSO; the SSO identity is linked automatically only if the asserted email equals the user's verified email **and** the domain is verified by that org (IdP authoritative for its verified domains).
- **BR-F01-62** SCIM-managed members (`organization_member.source = scim`): role assignments with `source = scim` are read-only in the dashboard; admins may add extra **manual** assignments. Suspending/removing a SCIM member in the dashboard is allowed but the IdP will re-activate on next PATCH (warning shown).
- **BR-F01-63** SAML: responses must be signed (Response or Assertion), `Destination` = ACS URL, `Audience` = SP entity id, `InResponseTo` must match a pending request (SP-initiated) unless IdP-initiated is enabled (`saml_allow_idp_initiated` — **not offered** in v1; IdP-initiated is rejected), `NotBefore/NotOnOrAfter` within ±3 min skew, assertion IDs single-use (replay cache 24 h), XML signature wrapping defenses (schema validation, signed element must be the one consumed), no DTDs/external entities.
- **BR-F01-64** OIDC: authorization code + PKCE (S256), `state` + `nonce` validated, ID token signature via issuer JWKS (cached 1 h, refetch on unknown `kid`), `iss`, `aud`, `exp`, `iat` (±3 min). `email_verified` must be true, unless the email domain is verified by the org (then trusted).

### 6.9 Support impersonation
- **BR-F01-65** Impersonation requires: an `active` grant for the org, the support user's `platform_role ∈ (support, support_admin)` and in `allowed_support_user_ids` when non-empty, org entitlement `support_access.enabled` and `organization.support_access_enabled = true`, support user session at AAL2 via WebAuthn within 10 min.
- **BR-F01-66** Impersonation session: `auth_method = impersonation`, absolute lifetime = min(4 h, grant.expires_at − now); idle 30 min; restricted to `grant.organization_id`, `store_ids`, `environment_types`. Effective permissions: `read_only` ⇒ all `*:read` codes held by the system Admin (org) and Store admin (store) roles, excluding `customers:export`, `exports:run`, `org.audit_log:export`; `full` ⇒ Admin + Store admin permissions minus the denylist: `org.billing:*` (except read), `org.ownership:transfer`, `org.settings:delete`, `org.members:*` (except read), `org.roles:write`, `org.sso:*` (except read), `org.settings:manage_security`, `org.api_keys:write`, `api_keys:write`, `customers:impersonate`, `customers:erase`, `customers:export`, `payments:refund`, `orders:refund`, `exports:run`.
- **BR-F01-67** Every request in an impersonation session writes `audit_log_entry.impersonator_user_id` + `support_access_grant_id` (reads too: a sampled "viewed" audit entry per resource type per 5 min). The dashboard shows a non-dismissible banner to the support user; org admins see "Support session active" indicator and can terminate it immediately (revokes grant → sessions revoked within 60 s).
- **BR-F01-68** Grant creation/revocation emails all org Owners and Admins. Expiry sweeper sets `expired` and revokes sessions (`grant_expired`).

### 6.10 Account deletion
- **BR-F01-70** `me.delete_account` is blocked with `SOLE_OWNER` (details: list of `{organization_id, name}`) while the user is the **only** active Owner of any org with status ≠ deleted. The user must transfer ownership (F02) or delete those orgs first.
- **BR-F01-71** Deletion request → status unchanged, `deletion_requested_at` set, confirmation email; all sessions revoked; after 14 days sweeper anonymizes (§8.14) unless canceled by signing in and clicking "Cancel deletion" (sign-in allowed during grace only to cancel). Memberships removed immediately at request time (F02 `member.remove` with actor system) — so sole-owner check is re-run at that moment.
- **BR-F01-72** Audit log entries and timelines keep `actor_id` = deleted user id; display name resolves to "Deleted user".

---

## 7. State machines

### 7.1 `user_account.status`
```mermaid
stateDiagram-v2
    [*] --> pending_verification : sign_up (email/password, magic link)
    [*] --> active : sign_up via invitation / verified social / SSO JIT / SCIM
    pending_verification --> active : email verified
    pending_verification --> [*] : 30 d unverified & no memberships (hard delete)
    active --> disabled : platform disable / "This wasn't me" lock
    disabled --> active : platform re-enable / user completes recovery (password reset + email confirm)
    active --> deleted : deletion grace elapsed (anonymized)
    disabled --> deleted : platform deletion
    deleted --> [*]
```
Notes: `deletion_requested_at` is an overlay on `active` (not a state). `locked_until` is an overlay (temporary lockout), not a state.

### 7.2 `user_session.status`
```mermaid
stateDiagram-v2
    [*] --> mfa_pending : primary auth OK, user has MFA (or suspicious sign-in)
    [*] --> active : primary auth OK, no MFA required / passkey / SSO with trusted MFA
    mfa_pending --> active : second factor verified (≤ 10 min)
    mfa_pending --> expired : MFA_PENDING_TTL elapsed
    mfa_pending --> revoked : 5 failed factor attempts
    active --> active : activity (extend idle timeout) / step-up
    active --> expired : idle timeout or absolute lifetime reached
    active --> revoked : sign out / revoke / policy / account disabled
    expired --> [*]
    revoked --> [*]
```
`mfa_pending` sessions cannot authenticate API calls (how this state maps onto Better Auth is open item 06 AT-03); they hold an `mfa_pending` `user_token` and can only call `auth.mfa.verify`, `auth.mfa.challenge`, `auth.sign_out`.

### 7.3 `sso_connection.status`
```mermaid
stateDiagram-v2
    [*] --> draft : create
    draft --> testing : required protocol fields complete
    testing --> testing : test login failed / config edited
    testing --> active : activate (test login succeeded ≤ 24 h)
    active --> inactive : deactivate / entitlement lost / admin
    inactive --> testing : edit config
    inactive --> active : reactivate (test ≤ 24 h)
    draft --> [*] : delete
    testing --> [*] : delete
    inactive --> [*] : delete
    active --> [*] : delete (only if enforcement = optional; step-up)
```
Enforcement transitions: `optional → required` only from `active` (BR-F01-57); deactivating an active connection forces `enforcement = optional` first (UI does both with confirmation).

### 7.4 `sso_domain.status`
```mermaid
stateDiagram-v2
    [*] --> pending : add domain
    pending --> verified : TXT found & matches & not claimed
    pending --> failed : 72 h without success (checks per §8.11)
    failed --> pending : "Check again" / edit
    verified --> verified : weekly re-check OK
    verified --> expired : 3 consecutive weekly failures (≥ 72 h)
    expired --> pending : "Check again"
    pending --> [*] : delete
    failed --> [*] : delete
    verified --> [*] : delete (step-up)
    expired --> [*] : delete
```

### 7.5 `support_access_grant.status`
```mermaid
stateDiagram-v2
    [*] --> requested : support requests access (ticket)
    [*] --> active : org admin grants directly
    requested --> active : org admin approves (sets duration/scope)
    requested --> declined : org admin declines
    requested --> expired : not answered in 7 d
    active --> revoked : org admin revokes / support ends early
    active --> expired : expires_at reached
    revoked --> [*]
    expired --> [*]
    declined --> [*]
```

---
## 8. Algorithms & computations

### 8.1 Password sign-in (primary + MFA)
```pseudo
function sign_in_password(email, password, remember, device_id, ip, ua, challenge_token?):
  email = normalize_email(email)
  rate_limit.check(["signin:ip:"+ip, "signin:email:"+sha256(email)])        // RATE_LIMITED
  if ip_in_challenge_mode(ip) and not captcha.verify(challenge_token): raise RATE_LIMITED{challenge_required:true}

  user = user_account.find_by_email(email)            // status <> deleted
  if user is null or user.password_hash is null:
      argon2.verify(DUMMY_HASH, password)              // timing equalization
      record_failure(null, email, ip, "INVALID_CREDENTIALS"); raise INVALID_CREDENTIALS
  if user.locked_until > now:
      argon2.verify(user.password_hash, password)      // same timing, result ignored
      record_failure(user, ...,"ACCOUNT_LOCKED"); raise INVALID_CREDENTIALS   // lock disclosed only by email
  if not argon2.verify(user.password_hash, password):
      on_primary_failure(user, ip)                     // §8.3
      raise INVALID_CREDENTIALS
  if user.status == disabled: raise ACCOUNT_DISABLED
  if user.deletion_requested_at: return limited_session_for_cancel_deletion(user)

  reset_failures(user)
  maybe_rehash(user, password)
  if needs_breach_recheck(user): async hibp_check_and_flag(user, password)   // §8.4 (also sync if never checked, 1.5 s budget)

  risk = assess_risk(user, device_id, ip)              // §8.6
  return establish_session(user, method="password", remember, device_id, ip, ua, risk)

function establish_session(user, method, remember, device_id, ip, ua, risk, sso_conn=null, idp_mfa=false):
  needs_mfa = user.mfa_enabled and not (method in [passkey]) and not (method in [saml,oidc] and idp_mfa and sso_conn.trust_idp_mfa)
  if not user.mfa_enabled and risk.suspicious: needs_email_otp = true
  s = user_session.insert(status = needs_mfa or needs_email_otp ? mfa_pending : active,
        auth_method = method, sso_connection_id = sso_conn?.id,
        aal = (method == passkey or (idp_mfa and sso_conn.trust_idp_mfa)) ? 2 : 1,
        mfa_verified_at = aal==2 ? now : null, mfa_method = method==passkey ? passkey : (aal==2 ? idp : null),
        authenticated_at = now, last_refreshed_at = now,
        idle_timeout_minutes = remember ? SESSION_IDLE_DEFAULT : REMEMBER_DEVICE_OFF_IDLE,
        expires_at = now + SESSION_ABSOLUTE_DEFAULT, is_remembered = remember,
        device_id, user_agent = ua, created_ip = ip, last_ip = ip, geo = geoip(ip))
  enforce_max_sessions(user)                           // evict LRU beyond 50
  if s.status == mfa_pending:
      t = user_token.issue(user, purpose = mfa_pending, session_id = s.id, ttl = MFA_PENDING_TTL,
                           payload = { email_otp: needs_email_otp ? send_email_otp(user) : null })
      return { status: "mfa_required", mfa_token: t.raw, factors: list_factor_summaries(user) }
  return finalize_session(s, risk)

function finalize_session(s, risk):
  s.token = random_token()                            // session row and token are created by Better Auth (06 §5)
  user.last_login_at = now; user.last_login_ip = s.last_ip
  security_event("login.succeeded", s)
  if risk.new_device and not risk.first_login_after_signup: send_email("new_device_sign_in", ...); security_event("login.new_device")
  emit user.signed_in { session_id, auth_method, aal, new_device }
  set_cookie(SESSION_COOKIE, s.token, HttpOnly, Secure, SameSite=Lax, Max-Age = idle)   // name and scope: F04 §9.2.1, 06 AT-05
  return { status: "signed_in", session_id: s.public_id, session_expires_at: s.expires_at }
```

### 8.2 Session validation & idle extension

*(Rewritten 2026-12-04; replaces refresh rotation and reuse detection. 06 §5.)*

```pseudo
function validate_session(token, ip, ua):               // API gateway, every dashboard request
  s = user_session.find_by_token(token)                 // Better Auth session lookup, platform scope (06 TN-05)
  if s is null or s.status != active: raise SESSION_EXPIRED
  if now >= s.expires_at or now >= s.last_refreshed_at + s.idle_timeout_minutes:
      s.status = expired; raise SESSION_EXPIRED
  user = s.user
  if user.status not in (active, pending_verification): revoke(s, account_disabled); raise SESSION_EXPIRED
  if now - s.last_refreshed_at >= SESSION_UPDATE_AGE:   // extends the idle timeout, at most once per interval
      s.last_refreshed_at = now; s.last_ip = ip; update geo if ip changed
  if now - s.last_active_at >= 60s: s.last_active_at = now
  return s                                              // org policy is then checked by evaluate_org_access (§8.12)
```

### 8.3 Lockout & backoff
```pseudo
function on_primary_failure(user, ip):
  user.failed_login_count += 1
  lock_minutes = case user.failed_login_count
                   when >= 20 -> 1440
                   when >= 15 -> 30
                   when >= 10 -> 5
                   when >= 5  -> 1
                   else 0
  if lock_minutes > 0:                                  // (amended, F01.2) every failure from the 5th on renews the lock of its tier,
                                                       // so waiting out one minute does not buy free attempts
      user.locked_until = now + lock_minutes
      security_event("login.locked", details={failures: n, minutes})
      emit user.locked
      if user.failed_login_count in (5, 15, 20): send_email("account_locked", unlock_link = user_token.issue(account_unlock, ttl=24h))
  security_event("login.failed", failure_code = INVALID_CREDENTIALS)
  emit user.sign_in_failed  (throttled: max 1 event / user / minute)

function reset_failures(user): user.failed_login_count = 0; user.locked_until = null
```
Per-IP / per-email sliding windows (BR-F01-21) are independent of account lockout and apply to non-existent emails as well.

### 8.4 Breached-password check (HIBP k-anonymity)
```pseudo
function is_breached(password) -> (bool, count) | UNKNOWN:
  sha1 = upper(hex(SHA1(utf8(nfkc(password)))))
  prefix = sha1[0:5]; suffix = sha1[5:]
  resp = http.get("https://api.pwnedpasswords.com/range/" + prefix,
                  headers={"Add-Padding": "true", "User-Agent": "commerce-platform"}, timeout=1.5s)
       // cache by prefix 24 h (response is not secret-dependent beyond prefix)
  if resp fails: return UNKNOWN
  for line in resp.lines:                                  // "SUFFIX:COUNT"
      (sfx, cnt) = line.split(":")
      if constant_time_eq(sfx, suffix) and int(cnt) > 0: return (true, int(cnt))
  return (false, 0)

on set/change/reset password:
  r = is_breached(pw)
  if r == (true, n): raise PASSWORD_BREACHED{breach_count:n}
  if r == UNKNOWN: queue recheck_on_next_login(user)          // fail-open BR-F01-12
on successful sign-in (password method) when password_breach_checked_at is null or older than 30 d:
  r = is_breached(pw)  (inside the request, 1.5 s budget, *(amended, F01.2)*: the scoped transaction ends with the request, so
                        the repeat check cannot run after it; the plaintext is held only in memory for the request)
  if breached: user.must_change_password = true; security_event("password.breached_detected"); send_email("password_breached")
  user.password_breach_checked_at = now (unless UNKNOWN)
```
`must_change_password = true` ⇒ after sign-in, every API call except `me.change_password`, `me.get`, `auth.sign_out` returns `PASSWORD_POLICY` with `details.reason = "must_change"` (dashboard routes to change-password screen).

### 8.5 TOTP verification (drift & replay)
```pseudo
function verify_totp(factor, code):
  if not regex("^[0-9]{6}$", code): return false
  secret = kms.decrypt(factor.totp_secret_ref)
  t = floor(unix_now() / 30)
  for step in [t-1, t, t+1]:                                // ±30 s drift
      if constant_time_eq(hotp(secret, step, sha1, 6), code):
          // atomic compare-and-set to block replay incl. concurrent use
          updated = UPDATE user_mfa_factor SET totp_last_used_step = step, last_used_at = now
                    WHERE id = factor.id AND (totp_last_used_step IS NULL OR totp_last_used_step < step)
          return updated == 1
  return false
```

### 8.6 Risk assessment (new device, suspicious)
```pseudo
function assess_risk(user, device_id, ip):
  geo = geoip(ip)
  known_device = exists user_session where user_account_id=user.id and device_id=device_id
                 and (status=active or coalesce(revoked_at, expires_at) > now - 180d)
  recent = user_session for user in last 90 d
  new_country = geo.country not in recent.countries and recent not empty
  last = most recent session sign-in (ip, geo, authenticated_at)
  impossible = last and haversine(last.geo, geo) / hours(now - last.authenticated_at) > 900
  bad_ip = ip_reputation(ip) in (tor_exit, known_abuse)
  return { new_device: not known_device, first_login_after_signup: count(sessions)=0,
           suspicious: impossible or (new_country and bad_ip) }
```

### 8.7 WebAuthn ceremonies
```pseudo
// Registration (2FA key or passkey) — requires step-up (BR-F01-51)
function webauthn_register_start(user, kind: "security_key" | "passkey"):
  challenge = random(32)
  t = user_token.issue(user, webauthn_challenge, ttl=5m, payload={challenge, type:"registration", kind})
  return PublicKeyCredentialCreationOptions{
     rp: {id: RP_ID, name: "Commerce"}, user: {id: user.webauthn_user_handle, name: user.email, displayName: user.full_name},
     challenge, pubKeyCredParams: [ES256(-7), EdDSA(-8), RS256(-257)], timeout: 300000,
     excludeCredentials: user's active webauthn credential ids,
     authenticatorSelection: kind=="passkey" ? {residentKey:"required", userVerification:"required"}
                                             : {residentKey:"discouraged", userVerification:"preferred"},
     attestation: "none" }, challenge_id = t.id

function webauthn_register_finish(user, challenge_id, credential, name):
  t = consume(challenge_id) ; assert t.purpose==webauthn_challenge and not expired
  verify clientDataJSON.type == "webauthn.create", challenge == t.payload.challenge, origin ∈ ALLOWED_ORIGINS
  verify authData.rpIdHash == SHA256(RP_ID); flags.UP; if passkey: flags.UV
  parse attestedCredentialData → (cred_id, cose_pubkey, aaguid); reject alg not allowed; reject if cred_id exists
  insert user_mfa_factor(type=webauthn, status=active, name, credential fields, sign_count, is_passwordless = (kind=="passkey"), BE/BS flags, transports)
  on_first_factor_activated(user)   // generate recovery codes if none, set mfa_enabled
  emit user.mfa_factor_added; security_event("mfa.factor_added"); send_email("mfa_factor_added")

// Authentication: as 2nd factor (allowCredentials = user's creds) or passwordless (allowCredentials = [], discoverable)
function webauthn_auth_finish(challenge_id, assertion, session?):
  t = consume(challenge_id)
  factor = user_mfa_factor by credential id (status=active); if passwordless: require factor.is_passwordless
  if passwordless: user = factor.user and assert assertion.userHandle == user.webauthn_user_handle
  verify type "webauthn.get", challenge, origin, rpIdHash, flags.UP, (UV if passwordless or org requires)
  verify signature over authData || SHA256(clientDataJSON) with stored public key
  if factor.sign_count > 0 or new_count > 0:
      if new_count <= factor.sign_count: security_event("mfa.clone_suspected"); raise MFA_INVALID_CODE
  factor.sign_count = new_count; factor.last_used_at = now
  return user, factor
```

### 8.8 Recovery code verify
```pseudo
function verify_recovery_code(user, input):
  n = normalize_crockford(input)                         // 10 chars
  for rc in user_recovery_code where user=user and used_at is null:
      if argon2.verify(rc.code_hash, n):
          UPDATE ... SET used_at = now WHERE id = rc.id AND used_at IS NULL  -- must affect 1 row
          remaining = count unused
          send_email("recovery_code_used", remaining); security_event("mfa.recovery_code_used")
          return true
  return false
```

### 8.9 SSO sign-in (SAML & OIDC) with JIT
```pseudo
function sso_start(connection_id | email, return_to):
  conn = resolve(connection_id) or discover_by_email_domain(email)      // must be status in (active, testing[test mode only])
  sso_state = { state, nonce, pkce_verifier, saml_request_id, return_to (relative path only), connection_id, test_mode, step_up }
  // kept in server-side cache (TTL OAUTH_STATE_TTL / SAML_REQUEST_TTL) keyed by `state`, plus a signed, HttpOnly
  // `sso_state` cookie binding it to this browser; never in user_token (no user yet)
  if conn.protocol == oidc:
      redirect conn.authorization_endpoint ? response_type=code & client_id & redirect_uri=conn.oidc_redirect_uri
               & scope=join(conn.oidc_scopes) & state & nonce & code_challenge=S256(verifier) & code_challenge_method=S256
               & login_hint=email & prompt=(step_up ? "login" : omitted) & max_age=(step_up ? 0 : omitted)
  else:
      AuthnRequest{ID=saml_request_id, Destination=conn.saml_idp_sso_url, AssertionConsumerServiceURL=conn.acs_url,
                   Issuer=conn.sp_entity_id, NameIDPolicy=conn.saml_name_id_format, ForceAuthn=step_up}
      sign if conn.saml_sign_authn_request; HTTP-Redirect binding (deflate+base64, RelayState=state)

function sso_callback(conn, response):
  claims = conn.protocol == oidc ? oidc_exchange_and_validate(conn, response)   // BR-F01-64
                                 : saml_validate(conn, response)                 // BR-F01-63
  attrs = apply_attribute_mapping(conn.attribute_mapping, claims)
  email = normalize_email(attrs.email); require email
  subject = conn.protocol == oidc ? claims.sub : assertion.NameID (persistent) or email
  idp_mfa = conn.protocol == oidc ? ("mfa" in claims.amr or "otp" in claims.amr or "hwk" in claims.amr)
                                  : authn_context ∈ conn.saml_mfa_authn_contexts
  if state.test_mode:
      conn.last_tested_at = now; conn.last_test_result = {ok:true, claims_preview: redact(attrs), groups: attrs.groups[:20]}
      return render_test_result
  org = conn.organization
  domain_verified = exists sso_domain(org, domain(email), status=verified)
  identity = user_identity.find(provider=conn.protocol, sso_connection_id=conn.id, provider_subject=subject)
  if identity: user = identity.user
  else:
      user = user_account.find_by_email(email)
      if user and not (domain_verified and user.email == email): raise SSO_ACCOUNT_CONFLICT   // ask to sign in & link (BR-F01-61)
      if user is null:
          if not conn.jit_enabled: raise NOT_PROVISIONED
          check org.allowed_email_domains (if non-empty) → EMAIL_DOMAIN_NOT_ALLOWED
          if not (domain_verified or conn.applies_to_all_members): raise NOT_PROVISIONED
          user = user_account.insert(email, full_name = attrs.full_name ?? join(first,last), status=active,
                                     email_verified_at=now, signup_source=sso_jit)
      identity = user_identity.insert(user, provider=conn.protocol, sso_connection_id=conn.id, provider_subject=subject,
                                      provider_email=email, provider_email_verified=true)
  identity.profile = redact(claims); identity.last_used_at = now
  member = F02.organization_member.find(org, user)
  if member is null:
      if not conn.jit_enabled: raise NOT_PROVISIONED
      assignments = evaluate_jit_mappings(conn, attrs)            // §8.10
      if assignments empty and conn.jit_default_role_id: assignments = [{role_id: conn.jit_default_role_id, scope_type:"organization"}]
      if assignments empty: raise NOT_PROVISIONED
      F02.member.provision(org, user, source=jit, assignments, source_ref=conn.id)   // checks staff_seats.max → PLAN_LIMIT_EXCEEDED; F02 emits member.joined
  else if member.status == suspended: raise PERMISSION_DENIED ("Your access to <org> is suspended")
  else if conn.jit_update_roles_on_login and member.source == jit:
      F02.role_assignment.sync(member, source=jit, source_ref=conn.id, desired=evaluate_jit_mappings(conn, attrs))
  conn.last_login_at = now
  security_event("sso.login_succeeded", org)
  s = establish_session(user, method=conn.protocol, remember=true, device_id, ip, ua, assess_risk(...), sso_conn=conn, idp_mfa)
  s.active_organization_id = org.id
  return redirect(state.return_to ?? "/o/" + org.slug)
```
`SSO_ACCOUNT_CONFLICT` is an F01 domain error (UI: "An account with this email already exists. Sign in with your existing method, then link SSO in Settings → Security."). Errors of the callback render the "SSO sign-in failed" screen with a reference id; details recorded in `security_event sso.login_failed` with `failure_code ∈ {SAML_SIGNATURE_INVALID, SAML_AUDIENCE_MISMATCH, SAML_EXPIRED, SAML_REPLAY, SAML_INRESPONSETO_UNKNOWN, OIDC_STATE_MISMATCH, OIDC_NONCE_MISMATCH, OIDC_TOKEN_EXCHANGE_FAILED, OIDC_ID_TOKEN_INVALID, EMAIL_MISSING, EMAIL_NOT_VERIFIED, NOT_PROVISIONED, EMAIL_DOMAIN_NOT_ALLOWED, PLAN_LIMIT_EXCEEDED, CONNECTION_INACTIVE}` shown to org admins in the connection's "Recent sign-ins" log.

### 8.10 JIT / SCIM mapping evaluation
```pseudo
function evaluate_jit_mappings(conn, attrs) -> set<Assignment>:
  out = {}
  for rule in conn.jit_role_mappings:
      values = as_list(rule.match.attribute startswith "raw:" ? claims[raw_name] : attrs[rule.match.attribute])
      if matches(rule.match.operator, values, rule.match.value):   // equals: any v == value (case-insensitive)
          out ∪= rule.assignments                                  // contains: any v contains value; regex: RE2, 100 ms budget
  return dedupe(out, key = (role_id, scope_type, store_id, environment_id, sorted(channel_ids)))

function scim_desired_assignments(org, user) -> set<Assignment>:
  return ∪ { g.role_mappings for g in scim_group where org=org and user ∈ scim_group_member(g) }

function sync_scim_assignments(org, user):
  desired = scim_desired_assignments(org, user)
  // F02 sync replaces only assignments with source=scim; manual assignments untouched
  F02.role_assignment.sync(member(org,user), source=scim, source_ref_per_assignment = group id, desired)
  // assignment pointing to deleted store/env/channel is skipped and reported in scim_group.last_sync warnings
```

### 8.11 Domain verification (DNS TXT)
```pseudo
schedule after add: next_check_at = now + 1 min, then +5 min, +15 min, +1 h, every 1 h until 72 h → failed
function check_domain(d):
  records = dns.resolve_txt("_commerce-verification." + d.domain, resolvers = [system, 1.1.1.1, 8.8.8.8], dnssec_ok=true)
  d.last_checked_at = now; d.check_attempts += 1
  if any(r.strip() == "commerce-domain-verification=" + d.verification_token for r in records):
      if exists sso_domain where domain=d.domain and status=verified and organization_id != d.organization_id:
          d.status = failed; d.failure_reason = "DOMAIN_ALREADY_CLAIMED"; return
      d.status = verified; d.verified_at = now; d.next_check_at = now + 7d; d.consecutive_failures = 0; d.first_failure_at = null
      emit sso.domain.verified; security_event("sso.domain_verified"); email org admins
  else:
      d.failure_reason = records.empty ? "TXT_NOT_FOUND" : "TXT_MISMATCH"   // DNS timeout ⇒ "DNS_ERROR", not counted as failure for verified
      if d.status == verified:
          d.consecutive_failures += 1; d.first_failure_at = d.first_failure_at ?? now
          if d.consecutive_failures >= 3 and now - d.first_failure_at >= 72h: d.status = expired; relax_enforcement_if_needed(d); emit sso.domain.unverified
      elif now - d.created_at > 72h: d.status = failed
```
A domain claim dispute (domain verified by org A, org B proves control now): platform support process only (Open question Q4).

### 8.12 evaluate_org_access(session, org) — normative (shared contract §C)
Executed on every request whose context is an organization or an environment (env → store → org) for **user-session** principals and for F04 PAT/OAuth principals acting for a user (with that token's session-less equivalent: `aal`/`auth_time` from the token grant). Result cached per `(session_id, org_id)` for 60 s; cache busted on org policy change, membership change, session change.
```pseudo
function evaluate_org_access(session, org, request) -> OK{warnings[]} | error:
  warnings = []
  // 1. Org status (F02 states)
  switch org.status:
    deleted:          return NOT_FOUND
    pending_deletion: if not (is_owner(session.user, org) and request.op in PENDING_DELETION_ALLOWED): return ORG_PENDING_DELETION
                      // PENDING_DELETION_ALLOWED = {organization.get, organization.cancel_deletion, export ops, me.*}
    suspended:        if request.op not in SUSPENDED_ALLOWED: return ORG_SUSPENDED      // F03 allow-list: billing.*, export ops, member.list/get, organization.get
    read_only:        if request.is_mutation and request.op not in READ_ONLY_ALLOWED: return ORG_READ_ONLY  // F03 allow-list
  // 2. Membership / impersonation
  if session.auth_method == impersonation:
      g = support_access_grant(session.support_access_grant_id)
      if g.status != active or now >= g.expires_at or g.organization_id != org.id: return PERMISSION_DENIED
      if request.store_id and g.store_ids not empty and request.store_id ∉ g.store_ids: return PERMISSION_DENIED
      if request.environment and request.environment.type ∉ g.environment_types: return PERMISSION_DENIED
      return OK{impersonation: g}        // IP/SSO/MFA org policies do not apply; support AAL2 WebAuthn enforced at session level
  m = organization_member(org, session.user)
  if m is null: return NOT_FOUND                                   // do not leak org existence
  if m.status == suspended: return PERMISSION_DENIED{reason:"member_suspended"}
  // 3. IP allowlist
  if org.ip_allowlist not empty and entitlement(org, "security.ip_allowlist"):
      if not any(cidr_contains(c, request.client_ip) for c in org.ip_allowlist): 
          security_event("org_access.denied", failure_code=IP_NOT_ALLOWED); return IP_NOT_ALLOWED
  // 4. SSO enforcement
  for conn in sso_connection where org=org and status=active and enforcement=required:
      applies = conn.applies_to_all_members or exists sso_domain(org, conn, domain(session.user.email), verified)
      if not applies: continue
      if session.sso_connection_id == conn.id: continue                      // compliant
      if conn.allow_owner_bypass and is_owner(session.user, org) and session.aal == 2:
          note_break_glass_once_per_session(session, org)                    // security_event + email owners
          continue
      return SSO_REQUIRED{connection_id: conn.public_id}
  // 5. MFA enforcement
  if org.mfa_required and entitlement(org, "security.mfa_enforcement"):
      if not session.user.mfa_enabled and session.aal < 2:
          deadline = max(org.mfa_required_since, m.joined_at) + org.mfa_grace_period_days days
          if now < deadline: warnings += {code:"MFA_ENROLLMENT_DUE", deadline}
          else: return MFA_ENROLLMENT_REQUIRED{deadline}
      else if session.aal < 2: return MFA_REQUIRED
      // phishing-resistant policy (F02 organization.mfa_allowed_methods, default {totp,webauthn})
      if org.mfa_allowed_methods == {webauthn} and session.mfa_method not in (webauthn, passkey):
          if not user_has_factor(session.user, webauthn): return MFA_ENROLLMENT_REQUIRED{required_methods:["webauthn"]}
          return MFA_REQUIRED{allowed_methods:["webauthn"]}
  // 6. Org session lifetime policy (stricter than session's own)
  idle = org.session_idle_timeout_minutes ; absolute = org.session_absolute_lifetime_hours
  if (idle and now - session.last_activity_in_org(org) > idle minutes)        // tracked in fast store per (session, org)
     or (absolute and now - session.authenticated_at > absolute hours):
      return SESSION_REAUTH_REQUIRED{org_id}
  touch_last_activity_in_org(session, org); m.last_active_at = now (throttled 5 min)
  return OK{warnings}
```
Notes:
- `SESSION_REAUTH_REQUIRED` is resolved by a fresh primary authentication (+MFA) which **creates a new session** (old one revoked `org_policy`) — not by step-up.
- For F04 PAT/OAuth principals: steps 1–3 and 5 (aal of the token grant) apply; step 4 applies using the identity used at token creation; step 6 is replaced by token expiry.
- Errors map to HTTP 403 except `NOT_FOUND` (404) and `ORG_SUSPENDED` (403 for admin; storefront handled by F02/F03).

### 8.13 Step-up guard
```pseudo
function require_step_up(session, op, input):
  if principal is api_key or app: return
  if principal is pat_or_oauth:
      approval = header "Step-Up-Approval"
      if approval and user_token.consume(approval, purpose=step_up_link, payload.op == op, payload.input_hash == hash(input), user == principal.user): return
      t = user_token.issue(principal.user, step_up_link, ttl=10m, payload={op, input_hash: hash(input), client: principal.client_name, state:"pending"})
      raise STEP_UP_REQUIRED{approval_url: DASHBOARD + "/approve/" + t.raw_ref, expires_in:600}
  last = max(session.authenticated_at, session.reauthenticated_at)
  if now - last <= STEP_UP_MAX_AGE and (session.aal == 2 or not session.user.mfa_enabled): return
  raise STEP_UP_REQUIRED{max_age_seconds: 600, methods: allowed_step_up_methods(session)}

function allowed_step_up_methods(session):
  if session.sso_connection_id and sso enforced for user: return ["sso"]
  m = []
  if user.mfa_enabled: m += active factor types (webauthn, totp) + ["recovery_code"]   // password insufficient alone
  else: m += user.password_hash ? ["password"] : []; m += passkeys ? ["webauthn"] : []; m += social ? ["oauth_"+p] : []; m += ["email_code"] if nothing else
  return m

function step_up(session, method, proof):
  verify proof per method (password: argon2; totp: §8.5; webauthn: §8.7 with session user; sso: re-auth with ForceAuthn/prompt=login and same subject;
                           email_code: 6-digit code emailed, 10 min)
  rate_limit "stepup:"+session.id (10/15 min)
  session.reauthenticated_at = now; if method in (webauthn, totp, recovery_code, sso with idp_mfa): session.aal = 2, session.mfa_verified_at = now
  security_event("step_up.succeeded")
```

### 8.14 Account deletion & anonymization
```pseudo
function request_account_deletion(user):
  require_step_up
  sole = [o for o in F02.orgs_where_active_owner(user) if F02.count_active_owners(o) == 1 and o.status != deleted]
  if sole: raise SOLE_OWNER{organizations: sole}
  user.deletion_requested_at = now
  for m in memberships(user): F02.member.remove(m, actor=system, reason="account_deletion")
  revoke all sessions (account_deleted); cancel all PATs/OAuth grants (F04 hook user.deletion_requested)
  send_email("account_deletion_scheduled", cancel_until = now + 14d)

sweeper daily: for user where deletion_requested_at < now - 14d and status != deleted:
  user.email = "deleted+" + user.id + "@invalid.local"; full_name = null; phone = null; avatar → delete object
  password_hash = null; password_history = '{}'; delete user_identity, user_mfa_factor, user_recovery_code, user_token, scim_group_member
  security_event rows: ip, user_agent, city → null; email_attempted → null
  user_session rows: delete
  user.status = deleted; user.deleted_at = now
  emit user.deleted {user_id}
```

---
## 9. API

### 9.1 Conventions specific to F01
- F01 operations live on the **Platform (organization) Admin API** surface, not on environment-scoped Admin APIs. Pre-authentication operations (`auth.*`) are callable without a session; they are **not** exposed as MCP tools. `me.*` operations act on the calling user; they are exposed via MCP **read-only** subset only (`me_get`, `me_sessions_list`, `me_security_events_list`) — credential-changing operations are never MCP tools.
- *(amended, 06 §5)* Session transport for the dashboard: the session token travels only in the session cookie (`HttpOnly; Secure; SameSite=Lax`; name and scope per F04 §9.2.1 and 06 AT-05). The dashboard keeps no token in memory. CSRF: every state-changing request requires the `X-CSRF-Token` header (F04 §9.2.1) and an Origin check against the allowed dashboard origins.
- **[step-up]** marks operations guarded by §8.13. **[audit]** marks operations writing F02 `audit_log_entry` (org-scoped ones) — all `me.*` mutations write `security_event` instead.
- Common errors for all authenticated ops: `SESSION_EXPIRED`, `RATE_LIMITED`, plus `evaluate_org_access` errors for org-scoped ops.

### 9.2 Pre-authentication operations (`auth.*`)

| Operation | Input | Output | Side effects / events | Errors |
|---|---|---|---|---|
| `auth.sign_up` | `email`, `password`, `full_name`, `accept_terms: true`, `terms_version`, `marketing_opt_in?`, `invitation_token?`, `captcha_token?`, `dashboard_language?`, `timezone?` (browser-detected) | `{ status: "verification_sent" }` or (invitation) `{ status: "signed_in", session_id }` | Creates `user_account` (pending_verification or active with invitation), sends `email_verification`; `user.signed_up` | `INVALID` (email syntax), `REQUIRED`, `PASSWORD_POLICY`, `PASSWORD_BREACHED`, `INVITATION_EXPIRED` (F02), `RATE_LIMITED`. **Existing email**: returns the same `verification_sent` and emails the owner "Someone tried to sign up with your email" (no enumeration). Email domain with enforced SSO (and no invitation) → `SSO_REQUIRED{connection_id}` |
| `auth.resend_verification` | `email` | `{ ok: true }` | Re-issues token (invalidates previous) | `RATE_LIMITED` |
| `auth.verify_email` | `token` | `{ status: "verified", signed_in: bool, session_id? }` — signs in only if same `device_id` as sign-up | user → active; `user.email_verified` | `TOKEN_INVALID`, `TOKEN_EXPIRED` |
| `auth.discover` | `email` | `{ methods: ["password","magic_link","passkey","google","github","microsoft"], sso: { required: bool, connection_id?, organization_name? } }` — `methods` is constant (not user-specific) to avoid enumeration; only `sso` varies by **domain** | — | `RATE_LIMITED` |
| `auth.sign_in_password` | `email`, `password`, `remember: bool`, `captcha_token?` | `{ status: "signed_in", session_id, session_expires_at }` \| `{ status: "mfa_required", mfa_token, factors: [{id,type,name}], default_factor_id }` \| `{ status: "password_change_required", … }` | §8.1; `user.signed_in` / `user.sign_in_failed`; `user.new_device_sign_in` | `INVALID_CREDENTIALS`, `ACCOUNT_DISABLED`, `RATE_LIMITED{challenge_required?}`, `SSO_REQUIRED` (only when the user's **every** org enforces SSO for them and no owner bypass applies — otherwise sign-in succeeds and org access is gated per org) |
| `auth.magic_link_request` | `email`, `return_to?`, `captcha_token?` | `{ ok: true, request_id }` (always; *(amended, F01.3)* the id of the `magic_link` token row, which the asking browser polls; an address without an account gets an ownerless placeholder row, so polling it looks the same) | Email with link (15 min) if user exists & active/pending; bound to `device_id` | `RATE_LIMITED` |
| `auth.magic_link_consume` | `token`, `action?: approve\|decline` *(amended, F01.3)* | same as `sign_in_password` output, or `{ status: "approved_other_device" }` | Marks email verified if pending; BR-F01-18. In another browser: `{ status: "approval_required", requester }` without using the link up; `approve` → `approved_other_device`; `decline` → `declined` | `TOKEN_INVALID`, `TOKEN_EXPIRED` |
| `auth.magic_link_poll` | `request_id` | `{ status: "pending" \| "approved" \| "expired" }` then tokens when approved | For cross-device approvals | `TOKEN_EXPIRED` |
| `auth.oauth_start` | `provider ∈ {google, github, microsoft}`, `intent ∈ {sign_in, sign_up, link}`, `return_to?`, `invitation_token?` | `{ authorization_url }` | Stores state/PKCE (10 min) | `INVALID` |
| `auth.oauth_callback` | `provider`, `code`, `state` | sign-in output, or `{ status: "link_required", email }` (BR-F01-17) | Creates user (signup_source=oauth_*) / identity; `user.signed_up`, `user.signed_in` | `TOKEN_INVALID` (state), `EMAIL_NOT_VERIFIED`, `IDENTITY_ALREADY_LINKED` (subject linked to a different user), `SSO_REQUIRED` |
| `auth.passkey_options` | — | `PublicKeyCredentialRequestOptions` (empty allowCredentials, UV required) + `challenge_id` | — | `RATE_LIMITED` |
| `auth.sign_in_passkey` | `challenge_id`, `assertion` | sign-in output (aal 2) | §8.7 | `INVALID_CREDENTIALS`, `ACCOUNT_DISABLED` |
| `auth.mfa_challenge` | `mfa_token`, `factor_id` | for webauthn: request options + `challenge_id`; for sms: `{ sent_to: "+48 •••• ••12" }` | SMS sent (rate-limited 1/min) | `TOKEN_EXPIRED`, `RATE_LIMITED` |
| `auth.mfa_verify` | `mfa_token`, `method ∈ {totp, webauthn, recovery_code, sms, email_code}`, `code?`, `challenge_id?`, `assertion?`, `remember_device?` (n/a v1) | sign-in output | Session → active, aal 2 | `MFA_INVALID_CODE` (details `{ attempts_left }`), `TOKEN_EXPIRED`, `RATE_LIMITED` |
| `auth.sign_out` | — | `{ ok }` | Session revoked (`user_signout`); `user.session_revoked`; for SSO sessions with `saml_idp_slo_url`, returns `{ idp_logout_url }` (SP-initiated SLO, optional) | — |
| `auth.password_reset_request` | `email`, `captcha_token?` | `{ ok: true }` | Email link 60 min (if account exists with password or not — for no-password accounts the email offers "Set a password") | `RATE_LIMITED` |
| `auth.password_reset_complete` | `token`, `new_password` | `{ ok: true }` (user must sign in) | Sets password, clears lockout, revokes all sessions, emails; `user.password_reset` | `TOKEN_INVALID`, `TOKEN_EXPIRED`, `PASSWORD_POLICY`, `PASSWORD_BREACHED` |
| `auth.unlock` | `token` | `{ ok }` | Clears lockout; `user.unlocked` | `TOKEN_INVALID`, `TOKEN_EXPIRED` |
| `auth.report_not_me` | `token` (from new-device / change emails) | `{ ok, next: "reset_password" }` | Revokes all sessions, status → disabled (`locked_by_user_report`), email with reset link which restores `active`; `security_event account.reported_compromised` | `TOKEN_INVALID` |
| `auth.email_change_confirm` | `token` | `{ ok }` | §6.1 BR-F01-04; `user.email_changed` | `TOKEN_INVALID`, `TOKEN_EXPIRED`, `UNIQUE` |
| `auth.email_change_revert` | `token` | `{ ok, next: "reset_password" }` | Restores old email | `TOKEN_INVALID`, `TOKEN_EXPIRED` |
| `auth.cancel_account_deletion` | session (limited) | `{ ok }` | Clears `deletion_requested_at` (memberships are **not** restored) | `STATE_TRANSITION` |
| `auth.sso_start` | `connection_id` \| `email`, `return_to?`, `test?` | `{ redirect_url }` | §8.9 | `NOT_FOUND`, `CONNECTION_INACTIVE` |
| `auth.step_up_approve` (session) | `approval_ref` | `{ op, client, expires_at }` → after `me.step_up`, `{ approval_token issued }` | Marks step_up_link approved | `TOKEN_EXPIRED` |

Example `auth.sign_in_password` MFA response:
```json
{
  "status": "mfa_required",
  "mfa_token": "mfp_Qk3…",
  "mfa_token_expires_at": "2026-12-02T10:25:00Z",
  "factors": [
    { "id": "mfa_7Hq…", "type": "webauthn", "name": "YubiKey 5C" },
    { "id": "mfa_2Lp…", "type": "totp", "name": "Authenticator app" }
  ],
  "default_factor_id": "mfa_7Hq…",
  "recovery_code_available": true
}
```

### 9.3 Protocol endpoints (SAML / OIDC / SCIM) — described protocol-wise
| Endpoint | Method | Purpose |
|---|---|---|
| `/saml/sp/{sso_id}/metadata` | GET | SP metadata XML: entityID, ACS (HTTP-POST), SLO (HTTP-Redirect), signing cert, optional encryption cert, NameIDFormat. Public. |
| `/saml/acs/{sso_id}` | POST (form `SAMLResponse`, `RelayState`) | Assertion Consumer Service → §8.9 `sso_callback`. Accepts only HTTP-POST binding. |
| `/saml/slo/{sso_id}` | GET/POST | Single logout request/response (optional; revokes sessions with that connection for the NameID). |
| `/oidc/callback/{sso_id}` | GET (`code`, `state`) | OIDC redirect URI → §8.9. |
| `/oauth/callback/{provider}` | GET | Social providers callback → `auth.oauth_callback`. |
| `/scim/v2/{sso_id}/ServiceProviderConfig` | GET | `patch.supported=true`, `bulk.supported=false`, `filter.supported=true (maxResults 200)`, `changePassword=false`, `sort=false`, `etag=true`, authenticationSchemes oauthbearertoken |
| `/scim/v2/{sso_id}/ResourceTypes`, `/Schemas` | GET | `User` (core + enterprise extension), `Group` |
| `/scim/v2/{sso_id}/Users` | GET (filter `userName eq "x"`, `externalId eq`, `emails[type eq "work"].value eq`; `startIndex`, `count` ≤ 200), POST | List / create (provision) |
| `/scim/v2/{sso_id}/Users/{id}` | GET, PUT, PATCH, DELETE | Read / replace / partial update (`active`, `name`, `emails`, `userName`, `externalId`, `displayName`, `phoneNumbers`) / deprovision |
| `/scim/v2/{sso_id}/Groups` | GET (filter `displayName eq`), POST | |
| `/scim/v2/{sso_id}/Groups/{id}` | GET, PUT, PATCH (`members` add/remove/replace, `displayName`), DELETE | |

SCIM authentication: `Authorization: Bearer <scim token>` (shown once at creation, 48 random bytes base64url prefixed `scim_`); token hash compared constant-time; connection must have `scim_enabled` and org entitlement `security.scim`; errors per RFC 7644 §3.12 (`{"schemas":["urn:ietf:params:scim:api:messages:2.0:Error"],"status":"409","scimType":"uniqueness","detail":"…"}`).

**SCIM User mapping**

| SCIM attribute | Platform |
|---|---|
| `id` | `user_account` public id (`usr_…`) |
| `userName` | email (must be email syntax; must match `allowed_email_domains` if set) |
| `emails[primary].value` | email (if differs from userName, userName wins) |
| `name.givenName` + `name.familyName` / `displayName` | `full_name` |
| `phoneNumbers[type=work].value` | `phone` (if E.164) |
| `active` | `organization_member.status` (`true`→active, `false`→ `scim_deprovision_action`) |
| `externalId` | `organization_member.scim_external_id`, `user_identity.scim_external_id` |
| `urn:ietf:params:scim:schemas:extension:enterprise:2.0:User` `department`, `manager` | ignored (stored in identity profile) |
| `meta.created/lastModified/version` | member `created_at`/`updated_at`/`version` (ETag `W/"<version>"`) |

**SCIM operation semantics**
```pseudo
POST /Users:
  user = user_account.find_by_email(userName) or insert(status=active, email_verified_at=now, signup_source=scim)
  if member exists with source != scim: adopt → member.source stays, scim_external_id set (409 not returned; Okta "import match")
  else F02.member.provision(org, user, source=scim, assignments=[] )         // roles come from groups
  if no assignments after group sync: member exists with no roles (can sign in, sees "No access yet")
  ensure user_identity(provider=saml|oidc of the connection) is created lazily at first SSO login (subject unknown now)
  emit scim.user.provisioned ; return 201 with resource
PATCH /Users/{id} active=false:   member.status = suspended (or F02.member.remove if action=remove); revoke user's sessions' org access (cache bust) ; emit scim.user.deprovisioned
DELETE /Users/{id}:               F02.member.remove(org, user, source=scim) ; delete scim_group_member rows of org ; user_account itself NOT deleted ; 204
PATCH /Groups/{id} members add:   insert scim_group_member ; sync_scim_assignments(org, user) for each ; emit scim.group.updated
PATCH /Groups/{id} members remove: delete ; sync_scim_assignments
DELETE /Groups/{id}:              delete group ; sync all former members
Email change via SCIM (userName change): applies immediately (IdP authoritative) if new domain allowed; notifies user at both addresses; emits user.email_changed
```
Seat limit exceeded on provision → `403` with `scimType` omitted, detail `PLAN_LIMIT_EXCEEDED: staff_seats.max`.

### 9.4 Current user (`me.*`) — no permission required (self)

| Operation | Input | Output | Notes / events | Errors |
|---|---|---|---|---|
| `me.get` | — | `User` (below) incl. `organizations: [{id, name, slug, role_names, status}]` (from F02), `mfa: {enabled, factors[], recovery_codes_remaining}`, `login_methods[]`, `org_requirements: [{org_id, mfa_required, mfa_deadline, sso_required}]` | MCP `me_get` (readOnly) | — |
| `me.update_profile` | `full_name?`, `phone?`, `locale?`, `dashboard_language?`, `timezone?`, `date_format?`, `marketing_opt_in?`, `expected_version` | `User` | SCIM-managed users cannot change `full_name` (IdP) | `INVALID`, `CONFLICT`, `PERMISSION_DENIED` |
| `me.avatar_upload_start` | `content_type`, `bytes` | `{ upload_url, upload_id }` (presigned, 10 min) | BR-F01-06 | `INVALID` |
| `me.avatar_upload_complete` | `upload_id` | `User` | | `INVALID` (format/size) |
| `me.avatar_remove` | — | `User` | | — |
| `me.change_password` **[step-up when no current_password]** | `current_password?`, `new_password` | `{ ok }` | Revoke other sessions; `user.password_changed`; email | `INVALID_CREDENTIALS`, `PASSWORD_POLICY`, `PASSWORD_BREACHED` |
| `me.set_password` **[step-up]** | `new_password` | `{ ok }` | For password-less users | `PASSWORD_POLICY`, `PASSWORD_BREACHED`, `STATE_TRANSITION` (already set) |
| `me.remove_password` **[step-up]** | — | `{ ok }` | Only if another login method exists | `LAST_LOGIN_METHOD` |
| `me.change_email` **[step-up]** | `new_email` | `{ status: "confirmation_sent" }` | BR-F01-04/05 | `UNIQUE`, `INVALID`, `PERMISSION_DENIED` (SCIM), `SSO_REQUIRED` |
| `me.step_up` | `method`, `password?`, `code?`, `challenge_id?`, `assertion?` | `{ reauthenticated_at, aal }` | §8.13 | `INVALID_CREDENTIALS`, `MFA_INVALID_CODE`, `RATE_LIMITED` |
| `me.step_up_options` | — | `{ methods[], webauthn_options? }` | | |
| `me.mfa.totp_enroll_start` **[step-up]** | — | `{ factor_id, secret_base32, otpauth_uri, qr_svg }` | Pending factor | `CONFLICT` (TOTP already active) |
| `me.mfa.totp_enroll_verify` | `factor_id`, `code`, `name?` | `{ factor, recovery_codes?: string[] }` (codes only when first factor) | `user.mfa_factor_added` | `MFA_INVALID_CODE`, `TOKEN_EXPIRED` |
| `me.mfa.webauthn_register_start` **[step-up]** | `kind ∈ {security_key, passkey}` | creation options + `challenge_id` | | `INVALID` (more than 10 WebAuthn factors) |
| `me.mfa.webauthn_register_finish` | `challenge_id`, `credential`, `name` | `{ factor, recovery_codes? }` | | `INVALID` (attestation/origin), `UNIQUE` |
| `me.mfa.sms_enroll_start/verify` | `phone` / `factor_id`, `code` | factor | Only if platform-enabled and another factor exists | `FEATURE_DISABLED`, `MFA_INVALID_CODE` |
| `me.mfa.rename_factor` | `factor_id`, `name` | factor | | `NOT_FOUND`, `INVALID` |
| `me.mfa.set_default_factor` | `factor_id` | User | | |
| `me.mfa.remove_factor` **[step-up]** | `factor_id` | `{ ok }` | Revoke other sessions; if last factor → delete recovery codes, `mfa_enabled=false`; `user.mfa_factor_removed` | `MFA_ENROLLMENT_REQUIRED`, `LAST_LOGIN_METHOD` (last passkey and no other method) |
| `me.recovery_codes.regenerate` **[step-up]** | — | `{ codes: string[10], generated_at }` | `user.recovery_codes_regenerated` | `STATE_TRANSITION` (no MFA) |
| `me.identities.list` | — | `[{id, provider, provider_email, organization_name?, last_used_at, created_at}]` | | |
| `me.identity.link_start` | `provider` | `{ authorization_url }` | via `auth.oauth_start intent=link` | |
| `me.identity.unlink` **[step-up]** | `identity_id` | `{ ok }` | SSO identities of enforced orgs cannot be unlinked (`PERMISSION_DENIED`) | `LAST_LOGIN_METHOD` |
| `me.sessions.list` | `first`, `after` | `[Session]` (active + last 30 d ended), current flagged | MCP `me_sessions_list` | |
| `me.sessions.rename` | `session_id`, `device_name` | Session | | |
| `me.sessions.revoke` | `session_id` | `{ ok }` | `user.session_revoked` | `NOT_FOUND` |
| `me.sessions.revoke_all` **[step-up]** | `include_current: bool` | `{ revoked_count }` | | |
| `me.security_events.list` | `first`, `after`, `filter: {type[], since, until}` | `[SecurityEvent]` (own, user-visible types) | MCP `me_security_events_list` | |
| `me.delete_account` **[step-up]** | `confirm_email` (must equal email) | `{ status: "scheduled", purge_at }` | §8.14; `security_event account.deletion_requested` | `SOLE_OWNER`, `INVALID` |
| `me.switch_organization` | `organization_id` | `{ active_organization_id, access: OK \| error }` | Stores `active_organization_id`; runs `evaluate_org_access` | access errors |

`User` resource:
```json
{
  "id": "usr_6sJ2…",
  "email": "anna@acme.com",
  "email_verified": true,
  "full_name": "Anna Nowak",
  "phone": "+48601234567",
  "avatar_url": "https://cdn.platform/avatars/usr_6sJ2…/256.webp",
  "locale": "pl-PL",
  "dashboard_language": "pl",
  "timezone": "Europe/Warsaw",
  "date_format": "locale",
  "status": "active",
  "has_password": true,
  "login_methods": ["password", "google", "passkey", "saml:sso_3kd…"],
  "mfa": { "enabled": true, "default_factor_id": "mfa_7Hq…", "recovery_codes_remaining": 8,
           "factors": [ { "id": "mfa_7Hq…", "type": "webauthn", "name": "YubiKey 5C", "is_passwordless": false,
                          "created_at": "2026-11-01T09:00:00Z", "last_used_at": "2026-12-02T08:12:00Z" } ] },
  "org_requirements": [ { "organization_id": "org_9aa…", "mfa_required": true, "mfa_deadline": null, "sso_required": true,
                          "sso_connection_id": "sso_3kd…" } ],
  "managed_by_scim": false,
  "deletion_requested_at": null,
  "created_at": "2026-10-11T12:00:00Z",
  "version": 7
}
```
`Session` resource: `{ id, current: bool, status, device_name, browser, os, device_type, ip_masked ("83.12.x.x" IPv4 /24, IPv6 /48), country, city, auth_method, aal, created_at, last_active_at, expires_at, impersonation: null }`.

### 9.5 Organization SSO & SCIM (org-scoped; Organization dashboard)

| Operation | Permission | Input | Output | Events | Errors |
|---|---|---|---|---|---|
| `sso_connection.list` | `org.sso:read` | `organization_id` | `[SsoConnection]` (secrets masked) | — | |
| `sso_connection.get` | `org.sso:read` | `id` | SsoConnection + `sp_metadata_url`, `recent_logins[20]` | — | `NOT_FOUND` |
| `sso_connection.create` **[audit]** | `org.sso:write` | `organization_id`, `name`, `protocol`, optional protocol fields, `template?` ∈ {okta, entra_id, google_workspace, onelogin, jumpcloud, auth0, keycloak, ping, generic} (pre-fills attribute_mapping & hints) | SsoConnection (draft/testing) | `sso.connection.created` | `FEATURE_NOT_IN_PLAN` (`security.sso`), `UNIQUE` (name), `INVALID`, `PLAN_LIMIT_EXCEEDED` (> 5 connections) |
| `sso_connection.update` **[audit]** **[step-up if security fields]** | `org.sso:write` | `id`, any editable fields, `expected_version` | SsoConnection; editing protocol fields of an `active` connection keeps it active but sets `last_test_result = null` | `sso.connection.updated` | `INVALID` (cert PEM, URL), `CONFLICT` |
| `sso_connection.import_metadata` | `org.sso:write` | `id`, `metadata_xml` \| `metadata_url` | SsoConnection with parsed entity id, SSO URL, certs | | `INVALID` (`METADATA_PARSE_ERROR`) |
| `sso_connection.discover_oidc` | `org.sso:write` | `issuer` | `{ authorization_endpoint, token_endpoint, jwks_uri, supported scopes }` | | `INVALID` (`DISCOVERY_FAILED`) |
| `sso_connection.test_start` | `org.sso:write` | `id` | `{ redirect_url }` (opens in popup; acting admin signs in at IdP) | | `STATE_TRANSITION` (draft incomplete) |
| `sso_connection.activate` **[audit]** | `org.sso:write` | `id` | SsoConnection (active) | `sso.connection.activated` | `STATE_TRANSITION` (no successful test ≤ 24 h) |
| `sso_connection.deactivate` **[audit]** | `org.sso:write` | `id` | SsoConnection (inactive, enforcement optional) | `sso.connection.deactivated` | |
| `sso_connection.set_enforcement` **[audit][step-up]** | `org.sso:write` + `org.settings:manage_security` | `id`, `enforcement`, `applies_to_all_members?`, `allow_owner_bypass?` | SsoConnection + `affected_members_count`, `members_without_sso_login[]` | `sso.connection.updated` | `STATE_TRANSITION` (BR-F01-57), `FEATURE_NOT_IN_PLAN` |
| `sso_connection.update_jit` **[audit]** | `org.sso:write` + `org.roles:read` | `id`, `jit_enabled`, `jit_role_mappings`, `jit_default_role_id`, `jit_update_roles_on_login` | SsoConnection | `sso.connection.updated` | `INVALID` (Owner role, scope mismatch, unknown store), `PRIVILEGE_ESCALATION` (F02: actor cannot map roles with permissions they don't hold) |
| `sso_connection.preview_mapping` | `org.sso:read` | `id`, `claims` (sample JSON) | `{ assignments[] }` | | |
| `sso_connection.enable_scim` **[audit][step-up]** | `org.sso:manage_scim` | `id`, `token_expires_in_days?` (null \| 30–730), `deprovision_action` | `{ scim_base_url, token (shown once), token_last4 }` | | `FEATURE_NOT_IN_PLAN` (`security.scim`) |
| `sso_connection.rotate_scim_token` **[audit][step-up]** | `org.sso:manage_scim` | `id` | `{ token, token_last4 }` (old token valid 1 h more) | `scim` security event | |
| `sso_connection.disable_scim` **[audit]** | `org.sso:manage_scim` | `id`, `keep_members: bool` | SsoConnection | | |
| `sso_connection.delete` **[audit][step-up]** | `org.sso:write` | `id` | `{ ok }`; JIT/SCIM members remain, their `source` assignments converted to `manual` | `sso.connection.deleted` | `STATE_TRANSITION` (enforcement required) |
| `sso_domain.list` | `org.sso:read` | `organization_id` | `[SsoDomain]` incl. TXT instructions | | |
| `sso_domain.create` **[audit]** | `org.sso:write` | `organization_id`, `domain`, `sso_connection_id?` | SsoDomain (pending) + `{ record_type: "TXT", host: "_commerce-verification.acme.com", value: "commerce-domain-verification=…" }` | | `INVALID` (public suffix / free-mail), `UNIQUE` (in org), `PLAN_LIMIT_EXCEEDED` (> 20 domains) |
| `sso_domain.verify_now` | `org.sso:write` | `id` | SsoDomain | `sso.domain.verified` | `DOMAIN_NOT_VERIFIED` (details: found records), `DOMAIN_ALREADY_CLAIMED`, `RATE_LIMITED` |
| `sso_domain.assign_connection` **[audit]** | `org.sso:write` | `id`, `sso_connection_id \| null` | SsoDomain | | `STATE_TRANSITION` (unassigning the only domain of an enforced connection) |
| `sso_domain.delete` **[audit][step-up]** | `org.sso:write` | `id` | `{ ok }` | `sso.domain.unverified` | same as above |
| `scim_group.list` | `org.sso:read` | `sso_connection_id`, `search?` | `[ScimGroup{id, display_name, member_count, role_mappings, last_synced_at}]` | | |
| `scim_group.get` | `org.sso:read` | `id` | ScimGroup + members (paged) | | |
| `scim_group.set_role_mappings` **[audit]** | `org.sso:manage_scim` + `org.roles:read` | `id`, `role_mappings` | ScimGroup; triggers re-sync of members (async ≤ 1 min, returns `sync_job_id`) | `scim.group.updated` | `INVALID`, `PRIVILEGE_ESCALATION` |
| `sso_connection.logins_list` | `org.sso:read` | `id`, `filter{outcome}` | `[security_event]` sso.login_* for the connection | | |
| `org_security_events.list` | `org.audit_log:read` | `organization_id`, filters `{type[], user_id, outcome, since, until}` | `[SecurityEvent]` (org-visible types, §5.9.1) | | |
| `org_members_security.list` | `org.members:read` | `organization_id` | `[{member_id, user_id, email, mfa_enabled, mfa_factor_types[], sso_linked, last_login_at, login_methods[]}]` — powers F02 member list MFA column | | |

`SsoConnection` example (SAML):
```json
{
  "id": "sso_3kd…", "organization_id": "org_9aa…", "name": "Okta – Acme", "protocol": "saml",
  "status": "active", "enforcement": "required", "applies_to_all_members": false,
  "allow_owner_bypass": true, "trust_idp_mfa": true,
  "saml": {
    "idp_entity_id": "http://www.okta.com/exk1abc", "idp_sso_url": "https://acme.okta.com/app/…/sso/saml",
    "idp_certificates": [ { "fingerprint_sha256": "AB:12:…", "not_after": "2029-01-01T00:00:00Z" } ],
    "name_id_format": "email", "sign_authn_request": true, "mfa_authn_contexts": ["urn:okta:saml:2.0:authncontextclass:mfa"]
  },
  "sp": { "entity_id": "https://auth.platform/saml/sp/sso_3kd…", "acs_url": "https://auth.platform/saml/acs/sso_3kd…",
          "metadata_url": "https://auth.platform/saml/sp/sso_3kd…/metadata" },
  "attribute_mapping": { "email": "NameID", "first_name": "firstName", "last_name": "lastName", "groups": "groups" },
  "jit": { "enabled": true, "default_role_id": null, "update_roles_on_login": true, "role_mappings": [ … ] },
  "scim": { "enabled": true, "base_url": "https://auth.platform/scim/v2/sso_3kd…", "token_last4": "x9Qa",
            "token_expires_at": null, "deprovision_action": "suspend", "last_request_at": "2026-12-02T07:00:00Z" },
  "domains": [ { "id": "sdm_1…", "domain": "acme.com", "status": "verified" } ],
  "last_tested_at": "2026-12-01T16:00:00Z", "last_test_result": { "ok": true },
  "version": 12
}
```

### 9.6 Support access (org-scoped + platform-internal)

| Operation | Permission | Input | Output | Events | Errors |
|---|---|---|---|---|---|
| `support_access_grant.list` | `org.settings:read` | `organization_id`, `status[]?` | `[Grant]` incl. sessions | | |
| `support_access_grant.create` **[audit][step-up]** | `org.settings:manage_security` | `organization_id`, `scope`, `duration_hours` (1–72), `store_ids?`, `environment_types?`, `reason`, `support_ticket_ref?` | Grant (active) | `support_access.granted` | `FEATURE_NOT_IN_PLAN` (`support_access.enabled`), `PERMISSION_DENIED` (`support_access_enabled=false`), `INVALID` |
| `support_access_grant.approve` **[audit][step-up]** | `org.settings:manage_security` | `id`, `scope?`, `duration_hours?` | Grant (active) | `support_access.granted` | `STATE_TRANSITION` |
| `support_access_grant.decline` **[audit]** | `org.settings:manage_security` | `id`, `note?` | Grant | | |
| `support_access_grant.revoke` **[audit]** | `org.settings:manage_security` | `id` | Grant (revoked); sessions revoked | `support_access.revoked` | |
| `support_access_grant.extend` **[audit][step-up]** | `org.settings:manage_security` | `id`, `additional_hours` (total ≤ 72 h from start) | Grant | `support_access.granted` | `INVALID` |
| `platform.support_access.request` *(internal)* | platform_role ∈ support* | `organization_id`, `reason`, `scope`, `duration_hours`, `ticket_ref` | Grant (requested); emails org admins | | |
| `platform.impersonation.start` *(internal)* | platform_role ∈ support* + AAL2 WebAuthn ≤ 10 min | `grant_id` | `{ session_id }` + session cookie for the impersonation session | `support_access.session_started` | `PERMISSION_DENIED`, `STEP_UP_REQUIRED` |
| `platform.impersonation.end` *(internal)* | session owner | — | `{ ok }` | `support_access.session_ended` | |
| `platform.user.disable/enable` *(internal)* | platform_admin | `user_id`, `reason` | User | `user.locked`… | |

### 9.7 MCP specifics
- No F01 credential/SSO mutation is exposed as an MCP tool (security boundary). Exposed tools: `me_get`, `me_sessions_list`, `me_security_events_list` (readOnlyHint), `sso_connection_list`, `sso_connection_get`, `sso_domain_list`, `scim_group_list` (readOnlyHint, require `org.sso:read`).
- MCP sessions (F04 `mcp_session`) acting for a user carry the user's `aal` and `auth_time` from the OAuth grant; `evaluate_org_access` applies; step-up via approval URL (BR-F01-52).

### 9.8 Sync extension points
None. (Risk scoring / CAPTCHA providers are internal adapters, not app webhooks.)

---
## 10. Events

### 10.1 Emitted
All F01 events are **org-level / platform-level**: envelope per 01 §9.1 with `environment_id = null`, `store_id = null`; `organization_id` set for org-scoped events (SSO, SCIM, support) and for user events **fanned out once per org the user belongs to** only where marked "per-org" (so org admins/streams see them) — otherwise `organization_id = null` and they are consumed only by the platform (security mailer, audit, analytics). Payloads never contain secrets, password hashes, tokens, TOTP secrets, or full IPs for per-org copies (masked /24).

| Event | Trigger | Per-org | Payload notes |
|---|---|---|---|
| `user.signed_up` | Account created | — | `{user_id, email, signup_source, invitation_id?}` |
| `user.email_verified` | Verification complete | — | `{user_id, email}` |
| `user.signed_in` | Session becomes active | ✔ (orgs where active member) | `{user_id, session_id, auth_method, aal, sso_connection_id?, new_device, country}` |
| `user.sign_in_failed` | Primary or MFA failure (throttled 1/min/user) | — | `{user_id?, email_hash, failure_code, auth_method, ip_country}` |
| `user.locked` / `user.unlocked` | Lockout tier entered / cleared, or platform disable | — | `{user_id, locked_until?, reason}` |
| `user.password_changed` / `user.password_reset` | | — | `{user_id, sessions_revoked}` |
| `user.email_changed` | Confirmed / SCIM / reverted | ✔ | `{user_id, old_email, new_email, source: user\|scim\|revert}` — consumed by F02 (invitation re-matching) & F03 (billing contact if it was the billing email) |
| `user.mfa_factor_added` / `user.mfa_factor_removed` | | ✔ | `{user_id, factor_id, type, is_passwordless, mfa_enabled}` |
| `user.recovery_codes_regenerated` | | — | `{user_id}` |
| `user.session_revoked` | Any revocation | — | `{user_id, session_id, reason, revoked_by}` |
| `user.new_device_sign_in` | BR-F01-46 | — | `{user_id, session_id, browser, os, country, city}` |
| `user.deletion_requested` | | ✔ (pre-removal snapshot) | `{user_id, purge_at}` — F04 revokes PATs/OAuth grants |
| `user.deleted` | Anonymization done | — | `{user_id}` |
| `sso.connection.created/updated/deleted/activated/deactivated` | | ✔ | `{connection: SsoConnection (masked), changes?}` |
| `sso.domain.verified` / `sso.domain.unverified` | | ✔ | `{domain_id, domain, sso_connection_id, status}` |
| `scim.user.provisioned/updated/deprovisioned` | SCIM calls | ✔ | `{user_id, member_id, external_id, active, action}` |
| `scim.group.updated` | Members/name/mapping change | ✔ | `{group_id, display_name, added_user_ids[], removed_user_ids[]}` |
| `support_access.granted/revoked/expired` | | ✔ | `{grant_id, scope, expires_at, granted_by_member_id?, reason}` |
| `support_access.session_started/ended` | | ✔ | `{grant_id, session_id, support_user_id, support_user_display: "Platform Support (J. D.)"}` |

Example:
```json
{
  "id": "evt_01JE…",
  "type": "user.mfa_factor_added",
  "schema_version": 1,
  "occurred_at": "2026-12-02T10:15:00Z",
  "organization_id": "org_9aa…",
  "store_id": null,
  "environment_id": null,
  "actor": { "type": "user", "id": "usr_6sJ2…" },
  "subject": { "type": "user", "id": "usr_6sJ2…" },
  "data": { "user_id": "usr_6sJ2…", "factor_id": "mfa_7Hq…", "type": "webauthn", "is_passwordless": true, "mfa_enabled": true },
  "correlation_id": "req_8f…",
  "causation_id": null
}
```
```json
{
  "id": "evt_01JF…",
  "type": "support_access.session_started",
  "schema_version": 1,
  "occurred_at": "2026-12-02T11:00:00Z",
  "organization_id": "org_9aa…", "store_id": null, "environment_id": null,
  "actor": { "type": "user", "id": "usr_sup1…" },
  "subject": { "type": "support_access_grant", "id": "sag_4Rt…" },
  "data": { "grant_id": "sag_4Rt…", "session_id": "ses_9Ks…", "scope": "read_only",
            "support_user_id": "usr_sup1…", "support_user_display": "Platform Support (J. D.)",
            "expires_at": "2026-12-03T11:00:00Z" }
}
```

### 10.2 Consumed
| Event | From | Reaction |
|---|---|---|
| `member.removed` | F02 | Bust `evaluate_org_access` cache; delete `scim_group_member` rows of that org for the user; if session.active_organization_id = org → clear |
| `member.suspended` / `member.reactivated` | F02 | Cache bust |
| `organization.updated` (security policy fields changed) | F02 | Cache bust for all sessions in org; if `mfa_required` turned on → email members without MFA (deadline); if `ip_allowlist` changed → nothing proactive (next request evaluated) |
| `organization.status_changed` → `deleted` | F02 | Delete `sso_connection`, `sso_domain`, `scim_group*`, `support_access_grant` (cascade) |
| `subscription.plan_changed` (entitlement loss `security.sso` / `security.scim` / `support_access.enabled`) | F03 | Start 14-day notice; then deactivate connections / disable SCIM / revoke grants |
| `invitation.accepted` | F02 | Nothing (F02 calls F01 sign-up with token) |

---

## 11. Permissions

Codes introduced by F01 (aggregated by F02 into the catalog):

| Code | Scope | Description | Default system roles |
|---|---|---|---|
| `org.sso:read` | org | View SSO connections, domains, SCIM groups & mappings, SSO login logs (secrets masked) | Owner, Admin, Developer (read) |
| `org.sso:write` | org | Create/edit/test/activate/deactivate/delete SSO connections, manage domains, JIT mappings, enforcement (enforcement additionally requires `org.settings:manage_security`) | Owner, Admin |
| `org.sso:manage_scim` | org | Enable/disable SCIM, create/rotate SCIM tokens, edit SCIM group → role mappings | Owner, Admin |

Codes defined by F02 and **used** by F01: `org.settings:read` (list support grants), `org.settings:manage_security` (support grants, SSO enforcement), `org.audit_log:read` (org security events), `org.members:read` (member security overview), `org.roles:read` (to pick roles in mappings).
Self-service `me.*` and `auth.*` need no permission. Platform-internal operations are gated by `user_account.platform_role`, never by org permissions.

---

## 12. Dashboard UI

### 12.1 Global auth layout
- Centered card (max-width 440 px) on neutral background, platform logo, language picker (bottom; sets `dashboard_language` cookie pre-auth), links: Privacy, Terms, Status page.
- All forms: submit on Enter, disabled button with spinner while pending, server errors shown inline under field (field errors) or as alert above form (form errors). Password fields have show/hide toggle. Autocomplete attributes set (`username`, `current-password`, `new-password`, `one-time-code`, `webauthn`).
- Accessibility: WCAG 2.2 AA; focus moves to first error; error text linked via `aria-describedby`.

### 12.2 Sign in (`/sign-in`)
| Element | Type | Behaviour |
|---|---|---|
| Email | email input (`autocomplete="username webauthn"`) | On blur/continue → `auth.discover`; conditional UI passkey autofill (WebAuthn `mediation: conditional`) |
| "Continue" | primary button | Step 1 → reveals password field, or redirects to SSO if `sso.required` and user not bypass-eligible (shows "Your organization requires single sign-on — redirecting to Okta – Acme…" with "Sign in another way" link for owners) |
| Password | password input | Step 2 |
| Keep me signed in | checkbox (default on) | `remember` |
| Forgot password? | link | → `/forgot-password?email=` |
| "Email me a sign-in link" | secondary button | `auth.magic_link_request` → "Check your email" state with 60 s resend countdown and "Waiting for approval…" polling |
| "Sign in with a passkey" | secondary button | modal WebAuthn |
| Divider "or" + Google / GitHub / Microsoft buttons | buttons with provider marks | `auth.oauth_start` |
| "Sign in with SSO" | link | → `/sign-in/sso` (email or org slug input → `auth.sso_start`) |
| "Create an account" | link | → `/sign-up` |
Errors: `INVALID_CREDENTIALS` → "Incorrect email or password." ; `RATE_LIMITED` → "Too many attempts. Try again in {n} minutes." (with CAPTCHA widget if `challenge_required`) ; `ACCOUNT_DISABLED` → "This account is disabled. Check your email or contact support." ; `SSO_REQUIRED` → auto-redirect.

### 12.3 MFA challenge (`/sign-in/verify`)
- Header "Two-step verification"; shows default factor:
  - WebAuthn: "Use your security key or passkey" + button "Use security key" (auto-invokes once).
  - TOTP: 6 single-digit boxes (paste-aware, auto-submit on 6th digit), hint "Enter the code from your authenticator app."
  - SMS: "We sent a code to +48 ••• ••• •12", resend after 60 s.
  - Email code (suspicious sign-in w/o MFA): "We sent a code to a•••@acme.com".
- "Try another method" → list of factors + "Use a recovery code" (single input `xxxxx-xxxxx`).
- Errors: `MFA_INVALID_CODE` → "That code didn't work. {attempts_left} attempts left." ; token expiry → "This sign-in attempt expired. Start again." (button back to sign-in).
- After recovery code: interstitial "You have {n} recovery codes left" with "Generate new codes" CTA.

### 12.4 Sign up (`/sign-up`)
| Field | Editor | Validation (client mirrors server) |
|---|---|---|
| Full name | text | required, 1–128 — "Enter your name" |
| Work email | email | required, syntax — "Enter a valid email address"; on blur discover SSO → banner "acme.com uses single sign-on. Continue with SSO" |
| Password | password + strength meter (5 segments, live zxcvbn score, tips) | ≥ 12 chars — "Use at least 12 characters"; weak — "This password is too easy to guess"; breached (server) — "This password has appeared in a data breach. Choose a different one." |
| I agree to the Terms & Privacy Policy | checkbox | required |
| Send me product updates | checkbox | optional |
| CAPTCHA | provider widget | when required |
| Social buttons | Google / GitHub / Microsoft | |
Invitation variant (`/sign-up?invitation=…`): email pre-filled & read-only, banner "Join {org name} — invited by {inviter}", no verification step.
Success: `/verify-email` screen "Check your inbox" with email shown, "Resend email" (cooldown 60 s), "Change email" (back), "Open Gmail/Outlook" deep links.

### 12.5 Verify email / magic-link landing / approve other device
- `/verify-email/{token}`: spinner → "Email verified" → continue to onboarding (F02 create org or pending invitations list) ; expired → "This link has expired" + resend button.
- `/magic/{token}` on different device: "Approve sign-in?" card showing requesting device (browser, OS, approx. location, time) with "Approve" / "This wasn't me".

### 12.6 Forgot / reset password
- `/forgot-password`: email field → always "If an account exists for {email}, we sent a reset link." 
- `/reset-password/{token}`: New password (+ meter), Confirm password ("Passwords don't match"), submit → "Password updated. Sign in with your new password." Expired token → resend form.
- `/change-password-required`: shown when `must_change_password` — explains breach, current + new password.

### 12.7 Account setup (first sign-in, after verification)
Step wizard (skippable steps marked): 1) Profile — full name, avatar (upload/crop), dashboard language (select), timezone (searchable select, browser default). 2) Secure your account (skippable unless an org requires MFA): cards "Add a passkey (recommended)" / "Use an authenticator app". 3) Hand-off to F02 onboarding (create organization or accept pending invitations list).

### 12.8 Personal account settings (`/account`) — tabs
**Tab: Profile**
| Field | Editor | Notes |
|---|---|---|
| Avatar | image upload with crop (circle), Remove | ≤ 2 MB PNG/JPEG/WebP/GIF — "Image must be under 2 MB" |
| Full name | text | read-only with lock icon + tooltip "Managed by {IdP}" if SCIM-managed |
| Email | read-only text + "Change" button | Modal: New email, (step-up) → "Confirmation sent to {new}"; pending change shown as banner with "Cancel" |
| Phone | phone input with country picker (E.164) | "Enter a valid phone number" |
| Dashboard language | select (supported languages, native names) | |
| Locale (formatting) | searchable select of BCP-47 locales with preview "1 234,56 · 02.12.2026" | |
| Timezone | searchable select grouped by region, shows current offset | |
| Date format | radio: Locale default / ISO (2026-12-02) / US (12/02/2026) / EU (02.12.2026) | |
| Product updates email | toggle | |
Save bar appears when dirty (Save / Discard); `CONFLICT` → "This profile was changed elsewhere. Reload?"

**Tab: Security**
Sections (each a card):
1. **Password** — "Last changed {relative}" ; buttons "Change password" (modal: current, new, confirm) or "Set a password" ; "Remove password" (only if passkey/social exists; confirm dialog).
2. **Two-step verification** — status pill (On/Off). If an org requires MFA and user has none: red alert "{Org} requires two-step verification by {date}".
   - Passkeys & security keys table: Name (inline rename), Type icon (passkey/security key; synced indicator if BS flag), Added, Last used, ⋯ menu (Rename, Remove). Button "Add passkey", "Add security key".
   - Authenticator app row: Configured / Not configured; "Set up" opens modal: step 1 QR code + "Can't scan? Enter this key: XXXX XXXX …" (copy), step 2 enter 6-digit code, step 3 (first factor) recovery codes.
   - SMS (if platform enabled): phone, Remove.
   - Default method select.
3. **Recovery codes** — "{n} of 10 remaining", "Regenerate" (step-up → modal grid of 10 codes, buttons Copy / Download .txt / Print, checkbox "I've saved these codes" required to close).
4. **Connected accounts / login methods** — rows: Google (email, Connected {date}, Disconnect), GitHub, Microsoft, SSO identities (org name, connection name, read-only "Managed by {Org}"). "Connect" buttons for unlinked providers. Disconnect blocked tooltip "This is your only way to sign in" (`LAST_LOGIN_METHOD`).
5. **Sessions & devices** — table: Device (icon + "Chrome on macOS" + custom name, "This device" badge), Location ("Warsaw, PL" + masked IP), Signed in with (method + MFA badge), Last active (relative; "Active now" < 5 min), Signed in (date), action "Sign out". Header buttons: "Sign out of all other sessions" (confirm; step-up). Filter: Active / Ended (30 d). Impersonation sessions never listed here for the merchant (they appear in org Support access screen). Empty (only current): "You're only signed in on this device."
6. **Security activity** — timeline of own security events (icon, description, device, location, time), filter by type, "Load more". Critical items highlighted with "This wasn't me" button.
7. **Delete account** (danger zone) — text explaining consequences; button "Delete account" → if `SOLE_OWNER`: dialog listing orgs with links "Transfer ownership" (F02 screen) / "Delete organization"; else confirm dialog: type email to confirm, step-up, → "Your account will be deleted on {date}. We sent a confirmation to {email}."

Step-up modal (global component, triggered by `STEP_UP_REQUIRED`): title "Confirm it's you", content based on `methods`: passkey button / TOTP input / password input / "Continue with SSO" (popup) / email code; on success retries the original operation automatically.

### 12.9 Organization → Settings → Authentication (SSO) (`/o/{org}/settings/authentication`)
Visible with `org.sso:read`; editing with `org.sso:write`. If entitlement `security.sso` missing → upsell card "Single sign-on is available on Growth and above" (plan names from F03) with "Compare plans".

**Connections list**: columns Name, Protocol (SAML/OIDC badge), Status (Draft/Testing/Active/Inactive pill), Enforcement (Optional/Required), Domains (chips), JIT (on/off), SCIM (on/off + last sync), Last sign-in. Row actions: Edit, Test, Activate/Deactivate, Delete. Primary button "New connection". Empty state: illustration + "Connect your identity provider" + "New connection" + doc link.

**New connection wizard** (drawer, 4 steps):
1. *Provider* — tile picker: Okta, Microsoft Entra ID, Google Workspace, OneLogin, JumpCloud, Auth0, Keycloak, Ping, Custom SAML, Custom OIDC. Name (text, prefilled "{Provider}").
2. *Configure* —
   - SAML: read-only copy fields: SP Entity ID, ACS URL, SP Metadata URL (+ download XML), SP certificate (download). Inputs: "IdP metadata" (tabs: URL / Upload XML / Manual). Manual: IdP Entity ID (text), SSO URL (url), Certificate (textarea PEM, parsed preview: subject, fingerprint, expiry; warning if expires < 30 d), Name ID format (select), Sign requests (toggle), MFA AuthnContext values (tag input).
   - OIDC: read-only Redirect URI (copy). Inputs: Issuer URL (url; "Discover" button → shows endpoints ✓), Client ID (text), Client secret (password, write-only; "••••ab12" after save), Token auth method (select), Scopes (tag input, `openid` locked), PKCE (toggle).
   - Validation messages: "Enter a valid https URL", "Certificate is not valid PEM", "Certificate expired on {date}", "Discovery failed: {reason}".
3. *Attributes & provisioning* — attribute mapping table (Platform field → IdP attribute/claim text input with provider-specific defaults); JIT toggle; Role mapping rules builder: each rule row = [Attribute select] [operator select] [value text] → [assignment chips: Role select + Scope select (Organization / Store → store select / Environment → env select) + Channels multiselect (optional, only store roles)] ; "Add rule"; Default role (select, "None — reject unmapped users"); "Update roles on every sign-in" toggle; "Preview" button opens JSON claims textarea → resulting assignments list.
4. *Test & activate* — "Test sign-in" opens popup; result panel shows ✓ with received attributes (email, names, groups) or ✗ with error code & human explanation & troubleshooting tips per code; "Activate" enabled after success.

**Connection detail page** tabs: Overview (status, enforcement card, domains), Configuration (same fields as wizard step 2, Save → step-up if security fields), Attributes & JIT, SCIM, Sign-in log (table: time, user/email, outcome, error code, IP country), Danger zone (Deactivate, Delete).

**Enforcement card**: radio Optional / Required; checkboxes "Apply to all members (including other email domains)", "Allow owners to bypass with password + MFA (break-glass)". Disabled with explanation until prerequisites met (BR-F01-57: "Run a successful test sign-in first", "Verify at least one domain"). Enabling shows confirmation modal listing impact: "{n} members will need to sign in with SSO; {k} of them have never signed in via SSO" with member list; requires step-up.

**Domains section** (on Authentication page): table Domain, Status (Pending/Verified/Failed/Expired), Connection (select), Last checked, actions (Verify now, Delete). "Add domain" modal: domain input (validation "Enter a domain like acme.com", "Public email domains can't be verified", "This domain is already in this organization") → instructions panel with copyable TXT host & value, "Verify now" button, note "DNS changes can take up to 72 h; we'll check automatically and email you."

**SCIM tab**: toggle Enable SCIM (step-up) → modal showing Base URL + Token (copy, "You won't see this token again"), token expiry select (Never/30/90/365 days), Deprovisioning behaviour radio (Suspend member / Remove member). Status: last request time, requests last 24 h, errors last 24 h (link to log). "Rotate token". Groups table: Group name, Members, Mapped roles (chips), Last synced, action "Edit mapping" (drawer: assignment builder same as JIT). Unmapped groups banner "{n} groups grant no access yet".

### 12.10 Organization → Settings → Security → Support access (`/o/{org}/settings/security/support`)
(Security policy fields — MFA, session lifetime, IP allowlist, allowed domains — are on the same Security page, specified by F02.)
- Master toggle "Allow platform support to request access" (`organization.support_access_enabled`, F02 field).
- Pending requests card: request from "Platform Support", ticket ref, reason, requested scope/duration; buttons Approve (opens grant modal pre-filled) / Decline.
- "Grant access" button → modal: Scope radio (Read-only — "Support can view everything but cannot change data" / Full — "Support can make changes as an Admin, except billing, members, security and refunds"), Duration select (1, 4, 8, 24, 48, 72 h), Stores multiselect (All), Environments checkboxes (Production, Staging, Development, Sandbox), Reason textarea (min 10 chars — "Please describe why access is needed"), Ticket reference. Step-up on submit.
- Grants table: Status, Scope, Granted by, Created, Expires (countdown), Sessions (count, link), actions Extend / Revoke. Active session indicator: "Support is active now — {support display name} since {time}" + "End session" (revokes grant).
- History tab: past grants with links to audit log filtered by `support_access_grant_id` (F02 audit UI).
- Empty state: "No support access granted. If you contact support, they may ask you to grant temporary access here."

### 12.11 Impersonation UX (support user side)
- Persistent top banner (cannot be hidden, contrasting color): "Support session — {Org name} · {Read-only|Full} · ends in 3h 12m · [End session]".
- Disabled controls for denied operations with tooltip "Not available in support sessions".

### 12.12 Org member security overview (embedded in F02 Members list)
F01 provides columns: "2-step" (✓ / ✗ / "Due {date}"), "SSO" (✓ linked), "Last sign-in". Filter "Without MFA". Bulk action (F02) "Send MFA reminder" (email `mfa_reminder`).

### 12.13 Platform transactional emails (owned by F01; platform mailer, localized by `dashboard_language`)

| Key | Trigger | Content essentials |
|---|---|---|
| `email_verification` | sign-up, resend | Button "Verify email" (24 h) |
| `signup_existing_account` | sign-up with existing email | "Someone tried to create an account with your email" + sign-in/reset links |
| `magic_link` | magic link request | Button "Sign in" (15 min), device/location of requester |
| `password_reset` | reset request | Button "Reset password" (60 min); for no-password users "Set a password" |
| `password_changed` | change/reset | Time, device, "This wasn't me" |
| `password_breached` | breach detected at sign-in | Explain, "Change password" |
| `account_locked` | lockout tiers 5/15/20 | Unlock link (24 h), reset link |
| `new_device_sign_in` | BR-F01-46 | Device, location, time, IP (masked), "This wasn't me" |
| `suspicious_sign_in_code` | BR-F01-47 | 6-digit code (10 min) |
| `session_revoked_suspicious` | a session is revoked by a risk rule or by platform support (was: refresh reuse, removed by 06) | Explain, "Review sessions" |
| `email_change_confirm` (new address) | change request | Confirm button (24 h) |
| `email_change_notice` (old address) | change request | Revert link (7 d) |
| `mfa_factor_added` / `mfa_factor_removed` | | Factor type/name, "This wasn't me" |
| `recovery_code_used` | | Remaining count |
| `mfa_required_by_org` / `mfa_reminder` | org enables MFA / admin reminder | Org name, deadline, set-up link |
| `sso_break_glass_used` (to all owners) | BR-F01-58 | Who, when, from where |
| `sso_enforcement_enabled` (to affected members) | enforcement on | "Sign in with {connection} from now on" |
| `sso_domain_verified` / `sso_domain_expired` (org admins) | | |
| `scim_token_expiring` (org admins) | 14 d / 1 d before expiry | |
| `support_access_requested` / `granted` / `revoked` / `expired` (Owners+Admins) | | Scope, duration, reason, revoke link |
| `account_deletion_scheduled` / `account_deleted` | | Cancel link / final notice |
| `email_otp_step_up` | step-up via email code | 6-digit code |

All emails: sender `no-reply@<platform>`; no tracking pixels; links on platform auth domain only; plain-text alternative.

---
## 13. Edge cases & failure modes

| # | Case | Behaviour |
|---|---|---|
| E1 | User signs up with email, never verifies, later is invited | Invitation acceptance with token verifies email and activates the existing pending account (password stays). |
| E2 | Social sign-in returns an email that belongs to an existing password account with unverified email | No auto-link (BR-F01-17); prompt to sign in with password; prevents pre-hijacking. Pending unverified account is **not** overwritten. |
| E3 | Pre-account-takeover: attacker registers victim@acme.com with password, never verifies; victim later signs up via Google | Google sign-in with verified email for an existing **unverified** account: the unverified account's password is wiped, sessions revoked, and the account is claimed by the Google identity (email ownership proven); security event logged. |
| E4 | GitHub account has no verified email | `EMAIL_NOT_VERIFIED` with instructions to verify email on GitHub. |
| E5 | Microsoft personal account vs work account with same email | Different `provider_subject`; each subject is a separate identity. A subject already linked to another user → `IDENTITY_ALREADY_LINKED`. A user may hold only one `microsoft` identity, so linking a second Microsoft account returns `UNIQUE` until the first is unlinked. |
| E6 | Two tabs use the same session at once | No conflict: both send the same session cookie, and the idle timeout is extended at most once per `SESSION_UPDATE_AGE` (BR-F01-41). |
| E7 | Session cookie stolen and used from another device | Not detected through token reuse (06 §5.2). The user can revoke the session from the device list, a password change revokes all other sessions, and the new-device and suspicious sign-in rules (BR-F01-46, 47) still apply to new sign-ins. |
| E8 | Clock skew on user's phone > 30 s | TOTP fails; UI hint "Check that your phone's time is set automatically" after 2 failures. |
| E9 | User loses all MFA factors and recovery codes | Self-service not possible; platform support account recovery process (identity verification out-of-band, 72 h delay, notifications to email and org owners) — Open question Q2. |
| E10 | Org enables MFA; member signed in via SSO with IdP MFA | Satisfied if `trust_idp_mfa` and IdP asserts MFA; else member must enroll a platform factor. |
| E11 | Enforced SSO, IdP outage | Non-owner members blocked (`SSO_REQUIRED`); owners use break-glass; admins may set enforcement to optional (requires owner/admin break-glass session). |
| E12 | Domain verification TXT removed after enforcement | Weekly checks → expired after 72 h/3 fails → enforcement relaxed for that domain, admins emailed; until expired, enforcement continues. |
| E13 | User member of org A (SSO enforced for their domain) and org B (no SSO) | Password sign-in succeeds; org B accessible; org A returns `SSO_REQUIRED` → dashboard prompts "Continue with SSO to access Org A" (adds SSO auth to the same session: `sso_connection_id` set; the session can hold one SSO connection at a time — switching to another enforced org triggers SSO again). |
| E14 | SCIM provisions user whose email domain is not in `allowed_email_domains` | 400 `invalidValue` with detail "EMAIL_DOMAIN_NOT_ALLOWED". |
| E15 | SCIM group mapping references a store later deleted | Assignment skipped; group shows warning "Mapping references a deleted store"; other assignments applied. |
| E16 | Seats exhausted during JIT/SCIM | JIT: user sees "Your organization has no seats available"; SCIM: 403 with detail; admins emailed once per day (`PLAN_LIMIT_EXCEEDED`). |
| E17 | IP allowlist locks out the admin who sets it | F02 `organization.update_security_policy` rejects an allowlist not containing the caller's current IP (`INVALID`, "Your current IP {ip} is not in the list"), (no override flag). The allowlist applies to every member including Owners; recovery is via platform support after owner identity verification (F02 E31). |
| E18 | Support grant expires mid-request | Request in progress completes; next request `PERMISSION_DENIED`; session revoked within 60 s. |
| E19 | Support user has no WebAuthn factor | Cannot start impersonation (`STEP_UP_REQUIRED` with methods = [webauthn] unavailable → `PERMISSION_DENIED`). |
| E20 | Sole owner deletion while ownership transfer pending | `SOLE_OWNER` until transfer accepted (F02). |
| E21 | Account in deletion grace receives invitation | Invitation email still sent; accepting requires cancelling deletion. |
| E22 | Email change to an address that has a pending invitation | Invitation remains bound to the invited email (F02 matches on email at acceptance). |
| E23 | HIBP down for a long period | Fail-open; metric alert after 15 min of failures; rechecks queued. |
| E24 | WebAuthn authenticator returns sign_count 0 always (passkeys) | Allowed (counter not supported); clone detection skipped. |
| E25 | SAML IdP rotates certificate | Up to 3 certs accepted; metadata URL refresh auto-adds; admins emailed 30/7/1 d before the only cert expires. |
| E26 | IdP-initiated SAML response | Rejected (`SAML_INRESPONSETO_UNKNOWN`); log hints admin to configure SP-initiated app tile ("bookmark" to `/sign-in/sso/{sso_id}`). |
| E27 | User's email domain verified by org X but user is not member of X and signs in with password | Allowed (enforcement applies only to members). Discovery shows SSO option; the user may still choose "Sign in another way". |
| E28 | Concurrent TOTP use (same code in two requests) | Compare-and-set on `totp_last_used_step` → only one succeeds. |
| E29 | User changes timezone | Only affects display; no stored timestamps change. |
| E30 | Locked account tries passkey | Allowed (BR-F01-22); success clears lockout. |

---

## 14. Non-functional

| Area | Requirement |
|---|---|
| Latency | `auth.sign_in_password` p95 < 600 ms (argon2 ≈ 250 ms budget); session validation adds p95 < 10 ms per request; `evaluate_org_access` p95 < 5 ms (cached) / 25 ms (uncached) |
| Availability | Auth service 99.95 %; session lookup must be multi-region-readable (session store replicated globally; F01 tables are global, not region-pinned — they contain no commerce data) |
| Data residency | `user_account` & sessions are global (platform-level per 01 §1). `security_event` stored in the user's "home region" (region of first org or sign-up IP continent) — Open question Q6 |
| Cryptography | argon2id params BR-F01-11; tokens 256-bit CSPRNG; SHA-256 hashes for one-time tokens (session-token storage: 06 AT-02); TOTP secrets & OIDC client secrets & SP private keys in KMS (`secret_ref`), envelope-encrypted |
| Cookies | session cookie (HttpOnly, Secure, SameSite=Lax; F04 §9.2.1, 06 AT-05), `cdid` device id (HttpOnly, Secure, SameSite=Lax, 2 y), `sso_state` (HttpOnly, Secure, SameSite=None for SAML POST, 10 min) |
| Headers | CSP strict (no inline scripts), `frame-ancestors 'none'` on auth pages, HSTS preload, Referrer-Policy `no-referrer` on token pages (tokens never in Referer), tokens moved from URL to POST body on landing (`history.replaceState`) |
| Logging | Never log passwords, tokens, codes, secrets, SAML assertions (only IDs + validation outcome); PII in logs masked |
| Rate limiting store | Fast counter store with ≤ 5 ms ops; on outage, fail-closed for sign-in from IPs in challenge mode, fail-open otherwise with stricter in-process limits |
| Retention | `security_event` 400 d; `user_session` 180 d after end; `user_token` 7 d after expiry/consumption; pending factors 30 min; unverified accounts 30 d; deleted users anonymized at +14 d |
| Scale | 1 M users, 10 k orgs with SSO, 100 SCIM req/s burst per connection (limit 600/min), 5 k sign-ins/min platform-wide |
| Compliance | NIST 800-63B aligned (AAL2 for MFA; passwords per §5.1.1.2); OWASP ASVS L2 for auth; SAML per OASIS SAML 2.0 Web Browser SSO profile; SCIM RFC 7643/7644 conformance tested against Okta & Entra validators |
| Observability | Metrics: sign-in success/failure by method, MFA challenge failure rate, lockouts, HIBP latency/failures, SSO failures by code & connection, SCIM error rate; alerts on spikes (credential stuffing) |
| i18n | All auth screens & emails are F26 messages (namespaces `auth`, `emails_staff`); pre-auth language negotiation per F26 BR-F26-11 (footer picker, `?lang`, cookie, invitation language, `Accept-Language`); emails use the recipient's `dashboard_language`, else `organization.default_ui_language`, else `en` (03 C-22) |

---

## 15. Acceptance criteria

- **AC-F01-01** Given no account for `a@x.com`, When I submit sign-up with a valid 14-char strong password, Then a `pending_verification` user is created, a verification email is sent, and `user.signed_up` is emitted.
- **AC-F01-02** Given an existing account `a@x.com`, When someone signs up with that email, Then the response is identical to AC-01 and the owner receives `signup_existing_account` email; no second account is created.
- **AC-F01-03** Given password `Password1234` appears in HIBP, When used in sign-up, Then `PASSWORD_BREACHED` is returned with `breach_count > 0`.
- **AC-F01-04** Given HIBP times out, When a strong password is set, Then the operation succeeds and a recheck is queued for next sign-in.
- **AC-F01-05** Given a pending user, When they call any org operation, Then `EMAIL_NOT_VERIFIED` is returned.
- **AC-F01-06** Given 5 consecutive wrong passwords, When the 6th attempt (even with the right password) occurs within 1 min, Then `INVALID_CREDENTIALS` is returned and an `account_locked` email with unlock link was sent at the 5th failure.
- **AC-F01-07** Given an unknown email, When signing in, Then the response body and p50 timing match a wrong-password response within 50 ms.
- **AC-F01-08** Given a user with TOTP, When password is correct, Then status is `mfa_required` and no session cookie is set; When a valid TOTP is posted with the `mfa_token`, Then the session becomes active with `aal = 2`.
- **AC-F01-09** Given a TOTP code was accepted, When the same code is submitted again within its window, Then `MFA_INVALID_CODE`.
- **AC-F01-10** Given an `mfa_pending` token, When 5 wrong codes are submitted, Then the token is burned and the session `revoked`.
- **AC-F01-11** Given a user registers a passkey, When they use "Sign in with a passkey" without typing email, Then they are signed in with `aal = 2` and `auth_method = passkey`.
- **AC-F01-12** Given first MFA factor activation, Then exactly 10 recovery codes are returned once; When one is used, Then it cannot be used again and the user is emailed with remaining count 9.
- **AC-F01-13** *(amended)* Given a session revoked from another device, When its cookie is presented on the next request, Then the request fails with `SESSION_EXPIRED` and no later request with that cookie succeeds.
- **AC-F01-14** Given R1 presented twice within 30 s (parallel tabs), Then both calls return the same R2/access pair and the session stays active.
- **AC-F01-15** Given a session idle for 12 h 1 min (remember on), When the next request arrives, Then `SESSION_EXPIRED`.
- **AC-F01-16** Given org policy idle 30 min and the user idle in that org for 31 min, When calling an org-A operation, Then `SESSION_REAUTH_REQUIRED`, while org-B operations (no policy) succeed.
- **AC-F01-17** Given a session last authenticated 11 min ago, When calling `me.change_email`, Then `STEP_UP_REQUIRED` with `max_age_seconds = 600`; after `me.step_up` with TOTP, retry succeeds.
- **AC-F01-18** Given a user with MFA, When attempting step-up with password only, Then step-up is rejected (`methods` excludes password).
- **AC-F01-19** Given an MCP client acting for a user calls `api_key.create`, Then `STEP_UP_REQUIRED` contains `approval_url`; after the user approves in the dashboard, the retry with `Step-Up-Approval` succeeds once and a second retry with the same token fails.
- **AC-F01-20** Given I sign in from a browser with a new `device_id`, Then a `new_device_sign_in` email is sent and `user.new_device_sign_in` emitted; signing in again from the same browser does not send it.
- **AC-F01-21** Given I click "This wasn't me", Then all sessions are revoked, account status is `disabled`, and a reset email is sent; completing reset reactivates the account.
- **AC-F01-22** Given I change email to `b@x.com`, Then `b@x.com` receives a confirmation, `a@x.com` receives a revert link; after confirmation all other sessions are revoked; using the revert link within 7 d restores `a@x.com` and forces password reset.
- **AC-F01-23** Given org with `mfa_required` since 3 days and grace 7, When a member without MFA accesses, Then access is OK with warning `MFA_ENROLLMENT_DUE`; at day 8, `MFA_ENROLLMENT_REQUIRED`.
- **AC-F01-24** Given org with `ip_allowlist = ["10.0.0.0/8"]` and entitlement, When a member calls from 1.2.3.4, Then `IP_NOT_ALLOWED` and `security_event org_access.denied`.
- **AC-F01-25** Given a SAML connection in `testing`, When the admin completes a test sign-in, Then `last_test_result.ok = true` with claims preview and the connection can be activated; activation without a test in 24 h returns `STATE_TRANSITION`.
- **AC-F01-26** Given a SAML response with a valid signature on Assertion but a modified unsigned outer element (signature wrapping), Then it is rejected `SAML_SIGNATURE_INVALID`.
- **AC-F01-27** Given a replayed SAML assertion ID, Then rejected `SAML_REPLAY`.
- **AC-F01-28** Given domain `acme.com` added, When TXT `_commerce-verification.acme.com` contains the token, Then status becomes `verified` within the next scheduled check or on "Verify now"; another org verifying `acme.com` gets `DOMAIN_ALREADY_CLAIMED`.
- **AC-F01-29** Given enforcement `required` for `acme.com`, When `ann@acme.com` (Admin) signs in with password, Then org access returns `SSO_REQUIRED`; When owner `own@acme.com` with `allow_owner_bypass` signs in with password + TOTP, Then access is OK, `sso.break_glass_used` logged and all owners emailed.
- **AC-F01-30** Given enforcement prerequisites not met (no verified domain, `applies_to_all_members=false`), When setting `required`, Then `STATE_TRANSITION`.
- **AC-F01-31** Given JIT rule `groups contains "Commerce-Catalog-EU"` → Catalog manager on store EU, When a new user with that group signs in via SSO, Then a user, a member (`source=jit`) and that role assignment (`source=jit`) are created.
- **AC-F01-32** Given JIT with no matching rule and no default role, When a new user signs in, Then `NOT_PROVISIONED` page is shown and no member is created.
- **AC-F01-33** Given a mapping that assigns Owner, When saving, Then `INVALID` on `assignments[].role_id`.
- **AC-F01-34** Given SCIM enabled, When Okta POSTs `/Users` then PATCHes Group "Commerce-Admins" (mapped to Admin) adding that user, Then the member has an org-scope Admin assignment with `source=scim`; When removed from the group, Then the assignment is deleted while manual assignments remain.
- **AC-F01-35** Given SCIM `PATCH active=false` and `deprovision_action=suspend`, Then the member is `suspended`, org access returns `PERMISSION_DENIED` within 60 s, and the user can still access other orgs.
- **AC-F01-36** Given an invalid SCIM token, Then 401 with SCIM error schema and `scim.request_failed` security event.
- **AC-F01-37** Given an org Admin creates a read-only support grant for 24 h, When a support user with WebAuthn AAL2 starts impersonation, Then they can read orders but `product.update` returns `PERMISSION_DENIED`, and every request's audit entry includes `impersonator_user_id` and `support_access_grant_id`.
- **AC-F01-38** Given a full-scope grant, When support calls `order.refund` or `member.invite`, Then `PERMISSION_DENIED`.
- **AC-F01-39** Given an active impersonation session, When the Admin revokes the grant, Then the next support request within ≤ 60 s fails and `support_access.revoked` + `support_access.session_ended` are emitted.
- **AC-F01-40** Given a support request is pending for 7 days, Then it becomes `expired`.
- **AC-F01-41** Given I'm the sole Owner of org X, When I request account deletion, Then `SOLE_OWNER` lists org X; after transferring ownership, deletion is scheduled 14 d out, memberships removed, sessions revoked.
- **AC-F01-42** Given the grace elapsed, Then the user row is anonymized (email `deleted+<id>@invalid.local`), identities/factors removed, and audit entries display "Deleted user".
- **AC-F01-43** Given my only login method is Google, When I try to unlink Google, Then `LAST_LOGIN_METHOD`.
- **AC-F01-44** Given I'm a member of an org with `mfa_required` past grace, When I remove my last MFA factor, Then `MFA_ENROLLMENT_REQUIRED`.
- **AC-F01-45** Given I update `dashboard_language = pl`, Then subsequent dashboard renders and platform emails to me are in Polish.
- **AC-F01-46** Given I upload a 3 MB avatar, Then `INVALID` "Image must be under 2 MB"; a 1 MB JPEG is stored as 256×256 WebP with EXIF removed.
- **AC-F01-47** Given 51 active sessions are created, Then the least recently active is revoked with reason `evicted`.
- **AC-F01-48** Given a magic link requested in browser A is opened in browser B, Then B shows "Approve sign-in?", and after approval browser A (polling) becomes signed in; B is not signed in.
- **AC-F01-49** Given `auth.discover` for `x@unknown.com` and `y@acme.com` (verified, active SSO), Then `methods` arrays are identical and only `sso` differs.
- **AC-F01-50** Given 60 distinct emails fail from one IP in 10 min, Then that IP must pass a CAPTCHA challenge for 1 h (`RATE_LIMITED{challenge_required:true}` without challenge token).

---

*Decided in F01.5–F01.8 (`packages/auth/src`, `apps/api/src/identity|access|members`, migration `0041_mfa_factors`):* `mfa_pending` is a `user_token` (purpose `mfa_pending`, 10 min, bound to the device) and **not** a `user_session` row: the session is created only after the second factor passes, so nothing half-authenticated exists (resolves 06 AT-03 for MFA; AC-F01-10 "session revoked" reads "token burned" — the fifth wrong code returns `TOKEN_EXPIRED`, afterwards `TOKEN_INVALID`). Wrong-code attempt counters and failure events are persisted through `CommittedFailure` (the failing request still commits). Factor tables are our own (`user_mfa_factor`, `user_recovery_code`; `user_account.mfa_default_factor_id` FK added in the migration); TOTP is hand-written on `node:crypto` (RFC 6238 vectors), WebAuthn uses `@simplewebauthn/server` and `@simplewebauthn/browser` (spec/04 §9), TOTP secrets and SMS numbers are sealed by the `SecretVault` port (`LocalSecretVault` until KMS). The SMS adapter ships behind `PLATFORM_SMS_MFA_ENABLED` and an `SmsSender` port. Registry names allow one dot, so the §9 names became `me.mfa_*`, `me.recovery_codes_regenerate`, `me_sessions.*`, `me_security_events.list` (explicit `http` bindings); `me.get`/`me.update_profile` are `GET|PATCH /me`. Step-up is checked in handlers (`requireStepUp`, the gateway does not enforce the registry flag); token-based clients acting for a user get `approval_url` and retry with the `Step-Up-Approval` header (BR-F01-52; the MCP header pass-through and PAT/OAuth clients arrive with F04.2+). Organization access (§8.12) is `evaluateOrgAccess` in `packages/auth`, wrapped by the API's `OrgAccessEvaluator` (60 s cache per session, organization, address and policy version; `AccessResolver.onInvalidate` busts it). The organization status checks of step 1 other than `deleted` stay with F02/F03; the idle clock lives in an `OrgActivityStore` (Redis in the API). SSO enforcement reads the `SsoDirectory` port (default: none); the SSO tables, FK `user_session.sso_connection_id → sso_connection` and the real directory arrive with F01.9. `OutboxDomainEvents` writes declared events (`user.mfa_factor_added|removed`) to the organization outbox of each organization the user belongs to, after commit (platform scope can narrow only once); a user with no organization emits nothing. `scope_resolution.member_security_of_user(uuid)` (migration 0041) lets the platform scope read a user's memberships. Not built: avatar upload (AC-F01-46, no object-storage port yet), `me.get.managed_by_scim` (always false until F01.9/SCIM).

## 16. Build slices

| Slice | Name | Scope | Depends on |
|---|---|---|---|
| **F01.1** | User model & password auth core | `user_account`, `user_identity` (`credential` row only), `user_token`, `user_session`, `security_event` tables (`security_event` partitioned monthly, 36 partitions created in the migration plus a default partition; the sweeper that creates later ones is F01.13); sign-up (email/password), verification, sign-in, sign-out, Better Auth staff instance on the scoped transaction (06 §3–5), cookie sessions with idle/absolute lifetimes, argon2id, password policy (length/score/history), generic errors; platform mailer adapter; emails `email_verification`, `signup_existing_account` | Platform infra (DB, KMS, mailer) |
| **F01.2** | Abuse protection | Rate-limit buckets (BR-F01-21), progressive lockout & unlock emails, credential-stuffing challenge mode + CAPTCHA adapter, timing equalization, HIBP k-anonymity check with cache & fail-open recheck | F01.1 |
| **F01.3** | Password reset, magic link, email change | Reset flow, magic link incl. cross-device approval & polling, email change confirm/revert, "This wasn't me", `must_change_password` | F01.1 |
| **F01.4** | Social OAuth | Google, GitHub, Microsoft sign-in/sign-up/link; `user_identity`; linking rules BR-F01-17, E3; connected accounts API; `LAST_LOGIN_METHOD` | F01.1 |
| **F01.5** | MFA | `user_mfa_factor`, `user_recovery_code`; TOTP enroll/verify (drift/replay), WebAuthn security keys + passkeys (registration, 2FA, passwordless + conditional UI), recovery codes, `mfa_pending` flow, optional SMS adapter (flagged off) | F01.1 |
| **F01.6** | Sessions, devices, step-up, risk | Device list/rename/revoke/revoke-all, new-device detection & email, suspicious sign-in (geo/impossible travel) + email OTP, step-up guard & modal, step-up approval tokens for PAT/OAuth (BR-F01-52), max sessions eviction | F01.1, F01.5 |
| **F01.7** | Profile & personal account UI | `me.get/update_profile`, avatar upload pipeline, locale/timezone/language; full auth screens (§12.2–12.7) and Account settings Profile + Security tabs (§12.8) | F01.1–F01.6, F25 shell (can stub) |
| **F01.8** | Org access evaluation | `evaluate_org_access` (§8.12) with cache & busting on F02 events; org security policy enforcement (MFA grace, IP allowlist, org idle/absolute); `org_members_security.list`; org security events list | F01.6, F02 core (organization, member) , F03 entitlements (stub = all allowed) |
| **F01.9** | SSO connections & domains | `sso_connection`, `sso_domain` CRUD, DNS TXT verification scheduler, SAML SP (metadata, AuthnRequest signing, ACS validation incl. wrapping/replay defenses), OIDC RP (discovery, PKCE, ID token validation), test-sign-in flow, activation, SSO discovery on sign-in, sign-in log; UI §12.9 (connections, wizard, domains) | F01.8, F02 roles |
| **F01.10** | SSO enforcement, break-glass & JIT | Enforcement prerequisites & evaluation, owner bypass + emails, JIT provisioning with role-mapping rules & preview, `jit_update_roles_on_login` sync via F02 `role_assignment.sync`, seat checks | F01.9, F02 `member.provision`, `role_assignment.sync`, F03 `staff_seats.max` |
| **F01.11** | SCIM 2.0 | `scim_group`, `scim_group_member`; SCIM endpoints (Users, Groups, ServiceProviderConfig, Schemas, ResourceTypes, filtering, PATCH semantics, ETags), token lifecycle, deprovision actions, group→role mapping UI, conformance tests (Okta, Entra) | F01.10 |
| **F01.12** | Support access & impersonation | `support_access_grant`, request/approve/grant/revoke/extend/expire, impersonation session issuance (WebAuthn AAL2), scope denylist enforcement hook in F02 permission resolution, audit columns, banner UX, org Support access screen (§12.10–12.11), emails | F01.8, F02 audit log & permission resolution |
| **F01.13** | Account deletion & lifecycle sweepers | Deletion request with SOLE_OWNER check, grace & cancel, anonymization job, unverified-account purge, token/session/pending-factor sweepers, security_event partition retention | F01.1, F02 (ownership queries, member.remove) |
| **F01.14** | Entitlement downgrade handling | Consume F03 plan change: 14-day notice, deactivate SSO/SCIM/support grants on entitlement loss; email templates | F01.9–F01.12, F03 |

Parallelization: F01.2/F01.3/F01.4/F01.5 can be built in parallel after F01.1. F01.9 and F01.12 can proceed in parallel after F01.8.

---

## 17. Open questions

| # | Question | Proposed default |
|---|---|---|
| Q1 | Should org admins be able to require **phishing-resistant MFA only** (WebAuthn) via an org policy column `mfa_allowed_methods`? Needs a new F02 `organization` column. | **Resolved:** F02 adds `organization.mfa_allowed_methods text[]` (default `{totp,webauthn}`); enforced in §8.12 step 5. |
| Q2 | Account recovery when all factors & recovery codes are lost: fully manual support process vs. "recovery contact" org-admin reset (org Owner can reset MFA of a member, only for that org's SSO-managed users)? | Manual platform support with 72 h delay + notifications; plus org Owner "reset member MFA" for members whose email domain is verified by the org. **Resolved in F02:** `member.reset_mfa` (Owner only, step-up, BR-F02-28). |
| Q3 | Do org-level F01 events (sso.*, scim.*, support_access.*, user.* per-org copies) flow to org-level webhooks? F04 `webhook_endpoint` is environment-scoped in the registry. | Expose via F02 audit-log streaming only in v1; org webhooks deferred (shared with F02/F03). |
| Q4 | Domain claim disputes (domain verified by org A, now owned by org B). | Platform support re-verification: B proves TXT; A notified; A's verification revoked after 7 d. |
| Q5 | IP allowlist lock-out recovery and whether owners/billing pages are exempt. | No exemptions; recovery via platform support after owner identity verification. |
| Q6 | Residency of global identity data (`user_account`, `security_event`) for EU-only customers. | Global identity store hosted in EU; security_event stored in home region. Needs platform/legal decision. |
| Q7 | Should `support_access_grant`, `scim_group`, `scim_group_member` be added to the registry (F01, O, prefixes `sag`, `scg`, —)? | Yes. |
| Q8 | Do we allow IdP-initiated SAML (some IdP dashboards rely on it)? | No in v1 (security); offer SP-initiated bookmark URL. |
| Q9 | "Remember this device for 30 days" MFA skip? | Not in v1 (passkeys reduce friction); revisit with usage data. |
| Q10 | Is a single session allowed to hold SSO context for multiple enforced orgs simultaneously (E13)? | v1: one `sso_connection_id` per session; switching orgs with different enforced connections re-runs SSO (silent if IdP session alive). Alternative: `user_session_sso` child table. |
| Q11 | Error codes `NOT_PROVISIONED`, `SSO_ACCOUNT_CONFLICT`, `CONNECTION_INACTIVE`, `FEATURE_DISABLED` and the SAML/OIDC failure codes (§8.9) are F01-specific additions to the shared list — confirm with F04 error catalog. | Accept as F01 domain codes. |
