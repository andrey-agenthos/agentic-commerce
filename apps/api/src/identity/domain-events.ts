import type { DomainEventDraft, DomainEvents } from '@commerce/auth';
import { eventRegistry } from '@commerce/contracts';
import { afterCommit, currentScope, runInScope } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';

/**
 * F01's `DomainEvents` (§10.1) on the outbox. Identity flows run in a platform scope, which can
 * narrow to one organization only once, so an event for an organization is written by its own
 * short transaction right after the flow commits (`afterCommit`): it is lost only if the process
 * dies between the two commits, a documented deviation from "in the business transaction" for
 * platform-scope flows (F01 §10.1). Events without an organization are the platform's own: they
 * have no consumer yet and are dropped here (F01 BR-F01-74 audits them through `security_event`).
 */
export class OutboxDomainEvents implements DomainEvents {
  publish(event: DomainEventDraft): Promise<void> {
    if (event.organizationId === null || !eventRegistry.get(event.type)) return Promise.resolve();
    const organizationId = event.organizationId;
    const write = () =>
      runInScope({ kind: 'organization', organizationId }, async () => {
        await emitOrganizationEvent({
          type: event.type,
          subject: { id: event.subject.id },
          data: event.data,
          actor: event.actor,
          correlationId: event.correlationId,
        });
      }).catch((error: unknown) => {
        console.error(`identity event ${event.type} for ${organizationId} was not written`, error);
      });
    if (currentScope()) afterCommit(write);
    else return write();
    return Promise.resolve();
  }
}
