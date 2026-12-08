import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ImagePresetsPage, presetMessages, presetsQuery } from '../features/media';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/media/presets')({
  staticData: { title: presetMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'assets:read', presetMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(
      presetsQuery({ ...context.api, environmentId: context.environmentId }),
    ),
  component: ImagePresetsPage,
});
