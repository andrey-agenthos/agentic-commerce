import {
  bundleAvailability,
  bundleChoiceGroupCreate,
  bundleChoiceGroupDelete,
  bundleChoiceGroupUpdate,
  bundleGet,
  storefrontBundleGet,
  storefrontBundlePrice,
  bundleListContaining,
  bundlePricePreview,
  bundleSetComponents,
  bundleUpdateDefinition,
  copurchaseRun,
  copurchaseStats,
  merchandisingBundleOfferPartners,
  merchandisingBundleOfferPreview,
  merchandisingCreateBundleOfferFromRelations,
  merchandisingJobCancel,
  merchandisingJobGet,
  merchandisingJobList,
  placementCreate,
  placementDelete,
  placementExperimentPromoteWinner,
  placementExperimentStart,
  placementExperimentStop,
  placementGet,
  placementList,
  placementPreview,
  placementUpdate,
  recommendationsGet,
  recommendationsGetBatch,
  relationApprove,
  relationBulkCreate,
  relationCreate,
  relationDelete,
  merchandisingHealth,
  relationEvidence,
  relationGet,
  relationList,
  relationListForProduct,
  relationReject,
  relationReorder,
  relationReviewStats,
  relationRuleActivate,
  relationRuleCreate,
  relationRuleDelete,
  relationRuleGet,
  relationRuleList,
  relationRulePause,
  relationRulePreview,
  relationRuleRun,
  relationRuleUpdate,
  relationUnreject,
  relationUpdate,
  merchandisingSettingsGet,
  merchandisingSettingsUpdate,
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
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveMerchandisingDependencies,
  type MerchandisingDependencies,
  type MerchandisingModuleOptions,
} from './ports.js';
import { bundleOfferHandlers } from './bundle-offer.handlers.js';
import { BUNDLE_PRICES_JOB, bundlePricesTick, type SyncBundlePrices } from './bundle-price-sync.js';
import { bundleHandlers } from './bundle.handlers.js';
import { healthHandlers } from './health.handlers.js';
import { miningHandlers } from './mining.handlers.js';
import { COPURCHASE_JOB, copurchaseTick } from './mining.js';
import { recommendHandlers } from './recommend.js';
import { relationHandlers } from './relation.handlers.js';
import { ruleHandlers } from './rule.handlers.js';
import { MERCHANDISING_RULES_JOB, merchandisingRulesTick } from './rule-runs.js';
import { placementHandlers } from './placement.handlers.js';
import { settingsHandlers } from './settings.handlers.js';

const MERCHANDISING_DEPENDENCIES = Symbol('MERCHANDISING_DEPENDENCIES');

/**
 * F11 relations (F11.2), relation rules and their job (F11.4), the recommendation read path
 * (F11.7: `recommendations.get/get_batch`, `placement.preview`), placements and their A/B experiments (F11.8), bundles (F11.13) and co-purchase / co-view mining (F11.6) with its job.
 */
@Module({})
export class MerchandisingModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger('MerchandisingModule');
  #rules: RunningJobs | undefined;
  #copurchase: RunningJobs | undefined;
  #bundlePrices: RunningJobs | undefined;
  #syncBundlePrices: SyncBundlePrices | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(MERCHANDISING_DEPENDENCIES) private readonly deps: MerchandisingDependencies,
  ) {}

  static forRoot(options: MerchandisingModuleOptions = {}): DynamicModule {
    const deps = resolveMerchandisingDependencies(options);
    return {
      module: MerchandisingModule,
      providers: [
        { provide: MERCHANDISING_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    const r = relationHandlers(this.deps);
    this.handlers.implement(relationList, r.list);
    this.handlers.implement(relationGet, r.get);
    this.handlers.implement(relationListForProduct, r.listForProduct);
    this.handlers.implement(relationCreate, r.create);
    this.handlers.implement(relationBulkCreate, r.bulkCreate);
    this.handlers.implement(relationUpdate, r.update);
    this.handlers.implement(relationReorder, r.reorder);
    this.handlers.implement(relationDelete, r.delete);
    this.handlers.implement(relationApprove, r.approve);
    this.handlers.implement(relationReject, r.reject);
    this.handlers.implement(relationUnreject, r.unreject);
    this.handlers.implement(relationReviewStats, r.reviewStats);
    const rules = ruleHandlers(this.deps);
    this.handlers.implement(relationRuleList, rules.list);
    this.handlers.implement(relationRuleGet, rules.get);
    this.handlers.implement(relationRuleCreate, rules.create);
    this.handlers.implement(relationRuleUpdate, rules.update);
    this.handlers.implement(relationRuleDelete, rules.delete);
    this.handlers.implement(relationRuleActivate, rules.activate);
    this.handlers.implement(relationRulePause, rules.pause);
    this.handlers.implement(relationRulePreview, rules.preview);
    this.handlers.implement(relationRuleRun, rules.run);
    this.handlers.implement(merchandisingJobList, rules.jobList);
    this.handlers.implement(merchandisingJobGet, rules.jobGet);
    this.handlers.implement(merchandisingJobCancel, rules.jobCancel);
    const settings = settingsHandlers(this.deps);
    this.handlers.implement(merchandisingSettingsGet, settings.get);
    this.handlers.implement(merchandisingSettingsUpdate, settings.update);
    this.handlers.implement(merchandisingHealth, healthHandlers(this.deps).get);
    const mining = miningHandlers(this.deps);
    this.handlers.implement(copurchaseRun, mining.run);
    this.handlers.implement(copurchaseStats, mining.stats);
    this.handlers.implement(relationEvidence, mining.evidence);
    const recommend = recommendHandlers(this.handlers, this.deps);
    this.handlers.implement(recommendationsGet, recommend.get);
    this.handlers.implement(recommendationsGetBatch, recommend.getBatch);
    this.handlers.implement(placementPreview, recommend.preview);
    const offers = bundleOfferHandlers(this.handlers, this.deps);
    this.handlers.implement(merchandisingBundleOfferPartners, offers.partners);
    this.handlers.implement(merchandisingBundleOfferPreview, offers.preview);
    this.handlers.implement(
      merchandisingCreateBundleOfferFromRelations,
      offers.createFromRelations,
    );
    const placements = placementHandlers(this.deps);
    this.handlers.implement(placementList, placements.list);
    this.handlers.implement(placementGet, placements.get);
    this.handlers.implement(placementCreate, placements.create);
    this.handlers.implement(placementUpdate, placements.update);
    this.handlers.implement(placementDelete, placements.delete);
    this.handlers.implement(placementExperimentStart, placements.experimentStart);
    this.handlers.implement(placementExperimentStop, placements.experimentStop);
    this.handlers.implement(placementExperimentPromoteWinner, placements.experimentPromoteWinner);
    const b = bundleHandlers(this.handlers, this.deps);
    this.#syncBundlePrices = b.syncManagedPrices;
    this.handlers.implement(bundleGet, b.get);
    this.handlers.implement(storefrontBundleGet, b.storefrontGet);
    this.handlers.implement(storefrontBundlePrice, b.storefrontPrice);
    this.handlers.implement(bundleUpdateDefinition, b.updateDefinition);
    this.handlers.implement(bundleSetComponents, b.setComponents);
    this.handlers.implement(bundleChoiceGroupCreate, b.createGroup);
    this.handlers.implement(bundleChoiceGroupUpdate, b.updateGroup);
    this.handlers.implement(bundleChoiceGroupDelete, b.deleteGroup);
    this.handlers.implement(bundlePricePreview, b.pricePreview);
    this.handlers.implement(bundleAvailability, b.availability);
    this.handlers.implement(bundleListContaining, b.listContaining);
  }

  onApplicationBootstrap(): void {
    const connection = this.deps.jobsConnection;
    if (!connection) return;
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    // F11.4 §8.3.2: queued rule runs (activation, changes, products) and the nightly full runs.
    this.#rules = startJobProcessor(
      MERCHANDISING_RULES_JOB,
      () => merchandisingRulesTick(this.deps),
      { connection, onError },
    );
    // F11.6 §8.13: queued and scheduled co-purchase mining runs.
    this.#copurchase = startJobProcessor(
      COPURCHASE_JOB,
      () => copurchaseTick(this.deps, new Date(), onError),
      { connection, onError },
    );
    // F11.14 §8.10.2: managed bundle prices after a component's price changed.
    const sync = this.#syncBundlePrices;
    if (sync) {
      this.#bundlePrices = startJobProcessor(
        BUNDLE_PRICES_JOB,
        () => bundlePricesTick(this.deps.products, sync, onError),
        { connection, onError },
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#rules?.stop();
    await this.#copurchase?.stop();
    await this.#bundlePrices?.stop();
  }
}
