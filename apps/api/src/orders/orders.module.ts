import {
  channelOrderSettingsGet,
  channelOrderSettingsUpdate,
  orderAddNote,
  orderDeleteNote,
  orderGet,
  orderList,
  orderNumberSequenceGet,
  orderTimeline,
  orderUpdateMeta,
  orderUpdateNote,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { orderHandlers } from './order.handlers.js';
import {
  resolveOrderDependencies,
  type OrderDependencies,
  type OrdersModuleOptions,
} from './ports.js';
import { settingsHandlers } from './settings.js';

const ORDER_DEPENDENCIES = Symbol('ORDER_DEPENDENCIES');

/** Binds the order operations of F18: read & general, notes, metadata, settings (F18.1). */
@Module({})
export class OrdersModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(ORDER_DEPENDENCIES) private readonly deps: OrderDependencies,
  ) {}

  static forRoot(options: OrdersModuleOptions = {}): DynamicModule {
    return {
      module: OrdersModule,
      providers: [{ provide: ORDER_DEPENDENCIES, useValue: resolveOrderDependencies(options) }],
    };
  }

  onModuleInit(): void {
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
    this.handlers.implement(channelOrderSettingsGet, s.get);
    this.handlers.implement(channelOrderSettingsUpdate, s.update);
  }
}
