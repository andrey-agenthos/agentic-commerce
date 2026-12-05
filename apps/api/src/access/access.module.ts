import { accessCheck, accessExplain, accessMyPermissions } from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { accessHandlers } from './access.handlers.js';
import type { AccessResolver } from './resolver.js';

export const ACCESS_RESOLVER = Symbol('ACCESS_RESOLVER');

/** Binds `access.my_permissions`, `access.check` and `access.explain` (F02.4). */
@Module({})
export class AccessModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(ACCESS_RESOLVER) private readonly resolver: AccessResolver,
  ) {}

  static forRoot(resolver: AccessResolver): DynamicModule {
    return { module: AccessModule, providers: [{ provide: ACCESS_RESOLVER, useValue: resolver }] };
  }

  onModuleInit(): void {
    const h = accessHandlers(this.resolver);
    this.handlers.implement(accessMyPermissions, h.myPermissions);
    this.handlers.implement(accessCheck, h.check);
    this.handlers.implement(accessExplain, h.explain);
  }
}
