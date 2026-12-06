import { requireStepUp, requireStepUpApproval, type AuthRuntime } from '@commerce/auth';
import {
  ApiError,
  invitationAccept,
  invitationCreate,
  invitationDecline,
  invitationList,
  invitationPreview,
  invitationResend,
  invitationRevoke,
  invitationUpdate,
  memberAddAssignment,
  memberGet,
  memberLeave,
  memberList,
  memberReactivate,
  memberRemove,
  memberRemoveAssignment,
  memberResetMfa,
  memberSuspend,
  memberUpdateProfile,
  memberUpdateRoles,
  organizationAcceptOwnership,
  organizationCancelOwnershipTransfer,
  organizationGetOwnershipTransfer,
  organizationPreviewSecurityPolicy,
  organizationTransferOwnership,
  organizationUpdateSecurityPolicy,
  roleCreate,
  roleDelete,
  roleDuplicate,
  roleUpdate,
} from '@commerce/contracts';
import { afterCommit, currentScope } from '@commerce/db';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { AccessResolver } from '../access/resolver.js';
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { AllowAllEntitlements, ENTITLEMENTS, type Entitlements } from '../entitlements/ports.js';
import { CommittedFailure, OperationHandlers } from '../gateway/handlers.js';
import { invitationHandlers } from './invitations.handlers.js';
import { memberProvisioning, memberSweeper, resetMfaHandler } from './lifecycle.js';
import { memberHandlers } from './members.handlers.js';
import {
  DatabaseMfaAdmin,
  MEMBER_OPTIONS,
  NoSso,
  NoStepUp,
  type MemberOptions,
  type StepUp,
} from './ports.js';
import { roleMutationHandlers } from './roles.handlers.js';
import { securityHandlers } from './security.handlers.js';
import { dashboardUrl, type MemberDeps } from './support.js';

export type MembersModuleOptions = MemberOptions & {
  access: AccessResolver;
  entitlements?: Entitlements;
  audit?: AuditWriter;
};

const MEMBER_ACCESS = Symbol('MEMBER_ACCESS');

/** The name of the worker's schedule (`apps/worker/src/jobs/index.ts`). */
export const MEMBER_SWEEP_JOB = 'members.sweep';

/**
 * The F02 step-up (F01 §8.13): a dashboard session needs a recent, MFA-level authentication
 * (`requireStepUp`); a token-based client acting for a user needs a one-time approval the user gave
 * in the dashboard (BR-F01-52). API keys have no user and are not asked.
 */
export function sessionStepUp(auth: AuthRuntime): StepUp {
  return {
    async require(context) {
      const session = context.principal.session;
      if (session) {
        await requireStepUp(auth, session);
        return;
      }
      const actingFor = context.principal.actingAs;
      if (actingFor?.type !== 'user' || actingFor.id === null) return;
      try {
        await requireStepUpApproval(auth, {
          userId: actingFor.id,
          ip: context.request.ip,
          approvalToken: context.request.stepUpApproval,
          operation: context.operation,
          inputHash: context.inputHash,
          clientName: typeof context.via?.['client'] === 'string' ? context.via['client'] : null,
        });
      } catch (error) {
        // The pending approval row must outlive the refusal, or there is nothing to approve.
        if (error instanceof ApiError) throw new CommittedFailure(error);
        throw error;
      }
    },
  };
}

/** The dependencies the handlers, the sweeper and the provisioning service share. */
export function resolveMemberDeps(
  options: MemberOptions,
  access: AccessResolver,
  entitlements: Entitlements,
  audit: AuditWriter,
): MemberDeps {
  const mailer = options.mailer;
  return {
    audit,
    entitlements,
    access,
    stepUp: options.stepUp ?? new NoStepUp(),
    mfa: options.mfa ?? new DatabaseMfaAdmin(),
    sso: options.sso ?? new NoSso(),
    options,
    now: options.now ?? (() => new Date()),
    // Inside a request or job transaction the mail leaves after the commit, so a rollback never
    // leaves a mail about state that was not saved (TN-10); outside one it goes at once.
    send: async (message) => {
      if (!mailer) return;
      if (currentScope()) afterCommit(() => mailer.send(message));
      else await mailer.send(message);
    },
    dashboardUrl: (path) => dashboardUrl(options, path),
  };
}

/**
 * Binds `member.*`, `invitation.*`, `role.create|duplicate|update|delete`, the security policy and
 * the ownership transfer (F02.5–F02.9).
 */
@Module({})
export class MembersModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger('members');
  #sweeper: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(AUDIT_WRITER) private readonly audit: AuditWriter,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
    @Inject(MEMBER_OPTIONS) private readonly options: MemberOptions,
    @Inject(MEMBER_ACCESS) private readonly access: AccessResolver,
  ) {}

  static forRoot(options: MembersModuleOptions): DynamicModule {
    const { access, entitlements, audit, ...rest } = options;
    return {
      module: MembersModule,
      providers: [
        { provide: AUDIT_WRITER, useValue: audit ?? new DatabaseAuditWriter() },
        { provide: ENTITLEMENTS, useValue: entitlements ?? new AllowAllEntitlements() },
        { provide: MEMBER_OPTIONS, useValue: rest },
        { provide: MEMBER_ACCESS, useValue: access },
      ],
    };
  }

  /**
   * Processes the worker's hourly `members.sweep` tick (F02 §7.3): the worker only schedules it
   * (`apps/worker/src/jobs`); the work runs here because the mailer, the audit writer and the
   * access cache of this process are what it needs.
   */
  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    if (!connection) return;
    const deps = resolveMemberDeps(this.options, this.access, this.entitlements, this.audit);
    const sweeper = memberSweeper(deps);
    this.#sweeper = startJobProcessor(MEMBER_SWEEP_JOB, () => sweeper.tick(), {
      connection,
      onError: (error) => {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#sweeper?.stop();
  }

  onModuleInit(): void {
    const deps = resolveMemberDeps(this.options, this.access, this.entitlements, this.audit);
    const m = memberHandlers(deps);
    this.handlers.implement(memberList, m.list);
    this.handlers.implement(memberGet, m.get);
    this.handlers.implement(memberUpdateRoles, m.updateRoles);
    this.handlers.implement(memberAddAssignment, m.addAssignment);
    this.handlers.implement(memberRemoveAssignment, m.removeAssignment);
    this.handlers.implement(memberSuspend, m.suspend);
    this.handlers.implement(memberReactivate, m.reactivate);
    this.handlers.implement(memberRemove, m.remove);
    this.handlers.implement(memberLeave, m.leave);
    this.handlers.implement(memberUpdateProfile, m.updateProfile);
    this.handlers.implement(memberResetMfa, resetMfaHandler(deps));

    const i = invitationHandlers(deps);
    this.handlers.implement(invitationCreate, i.create);
    this.handlers.implement(invitationList, i.list);
    this.handlers.implement(invitationUpdate, i.update);
    this.handlers.implement(invitationResend, i.resend);
    this.handlers.implement(invitationRevoke, i.revoke);
    this.handlers.implement(invitationPreview, i.preview);
    this.handlers.implement(invitationAccept, i.accept);
    this.handlers.implement(invitationDecline, i.decline);

    const r = roleMutationHandlers(deps);
    this.handlers.implement(roleCreate, r.create);
    this.handlers.implement(roleDuplicate, r.duplicate);
    this.handlers.implement(roleUpdate, r.update);
    this.handlers.implement(roleDelete, r.delete);

    const s = securityHandlers(deps);
    this.handlers.implement(organizationUpdateSecurityPolicy, s.updateSecurityPolicy);
    this.handlers.implement(organizationPreviewSecurityPolicy, s.previewSecurityPolicy);
    this.handlers.implement(organizationTransferOwnership, s.transferOwnership);
    this.handlers.implement(organizationAcceptOwnership, s.acceptOwnership);
    this.handlers.implement(organizationCancelOwnershipTransfer, s.cancelOwnershipTransfer);
    this.handlers.implement(organizationGetOwnershipTransfer, s.getOwnershipTransfer);
  }
}

/** The sweeper of expired assignments and invitations; `MembersModule` runs `tick()` on the worker's hourly job. */
export function memberSweeperFor(options: MembersModuleOptions) {
  const deps = resolveMemberDeps(
    options,
    options.access,
    options.entitlements ?? new AllowAllEntitlements(),
    options.audit ?? new DatabaseAuditWriter(),
  );
  return memberSweeper(deps);
}

/** F02 §9.9 internal services for F01 (JIT, SCIM) and the support console. */
export function memberProvisioningFor(options: MembersModuleOptions) {
  const deps = resolveMemberDeps(
    options,
    options.access,
    options.entitlements ?? new AllowAllEntitlements(),
    options.audit ?? new DatabaseAuditWriter(),
  );
  return memberProvisioning(deps);
}
