import { useEnvironment } from './use-environment';

/** The channels of the environment, from the dashboard context every screen already has. */
export function useChannels() {
  return useEnvironment().dashboard.channels;
}
