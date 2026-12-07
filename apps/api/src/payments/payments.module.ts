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
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { gatewayHandlers } from './gateway.handlers.js';
import { methodHandlers } from './method.handlers.js';
import {
  resolvePaymentsDependencies,
  type PaymentsDependencies,
  type PaymentsModuleOptions,
} from './ports.js';
import { sessionHandlers } from './session.handlers.js';
import { settingsHandlers } from './settings.js';
import { transactionHandlers } from './transaction.handlers.js';
import { PaymentLedger } from './transactions.js';

const PAYMENTS_DEPENDENCIES = Symbol('PAYMENTS_DEPENDENCIES');

/** Binds the payments operations (F16): configuration (F16.1), the transaction ledger (F16.2) and the storefront session (F16.3). */
@Module({})
export class PaymentsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(PAYMENTS_DEPENDENCIES) private readonly deps: PaymentsDependencies,
  ) {}

  static forRoot(options: PaymentsModuleOptions = {}): DynamicModule {
    const deps = resolvePaymentsDependencies(options);
    return {
      module: PaymentsModule,
      providers: [
        { provide: PAYMENTS_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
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
    const p = sessionHandlers(this.deps, ledger);
    this.handlers.implement(paymentGatewayInitialize, p.gatewayInitialize);
    this.handlers.implement(paymentTransactionInitialize, p.initialize);
    this.handlers.implement(paymentTransactionProcess, p.process);
    this.handlers.implement(paymentTransactionGetStorefront, p.get);
    this.handlers.implement(paymentTransactionsListStorefront, p.list);
  }
}
