import {
  loyaltyLedgerList,
  loyaltyLotList,
  loyaltyMemberRecalculate,
  loyaltyPointsAdjust,
  loyaltyMemberEnroll,
  loyaltyMemberGet,
  loyaltyMemberList,
  loyaltyMemberOptOut,
  loyaltyMemberReactivate,
  loyaltyMemberSuspend,
  loyaltyProgramActivate,
  loyaltyProgramArchive,
  loyaltyProgramChannelDelete,
  loyaltyProgramChannelUpsert,
  loyaltyProgramCreate,
  loyaltyProgramGet,
  loyaltyProgramPause,
  loyaltyProgramResume,
  loyaltyProgramUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { loyaltyHandlers } from './loyalty.handlers.js';
import {
  resolveLoyaltyDependencies,
  type LoyaltyDependencies,
  type LoyaltyModuleOptions,
} from './ports.js';

const LOYALTY_DEPENDENCIES = Symbol('LOYALTY_DEPENDENCIES');

/** F20.1: the loyalty program, its channels and its members. */
@Module({})
export class LoyaltyModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(LOYALTY_DEPENDENCIES) private readonly deps: LoyaltyDependencies,
  ) {}

  static forRoot(options: LoyaltyModuleOptions = {}): DynamicModule {
    return {
      module: LoyaltyModule,
      providers: [{ provide: LOYALTY_DEPENDENCIES, useValue: resolveLoyaltyDependencies(options) }],
    };
  }

  onModuleInit(): void {
    const h = loyaltyHandlers(this.deps);
    this.handlers.implement(loyaltyProgramGet, h.programGet);
    this.handlers.implement(loyaltyProgramCreate, h.programCreate);
    this.handlers.implement(loyaltyProgramUpdate, h.programUpdate);
    this.handlers.implement(loyaltyProgramActivate, h.programActivate);
    this.handlers.implement(loyaltyProgramPause, h.programPause);
    this.handlers.implement(loyaltyProgramResume, h.programResume);
    this.handlers.implement(loyaltyProgramArchive, h.programArchive);
    this.handlers.implement(loyaltyProgramChannelUpsert, h.channelUpsert);
    this.handlers.implement(loyaltyProgramChannelDelete, h.channelDelete);
    this.handlers.implement(loyaltyMemberList, h.memberList);
    this.handlers.implement(loyaltyMemberGet, h.memberGet);
    this.handlers.implement(loyaltyMemberEnroll, h.memberEnroll);
    this.handlers.implement(loyaltyMemberSuspend, h.memberSuspend);
    this.handlers.implement(loyaltyMemberReactivate, h.memberReactivate);
    this.handlers.implement(loyaltyMemberOptOut, h.memberOptOut);
    this.handlers.implement(loyaltyPointsAdjust, h.pointsAdjust);
    this.handlers.implement(loyaltyLedgerList, h.ledgerList);
    this.handlers.implement(loyaltyLotList, h.lotList);
    this.handlers.implement(loyaltyMemberRecalculate, h.memberRecalculate);
  }
}
