import {
  checkoutAcknowledgePriceChanges,
  checkoutAddressFromAccount,
  checkoutBillingAddressUpdate,
  checkoutCustomerAttach,
  checkoutCustomerDetach,
  checkoutShippingAddressUpdate,
  checkoutEmailUpdate,
  checkoutComplete,
  checkoutGet,
  checkoutMetadataUpdate,
  checkoutRecalculate,
  checkoutLinesAdd,
  checkoutLinesDelete,
  checkoutLinesUpdate,
  checkoutPromoCodeAdd,
  checkoutPromoCodeRemove,
  checkoutGiftCardAdd,
  checkoutGiftCardRemove,
  checkoutGiftDecline,
  checkoutGiftRestore,
  checkoutGiftOptions,
  checkoutGiftSelect,
  checkoutStoreCreditSet,
  checkoutDeliveryClear,
  checkoutDeliveryOptions,
  checkoutDiscountHints,
  checkoutLoyaltyPointsApply,
  checkoutLoyaltyPointsRemove,
  checkoutLoyaltyRewardApply,
  checkoutLoyaltyRewardRemove,
  checkoutLoyaltyQuote,
  checkoutSetDelivery,
  channelCheckoutSettingsGet,
  channelCheckoutSettingsUpdate,
  checkoutDetailsUpdate,
  checkoutExpire,
  checkoutList,
  checkoutStats,
  checkoutRecoveryLink,
  checkoutRecoveryLinksRevoke,
  checkoutRecover,
  checkoutTouch,
  storefrontCheckoutComplete,
  storefrontCheckoutCreate,
  storefrontCheckoutGet,
  storefrontCheckoutMetadataUpdate,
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
import type { Redis } from 'ioredis';
import { AUTO_COMPLETE_JOB, autoCompletion } from './auto-complete.js';
import { completionHandler } from './complete.js';
import { checkoutSettingsHandlers } from './settings-handlers.js';
import { checkoutAdminHandlers } from './admin-handlers.js';
import { checkoutListHandler, checkoutStatsHandler } from './list-handlers.js';
import { ABANDON_JOB, EXPIRE_JOB, PURGE_JOB, checkoutLifecycle } from './lifecycle.js';
import { ModuleRef } from '@nestjs/core';
import { OperationHandlers } from '../gateway/handlers.js';
import { LateBoundMarketingOptIn, MarketingOptInService } from '../automations/marketing-opt-in.js';
import { CheckoutPaymentService } from '../payments/checkout-payments.js';
import { checkoutHandlers, pipelineOf } from './handlers.js';
import {
  LateBoundCheckoutPayments,
  LateBoundCheckoutLoyalty,
  CHECKOUT_LOYALTY,
  type CheckoutLoyalty,
  resolveCheckoutDependencies,
  type CheckoutDependencies,
  type CheckoutModuleOptions,
} from './ports.js';

const CHECKOUT_DEPENDENCIES = Symbol('CHECKOUT_DEPENDENCIES');
const CHECKOUT_PAYMENT_BRIDGE = Symbol('CHECKOUT_PAYMENT_BRIDGE');
const CHECKOUT_JOBS = Symbol('CHECKOUT_JOBS');

/** Binds the cart & checkout operations of F15. */
@Module({})
export class CheckoutModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger(CheckoutModule.name);
  #auto: ReturnType<typeof autoCompletion> | null = null;
  #jobs: RunningJobs[] = [];
  #lifecycle: ReturnType<typeof checkoutLifecycle> | null = null;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CHECKOUT_DEPENDENCIES) private readonly deps: CheckoutDependencies,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(CHECKOUT_PAYMENT_BRIDGE)
    private readonly paymentBridge: CheckoutModuleOptions['paymentBridge'] | null,
    @Inject(CHECKOUT_JOBS) private readonly jobs: { connection: Redis | undefined },
  ) {}

  /** Binds F16's checkout payment service when the payments module is loaded (F15.8). */
  private bindPayments(): void {
    if (!(this.deps.payments instanceof LateBoundCheckoutPayments)) return;
    try {
      this.deps.payments.bind(this.moduleRef.get(CheckoutPaymentService, { strict: false }));
    } catch {
      // No payments module (narrow test apps): no payments are known.
    }
  }

  static forRoot(options: CheckoutModuleOptions = {}): DynamicModule {
    const { jobsConnection, ...rest } = options;
    return {
      module: CheckoutModule,
      providers: [
        { provide: CHECKOUT_DEPENDENCIES, useValue: resolveCheckoutDependencies(rest) },
        { provide: CHECKOUT_PAYMENT_BRIDGE, useValue: rest.paymentBridge ?? null },
        { provide: CHECKOUT_JOBS, useValue: { connection: jobsConnection } },
      ],
    };
  }

  /** §8.9: one run of the auto-complete job (the worker's tick; tests call it directly). */
  autoCompleteTick(at?: Date): Promise<number> {
    if (!this.#auto) return Promise.resolve(0);
    return this.#auto.tick(at);
  }

  /** §8.12: one run of the expiry job. */
  expireTick(at?: Date): Promise<number> {
    return this.#lifecycle?.expireTick(at) ?? Promise.resolve(0);
  }

  /** §8.12: one run of the abandonment job. */
  abandonTick(at?: Date): Promise<number> {
    return this.#lifecycle?.abandonTick(at) ?? Promise.resolve(0);
  }

  /** §8.12: one run of the purge job. */
  purgeTick(at?: Date): Promise<number> {
    return this.#lifecycle?.purgeTick(at) ?? Promise.resolve(0);
  }

  onApplicationBootstrap(): void {
    const connection = this.jobs.connection;
    if (!connection) return;
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    const processors: [string, () => Promise<number>][] = [
      [AUTO_COMPLETE_JOB, () => this.autoCompleteTick()],
      [EXPIRE_JOB, () => this.expireTick()],
      [PURGE_JOB, () => this.purgeTick()],
      [ABANDON_JOB, () => this.abandonTick()],
    ];
    this.#jobs = processors.map(([name, run]) =>
      startJobProcessor(name, run, { connection, onError }),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.#jobs.map((job) => job.stop()));
  }

  /** Binds F20's points at checkout when the loyalty module is loaded (F20.9). */
  private bindLoyalty(): void {
    if (!(this.deps.loyalty instanceof LateBoundCheckoutLoyalty)) return;
    try {
      this.deps.loyalty.bind(
        this.moduleRef.get<CheckoutLoyalty>(CHECKOUT_LOYALTY, { strict: false }),
      );
    } catch {
      // No loyalty module (narrow test apps): no points at checkout.
    }
  }

  onModuleInit(): void {
    this.bindPayments();
    this.bindLoyalty();
    if (this.deps.marketingOptIn instanceof LateBoundMarketingOptIn) {
      try {
        this.deps.marketingOptIn.bind(this.moduleRef.get(MarketingOptInService, { strict: false }));
      } catch {
        // No automations module (narrow test apps): the box records nothing.
      }
    }
    const pipeline = pipelineOf(this.deps);
    this.#lifecycle = checkoutLifecycle(this.deps);
    this.#auto = autoCompletion(completionHandler(this.deps, pipeline).complete, this.deps.now);
    this.paymentBridge?.bind(this.deps, pipeline, this.#auto.afterPaymentStatus);
    const h = checkoutHandlers(this.deps);
    this.handlers.implement(storefrontCheckoutCreate, h.create);
    this.handlers.implement(storefrontCheckoutGet, h.get);
    this.handlers.implement(checkoutTouch, h.touch);
    this.handlers.implement(checkoutRecover, h.recover);
    this.handlers.implement(checkoutDetailsUpdate, h.detailsUpdate);
    const settings = checkoutSettingsHandlers(this.deps);
    this.handlers.implement(channelCheckoutSettingsGet, settings.get);
    this.handlers.implement(channelCheckoutSettingsUpdate, settings.update);
    const admin = checkoutAdminHandlers(this.deps);
    this.handlers.implement(checkoutRecoveryLink, admin.recoveryLinkCreate);
    this.handlers.implement(checkoutRecoveryLinksRevoke, admin.recoveryLinksRevoke);
    this.handlers.implement(checkoutExpire, admin.expire);
    this.handlers.implement(checkoutList, checkoutListHandler);
    this.handlers.implement(checkoutStats, checkoutStatsHandler);
    this.handlers.implement(checkoutLinesAdd, h.linesAdd);
    this.handlers.implement(checkoutLinesUpdate, h.linesUpdate);
    this.handlers.implement(checkoutLinesDelete, h.linesDelete);
    this.handlers.implement(checkoutAcknowledgePriceChanges, h.acknowledgePriceChanges);
    this.handlers.implement(checkoutEmailUpdate, h.emailUpdate);
    this.handlers.implement(storefrontCheckoutMetadataUpdate, h.metadataUpdate);
    this.handlers.implement(checkoutShippingAddressUpdate, h.shippingAddressUpdate);
    this.handlers.implement(checkoutBillingAddressUpdate, h.billingAddressUpdate);
    this.handlers.implement(checkoutAddressFromAccount, h.addressFromAccount);
    this.handlers.implement(checkoutCustomerAttach, h.customerAttach);
    this.handlers.implement(checkoutCustomerDetach, h.customerDetach);
    this.handlers.implement(checkoutPromoCodeAdd, h.promoCodeAdd);
    this.handlers.implement(checkoutPromoCodeRemove, h.promoCodeRemove);
    this.handlers.implement(checkoutGiftCardAdd, h.giftCardAdd);
    this.handlers.implement(checkoutGiftCardRemove, h.giftCardRemove);
    this.handlers.implement(checkoutGiftDecline, h.giftDecline);
    this.handlers.implement(checkoutGiftRestore, h.giftRestore);
    this.handlers.implement(checkoutGiftSelect, h.giftSelect);
    this.handlers.implement(checkoutGiftOptions, h.giftOptions);
    this.handlers.implement(checkoutStoreCreditSet, h.storeCreditSet);
    this.handlers.implement(checkoutDeliveryOptions, h.deliveryOptions);
    this.handlers.implement(checkoutDiscountHints, h.discountHints);
    this.handlers.implement(checkoutLoyaltyQuote, h.loyaltyQuote);
    this.handlers.implement(checkoutLoyaltyPointsApply, h.loyaltyPointsApply);
    this.handlers.implement(checkoutLoyaltyPointsRemove, h.loyaltyPointsRemove);
    this.handlers.implement(checkoutLoyaltyRewardApply, h.loyaltyRewardApply);
    this.handlers.implement(checkoutLoyaltyRewardRemove, h.loyaltyRewardRemove);
    this.handlers.implement(checkoutSetDelivery, h.setDelivery);
    this.handlers.implement(checkoutDeliveryClear, h.deliveryClear);
    this.handlers.implement(storefrontCheckoutComplete, h.complete);
    this.handlers.implement(checkoutGet, h.adminGet);
    this.handlers.implement(checkoutRecalculate, h.adminRecalculate);
    this.handlers.implement(checkoutMetadataUpdate, h.adminMetadataUpdate);
    this.handlers.implement(checkoutComplete, h.adminComplete);
  }
}
