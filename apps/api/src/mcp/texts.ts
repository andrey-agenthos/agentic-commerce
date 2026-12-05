/**
 * The text the MCP server itself writes: its instructions and the descriptions of the session
 * tools. They are read by agents, not shown in a UI. Error messages come from the standard error
 * catalog. F26.1 gives these message keys (`mcp.*`) when the server renders per-language text.
 */
export const TEXTS = {
  instructionsLive:
    'This is a LIVE production environment: changes affect real customers and orders. Read before you write.',
  instructionsTest: 'This is a test environment: changes do not affect real customers.',
  instructionsRules:
    'Destructive, bulk and money-moving tools are refused until the confirmation protocol is available; read tools and ordinary changes work. Use operation_search to find an operation that is not in your toolsets and operation_execute to run it.',

  sessionInfo:
    'Returns the organization, store and environment of this session, the environment type (live or test), your effective permissions, active toolsets, read-only mode, call limits and the API version.',
  sessionNarrow:
    'Reduces what this session can do: fewer permissions, read-only mode, fewer toolsets. It can only narrow, never widen. The tool list is updated afterwards.',
  operationSearch:
    'Searches every operation of the Admin API by keyword, including those outside the active toolsets. Says whether each one can be called now.',
  operationDescribe: 'Returns the full input and output schema and documentation of one operation.',
  operationExecute:
    'Runs any operation you are permitted to call, by name, with a JSON input. Use it for operations outside the active toolsets.',
  requiredPermissions: 'Required permissions: ',
  paginated: 'Supports pagination via `after` cursor.',
} as const;
