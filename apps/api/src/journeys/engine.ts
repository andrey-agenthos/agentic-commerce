// The engine as the module and the tests assemble it: runtime, executor, router and one tick.
import type { AutomationDependencies } from '../automations/ports.js';
import type { OperationHandlers } from '../gateway/handlers.js';
import { dueEnvironments, PostgresJourneyExecutor } from './engine/postgres/index.js';
import { RoutingJourneyExecutor } from './engine/routing.js';
import type { JourneyExecutor } from './executor.js';
import { NoConditionEvaluator, type ConditionEvaluator } from './ports.js';
import { environmentsWithSignals, SignalRouter } from './router.js';
import { JourneyRuntime } from './runtime.js';
import { journeySendGuard } from './send-guard.js';
import { conditionStep } from './steps/condition.js';
import { couponStep } from './steps/coupon.js';
import { sendEmailStep } from './steps/send-email.js';
import { SubjectReader } from './subjects.js';

export const JOURNEY_TICK_JOB = 'automations.journey_tick';

export type EngineDependencies = {
  handlers: OperationHandlers;
  /** Sending, customers and the clock of F19.11. */
  automation: AutomationDependencies;
  conditions?: ConditionEvaluator | undefined;
  /** Engines beside the Postgres one, by the name enrollments record (EP-6). */
  engines?: ((runtime: JourneyRuntime) => Record<string, JourneyExecutor>) | undefined;
  /** The engine of new enrollments. */
  defaultEngine?: (() => string) | undefined;
};

export const POSTGRES_ENGINE = 'postgres';

export function journeyEngine(deps: EngineDependencies) {
  const subjects = new SubjectReader(deps.handlers);
  const conditions = deps.conditions ?? new NoConditionEvaluator();
  const { handlers, automation } = deps;
  const now = () => automation.now();
  const runtime = new JourneyRuntime(
    {
      condition: conditionStep(conditions, subjects),
      issue_coupon: couponStep(handlers, automation.customers),
      send_email: sendEmailStep({ handlers, automation, subjects }),
    },
    now,
  );
  const postgres = new PostgresJourneyExecutor(runtime);
  const engines = new Map<string, JourneyExecutor>([
    [POSTGRES_ENGINE, postgres],
    ...Object.entries(deps.engines?.(runtime) ?? {}),
  ]);
  const defaultEngine = deps.defaultEngine ?? (() => POSTGRES_ENGINE);
  if (!engines.has(defaultEngine())) {
    throw new Error(`Unknown default automation engine "${defaultEngine()}".`);
  }
  const executor: JourneyExecutor = new RoutingJourneyExecutor(engines);
  const router = new SignalRouter({
    executor,
    defaultEngine,
    customers: automation.customers,
    conditions,
    subjects,
    now,
  });
  return {
    executor,
    router,
    sendGuard: journeySendGuard({ handlers, subjects, executor, now }),
    /** Other engines run by themselves; this drives the Postgres one. Signals first, so that an order stops an email that falls due at the same moment. */
    async tick(): Promise<number> {
      let done = 0;
      for (const environment of await environmentsWithSignals()) {
        done += await router.process(environment);
      }
      for (const environment of await dueEnvironments(now())) {
        done += await postgres.tick(environment);
      }
      return done;
    },
  };
}
export type JourneyEngine = ReturnType<typeof journeyEngine>;
