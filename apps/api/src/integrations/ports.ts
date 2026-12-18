import {
  createSecretVault,
  DEVELOPMENT_WEBHOOK_SECRET_KEY,
  type SecretVault,
} from '@commerce/events';
import { and, db, eq, inArray, schema } from '@commerce/db';
import { AllowAllEntitlements, type Entitlements } from '../entitlements/ports.js';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { AdapterContracts, AdapterRegistry } from './adapters.js';
import {
  BIH_COURIERS,
  createBihCourierAdapter,
  pendingCourierApi,
} from './connectors/bih-couriers.js';
import { createAmazonSesAdapter } from './connectors/messaging/amazon-ses.js';
import { createSmtpAdapter } from './connectors/messaging/smtp.js';
import { createTwilioSmsAdapter } from './connectors/messaging/twilio-sms.js';
import { createMonriConnector } from './connectors/monri.js';
import { defineMessagingContract } from './messaging-contract.js';
import { definePaymentContract, paymentConnectorAdapter } from './payment-contract.js';
import { defineShippingContract } from './shipping-contract.js';

/** A host-module row that uses a connection (BR-F24-07): F16 `payment_gateway_config`, F17 `carrier_account`, … */
export type ConnectionReference = { module: string; type: string; id: string; name: string };

/**
 * The host modules' side of BR-F24-07. Each host (F05, F16, F17, F19, F22) registers a source; until
 * a host is built nothing registers and a connection has no references.
 */
export interface ConnectionReferences {
  list(connectionId: string): Promise<ConnectionReference[]>;
  /** A forced delete: the host disables the configurations that point at the connection. */
  disable(connectionId: string, references: readonly ConnectionReference[]): Promise<void>;
}
export class NoConnectionReferences implements ConnectionReferences {
  list(): Promise<ConnectionReference[]> {
    return Promise.resolve([]);
  }
  disable(): Promise<void> {
    return Promise.resolve();
  }
}

/** Existence of channels for `channel_ids` (F05). */
export interface ChannelLookup {
  /** The ids (raw UUIDs) that name a channel of this environment. */
  existing(environmentId: string, ids: readonly string[]): Promise<Set<string>>;
}
export class DatabaseChannelLookup implements ChannelLookup {
  async existing(environmentId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(
        and(eq(schema.channel.environment_id, environmentId), inArray(schema.channel.id, [...ids])),
      );
    return new Set(rows.map((row) => row.id));
  }
}

export type IntegrationAlert = {
  environmentId: string;
  connectionId: string;
  /** F05 staff alert key (`integration.unhealthy`) or a related key (§8.13). */
  type: string;
  severity: 'info' | 'warning' | 'error' | 'critical';
  title: string;
  message: string;
  /** A recovery notification of an earlier alert. */
  recovered?: boolean;
};

/** Delivers an alert to staff (F25 inbox, F05 preferences). Not built: the default records it in the log only. */
export interface IntegrationAlertSink {
  send(alert: IntegrationAlert): Promise<void>;
}
export class NoAlertSink implements IntegrationAlertSink {
  send(): Promise<void> {
    return Promise.resolve();
  }
}

/** Refreshes an OAuth access token on `AUTH_EXPIRED` (BR-F24-22, F24.3). `true` when a new token is stored. */
export interface TokenRefresher {
  refresh(connectionId: string): Promise<boolean>;
}
export class NoTokenRefresher implements TokenRefresher {
  refresh(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export type IntegrationsDependencies = {
  audit: AuditWriter;
  vault: SecretVault;
  entitlements: Entitlements;
  adapters: AdapterRegistry;
  contracts: AdapterContracts;
  references: ConnectionReferences;
  channels: ChannelLookup;
  alerts: IntegrationAlertSink;
  refresher: TokenRefresher;
  now: () => Date;
  /** Waits; tests replace it to run retries and rate-limit pauses without real time. */
  sleep: (ms: number) => Promise<void>;
  /** 0..1, for log sampling and jitter. */
  random: () => number;
  /** Where the dashboard lives, for `connect_link` (`https://admin.example.com`). */
  dashboardUrl: string;
};

export type IntegrationsModuleOptions = Partial<IntegrationsDependencies>;

export function resolveIntegrationsDependencies(
  options: IntegrationsModuleOptions = {},
): IntegrationsDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    vault:
      options.vault ??
      createSecretVault(
        process.env['INTEGRATION_SECRET_KEY'] ??
          process.env['WEBHOOK_SECRET_KEY'] ??
          DEVELOPMENT_WEBHOOK_SECRET_KEY,
      ),
    entitlements: options.entitlements ?? new AllowAllEntitlements(),
    adapters: options.adapters ?? defaultAdapters(),
    contracts: options.contracts ?? defaultContracts(),
    references: options.references ?? new NoConnectionReferences(),
    channels: options.channels ?? new DatabaseChannelLookup(),
    alerts: options.alerts ?? new NoAlertSink(),
    refresher: options.refresher ?? new NoTokenRefresher(),
    now: options.now ?? (() => new Date()),
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    random: options.random ?? Math.random,
    dashboardUrl:
      options.dashboardUrl ?? process.env['DASHBOARD_URL'] ?? 'https://admin.example.com',
  };
}

/** The category contracts host modules registered (F16 payments, F19 messaging). */
export function defaultContracts(): AdapterContracts {
  return defineShippingContract(
    defineMessagingContract(definePaymentContract(new AdapterContracts())),
  );
}

/**
 * The built-in connectors of this deployment (F24 §9.9): Monri (F24.11), SES, SMTP and Twilio SMS
 * (F24.13), and the BiH couriers (F24.12), whose HTTP side waits for the carriers' API packs
 * (`pendingCourierApi`, §9.9.2).
 */
export function defaultAdapters(): AdapterRegistry {
  return new AdapterRegistry()
    .register('monri', paymentConnectorAdapter(createMonriConnector()))
    .register('amazon_ses', createAmazonSesAdapter())
    .register('smtp', createSmtpAdapter())
    .register('twilio_sms', createTwilioSmsAdapter())
    .register(
      'bh_posta_express',
      createBihCourierAdapter(BIH_COURIERS.bh_posta_express, pendingCourierApi()),
    )
    .register(
      'bex_express',
      createBihCourierAdapter(BIH_COURIERS.bex_express, pendingCourierApi()),
    );
}
