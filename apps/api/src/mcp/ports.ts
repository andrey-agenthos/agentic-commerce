/** `developer_settings` as MCP reads it (F04 §5.17). F04.9 implements the reader over the table. */
export type ConfirmationPolicy = 'destructive' | 'destructive_and_bulk' | 'all_writes';

export type McpSettings = {
  /** BR-F04-90: off ⇒ `MCP_DISABLED` for new sessions, active ones end. */
  enabled: boolean;
  /** `mcp_default_toolsets`. */
  defaultToolsets: readonly string[];
  /** `mcp_allow_key_auth`: API keys and PATs may open sessions (else OAuth only). */
  allowKeyAuth: boolean;
  /** `mcp_confirmation_policy` (§8.18): which tools need confirmation. */
  confirmationPolicy: ConfirmationPolicy;
  /** `mcp_calls_per_minute`: a per-session override, lower than the plan's only. */
  callsPerMinute?: number;
};

export type McpSettingsReader = {
  read(environmentId: string): Promise<McpSettings>;
};

/** Until developer settings exist every environment has the defaults of §5.17. */
export class DefaultMcpSettings implements McpSettingsReader {
  read(): Promise<McpSettings> {
    return Promise.resolve({
      enabled: true,
      defaultToolsets: ['essentials'],
      allowKeyAuth: true,
      confirmationPolicy: 'destructive_and_bulk',
    });
  }
}

export type McpConfig = {
  /**
   * The OAuth branch (F04.12, switched on in M4). While false, `WWW-Authenticate` carries no
   * `resource_metadata` and only keys and personal tokens open sessions.
   */
  oauthEnabled: boolean;
  /** Idle time after which a session ends (7.7). */
  idleTimeoutMs: number;
  /** Lifetime after which a session ends (7.7). */
  maxLifetimeMs: number;
  /** Active sessions per environment when the plan has no `mcp.max_sessions` (Starter, 14.2). */
  maxSessionsPerEnvironment: number;
  /** Active sessions per credential per environment (9.5.8, fixed). */
  maxSessionsPerCredential: number;
};

export const DEFAULT_MCP_CONFIG: McpConfig = {
  oauthEnabled: false,
  idleTimeoutMs: 30 * 60_000,
  maxLifetimeMs: 24 * 3_600_000,
  maxSessionsPerEnvironment: 10,
  maxSessionsPerCredential: 10,
};

/** Tool results are capped at 100 KB of text (BR-F04-94). */
export const MAX_RESULT_BYTES = 100 * 1024;
/** `tools/list` pages hold this many tools (8.18). */
export const TOOLS_PAGE_SIZE = 200;
