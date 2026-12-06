import type {
  DomainEventDraft,
  DomainEvents,
  EmailMessage,
  GeoIp,
  GeoLocation,
  PlatformMailer,
  SmsSender,
  SsoDirectory,
} from './ports.js';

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

/** Knows no locations: the default until a GeoIP database is configured. Risk checks then see no travel. */
export class UnknownGeoIp implements GeoIp {
  lookup(): GeoLocation {
    return { country: null, city: null, latitude: null, longitude: null };
  }

  poorReputation(): boolean {
    return false;
  }
}

/** A GeoIP with a table of addresses. For tests. */
export class StaticGeoIp implements GeoIp {
  constructor(
    private readonly locations: Record<string, Partial<GeoLocation>> = {},
    private readonly badIps: ReadonlySet<string> = new Set(),
  ) {}

  lookup(ip: string): GeoLocation {
    return {
      country: null,
      city: null,
      latitude: null,
      longitude: null,
      ...this.locations[ip],
    };
  }

  poorReputation(ip: string): boolean {
    return this.badIps.has(ip);
  }
}

/** Drops text messages. The platform default: SMS factors are off (BR-F01-33). */
export class NoopSmsSender implements SmsSender {
  send(): Promise<void> {
    return Promise.resolve();
  }
}

export class InMemorySmsSender implements SmsSender {
  readonly sent: Array<{ to: string; text: string }> = [];

  send(input: { to: string; text: string }): Promise<void> {
    this.sent.push(input);
    return Promise.resolve();
  }
}

/** No organization enforces SSO until F01.9 builds connections (91 rule 3). */
export class NoSsoDirectory implements SsoDirectory {
  enforcedFor(): Promise<null> {
    return Promise.resolve(null);
  }

  enforcedConnectionsFor(): Promise<[]> {
    return Promise.resolve([]);
  }
}
