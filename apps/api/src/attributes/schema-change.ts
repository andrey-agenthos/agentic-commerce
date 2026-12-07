import {
  ApiError,
  attributeError,
  SCHEMA_CHANGE_BULK_KIND,
  SCHEMA_CHANGE_SYNC_LIMIT,
  type ImpactReferences,
  type ImpactReport,
} from '@commerce/contracts';
import { db, runInScope, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { environmentOf } from './support.js';

// F06 §7.2 and §8.8: the schema-change engine. Every destructive change (type attribute removal,
// level move, value merge and delete, attribute delete) goes through three steps here:
//
//   1. a preview, which is the change itself run in a savepoint that is rolled back
//      (`ImpactReport`, references from the registered providers);
//   2. a lock on the attribute and product type it touches, so no other schema change starts;
//   3. execution: in the request when at most `syncLimit` assignments are affected, otherwise as
//      an F23 `bulk_operation` of kind `attribute_schema_change`.
//
// F23 is not built, so the queue port below follows the interface F07 uses for its own jobs
// (`BulkOperationQueue`): `enqueue` returns the `bop_…` id, and until F23 exists the default
// refuses the request instead of shortening it. The runner that F23's worker calls is
// `SchemaChangeEngine.execute`.

export type LockScope = { kind: (typeof schema.SCHEMA_CHANGE_SCOPES)[number]; id: string };

// ---------------------------------------------------------------------------------------------
// Reference providers (§8.8): F08, F11, F13 and F22 say what uses an attribute or value

export type ReferenceQuery = {
  environmentId: string;
  /** Raw uuids. */
  attributeIds: readonly string[];
  valueIds: readonly string[];
};

export interface ReferenceProvider {
  /** What the module holds that names the attributes or values in the query. */
  references(query: ReferenceQuery): Promise<ImpactReferences>;
}

const LIST_KEYS = [
  'collection_rules',
  'category_facet_configs',
  'promotion_rules',
  'voucher_applicability',
  'relation_rules',
] as const;

/** The registry the consumers register with; none are registered by default. */
export class ReferenceProviders {
  readonly #providers: ReferenceProvider[] = [];

  register(provider: ReferenceProvider): this {
    this.#providers.push(provider);
    return this;
  }

  /** The references of every provider, merged. References inform; they never block (§8.8). */
  async gather(query: ReferenceQuery): Promise<ImpactReferences> {
    const lists: Record<(typeof LIST_KEYS)[number], Record<string, unknown>[]> = {
      collection_rules: [],
      category_facet_configs: [],
      promotion_rules: [],
      voucher_applicability: [],
      relation_rules: [],
    };
    let searchSettings = false;
    for (const provider of this.#providers) {
      const found = await provider.references(query);
      for (const key of LIST_KEYS) lists[key].push(...(found[key] ?? []));
      searchSettings = searchSettings || found.search_settings === true;
    }
    const merged: ImpactReferences = { ...lists, search_settings: searchSettings };
    return merged;
  }
}

// ---------------------------------------------------------------------------------------------
// The F23 hand-off

/** What F06 hands to F23 `bulk_operation.create` (kind `attribute_schema_change`). */
export type SchemaChangeJob = {
  kind: typeof SCHEMA_CHANGE_BULK_KIND;
  /** The operation to run again, with `confirm: true`. */
  operation: string;
  input: Record<string, unknown>;
  environmentId: string;
  organizationId: string;
  storeId: string;
  actor: { type: string; id: string | null };
  /** The permissions the request held; the job runs with the user's permissions (F23 BR-F23). */
  permissions: readonly string[];
  requestId: string;
  /** Assignments the change touches, for the progress of the job. */
  affected: number;
};

export interface SchemaChangeQueue {
  /** Creates the job and returns its public id (`bop_…`). */
  enqueue(job: SchemaChangeJob): Promise<string>;
}

/** Until F23 exists a change above the sync limit is refused, not silently shortened. */
export class UnavailableSchemaChangeQueue implements SchemaChangeQueue {
  enqueue(): Promise<string> {
    return Promise.reject(
      new ApiError({ code: 'INVALID', details: { reason: 'bulk_operation_unavailable' } }),
    );
  }
}

type Runner = (input: Record<string, unknown>, context: OperationContext) => Promise<unknown>;

export type SchemaChangeOptions = {
  providers?: ReferenceProviders;
  queue?: SchemaChangeQueue;
  /** Assignments a request may change itself; default 10 000 (§7.2). */
  syncLimit?: number;
};

const forced = new WeakSet<object>();

export class SchemaChangeEngine {
  readonly providers: ReferenceProviders;
  readonly queue: SchemaChangeQueue;
  readonly syncLimit: number;
  readonly #runners = new Map<string, Runner>();

  constructor(options: SchemaChangeOptions = {}) {
    this.providers = options.providers ?? new ReferenceProviders();
    this.queue = options.queue ?? new UnavailableSchemaChangeQueue();
    this.syncLimit = options.syncLimit ?? SCHEMA_CHANGE_SYNC_LIMIT;
  }

  /** The handler modules register the operations a job may run again. */
  register(operation: string, runner: Runner): void {
    this.#runners.set(operation, runner);
  }

  // -------------------------------------------------------------------------------------------
  // locks

  /** `SCHEMA_CHANGE_IN_PROGRESS` when a queued change holds any of the scopes. */
  async assertUnlocked(context: OperationContext, scopes: readonly LockScope[]): Promise<void> {
    if (forced.has(context) || scopes.length === 0) return;
    const environment = environmentOf(context);
    const wanted = JSON.stringify(scopes.map((scope) => ({ k: scope.kind, i: scope.id })));
    const held = await db.execute<{
      scope_kind: string;
      scope_id: string;
      bulk_operation_id: string;
    }>(
      sql`select l.scope_kind, l.scope_id, l.bulk_operation_id from schema_change_lock l
        join jsonb_to_recordset(${wanted}::jsonb) as w(k text, i uuid)
          on w.k = l.scope_kind and w.i = l.scope_id
        where l.environment_id = ${environment.id}::uuid limit 1`,
    );
    const lock = held.rows[0];
    if (lock) {
      throw attributeError('SCHEMA_CHANGE_IN_PROGRESS', undefined, {
        scope: lock.scope_kind,
        bulk_operation_id: lock.bulk_operation_id,
      });
    }
  }

  /** Whether the change must run as a job (`affected` above the limit) rather than in the request. */
  isAsync(context: OperationContext, affected: number): boolean {
    return !forced.has(context) && affected > this.syncLimit;
  }

  /**
   * Locks the scopes and queues the change. Called with `confirm` given and a count above the
   * limit; the caller returns the report with `execution: 'async'` and the id.
   */
  async queueChange(
    context: OperationContext,
    change: {
      operation: string;
      input: Record<string, unknown>;
      scopes: readonly LockScope[];
      affected: number;
    },
  ): Promise<string> {
    const environment = environmentOf(context);
    await this.assertUnlocked(context, change.scopes);
    const id = await this.queue.enqueue({
      kind: SCHEMA_CHANGE_BULK_KIND,
      operation: change.operation,
      input: { ...change.input, confirm: true, dry_run: false },
      environmentId: environment.id,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      actor: { type: context.principal.actor.type, id: context.principal.actor.id },
      permissions: [...context.principal.permissions],
      requestId: context.requestId,
      affected: change.affected,
    });
    for (const scope of change.scopes) {
      await db.insert(schema.schemaChangeLock).values({
        scope_kind: scope.kind,
        scope_id: scope.id,
        bulk_operation_id: id,
        operation: change.operation,
      });
    }
    return id;
  }

  /**
   * What F23's worker calls for a queued job: runs the operation again with the user's
   * permissions, outside the lock check, and releases the locks whatever the outcome. The
   * change is applied in one transaction; batching by 1 000 owners (§7.2) is F23's.
   */
  async execute(job: SchemaChangeJob, bulkOperationId: string): Promise<unknown> {
    const runner = this.#runners.get(job.operation);
    if (!runner) throw new ApiError({ code: 'INTERNAL' });
    const scope = {
      kind: 'environment' as const,
      organizationId: job.organizationId,
      environmentId: job.environmentId,
    };
    try {
      return await runInScope(scope, () => {
        const context = jobContext(job);
        forced.add(context);
        return runner(job.input, context);
      });
    } finally {
      await runInScope(scope, () =>
        db.execute(
          sql`delete from schema_change_lock where bulk_operation_id = ${bulkOperationId}`,
        ),
      );
    }
  }

  /** `ImpactReport.references` for the attributes and values a change touches. */
  references(
    environmentId: string,
    attributeIds: readonly string[],
    valueIds: readonly string[] = [],
  ): Promise<ImpactReferences> {
    return this.providers.gather({ environmentId, attributeIds, valueIds });
  }
}

function jobContext(job: SchemaChangeJob): OperationContext {
  return {
    requestId: job.requestId,
    operation: job.operation,
    inputHash: '',
    principal: {
      actor: job.actor,
      organizationId: job.organizationId,
      environmentId: job.environmentId,
      environmentAccess: 'all',
      permissions: new Set(job.permissions),
    },
    scope: {
      kind: 'environment',
      organizationId: job.organizationId,
      environmentId: job.environmentId,
    },
    environment: {
      id: job.environmentId,
      organizationId: job.organizationId,
      storeId: job.storeId,
      kind: 'production',
      status: 'active',
    },
    apiVersion: '',
    request: { ip: null, userAgent: null },
    response: {},
  } as unknown as OperationContext;
}

/** An empty report for the operations that only know their own counts. */
export function emptyReport(operation: string): ImpactReport {
  return {
    operation,
    blocked: false,
    blocking_reasons: [],
    affected: {
      product_types: 0,
      products: 0,
      variants: 0,
      pages: 0,
      assignments: 0,
      owned_values_deleted: 0,
    },
    references: {},
    execution: 'sync',
    warnings: [],
  };
}
