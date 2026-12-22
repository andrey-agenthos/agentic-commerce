// A second engine that keeps its timers in memory and runs every unit of work in its own
// transaction, as activities of an external workflow engine would. It exists to prove that the
// port, the interpreter and the step handlers do not depend on the Postgres engine (EP-7); it
// shares no code with it and is not durable.
import {
  RETRY_DELAYS_SECONDS,
  type ExecutionRef,
  type ExecutionSignal,
  type ExitRequest,
  type JourneyExecutor,
} from '../executor.js';
import { decide, type EngineEvent } from '../interpreter.js';
import type { JourneyRuntime } from '../runtime.js';

type Timer = {
  ref: ExecutionRef;
  at: number;
  kind: 'begin' | 'delay' | 'resume';
  attempts: number;
};

export class MemoryJourneyExecutor implements JourneyExecutor {
  readonly #timers = new Map<string, Timer>();
  readonly #known = new Set<string>();

  constructor(private readonly runtime: JourneyRuntime) {}

  start(ref: ExecutionRef): Promise<void> {
    if (!this.#known.has(ref.enrollmentId)) {
      this.#known.add(ref.enrollmentId);
      this.set(ref, 'begin', this.runtime.now().getTime());
    }
    return Promise.resolve();
  }

  signal(_ref: ExecutionRef, _signal: ExecutionSignal): Promise<void> {
    return Promise.resolve();
  }

  async resume(ref: ExecutionRef): Promise<void> {
    const snapshot = await this.runtime.snapshot(ref);
    // Only a run that stopped for the pause needs a new timer; a pending wait keeps its own.
    if (snapshot.status !== 'ended' && !this.#timers.has(ref.enrollmentId)) {
      this.set(ref, 'resume', this.runtime.now().getTime());
    }
  }

  async exit(ref: ExecutionRef, request: ExitRequest): Promise<void> {
    await this.runtime.recordExit(ref, request);
    this.#timers.delete(ref.enrollmentId);
  }

  async tick(): Promise<number> {
    let ran = 0;
    for (;;) {
      const now = this.runtime.now().getTime();
      const due = [...this.#timers.values()].find((timer) => timer.at <= now);
      if (!due) return ran;
      this.#timers.delete(due.ref.enrollmentId);
      ran += 1;
      try {
        await this.run(due);
      } catch (error) {
        const delay = RETRY_DELAYS_SECONDS[due.attempts];
        if (delay === undefined) {
          await this.runtime.recordFailed(due.ref, null, String(error));
        } else {
          this.#timers.set(due.ref.enrollmentId, {
            ...due,
            at: now + delay * 1000,
            attempts: due.attempts + 1,
          });
        }
      }
    }
  }

  private set(ref: ExecutionRef, kind: Timer['kind'], at: number): void {
    this.#timers.set(ref.enrollmentId, { ref, kind, at, attempts: 0 });
  }

  private async run({ ref, kind }: Timer): Promise<void> {
    const first = await this.runtime.snapshot(ref);
    if (first.status === 'ended') return;
    let event: EngineEvent =
      kind === 'delay'
        ? { type: 'step_completed', port: await this.runtime.completeWait(ref) }
        : first.next_event;
    for (;;) {
      const snapshot = await this.runtime.snapshot(ref);
      if (snapshot.status === 'ended') return;
      if (snapshot.status === 'paused') return this.runtime.recordPaused(ref, event);
      const command = decide(snapshot.graph, snapshot.state, {
        now: this.runtime.now().toISOString(),
        event,
      });
      if (command.type === 'finish') return this.runtime.recordFinished(ref, command);
      if (command.type === 'wait_until') {
        await this.runtime.recordWait(ref, command.node_id, command.until);
        this.set(ref, 'delay', Date.parse(command.until));
        return;
      }
      const outcome = await this.runtime.runStep(ref, command.node_id, command.visit);
      if (outcome.type === 'ended') return;
      event = { type: 'step_completed', port: outcome.port };
    }
  }
}
