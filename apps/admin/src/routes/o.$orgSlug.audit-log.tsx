import { createFileRoute } from '@tanstack/react-router';
import { AuditLogPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/audit-log')({
  component: AuditLogPage,
});
