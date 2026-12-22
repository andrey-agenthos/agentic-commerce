import {
  attributeDefinitionArchive,
  attributeDefinitionCreate,
  attributeDefinitionGet,
  attributeDefinitionList,
  attributeDefinitionUpdate,
  automationSettingsGet,
  automationSettingsUpdate,
  consentConfirm,
  consentHistory,
  consentList,
  consentSubscribe,
  consentUnsubscribe,
  consentUpdate,
  preferencesGet,
  preferencesUpdate,
  subscriptionTopicArchive,
  subscriptionTopicCreate,
  subscriptionTopicGet,
  subscriptionTopicList,
  subscriptionTopicReorder,
  subscriptionTopicUpdate,
  suppressionAdd,
  suppressionList,
  suppressionRemove,
  eventDefinitionBlock,
  eventDefinitionCreate,
  eventDefinitionGet,
  eventDefinitionList,
  eventDefinitionUnblock,
  eventDefinitionUpdate,
  eventDefinitionValidate,
  messagingChannelConfigCreate,
  messagingChannelConfigDelete,
  messagingChannelConfigDisable,
  messagingChannelConfigGet,
  messagingChannelConfigList,
  messagingChannelConfigTest,
  messagingChannelConfigUpdate,
  personGet,
  personSetTestProfile,
  personUpdateAttributes,
  senderIdentityCreate,
  senderIdentityDelete,
  senderIdentityGet,
  senderIdentityList,
  senderIdentityUpdate,
  senderIdentityVerify,
  templateArchive,
  templateCreate,
  templateDelete,
  templateDraftSave,
  templateDuplicate,
  templateGet,
  templateList,
  templatePreview,
  templatePublish,
  templateRenderHtmlImport,
  templateTestSend,
  templateUpdate,
  templateVersions,
  trackingDomainVerify,
  analyticsDeliverability,
  analyticsMessagingOverview,
  frequencyCapPolicyCreate,
  frequencyCapPolicyDelete,
  frequencyCapPolicyList,
  frequencyCapPolicyUpdate,
  messageGet,
  messageList,
  messageResend,
  messageSendTransactional,
  notificationSendManual,
  notificationSettingList,
  notificationSettingUpdate,
  templateResetToDefault,
  segmentCreate,
  segmentDelete,
  segmentGet,
  segmentList,
  segmentPreview,
  segmentUpdate,
  type Order,
  type StoreSettings,
} from '@commerce/contracts';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OperationHandlers } from '../gateway/handlers.js';
import { IntegrationService } from '../integrations/service.js';
import { attributeHandlers } from './attribute.handlers.js';
import { AUDIENCE_COMPARE_JOB, audienceCompareTick, LateBoundAudienceUsage } from './audiences.js';
import { segmentHandlers } from './segment.handlers.js';
import { CONSENT_EXPIRY_JOB, consentExpiryTick } from './consent.js';
import { consentHandlers } from './consent.handlers.js';
import { MessagingDelivery } from './delivery.js';
import { eventHandlers } from './event.handlers.js';
import { MarketingOptInService } from './marketing-opt-in.js';
import { messageHandlers } from './message.handlers.js';
import {
  NotificationConsentSender,
  notificationHandlers,
  NotificationSenderAlerts,
} from './notification.handlers.js';
import { LateBoundOrders } from './notification-ports.js';
import { NOTIFICATION_JOB, notificationTick } from './notifications.js';
import {
  CONTENT_PURGE_JOB,
  contentPurgeTick,
  DISPATCH_JOB,
  dispatchTick,
  MessageDispatcher,
} from './sending.js';
import { VERIFICATION_JOB, verificationTick } from './messaging.js';
import { messagingHandlers } from './messaging.handlers.js';
import { LateBoundProviders } from './messaging-ports.js';
import { personHandlers } from './person.handlers.js';
import {
  LateBoundStoreInfo,
  resolveAutomationDependencies,
  type AutomationDependencies,
  type AutomationsModuleOptions,
} from './ports.js';
import { settingsHandlers } from './settings.handlers.js';
import { SAMPLE_STORE } from './template-context.js';
import { templateHandlers } from './template.handlers.js';
import { BACKFILL_JOB, backfillTick } from './store.js';
import { AUTOMATION_DEPENDENCIES } from './tokens.js';
import { TrackingHostController } from './tracking-host.controller.js';

const AUTOMATION_OPTIONS = Symbol('AUTOMATION_OPTIONS');

/**
 * F19 campaigns and automation. F19.1: automation settings, profile attribute definitions, the
 * event schema registry, person profiles and their backfill. F19.7: messaging providers, sender
 * identities and their DNS verification job. F19.8: subscription topics, consent and its
 * history, double opt-in, unsubscribe (with the tracking host endpoints), the preference center,
 * suppression and SMS keywords. F19.9: message templates, layouts and snippets, the Liquid
 * sandbox, lint, preview and test sends. F19.11: the send pipeline (queue, eligibility, frequency
 * caps, quiet hours, routing, retries), delivery webhooks, open and click tracking, the message
 * log and the messaging analytics. F19.12: transactional notifications (catalog, seeded system
 * templates, settings, the dispatch of domain events stored by the worker's consumer, staff
 * recipients, the double opt-in confirmation and sender alerts). F19.5 part 1: audiences and
 * their daily comparison.
 */
@Module({})
export class AutomationsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger('AutomationsModule');
  readonly #jobs: RunningJobs[] = [];
  /** Which audiences start an automation; the engine binds the real answer (F19.14). */
  readonly audienceUsage = new LateBoundAudienceUsage();

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(AUTOMATION_DEPENDENCIES) private readonly deps: AutomationDependencies,
    @Inject(AUTOMATION_OPTIONS) private readonly options: AutomationsModuleOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(MessageDispatcher) private readonly dispatcher: MessageDispatcher,
  ) {}

  static forRoot(options: AutomationsModuleOptions = {}): DynamicModule {
    return {
      module: AutomationsModule,
      controllers: [TrackingHostController],
      providers: [
        { provide: AUTOMATION_DEPENDENCIES, useValue: resolveAutomationDependencies(options) },
        { provide: AUTOMATION_OPTIONS, useValue: options },
        {
          provide: MessageDispatcher,
          useFactory: (deps: AutomationDependencies) => new MessageDispatcher(deps),
          inject: [AUTOMATION_DEPENDENCIES],
        },
        {
          provide: MessagingDelivery,
          useFactory: (deps: AutomationDependencies) => new MessagingDelivery(deps),
          inject: [AUTOMATION_DEPENDENCIES],
        },
        {
          provide: MarketingOptInService,
          useFactory: (deps: AutomationDependencies) => new MarketingOptInService(deps),
          inject: [AUTOMATION_DEPENDENCIES],
        },
      ],
      exports: [MessageDispatcher, MessagingDelivery, MarketingOptInService],
    };
  }

  onModuleInit(): void {
    const s = settingsHandlers(this.deps);
    this.handlers.implement(automationSettingsGet, s.get);
    this.handlers.implement(automationSettingsUpdate, s.update);
    const a = attributeHandlers(this.deps);
    this.handlers.implement(attributeDefinitionList, a.list);
    this.handlers.implement(attributeDefinitionGet, a.get);
    this.handlers.implement(attributeDefinitionCreate, a.create);
    this.handlers.implement(attributeDefinitionUpdate, a.update);
    this.handlers.implement(attributeDefinitionArchive, a.archive);
    const e = eventHandlers(this.deps);
    this.handlers.implement(eventDefinitionList, e.list);
    this.handlers.implement(eventDefinitionGet, e.get);
    this.handlers.implement(eventDefinitionCreate, e.create);
    this.handlers.implement(eventDefinitionUpdate, e.update);
    this.handlers.implement(eventDefinitionBlock, e.block);
    this.handlers.implement(eventDefinitionUnblock, e.unblock);
    this.handlers.implement(eventDefinitionValidate, e.validate);
    const p = personHandlers(this.deps);
    this.handlers.implement(personGet, p.get);
    this.handlers.implement(personUpdateAttributes, p.updateAttributes);
    this.handlers.implement(personSetTestProfile, p.setTestProfile);
    const m = messagingHandlers(this.deps);
    this.handlers.implement(messagingChannelConfigList, m.configList);
    this.handlers.implement(messagingChannelConfigGet, m.configGet);
    this.handlers.implement(messagingChannelConfigCreate, m.configCreate);
    this.handlers.implement(messagingChannelConfigUpdate, m.configUpdate);
    this.handlers.implement(messagingChannelConfigDisable, m.configDisable);
    this.handlers.implement(messagingChannelConfigDelete, m.configDelete);
    this.handlers.implement(messagingChannelConfigTest, m.configTest);
    this.handlers.implement(trackingDomainVerify, m.trackingDomainVerify);
    this.handlers.implement(senderIdentityList, m.identityList);
    this.handlers.implement(senderIdentityGet, m.identityGet);
    this.handlers.implement(senderIdentityCreate, m.identityCreate);
    this.handlers.implement(senderIdentityUpdate, m.identityUpdate);
    this.handlers.implement(senderIdentityDelete, m.identityDelete);
    this.handlers.implement(senderIdentityVerify, m.identityVerify);
    const c = consentHandlers(this.deps);
    this.handlers.implement(subscriptionTopicList, c.topicList);
    this.handlers.implement(subscriptionTopicGet, c.topicGet);
    this.handlers.implement(subscriptionTopicCreate, c.topicCreate);
    this.handlers.implement(subscriptionTopicUpdate, c.topicUpdate);
    this.handlers.implement(subscriptionTopicArchive, c.topicArchive);
    this.handlers.implement(subscriptionTopicReorder, c.topicReorder);
    this.handlers.implement(consentList, c.consentList);
    this.handlers.implement(consentHistory, c.consentHistory);
    this.handlers.implement(consentUpdate, c.consentUpdate);
    this.handlers.implement(suppressionList, c.suppressionList);
    this.handlers.implement(suppressionAdd, c.suppressionAdd);
    this.handlers.implement(suppressionRemove, c.suppressionRemove);
    this.handlers.implement(consentSubscribe, c.subscribe);
    this.handlers.implement(consentConfirm, c.confirm);
    this.handlers.implement(preferencesGet, c.preferencesGet);
    this.handlers.implement(preferencesUpdate, c.preferencesUpdate);
    this.handlers.implement(consentUnsubscribe, c.unsubscribe);
    const t = templateHandlers(this.deps);
    this.handlers.implement(templateList, t.list);
    this.handlers.implement(templateGet, t.get);
    this.handlers.implement(templateVersions, t.versions);
    this.handlers.implement(templateCreate, t.create);
    this.handlers.implement(templateUpdate, t.update);
    this.handlers.implement(templateDraftSave, t.draftSave);
    this.handlers.implement(templatePublish, t.publish);
    this.handlers.implement(templatePreview, t.preview);
    this.handlers.implement(templateTestSend, t.testSend);
    this.handlers.implement(templateDuplicate, t.duplicate);
    this.handlers.implement(templateArchive, t.archive);
    this.handlers.implement(templateDelete, t.delete);
    this.handlers.implement(templateRenderHtmlImport, t.renderHtmlImport);
    const ms = messageHandlers(this.deps, this.dispatcher);
    this.handlers.implement(messageList, ms.list);
    this.handlers.implement(messageGet, ms.get);
    this.handlers.implement(messageResend, ms.resend);
    this.handlers.implement(messageSendTransactional, ms.sendTransactional);
    this.handlers.implement(frequencyCapPolicyList, ms.capList);
    this.handlers.implement(frequencyCapPolicyCreate, ms.capCreate);
    this.handlers.implement(frequencyCapPolicyUpdate, ms.capUpdate);
    this.handlers.implement(frequencyCapPolicyDelete, ms.capDelete);
    this.handlers.implement(analyticsMessagingOverview, ms.overview);
    this.handlers.implement(analyticsDeliverability, ms.deliverability);
    const n = notificationHandlers(this.deps, this.dispatcher);
    this.handlers.implement(notificationSettingList, n.list);
    this.handlers.implement(notificationSettingUpdate, n.update);
    this.handlers.implement(notificationSendManual, n.sendManual);
    this.handlers.implement(templateResetToDefault, n.resetToDefault);
    const seg = segmentHandlers(this.deps, this.audienceUsage);
    this.handlers.implement(segmentCreate, seg.create);
    this.handlers.implement(segmentUpdate, seg.update);
    this.handlers.implement(segmentGet, seg.get);
    this.handlers.implement(segmentList, seg.list);
    this.handlers.implement(segmentDelete, seg.delete);
    this.handlers.implement(segmentPreview, seg.preview);
    // F19.8 / F19.7 ports delivered by the notifications (unless a test passes its own).
    if (!this.options.consentNotifications) {
      this.deps.consentNotifications = new NotificationConsentSender(
        () => this.deps,
        () => this.dispatcher,
      );
    }
    if (!this.options.senderAlerts) {
      this.deps.senderAlerts = new NotificationSenderAlerts(
        () => this.deps,
        () => this.dispatcher,
      );
    }
    this.bindProviders();
    this.bindStoreInfo();
    this.bindOrders();
  }

  /** F18 `order.get`, called in-process, for order notifications and manual resends. */
  private bindOrders(): void {
    const orders = this.deps.orders;
    if (!(orders instanceof LateBoundOrders) || orders.bound) return;
    const handlers = this.handlers;
    orders.bind({
      get: async (context, orderId) => {
        const handler = handlers.get('order.get');
        if (!handler) return null;
        try {
          return (await handler({ id: orderId }, context)) as Order;
        } catch {
          return null;
        }
      },
    });
  }

  /** The `store` Liquid object from F05 `store_settings.get`, called in-process. */
  private bindStoreInfo(): void {
    const storeInfo = this.deps.storeInfo;
    if (!(storeInfo instanceof LateBoundStoreInfo) || storeInfo.bound) return;
    const handlers = this.handlers;
    storeInfo.bind({
      get: async (context) => {
        const handler = handlers.get('store_settings.get');
        if (!handler) return { ...SAMPLE_STORE };
        let settings: StoreSettings;
        try {
          settings = (await handler({}, context)) as StoreSettings;
        } catch {
          // Store settings are provisioned with the environment (F05); without them, the sample.
          return { ...SAMPLE_STORE };
        }
        const address = settings.legal_address as Record<string, unknown> | null;
        const line = address
          ? ['street_address_1', 'street_address_2', 'postal_code', 'city', 'country']
              .map((key) => address[key])
              .filter((value): value is string => typeof value === 'string' && value !== '')
              .join(', ')
          : '';
        return {
          name: settings.store_name,
          legal_name: settings.legal_name,
          url: settings.support_url,
          logo_url: null,
          support_email: settings.support_email,
          phone: settings.support_phone,
          address: line === '' ? null : line,
          social: {},
          slug: null,
          timezone: settings.timezone,
          default_locale: settings.default_locale,
          currency: null,
        };
      },
    });
  }

  /** Binds the messaging provider port to F24's runtime when the integrations module is loaded. */
  private bindProviders(): void {
    const providers = this.deps.providers;
    if (!(providers instanceof LateBoundProviders) || providers.bound) return;
    let service: IntegrationService;
    try {
      service = this.moduleRef.get(IntegrationService, { strict: false });
    } catch {
      return;
    }
    providers.bind({
      invoke: (connectionId, method, input) => service.invoke(connectionId, method, input),
      describe: async (connectionId) => {
        const info = await service.findConnectionInfo(connectionId);
        if (!info) return null;
        return {
          definitionKey: info.definitionKey,
          category: info.category,
          status: info.status,
          capabilities: await service.capabilities(connectionId),
        };
      },
    });
  }

  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    if (!connection) return;
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    // F19 §5.3: profiles of customers that have none yet.
    this.#jobs.push(
      startJobProcessor(BACKFILL_JOB, () => backfillTick(this.deps.customers), {
        connection,
        onError,
      }),
    );
    // F19 §7.6: DNS checks of sender identities and tracking domains.
    this.#jobs.push(
      startJobProcessor(VERIFICATION_JOB, () => verificationTick(this.deps), {
        connection,
        onError,
      }),
    );
    // F19 BR-F19-74: unconfirmed double opt-ins back to not_set after 7 days.
    this.#jobs.push(
      startJobProcessor(CONSENT_EXPIRY_JOB, () => consentExpiryTick(this.deps), {
        connection,
        onError,
      }),
    );
    // F19 §8.13: the message dispatcher (due queued and scheduled messages).
    this.#jobs.push(
      startJobProcessor(DISPATCH_JOB, () => dispatchTick(this.dispatcher, this.deps.now()), {
        connection,
        onError,
      }),
    );
    // F19 §8.16: domain events stored by the worker's automation consumer → notifications.
    this.#jobs.push(
      startJobProcessor(NOTIFICATION_JOB, () => notificationTick(this.deps, this.dispatcher), {
        connection,
        onError,
      }),
    );
    // F19 §8.5: daily counts, and who entered or left the audiences automations start from.
    this.#jobs.push(
      startJobProcessor(
        AUDIENCE_COMPARE_JOB,
        () => audienceCompareTick(this.audienceUsage, this.deps.now()),
        { connection, onError },
      ),
    );
    // F19 §5.1: rendered bodies past message_body_retention_days.
    this.#jobs.push(
      startJobProcessor(CONTENT_PURGE_JOB, () => contentPurgeTick(this.deps.now()), {
        connection,
        onError,
      }),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.#jobs.map((job) => job.stop()));
  }
}
