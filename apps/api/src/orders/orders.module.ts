import {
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
  orderVoid,
  orderDeleteNote,
  orderGet,
  orderList,
  orderNumberSequenceGet,
  orderTimeline,
  orderUpdateMeta,
  orderUpdateNote,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OperationHandlers } from '../gateway/handlers.js';
import { OfflinePayments } from '../payments/offline.js';
import { OrderPaymentService } from '../payments/order-payments.js';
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
import { settingsHandlers } from './settings.js';

const ORDER_DEPENDENCIES = Symbol('ORDER_DEPENDENCIES');

/** Binds the order operations of F18: read & general, notes, metadata, settings (F18.1), payment (F18.3), confirmation and cancellation (F18.5), fulfillment (F18.6), refunds (F18.9). */
@Module({})
export class OrdersModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(ORDER_DEPENDENCIES) private readonly deps: OrderDependencies,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  static forRoot(options: OrdersModuleOptions = {}): DynamicModule {
    return {
      module: OrdersModule,
      providers: [{ provide: ORDER_DEPENDENCIES, useValue: resolveOrderDependencies(options) }],
    };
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
    this.handlers.implement(orderConfirm, c.confirm);
    this.handlers.implement(orderCancel, c.cancel);
    this.handlers.implement(orderCancelLines, c.cancelLines);
    const r = refundHandlers(this.deps);
    this.handlers.implement(orderRefundCalculate, r.calculate);
    this.handlers.implement(orderRefundCreate, r.create);
    this.handlers.implement(orderRefundUpdate, r.update);
    this.handlers.implement(orderRefundExecute, r.execute);
    this.handlers.implement(orderRefundRetry, r.retry);
    this.handlers.implement(orderRefundCancel, r.cancel);
    this.handlers.implement(orderRefundRecordManual, r.recordManual);
    this.handlers.implement(channelOrderSettingsGet, s.get);
    this.handlers.implement(channelOrderSettingsUpdate, s.update);
  }
}
