import { permissionList, roleGet, roleList } from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AllowAllEntitlements, ENTITLEMENTS, type Entitlements } from '../entitlements/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { roleHandlers } from './roles.handlers.js';

export type RolesModuleOptions = { entitlements?: Entitlements };

/** Binds `permission.list`, `role.list` and `role.get` (F02.3). */
@Module({})
export class RolesModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
  ) {}

  static forRoot(options: RolesModuleOptions = {}): DynamicModule {
    return {
      module: RolesModule,
      providers: [
        { provide: ENTITLEMENTS, useValue: options.entitlements ?? new AllowAllEntitlements() },
      ],
    };
  }

  onModuleInit(): void {
    const h = roleHandlers({ entitlements: this.entitlements });
    this.handlers.implement(permissionList, h.permissionList);
    this.handlers.implement(roleList, h.roleList);
    this.handlers.implement(roleGet, h.roleGet);
  }
}
