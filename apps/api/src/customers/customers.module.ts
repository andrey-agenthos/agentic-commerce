import {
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
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { addressHandlers } from './address.handlers.js';
import { customerHandlers } from './customer.handlers.js';
import { noteHandlers } from './note.handlers.js';
import {
  resolveCustomerDependencies,
  type CustomerDependencies,
  type CustomersModuleOptions,
} from './ports.js';

const CUSTOMER_DEPENDENCIES = Symbol('CUSTOMER_DEPENDENCIES');

/** Binds the `customer.*` operations of F14.1: customers, addresses and notes. */
@Module({})
export class CustomersModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CUSTOMER_DEPENDENCIES) private readonly deps: CustomerDependencies,
  ) {}

  static forRoot(options: CustomersModuleOptions = {}): DynamicModule {
    const deps = resolveCustomerDependencies(options);
    return {
      module: CustomersModule,
      providers: [
        { provide: CUSTOMER_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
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
  }
}
