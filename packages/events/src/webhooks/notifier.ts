/** F04 §8.14: staff notifications about a failing endpoint. F25 supplies the real sender. */
export type WebhookNotification = {
  environmentId: string;
  endpointId: string;
  endpointName: string;
  level: 1 | 2 | 3 | 'recovered';
};

export type WebhookNotifier = { notify(notification: WebhookNotification): Promise<void> };

export class NoopWebhookNotifier implements WebhookNotifier {
  notify(): Promise<void> {
    return Promise.resolve();
  }
}
