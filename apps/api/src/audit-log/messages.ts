import { defineMessage } from '@commerce/messages';

// F26 messages of the audit export email (BR-F02-95). The platform mailer renders
// `emails_staff.audit_export_ready.*` with the params `EmailMessage.params` carries.

export const exportReadySubject = defineMessage({
  key: 'emails_staff.audit_export_ready.subject',
  source: 'Your audit log export for {organization_name} is ready',
  description:
    'Subject of the email that tells an organization member their audit log export finished. {organization_name} is the organization.',
  ui_element: 'email_subject',
  max_length: 78,
  placeholders: [{ name: 'organization_name', type: 'string', example: 'Acme' }],
});

export const exportReadyBody = defineMessage({
  key: 'emails_staff.audit_export_ready.body',
  source:
    'Your {format} export of {row_count, plural, one {# audit entry} other {# audit entries}} is ready. Download it before {expires_at}: {download_url}',
  description:
    'Body of the audit export email. {format} is csv or jsonl, {row_count} the number of entries, {expires_at} when the link stops working and {download_url} the signed link.',
  ui_element: 'email_body',
  placeholders: [
    { name: 'format', type: 'string', example: 'csv' },
    { name: 'row_count', type: 'integer', example: 1250 },
    { name: 'expires_at', type: 'string', example: '2026-12-07 10:00' },
    { name: 'download_url', type: 'string', example: 'https://example.test/download' },
  ],
});
