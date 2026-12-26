import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  afterCommit,
  beforeCommit,
  closeDatabase,
  configureDatabase,
  currentScope,
  db,
  runCrossEnv,
  runInScope,
  ScopeError,
  type CrossEnvReason,
  type Scope,
} from '../src/index.js';
import {
  findTenantIsolationViolations,
  startTestDatabase,
  withClient,
  type TestDatabase,
} from '../src/testing/index.js';

// Fixture tables written exactly as 06 TN-02 and TN-03 prescribe, one per table class.
const FIXTURES = `
  CREATE TABLE probe_env (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    environment_id uuid NOT NULL DEFAULT current_setting('app.environment_id')::uuid,
    name text NOT NULL
  );
  ALTER TABLE probe_env ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON probe_env
    USING      (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid))
    WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));

  CREATE TABLE probe_org (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL DEFAULT current_setting('app.organization_id')::uuid,
    name text NOT NULL
  );
  ALTER TABLE probe_org ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON probe_org
    USING      (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid))
    WITH CHECK (organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid));
`;

const ORG_A = randomUUID();
const ORG_B = randomUUID();
const ENV_A_ID = randomUUID();
const ENV_B_ID = randomUUID();
const ENV_A: Scope = { kind: 'environment', organizationId: ORG_A, environmentId: ENV_A_ID };
const ENV_B: Scope = { kind: 'environment', organizationId: ORG_B, environmentId: ENV_B_ID };

let database: TestDatabase;

async function names(table: 'probe_env' | 'probe_org'): Promise<string[]> {
  const result = await db.execute<{ name: string }>(
    sql`select name from ${sql.identifier(table)} order by name`,
  );
  return result.rows.map((row) => row.name);
}

async function insertEnv(name: string, environmentId?: string): Promise<void> {
  await (environmentId === undefined
    ? db.execute(sql`insert into probe_env (name) values (${name})`)
    : db.execute(
        sql`insert into probe_env (environment_id, name) values (${environmentId}::uuid, ${name})`,
      ));
}

beforeAll(async () => {
  database = await startTestDatabase();
  await withClient(database.ownerUrl, (client) => client.query(FIXTURES));
  configureDatabase({
    appUrl: database.appUrl,
    platformUrl: database.platformUrl,
    applicationName: 'db-test',
  });
});

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('db proxy (TN-06)', () => {
  it('throws outside a scope', () => {
    expect(() => db.execute(sql`select 1`)).toThrow(ScopeError);
  });

  it('exposes the active scope inside runInScope only', async () => {
    expect(currentScope()).toBeUndefined();
    const inside = await runInScope(ENV_A, () => Promise.resolve(currentScope()));
    expect(inside).toEqual(ENV_A);
  });

  it('rejects scope ids that are not UUIDs', async () => {
    await expect(
      runInScope({ kind: 'organization', organizationId: 'org_123' }, () => Promise.resolve()),
    ).rejects.toThrow(ScopeError);
  });

  it('rejects a nested scope', async () => {
    await expect(
      runInScope(ENV_A, () => runInScope(ENV_B, () => Promise.resolve())),
    ).rejects.toThrow(/nested scopes are not allowed/);
  });
});

describe('afterCommit (TN-10)', () => {
  it('runs after the commit, in order, and not at all on rollback', async () => {
    const ran: string[] = [];
    await runInScope(ENV_A, () => {
      afterCommit(() => void ran.push('first'));
      afterCommit(async () => {
        await Promise.resolve();
        ran.push('second');
      });
      expect(ran).toEqual([]);
      return Promise.resolve();
    });
    expect(ran).toEqual(['first', 'second']);
    await expect(
      runInScope(ENV_A, async () => {
        afterCommit(() => void ran.push('rolled back'));
        await Promise.reject(new Error('boom'));
      }),
    ).rejects.toThrow('boom');
    expect(ran).toEqual(['first', 'second']);
  });

  it('does not fail the caller when a callback throws, and is refused outside a scope', async () => {
    const failed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ran: string[] = [];
    await runInScope(ENV_A, () => {
      afterCommit(() => {
        throw new Error('mail down');
      });
      afterCommit(() => void ran.push('next'));
      return Promise.resolve();
    });
    expect(ran).toEqual(['next']);
    expect(failed).toHaveBeenCalled();
    failed.mockRestore();
    expect(() => {
      afterCommit(() => undefined);
    }).toThrow(ScopeError);
  });
});

describe('beforeCommit', () => {
  it('runs last in the transaction, and its failure rolls everything back', async () => {
    const ran: string[] = [];
    await runInScope(ENV_A, async () => {
      beforeCommit(async () => {
        await insertEnv('before-commit');
        ran.push('before');
      });
      afterCommit(() => void ran.push('after'));
      ran.push('body');
      await Promise.resolve();
    });
    expect(ran).toEqual(['body', 'before', 'after']);
    expect(await runInScope(ENV_A, () => names('probe_env'))).toContain('before-commit');

    await expect(
      runInScope(ENV_A, async () => {
        await insertEnv('undone');
        beforeCommit(() => Promise.reject(new Error('chain broken')));
      }),
    ).rejects.toThrow('chain broken');
    expect(await runInScope(ENV_A, () => names('probe_env'))).not.toContain('undone');
    await runInScope(ENV_A, () => db.execute(sql`delete from probe_env`));
  });

  it('forgets the callbacks of a savepoint that rolled back', async () => {
    const ran: string[] = [];
    const register = (name: string) => {
      beforeCommit(() => Promise.resolve(ran.push(`before ${name}`)));
      afterCommit(() => void ran.push(`after ${name}`));
    };
    await runInScope(ENV_A, async () => {
      register('outer');
      await db.transaction(() => {
        register('kept');
        return Promise.resolve();
      });
      await expect(
        db.transaction(() => {
          register('dropped');
          return Promise.reject(new Error('item refused'));
        }),
      ).rejects.toThrow('item refused');
    });
    expect(ran).toEqual(['before outer', 'before kept', 'after outer', 'after kept']);
    expect(() => {
      beforeCommit(() => Promise.resolve());
    }).toThrow(ScopeError);
  });
});

describe('environment tables (TN-02, TN-03)', () => {
  it('fills environment_id from the scope and hides rows of other environments', async () => {
    await runInScope(ENV_A, () => insertEnv('a-1'));
    await runInScope(ENV_B, () => insertEnv('b-1'));

    expect(await runInScope(ENV_A, () => names('probe_env'))).toEqual(['a-1']);
    expect(await runInScope(ENV_B, () => names('probe_env'))).toEqual(['b-1']);
  });

  it('shows no environment rows to a platform or organization scope', async () => {
    expect(await runInScope({ kind: 'platform' }, () => names('probe_env'))).toEqual([]);
    expect(
      await runInScope({ kind: 'organization', organizationId: ORG_A }, () => names('probe_env')),
    ).toEqual([]);
  });

  it('rejects a write into another environment (WITH CHECK)', async () => {
    // Drizzle wraps the driver error; Postgres's message is on `cause`.
    await expect(runInScope(ENV_A, () => insertEnv('smuggled', ENV_B_ID))).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/row-level security/) as unknown },
    });
  });

  it('cannot update or delete rows of another environment', async () => {
    const affected = await runInScope(ENV_A, async () => {
      const updated = await db.execute(
        sql`update probe_env set name = 'hijacked' where name = 'b-1'`,
      );
      const deleted = await db.execute(sql`delete from probe_env where name = 'b-1'`);
      return [updated.rowCount, deleted.rowCount];
    });
    expect(affected).toEqual([0, 0]);
    expect(await runInScope(ENV_B, () => names('probe_env'))).toEqual(['b-1']);
  });

  it('rolls back the whole scope when fn throws', async () => {
    await expect(
      runInScope(ENV_A, async () => {
        await insertEnv('a-rolled-back');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await runInScope(ENV_A, () => names('probe_env'))).toEqual(['a-1']);
  });

  it('keeps 40 concurrent scopes on a shared pool apart', async () => {
    const scopes = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? ENV_A : ENV_B));
    await Promise.all(
      scopes.map((scope, i) => runInScope(scope, () => insertEnv(`c-${String(i)}`))),
    );

    const a = await runInScope(ENV_A, () => names('probe_env'));
    const b = await runInScope(ENV_B, () => names('probe_env'));
    const index = (name: string) => Number(name.slice(2));
    expect(a.filter((n) => n.startsWith('c-'))).toHaveLength(20);
    expect(b.filter((n) => n.startsWith('c-'))).toHaveLength(20);
    expect(a.filter((n) => n.startsWith('c-')).every((n) => index(n) % 2 === 0)).toBe(true);
    expect(b.filter((n) => n.startsWith('c-')).every((n) => index(n) % 2 === 1)).toBe(true);
  });
});

describe('organization tables (TN-02)', () => {
  it('hides rows of other organizations', async () => {
    await runInScope({ kind: 'organization', organizationId: ORG_A }, () =>
      db.execute(sql`insert into probe_org (name) values ('org-a')`),
    );
    expect(
      await runInScope({ kind: 'organization', organizationId: ORG_B }, () => names('probe_org')),
    ).toEqual([]);
    // An environment scope carries its organization, so it sees that organization's rows.
    expect(await runInScope(ENV_A, () => names('probe_org'))).toEqual(['org-a']);
  });
});

describe('runCrossEnv (TN-07)', () => {
  it('sees every environment', async () => {
    const all = await runCrossEnv('outbox_relay', () => names('probe_env'));
    expect(all).toContain('a-1');
    expect(all).toContain('b-1');
  });

  it('allows runInScope for a unit of work inside it', async () => {
    const inner = await runCrossEnv('outbox_relay', () =>
      runInScope(ENV_B, () => names('probe_env')),
    );
    expect(inner).toContain('b-1');
    expect(inner).not.toContain('a-1');
  });

  it('rejects reasons that are not registered', async () => {
    await expect(
      runCrossEnv('not_registered' as CrossEnvReason, () => Promise.resolve()),
    ).rejects.toThrow(ScopeError);
  });

  it('cannot be started inside a scope', async () => {
    await expect(
      runInScope(ENV_A, () => runCrossEnv('outbox_relay', () => Promise.resolve())),
    ).rejects.toThrow(ScopeError);
  });
});

describe('catalog check (TN-04)', () => {
  it('passes for every migrated table and the fixtures', async () => {
    const violations = await withClient(database.ownerUrl, findTenantIsolationViolations);
    expect(violations).toEqual([]);
  });

  it('reports a table without RLS', async () => {
    const violations = await withClient(database.ownerUrl, async (client) => {
      await client.query('BEGIN');
      await client.query('CREATE TABLE probe_broken (id uuid, environment_id uuid NOT NULL)');
      const found = await findTenantIsolationViolations(client);
      await client.query('ROLLBACK');
      return found;
    });
    const broken = violations.filter((v) => v.table === 'probe_broken');
    expect(broken.map((v) => v.problem)).toContain('row level security is not enabled');
  });
});
