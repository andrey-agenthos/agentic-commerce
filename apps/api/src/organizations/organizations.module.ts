import {
  organizationCreate,
  organizationGet,
  organizationListMine,
  organizationUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import type { AccessResolver } from '../access/resolver.js';
import { DatabaseRoles } from '../roles/system-roles.js';
import { organizationHandlers } from './organizations.handlers.js';
import {
  ORGANIZATION_OPTIONS,
  ORGANIZATION_ROLES,
  type OrganizationOptions,
  type OrganizationRoles,
} from './ports.js';

export type OrganizationsModuleOptions = OrganizationOptions & {
  access?: AccessResolver;
  roles?: OrganizationRoles;
  audit?: AuditWriter;
};

const ORGANIZATION_ACCESS = Symbol('ORGANIZATION_ACCESS');

/** Binds the `organization.*` operations (F02.2). */
@Module({})
export class OrganizationsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(ORGANIZATION_ROLES) private readonly roles: OrganizationRoles,
    @Inject(AUDIT_WRITER) private readonly audit: AuditWriter,
    @Inject(ORGANIZATION_OPTIONS) private readonly options: OrganizationOptions,
    @Inject(ORGANIZATION_ACCESS) private readonly access: AccessResolver | undefined,
  ) {}

  static forRoot(options: OrganizationsModuleOptions = {}): DynamicModule {
    const { roles, audit, access, ...rest } = options;
    return {
      module: OrganizationsModule,
      providers: [
        { provide: ORGANIZATION_ROLES, useValue: roles ?? new DatabaseRoles() },
        { provide: AUDIT_WRITER, useValue: audit ?? new DatabaseAuditWriter() },
        { provide: ORGANIZATION_OPTIONS, useValue: rest },
        { provide: ORGANIZATION_ACCESS, useValue: access },
      ],
    };
  }

  onModuleInit(): void {
    const h = organizationHandlers({
      roles: this.roles,
      audit: this.audit,
      options: this.options,
      access: this.access,
    });
    this.handlers.implement(organizationListMine, h.listMine);
    this.handlers.implement(organizationCreate, h.create);
    this.handlers.implement(organizationGet, h.get);
    this.handlers.implement(organizationUpdate, h.update);
  }
}
