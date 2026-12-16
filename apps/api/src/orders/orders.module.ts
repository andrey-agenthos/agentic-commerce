import {
  channelOrderSettingsGet,
  channelOrderSettingsUpdate,
  orderAddNote,
  orderCapture,
  orderMarkAsPaid,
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
import { OrderPaymentService } from '../payments/order-payments.js';
import { orderHandlers } from './order.handlers.js';
import { paymentHandlers } from './payment.handlers.js';
import {
  LateBoundOrderPayments,
  resolveOrderDependencies,
  type OrderDependencies,
  type OrdersModuleOptions,
} from './ports.js';
import { settingsHandlers } from './settings.js';

const ORDER_DEPENDENCIES = Symbol('ORDER_DEPENDENCIES');

/** Binds the order operations of F18: read & general, notes, metadata, settings (F18.1), payment (F18.3). */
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

  /** Binds the F16 port to the payments module's service when it is loaded (F18.3). */
  private bindPayments(): void {
    const payments = this.deps.payments;
    if (!(payments instanceof LateBoundOrderPayments) || payments.bound) return;
    try {
      payments.bind(this.moduleRef.get(OrderPaymentService, { strict: false }));
    } catch {
      // No payments module (narrow test apps): orders see no transactions.
    }
  }

  onModuleInit(): void {
    this.bindPayments();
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
    this.handlers.implement(channelOrderSettingsGet, s.get);
    this.handlers.implement(channelOrderSettingsUpdate, s.update);
  }
}
