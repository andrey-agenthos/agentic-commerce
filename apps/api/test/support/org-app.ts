import { randomUUID } from 'node:crypto';
import { closeDatabase, configureDatabase, db, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { InMemoryMailer } from '@commerce/auth';
import { ApiError } from '@commerce/contracts';
import { createApp } from '../../src/app.js';
import { RecordingAuditWriter } from '../../src/audit/ports.js';
import type { AuthRequest, Authenticator, Principal } from '../../src/gateway/ports.js';
import type { MembersModuleOptions } from '../../src/members/index.js';
import { NoStepUp } from '../../src/members/ports.js';
import type { AuditLogModuleOptions } from '../../src/audit-log/index.js';
import type { OrganizationsModuleOptions } from '../../src/organizations/organizations.module.js';

export const PLATFORM = 'example.test';
export const ORG_HOST = `api.${PLATFORM}`;

/**
 * Stands in for the session and key authenticators: the test names the caller with headers.
 * `x-test-user` is a user id (a dashboard-like user principal), `x-test-org` and
 * `x-test-permissions` give it an organization and permission codes.
 */
export class HeaderAuthenticator implements Authenticator {
  authenticate(request: AuthRequest): Promise<Principal> {
    const header = (name: string): string | undefined => {
      const value = request.headers[name];
      return Array.isArray(value) ? value[0] : value;
    };
    const user = header('x-test-user');
    if (user === undefined) return Promise.reject(new ApiError({ code: 'UNAUTHENTICATED' }));
    return Promise.resolve({
      actor: { type: 'user', id: user },
      organizationId: header('x-test-org') ?? '00000000-0000-0000-0000-000000000000',
      environmentId: null,
      environmentAccess: 'all',
      permissions: new Set((header('x-test-permissions') ?? '').split(',').filter(Boolean)),
      session: { id: randomUUID(), userId: user },
      dashboardSession: true,
    });
  }
}

export type OrgTestApp = {
  app: NestFastifyApplication;
  database: TestDatabase;
  audit: RecordingAuditWriter;
  mailer: InMemoryMailer;
  close: () => Promise<void>;
};

export async function startOrgApp(
  options: OrganizationsModuleOptions & {
    authenticator?: Authenticator;
    members?: Omit<MembersModuleOptions, 'access'>;
    auditLog?: AuditLogModuleOptions;
  } = {},
): Promise<OrgTestApp> {
  const database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const audit = new RecordingAuditWriter();
  const { authenticator, members, auditLog, ...organizations } = options;
  const mailer = new InMemoryMailer();
  const app = await createApp(
    { logLevel: 'silent', platformDomain: PLATFORM },
    {
      authenticator: authenticator ?? new HeaderAuthenticator(),
      organizations: { audit, ...organizations },
      // The header authenticator has no real session, so the step-up check is switched off here.
      members: { audit, mailer, stepUp: new NoStepUp(), ...members },
      // No timer in tests: they run the export worker themselves.
      auditLog: { exportPollMs: 0, ...auditLog },
    },
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return {
    app,
    database,
    audit,
    mailer,
    close: async () => {
      await app.close();
      await closeDatabase();
      await database.stop();
    },
  };
}

/** Inserts a user the way a finished sign-up leaves one. */
export async function createUser(
  fields: { email?: string; verified?: boolean; status?: 'active' | 'pending_verification' } = {},
): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = fields.email ?? `${id.slice(0, 8)}@example.com`;
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.userAccount).values({
      id,
      email,
      full_name: 'Test User',
      status: fields.status ?? 'active',
      email_verified_at: fields.verified ?? true,
    }),
  );
  return { id, email };
}
