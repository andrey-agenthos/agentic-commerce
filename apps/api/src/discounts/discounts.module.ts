import {
  discountCodeBatchCancel,
  discountCodeBatchGet,
  discountCodeBatchList,
  discountEvaluate,
  discountValidateCode,
  giftCardActivate,
  giftCardAddNote,
  giftCardAdjustBalance,
  giftCardBulkActivate,
  giftCardBulkCreate,
  giftCardBulkDeactivate,
  giftCardBulkDelete,
  giftCardCreate,
  giftCardCurrencies,
  giftCardLiabilityReport,
  giftCardDeactivate,
  giftCardDelete,
  giftCardEvents,
  giftCardExport,
  giftCardFindByCode,
  giftCardGet,
  giftCardList,
  giftCardResend,
  giftCardResetPin,
  giftCardRevealCode,
  giftCardTagList,
  giftCardUpdate,
  storefrontGiftCardCheckBalance,
  storeCreditAccountAdjust,
  storeCreditAccountClose,
  storeCreditAccountFreeze,
  storeCreditAccountGet,
  storeCreditAccountList,
  storeCreditAccountUnfreeze,
  storeCreditConvertGiftCard,
  storeCreditCredit,
  storeCreditLiabilityReport,
  storeCreditTransactionList,
  storefrontCustomerStoreCredit,
  discountExplainCheckout,
  discountSimulate,
  discountSimulateCheckout,
  discountSettingsGet,
  discountSettingsUpdate,
  promotionActivate,
  promotionArchive,
  promotionBulkArchive,
  promotionBulkDelete,
  promotionBulkEnd,
  promotionBulkPause,
  promotionCreate,
  promotionDelete,
  promotionDuplicate,
  promotionEnd,
  promotionGet,
  promotionList,
  promotionMatchedVariants,
  promotionPreviewMatches,
  promotionOffersForProduct,
  promotionPause,
  promotionResume,
  promotionTranslate,
  promotionUnarchive,
  promotionUnschedule,
  promotionUpdate,
  promotionValidatePredicate,
  voucherActivate,
  voucherArchive,
  voucherCodeAdd,
  voucherCodeBulkDeactivate,
  voucherCodeBulkDelete,
  voucherCodeExport,
  voucherCodeGenerate,
  voucherCodeImport,
  voucherCodeList,
  voucherCodeUpdate,
  voucherCreate,
  voucherDelete,
  voucherDuplicate,
  voucherEnd,
  voucherGet,
  voucherIssuePersonalCode,
  voucherList,
  voucherPause,
  voucherRedemptionRelease,
  voucherRedemptions,
  voucherResume,
  voucherUnarchive,
  voucherUnschedule,
  voucherUpdate,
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
import { AUDIT_WRITER } from '../audit/ports.js';
import { catalogueCache, DISCOUNTS_REFRESH_JOB } from './catalogue-cache.js';
import {
  GIFT_CARDS_DELIVERY_JOB,
  GIFT_CARDS_EXPIRY_JOB,
  giftCardDeliveryJob,
  giftCardExpiryJob,
} from './gift-card-delivery.js';
import { GIFT_CARDS_ISSUE_JOB, giftCardPurchaseJob } from './gift-card-purchases.js';
import { catalogueHandlers } from './catalogue.handlers.js';
import { evaluateHandlers } from './evaluate.handlers.js';
import { giftCardHandlers } from './gift-card.handlers.js';
import { simulateHandlers } from './simulate.handlers.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveDiscountDependencies,
  type DiscountDependencies,
  type DiscountsModuleOptions,
} from './ports.js';
import { promotionHandlers } from './promotion.handlers.js';
import { redemptionHandlers } from './redemption.handlers.js';
import { DISCOUNTS_SWEEP_JOB, reservationSweeper } from './redemptions.js';
import { promotionScheduler } from './scheduler.js';
import { settingsHandlers } from './settings.js';
import { storeCreditHandlers } from './store-credit.handlers.js';
import { DISCOUNTS_STORE_CREDIT_JOB, storeCreditExpiry } from './store-credit.js';
import { codeBatchJob, DISCOUNTS_CODES_JOB, voucherCodeHandlers } from './voucher-code.handlers.js';
import { voucherHandlers } from './voucher.handlers.js';

const DISCOUNT_DEPENDENCIES = Symbol('DISCOUNT_DEPENDENCIES');
const DISCOUNT_OPTIONS = Symbol('DISCOUNT_OPTIONS');

/** The worker schedules this job every minute (apps/worker/src/jobs); the API runs it. */
export const DISCOUNTS_TICK_JOB = 'discounts.tick';

export type DiscountsModuleConfig = DiscountsModuleOptions & {
  /** The Redis connection of the scheduled jobs; without it the scheduler does not run. */
  jobsConnection?: Redis;
};

/**
 * Binds the discount operations of F13: settings (F13.1), promotions and predicates (F13.2, F13.3),
 * materialization, price caches and offers (F13.4), the engine (F13.5 – F13.8), vouchers and codes
 * (F13.9), code validation and redemptions (F13.10), gift cards (F13.12), store credit (F13.14).
 */
@Module({})
export class DiscountsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger(DiscountsModule.name);
  #running: RunningJobs[] = [];

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(DISCOUNT_DEPENDENCIES) private readonly deps: DiscountDependencies,
    @Inject(DISCOUNT_OPTIONS) private readonly config: DiscountsModuleConfig,
  ) {}

  static forRoot(options: DiscountsModuleConfig = {}): DynamicModule {
    const deps = resolveDiscountDependencies(options);
    return {
      module: DiscountsModule,
      providers: [
        { provide: DISCOUNT_DEPENDENCIES, useValue: deps },
        { provide: DISCOUNT_OPTIONS, useValue: options },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onApplicationBootstrap(): void {
    const connection = this.config.jobsConnection;
    if (!connection) return;
    const scheduler = promotionScheduler();
    const cache = catalogueCache(this.deps);
    const batches = codeBatchJob(this.deps);
    const sweeper = reservationSweeper();
    const storeCredit = storeCreditExpiry(() => this.deps.now());
    const purchases = this.giftCardPurchases();
    const delivery = this.giftCardDelivery();
    const expiry = this.giftCardExpiry();
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    this.#running = [
      startJobProcessor(
        DISCOUNTS_TICK_JOB,
        async () => {
          await scheduler.tick();
        },
        { connection, onError },
      ),
      // F13.4 §8.12.2 – §8.12.3: materialization and the promotion price cache.
      startJobProcessor(
        DISCOUNTS_REFRESH_JOB,
        async () => {
          await cache.tick();
        },
        { connection, onError },
      ),
      // F13.9 §8.9: voucher code generation and import batches.
      startJobProcessor(
        DISCOUNTS_CODES_JOB,
        async () => {
          await batches.tick();
        },
        { connection, onError },
      ),
      // F13.10 §7.3: expired reservations become released.
      startJobProcessor(
        DISCOUNTS_SWEEP_JOB,
        async () => {
          await sweeper.tick();
        },
        { connection, onError },
      ),
      // F13.13 §8.11.5: cards bought by paid (or fulfilled) orders.
      startJobProcessor(
        GIFT_CARDS_ISSUE_JOB,
        async () => {
          await purchases.tick();
        },
        { connection, onError },
      ),
      // F13.13 §7.5: scheduled and waiting gift card deliveries (emailed through F19).
      startJobProcessor(
        GIFT_CARDS_DELIVERY_JOB,
        async () => {
          await delivery.tick(this.deps.now());
        },
        { connection, onError },
      ),
      // F13.13 §7.4, §8.12.1: gift cards past their expiry and expiry reminders.
      startJobProcessor(
        GIFT_CARDS_EXPIRY_JOB,
        async () => {
          await expiry.tick(this.deps.now());
        },
        { connection, onError },
      ),
      // F13.14 §8.15: store credit lots past their expiry.
      startJobProcessor(
        DISCOUNTS_STORE_CREDIT_JOB,
        async () => {
          await storeCredit.tick();
        },
        { connection, onError },
      ),
    ];
  }

  /** F13.13 §8.11.5: the `gift_cards.issue` job over this module's handlers. */
  giftCardPurchases() {
    return giftCardPurchaseJob(this.handlers, giftCardHandlers(this.deps));
  }

  /** F13.13 §7.5: the `gift_cards.delivery` job. */
  giftCardDelivery() {
    return giftCardDeliveryJob({ keys: this.deps.giftCardKeys, mailer: this.deps.giftCardMailer });
  }

  /** F13.13 §7.4, §10.1: the `gift_cards.expiry` job (expiry and `gift_card.expiring`). */
  giftCardExpiry() {
    return giftCardExpiryJob();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.#running.map((running) => running.stop()));
  }

  onModuleInit(): void {
    const s = settingsHandlers(this.deps);
    const p = promotionHandlers(this.deps);
    this.handlers.implement(discountSettingsGet, s.get);
    this.handlers.implement(discountSettingsUpdate, s.update);
    this.handlers.implement(promotionCreate, p.create);
    this.handlers.implement(promotionUpdate, p.update);
    this.handlers.implement(promotionGet, p.get);
    this.handlers.implement(promotionList, p.list);
    this.handlers.implement(promotionDelete, p.delete);
    this.handlers.implement(promotionActivate, p.activate);
    this.handlers.implement(promotionUnschedule, p.unschedule);
    this.handlers.implement(promotionPause, p.pause);
    this.handlers.implement(promotionResume, p.resume);
    this.handlers.implement(promotionEnd, p.end);
    this.handlers.implement(promotionArchive, p.archive);
    this.handlers.implement(promotionUnarchive, p.unarchive);
    this.handlers.implement(promotionDuplicate, p.duplicate);
    this.handlers.implement(promotionBulkPause, p.bulkPause);
    this.handlers.implement(promotionBulkEnd, p.bulkEnd);
    this.handlers.implement(promotionBulkArchive, p.bulkArchive);
    this.handlers.implement(promotionBulkDelete, p.bulkDelete);
    this.handlers.implement(promotionTranslate, p.translate);
    this.handlers.implement(promotionValidatePredicate, p.validatePredicate);
    const c = catalogueHandlers(this.deps);
    this.handlers.implement(promotionMatchedVariants, c.matchedVariants);
    this.handlers.implement(promotionPreviewMatches, c.previewMatches);
    this.handlers.implement(promotionOffersForProduct, c.offersForProduct);
    this.handlers.implement(discountEvaluate, evaluateHandlers(this.deps).evaluate);
    // F13.11 simulator.
    const sim = simulateHandlers(this.deps);
    this.handlers.implement(discountSimulate, sim.simulate);
    this.handlers.implement(discountSimulateCheckout, sim.simulateCheckout);
    this.handlers.implement(discountExplainCheckout, sim.explainCheckout);
    const v = voucherHandlers(this.deps);
    this.handlers.implement(voucherCreate, v.create);
    this.handlers.implement(voucherUpdate, v.update);
    this.handlers.implement(voucherGet, v.get);
    this.handlers.implement(voucherList, v.list);
    this.handlers.implement(voucherDelete, v.delete);
    this.handlers.implement(voucherActivate, v.activate);
    this.handlers.implement(voucherUnschedule, v.unschedule);
    this.handlers.implement(voucherPause, v.pause);
    this.handlers.implement(voucherResume, v.resume);
    this.handlers.implement(voucherEnd, v.end);
    this.handlers.implement(voucherArchive, v.archive);
    this.handlers.implement(voucherUnarchive, v.unarchive);
    this.handlers.implement(voucherDuplicate, v.duplicate);
    this.handlers.implement(voucherIssuePersonalCode, v.issuePersonalCode);
    const k = voucherCodeHandlers(this.deps);
    this.handlers.implement(voucherCodeList, k.list);
    this.handlers.implement(voucherCodeAdd, k.add);
    this.handlers.implement(voucherCodeGenerate, k.generate);
    this.handlers.implement(voucherCodeImport, k.import);
    this.handlers.implement(voucherCodeExport, k.export);
    this.handlers.implement(voucherCodeUpdate, k.update);
    this.handlers.implement(voucherCodeBulkDeactivate, k.bulkDeactivate);
    this.handlers.implement(voucherCodeBulkDelete, k.bulkDelete);
    this.handlers.implement(discountCodeBatchGet, k.batchGet);
    this.handlers.implement(discountCodeBatchList, k.batchList);
    this.handlers.implement(discountCodeBatchCancel, k.batchCancel);
    const r = redemptionHandlers(this.deps);
    this.handlers.implement(discountValidateCode, r.validateCode);
    this.handlers.implement(voucherRedemptions, r.list);
    this.handlers.implement(voucherRedemptionRelease, r.release);
    const g = giftCardHandlers(this.deps);
    this.handlers.implement(giftCardList, g.list);
    this.handlers.implement(giftCardGet, g.get);
    this.handlers.implement(giftCardFindByCode, g.findByCode);
    this.handlers.implement(giftCardCreate, g.create);
    this.handlers.implement(giftCardBulkCreate, g.bulkCreate);
    this.handlers.implement(giftCardUpdate, g.update);
    this.handlers.implement(giftCardActivate, g.activate);
    this.handlers.implement(giftCardDeactivate, g.deactivate);
    this.handlers.implement(giftCardBulkActivate, g.bulkActivate);
    this.handlers.implement(giftCardBulkDeactivate, g.bulkDeactivate);
    this.handlers.implement(giftCardAdjustBalance, g.adjustBalance);
    this.handlers.implement(giftCardRevealCode, g.revealCode);
    this.handlers.implement(giftCardResetPin, g.resetPin);
    this.handlers.implement(giftCardAddNote, g.addNote);
    this.handlers.implement(giftCardEvents, g.events);
    this.handlers.implement(giftCardDelete, g.delete);
    this.handlers.implement(giftCardBulkDelete, g.bulkDelete);
    this.handlers.implement(giftCardTagList, g.tags);
    this.handlers.implement(giftCardCurrencies, g.currencies);
    this.handlers.implement(giftCardLiabilityReport, g.liability);
    this.handlers.implement(giftCardResend, g.resend);
    this.handlers.implement(giftCardExport, g.export);
    this.handlers.implement(storefrontGiftCardCheckBalance, g.checkBalance);
    const sc = storeCreditHandlers(this.deps);
    this.handlers.implement(storeCreditAccountList, sc.list);
    this.handlers.implement(storeCreditAccountGet, sc.get);
    this.handlers.implement(storeCreditTransactionList, sc.transactions);
    this.handlers.implement(storeCreditCredit, sc.credit);
    this.handlers.implement(storeCreditAccountAdjust, sc.adjust);
    this.handlers.implement(storeCreditAccountFreeze, sc.freeze);
    this.handlers.implement(storeCreditAccountUnfreeze, sc.unfreeze);
    this.handlers.implement(storeCreditAccountClose, sc.close);
    this.handlers.implement(storeCreditConvertGiftCard, sc.convertGiftCard);
    this.handlers.implement(storeCreditLiabilityReport, sc.liability);
    this.handlers.implement(storefrontCustomerStoreCredit, sc.mine);
  }
}
