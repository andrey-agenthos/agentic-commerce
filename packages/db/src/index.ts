export {
  afterCommit,
  beforeCommit,
  closeDatabase,
  configureDatabase,
  currentScope,
  db,
  narrowToOrganization,
  runCrossEnv,
  runInScope,
  type ActiveScope,
  type DatabaseConfig,
  type Schema,
  type Scope,
  type Transaction,
} from './client.js';
export {
  ACTOR_TYPES,
  environmentId,
  organizationId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from './columns.js';
export {
  entryHash,
  monthWindow,
  verifyChain,
  type ChainRow,
  type ChainVerdict,
  type HashedEntry,
} from './audit-chain.js';
export {
  purgeAuditLog,
  verifyAuditChains,
  verifyAuditMonth,
  type BrokenChain,
  type MonthVerdict,
} from './audit-maintenance.js';
export { CROSS_ENV_REASONS, type CrossEnvReason } from './cross-env.js';
export { databaseErrorOf, isRetryableConflict, ScopeError, type DatabaseError } from './errors.js';
export {
  MCP_IDLE_TIMEOUT_MINUTES,
  MCP_MAX_LIFETIME_HOURS,
  MCP_PARTITION_MONTHS_AHEAD,
  ensureAuditPartitions,
  ensurePriceHistoryPartitions,
  ensureSearchQueryLogPartitions,
  ensureStockMovementPartitions,
  ensureMcpToolCallPartitions,
  expireMcpSessions,
  purgeExpiredIdempotency,
} from './maintenance.js';
export { isUuid, newId } from './id.js';
export * as schema from './schema/index.js';
// Re-exported so apps use the same drizzle-orm instance as packages/db.
export { and, asc, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
export {
  recountAllCategories,
  recountCategoryCaches,
  removeStaleCategoryPins,
} from './category-counts.js';
