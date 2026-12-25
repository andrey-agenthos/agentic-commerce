import {
  customerGdprExportDownload,
  customerGdprExportGet,
  customerGdprExportRequest,
  gdprRequestCancel,
  gdprRequestCreate,
  gdprRequestDownloadUrl,
  gdprRequestGet,
  gdprRequestList,
  gdprRequestReject,
  gdprRequestRetry,
  customerAccountSettingsGet,
  customerAccountSettingsUpdate,
  customerConfirmAccount,
  customerConfirmEmailManually,
  customerEmailChangeConfirm,
  customerEmailChangeRequest,
  customerPasswordChange,
  customerPasswordResetConfirm,
  customerPasswordResetRequest,
  customerPasswordSet,
  customerRegister,
  customerResendConfirmation,
  customerSendConfirmation,
  customerSendPasswordReset,
  customerSendSetPassword,
  customerSessionsList,
  customerSessionsRevoke,
  customerTokenCreate,
  storefrontWishlistCreate,
  storefrontWishlistCreateAnonymous,
  storefrontWishlistDelete,
  storefrontWishlistGet,
  storefrontWishlistGetShared,
  storefrontWishlistItemAdd,
  storefrontWishlistItemRemove,
  storefrontWishlistItemUpdate,
  storefrontWishlistList,
  storefrontWishlistRotateShareToken,
  storefrontWishlistUpdate,
  wishlistGet,
  wishlistList,
  customerTokenRevoke,
  customerTokenVerify,
  customerUnlock,
  customerStatsRecompute,
  customerGroupAddMembers,
  customerDeletionConfirm,
  customerDeletionRequest,
  customerMe,
  customerMeUpdate,
  customerOrdersList,
  storefrontCustomerAddressCreate,
  storefrontCustomerAddressDelete,
  storefrontCustomerAddressList,
  storefrontCustomerAddressSetDefault,
  storefrontCustomerAddressUpdate,
  storefrontCustomerSessionRevoke,
  storefrontCustomerSessionsList,
  customerGroupArchive,
  customerGroupCreate,
  customerGroupDelete,
  customerGroupGet,
  customerGroupList,
  customerGroupMembers,
  customerGroupPreviewRules,
  customerGroupRecompute,
  customerGroupRemoveMembers,
  customerGroupUnarchive,
  customerGroupUpdate,
  customerAddressCreate,
  customerAddressDelete,
  customerAddressList,
  customerAddressSetDefault,
  customerAddressUpdate,
  customerBulkDelete,
  customerBulkSetStatus,
  customerBulkUpdate,
  customerCreate,
  customerDelete,
  customerDisable,
  customerEnable,
  customerGet,
  customerList,
  customerMetadataUpdate,
  customerNoteCreate,
  customerNoteDelete,
  customerNoteList,
  customerNoteUpdate,
  customerRestore,
  customerTimeline,
  customerUpdate,
  productRatingSummaryGet,
  productRatingSummaryRecompute,
  reviewBulkModerate,
  reviewCreate,
  reviewDelete,
  reviewGet,
  reviewGetSummary,
  reviewList,
  reviewListForProduct,
  reviewModerate,
  reviewReplyDelete,
  reviewReplyUpsert,
  reviewReport,
  reviewReportResolve,
  reviewReportsList,
  reviewSettingsGet,
  reviewSettingsPreviewAutoPublish,
  reviewSettingsUpdate,
  reviewSubmit,
  reviewTokenInfo,
  reviewUpdate,
  reviewVote,
  storefrontReviewDelete,
  storefrontReviewUpdate,
} from '@commerce/contracts';
import { reviewHandlers } from './review.handlers.js';
import { reviewSettingsHandlers } from './review-settings.js';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import {
  Inject,
  Logger,
  Module,
  Optional,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SERVER_MESSAGES } from '../i18n/i18n.module.js';
import type { ServerMessages } from '../i18n/server-messages.js';
import { gdprHandlers } from './privacy/gdpr.handlers.js';
import { PRIVACY_JOB, privacyJob } from './privacy/gdpr.job.js';
import { LateBoundMarketingOptIn, MarketingOptInService } from '../automations/marketing-opt-in.js';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { accountAdminHandlers } from './account-admin.handlers.js';
import { accountHandlers } from './account.handlers.js';
import { wishlistHandlers } from './wishlists.js';
import { accountSettingsHandlers } from './account-settings.js';
import { addressHandlers } from './address.handlers.js';
import { authHandlers } from './auth.handlers.js';
import { customerHandlers } from './customer.handlers.js';
import { groupHandlers } from './group.handlers.js';
import { GROUPS_JOB, groupsTick } from './groups.js';
import { REVIEW_REQUESTS_JOB, reviewRequestsTick } from './review-requests.js';
import { noteHandlers } from './note.handlers.js';
import {
  LateBoundSignupReferrals,
  resolveCustomerDependencies,
  SIGNUP_REFERRALS,
  type CustomerDependencies,
  type CustomersModuleOptions,
  type SignupReferrals,
} from './ports.js';
import { customerTokenValidator } from './shopper-sessions.js';
import { RFM_JOB, rfmTick, statsHandlers } from './stats.js';

const CUSTOMER_DEPENDENCIES = Symbol('CUSTOMER_DEPENDENCIES');
const CUSTOMER_OPTIONS = Symbol('CUSTOMER_OPTIONS');

/**
 * Binds the `customer.*` operations of F14.1 (customers, addresses, notes) and F14.3 (storefront
 * authentication, account settings, staff sign-in actions), F14.6 (stats), F14.7 (groups), and the
 * `X-Customer-Token` validator.
 */
@Module({})
export class CustomersModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger('CustomersModule');
  #rfm: RunningJobs | undefined;
  #groups: RunningJobs | undefined;
  #reviewRequests: RunningJobs | undefined;
  #privacy: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CUSTOMER_DEPENDENCIES) private readonly deps: CustomerDependencies,
    @Inject(CUSTOMER_OPTIONS) private readonly options: CustomersModuleOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    // Absent only in test applications without I18nModule: texts then stay English.
    @Optional() @Inject(SERVER_MESSAGES) private readonly messages?: ServerMessages,
  ) {}

  static forRoot(options: CustomersModuleOptions = {}): DynamicModule {
    const deps = resolveCustomerDependencies(options);
    return {
      module: CustomersModule,
      providers: [
        { provide: CUSTOMER_DEPENDENCIES, useValue: deps },
        { provide: CUSTOMER_OPTIONS, useValue: options },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    if (this.deps.marketingOptIn instanceof LateBoundMarketingOptIn) {
      try {
        this.deps.marketingOptIn.bind(this.moduleRef.get(MarketingOptInService, { strict: false }));
      } catch {
        // No automations module (narrow test apps): the box records nothing.
      }
    }
    if (this.deps.signupReferrals instanceof LateBoundSignupReferrals) {
      try {
        this.deps.signupReferrals.bind(
          this.moduleRef.get<SignupReferrals>(SIGNUP_REFERRALS, { strict: false }),
        );
      } catch {
        // No loyalty module (narrow test apps): referral codes are not used.
      }
    }
    const c = customerHandlers(this.deps);
    const a = addressHandlers(this.deps);
    const n = noteHandlers(this.deps);
    this.handlers.implement(customerCreate, c.create);
    this.handlers.implement(customerUpdate, c.update);
    this.handlers.implement(customerGet, c.get);
    this.handlers.implement(customerList, c.list);
    this.handlers.implement(customerBulkUpdate, c.bulkUpdate);
    this.handlers.implement(customerDisable, c.disable);
    this.handlers.implement(customerEnable, c.enable);
    this.handlers.implement(customerBulkSetStatus, c.bulkSetStatus);
    this.handlers.implement(customerDelete, c.delete);
    this.handlers.implement(customerBulkDelete, c.bulkDelete);
    this.handlers.implement(customerRestore, c.restore);
    this.handlers.implement(customerMetadataUpdate, c.metadataUpdate);
    this.handlers.implement(customerTimeline, c.timeline);
    this.handlers.implement(customerAddressList, a.list);
    this.handlers.implement(customerAddressCreate, a.create);
    this.handlers.implement(customerAddressUpdate, a.update);
    this.handlers.implement(customerAddressDelete, a.delete);
    this.handlers.implement(customerAddressSetDefault, a.setDefault);
    this.handlers.implement(customerNoteList, n.list);
    this.handlers.implement(customerNoteCreate, n.create);
    this.handlers.implement(customerNoteUpdate, n.update);
    this.handlers.implement(customerNoteDelete, n.delete);

    const auth = authHandlers(this.deps);
    this.handlers.implement(customerRegister, auth.register);
    this.handlers.implement(customerConfirmAccount, auth.confirmAccount);
    this.handlers.implement(customerResendConfirmation, auth.resendConfirmation);
    this.handlers.implement(customerTokenCreate, auth.tokenCreate);
    this.handlers.implement(customerTokenVerify, auth.tokenVerify);
    this.handlers.implement(customerTokenRevoke, auth.tokenRevoke);
    this.handlers.implement(customerPasswordResetRequest, auth.passwordResetRequest);
    this.handlers.implement(customerPasswordResetConfirm, auth.passwordResetConfirm);
    this.handlers.implement(customerPasswordSet, auth.passwordSet);
    this.handlers.implement(customerPasswordChange, auth.passwordChange);
    this.handlers.implement(customerEmailChangeRequest, auth.emailChangeRequest);
    this.handlers.implement(customerEmailChangeConfirm, auth.emailChangeConfirm);
    const settings = accountSettingsHandlers(this.deps);
    this.handlers.implement(customerAccountSettingsGet, settings.get);
    this.handlers.implement(customerAccountSettingsUpdate, settings.update);
    const staff = accountAdminHandlers(this.deps);
    this.handlers.implement(customerSendPasswordReset, staff.sendPasswordReset);
    this.handlers.implement(customerSendSetPassword, staff.sendSetPassword);
    this.handlers.implement(customerSendConfirmation, staff.sendConfirmation);
    this.handlers.implement(customerConfirmEmailManually, staff.confirmEmailManually);
    this.handlers.implement(customerSessionsList, staff.sessionsList);
    this.handlers.implement(customerSessionsRevoke, staff.sessionsRevoke);
    this.handlers.implement(customerUnlock, staff.unlock);
    this.handlers.useCustomerTokens(customerTokenValidator(this.deps));
    this.handlers.implement(customerStatsRecompute, statsHandlers(this.deps).recompute);
    const w = wishlistHandlers(this.deps);
    this.handlers.implement(storefrontWishlistList, w.list);
    this.handlers.implement(storefrontWishlistGet, w.get);
    this.handlers.implement(storefrontWishlistCreate, w.create);
    this.handlers.implement(storefrontWishlistCreateAnonymous, w.createAnonymous);
    this.handlers.implement(storefrontWishlistUpdate, w.update);
    this.handlers.implement(storefrontWishlistDelete, w.remove);
    this.handlers.implement(storefrontWishlistItemAdd, w.itemAdd);
    this.handlers.implement(storefrontWishlistItemUpdate, w.itemUpdate);
    this.handlers.implement(storefrontWishlistItemRemove, w.itemRemove);
    this.handlers.implement(storefrontWishlistRotateShareToken, w.rotateShareToken);
    this.handlers.implement(storefrontWishlistGetShared, w.getShared);
    this.handlers.implement(wishlistList, w.adminList);
    this.handlers.implement(wishlistGet, w.adminGet);
    // F14.12 reviews.
    const r = reviewHandlers(this.deps);
    this.handlers.implement(reviewListForProduct, r.listForProduct);
    this.handlers.implement(reviewGetSummary, r.getSummary);
    this.handlers.implement(reviewSubmit, r.submit);
    this.handlers.implement(reviewTokenInfo, r.tokenInfo);
    this.handlers.implement(storefrontReviewUpdate, r.storefrontUpdate);
    this.handlers.implement(storefrontReviewDelete, r.storefrontDelete);
    this.handlers.implement(reviewVote, r.vote);
    this.handlers.implement(reviewReport, r.report);
    this.handlers.implement(reviewList, r.list);
    this.handlers.implement(reviewGet, r.get);
    this.handlers.implement(reviewCreate, r.create);
    this.handlers.implement(reviewUpdate, r.update);
    this.handlers.implement(reviewModerate, r.moderate);
    this.handlers.implement(reviewBulkModerate, r.bulkModerate);
    this.handlers.implement(reviewReplyUpsert, r.replyUpsert);
    this.handlers.implement(reviewReplyDelete, r.replyDelete);
    this.handlers.implement(reviewDelete, r.delete);
    this.handlers.implement(reviewReportsList, r.reportsList);
    this.handlers.implement(reviewReportResolve, r.reportResolve);
    this.handlers.implement(productRatingSummaryGet, r.summaryGet);
    this.handlers.implement(productRatingSummaryRecompute, r.summaryRecompute);
    const rs = reviewSettingsHandlers(this.deps);
    this.handlers.implement(reviewSettingsGet, rs.get);
    this.handlers.implement(reviewSettingsUpdate, rs.update);
    this.handlers.implement(reviewSettingsPreviewAutoPublish, rs.preview);
    const me = accountHandlers(this.deps);
    this.handlers.implement(customerMe, me.me);
    this.handlers.implement(customerMeUpdate, me.meUpdate);
    this.handlers.implement(storefrontCustomerAddressList, me.addressList);
    this.handlers.implement(storefrontCustomerAddressCreate, me.addressCreate);
    this.handlers.implement(storefrontCustomerAddressUpdate, me.addressUpdate);
    this.handlers.implement(storefrontCustomerAddressDelete, me.addressDelete);
    this.handlers.implement(storefrontCustomerAddressSetDefault, me.addressSetDefault);
    this.handlers.implement(customerOrdersList, me.ordersList);
    this.handlers.implement(storefrontCustomerSessionsList, me.sessionsList);
    this.handlers.implement(storefrontCustomerSessionRevoke, me.sessionRevoke);
    this.handlers.implement(customerDeletionRequest, me.deletionRequest);
    this.handlers.implement(customerDeletionConfirm, me.deletionConfirm);
    // F14.10 data requests.
    const p = gdprHandlers(this.deps, this.handlers);
    this.handlers.implement(gdprRequestList, p.list);
    this.handlers.implement(gdprRequestGet, p.get);
    this.handlers.implement(gdprRequestCreate, p.create);
    this.handlers.implement(gdprRequestCancel, p.cancel);
    this.handlers.implement(gdprRequestReject, p.reject);
    this.handlers.implement(gdprRequestRetry, p.retry);
    this.handlers.implement(gdprRequestDownloadUrl, p.downloadUrl);
    this.handlers.implement(customerGdprExportGet, p.exportGet);
    this.handlers.implement(customerGdprExportRequest, p.exportRequest);
    this.handlers.implement(customerGdprExportDownload, p.exportDownload);
    const g = groupHandlers(this.deps);
    this.handlers.implement(customerGroupList, g.list);
    this.handlers.implement(customerGroupGet, g.get);
    this.handlers.implement(customerGroupCreate, g.create);
    this.handlers.implement(customerGroupUpdate, g.update);
    this.handlers.implement(customerGroupArchive, g.archive);
    this.handlers.implement(customerGroupUnarchive, g.unarchive);
    this.handlers.implement(customerGroupDelete, g.delete);
    this.handlers.implement(customerGroupAddMembers, g.addMembers);
    this.handlers.implement(customerGroupRemoveMembers, g.removeMembers);
    this.handlers.implement(customerGroupMembers, g.members);
    this.handlers.implement(customerGroupPreviewRules, g.previewRules);
    this.handlers.implement(customerGroupRecompute, g.recompute);
  }

  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    if (!connection) return;
    // F14.6 §8.4: the nightly RFM scoring the worker schedules.
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    this.#rfm = startJobProcessor(RFM_JOB, () => rfmTick(this.deps.now), { connection, onError });
    // F14.7 §7.6: group recomputes and membership expiry.
    this.#groups = startJobProcessor(GROUPS_JOB, () => groupsTick(this.deps.now), {
      connection,
      onError,
    });
    // F14.14 §8.15: review requests that are due.
    this.#reviewRequests = startJobProcessor(REVIEW_REQUESTS_JOB, () => this.sendReviewRequests(), {
      connection,
      onError,
    });
    // F14.10 §7.4: data exports and erasures.
    this.#privacy = startJobProcessor(PRIVACY_JOB, () => this.runDataRequests(), {
      connection,
      onError,
    });
  }

  /** F14.10: one run of the privacy job (also called by tests). */
  runDataRequests(now?: Date): Promise<number> {
    return privacyJob(this.deps, this.handlers, this.messages).tick(now);
  }

  /** F14.14: one run of the review request job (also called by tests). */
  sendReviewRequests(): Promise<number> {
    return reviewRequestsTick(this.handlers, this.deps);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#rfm?.stop();
    await this.#groups?.stop();
    await this.#reviewRequests?.stop();
    await this.#privacy?.stop();
  }
}
