import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { db, runInScope, sql } from '@commerce/db';

type Probe = { status: 'ok' };

/**
 * Infrastructure probes for Railway and load balancers. They are not API operations, so they are
 * not in the operation registry (04 §8 rule 1); every Admin and Storefront route comes from it.
 */
@Controller()
export class HealthController {
  /** Liveness: the process serves HTTP. */
  @Get('healthz')
  liveness(): Probe {
    return { status: 'ok' };
  }

  /** Readiness: the process can open a scoped transaction. */
  @Get('readyz')
  async readiness(): Promise<Probe> {
    try {
      await runInScope({ kind: 'platform' }, () => db.execute(sql`select 1`));
    } catch (error) {
      throw new ServiceUnavailableException('database unavailable', { cause: error });
    }
    return { status: 'ok' };
  }
}
