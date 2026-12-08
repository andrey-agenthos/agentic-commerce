import {
  extensionPointList,
  extensionPointRegistry,
  toExtensionPointView,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { SyncExtensionClient } from './client.js';

/** Injection token of the process's `SyncExtensionClient`, for owning modules that call extension points. */
export const SYNC_EXTENSIONS = Symbol('SYNC_EXTENSIONS');

/** The sync extension framework (F04.11): the client, global, and `extension_point.list`. */
@Module({})
export class ExtensionsModule implements OnModuleInit {
  constructor(@Inject(OperationHandlers) private readonly handlers: OperationHandlers) {}

  static forRoot(client: SyncExtensionClient): DynamicModule {
    return {
      module: ExtensionsModule,
      global: true,
      providers: [{ provide: SYNC_EXTENSIONS, useValue: client }],
      exports: [SYNC_EXTENSIONS],
    };
  }

  onModuleInit(): void {
    this.handlers.implement(extensionPointList, (input) => {
      const search = input.search?.toLowerCase();
      const items = extensionPointRegistry
        .list()
        .filter(
          (point) =>
            (input.owner_module === undefined || point.ownerModule === input.owner_module) &&
            (input.multiplicity === undefined || point.multiplicity === input.multiplicity) &&
            (search === undefined ||
              point.key.includes(search) ||
              point.description.toLowerCase().includes(search)),
        )
        .sort((a, b) => a.key.localeCompare(b.key))
        .map(toExtensionPointView);
      return Promise.resolve({ items });
    });
  }
}
