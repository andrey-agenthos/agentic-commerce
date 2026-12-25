import {
  storefrontLoyaltyClaimSocial,
  storefrontLoyaltyEnroll,
  storefrontLoyaltyLedger,
  storefrontLoyaltyMe,
  storefrontLoyaltyOptOut,
  storefrontLoyaltyProgram,
  loyaltyEarnRuleCreate,
  loyaltyEarnRuleDelete,
  loyaltyEarnRulePreview,
  loyaltyEarnRuleGet,
  loyaltyEarnRuleList,
  loyaltyEarnRuleUpdate,
  loyaltyLedgerList,
  loyaltyLotList,
  loyaltyMemberRecalculate,
  loyaltyPointsAdjust,
  loyaltyPointsAdjustBulk,
  loyaltyMemberEnroll,
  loyaltyMemberGet,
  loyaltyMemberList,
  loyaltyMemberOptOut,
  loyaltyMemberReactivate,
  loyaltyMemberSuspend,
  loyaltyProgramActivate,
  loyaltyProgramArchive,
  loyaltyProgramChannelDelete,
  loyaltyProgramChannelUpsert,
  loyaltyProgramCreate,
  loyaltyProgramGet,
  loyaltyProgramPause,
  loyaltyProgramResume,
  loyaltyProgramUpdate,
  loyaltyMemberSetTier,
  loyaltyMemberTierHistory,
  loyaltyTierArchive,
  loyaltyTierCreate,
  loyaltyTierGet,
  loyaltyTierList,
  loyaltyTierReevaluate,
  loyaltyTierUpdate,
  loyaltyRewardList,
  loyaltyRewardGet,
  loyaltyRewardCreate,
  loyaltyRewardUpdate,
  loyaltyRewardArchive,
  loyaltyRewardReorder,
  loyaltyRedemptionList,
  loyaltyRedemptionGet,
  loyaltyRedemptionCreateForMember,
  loyaltyRedemptionCancel,
  loyaltyRedemptionMarkFulfilled,
  storefrontLoyaltyEarlyAccess,
  storefrontLoyaltyRewards,
  storefrontLoyaltyRedeem,
  storefrontLoyaltyRedemptions,
  referralProgramGet,
  referralProgramCreate,
  referralProgramUpdate,
  referralProgramActivate,
  referralProgramPause,
  referralList,
  referralGet,
  referralApprove,
  referralReject,
  referralCodeList,
  referralCodeRegenerate,
  referralCodeDisable,
  referralCodeSetVanity,
  referralCreateManual,
  storefrontReferralInviteSend,
  storefrontReferralMe,
  storefrontReferralValidateCode,
  storefrontReferralTrackClick,
  storefrontReferralApplyCode,
  loyaltyReportLiability,
  loyaltyReportBreakdown,
  loyaltyReportTierDistribution,
  loyaltyReportOverview,
  loyaltyReportRules,
  loyaltyProgramSimulate,
  loyaltySetupFromTemplate,
  loyaltyMemberExplainBalance,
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
import { OperationHandlers } from '../gateway/handlers.js';
import { LOYALTY_POINTS_JOB, loyaltyPointsTick } from './jobs.js';
import { earnRuleHandlers } from './earn-rules.js';
import { loyaltyHandlers } from './loyalty.handlers.js';
import { referralHandlers } from './referrals.js';
import { reportHandlers } from './reports.js';
import { compositeHandlers } from './composites.js';
import { storefrontEarlyAccess } from './early-access.js';
import { rewardHandlers } from './rewards.js';
import { tierHandlers } from './tiers.js';
import {
  resolveLoyaltyDependencies,
  type LoyaltyDependencies,
  type LoyaltyModuleOptions,
} from './ports.js';
import { CHECKOUT_LOYALTY } from '../checkout/ports.js';
import { SIGNUP_REFERRALS } from '../customers/ports.js';
import { LoyaltyCheckoutService } from './checkout-points.js';

const LOYALTY_DEPENDENCIES = Symbol('LOYALTY_DEPENDENCIES');

/** F20.1–F20.14: the loyalty program, tiers, rewards and redemptions, referrals, reports, MCP composites, its channels, members, points ledger and points job. */
@Module({})
export class LoyaltyModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger('LoyaltyModule');
  #points: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(LOYALTY_DEPENDENCIES) private readonly deps: LoyaltyDependencies,
  ) {}

  static forRoot(options: LoyaltyModuleOptions = {}): DynamicModule {
    return {
      module: LoyaltyModule,
      providers: [
        { provide: LOYALTY_DEPENDENCIES, useValue: resolveLoyaltyDependencies(options) },
        // F20.9: F15 binds its points-at-checkout port to this at start-up.
        {
          provide: CHECKOUT_LOYALTY,
          inject: [LOYALTY_DEPENDENCIES],
          useFactory: (deps: LoyaltyDependencies) => new LoyaltyCheckoutService(deps),
        },
        // F20.11: F14 binds its referral code at registration to this at start-up.
        {
          provide: SIGNUP_REFERRALS,
          inject: [OperationHandlers, LOYALTY_DEPENDENCIES],
          useFactory: (handlers: OperationHandlers, deps: LoyaltyDependencies) =>
            referralHandlers(deps, handlers).signup,
        },
      ],
    };
  }

  onModuleInit(): void {
    const h = loyaltyHandlers(this.deps, this.handlers);
    this.handlers.implement(loyaltyProgramGet, h.programGet);
    this.handlers.implement(loyaltyProgramCreate, h.programCreate);
    this.handlers.implement(loyaltyProgramUpdate, h.programUpdate);
    this.handlers.implement(loyaltyProgramActivate, h.programActivate);
    this.handlers.implement(loyaltyProgramPause, h.programPause);
    this.handlers.implement(loyaltyProgramResume, h.programResume);
    this.handlers.implement(loyaltyProgramArchive, h.programArchive);
    this.handlers.implement(loyaltyProgramChannelUpsert, h.channelUpsert);
    this.handlers.implement(loyaltyProgramChannelDelete, h.channelDelete);
    this.handlers.implement(loyaltyMemberList, h.memberList);
    this.handlers.implement(loyaltyMemberGet, h.memberGet);
    this.handlers.implement(loyaltyMemberEnroll, h.memberEnroll);
    this.handlers.implement(loyaltyMemberSuspend, h.memberSuspend);
    this.handlers.implement(loyaltyMemberReactivate, h.memberReactivate);
    this.handlers.implement(loyaltyMemberOptOut, h.memberOptOut);
    this.handlers.implement(loyaltyPointsAdjust, h.pointsAdjust);
    this.handlers.implement(loyaltyPointsAdjustBulk, h.pointsAdjustBulk);
    this.handlers.implement(loyaltyLedgerList, h.ledgerList);
    const rules = earnRuleHandlers(this.deps, this.handlers);
    this.handlers.implement(loyaltyEarnRuleList, rules.ruleList);
    this.handlers.implement(loyaltyEarnRuleGet, rules.ruleGet);
    this.handlers.implement(loyaltyEarnRuleCreate, rules.ruleCreate);
    this.handlers.implement(loyaltyEarnRuleUpdate, rules.ruleUpdate);
    this.handlers.implement(loyaltyEarnRuleDelete, rules.ruleDelete);
    this.handlers.implement(loyaltyEarnRulePreview, rules.rulePreview);
    const tiers = tierHandlers(this.deps, this.handlers);
    this.handlers.implement(loyaltyTierList, tiers.tierList);
    this.handlers.implement(loyaltyTierGet, tiers.tierGet);
    this.handlers.implement(loyaltyTierCreate, tiers.tierCreate);
    this.handlers.implement(loyaltyTierUpdate, tiers.tierUpdate);
    this.handlers.implement(loyaltyTierArchive, tiers.tierArchive);
    this.handlers.implement(loyaltyTierReevaluate, tiers.tierReevaluate);
    this.handlers.implement(loyaltyMemberTierHistory, tiers.tierHistory);
    this.handlers.implement(loyaltyMemberSetTier, h.memberSetTier);
    this.handlers.implement(loyaltyLotList, h.lotList);
    this.handlers.implement(loyaltyMemberRecalculate, h.memberRecalculate);
    const rewards = rewardHandlers(this.deps, this.handlers);
    this.handlers.implement(loyaltyRewardList, rewards.rewardList);
    this.handlers.implement(loyaltyRewardGet, rewards.rewardGet);
    this.handlers.implement(loyaltyRewardCreate, rewards.rewardCreate);
    this.handlers.implement(loyaltyRewardUpdate, rewards.rewardUpdate);
    this.handlers.implement(loyaltyRewardArchive, rewards.rewardArchive);
    this.handlers.implement(loyaltyRewardReorder, rewards.rewardReorder);
    this.handlers.implement(loyaltyRedemptionList, rewards.redemptionList);
    this.handlers.implement(loyaltyRedemptionGet, rewards.redemptionGet);
    this.handlers.implement(loyaltyRedemptionCreateForMember, rewards.redemptionCreateForMember);
    this.handlers.implement(loyaltyRedemptionCancel, rewards.redemptionCancel);
    this.handlers.implement(loyaltyRedemptionMarkFulfilled, rewards.redemptionMarkFulfilled);
    this.handlers.implement(
      storefrontLoyaltyEarlyAccess,
      storefrontEarlyAccess(this.deps.channels),
    );
    this.handlers.implement(storefrontLoyaltyRewards, rewards.storefrontRewards);
    this.handlers.implement(storefrontLoyaltyRedeem, rewards.storefrontRedeem);
    this.handlers.implement(storefrontLoyaltyRedemptions, rewards.storefrontRedemptions);
    const referrals = referralHandlers(this.deps, this.handlers);
    this.handlers.implement(referralProgramGet, referrals.programGet);
    this.handlers.implement(referralProgramCreate, referrals.programCreate);
    this.handlers.implement(referralProgramUpdate, referrals.programUpdate);
    this.handlers.implement(referralProgramActivate, referrals.programActivate);
    this.handlers.implement(referralProgramPause, referrals.programPause);
    this.handlers.implement(referralList, referrals.referralList);
    this.handlers.implement(referralGet, referrals.referralGet);
    this.handlers.implement(referralApprove, referrals.referralApprove);
    this.handlers.implement(referralReject, referrals.referralReject);
    this.handlers.implement(referralCodeList, referrals.codeList);
    this.handlers.implement(referralCodeRegenerate, referrals.codeRegenerate);
    this.handlers.implement(referralCodeDisable, referrals.codeDisable);
    this.handlers.implement(referralCodeSetVanity, referrals.codeSetVanity);
    this.handlers.implement(referralCreateManual, referrals.createManual);
    this.handlers.implement(storefrontReferralInviteSend, referrals.storefrontInviteSend);
    this.handlers.implement(storefrontReferralMe, referrals.storefrontMe);
    this.handlers.implement(storefrontReferralValidateCode, referrals.storefrontValidateCode);
    this.handlers.implement(storefrontReferralTrackClick, referrals.storefrontTrackClick);
    this.handlers.implement(storefrontReferralApplyCode, referrals.storefrontApplyCode);
    const reports = reportHandlers(this.deps);
    this.handlers.implement(loyaltyReportLiability, reports.liability);
    this.handlers.implement(loyaltyReportBreakdown, reports.breakdown);
    this.handlers.implement(loyaltyReportTierDistribution, reports.tierDistribution);
    this.handlers.implement(loyaltyReportOverview, reports.overview);
    this.handlers.implement(loyaltyReportRules, reports.rules);
    // F20.14: MCP composites.
    const composites = compositeHandlers(this.handlers);
    this.handlers.implement(loyaltyProgramSimulate, composites.simulate);
    this.handlers.implement(loyaltySetupFromTemplate, composites.setupFromTemplate);
    this.handlers.implement(loyaltyMemberExplainBalance, composites.explainBalance);
    this.handlers.implement(storefrontLoyaltyProgram, h.storefrontProgram);
    this.handlers.implement(storefrontLoyaltyMe, h.storefrontMe);
    this.handlers.implement(storefrontLoyaltyEnroll, h.storefrontEnroll);
    this.handlers.implement(storefrontLoyaltyClaimSocial, h.storefrontClaimSocial);
    this.handlers.implement(storefrontLoyaltyOptOut, h.storefrontOptOut);
    this.handlers.implement(storefrontLoyaltyLedger, h.storefrontLedger);
  }

  onApplicationBootstrap(): void {
    const connection = this.deps.jobsConnection;
    if (!connection) return;
    // F20.2 §8.6: release, expiry and expiry warnings of points.
    this.#points = startJobProcessor(
      LOYALTY_POINTS_JOB,
      () => loyaltyPointsTick(new Date(), this.handlers, this.deps),
      {
        connection,
        onError: (error: unknown) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#points?.stop();
  }
}
