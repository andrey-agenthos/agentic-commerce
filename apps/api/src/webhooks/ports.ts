import {
  createSecretVault,
  DEVELOPMENT_WEBHOOK_SECRET_KEY,
  NoopWebhookNotifier,
  type HostResolver,
  type SecretVault,
  type Sender,
  type WebhookNotifier,
} from '@commerce/events';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';

export type WebhookDependencies = {
  audit: AuditWriter;
  vault: SecretVault;
  /** Transport and DNS of the test sender; tests inject fakes, production uses the real ones. */
  send?: Sender;
  resolve?: HostResolver;
  notifier: WebhookNotifier;
  /** `developer_settings.webhook_allow_http` (F04 §5.17) is not built yet: false until it is. */
  allowHttp: boolean;
  maxAsyncEndpoints: number;
  now: () => Date;
};

export type WebhooksModuleOptions = Partial<WebhookDependencies>;

export function resolveWebhookDependencies(
  options: WebhooksModuleOptions = {},
): WebhookDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    vault:
      options.vault ??
      createSecretVault(process.env['WEBHOOK_SECRET_KEY'] ?? DEVELOPMENT_WEBHOOK_SECRET_KEY),
    ...(options.send ? { send: options.send } : {}),
    ...(options.resolve ? { resolve: options.resolve } : {}),
    notifier: options.notifier ?? new NoopWebhookNotifier(),
    allowHttp: options.allowHttp ?? false,
    maxAsyncEndpoints: options.maxAsyncEndpoints ?? 20,
    now: options.now ?? (() => new Date()),
  };
}
