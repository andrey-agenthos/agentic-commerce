// Spike: can Better Auth serve a separate shopper pool per environment,
// running inside our tenant transaction with Postgres RLS?
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { pgTable, text, boolean, timestamp, uuid } from "drizzle-orm/pg-core";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins";

const PORT = Number(process.env.PGPORT);
const ownerUrl = `postgres://postgres:spike@127.0.0.1:${PORT}/postgres`;
const appUrl = `postgres://app_user:app@127.0.0.1:${PORT}/postgres`;

// ---------- 1. schema, as the table OWNER (migrations role) ----------
const owner = new pg.Client({ connectionString: ownerUrl });
await owner.connect();
await owner.query(`
  DROP TABLE IF EXISTS "verification", "account", "session", "user" CASCADE;
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      CREATE ROLE app_user LOGIN PASSWORD 'app';
    END IF;
  END $$;
`);
const envCol = `environment_id uuid NOT NULL DEFAULT current_setting('app.environment_id')::uuid`;
await owner.query(`
  CREATE TABLE "user" (
    id text PRIMARY KEY, ${envCol},
    name text NOT NULL, email text NOT NULL, email_verified boolean NOT NULL DEFAULT false,
    image text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (environment_id, email)            -- per environment, NOT global
  );
  CREATE TABLE "session" (
    id text PRIMARY KEY, ${envCol},
    expires_at timestamptz NOT NULL, token text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    ip_address text, user_agent text, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
  );
  CREATE TABLE "account" (
    id text PRIMARY KEY, ${envCol},
    account_id text NOT NULL, provider_id text NOT NULL,
    user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    access_token text, refresh_token text, id_token text,
    access_token_expires_at timestamptz, refresh_token_expires_at timestamptz,
    scope text, password text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE "verification" (
    id text PRIMARY KEY, ${envCol},
    identifier text NOT NULL, value text NOT NULL, expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
`);
for (const t of ["user", "session", "account", "verification"]) {
  await owner.query(`
    ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;
    CREATE POLICY tenant ON "${t}"
      USING (environment_id = nullif(current_setting('app.environment_id', true), '')::uuid)
      WITH CHECK (environment_id = nullif(current_setting('app.environment_id', true), '')::uuid);
    GRANT SELECT, INSERT, UPDATE, DELETE ON "${t}" TO app_user;
  `);
}

// ---------- 2. Drizzle schema (no environment_id: Better Auth never sees it) ----------
const ts = (n) => timestamp(n, { withTimezone: true });
const user = pgTable("user", {
  id: text("id").primaryKey(), name: text("name").notNull(), email: text("email").notNull(),
  emailVerified: boolean("email_verified").notNull().default(false), image: text("image"),
  createdAt: ts("created_at").notNull().defaultNow(), updatedAt: ts("updated_at").notNull().defaultNow(),
});
const session = pgTable("session", {
  id: text("id").primaryKey(), expiresAt: ts("expires_at").notNull(), token: text("token").notNull().unique(),
  createdAt: ts("created_at").notNull().defaultNow(), updatedAt: ts("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"), userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
});
const account = pgTable("account", {
  id: text("id").primaryKey(), accountId: text("account_id").notNull(), providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"), refreshToken: text("refresh_token"), idToken: text("id_token"),
  accessTokenExpiresAt: ts("access_token_expires_at"), refreshTokenExpiresAt: ts("refresh_token_expires_at"),
  scope: text("scope"), password: text("password"),
  createdAt: ts("created_at").notNull().defaultNow(), updatedAt: ts("updated_at").notNull().defaultNow(),
});
const verification = pgTable("verification", {
  id: text("id").primaryKey(), identifier: text("identifier").notNull(), value: text("value").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(), updatedAt: ts("updated_at").notNull().defaultNow(),
});
const schema = { user, session, account, verification };

// ---------- 3. app connection (NOT the owner => RLS applies) + tenant transaction ----------
const pool = new pg.Pool({ connectionString: appUrl, max: 10 });
const baseDb = drizzle(pool, { schema });
const tenantTx = new AsyncLocalStorage();

// The db handed to Better Auth: every call is routed to the current request's
// tenant transaction. No transaction => hard failure (runtime guard).
const tenantDb = new Proxy(baseDb, {
  get(target, prop) {
    if (prop === "_" || prop === "$client" || typeof prop === "symbol") return Reflect.get(target, prop);
    const tx = tenantTx.getStore();
    if (!tx) throw new Error(`DB access outside a tenant transaction (db.${String(prop)})`);
    const v = Reflect.get(tx, prop);
    return typeof v === "function" ? v.bind(tx) : v;
  },
});

const withTenant = (environmentId, fn) =>
  baseDb.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.environment_id', ${environmentId}, true)`); // = SET LOCAL
    return tenantTx.run(tx, fn);
  });

const auth = betterAuth({
  baseURL: "http://localhost:3000",
  secret: "spike-secret-spike-secret-spike-secret-1234",
  database: drizzleAdapter(tenantDb, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
  plugins: [bearer()],
  telemetry: { enabled: false },
});

// ---------- 4. checks ----------
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const tryCall = async (fn) => { try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false, error: e }; } };

const ENV_A = randomUUID(), ENV_B = randomUUID();
const email = "shopper@example.com";

const signUp = (env, pw, mail = email) =>
  withTenant(env, () => auth.api.signUpEmail({ body: { name: "Shopper", email: mail, password: pw }, returnHeaders: true }));
const signIn = (env, pw, mail = email) =>
  withTenant(env, () => auth.api.signInEmail({ body: { email: mail, password: pw }, returnHeaders: true }));
const getSession = (env, token) =>
  withTenant(env, () => auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) }));

const a1 = await tryCall(() => signUp(ENV_A, "password-for-A-123"));
check("sign up in environment A", a1.ok, a1.ok ? "" : String(a1.error?.message ?? a1.error));

const b1 = await tryCall(() => signUp(ENV_B, "password-for-B-456"));
check("same email signs up in environment B (separate pool)", b1.ok, b1.ok ? "" : String(b1.error?.message ?? b1.error));

const a2 = await tryCall(() => signUp(ENV_A, "another-password-789"));
const a2Rejected = !a2.ok || !a2.value?.response?.token;
check("duplicate email inside environment A is rejected", a2Rejected, a2.ok ? `returned token=${a2.value?.response?.token}` : String(a2.error?.message));

const inA = await tryCall(() => signIn(ENV_A, "password-for-A-123"));
check("sign in to A with A's password", inA.ok && !!inA.value.response.token);
const crossPw = await tryCall(() => signIn(ENV_B, "password-for-A-123"));
check("A's password does NOT work in B", !crossPw.ok, crossPw.ok ? "signed in!" : String(crossPw.error?.message));
const inB = await tryCall(() => signIn(ENV_B, "password-for-B-456"));
check("sign in to B with B's password", inB.ok && !!inB.value.response.token);

const tokenA = inA.value?.headers.get("set-auth-token");
check("bearer token issued on sign-in", !!tokenA);
const sessA = await tryCall(() => getSession(ENV_A, tokenA));
check("bearer token resolves a session in A", sessA.ok && sessA.value?.user?.email === email);
const sessCross = await tryCall(() => getSession(ENV_B, tokenA));
check("A's token is NOT accepted in B", sessCross.ok && sessCross.value == null, sessCross.ok ? JSON.stringify(sessCross.value)?.slice(0, 80) : String(sessCross.error?.message));

const noTenant = await tryCall(() => auth.api.signInEmail({ body: { email, password: "password-for-A-123" } }));
check("Better Auth call outside a tenant transaction fails", !noTenant.ok, noTenant.ok ? "it worked!" : String(noTenant.error?.message).slice(0, 90));

// raw SQL as the app role
const raw = await pool.query(`select count(*)::int as n from "user"`);
check("app role with no environment set sees 0 rows", raw.rows[0].n === 0, `saw ${raw.rows[0].n}`);
const ownerSees = await owner.query(`select environment_id, email from "user" order by 1`);
check("database holds 2 rows with the same email, one per environment",
  ownerSees.rows.length === 2 && new Set(ownerSees.rows.map((r) => r.environment_id)).size === 2);

// concurrency: interleaved requests across both environments on a pool
const N = 40;
const jobs = Array.from({ length: N }, (_, i) => {
  const env = i % 2 ? ENV_A : ENV_B;
  return signUp(env, `pw-${i}-xxxxxxxx`, `load${i}@example.com`).then(() => ({ i, env }));
});
const done = await Promise.allSettled(jobs);
const failed = done.filter((d) => d.status === "rejected");
const rows = await owner.query(`select email, environment_id from "user" where email like 'load%'`);
const wrong = rows.rows.filter((r) => {
  const i = Number(r.email.match(/load(\d+)@/)[1]);
  return r.environment_id !== (i % 2 ? ENV_A : ENV_B);
});
check(`${N} concurrent sign-ups: all succeed`, failed.length === 0, failed[0] ? String(failed[0].reason?.message) : "");
check(`${N} concurrent sign-ups: every row in the right environment`, rows.rows.length === N && wrong.length === 0, `${rows.rows.length} rows, ${wrong.length} misplaced`);
const sessRows = await owner.query(`select s.environment_id = u.environment_id as same from "session" s join "user" u on u.id = s.user_id`);
check("every session row sits in its user's environment", sessRows.rows.every((r) => r.same), `${sessRows.rows.length} sessions`);

// custom password verify (legacy-hash import hook)
let verifyCalls = 0;
const auth2 = betterAuth({
  baseURL: "http://localhost:3000", secret: "spike-secret-spike-secret-spike-secret-1234",
  database: drizzleAdapter(tenantDb, { provider: "pg", schema }), telemetry: { enabled: false },
  emailAndPassword: { enabled: true, password: {
    hash: async (p) => `legacy$${Buffer.from(p).toString("base64")}`,
    verify: async ({ hash, password }) => { verifyCalls++; return hash === `legacy$${Buffer.from(password).toString("base64")}`; },
  } },
});
await withTenant(ENV_A, () => auth2.api.signUpEmail({ body: { name: "L", email: "legacy@example.com", password: "legacy-pass-1234" } }));
const leg = await tryCall(() => withTenant(ENV_A, () => auth2.api.signInEmail({ body: { email: "legacy@example.com", password: "legacy-pass-1234" } })));
check("custom hash/verify functions are used (legacy hash import path)", leg.ok && verifyCalls > 0, `verify called ${verifyCalls}x`);

await new Promise((r) => setTimeout(r, 500)); // let any background work surface errors
await pool.end(); await owner.end();
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(bad ? 1 : 0);
