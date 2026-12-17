import {
  checkoutAddressFromAccount,
  checkoutBillingAddressUpdate,
  checkoutCustomerAttach,
  checkoutCustomerDetach,
  checkoutShippingAddressUpdate,
  checkoutEmailUpdate,
  checkoutGet,
  checkoutLinesAdd,
  checkoutLinesDelete,
  checkoutLinesUpdate,
  checkoutPromoCodeAdd,
  checkoutPromoCodeRemove,
  checkoutStoreCreditSet,
  checkoutDeliveryClear,
  checkoutDeliveryOptions,
  checkoutSetDelivery,
  checkoutTouch,
  storefrontCheckoutComplete,
  storefrontCheckoutCreate,
  storefrontCheckoutGet,
  storefrontCheckoutMetadataUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OperationHandlers } from '../gateway/handlers.js';
import { CheckoutPaymentService } from '../payments/checkout-payments.js';
import { checkoutHandlers, pipelineOf } from './handlers.js';
import {
  LateBoundCheckoutPayments,
  resolveCheckoutDependencies,
  type CheckoutDependencies,
  type CheckoutModuleOptions,
} from './ports.js';

const CHECKOUT_DEPENDENCIES = Symbol('CHECKOUT_DEPENDENCIES');
const CHECKOUT_PAYMENT_BRIDGE = Symbol('CHECKOUT_PAYMENT_BRIDGE');

/** Binds the cart & checkout operations of F15. */
@Module({})
export class CheckoutModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CHECKOUT_DEPENDENCIES) private readonly deps: CheckoutDependencies,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(CHECKOUT_PAYMENT_BRIDGE)
    private readonly paymentBridge: CheckoutModuleOptions['paymentBridge'] | null,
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
    return {
      module: CheckoutModule,
      providers: [
        { provide: CHECKOUT_DEPENDENCIES, useValue: resolveCheckoutDependencies(options) },
        { provide: CHECKOUT_PAYMENT_BRIDGE, useValue: options.paymentBridge ?? null },
      ],
    };
  }

  onModuleInit(): void {
    this.bindPayments();
    this.paymentBridge?.bind(this.deps, pipelineOf(this.deps));
    const h = checkoutHandlers(this.deps);
    this.handlers.implement(storefrontCheckoutCreate, h.create);
    this.handlers.implement(storefrontCheckoutGet, h.get);
    this.handlers.implement(checkoutTouch, h.touch);
    this.handlers.implement(checkoutLinesAdd, h.linesAdd);
    this.handlers.implement(checkoutLinesUpdate, h.linesUpdate);
    this.handlers.implement(checkoutLinesDelete, h.linesDelete);
    this.handlers.implement(checkoutEmailUpdate, h.emailUpdate);
    this.handlers.implement(storefrontCheckoutMetadataUpdate, h.metadataUpdate);
    this.handlers.implement(checkoutShippingAddressUpdate, h.shippingAddressUpdate);
    this.handlers.implement(checkoutBillingAddressUpdate, h.billingAddressUpdate);
    this.handlers.implement(checkoutAddressFromAccount, h.addressFromAccount);
    this.handlers.implement(checkoutCustomerAttach, h.customerAttach);
    this.handlers.implement(checkoutCustomerDetach, h.customerDetach);
    this.handlers.implement(checkoutPromoCodeAdd, h.promoCodeAdd);
    this.handlers.implement(checkoutPromoCodeRemove, h.promoCodeRemove);
    this.handlers.implement(checkoutStoreCreditSet, h.storeCreditSet);
    this.handlers.implement(checkoutDeliveryOptions, h.deliveryOptions);
    this.handlers.implement(checkoutSetDelivery, h.setDelivery);
    this.handlers.implement(checkoutDeliveryClear, h.deliveryClear);
    this.handlers.implement(storefrontCheckoutComplete, h.complete);
    this.handlers.implement(checkoutGet, h.adminGet);
  }
}
