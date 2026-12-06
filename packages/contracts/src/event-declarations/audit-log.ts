// F02 §10 `audit_log.exported`. Emitted with `emitOrganizationEvent` (@commerce/events).
import { z } from 'zod';
import { eventRegistry } from '../events.js';

export const AuditExportedSchema = z.object({
  export_id: z.string(),
  row_count: z.number().int(),
  format: z.enum(['csv', 'jsonl']),
});

export const auditLogExported = eventRegistry.define({
  type: 'audit_log.exported',
  emitterModule: 'F02',
  subjectType: 'audit_log_export',
  description: 'An audit log export finished and its download link was emailed to the requester.',
  data: AuditExportedSchema,
  sample: { export_id: 'aex_4FhX7mQ2nWc9RtYb1KzLpE', row_count: 1250, format: 'csv' },
  requiredPermission: 'org.audit_log:export',
});
