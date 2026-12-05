import { hashPassword } from '@commerce/auth';
import { closeDatabase, configureDatabase, db, runInScope, schema, sql } from '@commerce/db';

// Local development only: one verified staff user to sign in with. The organization, store and
// environments the dashboard shows come from `dashboard/development-directory.ts` until F02.

const email = (process.env.SEED_USER_EMAIL ?? 'dev@example.com').trim().toLowerCase();
const password = process.env.SEED_USER_PASSWORD ?? 'Commerce-dev-2026!';
const fullName = process.env.SEED_USER_NAME ?? 'Dev Staff';

const appUrl = process.env.DATABASE_URL_APP;
if (!appUrl) throw new Error('DATABASE_URL_APP is not set (copy .env.example to .env).');
const host = new URL(appUrl).hostname;
if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '::1'].includes(host)) {
  throw new Error(`Refusing to seed ${host}: the dev seed only runs against a local database.`);
}

configureDatabase({ appUrl, applicationName: 'seed-dev' });
try {
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const outcome = await runInScope({ kind: 'platform' }, async () => {
    const [existing] = await db
      .select({ id: schema.userAccount.id })
      .from(schema.userAccount)
      .where(
        sql`${schema.userAccount.email} = ${email} and ${schema.userAccount.status} <> 'deleted'`,
      )
      .limit(1);

    const fields = {
      status: 'active' as const,
      email_verified_at: true,
      password_set_at: now,
      // Marks the password as checked, so the first sign-in does not call the breach corpus.
      password_breach_checked_at: now,
      must_change_password: false,
      failed_login_count: 0,
      locked_until: null,
    };
    let userId: string;
    if (existing) {
      userId = existing.id;
      await db
        .update(schema.userAccount)
        .set({ ...fields, full_name: fullName })
        .where(sql`${schema.userAccount.id} = ${userId}`);
    } else {
      const [created] = await db
        .insert(schema.userAccount)
        .values({
          ...fields,
          email,
          full_name: fullName,
          timezone: 'Europe/Sarajevo',
          terms_accepted_at: now,
          terms_version: 'dev',
        })
        .returning({ id: schema.userAccount.id });
      if (!created) throw new Error('The user was not created.');
      userId = created.id;
    }

    const updated = await db
      .update(schema.userIdentity)
      .set({ password_hash: passwordHash, provider_email: email, provider_email_verified: true })
      .where(
        sql`${schema.userIdentity.user_account_id} = ${userId} and ${schema.userIdentity.provider} = 'credential'`,
      )
      .returning({ id: schema.userIdentity.id });
    if (updated.length === 0) {
      await db.insert(schema.userIdentity).values({
        user_account_id: userId,
        provider: 'credential',
        provider_subject: userId,
        provider_email: email,
        provider_email_verified: true,
        password_hash: passwordHash,
      });
    }
    return existing ? 'updated' : 'created';
  });
  console.log(`Dev user ${outcome}: ${email}`);
  if (!process.env.SEED_USER_PASSWORD) console.log(`Password: ${password}`);
} finally {
  await closeDatabase();
}
