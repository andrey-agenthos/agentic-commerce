import { Outlet, createFileRoute } from '@tanstack/react-router';
import { SurfaceCanvas } from '../shared/ui';

/** The Settings page and every page under it sit on the canvas surface (F25 12.2). */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings')({
  component: SettingsLayout,
});

function SettingsLayout() {
  return (
    <SurfaceCanvas>
      <Outlet />
    </SurfaceCanvas>
  );
}
