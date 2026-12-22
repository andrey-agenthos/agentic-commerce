// The engine as the module and the tests assemble it: runtime, executor, router and one tick.
import type { CustomerDirectory } from '../automations/ports.js';
import type { OperationHandlers } from '../gateway/handlers.js';
import { dueEnvironments, PostgresJourneyExecutor } from './engine/postgres/index.js';
import { NoConditionEvaluator, type ConditionEvaluator } from './ports.js';
import { environmentsWithSignals, SignalRouter } from './router.js';
import { JourneyRuntime } from './runtime.js';
import { conditionStep } from './steps/condition.js';
import type { StepHandlers } from './steps/types.js';
import { SubjectReader } from './subjects.js';

export const JOURNEY_TICK_JOB = 'automations.journey_tick';

export type EngineDependencies = {
  handlers: OperationHandlers;
  customers: CustomerDirectory;
  conditions?: ConditionEvaluator | undefined;
  /** Further step types; `condition` is always there. */
  steps: (subjects: SubjectReader) => StepHandlers;
  now: () => Date;
};

export function journeyEngine(deps: EngineDependencies) {
  const subjects = new SubjectReader(deps.handlers);
  const conditions = deps.conditions ?? new NoConditionEvaluator();
  const runtime = new JourneyRuntime(
    { condition: conditionStep(conditions, subjects), ...deps.steps(subjects) },
    deps.now,
  );
  const executor = new PostgresJourneyExecutor(runtime);
  const router = new SignalRouter({
    executor,
    customers: deps.customers,
    conditions,
    subjects,
    now: deps.now,
  });
  return {
    executor,
    router,
    /** Signals first, so that an order stops an email that falls due at the same moment. */
    async tick(): Promise<number> {
      let done = 0;
      for (const environment of await environmentsWithSignals()) {
        done += await router.process(environment);
      }
      for (const environment of await dueEnvironments(deps.now())) {
        done += await executor.tick(environment);
      }
      return done;
    },
  };
}
export type JourneyEngine = ReturnType<typeof journeyEngine>;
