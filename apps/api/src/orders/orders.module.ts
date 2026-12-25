import {
  returnReasonList,
  returnReasonCreate,
  returnReasonUpdate,
  returnReasonDelete,
  returnReasonTranslate,
  returnUpdateLines,
  returnPreviewResolution,
  returnList,
  returnGet,
  returnEligibility,
  returnCreate,
  returnApprove,
  returnReject,
  returnMarkInTransit,
  returnReceive,
  returnComplete,
  returnCancel,
  storefrontReturnCancelMine,
  storefrontReturnEligibilityMine,
  storefrontReturnGetLabel,
  storefrontReturnGetMine,
  storefrontReturnListMine,
  storefrontReturnRequestMine,
  orderAnonymize,
  orderCreate,
  orderImport,
  orderReassignCustomer,
  orderReissue,
  orderEditBegin,
  orderEditCommit,
  orderEditDeliveryOptions,
  orderEditDiscard,
  orderEditGet,
  orderEditPreview,
  orderEditStage,
  draftOrderApplyVoucher,
  draftOrderBulkDelete,
  draftOrderCalculate,
  draftOrderComplete,
  draftOrderCreate,
  draftOrderDelete,
  draftOrderDeliveryOptions,
  draftOrderGet,
  draftOrderLineRemove,
  draftOrderLinesAdd,
  draftOrderLineUpdate,
  draftOrderList,
  draftOrderRefreshPrices,
  draftOrderRemoveManualDiscount,
  draftOrderRemoveVoucher,
  draftOrderSendInvoice,
  draftOrderSetDelivery,
  draftOrderSetManualDiscount,
  draftOrderUpdate,
  fulfillmentApprove,
  fulfillmentCancel,
  fulfillmentConfirmPacked,
  fulfillmentMarkDelivered,
  fulfillmentMarkReadyForPickup,
  fulfillmentMarkShipped,
  fulfillmentSetTracking,
  orderFulfill,
  channelOrderSettingsGet,
  channelOrderSettingsUpdate,
  orderAddNote,
  orderCancel,
  orderCancelLines,
  orderConfirm,
  orderCapture,
  orderMarkAsPaid,
  orderRefundCalculate,
  orderRefundCancel,
  orderRefundCreate,
  orderRefundExecute,
  orderRefundRecordManual,
  orderRefundRetry,
  orderRefundUpdate,
  orderReactivate,
  orderPlaceHold,
  orderReleaseHold,
  orderVoid,
  orderDeleteNote,
  orderGet,
  orderCancelMine,
  orderGetByToken,
  orderGetMine,
  orderList,
  orderNumberSequenceGet,
  orderTimeline,
  orderUpdateMeta,
  orderUpdateNote,
  orderInvoiceCreateCreditNote,
  orderInvoiceDownload,
  orderInvoiceDownloadMine,
  orderInvoiceGet,
  orderInvoiceList,
  orderInvoiceRequest,
  orderInvoiceRetry,
  orderInvoiceSend,
  orderInvoiceUpdate,
  orderInvoiceUpload,
  orderInvoiceVoid,
} from '@commerce/contracts';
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
import type { Redis } from 'ioredis';
import { ModuleRef } from '@nestjs/core';
import { SERVER_MESSAGES } from '../i18n/i18n.module.js';
import type { ServerMessages } from '../i18n/server-messages.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { OfflinePayments } from '../payments/offline.js';
import { OrderPaymentService } from '../payments/order-payments.js';
import { storefrontOrderHandlers } from './storefront.handlers.js';
import { cancelHandlers } from './cancel.js';
import { fulfillmentHandlers } from './fulfillments.js';
import { orderHandlers } from './order.handlers.js';
import { paymentHandlers } from './payment.handlers.js';
import {
  LateBoundOrderPayments,
  LateBoundOrderRefunds,
  resolveOrderDependencies,
  type OrderDependencies,
  type OrdersModuleOptions,
} from './ports.js';
import { refundHandlers, RefundService } from './refunds.js';
import { draftHandlers } from './draft.handlers.js';
import { editHandlers } from './edit.handlers.js';
import { importHandlers } from './import.handlers.js';
import { privacyHandlers } from './privacy.handlers.js';
import { invoiceHandlers } from './invoice.handlers.js';
import { ORDERS_INVOICES_JOB, invoiceJob } from './invoice-job.js';
import { ORDERS_RISK_JOB, riskService } from './risk.js';
import { returnHandlers } from './returns.js';
import { storefrontReturnHandlers } from './return-storefront.handlers.js';
import { ORDERS_AUTO_FULFILL_JOB, autoFulfillment } from './auto-fulfill.js';
import { settingsHandlers } from './settings.js';
import { ORDERS_RETURN_DEADLINES_JOB, returnDeadlines } from './return-deadlines.js';
import { ORDERS_UNPAID_JOB, unpaidOrders } from './unpaid.js';

const ORDER_DEPENDENCIES = Symbol('ORDER_DEPENDENCIES');
const ORDER_JOBS = Symbol('ORDER_JOBS');

/** Binds the order operations of F18: read & general, notes, metadata, settings (F18.1), payment (F18.3), confirmation and cancellation (F18.5), fulfillment (F18.6), refunds (F18.9), unpaid orders (F18.14), risk and holds (F18.15). */
@Module({})
export class OrdersModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger(OrdersModule.name);
  #unpaid: RunningJobs | undefined;
  #returnDeadlines: RunningJobs | undefined;
  #invoices: RunningJobs | undefined;
  #risk: RunningJobs | undefined;
  #autoFulfill: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(ORDER_DEPENDENCIES) private readonly deps: OrderDependencies,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(ORDER_JOBS) private readonly jobs: { connection: Redis | undefined },
    @Optional() @Inject(SERVER_MESSAGES) private readonly messages?: ServerMessages,
  ) {}

  static forRoot(options: OrdersModuleOptions = {}): DynamicModule {
    const { jobsConnection, ...deps } = options;
    return {
      module: OrdersModule,
      providers: [
        { provide: ORDER_DEPENDENCIES, useValue: resolveOrderDependencies(deps) },
        { provide: ORDER_JOBS, useValue: { connection: jobsConnection } },
      ],
    };
  }

  /** F18.14 §8.14: the worker's `orders.unpaid` tick (reminders, expiry, drafts, cleanup). */
  onApplicationBootstrap(): void {
    const connection = this.jobs.connection;
    if (!connection) return;
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    const unpaid = unpaidOrders(this.deps);
    this.#unpaid = startJobProcessor(
      ORDERS_UNPAID_JOB,
      async () => {
        await unpaid.tick();
      },
      { connection, onError },
    );
    // F18.11 §7.3: approved returns the customer has not sent back.
    const deadlines = returnDeadlines(this.deps);
    this.#returnDeadlines = startJobProcessor(
      ORDERS_RETURN_DEADLINES_JOB,
      async () => {
        await deadlines.tick();
      },
      { connection, onError },
    );
    // F18.13 §8.16: PDFs, invoice apps and retries.
    const invoices = invoiceJob(this.deps, this.handlers, this.messages);
    this.#invoices = startJobProcessor(
      ORDERS_INVOICES_JOB,
      async () => {
        await invoices.tick();
      },
      { connection, onError },
    );
    // F18.15 §8.15: risk assessment of new orders.
    const risk = riskService(this.deps);
    this.#risk = startJobProcessor(
      ORDERS_RISK_JOB,
      async () => {
        await risk.tick();
      },
      { connection, onError },
    );
    // F18.7 §8.10: automatic fulfillment of paid digital and service lines.
    const auto = autoFulfillment(this.deps);
    this.#autoFulfill = startJobProcessor(
      ORDERS_AUTO_FULFILL_JOB,
      async () => {
        await auto.tick();
      },
      { connection, onError },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#unpaid?.stop();
    await this.#returnDeadlines?.stop();
    await this.#invoices?.stop();
    await this.#risk?.stop();
    await this.#autoFulfill?.stop();
  }

  /** Binds the F16 port to the payments module's services when it is loaded (F18.3, F16.6). */
  private bindPayments(): void {
    const payments = this.deps.payments;
    if (!(payments instanceof LateBoundOrderPayments) || payments.bound) return;
    try {
      payments.bind(
        this.moduleRef.get(OrderPaymentService, { strict: false }),
        this.moduleRef.get(OfflinePayments, { strict: false }),
      );
    } catch {
      // No payments module (narrow test apps): orders see no transactions.
    }
  }

  onModuleInit(): void {
    this.bindPayments();
    if (this.deps.refunds instanceof LateBoundOrderRefunds) {
      this.deps.refunds.bind(new RefundService(this.deps));
    }
    const o = orderHandlers(this.deps);
    const s = settingsHandlers(this.deps);
    this.handlers.implement(orderList, o.list);
    this.handlers.implement(orderGet, o.get);
    this.handlers.implement(orderTimeline, o.timeline);
    this.handlers.implement(orderAddNote, o.addNote);
    this.handlers.implement(orderUpdateNote, o.updateNote);
    this.handlers.implement(orderDeleteNote, o.deleteNote);
    this.handlers.implement(orderUpdateMeta, o.updateMeta);
    this.handlers.implement(orderNumberSequenceGet, o.sequenceGet);
    const p = paymentHandlers(this.deps);
    this.handlers.implement(orderCapture, p.capture);
    this.handlers.implement(orderVoid, p.void);
    this.handlers.implement(orderMarkAsPaid, p.markAsPaid);
    const f = fulfillmentHandlers(this.deps);
    this.handlers.implement(orderFulfill, f.fulfill);
    this.handlers.implement(fulfillmentApprove, f.approve);
    this.handlers.implement(fulfillmentConfirmPacked, f.confirmPacked);
    this.handlers.implement(fulfillmentSetTracking, f.setTracking);
    this.handlers.implement(fulfillmentMarkShipped, f.markShipped);
    this.handlers.implement(fulfillmentMarkReadyForPickup, f.markReadyForPickup);
    this.handlers.implement(fulfillmentMarkDelivered, f.markDelivered);
    this.handlers.implement(fulfillmentCancel, f.cancel);
    const c = cancelHandlers(this.deps, f.cancelPending);
    const sf = storefrontOrderHandlers(this.deps, c.cancelWhole, this.handlers);
    this.handlers.implement(orderGetMine, sf.getMine);
    this.handlers.implement(orderGetByToken, sf.getByToken);
    this.handlers.implement(orderCancelMine, sf.cancelMine);
    this.handlers.implement(orderInvoiceDownloadMine, sf.invoiceDownload);
    this.handlers.implement(orderConfirm, c.confirm);
    this.handlers.implement(orderCancel, c.cancel);
    this.handlers.implement(orderCancelLines, c.cancelLines);
    this.handlers.implement(orderReactivate, unpaidOrders(this.deps).reactivate);
    const h = riskService(this.deps).handlers;
    this.handlers.implement(orderPlaceHold, h.placeHold);
    this.handlers.implement(orderReleaseHold, h.releaseHold);
    // F18.11 returns.
    const rt = returnHandlers(this.deps);
    this.handlers.implement(returnReasonList, rt.reasonList);
    this.handlers.implement(returnReasonCreate, rt.reasonCreate);
    this.handlers.implement(returnReasonUpdate, rt.reasonUpdate);
    this.handlers.implement(returnReasonDelete, rt.reasonDelete);
    this.handlers.implement(returnReasonTranslate, rt.reasonTranslate);
    this.handlers.implement(returnUpdateLines, rt.updateLines);
    this.handlers.implement(returnPreviewResolution, rt.preview);
    this.handlers.implement(returnList, rt.list);
    this.handlers.implement(returnGet, rt.get);
    this.handlers.implement(returnEligibility, rt.eligibility);
    this.handlers.implement(returnCreate, rt.create);
    this.handlers.implement(returnApprove, rt.approve);
    this.handlers.implement(returnReject, rt.reject);
    this.handlers.implement(returnMarkInTransit, rt.markInTransit);
    this.handlers.implement(returnReceive, rt.receive);
    this.handlers.implement(returnComplete, rt.complete);
    this.handlers.implement(returnCancel, rt.cancel);
    const sr = storefrontReturnHandlers(this.deps, this.handlers);
    this.handlers.implement(storefrontReturnEligibilityMine, sr.eligibilityMine);
    this.handlers.implement(storefrontReturnRequestMine, sr.requestMine);
    this.handlers.implement(storefrontReturnListMine, sr.listMine);
    this.handlers.implement(storefrontReturnGetMine, sr.getMine);
    this.handlers.implement(storefrontReturnCancelMine, sr.returnCancelMine);
    this.handlers.implement(storefrontReturnGetLabel, sr.getLabel);
    const r = refundHandlers(this.deps);
    this.handlers.implement(orderRefundCalculate, r.calculate);
    this.handlers.implement(orderRefundCreate, r.create);
    this.handlers.implement(orderRefundUpdate, r.update);
    this.handlers.implement(orderRefundExecute, r.execute);
    this.handlers.implement(orderRefundRetry, r.retry);
    this.handlers.implement(orderRefundCancel, r.cancel);
    this.handlers.implement(orderRefundRecordManual, r.recordManual);
    const iv = invoiceHandlers(this.deps, this.handlers, this.messages);
    this.handlers.implement(draftOrderSendInvoice, iv.sendDraftInvoice);
    this.handlers.implement(orderInvoiceList, iv.list);
    this.handlers.implement(orderInvoiceGet, iv.get);
    this.handlers.implement(orderInvoiceRequest, iv.request);
    this.handlers.implement(orderInvoiceCreateCreditNote, iv.createCreditNote);
    this.handlers.implement(orderInvoiceUpload, iv.upload);
    this.handlers.implement(orderInvoiceUpdate, iv.update);
    this.handlers.implement(orderInvoiceRetry, iv.retry);
    this.handlers.implement(orderInvoiceSend, iv.send);
    this.handlers.implement(orderInvoiceVoid, iv.void);
    this.handlers.implement(orderInvoiceDownload, iv.download);
    const dr = draftHandlers(this.deps);
    this.handlers.implement(draftOrderList, dr.list);
    this.handlers.implement(draftOrderGet, dr.get);
    this.handlers.implement(draftOrderCreate, dr.create);
    this.handlers.implement(draftOrderUpdate, dr.update);
    this.handlers.implement(draftOrderLinesAdd, dr.linesAdd);
    this.handlers.implement(draftOrderLineUpdate, dr.lineUpdate);
    this.handlers.implement(draftOrderLineRemove, dr.lineRemove);
    this.handlers.implement(draftOrderApplyVoucher, dr.applyVoucher);
    this.handlers.implement(draftOrderRemoveVoucher, dr.removeVoucher);
    this.handlers.implement(draftOrderSetManualDiscount, dr.setManualDiscount);
    this.handlers.implement(draftOrderRemoveManualDiscount, dr.removeManualDiscount);
    this.handlers.implement(draftOrderDeliveryOptions, dr.deliveryOptions);
    this.handlers.implement(draftOrderSetDelivery, dr.setDelivery);
    this.handlers.implement(draftOrderRefreshPrices, dr.refreshPrices);
    this.handlers.implement(draftOrderCalculate, dr.calculate);
    this.handlers.implement(draftOrderComplete, dr.complete);
    this.handlers.implement(draftOrderDelete, dr.delete);
    this.handlers.implement(draftOrderBulkDelete, dr.bulkDelete);
    this.handlers.implement(orderCreate, dr.orderCreate);
    this.handlers.implement(orderReissue, dr.orderReissue);
    this.handlers.implement(orderImport, importHandlers(this.deps).import);
    const ed = editHandlers(this.deps);
    this.handlers.implement(orderEditBegin, ed.begin);
    this.handlers.implement(orderEditGet, ed.get);
    this.handlers.implement(orderEditStage, ed.stage);
    this.handlers.implement(orderEditPreview, ed.preview);
    this.handlers.implement(orderEditCommit, ed.commit);
    this.handlers.implement(orderEditDeliveryOptions, ed.deliveryOptions);
    this.handlers.implement(orderEditDiscard, ed.discard);
    const pv = privacyHandlers(this.deps);
    this.handlers.implement(orderReassignCustomer, pv.reassignCustomer);
    this.handlers.implement(orderAnonymize, pv.anonymize);
    this.handlers.implement(channelOrderSettingsGet, s.get);
    this.handlers.implement(channelOrderSettingsUpdate, s.update);
  }
}
