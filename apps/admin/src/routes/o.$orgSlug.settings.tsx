import { createFileRoute } from '@tanstack/react-router';
import { OrgSettingsPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/settings')({
  component: OrgSettingsPage,
});
