import { db, runInScope, schema, sql } from '@commerce/db';

type SessionRow = typeof schema.mcpSession.$inferInsert;
type CallRow = typeof schema.mcpToolCall.$inferInsert;

export type SessionStart = Pick<
  SessionRow,
  | 'id'
  | 'organization_id'
  | 'environment_id'
  | 'endpoint'
  | 'auth_type'
  | 'user_account_id'
  | 'api_key_id'
  | 'pat_id'
  | 'client_name'
  | 'client_version'
  | 'protocol_version'
  | 'client_capabilities'
  | 'toolsets'
  | 'read_only'
  | 'granted_permissions'
  | 'ip'
  | 'user_agent'
>;

export type SessionEnd = {
  status: 'closed' | 'expired' | 'terminated';
  reason:
    | 'client_closed'
    | 'idle_timeout'
    | 'max_lifetime'
    | 'terminated_by_admin'
    | 'credential_revoked';
};

/**
 * Where MCP sessions and tool calls are logged (F04 §5.15, §5.16). The endpoint never waits for
 * the log to decide a call: a failing write is reported to `onError` and the call stands.
 */
export type McpRecorder = {
  started(session: SessionStart): Promise<void>;
  narrowed(
    session: { id: string; organizationId: string },
    narrowing: { permissions: string[] | null; readOnly: boolean; toolsets: string[] },
  ): Promise<void>;
  touched(session: { id: string; organizationId: string }): Promise<void>;
  toolCall(
    session: { id: string; organizationId: string },
    call: Omit<CallRow, 'organization_id' | 'mcp_session_id'>,
  ): Promise<void>;
  ended(session: { id: string; organizationId: string }, end: SessionEnd): Promise<void>;
};

/** Writes to `mcp_session` and `mcp_tool_call` in the organization's scope. */
export class PostgresMcpRecorder implements McpRecorder {
  async started(session: SessionStart): Promise<void> {
    await runInScope(
      { kind: 'organization', organizationId: session.organization_id as string },
      () => db.insert(schema.mcpSession).values(session),
    );
  }

  async narrowed(
    session: { id: string; organizationId: string },
    narrowing: { permissions: string[] | null; readOnly: boolean; toolsets: string[] },
  ): Promise<void> {
    await runInScope({ kind: 'organization', organizationId: session.organizationId }, () =>
      db
        .update(schema.mcpSession)
        .set({
          narrowed_permissions: narrowing.permissions,
          read_only: narrowing.readOnly,
          toolsets: narrowing.toolsets,
          last_activity_at: new Date(),
        })
        .where(sql`${schema.mcpSession.id} = ${session.id}`),
    );
  }

  async touched(session: { id: string; organizationId: string }): Promise<void> {
    await runInScope({ kind: 'organization', organizationId: session.organizationId }, () =>
      db
        .update(schema.mcpSession)
        .set({ last_activity_at: new Date() })
        .where(
          sql`${schema.mcpSession.id} = ${session.id} and ${schema.mcpSession.status} = 'active'`,
        ),
    );
  }

  async toolCall(
    session: { id: string; organizationId: string },
    call: Omit<CallRow, 'organization_id' | 'mcp_session_id'>,
  ): Promise<void> {
    await runInScope({ kind: 'organization', organizationId: session.organizationId }, async () => {
      await db
        .insert(schema.mcpToolCall)
        .values({ ...call, organization_id: session.organizationId, mcp_session_id: session.id });
      const mutation = call.kind !== 'read' && call.status === 'success' ? 1 : 0;
      const failed = call.status === 'success' ? 0 : 1;
      await db.execute(sql`
        update mcp_session set tool_call_count = tool_call_count + 1,
          mutation_count = mutation_count + ${mutation}, error_count = error_count + ${failed},
          last_activity_at = now()
        where id = ${session.id}`);
    });
  }

  async ended(session: { id: string; organizationId: string }, end: SessionEnd): Promise<void> {
    await runInScope({ kind: 'organization', organizationId: session.organizationId }, () =>
      db
        .update(schema.mcpSession)
        .set({ status: end.status, end_reason: end.reason, ended_at: new Date() })
        .where(
          sql`${schema.mcpSession.id} = ${session.id} and ${schema.mcpSession.status} = 'active'`,
        ),
    );
  }
}

/** Keeps nothing. For tests of other modules and runs without a database. */
export class NullMcpRecorder implements McpRecorder {
  started(): Promise<void> {
    return Promise.resolve();
  }
  narrowed(): Promise<void> {
    return Promise.resolve();
  }
  touched(): Promise<void> {
    return Promise.resolve();
  }
  toolCall(): Promise<void> {
    return Promise.resolve();
  }
  ended(): Promise<void> {
    return Promise.resolve();
  }
}
