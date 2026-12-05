import {
  ApiError,
  type dashboardContext,
  type dashboardNavigation,
  type dashboardSwitchTargets,
} from '@commerce/contracts';
import type { OperationHandler } from '../gateway/handlers.js';
import { developmentNavigationSources } from './development-navigation-sources.js';
import { createNavigationService } from './navigation.js';
import type { DashboardDirectory } from './ports.js';

export function dashboardHandlers(directory: DashboardDirectory): {
  context: OperationHandler<typeof dashboardContext>;
  switchTargets: OperationHandler<typeof dashboardSwitchTargets>;
  navigation: OperationHandler<typeof dashboardNavigation>;
} {
  const navigation = createNavigationService({
    sources: directory.navigation ?? developmentNavigationSources,
  });
  return {
    async context(_input, context) {
      const { environment, principal } = context;
      if (!environment)
        throw new ApiError({ code: 'ENVIRONMENT_REQUIRED', field: 'X-Environment' });
      // F02 adds the `maintenance` and `restoring` states; a suspended environment cannot be opened (§9.1).
      if (environment.status !== 'active') {
        throw new ApiError({
          code: 'ENVIRONMENT_UNAVAILABLE',
          details: { status: environment.status },
        });
      }
      const body = await directory.context({ environment, principal });
      return { ...body, permissions: [...principal.permissions].sort() };
    },

    switchTargets: (_input, context) => directory.switchTargets({ principal: context.principal }),

    async navigation(_input, context) {
      const { environment, principal } = context;
      if (!environment)
        throw new ApiError({ code: 'ENVIRONMENT_REQUIRED', field: 'X-Environment' });
      return await navigation.resolve({ environment, principal });
    },
  };
}
