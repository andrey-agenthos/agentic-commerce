import {
  channelPaymentMethodCreate,
  channelPaymentMethodDelete,
  channelPaymentMethodGet,
  channelPaymentMethodList,
  channelPaymentMethodReorder,
  channelPaymentMethodSimulate,
  channelPaymentMethodTranslate,
  channelPaymentMethodUpdate,
  channelPaymentSettingsGet,
  channelPaymentSettingsUpdate,
  paymentGatewayCreate,
  paymentGatewayDelete,
  paymentGatewayDisable,
  paymentGatewayEnable,
  paymentGatewayGet,
  paymentGatewayList,
  paymentGatewayUpdate,
  paymentGatewayInitialize,
  paymentMethodsList,
  paymentRefundForGrantedRefund,
  paymentTransactionCancel,
  paymentTransactionCharge,
  paymentTransactionCreateManual,
  paymentTransactionMarkAsPaid,
  paymentTransactionRecordRefund,
  paymentTransactionRefund,
  paymentTransactionResolveManually,
  paymentTransactionRetryRequest,
  paymentTransactionGetStorefront,
  paymentTransactionInitialize,
  paymentTransactionProcess,
  paymentTransactionsListStorefront,
  paymentTransactionGet,
  paymentTransactionList,
  transactionCreate,
  transactionEventReport,
  transactionEventsList,
  transactionUpdate,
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
import type { Redis } from 'ioredis';
import { IntegrationService } from '../integrations/service.js';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { actionHandlers, CapturePolicies } from './action.handlers.js';
import { gatewayHandlers } from './gateway.handlers.js';
import { methodHandlers } from './method.handlers.js';
import { OrderPaymentService } from './order-payments.js';
import { OfflinePayments } from './offline.js';
import { CheckoutPaymentService } from './checkout-payments.js';
import { FundsRelease, PAYMENTS_RELEASE_FUNDS_JOB } from './funds-release.js';
import { offlineHandlers } from './offline.handlers.js';
import {
  LateBoundConnectors,
  resolvePaymentsDependencies,
  type PaymentsDependencies,
  type PaymentsModuleOptions,
} from './ports.js';
import { sessionHandlers } from './session.handlers.js';
import { settingsHandlers } from './settings.js';
import { transactionHandlers } from './transaction.handlers.js';
import { PaymentLedger } from './transactions.js';
import {
  PaymentWebhooks,
  PAYMENTS_STATUS_POLL_JOB,
  PAYMENTS_WEBHOOK_INBOX_JOB,
} from './webhooks.js';

const PAYMENTS_DEPENDENCIES = Symbol('PAYMENTS_DEPENDENCIES');
const PAYMENTS_CONFIG = Symbol('PAYMENTS_CONFIG');

export type PaymentsModuleConfig = PaymentsModuleOptions & {
  /** The Redis connection of the scheduled jobs (webhook inbox, status poll). */
  jobsConnection?: Redis;
};

/** Binds the payments operations (F16): configuration (F16.1), the transaction ledger (F16.2), the storefront session (F16.3) and offline payments (F16.6). */
@Module({})
export class PaymentsModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger(PaymentsModule.name);
  readonly #running: RunningJobs[] = [];

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(PAYMENTS_DEPENDENCIES) private readonly deps: PaymentsDependencies,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsModuleConfig,
    @Inject(PaymentWebhooks) private readonly webhooks: PaymentWebhooks,
    @Inject(FundsRelease) private readonly release: FundsRelease,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  static forRoot(options: PaymentsModuleConfig = {}): DynamicModule {
    const deps = resolvePaymentsDependencies(options);
    const webhooks = new PaymentWebhooks(deps, new PaymentLedger(deps));
    const capture = new CapturePolicies(deps, new PaymentLedger(deps));
    // F16 §9.7 contracts toward F18 (order summary, capture, void, mark as paid).
    const orders = new OrderPaymentService(deps, new PaymentLedger(deps));
    const offline = new OfflinePayments(deps, new PaymentLedger(deps));
    // F15 completion: checkout summary and reassignment (F15.8).
    // F16.7 funds release for unfinished checkouts (§8.9), also F15's expiry hook.
    const release = new FundsRelease(deps, new PaymentLedger(deps));
    const checkouts = new CheckoutPaymentService(new PaymentLedger(deps), release);
    return {
      module: PaymentsModule,
      providers: [
        { provide: PAYMENTS_DEPENDENCIES, useValue: deps },
        { provide: PAYMENTS_CONFIG, useValue: options },
        { provide: PaymentWebhooks, useValue: webhooks },
        { provide: CapturePolicies, useValue: capture },
        { provide: OrderPaymentService, useValue: orders },
        { provide: OfflinePayments, useValue: offline },
        { provide: CheckoutPaymentService, useValue: checkouts },
        { provide: FundsRelease, useValue: release },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
      exports: [
        PaymentWebhooks,
        CapturePolicies,
        OrderPaymentService,
        OfflinePayments,
        CheckoutPaymentService,
        FundsRelease,
      ],
    };
  }

  /** Binds connector gateways to the F24 runtime when the integrations module is loaded. */
  private bindConnectors(): void {
    const connectors = this.deps.connectors;
    if (!(connectors instanceof LateBoundConnectors) || connectors.bound) return;
    let service: IntegrationService;
    try {
      service = this.moduleRef.get(IntegrationService, { strict: false });
    } catch {
      return;
    }
    connectors.bind({
      invoke: (connectionId, method, input, options) =>
        service.invoke(connectionId, method, input, options),
      describe: (connectionId) => service.findConnectionInfo(connectionId),
    });
  }

  onApplicationBootstrap(): void {
    const connection = this.config.jobsConnection;
    if (!connection) return;
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    this.#running.push(
      startJobProcessor(
        PAYMENTS_WEBHOOK_INBOX_JOB,
        async () => {
          await this.webhooks.inboxTick();
        },
        { connection, onError },
      ),
      startJobProcessor(
        PAYMENTS_RELEASE_FUNDS_JOB,
        async () => {
          await this.release.tick();
        },
        { connection, onError },
      ),
      startJobProcessor(
        PAYMENTS_STATUS_POLL_JOB,
        async () => {
          await this.webhooks.pollTick();
          await this.webhooks.expiryTick();
        },
        { connection, onError },
      ),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.#running.map((job) => job.stop()));
  }

  onModuleInit(): void {
    this.bindConnectors();
    const ledger = new PaymentLedger(this.deps);
    const g = gatewayHandlers(this.deps, (id) => ledger.gatewayBlockers(id));
    this.handlers.implement(paymentGatewayCreate, g.create);
    this.handlers.implement(paymentGatewayUpdate, g.update);
    this.handlers.implement(paymentGatewayGet, g.get);
    this.handlers.implement(paymentGatewayList, g.list);
    this.handlers.implement(paymentGatewayDisable, g.disable);
    this.handlers.implement(paymentGatewayEnable, g.enable);
    this.handlers.implement(paymentGatewayDelete, g.delete);
    const m = methodHandlers(this.deps, (target) => ledger.failedAttempts(target));
    this.handlers.implement(channelPaymentMethodList, m.list);
    this.handlers.implement(channelPaymentMethodGet, m.get);
    this.handlers.implement(channelPaymentMethodCreate, m.create);
    this.handlers.implement(channelPaymentMethodUpdate, m.update);
    this.handlers.implement(channelPaymentMethodReorder, m.reorder);
    this.handlers.implement(channelPaymentMethodDelete, m.delete);
    this.handlers.implement(channelPaymentMethodTranslate, m.translate);
    this.handlers.implement(channelPaymentMethodSimulate, m.simulate);
    this.handlers.implement(paymentMethodsList, m.available);
    const s = settingsHandlers(this.deps);
    this.handlers.implement(channelPaymentSettingsGet, s.get);
    this.handlers.implement(channelPaymentSettingsUpdate, s.update);
    const t = transactionHandlers(this.deps, ledger);
    this.handlers.implement(paymentTransactionGet, t.get);
    this.handlers.implement(paymentTransactionList, t.list);
    this.handlers.implement(transactionCreate, t.create);
    this.handlers.implement(transactionUpdate, t.update);
    this.handlers.implement(transactionEventReport, t.eventReport);
    this.handlers.implement(transactionEventsList, t.eventsList);
    const a = actionHandlers(this.deps, ledger);
    this.handlers.implement(paymentTransactionCharge, a.charge);
    this.handlers.implement(paymentTransactionCancel, a.cancel);
    this.handlers.implement(paymentTransactionRefund, a.refund);
    this.handlers.implement(paymentRefundForGrantedRefund, a.refundForGrantedRefund);
    this.handlers.implement(paymentTransactionRetryRequest, a.retryRequest);
    this.handlers.implement(paymentTransactionResolveManually, a.resolveManually);
    const o = offlineHandlers(this.deps, ledger);
    this.handlers.implement(paymentTransactionMarkAsPaid, o.markAsPaid);
    this.handlers.implement(paymentTransactionRecordRefund, o.recordRefund);
    this.handlers.implement(paymentTransactionCreateManual, o.createManual);
    const p = sessionHandlers(this.deps, ledger);
    this.handlers.implement(paymentGatewayInitialize, p.gatewayInitialize);
    this.handlers.implement(paymentTransactionInitialize, p.initialize);
    this.handlers.implement(paymentTransactionProcess, p.process);
    this.handlers.implement(paymentTransactionGetStorefront, p.get);
    this.handlers.implement(paymentTransactionsListStorefront, p.list);
  }
}
