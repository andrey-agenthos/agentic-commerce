import {
  webhookDeliveryGet,
  webhookDeliveryList,
  webhookDeliveryRetry,
  webhookEndpointCreate,
  webhookEndpointDelete,
  webhookEndpointGet,
  webhookEndpointList,
  webhookEndpointPause,
  webhookEndpointReenable,
  webhookEndpointResume,
  webhookEndpointRevealSecret,
  webhookEndpointRotateSecret,
  webhookEndpointSendTest,
  webhookEndpointUpdate,
  webhookReplayJobCancel,
  webhookReplayJobCreate,
  webhookReplayJobGet,
  webhookReplayJobList,
  webhookSimulate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveWebhookDependencies,
  type WebhookDependencies,
  type WebhooksModuleOptions,
} from './ports.js';
import { webhookHandlers } from './webhooks.handlers.js';

const WEBHOOK_DEPENDENCIES = Symbol('WEBHOOK_DEPENDENCIES');

/** Binds the `webhook_*` operations (F04.9, F04.10). */
@Module({})
export class WebhooksModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(WEBHOOK_DEPENDENCIES) private readonly deps: WebhookDependencies,
  ) {}

  static forRoot(options: WebhooksModuleOptions = {}): DynamicModule {
    return {
      module: WebhooksModule,
      providers: [{ provide: WEBHOOK_DEPENDENCIES, useValue: resolveWebhookDependencies(options) }],
    };
  }

  onModuleInit(): void {
    const w = webhookHandlers(this.deps);
    this.handlers.implement(webhookEndpointList, w.list);
    this.handlers.implement(webhookEndpointGet, w.get);
    this.handlers.implement(webhookEndpointCreate, w.create);
    this.handlers.implement(webhookEndpointUpdate, w.update);
    this.handlers.implement(webhookEndpointDelete, w.delete);
    this.handlers.implement(webhookEndpointPause, w.pause);
    this.handlers.implement(webhookEndpointResume, w.resume);
    this.handlers.implement(webhookEndpointReenable, w.reenable);
    this.handlers.implement(webhookEndpointRotateSecret, w.rotateSecret);
    this.handlers.implement(webhookEndpointRevealSecret, w.revealSecret);
    this.handlers.implement(webhookEndpointSendTest, w.sendTest);
    this.handlers.implement(webhookSimulate, w.simulate);
    this.handlers.implement(webhookDeliveryList, w.deliveryList);
    this.handlers.implement(webhookDeliveryGet, w.deliveryGet);
    this.handlers.implement(webhookDeliveryRetry, w.deliveryRetry);
    this.handlers.implement(webhookReplayJobCreate, w.replayCreate);
    this.handlers.implement(webhookReplayJobGet, w.replayGet);
    this.handlers.implement(webhookReplayJobList, w.replayList);
    this.handlers.implement(webhookReplayJobCancel, w.replayCancel);
  }
}
