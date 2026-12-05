import type { DomainEventDraft, DomainEvents, EmailMessage, PlatformMailer } from './ports.js';

/** Sends nothing. The default until a mail provider is configured. */
export class NoopMailer implements PlatformMailer {
  send(): Promise<void> {
    return Promise.resolve();
  }
}

/** Keeps what it was asked to send. For tests and local development. */
export class InMemoryMailer implements PlatformMailer {
  readonly sent: EmailMessage[] = [];

  send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  last(template?: EmailMessage['template']): EmailMessage | undefined {
    return [...this.sent].reverse().find((m) => template === undefined || m.template === template);
  }
}

/** Drops events. The default until the outbox exists (F04.8). */
export class DroppingDomainEvents implements DomainEvents {
  publish(): Promise<void> {
    return Promise.resolve();
  }
}

export class InMemoryDomainEvents implements DomainEvents {
  readonly published: DomainEventDraft[] = [];

  publish(event: DomainEventDraft): Promise<void> {
    this.published.push(event);
    return Promise.resolve();
  }
}
