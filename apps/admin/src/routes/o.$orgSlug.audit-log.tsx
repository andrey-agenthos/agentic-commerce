import { createFileRoute } from '@tanstack/react-router';
import { AuditLogPage, auditSearchSchema } from '../features/audit-log';

export const Route = createFileRoute('/o/$orgSlug/audit-log')({
  validateSearch: auditSearchSchema,
  component: AuditLogPage,
});
