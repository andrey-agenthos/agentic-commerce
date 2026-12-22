// F19 §8.8 EP-6: every enrollment names the engine that runs it, so engines can live side by side
// while one replaces another. Callers hold this one port; it passes each call to the adapter the
// enrollment names.
import { db, eq, schema } from '@commerce/db';
import type { ExecutionRef, ExecutionSignal, ExitRequest, JourneyExecutor } from '../executor.js';
import { inEnvironmentScope } from '../scope.js';

export class RoutingJourneyExecutor implements JourneyExecutor {
  constructor(private readonly engines: ReadonlyMap<string, JourneyExecutor>) {}

  start(execution: ExecutionRef): Promise<void> {
    return this.route(execution, (engine) => engine.start(execution));
  }

  signal(execution: ExecutionRef, signal: ExecutionSignal): Promise<void> {
    return this.route(execution, (engine) => engine.signal(execution, signal));
  }

  resume(execution: ExecutionRef): Promise<void> {
    return this.route(execution, (engine) => engine.resume(execution));
  }

  exit(execution: ExecutionRef, request: ExitRequest): Promise<void> {
    return this.route(execution, (engine) => engine.exit(execution, request));
  }

  private route(
    execution: ExecutionRef,
    call: (engine: JourneyExecutor) => Promise<void>,
  ): Promise<void> {
    return inEnvironmentScope(execution, async () => {
      const [row] = await db
        .select({ engine: schema.journeyEnrollment.engine })
        .from(schema.journeyEnrollment)
        .where(eq(schema.journeyEnrollment.id, execution.enrollmentId))
        .limit(1);
      if (!row) throw new Error(`Enrollment ${execution.enrollmentId} does not exist.`);
      const engine = this.engines.get(row.engine);
      if (!engine) {
        throw new Error(
          `Enrollment ${execution.enrollmentId} names the unknown automation engine "${row.engine}".`,
        );
      }
      await call(engine);
    });
  }
}
