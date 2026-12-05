import {
  storeSettingsGet,
  storeSettingsPreviewNumber,
  storeSettingsUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { defaultDependencies, type StoreSettingsDependencies } from './ports.js';
import { storeSettingsHandlers } from './store-settings.handlers.js';

const STORE_SETTINGS_DEPENDENCIES = Symbol('STORE_SETTINGS_DEPENDENCIES');

/** Binds the `store_settings.*` operations (F05.2). Later slices pass their ports to `forRoot`. */
@Module({})
export class StoreSettingsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(STORE_SETTINGS_DEPENDENCIES) private readonly deps: StoreSettingsDependencies,
  ) {}

  static forRoot(deps: Partial<StoreSettingsDependencies> = {}): DynamicModule {
    return {
      module: StoreSettingsModule,
      providers: [
        { provide: STORE_SETTINGS_DEPENDENCIES, useValue: { ...defaultDependencies(), ...deps } },
      ],
    };
  }

  onModuleInit(): void {
    const h = storeSettingsHandlers(this.deps);
    this.handlers.implement(storeSettingsGet, h.get);
    this.handlers.implement(storeSettingsUpdate, h.update);
    this.handlers.implement(storeSettingsPreviewNumber, h.previewNumber);
  }
}
