import type { DashboardContext, SwitchTargets } from '@commerce/contracts';
import type { StoreLocation } from '../../features/dashboard';
import { useT } from '../../shared/i18n';
import { cn, useSidebar } from '../../shared/ui';
import { shellMessages } from '../messages';
import { useEnvironmentSwitch } from '../use-environment-switch';
import { EnvironmentPill } from './environment-pill';
import { Menu, MenuItem } from './menu';

type EnvironmentSwitcherProps = {
  targets: SwitchTargets;
  location: StoreLocation;
  storeId: string;
  current: DashboardContext['environment'];
  channels: DashboardContext['channels'];
};

/** The environment pill, which opens the other environments of the store (F25 12.3). */
export function EnvironmentSwitcher({
  targets,
  location,
  storeId,
  current,
  channels,
}: EnvironmentSwitcherProps) {
  const t = useT();
  const switchEnvironment = useEnvironmentSwitch();
  const { collapsed } = useSidebar();
  const environments = targets.environments.filter(
    (environment) => environment.store_id === storeId,
  );

  return (
    <Menu
      label={t(shellMessages.environmentSwitcherLabel)}
      className={cn('px-1.5 py-0.5', collapsed && 'justify-center px-0')}
      trigger={<EnvironmentPill type={current.type} />}
    >
      {environments.map((environment) => {
        const available = environment.status === 'active';
        return (
          <MenuItem
            key={environment.id}
            disabled={!available}
            onSelect={() => {
              void switchEnvironment({
                sourceChannels: channels,
                target: {
                  ...location,
                  envSlug: environment.slug,
                  environmentId: environment.id,
                },
              });
            }}
          >
            <span aria-current={environment.id === current.id ? 'true' : undefined}>
              {environment.name}
            </span>
            {available ? (
              <EnvironmentPill type={environment.type} />
            ) : (
              <span className="text-xs">
                {t(shellMessages.environmentUnavailable, { status: environment.status })}
              </span>
            )}
          </MenuItem>
        );
      })}
    </Menu>
  );
}
